/**
 * 本地 DeepSeek / OpenAI 兼容导演执行器（仅供 `scripts/playground/server.mjs` 与 `eval-floor.mjs` 复用）。
 * - 100% 委托给生产构建产物 `dist/tavernhelper/index.js` 中的共享核心 `runDirectorEngine`（与真酒馆浏览器端零漂移）；
 * - 完整透传 `worldbookContext`、`characterLocks`、`recentAssets`、`reasoningEffort`、`twoStageThresholdChars`、`stage2BatchMaxChars`、`stage2BatchMaxLines`、`pipelineMode`；
 * - 严禁日志打印或回传 API Key；可选读取本地 `.env.local` 默认配置（已在 .gitignore 忽略）。
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_API_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';

let coreModulePromise = null;
let bundleCachePromise = null;
let bundleCacheStamp = '';
let compactIndexCache = null;

async function computeDistCatalogStamp(rootDir) {
  const distDir = path.join(rootDir, 'dist');
  const probes = [
    'tavernhelper/index.js',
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

/**
 * 从仓库根目录 `.env.local` 解析可选本地配置（永不落盘、永不对外回传密钥）。
 * 支持通过 `profile` 切换并存配置（如 `gemini` -> `GEMINI_API_BASE` / `GEMINI_API_KEY` / `GEMINI_MODEL`，
 * 或任意自定义 `<PREFIX>_API_BASE` / `<PREFIX>_API_KEY` / `<PREFIX>_MODEL`）。
 */
export async function readLocalEnvConfig(rootDir, profile = '') {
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

  const normalizedProfile = typeof profile === 'string' ? profile.trim().toLowerCase() : '';
  if (
    normalizedProfile.length > 0 &&
    normalizedProfile !== 'default' &&
    normalizedProfile !== 'deepseek'
  ) {
    const prefix = normalizedProfile.replace(/[^a-z0-9]+/giu, '_').toUpperCase();
    const isGeminiAlias =
      normalizedProfile === 'gemini' ||
      normalizedProfile === 'gemini4' ||
      normalizedProfile === '4hydrogen' ||
      normalizedProfile === 'hydrogen';
    const baseKeys = isGeminiAlias
      ? ['GEMINI_API_BASE', 'ARK_GEMINI_API_BASE', 'GEMINI_BASE_URL', `${prefix}_API_BASE`]
      : [`${prefix}_API_BASE`, `ARK_${prefix}_API_BASE`, `${prefix}_BASE_URL`];
    const keyKeys = isGeminiAlias
      ? ['GEMINI_API_KEY', 'ARK_GEMINI_API_KEY', `${prefix}_API_KEY`]
      : [`${prefix}_API_KEY`, `ARK_${prefix}_API_KEY`];
    const modelKeys = isGeminiAlias
      ? ['GEMINI_MODEL', 'ARK_GEMINI_MODEL', `${prefix}_MODEL`]
      : [`${prefix}_MODEL`, `ARK_${prefix}_MODEL`];
    return {
      profile: normalizedProfile,
      apiBase: pick(...baseKeys),
      apiKey: pick(...keyKeys),
      model: pick(...modelKeys),
    };
  }

  return {
    profile: normalizedProfile || 'default',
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

        bundle = core.buildDirectorCatalogBundle({
          characters: core.parseCharacterCatalogFile(rawChars),
          backgrounds: core.parseBackgroundCatalogFile(rawBgs),
          bgms: core.parseBgmCatalogFile(rawBgms),
          sfx: rawSfx ? core.parseSfxCatalogFile(rawSfx) : null,
          cgs: rawCgs ? core.parseCgCatalogFile(rawCgs) : null,
          portraitLayouts: rawLayouts ? core.parsePortraitLayoutsFile(rawLayouts) : null,
          faceEmotions: core.tryParseFaceEmotionsFile(rawFaceEmotions),
          backgroundSemantics: core.tryParseBackgroundSemanticsFile(rawBgSemantics),
          bgmSemantics: core.tryParseBgmSemanticsFile(rawBgmSemantics),
          genericNpcSemantics: core.tryParseGenericNpcSemanticsFile(rawGenericNpcSemantics),
          sfxSemantics: core.tryParseSfxSemanticsFile(rawSfxSemantics),
        });
      }

      const d0 = core.buildCompactDirectorIndex(bundle, 'd0');
      const tiered = core.buildCompactDirectorIndex(bundle, 'tiered');
      const full = core.buildCompactDirectorIndex(bundle, 'full');
      compactIndexCache = { d0, tiered, full };
      return { core, bundle, indexes: compactIndexCache, coverageStats, worldbookPortraitMap };
    })().catch((err) => {
      bundleCachePromise = null;
      throw err;
    });
  }
  return bundleCachePromise;
}

function normalizeMode(raw) {
  if (raw === 'full') return 'full';
  if (raw === 'tiered') return 'tiered';
  return 'd0';
}

export async function getDirectorMeta(rootDir) {
  const [envCfg, { bundle, indexes, core, coverageStats }] = await Promise.all([
    readLocalEnvConfig(rootDir),
    getDirectorBundleAndIndexes(rootDir),
  ]);
  const sampleD0 = core.buildDirectorFloorPrompt({
    compactIndex: indexes.d0,
    prose: '',
    previousStage: null,
  });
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
    defaultMode: 'd0',
    defaultStage2ReasoningEffort: 'low',
    hasEnvApiKey: envCfg.apiKey.length > 0,
    catalogStats: bundle.stats,
    coverageStats,
    indexStats: {
      d0: {
        ...indexes.d0.stats,
        estimatedSystemTokens: sampleD0.estimatedSystemTokens,
      },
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
  const selectedMode = normalizeMode(mode);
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
 * 执行一次按楼层无状态导演调度（100% 复用 `core.runDirectorEngine`，与真酒馆浏览器端零漂移）。
 */
export async function runDirectorFloor(rootDir, requestBody, runtimeHooks = {}) {
  const prose = typeof requestBody?.prose === 'string' ? requestBody.prose.trim() : '';
  if (prose.length === 0) {
    throw new Error('prose 不能为空');
  }
  const mode = normalizeMode(requestBody?.mode);
  const previousStage =
    requestBody?.previousStage && typeof requestBody.previousStage === 'object'
      ? requestBody.previousStage
      : null;

  const envProfile = typeof requestBody?.profile === 'string' ? requestBody.profile.trim() : '';
  const [envCfg, { core, bundle, indexes, worldbookPortraitMap }] = await Promise.all([
    readLocalEnvConfig(rootDir, envProfile),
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
        : mode === 'full'
          ? 1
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
  const twoStageThresholdChars = core.clampTwoStageThresholdChars(
    typeof requestBody?.twoStageThresholdChars === 'number'
      ? requestBody.twoStageThresholdChars
      : undefined,
  );
  const stage2BatchMaxChars = core.clampStage2BatchMaxChars(
    typeof requestBody?.stage2BatchMaxChars === 'number'
      ? requestBody.stage2BatchMaxChars
      : undefined,
  );
  const stage2BatchMaxLines = core.clampStage2BatchMaxLines(
    typeof requestBody?.stage2BatchMaxLines === 'number'
      ? requestBody.stage2BatchMaxLines
      : undefined,
  );
  const experimentalStagingLint = requestBody?.experimentalStagingLint === true;
  const enablePrtsWikiSearch = requestBody?.enablePrtsWikiSearch !== false;
  const temperature = typeof requestBody?.temperature === 'number' ? requestBody.temperature : 0.2;
  const pipelineMode =
    requestBody?.pipelineMode === 'single' || requestBody?.pipelineMode === 'two-stage'
      ? requestBody.pipelineMode
      : 'auto';

  // 零截断读取玩家 Persona，由 VFS vfs_read 分页按需查阅
  const userPersona =
    typeof requestBody?.userPersona === 'string' && requestBody.userPersona.trim().length > 0
      ? requestBody.userPersona.trim()
      : '';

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

  // 支持直接传入已解析的 worldbookContext，或传入原始激活条目列表实时按 worldbook_portrait_map 解析
  let worldbookContext =
    requestBody?.worldbookContext && typeof requestBody.worldbookContext === 'object'
      ? requestBody.worldbookContext
      : null;
  if (
    worldbookContext === null &&
    Array.isArray(requestBody?.worldbookEntries) &&
    worldbookPortraitMap !== null &&
    typeof core.resolveWorldbookPortraitContext === 'function'
  ) {
    worldbookContext = core.resolveWorldbookPortraitContext({
      map: worldbookPortraitMap,
      entries: requestBody.worldbookEntries,
      mode: core.normalizeWorldbookPortraitMode(requestBody?.worldbookPortraitMode ?? 'annotate'),
    });
  }

  const characterLocks =
    requestBody?.characterLocks &&
    typeof requestBody.characterLocks === 'object' &&
    !Array.isArray(requestBody.characterLocks)
      ? requestBody.characterLocks
      : undefined;

  const recentAssets =
    requestBody?.recentAssets &&
    typeof requestBody.recentAssets === 'object' &&
    !Array.isArray(requestBody.recentAssets)
      ? requestBody.recentAssets
      : null;

  const customPortrait =
    typeof requestBody?.userCustomPortraitId === 'string'
      ? requestBody.userCustomPortraitId
      : typeof requestBody?.boundPlayerPortrait === 'string'
        ? requestBody.boundPlayerPortrait
        : undefined;

  const engineResult = await core.runDirectorEngine({
    prose,
    bundle,
    compactIndexes: indexes,
    settings: {
      apiBase,
      model,
      apiKey,
      indexMode: mode,
      maxAgentTurns,
      maxContextTokens,
      maxOutputTokens,
      reasoningEffort,
      twoStageThresholdChars,
      stage2BatchMaxChars,
      stage2BatchMaxLines,
      experimentalStagingLint,
      enablePrtsWikiSearch,
      temperature,
      pipelineMode,
    },
    previousStage,
    recentAssets,
    directorScratchpad:
      typeof requestBody?.directorScratchpad === 'string' ? requestBody.directorScratchpad : null,
    recentFloors: Array.isArray(requestBody?.recentFloors) ? requestBody.recentFloors : [],
    ...(typeof requestBody?.currentMesId === 'number'
      ? { currentMesId: requestBody.currentMesId }
      : {}),
    ...(requestBody?.variables !== undefined ? { variables: requestBody.variables } : {}),
    playerNames: [...playerNamesSet],
    ...(customPortrait !== undefined ? { userCustomPortraitId: customPortrait } : {}),
    ...(characterLocks !== undefined ? { characterLocks } : {}),
    ...(worldbookContext !== null ? { worldbookContext } : {}),
    ...(typeof requestBody?.isUserDoctor === 'boolean'
      ? { isUserDoctor: requestBody.isUserDoctor }
      : {}),
    ...(userPersona.length > 0 ? { userPersona } : {}),
    ...(runtimeHooks.signal ? { signal: runtimeHooks.signal } : {}),
    ...(typeof runtimeHooks.onStageProgress === 'function'
      ? { onStageProgress: runtimeHooks.onStageProgress }
      : {}),
    ...(typeof runtimeHooks.onBatchCompiled === 'function'
      ? { onBatchCompiled: runtimeHooks.onBatchCompiled }
      : {}),
    fetchImpl: globalThis.fetch.bind(globalThis),
    searchPrtsWikiImpl: async (wikiOpts) =>
      core.searchPrtsWiki({
        query: wikiOpts.query,
        assetKey: wikiOpts.assetKey,
        limit: wikiOpts.limit ?? 3,
        indexedDB: null,
        fetchImpl: wikiOpts.fetchImpl,
      }),
  });

  // 将共享 trace 格式化为 Playground 面板与导出脚本兼容视图
  const trace = engineResult.trace.map((step) => {
    if (step.kind === 'tool_call') {
      return {
        step: 'tool_call',
        stage: step.stage,
        ...(step.batchIndex === undefined ? {} : { batchIndex: step.batchIndex }),
        turn: step.turn,
        durationMs: step.durationMs,
        name: step.toolName ?? '',
        args: step.args ?? {},
        ok: Boolean(step.ok),
        hits: step.hits ?? 0,
        resultPreview: step.resultPreview ?? '',
        resultFull: step.resultFull ?? '',
      };
    }
    return {
      step:
        step.kind === 'format_repair'
          ? `${step.stage}_repair_${step.turn}`
          : `${step.stage}${step.batchIndex !== undefined ? `_b${step.batchIndex + 1}` : ''}_turn_${step.turn}`,
      stage: step.stage,
      ...(step.batchIndex === undefined ? {} : { batchIndex: step.batchIndex }),
      turn: step.turn,
      durationMs: step.durationMs,
      ...(step.finishReason ? { finishReason: step.finishReason } : {}),
      turnUsage: step.turnUsage
        ? {
            prompt_tokens: step.turnUsage.promptTokens,
            completion_tokens: step.turnUsage.completionTokens,
            prompt_cache_hit_tokens: step.turnUsage.cacheHitTokens,
            prompt_cache_miss_tokens: step.turnUsage.cacheMissTokens,
            completion_tokens_details: {
              reasoning_tokens: step.turnUsage.reasoningTokens,
            },
          }
        : null,
      ...(step.outputPreview ? { outputPreview: step.outputPreview } : {}),
    };
  });

  return {
    ok: true,
    mode: engineResult.mode,
    pipelineMode: engineResult.pipelineMode,
    writeMode: engineResult.writeMode,
    model: engineResult.model,
    reasoningEffort: engineResult.reasoningEffort,
    repaired: engineResult.repaired,
    partial: engineResult.partial,
    truncated: engineResult.truncated,
    completedLineRange: engineResult.completedLineRange,
    finishReasons: engineResult.finishReasons,
    playerPortraitBlockedCount: engineResult.playerPortraitBlockedCount,
    modelTurns: engineResult.modelTurns,
    toolCallCount: engineResult.toolCallCount,
    stage2ExtraToolCalls: engineResult.stage2ExtraToolCalls,
    zeroHitToolCalls: engineResult.zeroHitToolCalls,
    batchSizes: engineResult.batchSizes,
    lineCoverage: engineResult.lineCoverage,
    anchorCoverage: engineResult.anchorCoverage,
    jsonl: engineResult.jsonl,
    userPrompt: engineResult.userPrompt,
    script: engineResult.script,
    seedOps: engineResult.seedOps,
    playableScript: engineResult.playableScript,
    stats: engineResult.stats,
    warnings: engineResult.warnings,
    infos: engineResult.infos,
    structuralErrors: engineResult.structuralErrors,
    scratchpadNote: engineResult.scratchpadNote,
    stage1Stats: engineResult.stage1Stats,
    stage2Batches: engineResult.stage2Batches,
    assetSheet: engineResult.assetSheet,
    pretag: {
      blocks: engineResult.pretag.blocks.map((b) => ({
        id: b.id,
        hint: b.hint,
        chars: b.originalChars,
        preview: b.text.slice(0, 140),
      })),
      linesCount: engineResult.pretag.lines.length,
      proseChars: engineResult.pretag.proseChars,
      hasMetaVfs: engineResult.pretag.hasMetaVfs,
      statusClues: engineResult.pretag.statusClues,
      detectedChoices: engineResult.pretag.detectedChoices,
    },
    vfsSummary: {
      mountedFiles: engineResult.vfsMountedFiles,
      recentFloorsCount: Array.isArray(requestBody?.recentFloors)
        ? requestBody.recentFloors.length
        : 0,
    },
    trace,
    usage: {
      ...engineResult.usage,
      estimatedSystemTokens: engineResult.estimatedSystemTokens,
      estimatedUserTokens: engineResult.estimatedUserTokens,
    },
    nextStageSnapshot: engineResult.nextStageSnapshot,
    ...(engineResult.directorPlan ? { directorPlan: engineResult.directorPlan } : {}),
    latencyMs: engineResult.latencyMs,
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
  const cov = safeRun.lineCoverage ?? safeRun.anchorCoverage ?? null;
  const covText = cov
    ? `${cov.covered ?? 0}/${cov.total ?? 0}（${((cov.ratio ?? 0) * 100).toFixed(1)}%）`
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
    `- **模型 / 模式 / 管线**: \`${safeRun.model ?? '-'}\` / \`${safeRun.mode ?? '-'}\` / \`${safeRun.pipelineMode ?? '-'}\` (reasoning=${safeRun.reasoningEffort || 'default'})`,
    `- **总耗时**: ${safeRun.latencyMs ?? 0} ms | **模型轮次**: ${safeRun.modelTurns ?? 0} | **工具调用**: ${safeRun.toolCallCount ?? 0} 次（Stage2 补查 ${safeRun.stage2ExtraToolCalls ?? 0}，零命中 ${safeRun.zeroHitToolCalls ?? 0}）| **分批拍数**: ${batchText} | **自修**: ${safeRun.repaired ? '是' : '否'} | **部分/截断**: ${safeRun.partial ? '⚠️ 部分' : '完整'} / ${safeRun.truncated ? '⚠️ 截断' : '正常'}`,
    `- **自然段行覆盖**: ${covText}${safeRun.completedLineRange ? ` · 已完成区间: ${safeRun.completedLineRange}` : ''}${Array.isArray(cov?.missingRanges) && cov.missingRanges.length > 0 ? ` · 缺失区间: ${cov.missingRanges.slice(0, 8).join(', ')}` : ''}`,
    `- **finish_reason 序列**: ${(safeRun.finishReasons ?? []).join(' → ') || '-'}`,
    `- **Token 与估算成本**: Prompt ${usage.promptTokens ?? 0}（命中 ${hitTokens} / 未命中 ${missTokens}，命中率 ${usage.cacheHitRate ?? 0}%）| 输出 ${compTokens}（思考 ${usage.reasoningTokens ?? 0} / 可见 ${usage.visibleCompletionTokens ?? 0}）| 峰值上下文 ${usage.maxTurnPromptTokens ?? 0} (${usage.contextUsagePct ?? 0}%) | 估算费用 ¥${estimatedCostCny.toFixed(4)}`,
    '',
    '## 1. 预标器拆解',
    `- **正文自然段**: ${safeRun.pretag?.linesCount ?? 0} 段 / ${proseBlockChars} 字 | **已挂载 /current/meta.md**: ${safeRun.pretag?.hasMetaVfs ? '是' : '否'}（非正文 ${foldedChars} 字）`,
    `- **状态线索**: ${(safeRun.pretag?.statusClues ?? []).join('；') || '（无）'}`,
    `- **识别选项**: ${(safeRun.pretag?.detectedChoices ?? []).length} 条`,
    '',
    '## 2. 逐轮模型遥测',
    '| 轮次 | 阶段 | 耗时(ms) | finish_reason | Prompt | Cache Hit | Hit% | 思考Tok | 输出Tok |',
    '| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const step of safeRun.trace ?? []) {
    if (step.step === 'tool_call') continue;
    const u = step.turnUsage ?? {};
    const p = Number(u.prompt_tokens ?? 0);
    const hit = Number(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0);
    const hitPct = p > 0 ? `${((hit / p) * 100).toFixed(1)}%` : '-';
    const reasonTok = Number(u.completion_tokens_details?.reasoning_tokens ?? 0);
    const compTok = Number(u.completion_tokens ?? 0);
    lines.push(
      `| ${step.turn ?? '-'} | ${step.step} | ${step.durationMs ?? 0} | ${step.finishReason ?? '-'} | ${p} | ${hit} | ${hitPct} | ${reasonTok} | ${compTok} |`,
    );
  }

  lines.push('', '## 3. 工具调用详情');
  const toolSteps = (safeRun.trace ?? []).filter((s) => s.step === 'tool_call');
  if (toolSteps.length === 0) {
    lines.push('- （本轮无工具调用）');
  } else {
    for (const ts of toolSteps) {
      lines.push(
        `- **[Turn ${ts.turn} · ${ts.stage ?? '-'}] \`${ts.name}\`** (${ts.ok ? 'OK' : 'ERR'}, hits=${ts.hits ?? 0}, ${ts.durationMs ?? 0}ms) args=\`${JSON.stringify(ts.args ?? {})}\``,
      );
      lines.push(
        `  - 返回摘要: \`${String(ts.resultPreview ?? '')
          .replace(/\s+/gu, ' ')
          .slice(0, 260)}\``,
      );
    }
  }

  if (typeof safeRun.directorPlan === 'string' && safeRun.directorPlan.trim().length > 0) {
    lines.push(
      '',
      '## 3.5 内部导演规划（`<director_plan>`，不展示给观众）',
      '```text',
      safeRun.directorPlan.trim(),
      '```',
    );
  }

  lines.push(
    '',
    '## 4. 演出编译与质量统计',
    `- **JSONL 行统计**: 总计 ${safeRun.stats?.lines ?? 0} / 接收 ${safeRun.stats?.accepted ?? 0} / 拒绝 ${safeRun.stats?.rejected ?? 0} / 降级 ${safeRun.stats?.degraded ?? 0}`,
    `- **IR Ops 总数**: ${summary.totalOps}（旁白 ${summary.narrateCount} / 对白 ${summary.sayCount} / 地点条 ${summary.locationCount} / 分支选项 ${summary.decisionCount} / 特效 ${summary.fxCount}）`,
    `- **背景切换**: ${summary.bgChanges} 次（去重 ${summary.uniqueBgs.length} 张：${summary.uniqueBgs.join(', ') || '无'}）`,
    `- **立绘操作**: 入场 ${summary.actorEnterCount}（去重 ${summary.uniquePortraits.length} 包：${summary.uniquePortraits.join(', ') || '无'}） / 换姿 ${summary.actorPoseCount} / 退场 ${summary.actorExitCount}`,
    `- **音频**: BGM ${summary.bgmChanges} 次（${summary.uniqueBgms.join(', ') || '无'}） / SFX ${summary.sfxCount} 次（${summary.uniqueSfx.join(', ') || '无'}）`,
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
