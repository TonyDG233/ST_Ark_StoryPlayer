import { mountStage } from './app/mount';
import { ARK_PLAYER_ROOT_ID } from './types/domain';
import { VERSION } from './version';

export {
  type CatalogAssetResolverSources,
  createCatalogAssetResolver,
} from './adapters/catalog-asset-resolver';
export { mountStage } from './app/mount';
export {
  createStoryPlayerController,
  type StoryPlayerController,
  type StoryPlayerControllerOptions,
  type StoryPlayerSnapshot,
} from './app/player-controller';
export { compileFromAnnotations, EMOTION_NAMES } from './core/compile/from-annotations';
export { compileFromDsl } from './core/compile/from-dsl';
export {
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
  tryParseFaceEmotionsFile,
} from './core/data/catalogs';
export { parseSourceVersionFile } from './core/data/schema';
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
  bootstrap();
}
