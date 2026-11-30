/**
 * 本地 DeepSeek / OpenAI 兼容导演执行器（仅供 `scripts/playground/server.mjs` 复用）。
 * - 复用生产构建产物 `dist/tavernhelper/index.js` 中的纯逻辑（零重复实现）；
 * - 严格按楼层无状态执行：静态 System Prompt（KV Cache 友好）+ 上一楼压缩快照 + 当前楼正文；
 * - 受控微 Agent：Tool Call 最多 2-3 轮，格式自修复最多 1 轮；
 * - 严禁日志打印或回传 API Key；可选读取本地 `.env.local` 默认配置（已在 .gitignore 忽略）。
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_API_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';
const REQUEST_TIMEOUT_MS = 480_000;

let coreModulePromise = null;
let bundleCachePromise = null;
let bundleCacheStamp = '';
let compactIndexCache = null;

async function computeDistCatalogStamp(rootDir) {
  const distDir = path.join(rootDir, 'dist');
  const probes = [
    'runtime-catalogs.json',
    'sfx_semantics.json',
    'worldbook_portrait_map.json',
    'bgm_semantics.json',
    'generic_npc_semantics.json',
  ];
  const parts = await Promise.all(
    probes.map(async (name) => {
      try {
        const st = await stat(path.join(distDir, name));
        return `${name}:${st.mtimeMs}:${st.size}`;
      } catch {
        return `${name}:0`;
      }
    }),
  );
  return parts.join('|');
}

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
  const currentStamp = await computeDistCatalogStamp(rootDir);
  if (bundleCachePromise !== null && currentStamp !== bundleCacheStamp) {
    bundleCachePromise = null;
    compactIndexCache = null;
  }
  if (bundleCachePromise === null) {
    bundleCacheStamp = currentStamp;
    bundleCachePromise = (async () => {
      const core = await loadCoreModule(rootDir);
      const distDir = path.join(rootDir, 'dist');
      const genDir = path.join(rootDir, 'data', 'generated');

      // 优先复用生产构建生成的 dist/runtime-catalogs.json（含旁路去重 + groups.sceneUsage + 全量语义 + 世界书映射）
      const [
        runtimePkg,
        distBgSem,
        distFaceEmotions,
        distBgmSem,
        distGenericNpcSem,
        distSfxSem,
        distWorldbookMap,
      ] = await Promise.all([
        readOptionalJson(path.join(distDir, 'runtime-catalogs.json')),
        readOptionalJson(path.join(distDir, 'background_semantics.json')),
        readOptionalJson(path.join(distDir, 'face_emotions.json')),
        readOptionalJson(path.join(distDir, 'bgm_semantics.json')),
        readOptionalJson(path.join(distDir, 'generic_npc_semantics.json')),
        readOptionalJson(path.join(distDir, 'sfx_semantics.json')),
        readOptionalJson(path.join(distDir, 'worldbook_portrait_map.json')),
      ]);

      let bundle = null;
      let coverageStats = null;
      let worldbookPortraitMap = null;
      if (runtimePkg && core.isRuntimeCatalogPackage(runtimePkg)) {
        const expanded = core.expandRuntimeCatalogPackage(runtimePkg, {
          backgroundSemantics: core.tryParseBackgroundSemanticsFile(distBgSem),
          faceEmotions: core.tryParseFaceEmotionsFile(distFaceEmotions),
          bgmSemantics: core.tryParseBgmSemanticsFile(distBgmSem),
          genericNpcSemantics: core.tryParseGenericNpcSemanticsFile(distGenericNpcSem),
          sfxSemantics: core.tryParseSfxSemanticsFile(distSfxSem),
          worldbookPortraitMap: core.tryParseWorldbookPortraitMapFile(distWorldbookMap),
        });
        bundle = expanded.bundle;
        coverageStats = expanded.coverageStats;
        worldbookPortraitMap = expanded.worldbookPortraitMap;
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
          rawBgmSemantics,
          rawGenericNpcSemantics,
          rawSfxSemantics,
        ] = await Promise.all([
          readFile(path.join(genDir, 'character_catalog.json'), 'utf8').then(JSON.parse),
          readFile(path.join(genDir, 'background_catalog.json'), 'utf8').then(JSON.parse),
          readFile(path.join(genDir, 'bgm_catalog.json'), 'utf8').then(JSON.parse),
          readOptionalJson(path.join(genDir, 'sfx_catalog.json')),
          readOptionalJson(path.join(genDir, 'cg_catalog.json')),
          readOptionalJson(path.join(genDir, 'portrait_layouts.json')),
          readOptionalJson(path.join(genDir, 'face_emotions.json')),
          readOptionalJson(path.join(genDir, 'background_semantics.json')),
          readOptionalJson(path.join(genDir, 'bgm_semantics.json')),
          readOptionalJson(path.join(genDir, 'generic_npc_semantics.json')),
          readOptionalJson(path.join(genDir, 'sfx_semantics.json')),
        ]);

        const characters = core.parseCharacterCatalogFile(rawChars);
        const backgrounds = core.parseBackgroundCatalogFile(rawBgs);
        const bgms = core.parseBgmCatalogFile(rawBgms);
        const sfx = rawSfx ? core.parseSfxCatalogFile(rawSfx) : null;
        const cgs = rawCgs ? core.parseCgCatalogFile(rawCgs) : null;
        const portraitLayouts = rawLayouts ? core.parsePortraitLayoutsFile(rawLayouts) : null;
        const faceEmotions = core.tryParseFaceEmotionsFile(rawFaceEmotions);
        const backgroundSemantics = core.tryParseBackgroundSemanticsFile(rawBgSemantics);
        const bgmSemantics = core.tryParseBgmSemanticsFile(rawBgmSemantics);
        const genericNpcSemantics = core.tryParseGenericNpcSemanticsFile(rawGenericNpcSemantics);
        const sfxSemantics = core.tryParseSfxSemanticsFile(rawSfxSemantics);

        bundle = core.buildDirectorCatalogBundle({
          characters,
          backgrounds,
          bgms,
          sfx,
          cgs,
          portraitLayouts,
          faceEmotions,
          backgroundSemantics,
          bgmSemantics,
          genericNpcSemantics,
          sfxSemantics,
        });
      }

      const tiered = core.buildCompactDirectorIndex(bundle, 'tiered');
      const full = core.buildCompactDirectorIndex(bundle, 'full');
      compactIndexCache = { tiered, full };
      return { core, bundle, indexes: compactIndexCache, coverageStats, worldbookPortraitMap };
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
  const reasoning = Number(rawUsage.completion_tokens_details?.reasoning_tokens ?? 0);
  if (Number.isFinite(prompt)) acc.promptTokens += prompt;
  if (Number.isFinite(completion)) acc.completionTokens += completion;
  if (Number.isFinite(total)) acc.totalTokens += total;
  if (Number.isFinite(cacheHit)) acc.cacheHitTokens += cacheHit;
  if (Number.isFinite(cacheMiss)) acc.cacheMissTokens += cacheMiss;
  if (Number.isFinite(reasoning)) acc.reasoningTokens += reasoning;
}

function buildAssistantHistoryEntry(msg, toolCalls, fallbackContent) {
  const entry = {
    role: 'assistant',
    content: msg?.content ?? fallbackContent ?? null,
  };
  if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.length > 0) {
    entry.reasoning_content = msg.reasoning_content;
  }
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    entry.tool_calls = toolCalls;
  }
  return entry;
}

async function callOpenAiChat({
  endpoint,
  apiKey,
  model,
  messages,
  tools,
  allowTools,
  temperature,
  omitTemperature,
  reasoningEffort,
  maxOutputTokens,
}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const body = {
      model,
      messages,
      ...(!omitTemperature
        ? {
            temperature:
              typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.2,
          }
        : {}),
      ...(typeof reasoningEffort === 'string' && reasoningEffort.length > 0
        ? { reasoning_effort: reasoningEffort }
        : {}),
      ...(typeof maxOutputTokens === 'number' && maxOutputTokens > 0
        ? { max_tokens: maxOutputTokens }
        : {}),
      ...(Array.isArray(tools) && tools.length > 0
        ? { tools, tool_choice: allowTools ? 'auto' : 'none' }
        : {}),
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
  const [envCfg, { bundle, indexes, core, coverageStats }] = await Promise.all([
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
    coverageStats,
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
  const maxOutputTokens = core.clampMaxOutputTokens(
    typeof requestBody?.maxOutputTokens === 'number' ? requestBody.maxOutputTokens : 0,
  );
  const reasoningEffort = core.normalizeReasoningEffort(requestBody?.reasoningEffort);
  const omitTemperature = core.shouldOmitTemperature(model, reasoningEffort);
  const enablePrtsWikiSearch = requestBody?.enablePrtsWikiSearch !== false;
  const temperature = typeof requestBody?.temperature === 'number' ? requestBody.temperature : 0.2;
  const userPersona =
    typeof requestBody?.userPersona === 'string' && requestBody.userPersona.trim().length > 0
      ? requestBody.userPersona.trim().slice(0, 4000)
      : '';
  const hasUserPersona = userPersona.length > 0;
  const playerNamesSet = new Set(['{{user}}']);
  if (typeof requestBody?.userName === 'string' && requestBody.userName.trim().length > 0) {
    playerNamesSet.add(requestBody.userName.trim());
  }
  if (Array.isArray(requestBody?.playerNames)) {
    for (const item of requestBody.playerNames) {
      if (typeof item === 'string' && item.trim().length > 0) {
        playerNamesSet.add(item.trim());
      }
    }
  }
  const effectivePlayerNames = [...playerNamesSet];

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
    hasUserPersona,
    ...(requestBody?.writeMode === 'fast' || requestBody?.writeMode === 'incremental'
      ? { writeMode: requestBody.writeMode }
      : {}),
    ...(requestBody?.variables !== undefined ? { variables: requestBody.variables } : {}),
    directorScratchpad:
      typeof requestBody?.directorScratchpad === 'string' ? requestBody.directorScratchpad : null,
  });
  const writeMode = floorPrompt.writeMode;

  const vfs = core.buildDirectorVfs({
    bundle,
    includeCatalogTsv: mode === 'tiered',
    recentFloors: Array.isArray(requestBody?.recentFloors) ? requestBody.recentFloors : [],
    ...(typeof requestBody?.currentMesId === 'number'
      ? { currentMesId: requestBody.currentMesId }
      : {}),
    ...(writeMode === 'incremental'
      ? { currentFloorMarkdown: floorPrompt.pretag.formattedCurrentFloorVfs }
      : {}),
    ...(hasUserPersona ? { userPersona } : {}),
  });
  const vfsMountedFiles = Object.keys(vfs.files);
  const vfsState = core.createVfsToolExecutionState();
  const availableTools = core.getDirectorToolsForMode(mode, {
    enablePrtsWikiSearch,
    writeMode,
  });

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
    reasoningTokens: 0,
  };

  let rawContent = '';
  let lastAssistantMsg = {};
  let modelTurns = 0;
  let zeroHitToolCalls = 0;
  let finalJsonl = '';
  let compiled = null;
  let repaired = false;
  let truncated = false;
  let batchSizes = [];
  let anchorCoverage = {
    total: floorPrompt.pretag.anchors.length,
    referenced: 0,
    skipped: 0,
    covered: 0,
    ratio: 1,
    missingRanges: [],
  };
  const finishReasons = [];
  const runtimeWarnings = [];

  const initialActors = Array.isArray(previousStage?.actors) ? previousStage.actors : undefined;
  const customPortrait =
    typeof requestBody?.userCustomPortraitId === 'string'
      ? requestBody.userCustomPortraitId
      : typeof requestBody?.boundPlayerPortrait === 'string'
        ? requestBody.boundPlayerPortrait
        : undefined;
  const compileBase = {
    allowedAssets: bundle.allowedAssets,
    emotionMap: bundle.emotionMap,
    resolvePortrait: bundle.resolvePortraitRef,
    matchSpeakerToPortrait: bundle.matchSpeakerToPortrait,
    resolvePortraitEntity: (id) => bundle.packMeta[id]?.entityId ?? null,
    isGenericNpcPortrait: bundle.isGenericNpcPortrait,
    playerNames: effectivePlayerNames,
    ...(customPortrait !== undefined ? { userCustomPortraitId: customPortrait } : {}),
    ...(typeof requestBody?.isUserDoctor === 'boolean'
      ? { isUserDoctor: requestBody.isUserDoctor }
      : {}),
    ...(initialActors ? { initialActors } : {}),
    silentMissingEmotionMap: true,
  };
  const compileOnce = (text) =>
    core.compileFromAnnotations({
      ...compileBase,
      jsonl: stripCodeFence(text),
      anchors: floorPrompt.pretag.anchorMap,
    });
  const draftStore =
    writeMode === 'incremental'
      ? core.createDraftBeatStore({
          pretag: floorPrompt.pretag,
          compileBase,
          isFirstFloor: !previousStage?.backgroundId,
        })
      : null;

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
    // 软上下文预算控制 + 显式工具轮次上限（全程保留 tools 数组、仅切换 tool_choice 保护 KV Cache）
    for (let turn = 0; turn < maxAgentTurns; turn += 1) {
      const nearBudget = estimateMessagesTokens() >= Math.floor(maxContextTokens * 0.85);
      const isLastTurn = turn >= maxAgentTurns - 1;
      const allowTools =
        availableTools.length > 0 && (writeMode === 'incremental' || (!isLastTurn && !nearBudget));
      const turnStart = Date.now();
      const data = await callOpenAiChat({
        endpoint,
        apiKey,
        model,
        messages,
        tools: availableTools,
        allowTools,
        temperature,
        omitTemperature,
        reasoningEffort,
        maxOutputTokens,
      });
      const turnDurationMs = Date.now() - turnStart;
      modelTurns += 1;
      addUsage(usage, data.usage);

      const choice = data.choices[0] ?? {};
      const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : '';
      if (finishReason.length > 0) {
        finishReasons.push(finishReason);
      }
      const assistantMsg = choice.message ?? {};
      lastAssistantMsg = assistantMsg;
      const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];
      const hasTools = allowTools && toolCalls.length > 0;
      rawContent = typeof assistantMsg.content === 'string' ? assistantMsg.content : '';

      if (finishReason === 'length') {
        truncated = true;
        const limitDesc = maxOutputTokens > 0 ? `max_tokens=${maxOutputTokens}` : '服务端输出上限';
        runtimeWarnings.push(
          `第 ${modelTurns} 轮模型输出触及 ${limitDesc} 被截断（finish_reason="length"），楼层后半段剧情可能缺失！`,
        );
      }

      trace.push({
        step: `model_turn_${modelTurns}`,
        turn: modelTurns,
        durationMs: turnDurationMs,
        hasToolCalls: hasTools,
        toolCallCount: toolCalls.length,
        ...(finishReason.length > 0 ? { finishReason } : {}),
        ...(typeof assistantMsg.reasoning_content === 'string' &&
        assistantMsg.reasoning_content.length > 0
          ? { reasoningChars: assistantMsg.reasoning_content.length }
          : {}),
        ...(toolCalls.length > 0
          ? { toolNames: toolCalls.map((tc) => tc?.function?.name ?? '') }
          : {}),
        phaseAfter: hasTools ? 'tool_calls' : 'final',
        turnUsage: data.usage ?? null,
        ...(rawContent.length > 0 ? { outputPreview: rawContent.slice(0, 800) } : {}),
      });

      if (!hasTools) {
        break;
      }

      messages.push(buildAssistantHistoryEntry(assistantMsg, toolCalls));

      // 只读工具并发执行，增量写稿工具按原 tool_calls 顺序串行写入 DraftBeatStore
      const parsedCalls = toolCalls.map((tc, idx) => {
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
        return { tc, idx, fnName, parsedArgs };
      });

      const readOnlyMap = new Map();
      await Promise.all(
        parsedCalls
          .filter((c) => !core.isDraftWriteToolName(c.fnName))
          .map(async (c) => {
            const tcStart = Date.now();
            let outcome;
            let hitsCount = 0;
            let isZeroHit = false;
            if (c.fnName === 'search_prts_wiki') {
              const rec =
                c.parsedArgs && typeof c.parsedArgs === 'object' && !Array.isArray(c.parsedArgs)
                  ? c.parsedArgs
                  : {};
              const res = await core.searchPrtsWiki({
                query: typeof rec.query === 'string' ? rec.query : '',
                assetKey: typeof rec.assetKey === 'string' ? rec.assetKey : undefined,
                limit: typeof rec.limit === 'number' ? rec.limit : 3,
                indexedDB: null,
              });
              hitsCount = res.hits?.length ?? 0;
              isZeroHit = hitsCount === 0;
              outcome = { ok: true, result: res };
            } else if (core.isVfsToolName(c.fnName)) {
              outcome = core.runVfsTool(c.fnName, c.parsedArgs, vfs, vfsState);
              if (outcome.ok && outcome.result && typeof outcome.result === 'object') {
                if (c.fnName === 'vfs_grep') {
                  hitsCount = outcome.result.matches?.length ?? 0;
                  isZeroHit = hitsCount === 0;
                } else {
                  hitsCount =
                    outcome.result.hits?.length ??
                    outcome.result.entries?.length ??
                    outcome.result.lines?.length ??
                    1;
                }
              }
            } else {
              outcome = core.runTool(c.fnName, c.parsedArgs, {
                index: bundle.index,
                context: { history: [], memory: [] },
              });
              if (outcome.ok) {
                if (Array.isArray(outcome.result)) {
                  hitsCount = outcome.result.length;
                  isZeroHit = hitsCount === 0;
                } else if (outcome.result && typeof outcome.result === 'object') {
                  if (Array.isArray(outcome.result.hits)) {
                    hitsCount = outcome.result.hits.length;
                    isZeroHit = hitsCount === 0;
                  } else if (outcome.result.results && typeof outcome.result.results === 'object') {
                    hitsCount = Object.values(outcome.result.results).reduce(
                      (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
                      0,
                    );
                    isZeroHit = hitsCount === 0;
                  }
                }
              }
            }
            readOnlyMap.set(c.idx, {
              outcome,
              hitsCount,
              isZeroHit,
              durationMs: Date.now() - tcStart,
            });
          }),
      );

      for (const c of parsedCalls) {
        let outcome;
        let hitsCount = 0;
        let isZeroHit = false;
        let durationMs = 0;

        if (core.isDraftWriteToolName(c.fnName)) {
          const tcStart = Date.now();
          if (draftStore === null) {
            outcome = { ok: false, error: '当前为快速通道模式，未启用增量写稿工具' };
          } else {
            const storeRes = draftStore.runTool(c.fnName, c.parsedArgs, {
              forceAcceptFinish: turn + 1 >= maxAgentTurns - 1 || nearBudget,
            });
            outcome = storeRes.ok
              ? { ok: true, result: storeRes.result ?? { ok: true } }
              : storeRes.result !== undefined
                ? { ok: true, result: storeRes.result }
                : { ok: false, error: storeRes.error ?? 'draft_tool_error' };
            if (outcome.ok && outcome.result && typeof outcome.result === 'object') {
              hitsCount =
                typeof outcome.result.totalBeats === 'number' ? outcome.result.totalBeats : 1;
            }
          }
          durationMs = Date.now() - tcStart;
        } else {
          const ro = readOnlyMap.get(c.idx);
          outcome = ro?.outcome ?? { ok: false, error: 'tool_execution_missing' };
          hitsCount = ro?.hitsCount ?? 0;
          isZeroHit = ro?.isZeroHit ?? false;
          durationMs = ro?.durationMs ?? 0;
        }

        const serialized = JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error });
        if (isZeroHit) zeroHitToolCalls += 1;
        trace.push({
          step: 'tool_call',
          turn: modelTurns,
          durationMs,
          name: c.fnName,
          args: c.parsedArgs,
          ok: outcome.ok,
          hits: hitsCount,
          resultPreview: serialized.slice(0, 400),
          resultFull: serialized,
        });
        messages.push({
          role: 'tool',
          tool_call_id: c.tc.id ?? `call_${modelTurns}_${c.idx}`,
          content: serialized,
        });
      }

      if (draftStore?.isFinished()) {
        break;
      }

      const nextNearBudget = estimateMessagesTokens() >= Math.floor(maxContextTokens * 0.85);
      if (turn + 1 >= maxAgentTurns - 1 || nextNearBudget) {
        messages.push({
          role: 'user',
          content:
            writeMode === 'incremental'
              ? '已接近本楼层轮次或上下文预算上限，请尽快用 append_beats 补完剩余锚点与末尾选项并调用 finish_script 完结。'
              : core.joinPromptLines(core.DEFAULT_DIRECTOR_PROMPTS.runtime.convergenceHint),
        });
      }
    }

    if (draftStore !== null && draftStore.getBeatCount() > 0) {
      const snap = draftStore.finalize();
      compiled = snap.compileResult;
      finalJsonl = snap.expandedJsonl || snap.jsonl;
      batchSizes = [...snap.batchSizes];
      if (snap.finishWarnings.length > 0) {
        runtimeWarnings.push(...snap.finishWarnings.map((w) => `[finish_script告警] ${w}`));
      }
      anchorCoverage = {
        total: snap.totalAnchors,
        referenced: snap.referencedAnchors,
        skipped: snap.skippedAnchors,
        covered: snap.coveredAnchors,
        ratio: Number(snap.coverageRatio.toFixed(4)),
        missingRanges: [...snap.missingRanges],
      };
    } else {
      finalJsonl = stripCodeFence(rawContent);
      compiled = compileOnce(finalJsonl);
      const formatFailed = compiled.stats.accepted === 0 || compiled.script.ops.length === 0;
      const quality = formatFailed
        ? null
        : core.evaluateFastPathQuality({ pretag: floorPrompt.pretag, compileResult: compiled });

      // 快速通道格式/质量自修复硬上限：最多 1 轮（保留 tools + tool_choice:'none' 保护 KV Cache）
      if (formatFailed || (quality !== null && !quality.passed)) {
        repaired = true;
        const repairUserContent = formatFailed
          ? core.renderPromptTemplate(core.DEFAULT_DIRECTOR_PROMPTS.runtime.repairUserPrompt, {
              hint:
                compiled.repairHint ??
                core.buildRepairHint(1, [
                  ...bundle.allowedAssets.backgrounds.slice(0, 2),
                  ...bundle.allowedAssets.portraits.slice(0, 1),
                ]),
            })
          : (quality?.repairPrompt ?? '');
        messages.push(buildAssistantHistoryEntry(lastAssistantMsg, undefined, '(空输出)'));
        messages.push({ role: 'user', content: repairUserContent });
        const repairStart = Date.now();
        const repairData = await callOpenAiChat({
          endpoint,
          apiKey,
          model,
          messages,
          tools: availableTools,
          allowTools: false,
          temperature: 0.1,
          omitTemperature,
          reasoningEffort,
          maxOutputTokens,
        });
        modelTurns += 1;
        addUsage(usage, repairData.usage);
        const repairChoice = repairData.choices[0] ?? {};
        const repairFinishReason =
          typeof repairChoice.finish_reason === 'string' ? repairChoice.finish_reason : '';
        if (repairFinishReason.length > 0) {
          finishReasons.push(repairFinishReason);
        }
        if (repairFinishReason === 'length') {
          truncated = true;
          runtimeWarnings.push(
            `格式自修第 ${modelTurns} 轮输出仍触及长度上限（finish_reason="length"），输出可能不完整！`,
          );
        }
        const repairedText = repairChoice.message?.content ?? '';
        trace.push({
          step: 'format_repair',
          turn: modelTurns,
          durationMs: Date.now() - repairStart,
          ...(repairFinishReason.length > 0 ? { finishReason: repairFinishReason } : {}),
          turnUsage: repairData.usage ?? null,
          attempted: true,
          reason: formatFailed ? 'format_failed' : (quality?.issues.join('; ') ?? 'quality_gate'),
        });
        const candidateJsonl = stripCodeFence(repairedText);
        const candidateCompiled = compileOnce(candidateJsonl);
        if (candidateCompiled.stats.accepted > 0 && candidateCompiled.script.ops.length > 0) {
          finalJsonl = candidateJsonl;
          compiled = candidateCompiled;
        }
      }

      if (compiled.expandedJsonl && compiled.expandedJsonl.length > 0) {
        finalJsonl = compiled.expandedJsonl;
      }
      const totalAnchors = floorPrompt.pretag.anchors.length;
      const refSet = new Set(compiled.referencedAnchors ?? []);
      const missingSet = new Set(
        floorPrompt.pretag.anchors.filter((a) => !refSet.has(a.id)).map((a) => a.id),
      );
      anchorCoverage = {
        total: totalAnchors,
        referenced: refSet.size,
        skipped: 0,
        covered: refSet.size,
        ratio: totalAnchors > 0 ? Number((refSet.size / totalAnchors).toFixed(4)) : 1,
        missingRanges: core.formatAnchorRanges(floorPrompt.pretag.anchors, missingSet),
      };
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
    writeMode,
    model,
    reasoningEffort,
    repaired,
    truncated,
    finishReasons,
    playerPortraitBlockedCount: compiled.playerPortraitBlockedCount ?? 0,
    modelTurns,
    toolCallCount: trace.filter((item) => item.step === 'tool_call').length,
    zeroHitToolCalls,
    batchSizes,
    anchorCoverage,
    jsonl: finalJsonl,
    userPrompt: floorPrompt.user,
    script: compiled.script,
    seedOps,
    playableScript,
    stats: compiled.stats,
    warnings: [...runtimeWarnings, ...compiled.warnings],
    infos: compiled.infos,
    scratchpadNote: compiled.scratchpadNote ?? null,
    pretag: {
      blocks: floorPrompt.pretag.blocks.map((b) => ({
        id: b.id,
        hint: b.hint,
        chars: b.text.length,
        preview: b.text.slice(0, 140),
      })),
      statusClues: floorPrompt.pretag.statusClues,
      detectedChoices: floorPrompt.pretag.detectedChoices,
    },
    vfsSummary: {
      mountedFiles: vfsMountedFiles,
      recentFloorsCount: Array.isArray(requestBody?.recentFloors)
        ? requestBody.recentFloors.length
        : 0,
      toolCalls: vfsState.toolCalls,
      chatReadCalls: vfsState.chatReadCalls,
      totalOutputChars: vfsState.totalOutputChars,
    },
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

const SECRET_TEXT_RE = /\b(?:sk-[A-Za-z0-9_-]{6,}|Bearer\s+[A-Za-z0-9._-]{6,})\b/gu;
const SECRET_KEY_RE = /(?:api[_-]?key|secret|authorization|password|token)/iu;

/** 深度脱敏导出对象：剥离任何 API Key / Bearer Token，严禁密钥落盘。 */
export function sanitizeForExport(value) {
  if (typeof value === 'string') {
    return value.replace(SECRET_TEXT_RE, '***');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForExport(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (
        SECRET_KEY_RE.test(key) &&
        typeof val === 'string' &&
        !key.toLowerCase().includes('tokens')
      ) {
        out[key] = val.trim().length > 0 ? '***' : '';
      } else {
        out[key] = sanitizeForExport(val);
      }
    }
    return out;
  }
  return value;
}

/** 汇总编译后 IR 的演出质量核心指标。 */
export function summarizeCompiledScript(script) {
  const ops = Array.isArray(script?.ops) ? script.ops : [];
  const bgIds = [];
  const bgmKeys = [];
  const sfxKeys = [];
  const actorEnters = [];
  let actorPoses = 0;
  let actorExits = 0;
  let narrateCount = 0;
  let sayCount = 0;
  let locationCount = 0;
  let decisionCount = 0;
  let fxCount = 0;

  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    switch (op.op) {
      case 'stage.background':
        bgIds.push(op.id);
        break;
      case 'audio.bgm':
        bgmKeys.push(op.key);
        break;
      case 'audio.sfx':
        sfxKeys.push(op.key);
        break;
      case 'actor.enter':
        actorEnters.push(op.portraitId);
        break;
      case 'actor.pose':
        actorPoses += 1;
        break;
      case 'actor.exit':
        actorExits += 1;
        break;
      case 'text.narrate':
        narrateCount += 1;
        break;
      case 'text.say':
        sayCount += 1;
        break;
      case 'ui.location':
        if (op.title) locationCount += 1;
        break;
      case 'flow.decision':
        decisionCount += 1;
        break;
      case 'camera.shake':
      case 'screen.flash':
      case 'screen.fade':
      case 'stage.bgEffect':
      case 'stage.effect':
      case 'stage.screenEffect':
        fxCount += 1;
        break;
      default:
        break;
    }
  }

  return {
    totalOps: ops.length,
    bgChanges: bgIds.length,
    uniqueBgs: [...new Set(bgIds)],
    bgmChanges: bgmKeys.length,
    uniqueBgms: [...new Set(bgmKeys)],
    sfxCount: sfxKeys.length,
    uniqueSfx: [...new Set(sfxKeys)],
    actorEnterCount: actorEnters.length,
    uniquePortraits: [...new Set(actorEnters)],
    actorPoseCount: actorPoses,
    actorExitCount: actorExits,
    narrateCount,
    sayCount,
    locationCount,
    decisionCount,
    fxCount,
  };
}

/** 生成人/AI 可直接阅读的 Markdown 诊断摘要。 */
export function formatDirectorRunMarkdown(run, meta = {}) {
  const safeRun = sanitizeForExport(run ?? {});
  const safeMeta = sanitizeForExport(meta ?? {});
  const summary = summarizeCompiledScript(safeRun.script);
  const usage = safeRun.usage ?? {};
  const blocks = Array.isArray(safeRun.pretag?.blocks) ? safeRun.pretag.blocks : [];
  const foldedChars = blocks
    .filter(
      (b) =>
        b.hint === 'probable_cot' || b.hint === 'probable_status' || b.hint === 'probable_choices',
    )
    .reduce((acc, b) => acc + Number(b.chars ?? 0), 0);
  const proseBlockChars = blocks
    .filter((b) => b.hint === 'probable_prose' || b.hint === 'unknown')
    .reduce((acc, b) => acc + Number(b.chars ?? 0), 0);

  const hitTokens = Number(usage.cacheHitTokens ?? 0);
  const missTokens = Number(
    usage.cacheMissTokens ?? Math.max(0, Number(usage.promptTokens ?? 0) - hitTokens),
  );
  const compTokens = Number(usage.completionTokens ?? 0);
  const estimatedCostCny = (hitTokens * 0.02 + missTokens * 1.0 + compTokens * 4.0) / 1_000_000;
  const cov = safeRun.anchorCoverage ?? null;
  const covText = cov
    ? `${cov.covered ?? 0}/${cov.total ?? 0}（${((cov.ratio ?? 0) * 100).toFixed(1)}%，引用 ${cov.referenced ?? 0} + 跳过 ${cov.skipped ?? 0}）`
    : '-';
  const batchText =
    Array.isArray(safeRun.batchSizes) && safeRun.batchSizes.length > 0
      ? `[${safeRun.batchSizes.join(', ')}]`
      : '-';

  const lines = [
    `# AI 导演运行诊断摘要`,
    '',
    `- **时间**: ${safeMeta.timestamp ?? new Date().toISOString()}`,
    `- **来源**: ${safeMeta.source ?? 'playground'}${safeMeta.floor !== undefined ? ` / Floor #${safeMeta.floor}` : ''}`,
    `- **模型 / 模式 / 写稿通道**: \`${safeRun.model ?? '-'}\` / \`${safeRun.mode ?? '-'}\` / \`${safeRun.writeMode ?? 'fast'}\`${safeRun.reasoningEffort ? ` (reasoning_effort=${safeRun.reasoningEffort})` : ''}`,
    `- **总耗时**: ${safeRun.latencyMs ?? 0} ms | **模型轮次**: ${safeRun.modelTurns ?? 0} | **工具调用**: ${safeRun.toolCallCount ?? 0} 次（零命中 ${safeRun.zeroHitToolCalls ?? 0} 次）| **分批拍数**: ${batchText} | **格式/质量自修**: ${safeRun.repaired ? '是' : '否'} | **截断**: ${safeRun.truncated ? '⚠️ 是' : '否'}`,
    `- **锚点覆盖**: ${covText}${Array.isArray(cov?.missingRanges) && cov.missingRanges.length > 0 ? ` · 缺失区间: ${cov.missingRanges.slice(0, 8).join(', ')}` : ''}`,
    `- **finish_reason 序列**: ${(safeRun.finishReasons ?? []).join(' → ') || '-'}`,
    `- **Token 与估算成本**: Prompt ${usage.promptTokens ?? 0}（命中 ${hitTokens} / 未命中 ${missTokens}，命中率 ${usage.cacheHitRate ?? 0}%）| 输出 ${compTokens}（含思考 ${usage.reasoningTokens ?? 0}）| 估算费用 ¥${estimatedCostCny.toFixed(4)}`,
    '',
    '## 1. 预标器拆解',
    `- **保留正文字符**: ${proseBlockChars} | **已折叠非正文字符（CoT/状态/选项）**: ${foldedChars}`,
    `- **状态线索**: ${(safeRun.pretag?.statusClues ?? []).join('；') || '（无）'}`,
    `- **识别选项**: ${(safeRun.pretag?.detectedChoices ?? []).length} 条`,
    ...blocks.map(
      (b) =>
        `  - \`${b.id}\` [${b.hint}] (${b.chars} chars): ${String(b.preview ?? '')
          .replace(/\s+/gu, ' ')
          .slice(0, 90)}`,
    ),
    '',
    '## 2. 逐轮模型遥测',
    '| 轮次 | 阶段 | 耗时(ms) | finish_reason | Prompt | Cache Hit | Hit% | 思考Tok | 输出Tok | 工具调用 |',
    '| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];

  for (const step of safeRun.trace ?? []) {
    if (step.step === 'tool_call') continue;
    const u = step.turnUsage ?? {};
    const p = Number(u.prompt_tokens ?? 0);
    const hit = Number(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0);
    const hitPct = p > 0 ? `${((hit / p) * 100).toFixed(1)}%` : '-';
    const reasonTok = Number(u.completion_tokens_details?.reasoning_tokens ?? 0);
    const compTok = Number(u.completion_tokens ?? 0);
    const toolsStr =
      Array.isArray(step.toolNames) && step.toolNames.length > 0 ? step.toolNames.join(', ') : '-';
    lines.push(
      `| ${step.turn ?? '-'} | ${step.step} | ${step.durationMs ?? 0} | ${step.finishReason ?? '-'} | ${p} | ${hit} | ${hitPct} | ${reasonTok} | ${compTok} | ${toolsStr} |`,
    );
  }

  lines.push('', '## 3. 工具调用详情');
  const toolSteps = (safeRun.trace ?? []).filter((s) => s.step === 'tool_call');
  if (toolSteps.length === 0) {
    lines.push('- （本轮无工具调用）');
  } else {
    for (const ts of toolSteps) {
      lines.push(
        `- **[Turn ${ts.turn}] \`${ts.name}\`** (${ts.ok ? 'OK' : 'ERR'}, hits=${ts.hits ?? 0}, ${ts.durationMs ?? 0}ms) args=\`${JSON.stringify(ts.args ?? {})}\``,
      );
      lines.push(
        `  - 返回摘要: \`${String(ts.resultPreview ?? '')
          .replace(/\s+/gu, ' ')
          .slice(0, 260)}\``,
      );
    }
  }

  lines.push(
    '',
    '## 4. 演出编译与质量统计',
    `- **JSONL 行统计**: 总计 ${safeRun.stats?.lines ?? 0} / 接收 ${safeRun.stats?.accepted ?? 0} / 拒绝 ${safeRun.stats?.rejected ?? 0} / 降级 ${safeRun.stats?.degraded ?? 0}`,
    `- **IR Ops 总数**: ${summary.totalOps}（旁白 ${summary.narrateCount} / 对白 ${summary.sayCount} / 地点条 ${summary.locationCount} / 分支选项 ${summary.decisionCount} / 特效 ${summary.fxCount}）`,
    `- **背景切换**: ${summary.bgChanges} 次（去重 ${summary.uniqueBgs.length} 张：${summary.uniqueBgs.join(', ') || '无'}）`,
    `- **立绘操作**: 入场 ${summary.actorEnterCount}（去重 ${summary.uniquePortraits.length} 包：${summary.uniquePortraits.join(', ') || '无'}） / 换姿 ${summary.actorPoseCount} / 退场 ${summary.actorExitCount}`,
    `- **音频**: BGM ${summary.bgmChanges} 次（${summary.uniqueBgms.join(', ') || '无'}） / SFX ${summary.sfxCount} 次（${summary.uniqueSfx.join(', ') || '无'}）`,
    `- **\`{{user}}\` 立绘护栏拦截**: ${safeRun.playerPortraitBlockedCount ?? 0} 次`,
    `- **Warnings (${(safeRun.warnings ?? []).length})**:`,
    ...((safeRun.warnings ?? []).length > 0
      ? (safeRun.warnings ?? []).map((w) => `  - ${w}`)
      : ['  - （无）']),
    `- **Infos (${(safeRun.infos ?? []).length})**:`,
    ...((safeRun.infos ?? []).length > 0
      ? (safeRun.infos ?? []).slice(0, 20).map((info) => `  - ${info}`)
      : ['  - （无）']),
  );

  return `${lines.join('\n')}\n`;
}
