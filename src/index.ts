import { mountStage } from './app/mount';
import { ARK_PLAYER_ROOT_ID } from './types/domain';
import { VERSION } from './version';

export { mountStage } from './app/mount';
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
export { AssetLoader, domainOf } from './ui/asset-loader';
export { createStageFrame } from './ui/skin/frame';
export { createAvgSkin } from './ui/skin/skin';
export {
  computeActorBox,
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
