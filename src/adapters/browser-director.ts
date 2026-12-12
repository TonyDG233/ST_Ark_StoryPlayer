/**
 * 浏览器端运行时索引加载器与导演薄适配层（零 Node API，直跑酒馆与纯浏览器）：
 * - 加载随 `dist/` 分发的极简 `runtime-catalogs.json`，并自动探测可选旁路热插拔文件；
 * - 导演核心编排统一委托给 `src/core/director/director-engine.ts`，与 Playground 100% 同源零漂移。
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
  type CompactDirectorIndex,
  type CompactIndexMode,
  type CompressedStageSnapshot,
  extractCompressedStageSnapshot,
  type RecentAssetsContext,
} from '../core/director/compact-index';
import {
  buildSeedOpsFromSnapshot,
  type DirectorBatchCompiledEvent,
  type DirectorEngineUsage,
  type DirectorPipelineMode,
  type DirectorStageProgressEvent,
  type LineCoverageStats,
  runDirectorEngine,
  type Stage1ExecutionStats,
  type Stage2BatchExecutionStats,
  stripCodeFence,
  type ValidatedAssetSheet,
} from '../core/director/director-engine';
import type { DirectorWriteMode, ReasoningEffort } from '../core/director/draft-store';
import {
  type ExpandedRuntimeCatalogs,
  expandRuntimeCatalogPackage,
  isRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../core/director/runtime-catalog';
import type { VfsChatFloorInput } from '../core/director/vfs-tools';
import type { ResolvedWorldbookPortraitContext } from '../core/director/worldbook-matcher';
import type { StageOp, StageScript } from '../core/ir/schema';
import { stageAt } from '../core/stage/stage-at';
import { searchPrtsWiki } from './prts-wiki-search';
import type { DirectorTraceStep, RuntimeLogger } from './runtime-logger';
import type { ArkExtensionSettings } from './st-host';

export { buildSeedOpsFromSnapshot };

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
  readonly pipelineMode: 'two-stage' | 'single';
  readonly writeMode: DirectorWriteMode;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly modelTurns: number;
  readonly toolCallCount: number;
  readonly stage2ExtraToolCalls: number;
  readonly zeroHitToolCalls: number;
  readonly batchSizes: readonly number[];
  readonly lineCoverage: LineCoverageStats;
  readonly anchorCoverage: {
    readonly total: number;
    readonly referenced: number;
    readonly skipped: number;
    readonly covered: number;
    readonly ratio: number;
    readonly missingRanges: readonly string[];
  };
  readonly repaired: boolean;
  readonly partial: boolean;
  readonly truncated: boolean;
  readonly completedLineRange: string | null;
  readonly finishReasons: readonly string[];
  readonly playerPortraitBlockedCount: number;
  readonly jsonl: string;
  readonly directorPlan?: string | null;
  readonly userPrompt: string;
  readonly trace: readonly DirectorTraceStep[];
  readonly script: StageScript;
  readonly seedOps: readonly StageOp[];
  readonly playableScript: StageScript;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly scratchpadNote: string | null;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly usage: DirectorEngineUsage;
  readonly stage1Stats: Stage1ExecutionStats | null;
  readonly stage2Batches: readonly Stage2BatchExecutionStats[];
  readonly assetSheet: ValidatedAssetSheet | null;
  readonly latencyMs: number;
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
        d0: buildCompactDirectorIndex(expanded.bundle, 'd0'),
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
      d0: buildCompactDirectorIndex(expanded.bundle, 'd0'),
      tiered: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
      full: buildCompactDirectorIndex(expanded.bundle, 'full'),
    },
    baseUrl,
    source: 'fetch',
  };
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
    maxBeatChars: 0,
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

/** 浏览器侧导演薄适配入口：直接复用 `src/core/director/director-engine.ts` 共享纯逻辑核心。 */
export async function runBrowserDirectorFloor(options: {
  readonly prose: string;
  readonly catalogs: LoadedRuntimeCatalogs;
  readonly settings: ArkExtensionSettings;
  readonly pipelineMode?: DirectorPipelineMode;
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
  readonly onStageProgress?: (event: DirectorStageProgressEvent) => void;
  readonly onBatchCompiled?: (event: DirectorBatchCompiledEvent) => void | Promise<void>;
}): Promise<BrowserDirectorRunResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const logger = options.logger;

  const engineResult = await runDirectorEngine({
    prose: options.prose,
    bundle: options.catalogs.bundle,
    compactIndexes: options.catalogs.compactIndexes,
    settings: {
      apiBase: options.settings.apiBase,
      model: options.settings.model,
      apiKey: options.settings.apiKey,
      indexMode: options.settings.indexMode,
      maxAgentTurns: options.settings.maxAgentTurns,
      maxContextTokens: options.settings.maxContextTokens,
      maxOutputTokens: options.settings.maxOutputTokens,
      reasoningEffort: options.settings.reasoningEffort,
      twoStageThresholdChars: options.settings.twoStageThresholdChars,
      stage2BatchMaxChars: options.settings.stage2BatchMaxChars,
      stage2BatchMaxLines: options.settings.stage2BatchMaxLines,
      experimentalStagingLint: options.settings.experimentalStagingLint,
      enablePrtsWikiSearch: options.settings.enablePrtsWikiSearch,
      ...(options.pipelineMode === undefined ? {} : { pipelineMode: options.pipelineMode }),
    },
    ...(options.previousStage === undefined ? {} : { previousStage: options.previousStage }),
    ...(options.recentAssets === undefined ? {} : { recentAssets: options.recentAssets }),
    ...(options.directorScratchpad === undefined
      ? {}
      : { directorScratchpad: options.directorScratchpad }),
    ...(options.recentFloors === undefined ? {} : { recentFloors: options.recentFloors }),
    ...(options.currentMesId === undefined ? {} : { currentMesId: options.currentMesId }),
    ...(options.variables === undefined ? {} : { variables: options.variables }),
    ...(options.playerNames === undefined ? {} : { playerNames: options.playerNames }),
    ...(options.userCustomPortraitId === undefined
      ? {}
      : { userCustomPortraitId: options.userCustomPortraitId }),
    ...(options.boundPlayerPortrait === undefined
      ? {}
      : { boundPlayerPortrait: options.boundPlayerPortrait }),
    ...(options.characterLocks === undefined ? {} : { characterLocks: options.characterLocks }),
    ...(options.worldbookContext === undefined
      ? {}
      : { worldbookContext: options.worldbookContext }),
    ...(options.isUserDoctor === undefined ? {} : { isUserDoctor: options.isUserDoctor }),
    ...(options.userPersona === undefined ? {} : { userPersona: options.userPersona }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    fetchImpl,
    searchPrtsWikiImpl: async (wikiOpts) => searchPrtsWiki(wikiOpts),
    ...(options.onStageProgress === undefined ? {} : { onStageProgress: options.onStageProgress }),
    ...(options.onBatchCompiled === undefined ? {} : { onBatchCompiled: options.onBatchCompiled }),
    onTraceStep: (step) => {
      if (step.kind === 'tool_call') {
        logger?.info('director', `Agent 工具调用（${step.stage}）：${step.toolName ?? ''}`, {
          mesId: options.currentMesId ?? -1,
          turn: step.turn,
          ok: step.ok ?? false,
          hits: step.hits ?? 0,
          cached: step.cached ?? false,
          ms: step.durationMs,
        });
      } else if (step.kind === 'format_repair') {
        logger?.warn('director', `导演输出触发 1 次定向自修（${step.stage}）`, {
          mesId: options.currentMesId ?? -1,
          turn: step.turn,
          ms: step.durationMs,
        });
      } else if (step.kind === 'staging_lint_revision') {
        logger?.warn('director', `实验性批级演出审查触发 1 次流式前返工（${step.stage}）`, {
          mesId: options.currentMesId ?? -1,
          turn: step.turn,
          adopted: step.ok ?? false,
          ms: step.durationMs,
        });
      } else {
        logger?.debug('director', `Agent 第 ${step.turn} 轮模型返回（${step.stage}）`, {
          mesId: options.currentMesId ?? -1,
          ms: step.durationMs,
          ...(step.finishReason ? { finishReason: step.finishReason } : {}),
        });
      }
    },
  });

  const traceSteps: DirectorTraceStep[] = engineResult.trace.map((step) => ({
    turn: step.turn,
    kind: step.kind,
    ...(step.toolName === undefined ? {} : { toolName: step.toolName }),
    ...(step.argsPreview === undefined ? {} : { argsPreview: step.argsPreview }),
    durationMs: step.durationMs,
    ...(step.ok === undefined ? {} : { ok: step.ok }),
    ...(step.hits === undefined ? {} : { hits: step.hits }),
    ...(step.cached === undefined ? {} : { cached: step.cached }),
    ...(step.finishReason === undefined ? {} : { finishReason: step.finishReason }),
    ...(step.reasoningTokens === undefined ? {} : { reasoningTokens: step.reasoningTokens }),
    ...(step.resultPreview === undefined ? {} : { resultPreview: step.resultPreview }),
    ...(step.outputPreview === undefined ? {} : { outputPreview: step.outputPreview }),
  }));

  logger?.recordDirectorTrace({
    mesId: options.currentMesId ?? null,
    mode: engineResult.mode,
    model: engineResult.model,
    modelTurns: engineResult.modelTurns,
    toolCallCount: engineResult.toolCallCount,
    latencyMs: engineResult.latencyMs,
    promptTokens: engineResult.usage.promptTokens,
    cacheHitTokens: engineResult.usage.cacheHitTokens,
    completionTokens: engineResult.usage.completionTokens,
    repaired: engineResult.repaired,
    truncated: engineResult.truncated,
    userPromptPreview: engineResult.userPrompt,
    finalJsonlPreview: engineResult.jsonl,
    steps: traceSteps,
  });

  return {
    mode: engineResult.mode,
    pipelineMode: engineResult.pipelineMode,
    writeMode: engineResult.writeMode,
    model: engineResult.model,
    reasoningEffort: engineResult.reasoningEffort,
    modelTurns: engineResult.modelTurns,
    toolCallCount: engineResult.toolCallCount,
    stage2ExtraToolCalls: engineResult.stage2ExtraToolCalls,
    zeroHitToolCalls: engineResult.zeroHitToolCalls,
    batchSizes: engineResult.batchSizes,
    lineCoverage: engineResult.lineCoverage,
    anchorCoverage: engineResult.anchorCoverage,
    repaired: engineResult.repaired,
    partial: engineResult.partial,
    truncated: engineResult.truncated,
    completedLineRange: engineResult.completedLineRange,
    finishReasons: engineResult.finishReasons,
    playerPortraitBlockedCount: engineResult.playerPortraitBlockedCount,
    jsonl: engineResult.jsonl,
    directorPlan: engineResult.directorPlan ?? null,
    userPrompt: engineResult.userPrompt,
    trace: traceSteps,
    script: engineResult.script,
    seedOps: engineResult.seedOps,
    playableScript: engineResult.playableScript,
    nextStageSnapshot: engineResult.nextStageSnapshot,
    scratchpadNote: engineResult.scratchpadNote,
    warnings: engineResult.warnings,
    infos: engineResult.infos,
    usage: engineResult.usage,
    stage1Stats: engineResult.stage1Stats,
    stage2Batches: engineResult.stage2Batches,
    assetSheet: engineResult.assetSheet,
    latencyMs: engineResult.latencyMs,
  };
}
