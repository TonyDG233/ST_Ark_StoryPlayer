/**
 * 浏览器端运行时索引加载器与 OpenAI 兼容导演执行器（零 Node API，直跑酒馆与纯浏览器）：
 * - 加载随 `dist/` 分发的极简 `runtime-catalogs.json`，并自动探测可选旁路热插拔文件
 *   `face_emotions.json` 与 `background_semantics.json`（缺失零报错）；
 * - 复用 `src/core/director/*` 纯逻辑执行受控微 Agent（最多 2-3 轮 Tool Call + 最多 1 轮格式自修）。
 */

import { compileFromAnnotations } from '../core/compile/from-annotations';
import { tryParseBackgroundSemanticsFile, tryParseFaceEmotionsFile } from '../core/data/catalogs';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  type CompactDirectorIndex,
  type CompactIndexMode,
  type CompressedStageSnapshot,
  DIRECTOR_OPENAI_TOOLS,
  extractCompressedStageSnapshot,
} from '../core/director/compact-index';
import {
  clampMaxToolTurns,
  INITIAL_DIRECTOR_STATE,
  nextAfterModel,
  nextAfterTools,
} from '../core/director/loop';
import { buildRepairHint } from '../core/director/prompt';
import {
  type ExpandedRuntimeCatalogs,
  expandRuntimeCatalogPackage,
  isRuntimeCatalogPackage,
} from '../core/director/runtime-catalog';
import { runTool } from '../core/director/tools';
import type { StageOp, StageScript } from '../core/ir/schema';
import { stageAt } from '../core/stage/stage-at';
import type { ArkExtensionSettings } from './st-host';

export interface LoadedRuntimeCatalogs extends ExpandedRuntimeCatalogs {
  readonly compactIndexes: Readonly<Record<CompactIndexMode, CompactDirectorIndex>>;
  readonly baseUrl: string;
}

export interface BrowserDirectorRunResult {
  readonly mode: CompactIndexMode;
  readonly model: string;
  readonly modelTurns: number;
  readonly repaired: boolean;
  readonly jsonl: string;
  readonly script: StageScript;
  readonly seedOps: readonly StageOp[];
  readonly playableScript: StageScript;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
    readonly cacheHitTokens: number;
  };
  readonly latencyMs: number;
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string };
  message?: string;
}

/** 根据当前 `<script src=".../index.js">` 推断扩展静态目录根 URL。 */
export function detectExtensionBaseUrl(doc?: Document | null): string {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (targetDoc !== null) {
    const current = targetDoc.currentScript as HTMLScriptElement | null;
    if (current?.src) {
      return current.src.replace(/[^/]*$/u, '');
    }
    const scripts = Array.from(targetDoc.querySelectorAll<HTMLScriptElement>('script[src]'));
    for (let i = scripts.length - 1; i >= 0; i -= 1) {
      const src = scripts[i]?.src ?? '';
      if (/(?:st_ark_storyplayer|ark-story-player|\/dist\/index\.js)/iu.test(src)) {
        return src.replace(/[^/]*$/u, '');
      }
    }
  }
  return './';
}

async function fetchOptionalJson(url: string, fetchImpl: typeof fetch): Promise<unknown | null> {
  try {
    const resp = await fetchImpl(url, { cache: 'no-store' });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

/** 加载随 `dist/` 分发的精简运行时目录，并自动探测可选 `face_emotions.json` 与 `background_semantics.json`。 */
export async function loadRuntimeDirectorCatalogs(options?: {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<LoadedRuntimeCatalogs> {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const rawBase = options?.baseUrl ?? detectExtensionBaseUrl();
  const baseUrl = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;

  const pkgResp = await fetchImpl(`${baseUrl}runtime-catalogs.json`, { cache: 'no-store' });
  if (!pkgResp.ok) {
    throw new Error(`无法加载运行时目录 runtime-catalogs.json（HTTP ${pkgResp.status}）`);
  }
  const rawPkg: unknown = await pkgResp.json();
  if (!isRuntimeCatalogPackage(rawPkg)) {
    throw new Error('runtime-catalogs.json 格式不合法');
  }

  // 旁路文件完全可选：缺失 404 时静默忽略，零报错
  const [rawFaces, rawBgSem] = await Promise.all([
    fetchOptionalJson(`${baseUrl}face_emotions.json`, fetchImpl),
    fetchOptionalJson(`${baseUrl}background_semantics.json`, fetchImpl),
  ]);
  const faceEmotions = tryParseFaceEmotionsFile(rawFaces);
  const backgroundSemantics = tryParseBackgroundSemanticsFile(rawBgSem);

  const expanded = expandRuntimeCatalogPackage(rawPkg, {
    faceEmotions,
    backgroundSemantics,
  });

  return {
    ...expanded,
    compactIndexes: {
      tiered: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
      full: buildCompactDirectorIndex(expanded.bundle, 'full'),
    },
    baseUrl,
  };
}

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:jsonl|json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function normalizeEndpoint(apiBase: string): string {
  const clean = apiBase.trim().replace(/\/+$/u, '');
  return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

export function buildSeedOpsFromSnapshot(snapshot?: CompressedStageSnapshot | null): StageOp[] {
  const seedOps: StageOp[] = [];
  if (!snapshot) {
    return seedOps;
  }
  if (snapshot.backgroundId) {
    seedOps.push({ op: 'stage.background', id: snapshot.backgroundId });
  }
  if (snapshot.bgmKey) {
    seedOps.push({ op: 'audio.bgm', key: snapshot.bgmKey });
  }
  for (const actor of snapshot.actors) {
    seedOps.push({ op: 'actor.enter', slot: actor.slot, portraitId: actor.portraitId });
  }
  return seedOps;
}

export function compileCachedFloorJsonl(options: {
  readonly jsonl: string;
  readonly catalogs: LoadedRuntimeCatalogs;
  readonly previousStage?: CompressedStageSnapshot | null;
}): {
  readonly script: StageScript;
  readonly playableScript: StageScript;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
} {
  const compiled = compileFromAnnotations({
    jsonl: stripCodeFence(options.jsonl),
    allowedAssets: options.catalogs.bundle.allowedAssets,
    emotionMap: options.catalogs.bundle.emotionMap,
    resolvePortrait: options.catalogs.bundle.resolvePortraitRef,
    silentMissingEmotionMap: true,
  });
  const seedOps = buildSeedOpsFromSnapshot(options.previousStage);
  const combinedOps: StageOp[] = [...seedOps, ...compiled.script.ops];
  const endState = stageAt(combinedOps, combinedOps.length - 1);
  const nextStageSnapshot = extractCompressedStageSnapshot(endState, options.catalogs.bundle);
  return {
    script: compiled.script,
    playableScript: { irVersion: 1, source: 'annotations', ops: combinedOps },
    nextStageSnapshot,
    warnings: compiled.warnings,
    infos: compiled.infos,
  };
}

/** 浏览器侧直连 OpenAI / DeepSeek 或自定义代理执行一次按楼层无状态导演调度。 */
export async function runBrowserDirectorFloor(options: {
  readonly prose: string;
  readonly catalogs: LoadedRuntimeCatalogs;
  readonly settings: ArkExtensionSettings;
  readonly previousStage?: CompressedStageSnapshot | null;
  readonly fetchImpl?: typeof fetch;
}): Promise<BrowserDirectorRunResult> {
  const startedAt = Date.now();
  const prose = options.prose.trim();
  if (prose.length === 0) {
    throw new Error('当前楼层正文为空，无法执行导演调度');
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const { settings, catalogs } = options;
  const endpoint = normalizeEndpoint(settings.apiBase);
  const isLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//iu.test(endpoint);
  if (settings.apiKey.trim().length === 0 && !isLocal) {
    throw new Error('请先在播放器「设置 ⚙」中填写 API Key（或配置本地兼容代理地址）');
  }

  const mode = settings.indexMode;
  const maxToolTurns = clampMaxToolTurns(settings.maxToolTurns);
  const compactIndex = catalogs.compactIndexes[mode];
  const floorPrompt = buildDirectorFloorPrompt({
    compactIndex,
    prose,
    previousStage: options.previousStage ?? null,
  });

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: floorPrompt.system },
    { role: 'user', content: floorPrompt.user },
  ];

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let cacheHitTokens = 0;

  async function callChat(withTools: boolean, temperature = 0.2): Promise<OpenAiChatResponse> {
    const resp = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.apiKey.trim().length > 0
          ? { Authorization: `Bearer ${settings.apiKey.trim()}` }
          : {}),
      },
      body: JSON.stringify({
        model: settings.model,
        messages,
        temperature,
        ...(withTools ? { tools: DIRECTOR_OPENAI_TOOLS, tool_choice: 'auto' } : {}),
      }),
    });
    const text = await resp.text();
    let parsed: OpenAiChatResponse | null = null;
    try {
      parsed = JSON.parse(text) as OpenAiChatResponse;
    } catch {
      // 交由下方报错处理
    }
    if (!resp.ok) {
      const msg = parsed?.error?.message ?? parsed?.message ?? text.slice(0, 200);
      throw new Error(`导演接口返回 HTTP ${resp.status}：${msg}`);
    }
    if (parsed === null || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
      throw new Error('导演接口响应缺少有效 choices');
    }
    if (parsed.usage) {
      promptTokens += parsed.usage.prompt_tokens ?? 0;
      completionTokens += parsed.usage.completion_tokens ?? 0;
      totalTokens += parsed.usage.total_tokens ?? 0;
      cacheHitTokens +=
        parsed.usage.prompt_cache_hit_tokens ??
        parsed.usage.prompt_tokens_details?.cached_tokens ??
        0;
    }
    return parsed;
  }

  let loopState = nextAfterModel(INITIAL_DIRECTOR_STATE, false, maxToolTurns);
  let rawContent = '';
  let modelTurns = 0;

  while (loopState.phase !== 'final') {
    const allowTools = mode === 'tiered' && loopState.turn < maxToolTurns - 1;
    const data = await callChat(allowTools);
    modelTurns += 1;

    const msg = data.choices?.[0]?.message ?? {};
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const hasTools = allowTools && toolCalls.length > 0;
    rawContent = typeof msg.content === 'string' ? msg.content : '';

    loopState = nextAfterModel(loopState, hasTools, maxToolTurns);
    if (loopState.phase !== 'tool_calls') {
      break;
    }

    messages.push({
      role: 'assistant',
      content: msg.content ?? null,
      tool_calls: toolCalls,
    });

    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < toolCalls.length; i += 1) {
      const tc = toolCalls[i];
      const fnName = tc?.function?.name ?? '';
      let parsedArgs: unknown = {};
      try {
        const rawArgs = tc?.function?.arguments ?? '';
        parsedArgs = rawArgs.trim().length > 0 ? JSON.parse(rawArgs) : {};
      } catch {
        parsedArgs = null;
      }
      const outcome = runTool(fnName as Parameters<typeof runTool>[0], parsedArgs, {
        index: catalogs.bundle.index,
        context: { history: [], memory: [] },
      });
      if (outcome.ok) okCount += 1;
      else failCount += 1;
      messages.push({
        role: 'tool',
        tool_call_id: tc?.id ?? `call_${modelTurns}_${i}`,
        content: JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error }),
      });
    }

    loopState = nextAfterTools(loopState, okCount, failCount);
    loopState = nextAfterModel(loopState, false, maxToolTurns);
    if (loopState.turn >= maxToolTurns - 1) {
      messages.push({
        role: 'user',
        content: '工具检索已完成，请立即输出最终单行 JSONL 舞台标注（勿再调用工具）。',
      });
    }
  }

  let finalJsonl = stripCodeFence(rawContent);
  let compiled = compileFromAnnotations({
    jsonl: finalJsonl,
    allowedAssets: catalogs.bundle.allowedAssets,
    emotionMap: catalogs.bundle.emotionMap,
    resolvePortrait: catalogs.bundle.resolvePortraitRef,
    silentMissingEmotionMap: true,
  });
  let repaired = false;

  if (compiled.stats.accepted === 0 || compiled.script.ops.length === 0) {
    repaired = true;
    const hint =
      compiled.repairHint ??
      buildRepairHint(1, [
        ...catalogs.bundle.allowedAssets.backgrounds.slice(0, 2),
        ...catalogs.bundle.allowedAssets.portraits.slice(0, 1),
      ]);
    messages.push({ role: 'assistant', content: rawContent || '(空输出)' });
    messages.push({
      role: 'user',
      content: `${hint}\n请严格只输出单行 JSONL，每行包含整数 slice、op 与 payload。`,
    });
    const repairData = await callChat(false, 0.1);
    modelTurns += 1;
    finalJsonl = stripCodeFence(repairData.choices?.[0]?.message?.content ?? '');
    compiled = compileFromAnnotations({
      jsonl: finalJsonl,
      allowedAssets: catalogs.bundle.allowedAssets,
      emotionMap: catalogs.bundle.emotionMap,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
    });
  }

  const seedOps = buildSeedOpsFromSnapshot(options.previousStage);
  const combinedOps: StageOp[] = [...seedOps, ...compiled.script.ops];
  const endState = stageAt(combinedOps, combinedOps.length - 1);
  const nextStageSnapshot = extractCompressedStageSnapshot(endState, catalogs.bundle);

  return {
    mode,
    model: settings.model,
    modelTurns,
    repaired,
    jsonl: finalJsonl,
    script: compiled.script,
    seedOps,
    playableScript: { irVersion: 1, source: 'annotations', ops: combinedOps },
    nextStageSnapshot,
    warnings: compiled.warnings,
    infos: compiled.infos,
    usage: { promptTokens, completionTokens, totalTokens, cacheHitTokens },
    latencyMs: Date.now() - startedAt,
  };
}
