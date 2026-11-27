/**
 * 本地 DeepSeek / OpenAI 兼容导演执行器（仅供 `scripts/playground/server.mjs` 复用）。
 * - 复用生产构建产物 `dist/tavernhelper/index.js` 中的纯逻辑（零重复实现）；
 * - 严格按楼层无状态执行：静态 System Prompt（KV Cache 友好）+ 上一楼压缩快照 + 当前楼正文；
 * - 受控微 Agent：Tool Call 最多 2-3 轮，格式自修复最多 1 轮；
 * - 严禁日志打印或回传 API Key；可选读取本地 `.env.local` 默认配置（已在 .gitignore 忽略）。
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_API_BASE = 'https://api.deepseek.com/v1';
const DEFAULT_MODEL = 'deepseek-chat';
const REQUEST_TIMEOUT_MS = 240_000;

let coreModulePromise = null;
let bundleCachePromise = null;
let compactIndexCache = null;

async function readOptionalJson(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 从仓库根目录 `.env.local` 解析可选本地配置（永不落盘、永不对外回传密钥）。 */
export async function readLocalEnvConfig(rootDir) {
  const envMap = {};
  try {
    const raw = await readFile(path.join(rootDir, '.env.local'), 'utf8');
    for (const rawLine of raw.split(/\r?\n/u)) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      envMap[key] = val;
    }
  } catch {
    // 无 .env.local 属正常情况
  }

  const pick = (...keys) => {
    for (const k of keys) {
      const fromProcess = process.env[k];
      if (typeof fromProcess === 'string' && fromProcess.trim().length > 0) {
        return fromProcess.trim();
      }
      const fromFile = envMap[k];
      if (typeof fromFile === 'string' && fromFile.trim().length > 0) {
        return fromFile.trim();
      }
    }
    return '';
  };

  return {
    apiBase:
      pick('ARK_DIRECTOR_API_BASE', 'DEEPSEEK_API_BASE', 'OPENAI_BASE_URL') || DEFAULT_API_BASE,
    apiKey: pick('ARK_DIRECTOR_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY'),
    model: pick('ARK_DIRECTOR_MODEL', 'DEEPSEEK_MODEL') || DEFAULT_MODEL,
  };
}

async function loadCoreModule(rootDir) {
  if (coreModulePromise === null) {
    const esmPath = path.join(rootDir, 'dist', 'tavernhelper', 'index.js');
    coreModulePromise = import(pathToFileURL(esmPath).href);
  }
  return coreModulePromise;
}

export async function getDirectorBundleAndIndexes(rootDir) {
  if (bundleCachePromise === null) {
    bundleCachePromise = (async () => {
      const core = await loadCoreModule(rootDir);
      const distDir = path.join(rootDir, 'dist');
      const genDir = path.join(rootDir, 'data', 'generated');

      // 优先复用生产构建生成的 dist/runtime-catalogs.json（含旁路去重 + groups.sceneUsage + 1,081 背景全集）
      const [runtimePkg, distBgSem, distFaceEmotions] = await Promise.all([
        readOptionalJson(path.join(distDir, 'runtime-catalogs.json')),
        readOptionalJson(path.join(distDir, 'background_semantics.json')),
        readOptionalJson(path.join(distDir, 'face_emotions.json')),
      ]);

      let bundle = null;
      if (runtimePkg && core.isRuntimeCatalogPackage(runtimePkg)) {
        const expanded = core.expandRuntimeCatalogPackage(runtimePkg, {
          backgroundSemantics: core.tryParseBackgroundSemanticsFile(distBgSem),
          faceEmotions: core.tryParseFaceEmotionsFile(distFaceEmotions),
        });
        bundle = expanded.bundle;
      } else {
        const [
          rawChars,
          rawBgs,
          rawBgms,
          rawSfx,
          rawCgs,
          rawLayouts,
          rawFaceEmotions,
          rawBgSemantics,
        ] = await Promise.all([
          readFile(path.join(genDir, 'character_catalog.json'), 'utf8').then(JSON.parse),
          readFile(path.join(genDir, 'background_catalog.json'), 'utf8').then(JSON.parse),
          readFile(path.join(genDir, 'bgm_catalog.json'), 'utf8').then(JSON.parse),
          readOptionalJson(path.join(genDir, 'sfx_catalog.json')),
          readOptionalJson(path.join(genDir, 'cg_catalog.json')),
          readOptionalJson(path.join(genDir, 'portrait_layouts.json')),
          readOptionalJson(path.join(genDir, 'face_emotions.json')),
          readOptionalJson(path.join(genDir, 'background_semantics.json')),
        ]);

        const characters = core.parseCharacterCatalogFile(rawChars);
        const backgrounds = core.parseBackgroundCatalogFile(rawBgs);
        const bgms = core.parseBgmCatalogFile(rawBgms);
        const sfx = rawSfx ? core.parseSfxCatalogFile(rawSfx) : null;
        const cgs = rawCgs ? core.parseCgCatalogFile(rawCgs) : null;
        const portraitLayouts = rawLayouts ? core.parsePortraitLayoutsFile(rawLayouts) : null;
        const faceEmotions = core.tryParseFaceEmotionsFile(rawFaceEmotions);
        const backgroundSemantics = core.tryParseBackgroundSemanticsFile(rawBgSemantics);

        bundle = core.buildDirectorCatalogBundle({
          characters,
          backgrounds,
          bgms,
          sfx,
          cgs,
          portraitLayouts,
          faceEmotions,
          backgroundSemantics,
        });
      }

      const tiered = core.buildCompactDirectorIndex(bundle, 'tiered');
      const full = core.buildCompactDirectorIndex(bundle, 'full');
      compactIndexCache = { tiered, full };
      return { core, bundle, indexes: compactIndexCache };
    })().catch((err) => {
      bundleCachePromise = null;
      throw err;
    });
  }
  return bundleCachePromise;
}

/** 清理模型偶发包裹的 ```jsonl ... ``` 围栏，仅提取正文行。 */
function stripCodeFence(raw) {
  const trimmed = String(raw ?? '').trim();
  const fenced = /^```(?:jsonl|json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function normalizeEndpoint(apiBase) {
  const clean = String(apiBase || DEFAULT_API_BASE)
    .trim()
    .replace(/\/+$/u, '');
  if (clean.endsWith('/chat/completions')) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

function addUsage(acc, rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return;
  }
  const prompt = Number(rawUsage.prompt_tokens ?? 0);
  const completion = Number(rawUsage.completion_tokens ?? 0);
  const total = Number(rawUsage.total_tokens ?? prompt + completion);
  const cacheHit = Number(
    rawUsage.prompt_cache_hit_tokens ?? rawUsage.prompt_tokens_details?.cached_tokens ?? 0,
  );
  const cacheMiss = Number(rawUsage.prompt_cache_miss_tokens ?? Math.max(0, prompt - cacheHit));
  if (Number.isFinite(prompt)) acc.promptTokens += prompt;
  if (Number.isFinite(completion)) acc.completionTokens += completion;
  if (Number.isFinite(total)) acc.totalTokens += total;
  if (Number.isFinite(cacheHit)) acc.cacheHitTokens += cacheHit;
  if (Number.isFinite(cacheMiss)) acc.cacheMissTokens += cacheMiss;
}

async function callOpenAiChat({ endpoint, apiKey, model, messages, tools, temperature }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const body = {
      model,
      messages,
      temperature:
        typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.2,
      ...(Array.isArray(tools) && tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
    };
    const headers = {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await resp.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 保留原始片段用于报错
    }
    if (!resp.ok) {
      const msg =
        parsed?.error?.message ?? parsed?.message ?? text.slice(0, 240) ?? `HTTP ${resp.status}`;
      throw new Error(`导演模型接口返回 HTTP ${resp.status}：${msg}`);
    }
    if (!parsed || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
      throw new Error('导演模型响应缺少 choices[0]');
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export async function getDirectorMeta(rootDir) {
  const [envCfg, { bundle, indexes, core }] = await Promise.all([
    readLocalEnvConfig(rootDir),
    getDirectorBundleAndIndexes(rootDir),
  ]);
  const sampleTiered = core.buildDirectorFloorPrompt({
    compactIndex: indexes.tiered,
    prose: '',
    previousStage: null,
  });
  const sampleFull = core.buildDirectorFloorPrompt({
    compactIndex: indexes.full,
    prose: '',
    previousStage: null,
  });
  return {
    defaultApiBase: envCfg.apiBase,
    defaultModel: envCfg.model,
    hasEnvApiKey: envCfg.apiKey.length > 0,
    catalogStats: bundle.stats,
    indexStats: {
      tiered: {
        ...indexes.tiered.stats,
        estimatedSystemTokens: sampleTiered.estimatedSystemTokens,
      },
      full: {
        ...indexes.full.stats,
        estimatedSystemTokens: sampleFull.estimatedSystemTokens,
      },
    },
  };
}

export async function getCompactIndexPreview(rootDir, mode) {
  const selectedMode = mode === 'tiered' ? 'tiered' : 'full';
  const { indexes, core } = await getDirectorBundleAndIndexes(rootDir);
  const compact = indexes[selectedMode];
  const prompt = core.buildDirectorFloorPrompt({
    compactIndex: compact,
    prose: '',
    previousStage: null,
  });
  return {
    mode: selectedMode,
    stats: compact.stats,
    estimatedSystemTokens: prompt.estimatedSystemTokens,
    previewHead: compact.text.slice(0, 2400),
    totalChars: compact.text.length,
  };
}

/**
 * 执行一次按楼层无状态导演调度（支持真实 OpenAI/DeepSeek 端点与本地 mock 端点）。
 */
export async function runDirectorFloor(rootDir, requestBody) {
  const startedAt = Date.now();
  const prose = typeof requestBody?.prose === 'string' ? requestBody.prose.trim() : '';
  if (prose.length === 0) {
    throw new Error('prose 不能为空');
  }
  const mode = requestBody?.mode === 'tiered' ? 'tiered' : 'full';
  const previousStage =
    requestBody?.previousStage && typeof requestBody.previousStage === 'object'
      ? requestBody.previousStage
      : null;

  const [envCfg, { core, bundle, indexes }] = await Promise.all([
    readLocalEnvConfig(rootDir),
    getDirectorBundleAndIndexes(rootDir),
  ]);

  const apiBase =
    typeof requestBody?.apiBase === 'string' && requestBody.apiBase.trim().length > 0
      ? requestBody.apiBase.trim()
      : envCfg.apiBase;
  const apiKey =
    typeof requestBody?.apiKey === 'string' && requestBody.apiKey.trim().length > 0
      ? requestBody.apiKey.trim()
      : envCfg.apiKey;
  const model =
    typeof requestBody?.model === 'string' && requestBody.model.trim().length > 0
      ? requestBody.model.trim()
      : envCfg.model;
  const maxAgentTurns = core.clampMaxAgentTurns(
    typeof requestBody?.maxAgentTurns === 'number'
      ? requestBody.maxAgentTurns
      : typeof requestBody?.maxToolTurns === 'number'
        ? requestBody.maxToolTurns
        : core.DEFAULT_MAX_AGENT_TURNS,
  );
  const maxContextTokens = core.clampMaxContextTokens(
    typeof requestBody?.maxContextTokens === 'number'
      ? requestBody.maxContextTokens
      : core.DEFAULT_MAX_CONTEXT_TOKENS,
  );
  const enablePrtsWikiSearch = requestBody?.enablePrtsWikiSearch !== false;
  const temperature = typeof requestBody?.temperature === 'number' ? requestBody.temperature : 0.2;

  const endpoint = normalizeEndpoint(apiBase);
  const isLocalHost = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//iu.test(endpoint);
  if (!apiKey && !isLocalHost) {
    throw new Error(
      '缺少 API Key：请在测试台输入或在仓库根目录 .env.local 配置 ARK_DIRECTOR_API_KEY / DEEPSEEK_API_KEY',
    );
  }

  const compactIndex = indexes[mode];
  const floorPrompt = core.buildDirectorFloorPrompt({
    compactIndex,
    prose,
    previousStage,
    maxAgentTurns,
    directorScratchpad:
      typeof requestBody?.directorScratchpad === 'string' ? requestBody.directorScratchpad : null,
  });

  const vfs = core.buildDirectorVfs({
    bundle,
    includeCatalogTsv: mode === 'tiered',
    recentFloors: Array.isArray(requestBody?.recentFloors) ? requestBody.recentFloors : [],
  });
  const vfsState = core.createVfsToolExecutionState();
  const availableTools = core.getDirectorToolsForMode(mode, { enablePrtsWikiSearch });

  const messages = [
    { role: 'system', content: floorPrompt.system },
    { role: 'user', content: floorPrompt.user },
  ];
  const trace = [];
  const usage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheMissTokens: 0,
  };

  let rawContent = '';
  let modelTurns = 0;
  let finalJsonl = '';
  let compiled = null;
  let repaired = false;

  const initialActors = Array.isArray(previousStage?.actors) ? previousStage.actors : undefined;
  const compileOnce = (text) =>
    core.compileFromAnnotations({
      jsonl: stripCodeFence(text),
      allowedAssets: bundle.allowedAssets,
      emotionMap: bundle.emotionMap,
      resolvePortrait: bundle.resolvePortraitRef,
      matchSpeakerToPortrait: bundle.matchSpeakerToPortrait,
      resolvePortraitEntity: (id) => bundle.packMeta[id]?.entityId ?? null,
      ...(initialActors ? { initialActors } : {}),
      silentMissingEmotionMap: true,
    });

  const estimateMessagesTokens = () => {
    let total = 0;
    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        total += core.estimateDeepSeekTokens(msg.content);
      }
    }
    return total;
  };

  try {
    // 软上下文预算控制 + 显式工具轮次上限（full 模式保留 VFS /chat+/docs + search_prts_wiki）
    for (let turn = 0; turn < maxAgentTurns; turn += 1) {
      const nearBudget = estimateMessagesTokens() >= Math.floor(maxContextTokens * 0.85);
      const isLastTurn = turn >= maxAgentTurns - 1;
      const allowTools = availableTools.length > 0 && !isLastTurn && !nearBudget;
      const turnStart = Date.now();
      const data = await callOpenAiChat({
        endpoint,
        apiKey,
        model,
        messages,
        tools: allowTools ? availableTools : undefined,
        temperature,
      });
      const turnDurationMs = Date.now() - turnStart;
      modelTurns += 1;
      addUsage(usage, data.usage);

      const assistantMsg = data.choices[0]?.message ?? {};
      const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];
      const hasTools = allowTools && toolCalls.length > 0;
      rawContent = typeof assistantMsg.content === 'string' ? assistantMsg.content : '';

      trace.push({
        step: `model_turn_${modelTurns}`,
        turn: modelTurns,
        durationMs: turnDurationMs,
        hasToolCalls: hasTools,
        toolCallCount: toolCalls.length,
        phaseAfter: hasTools ? 'tool_calls' : 'final',
        ...(rawContent.length > 0 ? { outputPreview: rawContent.slice(0, 400) } : {}),
      });

      if (!hasTools) {
        break;
      }

      messages.push({
        role: 'assistant',
        content: assistantMsg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const fnName = tc?.function?.name ?? '';
        let parsedArgs = {};
        try {
          parsedArgs =
            typeof tc?.function?.arguments === 'string' && tc.function.arguments.trim().length > 0
              ? JSON.parse(tc.function.arguments)
              : {};
        } catch {
          parsedArgs = null;
        }

        let outcome;
        if (fnName === 'search_prts_wiki') {
          const rec =
            parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs)
              ? parsedArgs
              : {};
          const res = await core.searchPrtsWiki({
            query: typeof rec.query === 'string' ? rec.query : '',
            assetKey: typeof rec.assetKey === 'string' ? rec.assetKey : undefined,
            limit: typeof rec.limit === 'number' ? rec.limit : 3,
            indexedDB: null,
          });
          outcome = { ok: true, result: res };
        } else if (core.isVfsToolName(fnName)) {
          outcome = core.runVfsTool(fnName, parsedArgs, vfs, vfsState);
        } else {
          outcome = core.runTool(fnName, parsedArgs, {
            index: bundle.index,
            context: { history: [], memory: [] },
          });
        }

        const serialized = JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error });
        const capped =
          serialized.length > 2_000 ? `${serialized.slice(0, 1_960)}... [truncated]` : serialized;

        trace.push({
          step: 'tool_call',
          turn: modelTurns,
          name: fnName,
          args: parsedArgs,
          ok: outcome.ok,
          hits: outcome.ok && Array.isArray(outcome.result) ? outcome.result.length : 0,
          resultPreview: capped.slice(0, 320),
        });
        messages.push({
          role: 'tool',
          tool_call_id: tc.id ?? `call_${trace.length}`,
          content: capped,
        });
      }

      const nextNearBudget = estimateMessagesTokens() >= Math.floor(maxContextTokens * 0.85);
      if (turn + 1 >= maxAgentTurns - 1 || nextNearBudget) {
        messages.push({
          role: 'user',
          content: core.joinPromptLines(core.DEFAULT_DIRECTOR_PROMPTS.runtime.convergenceHint),
        });
      }
    }

    finalJsonl = stripCodeFence(rawContent);
    compiled = compileOnce(finalJsonl);

    // 格式自修复硬上限：最多 1 轮
    if (compiled.stats.accepted === 0 || compiled.script.ops.length === 0) {
      repaired = true;
      const hint =
        compiled.repairHint ??
        core.buildRepairHint(1, [
          ...bundle.allowedAssets.backgrounds.slice(0, 2),
          ...bundle.allowedAssets.portraits.slice(0, 1),
        ]);
      messages.push({ role: 'assistant', content: rawContent || '(空输出)' });
      messages.push({
        role: 'user',
        content: core.renderPromptTemplate(core.DEFAULT_DIRECTOR_PROMPTS.runtime.repairUserPrompt, {
          hint,
        }),
      });
      const repairData = await callOpenAiChat({
        endpoint,
        apiKey,
        model,
        messages,
        tools: undefined,
        temperature: 0.1,
      });
      modelTurns += 1;
      addUsage(usage, repairData.usage);
      const repairedText = repairData.choices[0]?.message?.content ?? '';
      trace.push({ step: 'format_repair', attempted: true });
      finalJsonl = stripCodeFence(repairedText);
      compiled = compileOnce(finalJsonl);
    }
  } finally {
    // 单楼完成后立刻释放临时 VFS 虚拟文件与会话消息数组，杜绝常驻内存膨胀
    vfs.dispose();
    messages.length = 0;
  }

  // 计算本楼播完后的压缩舞台快照（继承上一楼未改动状态），供下一楼无缝接力
  const seedOps = [];
  if (previousStage?.backgroundId) {
    seedOps.push({ op: 'stage.background', id: previousStage.backgroundId });
  }
  if (previousStage?.bgmKey) {
    seedOps.push({ op: 'audio.bgm', key: previousStage.bgmKey });
  }
  if (Array.isArray(previousStage?.actors)) {
    for (const actor of previousStage.actors) {
      if (
        actor &&
        (actor.slot === 0 || actor.slot === 1 || actor.slot === 2 || actor.slot === 3) &&
        typeof actor.portraitId === 'string' &&
        actor.portraitId.length > 0
      ) {
        seedOps.push({ op: 'actor.enter', slot: actor.slot, portraitId: actor.portraitId });
      }
    }
  }
  const combinedOps = [...seedOps, ...compiled.script.ops];
  const endState = core.stageAt(combinedOps, combinedOps.length - 1);
  const nextStageSnapshot = core.extractCompressedStageSnapshot(endState, bundle);
  const playableScript = {
    irVersion: 1,
    source: 'annotations',
    ops: combinedOps,
  };

  const cacheHitRate =
    usage.promptTokens > 0
      ? Number(((usage.cacheHitTokens / usage.promptTokens) * 100).toFixed(1))
      : 0;

  return {
    ok: true,
    mode,
    model,
    repaired,
    modelTurns,
    toolCallCount: trace.filter((item) => item.step === 'tool_call').length,
    jsonl: finalJsonl,
    userPrompt: floorPrompt.user,
    script: compiled.script,
    seedOps,
    playableScript,
    stats: compiled.stats,
    warnings: compiled.warnings,
    infos: compiled.infos,
    trace,
    usage: {
      ...usage,
      cacheHitRate,
      estimatedSystemTokens: floorPrompt.estimatedSystemTokens,
      estimatedUserTokens: floorPrompt.estimatedUserTokens,
    },
    nextStageSnapshot,
    latencyMs: Date.now() - startedAt,
  };
}
