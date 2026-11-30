/**
 * 浏览器端运行时索引加载器与 OpenAI 兼容导演执行器（零 Node API，直跑酒馆与纯浏览器）：
 * - 加载随 `dist/` 分发的极简 `runtime-catalogs.json`，并自动探测可选旁路热插拔文件
 *   `face_emotions.json` 与 `background_semantics.json`（缺失零报错）；
 * - 复用 `src/core/director/*` 纯逻辑执行受控微 Agent（最多 2-3 轮 Tool Call + 最多 1 轮格式自修）。
 */

import { type CharacterLockRule, compileFromAnnotations } from '../core/compile/from-annotations';
import {
  tryParseBackgroundSemanticsFile,
  tryParseBgmSemanticsFile,
  tryParseFaceEmotionsFile,
  tryParseGenericNpcSemanticsFile,
  tryParseSfxSemanticsFile,
  tryParseWorldbookPortraitMapFile,
} from '../core/data/catalogs';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  buildRepairHint,
  type CompactDirectorIndex,
  type CompactIndexMode,
  type CompressedStageSnapshot,
  clampMaxAgentTurns,
  clampMaxContextTokens,
  clampMaxOutputTokens,
  estimateDeepSeekTokens,
  extractCompressedStageSnapshot,
  getDirectorToolsForMode,
  type RecentAssetsContext,
} from '../core/director/compact-index';
import {
  DEFAULT_DIRECTOR_PROMPTS,
  joinPromptLines,
  renderPromptTemplate,
} from '../core/director/default-prompts';
import {
  createDraftBeatStore,
  type DirectorWriteMode,
  evaluateFastPathQuality,
  formatAnchorRanges,
  isDraftWriteToolName,
  normalizeReasoningEffort,
  shouldOmitTemperature,
} from '../core/director/draft-store';
import {
  type ExpandedRuntimeCatalogs,
  expandRuntimeCatalogPackage,
  isRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../core/director/runtime-catalog';
import { runTool } from '../core/director/tools';
import {
  buildDirectorVfs,
  createVfsToolExecutionState,
  isVfsToolName,
  runVfsTool,
  type VfsChatFloorInput,
} from '../core/director/vfs-tools';
import type { ResolvedWorldbookPortraitContext } from '../core/director/worldbook-matcher';
import type { StageOp, StageScript } from '../core/ir/schema';
import { stageAt } from '../core/stage/stage-at';
import { searchPrtsWiki } from './prts-wiki-search';
import type { DirectorTraceStep, RuntimeLogger } from './runtime-logger';
import type { ArkExtensionSettings } from './st-host';

export interface EmbeddedRuntimeAssets {
  readonly runtimeCatalogsGzipB64?: string;
  readonly faceEmotionsGzipB64?: string | null;
  readonly backgroundSemanticsGzipB64?: string | null;
  readonly bgmSemanticsGzipB64?: string | null;
  readonly genericNpcSemanticsGzipB64?: string | null;
  readonly sfxSemanticsGzipB64?: string | null;
  readonly worldbookPortraitMapGzipB64?: string | null;
  /** 无 `DecompressionStream` 环境时的明文 JSON 安全回退。 */
  readonly runtimeCatalogsJson?: RuntimeCatalogPackage;
}

export interface LoadedRuntimeCatalogs extends ExpandedRuntimeCatalogs {
  readonly compactIndexes: Readonly<Record<CompactIndexMode, CompactDirectorIndex>>;
  readonly baseUrl: string;
  readonly source: 'embedded' | 'fetch';
}

export interface BrowserDirectorRunResult {
  readonly mode: CompactIndexMode;
  readonly writeMode: DirectorWriteMode;
  readonly model: string;
  readonly modelTurns: number;
  readonly toolCallCount: number;
  readonly zeroHitToolCalls: number;
  readonly batchSizes: readonly number[];
  readonly anchorCoverage: {
    readonly total: number;
    readonly referenced: number;
    readonly skipped: number;
    readonly covered: number;
    readonly ratio: number;
    readonly missingRanges: readonly string[];
  };
  readonly repaired: boolean;
  readonly truncated: boolean;
  readonly finishReasons: readonly string[];
  readonly playerPortraitBlockedCount: number;
  readonly jsonl: string;
  readonly userPrompt: string;
  readonly trace: readonly DirectorTraceStep[];
  readonly script: StageScript;
  readonly seedOps: readonly StageOp[];
  readonly playableScript: StageScript;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly scratchpadNote: string | null;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
    readonly cacheHitTokens: number;
    readonly reasoningTokens: number;
  };
  readonly latencyMs: number;
}

const DEFAULT_BROWSER_REQUEST_TIMEOUT_MS = 480_000;

interface OpenAiChatResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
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
    completion_tokens_details?: { reasoning_tokens?: number };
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

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 浏览器原生 `DecompressionStream('gzip')` 解压 Base64 内嵌 JSON（零外部依赖、零网络请求）。 */
export async function decodeGzipBase64Json(b64: string): Promise<unknown> {
  const bytes = base64ToUint8Array(b64);
  const Ctor = (
    globalThis as {
      DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
    }
  ).DecompressionStream;
  if (typeof Ctor !== 'function') {
    throw new Error('当前运行环境不支持 DecompressionStream(gzip)');
  }
  const ds = new Ctor('gzip');
  const writer = ds.writable.getWriter();
  void writer.write(bytes).then(() => writer.close());
  const text = await new Response(ds.readable).text();
  return JSON.parse(text) as unknown;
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

/**
 * 加载运行时目录：
 * - 若传入内嵌资源（酒馆助手单体版），直接原生 gzip 解压，零外部网络请求；
 * - 否则从 `dist/` 同级目录拉取 `runtime-catalogs.json`，并自动探测可选旁路热插拔文件。
 */
export async function loadRuntimeDirectorCatalogs(options?: {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly embeddedAssets?: EmbeddedRuntimeAssets | null;
}): Promise<LoadedRuntimeCatalogs> {
  const embedded = options?.embeddedAssets ?? null;
  if (
    embedded !== null &&
    (typeof embedded.runtimeCatalogsGzipB64 === 'string' ||
      embedded.runtimeCatalogsJson !== undefined)
  ) {
    let rawPkg: unknown = null;
    if (typeof embedded.runtimeCatalogsGzipB64 === 'string') {
      try {
        rawPkg = await decodeGzipBase64Json(embedded.runtimeCatalogsGzipB64);
      } catch (err) {
        if (embedded.runtimeCatalogsJson !== undefined) {
          rawPkg = embedded.runtimeCatalogsJson;
        } else {
          throw err;
        }
      }
    } else {
      rawPkg = embedded.runtimeCatalogsJson;
    }

    if (!isRuntimeCatalogPackage(rawPkg)) {
      throw new Error('内嵌 runtime-catalogs 格式不合法');
    }

    const decodeOptionalEmbedded = async (b64?: string | null): Promise<unknown> => {
      if (typeof b64 !== 'string' || b64.length === 0) return null;
      try {
        return await decodeGzipBase64Json(b64);
      } catch {
        return null;
      }
    };
    const [rawFaces, rawBgSem, rawBgmSem, rawGenericNpcSem, rawSfxSem, rawWorldbookMap] =
      await Promise.all([
        decodeOptionalEmbedded(embedded.faceEmotionsGzipB64),
        decodeOptionalEmbedded(embedded.backgroundSemanticsGzipB64),
        decodeOptionalEmbedded(embedded.bgmSemanticsGzipB64),
        decodeOptionalEmbedded(embedded.genericNpcSemanticsGzipB64),
        decodeOptionalEmbedded(embedded.sfxSemanticsGzipB64),
        decodeOptionalEmbedded(embedded.worldbookPortraitMapGzipB64),
      ]);

    const expanded = expandRuntimeCatalogPackage(rawPkg, {
      faceEmotions: tryParseFaceEmotionsFile(rawFaces),
      backgroundSemantics: tryParseBackgroundSemanticsFile(rawBgSem),
      bgmSemantics: tryParseBgmSemanticsFile(rawBgmSem),
      genericNpcSemantics: tryParseGenericNpcSemanticsFile(rawGenericNpcSem),
      sfxSemantics: tryParseSfxSemanticsFile(rawSfxSem),
      worldbookPortraitMap: tryParseWorldbookPortraitMapFile(rawWorldbookMap),
    });

    return {
      ...expanded,
      compactIndexes: {
        tiered: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
        full: buildCompactDirectorIndex(expanded.bundle, 'full'),
      },
      baseUrl: 'embedded://',
      source: 'embedded',
    };
  }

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
  const [rawFaces, rawBgSem, rawBgmSem, rawGenericNpcSem, rawSfxSem, rawWorldbookMap] =
    await Promise.all([
      fetchOptionalJson(`${baseUrl}face_emotions.json`, fetchImpl),
      fetchOptionalJson(`${baseUrl}background_semantics.json`, fetchImpl),
      fetchOptionalJson(`${baseUrl}bgm_semantics.json`, fetchImpl),
      fetchOptionalJson(`${baseUrl}generic_npc_semantics.json`, fetchImpl),
      fetchOptionalJson(`${baseUrl}sfx_semantics.json`, fetchImpl),
      fetchOptionalJson(`${baseUrl}worldbook_portrait_map.json`, fetchImpl),
    ]);
  const faceEmotions = tryParseFaceEmotionsFile(rawFaces);
  const backgroundSemantics = tryParseBackgroundSemanticsFile(rawBgSem);
  const bgmSemantics = tryParseBgmSemanticsFile(rawBgmSem);
  const genericNpcSemantics = tryParseGenericNpcSemanticsFile(rawGenericNpcSem);
  const sfxSemantics = tryParseSfxSemanticsFile(rawSfxSem);
  const worldbookPortraitMap = tryParseWorldbookPortraitMapFile(rawWorldbookMap);

  const expanded = expandRuntimeCatalogPackage(rawPkg, {
    faceEmotions,
    backgroundSemantics,
    bgmSemantics,
    genericNpcSemantics,
    sfxSemantics,
    worldbookPortraitMap,
  });

  return {
    ...expanded,
    compactIndexes: {
      tiered: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
      full: buildCompactDirectorIndex(expanded.bundle, 'full'),
    },
    baseUrl,
    source: 'fetch',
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

function normalizePlayerNames(raw?: readonly string[]): readonly string[] {
  const names = new Set<string>(['{{user}}']);
  if (raw !== undefined) {
    for (const item of raw) {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        names.add(trimmed);
      }
    }
  }
  return [...names];
}

function buildAssistantHistoryEntry(
  msg: {
    content?: string | null;
    reasoning_content?: string | null;
  },
  toolCalls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>,
  fallbackContent?: string,
): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    role: 'assistant',
    content: msg.content ?? fallbackContent ?? null,
  };
  if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0) {
    entry.reasoning_content = msg.reasoning_content;
  }
  if (toolCalls !== undefined && toolCalls.length > 0) {
    entry.tool_calls = toolCalls;
  }
  return entry;
}

export function compileCachedFloorJsonl(options: {
  readonly jsonl: string;
  readonly catalogs: LoadedRuntimeCatalogs;
  readonly previousStage?: CompressedStageSnapshot | null;
  readonly playerNames?: readonly string[];
  readonly userCustomPortraitId?: string | null;
  readonly boundPlayerPortrait?: string | null;
  readonly characterLocks?: Readonly<Record<string, CharacterLockRule>>;
}): {
  readonly script: StageScript;
  readonly playableScript: StageScript;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly scratchpadNote: string | null;
  readonly playerPortraitBlockedCount: number;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
} {
  const customPortrait = options.userCustomPortraitId ?? options.boundPlayerPortrait;
  const compiled = compileFromAnnotations({
    jsonl: stripCodeFence(options.jsonl),
    allowedAssets: options.catalogs.bundle.allowedAssets,
    emotionMap: options.catalogs.bundle.emotionMap,
    resolvePortrait: options.catalogs.bundle.resolvePortraitRef,
    matchSpeakerToPortrait: options.catalogs.bundle.matchSpeakerToPortrait,
    resolvePortraitEntity: (id) => options.catalogs.bundle.packMeta[id]?.entityId ?? null,
    isGenericNpcPortrait: options.catalogs.bundle.isGenericNpcPortrait,
    playerNames: normalizePlayerNames(options.playerNames),
    ...(customPortrait === undefined ? {} : { userCustomPortraitId: customPortrait }),
    ...(options.characterLocks === undefined ? {} : { characterLocks: options.characterLocks }),
    ...(options.previousStage?.actors ? { initialActors: options.previousStage.actors } : {}),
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
    scratchpadNote: compiled.scratchpadNote,
    playerPortraitBlockedCount: compiled.playerPortraitBlockedCount,
    warnings: compiled.warnings,
    infos: compiled.infos,
  };
}

/** 浏览器侧直连 OpenAI / DeepSeek 或自定义代理执行一次按楼层无状态导演调度（Harness v2）。 */
export async function runBrowserDirectorFloor(options: {
  readonly prose: string;
  readonly catalogs: LoadedRuntimeCatalogs;
  readonly settings: ArkExtensionSettings;
  readonly previousStage?: CompressedStageSnapshot | null;
  readonly recentAssets?: RecentAssetsContext | null;
  readonly directorScratchpad?: string | null;
  readonly recentFloors?: readonly VfsChatFloorInput[];
  readonly currentMesId?: number | null;
  readonly variables?: unknown;
  readonly playerNames?: readonly string[];
  readonly userCustomPortraitId?: string | null;
  readonly boundPlayerPortrait?: string | null;
  readonly characterLocks?: Readonly<Record<string, CharacterLockRule>>;
  readonly worldbookContext?: ResolvedWorldbookPortraitContext | null;
  readonly isUserDoctor?: boolean;
  readonly userPersona?: string | null;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly logger?: RuntimeLogger;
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
  const maxAgentTurns = clampMaxAgentTurns(settings.maxAgentTurns);
  const maxContextTokens = clampMaxContextTokens(settings.maxContextTokens);
  const maxOutputTokens = clampMaxOutputTokens(settings.maxOutputTokens);
  const reasoningEffort = normalizeReasoningEffort(settings.reasoningEffort);
  const omitTemperature = shouldOmitTemperature(settings.model, reasoningEffort);
  const requestTimeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.trunc(options.timeoutMs)
      : DEFAULT_BROWSER_REQUEST_TIMEOUT_MS;
  const effectivePlayerNames = normalizePlayerNames(options.playerNames);
  const userPersona =
    typeof options.userPersona === 'string' && options.userPersona.trim().length > 0
      ? options.userPersona.trim()
      : '';
  const hasUserPersona = userPersona.length > 0;
  const compactIndex = catalogs.compactIndexes[mode];
  const customPortrait = options.userCustomPortraitId ?? options.boundPlayerPortrait;
  const worldbookContext = options.worldbookContext ?? null;
  // lock 模式下将单形态世界书锁定作为低优先级默认值合入，用户手动立绘锁永远优先
  const mergedCharacterLocks: Record<string, CharacterLockRule> | undefined =
    worldbookContext !== null &&
    worldbookContext.mode === 'lock' &&
    Object.keys(worldbookContext.locks).length > 0
      ? {
          ...worldbookContext.locks,
          ...(options.characterLocks ?? {}),
        }
      : options.characterLocks
        ? { ...options.characterLocks }
        : undefined;
  const floorPrompt = buildDirectorFloorPrompt({
    compactIndex,
    prose,
    previousStage: options.previousStage ?? null,
    recentAssets: options.recentAssets ?? null,
    directorScratchpad: options.directorScratchpad ?? null,
    variables: options.variables,
    maxAgentTurns,
    hasUserPersona,
    ...(customPortrait || options.characterLocks
      ? {
          portraitOverrides: {
            ...(customPortrait ? { userCustomPortraitId: customPortrait } : {}),
            ...(options.characterLocks ? { characterLocks: options.characterLocks } : {}),
          },
        }
      : {}),
    ...(worldbookContext ? { worldbookContext } : {}),
  });
  const writeMode = floorPrompt.writeMode;
  const activeTools = getDirectorToolsForMode(mode, {
    enablePrtsWikiSearch: settings.enablePrtsWikiSearch,
    writeMode,
  });

  const vfs = buildDirectorVfs({
    bundle: catalogs.bundle,
    ...(options.recentFloors === undefined ? {} : { recentFloors: options.recentFloors }),
    ...(options.currentMesId === undefined ? {} : { currentMesId: options.currentMesId }),
    includeCatalogTsv: mode === 'tiered',
    ...(writeMode === 'incremental'
      ? { currentFloorMarkdown: floorPrompt.pretag.formattedCurrentFloorVfs }
      : {}),
    ...(hasUserPersona ? { userPersona } : {}),
  });
  const vfsState = createVfsToolExecutionState();

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: floorPrompt.system },
    { role: 'user', content: floorPrompt.user },
  ];

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let cacheHitTokens = 0;
  let reasoningTokens = 0;
  let approxContextTokens = floorPrompt.estimatedSystemTokens + floorPrompt.estimatedUserTokens;

  async function callChat(allowTools: boolean, temperature = 0.2): Promise<OpenAiChatResponse> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), requestTimeoutMs);
    const onExternalAbort = () => ctrl.abort();
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error('导演请求已取消');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      // 保留完整 tools 数组、仅切换 tool_choice，避免尾轮/自修轮破坏 KV Prefix Cache
      const bodyPayload: Record<string, unknown> = {
        model: settings.model,
        messages,
        ...(!omitTemperature ? { temperature } : {}),
        ...(reasoningEffort.length > 0 ? { reasoning_effort: reasoningEffort } : {}),
        ...(maxOutputTokens > 0 ? { max_tokens: maxOutputTokens } : {}),
        ...(activeTools.length > 0
          ? { tools: activeTools, tool_choice: allowTools ? 'auto' : 'none' }
          : {}),
      };
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey.trim().length > 0
            ? { Authorization: `Bearer ${settings.apiKey.trim()}` }
            : {}),
        },
        body: JSON.stringify(bodyPayload),
        signal: ctrl.signal,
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
        reasoningTokens += parsed.usage.completion_tokens_details?.reasoning_tokens ?? 0;
      }
      return parsed;
    } catch (err) {
      if (ctrl.signal.aborted) {
        if (options.signal?.aborted) {
          throw new Error('导演请求已取消');
        }
        throw new Error(`导演请求超时（超过 ${Math.round(requestTimeoutMs / 1000)} 秒）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  let rawContent = '';
  let lastAssistantMsg: { content?: string | null; reasoning_content?: string | null } = {};
  let modelTurns = 0;
  let toolCallCount = 0;
  let zeroHitToolCalls = 0;
  let truncated = false;
  const finishReasons: string[] = [];
  const runtimeWarnings: string[] = [];
  const traceSteps: DirectorTraceStep[] = [];
  const logger = options.logger;

  logger?.debug('director', '已装配动态导演输入（仅动态 User Prompt，静态词典走 KV Cache）', {
    mesId: options.currentMesId ?? -1,
    mode,
    writeMode,
    tools: activeTools.map((t) => t.function.name).join(','),
    estSysTok: floorPrompt.estimatedSystemTokens,
    estUserTok: floorPrompt.estimatedUserTokens,
  });

  const initialActors = options.previousStage?.actors;
  const compileBase = {
    allowedAssets: catalogs.bundle.allowedAssets,
    emotionMap: catalogs.bundle.emotionMap,
    resolvePortrait: catalogs.bundle.resolvePortraitRef,
    matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
    resolvePortraitEntity: (id: string) => catalogs.bundle.packMeta[id]?.entityId ?? null,
    isGenericNpcPortrait: catalogs.bundle.isGenericNpcPortrait,
    playerNames: effectivePlayerNames,
    ...(customPortrait === undefined ? {} : { userCustomPortraitId: customPortrait }),
    ...(mergedCharacterLocks === undefined ? {} : { characterLocks: mergedCharacterLocks }),
    ...(options.isUserDoctor === undefined ? {} : { isUserDoctor: options.isUserDoctor }),
    ...(initialActors ? { initialActors } : {}),
    silentMissingEmotionMap: true,
  };
  const compileFloorJsonl = (jsonlText: string) =>
    compileFromAnnotations({
      ...compileBase,
      jsonl: jsonlText,
      anchors: floorPrompt.pretag.anchorMap,
    });
  const draftStore =
    writeMode === 'incremental'
      ? createDraftBeatStore({
          pretag: floorPrompt.pretag,
          compileBase,
          isFirstFloor: !options.previousStage?.backgroundId,
        })
      : null;

  try {
    while (modelTurns < maxAgentTurns) {
      const nearBudget = approxContextTokens >= Math.floor(maxContextTokens * 0.85);
      const isLastTurn = modelTurns >= maxAgentTurns - 1;
      const allowTools =
        activeTools.length > 0 && (writeMode === 'incremental' || (!isLastTurn && !nearBudget));
      const turnStartedAt = Date.now();
      const data = await callChat(allowTools);
      const turnDurationMs = Date.now() - turnStartedAt;
      modelTurns += 1;

      const choice = data.choices?.[0];
      const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';
      if (finishReason.length > 0) {
        finishReasons.push(finishReason);
      }
      const turnReasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      const msg = choice?.message ?? {};
      lastAssistantMsg = msg;
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      const hasTools = allowTools && toolCalls.length > 0;
      rawContent = typeof msg.content === 'string' ? msg.content : '';
      approxContextTokens += estimateDeepSeekTokens(rawContent);

      if (finishReason === 'length') {
        truncated = true;
        const limitDesc = maxOutputTokens > 0 ? `max_tokens=${maxOutputTokens}` : '服务端输出上限';
        const warnMsg = `第 ${modelTurns} 轮模型输出触及 ${limitDesc} 被截断（finish_reason="length"），楼层后半段剧情可能缺失！`;
        runtimeWarnings.push(warnMsg);
        logger?.warn('director', warnMsg, {
          mesId: options.currentMesId ?? -1,
          turn: modelTurns,
          contentChars: rawContent.length,
        });
      }

      traceSteps.push({
        turn: modelTurns,
        kind: 'model_turn',
        durationMs: turnDurationMs,
        ...(finishReason.length > 0 ? { finishReason } : {}),
        ...(turnReasoningTokens > 0 ? { reasoningTokens: turnReasoningTokens } : {}),
        ...(rawContent.length > 0 ? { outputPreview: rawContent.slice(0, 400) } : {}),
      });
      logger?.debug('director', `Agent 第 ${modelTurns} 轮模型返回`, {
        mesId: options.currentMesId ?? -1,
        ms: turnDurationMs,
        toolCalls: hasTools ? toolCalls.length : 0,
        contentChars: rawContent.length,
        ...(finishReason.length > 0 ? { finishReason } : {}),
      });

      if (!hasTools) {
        break;
      }

      messages.push(buildAssistantHistoryEntry(msg, toolCalls));

      // 只读检索工具并发执行，增量写稿工具按原顺序串行落入 DraftBeatStore
      const parsedCalls = toolCalls.map((tc, i) => {
        const fnName = tc?.function?.name ?? '';
        const rawArgs = tc?.function?.arguments ?? '';
        let parsedArgs: unknown = {};
        try {
          parsedArgs = rawArgs.trim().length > 0 ? JSON.parse(rawArgs) : {};
        } catch {
          parsedArgs = null;
        }
        return { tc, index: i, fnName, rawArgs, parsedArgs };
      });

      const readOnlyOutcomes = new Map<
        number,
        {
          outcome: { ok: true; result: unknown } | { ok: false; error: string };
          cachedHit: boolean;
          hitsCount: number;
          isZeroHit: boolean;
          toolDurationMs: number;
        }
      >();

      await Promise.all(
        parsedCalls
          .filter((c) => !isDraftWriteToolName(c.fnName))
          .map(async (c) => {
            const toolStartedAt = Date.now();
            let outcome: { ok: true; result: unknown } | { ok: false; error: string };
            let cachedHit = false;
            let hitsCount = 0;
            let isZeroHit = false;
            if (c.fnName === 'search_prts_wiki') {
              if (!settings.enablePrtsWikiSearch) {
                outcome = { ok: false, error: '用户已关闭 PRTS Wiki 联网检索' };
              } else {
                const argObj =
                  c.parsedArgs && typeof c.parsedArgs === 'object' && !Array.isArray(c.parsedArgs)
                    ? (c.parsedArgs as Record<string, unknown>)
                    : {};
                const wikiRes = await searchPrtsWiki({
                  query: typeof argObj.query === 'string' ? argObj.query : '',
                  ...(typeof argObj.assetKey === 'string' ? { assetKey: argObj.assetKey } : {}),
                  ...(typeof argObj.limit === 'number' ? { limit: argObj.limit } : {}),
                  fetchImpl,
                });
                cachedHit = wikiRes.cached;
                hitsCount = wikiRes.hits.length;
                isZeroHit = hitsCount === 0;
                outcome = { ok: true, result: wikiRes };
              }
            } else if (isVfsToolName(c.fnName)) {
              outcome = runVfsTool(c.fnName, c.parsedArgs, vfs, vfsState);
              if (outcome.ok && outcome.result && typeof outcome.result === 'object') {
                const r = outcome.result as {
                  matches?: unknown[];
                  hits?: unknown[];
                  entries?: unknown[];
                  lines?: unknown[];
                };
                if (c.fnName === 'vfs_grep') {
                  hitsCount = r.matches?.length ?? 0;
                  isZeroHit = hitsCount === 0;
                } else {
                  hitsCount = r.hits?.length ?? r.entries?.length ?? r.lines?.length ?? 1;
                }
              }
            } else {
              outcome = runTool(c.fnName as Parameters<typeof runTool>[0], c.parsedArgs, {
                index: catalogs.bundle.index,
                context: { history: [], memory: [] },
                ...(worldbookContext !== null &&
                Object.keys(worldbookContext.activePackLabels).length > 0
                  ? { worldbookPackLabels: worldbookContext.activePackLabels }
                  : {}),
              });
              if (outcome.ok) {
                if (Array.isArray(outcome.result)) {
                  hitsCount = outcome.result.length;
                  isZeroHit = hitsCount === 0;
                } else if (outcome.result && typeof outcome.result === 'object') {
                  const r = outcome.result as {
                    hits?: unknown[];
                    results?: Record<string, unknown>;
                  };
                  if (Array.isArray(r.hits)) {
                    hitsCount = r.hits.length;
                    isZeroHit = hitsCount === 0;
                  } else if (r.results && typeof r.results === 'object') {
                    hitsCount = Object.values(r.results).reduce<number>(
                      (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
                      0,
                    );
                    isZeroHit = hitsCount === 0;
                  }
                }
              }
            }
            readOnlyOutcomes.set(c.index, {
              outcome,
              cachedHit,
              hitsCount,
              isZeroHit,
              toolDurationMs: Date.now() - toolStartedAt,
            });
          }),
      );

      for (const c of parsedCalls) {
        let outcome: { ok: true; result: unknown } | { ok: false; error: string };
        let cachedHit = false;
        let hitsCount = 0;
        let isZeroHit = false;
        let toolDurationMs = 0;

        if (isDraftWriteToolName(c.fnName)) {
          const toolStartedAt = Date.now();
          if (draftStore === null) {
            outcome = { ok: false, error: '当前为快速通道模式，未启用增量写稿工具' };
          } else {
            const storeRes = draftStore.runTool(c.fnName, c.parsedArgs, {
              forceAcceptFinish: modelTurns >= maxAgentTurns - 1 || nearBudget,
            });
            outcome = storeRes.ok
              ? { ok: true, result: storeRes.result ?? { ok: true } }
              : storeRes.result !== undefined
                ? { ok: true, result: storeRes.result }
                : { ok: false, error: storeRes.error ?? 'draft_tool_error' };
            if (outcome.ok && outcome.result && typeof outcome.result === 'object') {
              const r = outcome.result as { totalBeats?: number };
              hitsCount = typeof r.totalBeats === 'number' ? r.totalBeats : 1;
            }
          }
          toolDurationMs = Date.now() - toolStartedAt;
        } else {
          const cached = readOnlyOutcomes.get(c.index);
          outcome = cached?.outcome ?? { ok: false, error: 'tool_execution_missing' };
          cachedHit = cached?.cachedHit ?? false;
          hitsCount = cached?.hitsCount ?? 0;
          isZeroHit = cached?.isZeroHit ?? false;
          toolDurationMs = cached?.toolDurationMs ?? 0;
        }

        const serialized = JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error });
        toolCallCount += 1;
        if (isZeroHit) zeroHitToolCalls += 1;
        approxContextTokens += estimateDeepSeekTokens(serialized);
        traceSteps.push({
          turn: modelTurns,
          kind: 'tool_call',
          toolName: c.fnName,
          argsPreview: c.rawArgs.slice(0, 260),
          durationMs: toolDurationMs,
          ok: outcome.ok,
          hits: hitsCount,
          ...(cachedHit ? { cached: true } : {}),
          resultPreview: serialized.slice(0, 360),
        });
        logger?.info('director', `Agent 工具调用：${c.fnName}`, {
          mesId: options.currentMesId ?? -1,
          turn: modelTurns,
          ok: outcome.ok,
          hits: hitsCount,
          cached: cachedHit,
          ms: toolDurationMs,
        });
        logger?.debug('director', `Agent 工具详情：${c.fnName}`, {
          args: c.rawArgs.slice(0, 220),
          result: serialized.slice(0, 240),
        });
        messages.push({
          role: 'tool',
          tool_call_id: c.tc?.id ?? `call_${modelTurns}_${c.index}`,
          content: serialized,
        });
      }

      if (draftStore?.isFinished()) {
        break;
      }

      if (
        modelTurns >= maxAgentTurns - 1 ||
        approxContextTokens >= Math.floor(maxContextTokens * 0.85)
      ) {
        messages.push({
          role: 'user',
          content:
            writeMode === 'incremental'
              ? '已接近本楼层轮次或上下文预算上限，请尽快用 append_beats 补完剩余锚点与末尾选项并调用 finish_script 完结。'
              : joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.runtime.convergenceHint),
        });
      }
    }

    let finalJsonl = '';
    let compiled: ReturnType<typeof compileFloorJsonl>;
    let repaired = false;
    let batchSizes: readonly number[] = [];
    let anchorCoverage: BrowserDirectorRunResult['anchorCoverage'];

    if (draftStore !== null && draftStore.getBeatCount() > 0) {
      const snap = draftStore.finalize();
      compiled = snap.compileResult;
      finalJsonl = snap.expandedJsonl || snap.jsonl;
      batchSizes = snap.batchSizes;
      if (snap.finishWarnings.length > 0) {
        runtimeWarnings.push(...snap.finishWarnings.map((w) => `[finish_script告警] ${w}`));
      }
      anchorCoverage = {
        total: snap.totalAnchors,
        referenced: snap.referencedAnchors,
        skipped: snap.skippedAnchors,
        covered: snap.coveredAnchors,
        ratio: Number(snap.coverageRatio.toFixed(4)),
        missingRanges: snap.missingRanges,
      };
    } else {
      finalJsonl = stripCodeFence(rawContent);
      compiled = compileFloorJsonl(finalJsonl);
      const formatFailed = compiled.stats.accepted === 0 || compiled.script.ops.length === 0;
      const quality = formatFailed
        ? null
        : evaluateFastPathQuality({ pretag: floorPrompt.pretag, compileResult: compiled });

      if (formatFailed || (quality !== null && !quality.passed)) {
        repaired = true;
        const userRepairContent = formatFailed
          ? renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.runtime.repairUserPrompt, {
              hint:
                compiled.repairHint ??
                buildRepairHint(1, [
                  ...catalogs.bundle.allowedAssets.backgrounds.slice(0, 2),
                  ...catalogs.bundle.allowedAssets.portraits.slice(0, 1),
                ]),
            })
          : (quality?.repairPrompt ?? '');
        messages.push(buildAssistantHistoryEntry(lastAssistantMsg, undefined, '(空输出)'));
        messages.push({ role: 'user', content: userRepairContent });
        const repairStart = Date.now();
        const repairData = await callChat(false, 0.1);
        const repairMs = Date.now() - repairStart;
        modelTurns += 1;
        const repairChoice = repairData.choices?.[0];
        const repairFinishReason =
          typeof repairChoice?.finish_reason === 'string' ? repairChoice.finish_reason : '';
        if (repairFinishReason.length > 0) {
          finishReasons.push(repairFinishReason);
        }
        if (repairFinishReason === 'length') {
          truncated = true;
          runtimeWarnings.push(
            `格式自修第 ${modelTurns} 轮输出仍触及长度上限（finish_reason="length"），输出可能不完整！`,
          );
        }
        const candidateJsonl = stripCodeFence(repairChoice?.message?.content ?? '');
        const candidateCompiled = compileFloorJsonl(candidateJsonl);
        if (candidateCompiled.stats.accepted > 0 && candidateCompiled.script.ops.length > 0) {
          finalJsonl = candidateJsonl;
          compiled = candidateCompiled;
        }
        traceSteps.push({
          turn: modelTurns,
          kind: 'format_repair',
          durationMs: repairMs,
          ...(repairFinishReason.length > 0 ? { finishReason: repairFinishReason } : {}),
          outputPreview: candidateJsonl.slice(0, 400),
        });
        logger?.warn('director', '导演输出触发 1 次定向自修复', {
          mesId: options.currentMesId ?? -1,
          ms: repairMs,
          reason: formatFailed ? 'format_failed' : (quality?.issues.join(';') ?? 'quality_gate'),
        });
      }

      if (compiled.expandedJsonl.length > 0) {
        finalJsonl = compiled.expandedJsonl;
      }
      const totalAnchors = floorPrompt.pretag.anchors.length;
      const refSet = new Set(compiled.referencedAnchors);
      const missingSet = new Set(
        floorPrompt.pretag.anchors.filter((a) => !refSet.has(a.id)).map((a) => a.id),
      );
      anchorCoverage = {
        total: totalAnchors,
        referenced: refSet.size,
        skipped: 0,
        covered: refSet.size,
        ratio: totalAnchors > 0 ? Number((refSet.size / totalAnchors).toFixed(4)) : 1,
        missingRanges: formatAnchorRanges(floorPrompt.pretag.anchors, missingSet),
      };
    }

    const seedOps = buildSeedOpsFromSnapshot(options.previousStage);
    const combinedOps: StageOp[] = [...seedOps, ...compiled.script.ops];
    const endState = stageAt(combinedOps, combinedOps.length - 1);
    const nextStageSnapshot = extractCompressedStageSnapshot(endState, catalogs.bundle);
    const latencyMs = Date.now() - startedAt;
    const allWarnings = [...runtimeWarnings, ...compiled.warnings];

    // 独立环形缓冲记录最近 3–5 次完整 Agent Trace（不进入 200 条轻量日志流，防大字符串常驻累积）
    logger?.recordDirectorTrace({
      mesId: options.currentMesId ?? null,
      mode,
      model: settings.model,
      modelTurns,
      toolCallCount,
      latencyMs,
      promptTokens,
      cacheHitTokens,
      completionTokens,
      repaired,
      truncated,
      userPromptPreview: floorPrompt.user,
      finalJsonlPreview: finalJsonl,
      steps: traceSteps,
    });

    return {
      mode,
      writeMode,
      model: settings.model,
      modelTurns,
      toolCallCount,
      zeroHitToolCalls,
      batchSizes,
      anchorCoverage,
      repaired,
      truncated,
      finishReasons,
      playerPortraitBlockedCount: compiled.playerPortraitBlockedCount,
      jsonl: finalJsonl,
      userPrompt: floorPrompt.user,
      trace: traceSteps,
      script: compiled.script,
      seedOps,
      playableScript: { irVersion: 1, source: 'annotations', ops: combinedOps },
      nextStageSnapshot,
      scratchpadNote: compiled.scratchpadNote,
      warnings: allWarnings,
      infos: compiled.infos,
      usage: { promptTokens, completionTokens, totalTokens, cacheHitTokens, reasoningTokens },
      latencyMs,
    };
  } finally {
    // 导演流程结束（含异常/取消）立刻释放临时聊天 VFS 与大字符串引用，防止酒馆内存累积
    vfs.dispose();
    messages.length = 0;
  }
}
