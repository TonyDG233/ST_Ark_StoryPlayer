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
  buildFloorCacheKey,
  createFloorDirectorCache,
  type FloorDirectorCache,
  type FloorDirectorCacheEntry,
  hashFloorText,
} from './adapters/director-cache';
export {
  type ArkExtensionSettings,
  attachStFloorButtons,
  DEFAULT_ARK_EXTENSION_SETTINGS,
  type FloorMessageSnapshot,
  getStContext,
  type HostEnvironment,
  MAX_EXTENSION_SETTINGS_BYTES,
  normalizeExtensionSettings,
  readStChatIdentity,
  readStExtensionSettings,
  readStFloorMessage,
  readStHostNames,
  resolveHostEnvironment,
  ST_EXTENSION_SETTINGS_KEY,
  type StFloorButtonsHandle,
  writeStExtensionSettings,
} from './adapters/st-host';
export {
  ARK_HOST_RUNTIME_KEY,
  ARK_PLAYER_STYLE_ID,
  bootstrapSelfContained,
  captureExtensionScriptBaseUrl,
  createStExtensionRuntime,
  getMountedExtensionRuntime,
  mountStage,
  type PlayFloorResult,
  type StExtensionRuntime,
  type StExtensionRuntimeOptions,
} from './app/mount';
export {
  createStoryPlayerController,
  type StoryPlayerController,
  type StoryPlayerControllerOptions,
  type StoryPlayerSnapshot,
} from './app/player-controller';
export { compileFromAnnotations, EMOTION_NAMES } from './core/compile/from-annotations';
export { compileFromDsl } from './core/compile/from-dsl';
export {
  type BackgroundCatalogEntry,
  type BackgroundSemanticEntry,
  CORE_EMOTION_NAMES,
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
  tryParseBackgroundSemanticsFile,
  tryParseFaceEmotionsFile,
} from './core/data/catalogs';
export { parseSourceVersionFile } from './core/data/schema';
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
  formatPackStateLabel,
} from './core/director/catalog-adapter';
export {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  type CompactDirectorIndex,
  type CompactIndexLimits,
  type CompactIndexMode,
  type CompactIndexStats,
  type CompressedStageActor,
  type CompressedStageSnapshot,
  DIRECTOR_OPENAI_TOOLS,
  type DirectorFloorPrompt,
  estimateDeepSeekTokens,
  extractCompressedStageSnapshot,
  formatCompressedStageSnapshot,
} from './core/director/compact-index';
export {
  clampMaxToolTurns,
  type DirectorLoopState,
  INITIAL_DIRECTOR_STATE,
  isExhausted,
  MAX_ALLOWED_TOOL_TURNS,
  MAX_TOOL_TURNS,
  nextAfterModel,
  nextAfterTools,
  shouldRequestRepair,
} from './core/director/loop';
export { buildDirectorPrompt, buildRepairHint } from './core/director/prompt';
export {
  type ExpandedRuntimeCatalogs,
  expandRuntimeCatalogPackage,
  isRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from './core/director/runtime-catalog';
export { runTool } from './core/director/tools';
export { stageAt } from './core/stage/stage-at';
export { stripPrtsWikitextWrapper } from './core/story/parse-story';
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
  paginateRichText,
  parseRichText,
  type RichChar,
  type RichRun,
  type RichTextPage,
  sliceRichRuns,
  unescapeStoryText,
} from './core/text/rich-text';
export { AssetLoader, domainOf } from './ui/asset-loader';
export { createStageFrame } from './ui/skin/frame';
export { createAvgSkin, DEFAULT_SKIN_PREFERENCES } from './ui/skin/skin';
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
