import { captureExtensionScriptBaseUrl, mountStage } from './app/mount';
import { ARK_PLAYER_ROOT_ID } from './types/domain';
import { VERSION } from './version';

export {
  type BrowserDirectorRunResult,
  buildSeedOpsFromSnapshot,
  compileCachedFloorJsonl,
  decodeGzipBase64Json,
  detectExtensionBaseUrl,
  type EmbeddedRuntimeAssets,
  type LoadedRuntimeCatalogs,
  loadRuntimeDirectorCatalogs,
  runBrowserDirectorFloor,
} from './adapters/browser-director';
export {
  type CatalogAssetResolverSources,
  createCatalogAssetResolver,
} from './adapters/catalog-asset-resolver';
export {
  ARK_CHAT_BUNDLE_SCHEMA_VERSION,
  type ArkChatBundle,
  buildArkChatBundle,
  type ChatArchiveStorageBackend,
  createIndexedDbChatArchiveBackend,
  isValidArkChatBundle,
  type TavernFileArchiveAdapterHooks,
} from './adapters/chat-archive-persistence';
export {
  CHAT_SIDECAR_SCHEMA_VERSION,
  type CharacterPortraitLock,
  type ChatPortraitOverrides,
  type ChatSidecarArchive,
  type ChatSidecarFloorRecord,
  type ChatSidecarStorage,
  type ChatSidecarStorageOptions,
  cacheEntryToSidecarFloor,
  computeChatHash,
  createChatSidecarStorage,
  createEmptyChatSidecarArchive,
  DEFAULT_SIDECAR_DEBOUNCE_MS,
  encodeUtf8ToBase64,
  isValidChatSidecarArchive,
  normalizeChatSidecarArchive,
  normalizePortraitOverrides,
  type SidecarBackendStatus,
  sidecarFloorToCacheEntry,
} from './adapters/chat-sidecar-storage';
export {
  buildFloorCacheKey,
  createFloorDirectorCache,
  DEFAULT_MAX_CACHE_BYTES,
  DEFAULT_MAX_CACHE_ENTRIES,
  estimateCacheEntryBytes,
  extractUsedAssetsSummary,
  type FloorDirectorCache,
  type FloorDirectorCacheEntry,
  hashFloorText,
  normalizeFloorCacheEntry,
  type UsedAssetsSummary,
} from './adapters/director-cache';
export {
  clearPrtsWikiMemoryCache,
  derivePrtsSearchHints,
  type PrtsWikiCacheEntry,
  type PrtsWikiHit,
  type PrtsWikiSearchOptions,
  type PrtsWikiSearchResult,
  searchPrtsWiki,
} from './adapters/prts-wiki-search';
export {
  createRuntimeLogger,
  type DirectorTraceRecord,
  type DirectorTraceStep,
  formatRuntimeLogLine,
  type RuntimeLogEntry,
  type RuntimeLogger,
  type RuntimeLoggerOptions,
  type RuntimeLogLevel,
  type RuntimeLogStage,
  sanitizeLogMeta,
  sanitizeLogString,
} from './adapters/runtime-logger';
export {
  API_KEY_OBFUSCATION_PREFIX,
  type ArkExtensionSettings,
  attachStLatestFloorButton,
  DEFAULT_ARK_EXTENSION_SETTINGS,
  type DirectorTriggerMode,
  deobfuscateApiKey,
  type FloorMessageSnapshot,
  findLatestAiFloorId,
  getStContext,
  type HostEnvironment,
  type LatestFloorButtonVisualState,
  MAX_EXTENSION_SETTINGS_BYTES,
  normalizeExtensionSettings,
  obfuscateApiKey,
  readRawStChatId,
  readStActiveWorldbookMeta,
  readStChatFloors,
  readStChatIdentity,
  readStExtensionSettings,
  readStFilePointers,
  readStFloorMessage,
  readStHostNames,
  readStRequestHeaders,
  readStUserPersona,
  registerTavernHelperScriptButton,
  resolveHostEnvironment,
  ST_EXTENSION_SETTINGS_KEY,
  type StHostEventHandlers,
  type StHostEventSubscription,
  type StLatestFloorButtonHandle,
  sendStHostChatMessage,
  showHostToast,
  subscribeStHostEvents,
  TAVERN_HELPER_MAIN_BUTTON_NAME,
  type TavernHelperButtonRegistration,
  writeStExtensionSettings,
  writeStFilePointer,
} from './adapters/st-host';
export {
  ARK_HOST_RUNTIME_KEY,
  ARK_PLAYER_STYLE_ID,
  bootstrapSelfContained,
  captureExtensionScriptBaseUrl,
  createStExtensionRuntime,
  getMountedExtensionRuntime,
  isMobilePortraitViewport,
  isMobileViewport,
  mountStage,
  type PlayFloorOptions,
  type PlayFloorResult,
  type StExtensionRuntime,
  type StExtensionRuntimeOptions,
} from './app/mount';
export {
  type AppendOpsMeta,
  createStoryPlayerController,
  type StoryPlayerController,
  type StoryPlayerControllerOptions,
  type StoryPlayerSnapshot,
} from './app/player-controller';
export {
  type AnchorTextEntry,
  type CharacterLockRule,
  compileFromAnnotations,
  DIRECTOR_THREE_ACTOR_SPREAD_X,
  EMOTION_NAMES,
  isDoctorPlayerIdentity,
  OFFICIAL_DOCTOR_PORTRAIT_IDS,
  stripMatchingOuterQuotes,
} from './core/compile/from-annotations';
export { compileFromDsl } from './core/compile/from-dsl';
export {
  type BackgroundCatalogEntry,
  type BackgroundSemanticEntry,
  type BgmSemanticEntry,
  CORE_EMOTION_NAMES,
  GENERIC_NPC_ROLES,
  type GenericNpcRole,
  type GenericNpcSemanticEntry,
  normalizeAvailability,
  parseAlterGroupsFile,
  parseBackgroundCatalogFile,
  parseBgmCatalogFile,
  parseCgCatalogFile,
  parseCharacterCatalogFile,
  parseFaceEmotionsFile,
  parseGeneratedSourceVersionFile,
  parsePortraitLayoutsFile,
  parseSfxCatalogFile,
  type SfxSemanticEntry,
  tryParseBackgroundSemanticsFile,
  tryParseBgmSemanticsFile,
  tryParseFaceEmotionsFile,
  tryParseGenericNpcSemanticsFile,
  tryParseSfxSemanticsFile,
  tryParseWorldbookPortraitMapFile,
  type WorldbookPortraitMapEntry,
  type WorldbookPortraitMapFile,
  type WorldbookUidReuseGuard,
} from './core/data/catalogs';
export { parseSourceVersionFile } from './core/data/schema';
export {
  extractStatusSceneClues,
  formatLineId,
  type PretagBlockHint,
  type PretaggedBlock,
  type PretaggedFloorResult,
  type ProseAnchor,
  type ProseLine,
  type ProseOutlineItem,
  pretagFloorMessage,
} from './core/director/block-pretagger';
export {
  type BackgroundMeta,
  type BgmMeta,
  buildDirectorCatalogBundle,
  type CharacterEntitySummary,
  type CharacterPackMeta,
  type DirectorCatalogBundle,
  type DirectorCatalogSources,
  deriveBackgroundSemantics,
  deriveBgmSemantics,
  deriveSfxMeta,
  formatPackStateLabel,
  type GenericNpcMeta,
  type SfxMeta,
} from './core/director/catalog-adapter';
export {
  buildCompactDirectorIndex,
  buildD0CatalogDirectorySummary,
  buildDirectorFloorPrompt,
  buildRepairHint,
  buildUnifiedDirectorSystemPrompt,
  type CompactDirectorIndex,
  type CompactIndexLimits,
  type CompactIndexMode,
  type CompactIndexStats,
  type CompressedStageActor,
  type CompressedStageSnapshot,
  clampMaxAgentTurns,
  clampMaxContextTokens,
  clampMaxOutputTokens,
  DEFAULT_MAX_AGENT_TURNS,
  DEFAULT_MAX_CONTEXT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DIRECTOR_OPENAI_TOOLS,
  type DirectorFloorPrompt,
  estimateDeepSeekTokens,
  extractCompressedStageSnapshot,
  formatCompressedStageSnapshot,
  formatFloorOutlineForPrompt,
  getDirectorToolsForMode,
  getStage2EscapeHatchTools,
  MAX_ALLOWED_AGENT_TURNS,
  MAX_ALLOWED_CONTEXT_TOKENS,
  MAX_ALLOWED_OUTPUT_TOKENS,
  MIN_CONTEXT_TOKENS,
  MIN_OUTPUT_TOKENS,
  type RecentAssetsContext,
  SEARCH_GENERIC_NPCS_TOOL,
  SEARCH_SFX_TOOL,
} from './core/director/compact-index';
export {
  DEFAULT_DIRECTOR_PROMPTS,
  type DefaultDirectorPrompts,
  joinPromptLines,
  renderPromptTemplate,
} from './core/director/default-prompts';
export {
  clampStage2BatchMaxChars,
  clampStage2BatchMaxLines,
  clampTwoStageThresholdChars,
  DEFAULT_TWO_STAGE_THRESHOLD_CHARS,
  type DirectorBatchCompiledEvent,
  type DirectorEngineInput,
  type DirectorEngineResult,
  type DirectorEngineSettings,
  type DirectorEngineTraceStep,
  type DirectorEngineUsage,
  type DirectorPipelineMode,
  type DirectorStageProgressEvent,
  formatLineRanges,
  formatValidatedAssetSheetMarkdown,
  type LineCoverageStats,
  normalizeChatEndpoint,
  type PrtsWikiSearchDelegate,
  type PrtsWikiSearchDelegateResult,
  parseAndValidateAssetSheet,
  runDirectorEngine,
  STAGE1_INLINE_PROSE_LIMIT_CHARS,
  STAGE2_BATCH_MAX_CHARS,
  STAGE2_BATCH_MAX_LINES,
  type Stage1ExecutionStats,
  type Stage2BatchExecutionStats,
  type Stage2BatchPlan,
  splitLinesIntoStage2Batches,
  stripCodeFence,
  type ValidatedAssetSheet,
} from './core/director/director-engine';
export {
  type CreateDraftBeatStoreOptions,
  createDraftBeatStore,
  type DirectorWriteMode,
  type DraftBatchStats,
  type DraftBeatInput,
  type DraftBeatStore,
  type DraftOpenAiToolDefinition,
  type DraftStoreFinalSnapshot,
  type DraftStoreToolResult,
  type DraftWriteToolName,
  evaluateFastPathQuality,
  FAST_PATH_COVERAGE_THRESHOLD,
  type FastPathQualityReport,
  FINISH_COVERAGE_THRESHOLD,
  formatAnchorRanges,
  INCREMENTAL_PROSE_THRESHOLD_CHARS,
  INCREMENTAL_WRITE_OPENAI_TOOLS,
  isDraftWriteToolName,
  isThinkingModelName,
  MAX_APPEND_BATCH_BEATS,
  MAX_FINISH_REJECTIONS,
  normalizeReasoningEffort,
  type ReasoningEffort,
  selectDirectorWriteMode,
  shouldOmitTemperature,
} from './core/director/draft-store';
export {
  COMPACT_EFFECTOR_PLAYBOOK,
  FULL_EFFECTOR_PLAYBOOK_MD,
} from './core/director/effector-playbook';
export {
  type AssetCoverageDomainStat,
  type AssetCoverageSummary,
  type ExpandedRuntimeCatalogs,
  expandRuntimeCatalogPackage,
  isRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from './core/director/runtime-catalog';
export {
  buildStagingRevisionUserPrompt,
  DEFAULT_FROZEN_STAGE_MIN_BEATS,
  hasUnclosedItalicAsterisk,
  isStrictlyBetterRevision,
  type LintDirectorBatchInput,
  lintDirectorBatch,
  type StagingLintCode,
  type StagingLintIssue,
  type StagingLintReport,
  type StagingLintSeverity,
} from './core/director/staging-linter';
export {
  type BackgroundHit,
  type BgmHit,
  type CharacterHit,
  computeFuzzySimilarity,
  formatBackgroundHitCompact,
  formatBgmHitCompact,
  formatCharacterHitCompact,
  formatGenericNpcHitCompact,
  formatSfxHitCompact,
  type GenericNpcHit,
  runTool,
  type SfxHit,
  searchBackgrounds,
  searchBgm,
  searchCharacters,
  searchGenericNpcs,
  searchSfx,
} from './core/director/tools';
export {
  buildDirectorVfs,
  createVfsToolExecutionState,
  type DirectorVfs,
  isVfsToolName,
  PRTS_WIKI_OPENAI_TOOL,
  runVfsTool,
  VFS_OPENAI_TOOLS,
  type VfsChatFloorInput,
  type VfsOpenAiToolDefinition,
  type VfsToolExecutionState,
  type VfsToolRunResult,
} from './core/director/vfs-tools';
export {
  normalizeWorldbookPortraitMode,
  type ResolvedWorldbookPortraitContext,
  resolveWorldbookPortraitContext,
  type WorldbookHostEntryMeta,
  type WorldbookMatchedForm,
  type WorldbookPortraitMode,
} from './core/director/worldbook-matcher';
export { stageAt } from './core/stage/stage-at';
export { stripPrtsWikitextWrapper } from './core/story/parse-story';
export {
  DEFAULT_MAX_BEAT_VISIBLE_CHARS,
  splitOverflowBeatText,
} from './core/text/beat-splitter';
export {
  DEFAULT_CHAR_NAME,
  DEFAULT_NICKNAME,
  expandStoryMacros,
  type MacroContext,
  normalizeMacroContext,
} from './core/text/macros';
export {
  collapseRichChars,
  type ParsedRichText,
  type ParseRichTextOptions,
  paginateRichText,
  parseRichText,
  type RichChar,
  type RichRun,
  type RichTextPage,
  sliceRichRuns,
  unescapeStoryText,
} from './core/text/rich-text';
export { AssetLoader, domainOf } from './ui/asset-loader';
export {
  createLocationBannerLayer,
  evaluateLocationBannerFrame,
  LOCATION_BANNER_EMBLEM_EXIT_MS,
  LOCATION_BANNER_ENTER_MS,
  LOCATION_BANNER_NON_BLOCKING_TAIL_MS,
  LOCATION_BANNER_STEADY_END_MS,
  LOCATION_BANNER_TEXT_EXIT_MS,
  LOCATION_BANNER_TOTAL_MS,
  type LocationBannerFrame,
  type LocationBannerLayer,
  type LocationBannerShowInput,
} from './ui/location-banner';
export { createStageFrame } from './ui/skin/frame';
export {
  createAvgSkin,
  DEFAULT_SKIN_PREFERENCES,
  LOG_WINDOW_BATCH_SIZE,
} from './ui/skin/skin';
export {
  parseTavernLogSegments,
  renderTavernMessageBody,
  type TavernLogSegment,
} from './ui/skin/tavern-log-render';
export {
  computeActorBox,
  computeSlotCenterX,
  DEFAULT_SLOT_DELTA,
  DEFAULT_STAGE_HEIGHT,
  DEFAULT_STAGE_WIDTH,
  findPortraitLayoutPack,
  portraitLogicalId,
  resolvePortraitRenderPlan,
  SLOT_POS,
} from './ui/stage-layout';
export { createStageRenderer } from './ui/stage-renderer';
export { VERSION } from './version';

/** 扩展入口：幂等挂载根容器，永不抛错。 */
export function bootstrap(doc: Document = document): HTMLElement | null {
  try {
    const existing = doc.getElementById(ARK_PLAYER_ROOT_ID);
    if (existing !== null) {
      return existing;
    }
    return mountStage(doc, VERSION);
  } catch {
    return null;
  }
}

if (typeof document !== 'undefined') {
  captureExtensionScriptBaseUrl(document);
  bootstrap();
}
