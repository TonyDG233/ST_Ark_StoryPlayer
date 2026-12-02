/**
 * 极简运行时分发索引契约与还原器（随 `dist/runtime-catalogs.json` 分发）：
 * - 剔除 chapters/observedSpeakers/本地路径等离线审计字段，仅保留在线运行所需元数据；
 * - 纯函数、零 DOM / Node API；可直接展开为 `DirectorCatalogBundle`、`PortraitLayoutTable`
 *   与 `CatalogAssetResolverSources`，并支持热合并外部可选 `face_emotions.json` 与 `background_semantics.json`。
 */

import type {
  BackgroundCatalogEntry,
  BackgroundCatalogFile,
  BackgroundSemanticEntry,
  BgmCatalogEntry,
  BgmCatalogFile,
  BgmSemanticEntry,
  CharacterCatalogEntry,
  CharacterCatalogFile,
  FaceEmotionsFile,
  GenericNpcSemanticEntry,
  PortraitLayoutPack,
  PortraitLayoutsFile,
  PortraitSprite,
  SfxCatalogEntry,
  SfxCatalogFile,
  SfxSemanticEntry,
  WorldbookPortraitMapFile,
} from '../data/catalogs';
import { buildDirectorCatalogBundle, type DirectorCatalogBundle } from './catalog-adapter';

/** 构建期自动扫描产出的单资产域三阶段覆盖统计（绝不硬编码数字）。 */
export interface AssetCoverageDomainStat {
  readonly id:
    | 'backgrounds'
    | 'characterNames'
    | 'characterStates'
    | 'faceEmotions'
    | 'bgm'
    | 'genericNpcs'
    | 'sfx'
    | 'worldbookMap';
  readonly label: string;
  readonly total: number;
  readonly untagged: number;
  readonly agentTagged: number;
  readonly verified: number;
  readonly semanticCoveragePct: number;
  readonly verifiedPct: number;
}

export interface AssetCoverageSummary {
  readonly schemaVersion: 1;
  readonly domains: readonly AssetCoverageDomainStat[];
}

export interface CompactRuntimeCharacterPack {
  readonly id: string;
  readonly entityId: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly role: CharacterCatalogEntry['packRole'];
  readonly state?: string;
  /** 视觉重复包的规范指向（由 `character_states.json` 只读合流注入）。 */
  readonly dupOf?: string;
  /** 同包多套组精炼形态标签（由 `character_states.json` `groups[].shortLabel` 注入）。 */
  readonly groups?: readonly string[];
  /** 特殊视觉标签（如 `april_fools`、`shadow_mask`、`spectral_form`、`hologram`）。 */
  readonly tags?: readonly string[];
  /** 视觉渲染特效提示（如 `shadow_mask`、`spectral`、`hologram`）。 */
  readonly vfx?: string;
  /** 多形态角色的主线出现章节区分提示（如 `主线10章` / `主线9-14章`），单形态角色省略。 */
  readonly ch?: string;
  readonly freq: number;
  readonly defaultSprite?: string;
}

/** 预留给后续阶段的「用户自定义角色立绘导入/导出」扩展接口（当前仅留类型钩子，暂不实现 UI）。 */
export interface CustomPortraitPackExtension {
  readonly id: string;
  readonly entityId: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly stateLabel?: string;
  readonly imageUrl?: string;
}

/** 预留给后续阶段的「用户自定义导演提示词导入/导出」扩展接口（当前仅留类型钩子，暂不实现 UI）。 */
export interface CustomDirectorPromptProfile {
  readonly profileId: string;
  readonly label: string;
  readonly extraRulesAppend?: string;
}

export interface CompactRuntimePortraitSprite {
  readonly n: string;
  readonly o?: string;
  readonly rw?: number;
  readonly rh?: number;
  readonly f?: readonly [number, number, number, number];
  readonly ib?: boolean;
  readonly gi?: number;
  readonly fr?: boolean;
  readonly wb?: boolean;
}

export interface CompactRuntimePortraitPack {
  readonly b?: string;
  readonly ob: string;
  readonly g: 'prts-pos-size' | 'bbox-k';
  readonly w?: number;
  readonly h?: number;
  readonly l?: number;
  readonly t?: number;
  readonly px?: number;
  readonly py?: number;
  readonly sx?: number;
  readonly sy?: number;
  readonly sp: readonly CompactRuntimePortraitSprite[];
}

export interface CompactRuntimeBackground {
  readonly id: string;
  readonly grp?: string;
  readonly freq: number;
  readonly online?: string;
  readonly label?: string;
  readonly region?: string;
  readonly setting?: 'indoor' | 'outdoor';
  readonly tod?: 'day' | 'night' | 'dusk' | 'dawn';
  readonly kw?: readonly string[];
}

export interface CompactRuntimeBgm {
  readonly k: string;
  readonly dn?: string;
  readonly bank?: string;
  readonly freq: number;
  readonly loop?: string;
  readonly intro?: string;
  readonly single?: string;
}

export interface CompactRuntimeSfx {
  readonly k: string;
  readonly freq: number;
  readonly dur: number;
  readonly single?: string;
  readonly loop?: string;
  readonly intro?: string;
}

export interface RuntimeCatalogPackage {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly layoutScaleK: number;
  readonly onlineRules: {
    readonly portraitTemplate: string;
    readonly backgroundTemplate: string;
    readonly bgmTemplate: string;
    readonly sfxTemplate: string;
  };
  readonly characters: readonly CompactRuntimeCharacterPack[];
  readonly portraits: Readonly<Record<string, CompactRuntimePortraitPack>>;
  readonly backgrounds: readonly CompactRuntimeBackground[];
  readonly bgms: readonly CompactRuntimeBgm[];
  readonly sfx?: readonly CompactRuntimeSfx[];
  readonly coverageStats?: AssetCoverageSummary;
}

export interface ExpandedRuntimeCatalogs {
  readonly bundle: DirectorCatalogBundle;
  readonly portraitLayouts: PortraitLayoutsFile;
  readonly backgrounds: BackgroundCatalogFile;
  readonly bgms: BgmCatalogFile;
  readonly sfx: SfxCatalogFile;
  readonly worldbookPortraitMap: WorldbookPortraitMapFile | null;
  readonly coverageStats: AssetCoverageSummary | null;
}

export function isRuntimeCatalogPackage(input: unknown): input is RuntimeCatalogPackage {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return false;
  }
  const obj = input as Record<string, unknown>;
  return (
    obj.schemaVersion === 1 &&
    Array.isArray(obj.characters) &&
    typeof obj.portraits === 'object' &&
    obj.portraits !== null &&
    Array.isArray(obj.backgrounds) &&
    Array.isArray(obj.bgms)
  );
}

const RUNTIME_ENTITY_ROLE_PRIORITY: Readonly<Record<string, number>> = {
  story_default: 0,
  operator: 1,
  early_npc: 2,
  outfit_or_state: 3,
  alter: 4,
  cameo_or_memory: 5,
  other: 6,
};

function runtimeRoleRank(role: string): number {
  return RUNTIME_ENTITY_ROLE_PRIORITY[role] ?? 6;
}

function runtimeSpecialRank(tags?: readonly string[], vfx?: string): number {
  if (tags?.includes('april_fools')) return 2;
  if (tags?.includes('shadow_mask') || vfx === 'shadow_mask') return 1;
  return 0;
}

/**
 * 将压缩运行时索引展开为正式 `DirectorCatalogBundle` 与资源解析表，
 * 同时无缝热合并旁路落盘的 `face_emotions.json`、`background_semantics.json`、
 * `bgm_semantics.json`、`generic_npc_semantics.json` 与 `sfx_semantics.json`。
 */
export function expandRuntimeCatalogPackage(
  pkg: RuntimeCatalogPackage,
  extras?: {
    readonly faceEmotions?: FaceEmotionsFile | null;
    readonly backgroundSemantics?: Readonly<Record<string, BackgroundSemanticEntry>> | null;
    readonly bgmSemantics?: Readonly<Record<string, BgmSemanticEntry>> | null;
    readonly genericNpcSemantics?: Readonly<Record<string, GenericNpcSemanticEntry>> | null;
    readonly sfxSemantics?: Readonly<Record<string, SfxSemanticEntry>> | null;
    readonly worldbookPortraitMap?: WorldbookPortraitMapFile | null;
  },
): ExpandedRuntimeCatalogs {
  const charMap: Record<string, CharacterCatalogEntry> = {};
  const entityMap: CharacterCatalogFile['entities'] = {};
  const entityBestCandidate: Record<
    string,
    { dupRank: number; specialRank: number; roleRank: number; freq: number }
  > = {};

  for (const item of pkg.characters) {
    charMap[item.id] = {
      name: item.name,
      nameSource: 'prts-wiki',
      nameStatus: 'mapped',
      aliases: [...(item.aliases ?? [])],
      extraAliases: [],
      archetypeTags: [],
      observedSpeakers: [],
      charId: item.entityId,
      baseCharId: item.entityId,
      alterGroupId: null,
      alterGroup: [],
      form: item.role === 'alter' ? 'alter' : item.role === 'outfit_or_state' ? 'outfit' : 'base',
      isAlter: item.role === 'alter',
      forms: [],
      defaultPack: item.id,
      packPath: item.id,
      frequency: item.freq,
      chapters: [],
      sortIndex: 0,
      mappingReason: 'runtime-bundle',
      sprites: [
        {
          name: item.defaultSprite ?? '1$1',
          alias: '',
          alpha: null,
          isWholeBody: true,
        },
      ],
      entityId: item.entityId,
      canonicalName: item.name,
      isGenericNpc: false,
      packRole: item.role,
      stateLabel: item.state ?? null,
      ...(item.dupOf === undefined ? {} : { visualDuplicateOf: item.dupOf }),
      ...(item.groups === undefined || item.groups.length === 0
        ? {}
        : { groupLabels: [...item.groups] }),
      ...(item.tags === undefined || item.tags.length === 0 ? {} : { specialTags: [...item.tags] }),
      ...(item.vfx === undefined ? {} : { visualEffect: item.vfx }),
      ...(item.ch === undefined ? {} : { chapterHint: item.ch }),
    };

    const cand = {
      dupRank: item.dupOf === undefined ? 0 : 1,
      specialRank: runtimeSpecialRank(item.tags, item.vfx),
      roleRank: runtimeRoleRank(item.role),
      freq: item.freq,
    };
    const existingEntity = entityMap[item.entityId];
    if (existingEntity === undefined) {
      entityMap[item.entityId] = {
        canonicalName: item.name,
        packs: [item.id],
        packRoles: { [item.id]: item.role },
      };
      entityBestCandidate[item.entityId] = cand;
    } else {
      existingEntity.packs.push(item.id);
      existingEntity.packRoles[item.id] = item.role;
      const best = entityBestCandidate[item.entityId];
      const isBetter =
        best === undefined ||
        cand.dupRank < best.dupRank ||
        (cand.dupRank === best.dupRank && cand.specialRank < best.specialRank) ||
        (cand.dupRank === best.dupRank &&
          cand.specialRank === best.specialRank &&
          cand.roleRank < best.roleRank) ||
        (cand.dupRank === best.dupRank &&
          cand.specialRank === best.specialRank &&
          cand.roleRank === best.roleRank &&
          cand.freq > best.freq);
      if (isBetter) {
        existingEntity.canonicalName = item.name;
        entityBestCandidate[item.entityId] = cand;
      }
    }
  }

  const charactersFile: CharacterCatalogFile = {
    schemaVersion: 8,
    characters: charMap,
    entities: entityMap,
    missing: [],
    sourceVersion: {
      counts: {},
      hubs: pkg.version,
      stories: { fileCount: 0, sha256: 'runtime', totalBytes: 0 },
    },
  };

  const bgMap: Record<string, BackgroundCatalogEntry> = {};
  for (const bg of pkg.backgrounds) {
    bgMap[bg.id] = {
      kind: 'scene',
      availability: 'online-only',
      frequency: bg.freq,
      ...(bg.grp === undefined ? {} : { group: bg.grp }),
      ...(bg.online === undefined ? {} : { online: bg.online }),
      ...(bg.label === undefined ? {} : { label: bg.label }),
      ...(bg.region === undefined ? {} : { region: bg.region }),
      ...(bg.setting === undefined ? {} : { setting: bg.setting }),
      ...(bg.tod === undefined ? {} : { timeOfDay: bg.tod }),
      ...(bg.kw === undefined ? {} : { keywords: [...bg.kw] }),
    };
  }
  const backgroundsFile: BackgroundCatalogFile = {
    schemaVersion: 1,
    backgrounds: bgMap,
    missing: [],
    onlineRules: {
      template: pkg.onlineRules.backgroundTemplate,
      source: 'runtime-bundle',
    },
    sourceVersion: { bgDirCount: pkg.backgrounds.length },
  };

  const bgmMap: Record<string, BgmCatalogEntry> = {};
  for (const track of pkg.bgms) {
    const online =
      track.loop !== undefined || track.intro !== undefined || track.single !== undefined
        ? {
            ...(track.intro === undefined ? {} : { intro: track.intro }),
            ...(track.loop === undefined ? {} : { loop: track.loop }),
            ...(track.single === undefined ? {} : { single: track.single }),
          }
        : null;
    bgmMap[track.k] = {
      kind: 'bgm',
      availability: 'online-only',
      frequency: track.freq,
      online,
      ...(track.dn === undefined ? {} : { displayName: track.dn }),
      ...(track.bank === undefined ? {} : { bank: track.bank }),
    };
  }
  const bgmsFile: BgmCatalogFile = {
    schemaVersion: 1,
    bgm: bgmMap,
    onlineRules: {
      bgm: pkg.onlineRules.bgmTemplate,
      sfx: pkg.onlineRules.sfxTemplate,
      source: 'runtime-bundle',
    },
    sourceVersion: {
      audioBytes: 0,
      audioFileCount: pkg.bgms.length,
      avgMaterialsEntries: 0,
      containerIndexEntries: 0,
      duplicateStemCount: 0,
      storyFileCount: 0,
      commands: { playMusic: 0, playSound: 0, stopMusic: 0, stopSound: 0 },
    },
  };

  const portraitsMap: Record<string, PortraitLayoutPack> = {};
  for (const [packId, p] of Object.entries(pkg.portraits)) {
    const sprites: PortraitSprite[] = p.sp.map((s) => ({
      name: s.n,
      onlineName: s.o ?? s.n.toLowerCase(),
      alias: '',
      availability: 'online-only',
      ...(s.rw === undefined ? {} : { rawWidth: s.rw }),
      ...(s.rh === undefined ? {} : { rawHeight: s.rh }),
      ...(s.f === undefined ? {} : { face: [s.f[0], s.f[1], s.f[2], s.f[3]] }),
      ...(s.ib === undefined ? {} : { isBody: s.ib }),
      ...(s.gi === undefined ? {} : { groupIndex: s.gi }),
      ...(s.wb === undefined ? {} : { isWholeBody: s.wb }),
      ...(s.fr === true ? { geometrySource: 'face-rect' as const } : {}),
    }));
    portraitsMap[packId] = {
      bodySprite: p.b ?? null,
      geometrySource: p.g,
      onlineBase: p.ob,
      sprites,
      ...(p.w === undefined ? {} : { width: p.w }),
      ...(p.h === undefined ? {} : { height: p.h }),
      ...(p.l === undefined ? {} : { left: p.l }),
      ...(p.t === undefined ? {} : { top: p.t }),
      ...(p.px !== undefined && p.py !== undefined ? { pos: { x: p.px, y: p.py } } : {}),
      ...(p.sx !== undefined && p.sy !== undefined ? { size: { x: p.sx, y: p.sy } } : {}),
    };
  }
  const portraitLayouts: PortraitLayoutsFile = {
    schemaVersion: 2,
    layoutScaleK: pkg.layoutScaleK,
    onlineRules: {
      portraitTemplate: pkg.onlineRules.portraitTemplate,
      alphaTemplate: null,
      source: 'runtime-bundle',
    },
    sourceVersion: {
      charactersDirCount: Object.keys(portraitsMap).length,
      hubsSha256: pkg.version,
    },
    portraits: portraitsMap,
  };

  const sfxMap: Record<string, SfxCatalogEntry> = {};
  for (const item of pkg.sfx ?? []) {
    const online =
      item.single !== undefined || item.loop !== undefined || item.intro !== undefined
        ? {
            ...(item.single === undefined ? {} : { single: item.single }),
            ...(item.loop === undefined ? {} : { loop: item.loop }),
            ...(item.intro === undefined ? {} : { intro: item.intro }),
          }
        : null;
    sfxMap[item.k] = {
      key: item.k,
      kind: 'sfx',
      availability: 'online-only',
      online,
      bytes: 0,
      path: item.k,
      container: null,
      pathId: null,
      durationMs: item.dur,
      durationSource: 'runtime-bundle',
      frequency: { key: item.freq, intro: 0, loop: 0 },
      intro: null,
      loop: null,
      variants: [],
      chapters: [],
    };
  }
  const sfxFile: SfxCatalogFile = {
    schemaVersion: 1,
    sfx: sfxMap,
    missing: [],
    onlineRules: {
      bgm: pkg.onlineRules.bgmTemplate,
      sfx: pkg.onlineRules.sfxTemplate,
      source: 'runtime-bundle',
    },
    sourceVersion: {
      audioBytes: 0,
      audioFileCount: Object.keys(sfxMap).length,
      avgMaterialsEntries: 0,
      containerIndexEntries: 0,
      duplicateStemCount: 0,
      storyFileCount: 0,
      commands: { playMusic: 0, playSound: 0, stopMusic: 0, stopSound: 0 },
    },
  };

  const bundle = buildDirectorCatalogBundle({
    characters: charactersFile,
    backgrounds: backgroundsFile,
    bgms: bgmsFile,
    sfx: sfxFile,
    portraitLayouts,
    faceEmotions: extras?.faceEmotions ?? null,
    backgroundSemantics: extras?.backgroundSemantics ?? null,
    bgmSemantics: extras?.bgmSemantics ?? null,
    genericNpcSemantics: extras?.genericNpcSemantics ?? null,
    sfxSemantics: extras?.sfxSemantics ?? null,
  });

  return {
    bundle,
    portraitLayouts,
    backgrounds: backgroundsFile,
    bgms: bgmsFile,
    sfx: sfxFile,
    worldbookPortraitMap: extras?.worldbookPortraitMap ?? null,
    coverageStats: pkg.coverageStats ?? null,
  };
}
