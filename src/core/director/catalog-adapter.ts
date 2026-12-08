/**
 * 导演层目录适配器与解耦解析器：
 * - 将 `data/generated/*.json` 转为 `DirectorIndex`、`AllowedAssets`、`EmotionMap` 与角色名/状态解析器；
 * - 对 `face_emotions.json` 完全可选且部分覆盖友好（已标走 13 情绪映射 + 近邻回退，未标静默回退基准立绘）；
 * - 对背景语义兼容 `background_semantics.json` 旁路文件、catalog 内嵌语义字段与 `group`+词根确定性初分三层回退。
 * 纯函数、零 DOM / Node API、字节序完全确定。
 */

import type { AllowedAssets, EmotionMap } from '../compile/from-annotations';
import type {
  BackgroundCatalogEntry,
  BackgroundCatalogFile,
  BackgroundSemanticEntry,
  BgmCatalogEntry,
  BgmCatalogFile,
  BgmSemanticEntry,
  CgCatalogFile,
  CharacterCatalogEntry,
  CharacterCatalogFile,
  CoreEmotion,
  FaceEmotionsFile,
  GenericNpcSemanticEntry,
  PortraitLayoutsFile,
  SfxCatalogEntry,
  SfxCatalogFile,
  SfxSemanticEntry,
} from '../data/catalogs';
import type {
  BackgroundEntry,
  BgmEntry,
  CgEntry,
  CharacterEntry,
  DirectorIndex,
  GenericNpcEntry,
} from './types';

export interface DirectorCatalogSources {
  readonly characters: CharacterCatalogFile;
  readonly backgrounds: BackgroundCatalogFile;
  readonly bgms: BgmCatalogFile;
  readonly sfx?: SfxCatalogFile | null;
  readonly cgs?: CgCatalogFile | null;
  readonly portraitLayouts?: PortraitLayoutsFile | null;
  readonly faceEmotions?: FaceEmotionsFile | null;
  readonly backgroundSemantics?: Readonly<Record<string, BackgroundSemanticEntry>> | null;
  readonly bgmSemantics?: Readonly<Record<string, BgmSemanticEntry>> | null;
  readonly genericNpcSemantics?: Readonly<Record<string, GenericNpcSemanticEntry>> | null;
  readonly sfxSemantics?: Readonly<Record<string, SfxSemanticEntry>> | null;
}

export interface CharacterPackMeta {
  readonly packId: string;
  readonly entityId: string;
  readonly name: string;
  readonly packRole: CharacterCatalogEntry['packRole'];
  readonly stateLabel: string;
  readonly visualDuplicateOf?: string;
  readonly groupLabels?: readonly string[];
  readonly specialTags?: readonly string[];
  readonly visualEffect?: string;
  readonly chapterHint?: string;
  readonly isGenericNpc?: boolean;
  readonly frequency: number;
  readonly hasFaceEmotions: boolean;
  readonly emotions: readonly CoreEmotion[];
}

export interface GenericNpcMeta {
  readonly packId: string;
  readonly region: string;
  readonly role: string;
  readonly gender: string;
  readonly ageGroup: string;
  readonly race?: string;
  readonly visualBrief: string;
  readonly keywords: readonly string[];
  readonly emotions?: readonly string[];
}

export interface CharacterEntitySummary {
  readonly entityId: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly totalFrequency: number;
  readonly defaultPackId: string;
  readonly packs: readonly CharacterPackMeta[];
}

export interface BackgroundMeta {
  readonly id: string;
  readonly label: string;
  readonly region?: string;
  readonly indoor?: boolean;
  readonly timeOfDay?: 'day' | 'night' | 'dusk' | 'dawn';
  readonly keywords: readonly string[];
  readonly frequency: number;
  readonly semanticSource: 'sidecar' | 'catalog' | 'heuristic';
}

export interface BgmMeta {
  readonly key: string;
  readonly displayName?: string;
  readonly titleZh?: string;
  readonly activity?: string;
  readonly mood: readonly string[];
  readonly scenes?: readonly string[];
  readonly summary?: string;
  readonly contrastUse?: string;
  readonly keywords?: readonly string[];
  readonly region?: string;
  readonly intensity: 1 | 2 | 3;
  readonly frequency: number;
  readonly semanticSource: 'sidecar' | 'heuristic';
}

export type SfxCategory = 'env' | 'move' | 'door_obj' | 'combat' | 'alert_fx' | 'other';

export interface SfxMeta {
  readonly key: string;
  readonly category: SfxCategory;
  readonly durationMs: number;
  readonly frequency: number;
  readonly isLoop: boolean;
  readonly nameZh?: string;
  readonly scenes?: readonly string[];
  readonly intensity?: string;
  readonly keywords?: readonly string[];
  readonly semanticSource: 'sidecar' | 'heuristic';
}

export interface DirectorCatalogBundle {
  readonly index: DirectorIndex;
  readonly allowedAssets: AllowedAssets;
  readonly emotionMap: EmotionMap;
  /** 仅记录带非 normal 体态备注的表情注解（packId -> coreEmotion -> bodyNote，用于给导演拼出「悲伤(濒死)」提示）。 */
  readonly emotionNotes: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly defaultSprites: Readonly<Record<string, string>>;
  readonly entities: readonly CharacterEntitySummary[];
  readonly packMeta: Readonly<Record<string, CharacterPackMeta>>;
  readonly genericNpcs: readonly GenericNpcMeta[];
  readonly backgrounds: readonly BackgroundMeta[];
  readonly bgms: readonly BgmMeta[];
  readonly sfx: readonly SfxMeta[];
  readonly stats: {
    readonly characterPacks: number;
    readonly mappedEntities: number;
    readonly dedupedDuplicatePacks: number;
    readonly genericNpcPacks: number;
    readonly sceneBackgrounds: number;
    readonly bgmTracks: number;
    readonly semanticTaggedBgms: number;
    readonly sfxTracks: number;
    readonly semanticTaggedSfx: number;
    readonly faceTaggedPacks: number;
    readonly semanticTaggedBackgrounds: number;
  };
  resolvePortraitRef(rawRef: string): string | null;
  matchSpeakerToPortrait(speaker: string, portraitId: string): boolean;
  isGenericNpcPortrait(portraitId: string): boolean;
}

const ROLE_PRIORITY: Readonly<Record<CharacterCatalogEntry['packRole'], number>> = {
  story_default: 0,
  operator: 1,
  early_npc: 2,
  outfit_or_state: 3,
  alter: 4,
  young_or_past: 5,
  battle_damaged: 6,
  disguise: 7,
};

const ROLE_DEFAULT_LABEL: Readonly<Record<CharacterCatalogEntry['packRole'], string>> = {
  story_default: '常规',
  operator: '常规',
  early_npc: '常规',
  outfit_or_state: '换装',
  alter: '异格',
  young_or_past: '早年',
  battle_damaged: '战损',
  disguise: '伪装',
};

const REGION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/rhodes|riic|landship/u, '罗德岛'],
  [/lungmen|lm_/u, '龙门'],
  [/victoria|londinium|vic_/u, '维多利亚'],
  [/chernobog|ursus|cher_/u, '乌萨斯'],
  [/kazimierz|kazi/u, '卡西米尔'],
  [/laterano/u, '拉特兰'],
  [/siracusa/u, '叙拉古'],
  [/shangshu|yumen|dahuang|yan_|suifang/u, '炎国'],
  [/kjerag/u, '谢拉格'],
  [/sargon/u, '萨尔贡'],
  [/columbia|rhine|trimount/u, '哥伦比亚'],
  [/iberia|aegir|abyssal|stultifera/u, '伊比利亚'],
  [/leithanien|zwilling/u, '莱塔尼亚'],
  [/kazdel|babel|theresia/u, '卡兹戴尔'],
  [/higashi/u, '东国'],
  [/sami/u, '萨米'],
  [/siesta/u, '汐斯塔'],
  [/rimbilliton|rim_/u, '雷姆必拓'],
  [/minos/u, '米诺斯'],
  [/bolivar/u, '玻利瓦尔'],
  [/gaul/u, '高卢'],
];

const EXPLICIT_OUTDOOR_TOKENS =
  /(?:^|_)(outside|outdoor|exterior|street|square|wild|wilderness|forest|woods|snow|desert|mountain|coast|sea|beach|port|harbor|ruins|battlefield|rooftop|park|plaza|alley|road|city|town|village|sky|camp|outskirt|field|plain|valley|river|lake|cliff|wasteland|tombstone|cemetery|graveyard)(?:$|_|\d)|street|rooftop|deck|ruins|plaza|wilderness/u;

const INDOOR_TOKENS =
  /(?:room|office|corridor|hallway|laboratory|command|cabin|library|church|cathedral|tavern|prison|interrogat|opera|hospital|clinic|dorm|warehouse|tunnel|basement|subway|indoor|inside|palace|throne|meeting|control|lobby|ward|studio|museum|theater|court|factory|workshop|carriage)|(?:^|_)(hall|lab|bar|cell|med|cave|study|house|com)(?:$|_|\d)/u;

const OUTDOOR_TOKENS = EXPLICIT_OUTDOOR_TOKENS;

const KEYWORD_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/command|bridge|control/u, '指挥室'],
  [/office|study|meeting/u, '办公室'],
  [/corridor|hallway/u, '走廊'],
  [/lab|laboratory|research|rhine/u, '实验室'],
  [/hospital|clinic|medical|med|ward/u, '医疗室'],
  [/interrogat|prison|cell/u, '审讯室'],
  [/opera|theater|stage/u, '歌剧院'],
  [/church|cathedral|chapel/u, '教堂'],
  [/bar|tavern|pub|cafe/u, '酒馆'],
  [/library|archive/u, '档案室'],
  [/palace|throne|castle|manor/u, '宫殿'],
  [/warehouse|factory|workshop/u, '仓库工厂'],
  [/cave|tunnel|mine|underground|subway|basement/u, '地下洞窟'],
  [/street|road|avenue/u, '街道'],
  [/alley|slum|backstreet/u, '小巷'],
  [/square|plaza|park/u, '广场'],
  [/ruins|destroyed|broken|rubble|debris/u, '废墟'],
  [/fire|burn|flame|smoke/u, '火场'],
  [/snow|blizzard|frost|glacier|winter/u, '雪地'],
  [/rain|storm/u, '雨景'],
  [/forest|woods|jungle/u, '森林'],
  [/desert|sand|dune|wasteland|wild/u, '荒漠荒野'],
  [/port|harbor|dock|pier|ship|deck/u, '港口甲板'],
  [/sea|ocean|coast|beach|shore/u, '海岸'],
  [/roof|rooftop|tower|balcony/u, '天台高处'],
  [/camp|tent|outpost|fort/u, '营地哨所'],
  [/abyss|void|tomb|grave|memorial|monument/u, '深渊遗迹'],
  [/train|station|carriage/u, '列车车站'],
  [/room|dorm|house|home|living/u, '室内房间'],
];

const TIME_LABELS: Readonly<Record<'day' | 'night' | 'dusk' | 'dawn', string>> = {
  day: '白天',
  night: '夜晚',
  dusk: '黄昏',
  dawn: '黎明',
};

function compareAsc(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function normalizeLookup(value: string): string {
  return value.trim().toLowerCase();
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function formatPackStateLabel(
  entry: Pick<CharacterCatalogEntry, 'packRole' | 'stateLabel'>,
  hasPrimaryDefault: boolean,
): string {
  if (entry.stateLabel !== null && entry.stateLabel.trim().length > 0) {
    return entry.stateLabel.trim();
  }
  if (entry.packRole === 'early_npc' && hasPrimaryDefault) {
    return '早期立绘';
  }
  return ROLE_DEFAULT_LABEL[entry.packRole];
}

function inferTimeOfDay(lowerId: string): 'day' | 'night' | 'dusk' | 'dawn' | undefined {
  if (/(?:^|_)(n|night|midnight|dark|evening)(?:$|_|\d)/u.test(lowerId)) {
    return 'night';
  }
  if (/(?:^|_)(dusk|sunset|twilight)(?:$|_|\d)/u.test(lowerId)) {
    return 'dusk';
  }
  if (/(?:^|_)(dawn|morning|sunrise)(?:$|_|\d)/u.test(lowerId)) {
    return 'dawn';
  }
  if (/(?:^|_)(d|day|noon|sunny)(?:$|_|\d)/u.test(lowerId)) {
    return 'day';
  }
  return undefined;
}

export function deriveBackgroundSemantics(
  id: string,
  entry: BackgroundCatalogEntry,
  sidecar?: BackgroundSemanticEntry | null,
): BackgroundMeta {
  const lower = `${id} ${entry.group ?? ''}`.toLowerCase();
  let heuristicRegion: string | undefined;
  for (const [pattern, region] of REGION_RULES) {
    if (pattern.test(lower)) {
      heuristicRegion = region;
      break;
    }
  }
  const heuristicIndoor =
    OUTDOOR_TOKENS.test(lower) && !/(?:^|_)(indoor|inside)(?:$|_|\d)/u.test(lower)
      ? false
      : INDOOR_TOKENS.test(lower)
        ? true
        : undefined;
  const heuristicTime = inferTimeOfDay(lower);
  const heuristicKeywords: string[] = [];
  for (const [pattern, kw] of KEYWORD_RULES) {
    if (pattern.test(lower)) {
      heuristicKeywords.push(kw);
    }
  }
  if (heuristicRegion !== undefined) {
    heuristicKeywords.push(heuristicRegion);
  }
  if (heuristicIndoor === true) {
    heuristicKeywords.push('室内');
  } else if (heuristicIndoor === false) {
    heuristicKeywords.push('室外');
  }
  if (heuristicTime !== undefined) {
    heuristicKeywords.push(TIME_LABELS[heuristicTime]);
  }

  const catalogIndoor =
    entry.indoor !== undefined
      ? entry.indoor
      : entry.setting === 'indoor'
        ? true
        : entry.setting === 'outdoor'
          ? false
          : undefined;
  const sidecarIndoor =
    sidecar?.indoor !== undefined
      ? sidecar.indoor
      : sidecar?.setting === 'indoor'
        ? true
        : sidecar?.setting === 'outdoor'
          ? false
          : undefined;

  const hasSidecar = sidecar !== undefined && sidecar !== null;
  const hasCatalogSemantic =
    entry.label !== undefined ||
    entry.summary !== undefined ||
    entry.region !== undefined ||
    catalogIndoor !== undefined ||
    entry.timeOfDay !== undefined ||
    (entry.keywords !== undefined && entry.keywords.length > 0) ||
    (entry.tags !== undefined && entry.tags.length > 0);

  const region = sidecar?.region ?? entry.region ?? heuristicRegion;
  const indoor = sidecarIndoor ?? catalogIndoor ?? heuristicIndoor;
  const timeOfDay = sidecar?.timeOfDay ?? entry.timeOfDay ?? heuristicTime;

  const keywords = dedupeStrings([
    ...(sidecar?.keywords ?? []),
    ...(sidecar?.tags ?? []),
    ...(entry.keywords ?? []),
    ...(entry.tags ?? []),
    ...(sidecar?.label ? [sidecar.label] : []),
    ...(entry.label ? [entry.label] : []),
    ...heuristicKeywords,
    id,
  ]);

  const rawLabel = sidecar?.label ?? sidecar?.summary ?? entry.label ?? entry.summary;
  const autoParts = dedupeStrings([
    ...(region ? [region] : []),
    ...heuristicKeywords
      .filter(
        (kw) =>
          kw !== region &&
          kw !== '室内' &&
          kw !== '室外' &&
          kw !== '白天' &&
          kw !== '夜晚' &&
          kw !== '黄昏' &&
          kw !== '黎明',
      )
      .slice(0, 2),
    ...(timeOfDay ? [TIME_LABELS[timeOfDay]] : []),
    ...(indoor === true ? ['室内'] : indoor === false ? ['室外'] : []),
  ]);
  const label = rawLabel ?? (autoParts.length > 0 ? autoParts.join('·') : '通用场景');

  const semanticSource: BackgroundMeta['semanticSource'] = hasSidecar
    ? 'sidecar'
    : hasCatalogSemantic
      ? 'catalog'
      : 'heuristic';

  return {
    id,
    label,
    ...(region === undefined ? {} : { region }),
    ...(indoor === undefined ? {} : { indoor }),
    ...(timeOfDay === undefined ? {} : { timeOfDay }),
    keywords,
    frequency: entry.frequency ?? 0,
    semanticSource,
  };
}

function getBgmFrequency(entry: BgmCatalogEntry): number {
  return typeof entry.frequency === 'number' ? entry.frequency : entry.frequency.key;
}

function mapBgmIntensity(raw: BgmSemanticEntry['intensity']): 1 | 2 | 3 {
  if (raw === 'calm') return 1;
  if (raw === 'intense') return 3;
  return 2;
}

export function deriveBgmSemantics(
  key: string,
  entry: BgmCatalogEntry,
  sidecar?: BgmSemanticEntry | null,
): BgmMeta {
  const lower = `${key} ${entry.displayName ?? ''} ${entry.bank ?? ''}`.toLowerCase();
  let heuristicRegion: string | undefined;
  for (const [pattern, name] of REGION_RULES) {
    if (pattern.test(lower)) {
      heuristicRegion = name;
      break;
    }
  }

  if (sidecar !== undefined && sidecar !== null) {
    const moods = dedupeStrings(sidecar.moods);
    const scenes = dedupeStrings(sidecar.scenes);
    const keywords = dedupeStrings(sidecar.keywords);
    const titleZh =
      typeof sidecar.titleZh === 'string' && sidecar.titleZh.trim().length > 0
        ? sidecar.titleZh.trim()
        : undefined;
    const activity =
      typeof sidecar.activity === 'string' && sidecar.activity.trim().length > 0
        ? sidecar.activity.trim()
        : undefined;
    const region =
      typeof sidecar.region === 'string' && sidecar.region.trim().length > 0
        ? sidecar.region.trim()
        : heuristicRegion;
    const summary = sidecar.summary.trim();
    const contrastUse =
      typeof sidecar.contrastUse === 'string' && sidecar.contrastUse.trim().length > 0
        ? sidecar.contrastUse.trim()
        : undefined;

    return {
      key,
      ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }),
      ...(titleZh === undefined ? {} : { titleZh }),
      ...(activity === undefined ? {} : { activity }),
      // 严禁将 titleZh 注入 mood，确保检索引擎不对有无中文官方译名产生排序偏置
      mood: moods.length > 0 ? moods : ['氛围'],
      ...(scenes.length === 0 ? {} : { scenes }),
      ...(summary.length === 0 ? {} : { summary }),
      ...(contrastUse === undefined ? {} : { contrastUse }),
      ...(keywords.length === 0 ? {} : { keywords }),
      ...(region === undefined ? {} : { region }),
      intensity: mapBgmIntensity(sidecar.intensity),
      frequency: getBgmFrequency(entry),
      semanticSource: 'sidecar',
    };
  }

  const moods: string[] = [];
  let intensity: 1 | 2 | 3 = 2;

  if (/bat|battle|boss|fight|chase|danger|alert|escape|war|crisis|combat|clash/u.test(lower)) {
    moods.push('战斗', '紧张');
    intensity = 3;
  } else if (
    /warm|daily|dorm|chill|bar|cafe|relax|peace|happy|bright|fest|comedy|lively/u.test(lower)
  ) {
    moods.push('日常', '轻松');
    intensity = 1;
  } else if (
    /sad|sorrow|tragedy|lonely|memory|piano|elegy|farewell|melancholy|grief|tear/u.test(lower)
  ) {
    moods.push('悲伤', '沉重');
    intensity = 1;
  } else if (/epic|hero|hope|victory|march|finale|anthem|triumph|glory/u.test(lower)) {
    moods.push('史诗', '昂扬');
    intensity = 3;
  } else if (
    /suspense|tension|dark|horror|void|abyss|tech|lab|mystery|eerie|creep|nervous|ominous/u.test(
      lower,
    )
  ) {
    moods.push('悬疑', '压迫');
    intensity = 2;
  } else if (/^m_dia|_dia_|dia|talk|calm|quiet|soft|night/u.test(lower)) {
    moods.push('对话', '平静');
    intensity = 1;
  } else {
    moods.push('叙事', '氛围');
    intensity = 2;
  }

  if (entry.displayName !== undefined) {
    moods.push(entry.displayName);
  }

  return {
    key,
    ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }),
    mood: dedupeStrings(moods),
    ...(heuristicRegion === undefined ? {} : { region: heuristicRegion }),
    intensity,
    frequency: getBgmFrequency(entry),
    semanticSource: 'heuristic',
  };
}

function mapSfxSidecarCategory(raw: string | undefined, fallback: SfxCategory): SfxCategory {
  if (!raw) return fallback;
  const lower = raw.trim().toLowerCase();
  if (
    lower === 'env' ||
    lower === 'move' ||
    lower === 'door_obj' ||
    lower === 'combat' ||
    lower === 'alert_fx' ||
    lower === 'other'
  ) {
    return lower;
  }
  if (/env|amb|weather|nature|crowd|bg/u.test(lower)) return 'env';
  if (/move|step|foot|walk|run|body|cloth/u.test(lower)) return 'move';
  if (/door|obj|item|prop|comm|ui|mech|tech/u.test(lower)) return 'door_obj';
  if (/combat|weapon|fight|hit|explo|battle|gun|blade|magic|arts/u.test(lower)) return 'combat';
  if (/alert|alarm|fx|stinger|shock|heartbeat|signal|trans/u.test(lower)) return 'alert_fx';
  return fallback;
}

export function deriveSfxMeta(
  key: string,
  entry: SfxCatalogEntry,
  sidecar?: SfxSemanticEntry | null,
): SfxMeta {
  const lower = key.toLowerCase();
  const heuristicLoop = /loop/u.test(lower) || entry.online?.loop !== undefined;
  let heuristicCategory: SfxCategory = 'other';
  if (
    heuristicLoop ||
    /amb|rain|wind|blizzard|snowstorm|storm|thunder|beach|ocean|sea|wave|river|forest|night|firestorm|crowd|city|street|cafe|bar|engine|ship|train|bird|cricket|waterfall|desert|harbor|clock/u.test(
      lower,
    ) ||
    entry.durationMs >= 7000
  ) {
    heuristicCategory = 'env';
  } else if (
    /walk|run|footstep|step|cloth|cloak|bodyfall|jump|slide|crawl|horse|hoof/u.test(lower)
  ) {
    heuristicCategory = 'move';
  } else if (
    /door|knock|lock|key|glass|bottle|paper|book|pen|chair|table|cup|phone|radio|transmission|keyboard|computer|switch|button|elevator|camera|photo|coin|lighter|match/u.test(
      lower,
    )
  ) {
    heuristicCategory = 'door_obj';
  } else if (
    /sword|blade|knife|slash|cut|gun|shot|rifle|pistol|arrow|bow|spear|shield|punch|hit|kick|fight|battle|explo|bomb|cannon|flame|magic|originium|arts|laser|electric|shock|smash|crash|break|ballista|armor|weapon/u.test(
      lower,
    )
  ) {
    heuristicCategory = 'combat';
  } else if (
    /alarm|alert|siren|beep|glitch|static|flashback|heartbeat|breath|gasp|bell|chime|whistle|horn|earthquake|rumble|ring|signal|device/u.test(
      lower,
    )
  ) {
    heuristicCategory = 'alert_fx';
  }

  if (sidecar !== undefined && sidecar !== null) {
    const nameZh = sidecar.nameZh.trim();
    const scenes = dedupeStrings(sidecar.scenes);
    const keywords = dedupeStrings(sidecar.keywords);
    return {
      key,
      category: mapSfxSidecarCategory(sidecar.category, heuristicCategory),
      durationMs: entry.durationMs,
      frequency: entry.frequency.key,
      isLoop: sidecar.isLoopable ?? heuristicLoop,
      ...(nameZh.length === 0 ? {} : { nameZh }),
      ...(scenes.length === 0 ? {} : { scenes }),
      ...(sidecar.intensity !== undefined ? { intensity: String(sidecar.intensity) } : {}),
      ...(keywords.length === 0 ? {} : { keywords }),
      semanticSource: 'sidecar',
    };
  }

  return {
    key,
    category: heuristicCategory,
    durationMs: entry.durationMs,
    frequency: entry.frequency.key,
    isLoop: heuristicLoop,
    semanticSource: 'heuristic',
  };
}

/**
 * 兼容 face_emotions.json v3 复合主键（`packId|groupIndex|spriteName`，如 `char_002_amiya_1|0|char_002_amiya_10`）
 * 与纯贴图名，始终提取用于 `portrait_layouts.json` 匹配的真实 `spriteName`。
 */
export function extractFaceSpriteName(rawId: string): string {
  const trimmed = rawId.trim();
  if (!trimmed.includes('|')) {
    return trimmed;
  }
  const parts = trimmed.split('|');
  if (parts.length >= 3) {
    const tail = parts.slice(2).join('|').trim();
    if (tail.length > 0) {
      return tail;
    }
  }
  const last = parts[parts.length - 1]?.trim();
  return last && last.length > 0 ? last : trimmed;
}

const BODY_CONDITION_FALLBACK_NOTE: Readonly<Record<string, string>> = {
  injured: '受伤',
  armed_or_prop: '持械/道具',
  silhouette: '剪影',
  special_form: '特殊异态',
  battle_damaged: '战损',
  severe_injury: '重伤',
  dying: '濒死',
};

function resolveEmotionBodyNote(
  bodyCondition: string | undefined,
  bodyNote: string | undefined,
): string | null {
  const cleanNote = bodyNote?.trim();
  if (cleanNote && cleanNote.length > 0) {
    return cleanNote;
  }
  if (bodyCondition !== undefined && bodyCondition !== 'normal') {
    return BODY_CONDITION_FALLBACK_NOTE[bodyCondition] ?? bodyCondition;
  }
  return null;
}

const PLACEHOLDER_GROUP_LABEL_RE = /\(形态\d+\)|（形态\d+）/u;

function isRealMultiGroupShortLabel(
  label: string | undefined,
  baseLabel?: string,
): label is string {
  const clean = label?.trim() ?? '';
  if (clean.length === 0) return false;
  if (clean === '常规' || clean === '默认' || PLACEHOLDER_GROUP_LABEL_RE.test(clean)) {
    return false;
  }
  if (baseLabel !== undefined && clean === baseLabel.trim()) {
    return false;
  }
  return true;
}

interface MultiGroupVariantInfo {
  readonly subPackId: string;
  readonly groupIndex: number;
  readonly shortLabel: string;
  readonly firstSpriteName: string;
}

function buildSingleGroupEmotionRecord(group: {
  readonly items: readonly {
    readonly id: string;
    readonly coreEmotion: CoreEmotion | null;
    readonly faceOccluded: boolean;
    readonly confidence: number;
    readonly reviewStatus?: 'auto' | 'verified' | undefined;
    readonly bodyCondition?: string | undefined;
    readonly bodyNote?: string | undefined;
  }[];
}): {
  readonly emotions: Record<string, string>;
  readonly notes: Record<string, string>;
} {
  const bestByEmotion = new Map<
    CoreEmotion,
    {
      spriteId: string;
      isNormalBody: number;
      verified: number;
      confidence: number;
      bodyNote: string | null;
    }
  >();
  const sortedItems = [...group.items].sort((a, b) => compareAsc(a.id, b.id));
  for (const item of sortedItems) {
    if (item.faceOccluded || item.coreEmotion === null) {
      continue;
    }
    const spriteName = extractFaceSpriteName(item.id);
    const note = resolveEmotionBodyNote(item.bodyCondition, item.bodyNote);
    const isNormalBody = note === null ? 1 : 0;
    const verified = item.reviewStatus === 'verified' ? 1 : 0;
    const prev = bestByEmotion.get(item.coreEmotion);
    // 同组同情绪若同时存在常规体态与重伤/濒死体态，常规体态严格优先；仅当某情绪只有异态图时保留并附带括号备注
    const better =
      prev === undefined ||
      isNormalBody > prev.isNormalBody ||
      (isNormalBody === prev.isNormalBody && verified > prev.verified) ||
      (isNormalBody === prev.isNormalBody &&
        verified === prev.verified &&
        item.confidence > prev.confidence) ||
      (isNormalBody === prev.isNormalBody &&
        verified === prev.verified &&
        item.confidence === prev.confidence &&
        compareAsc(spriteName, prev.spriteId) < 0);
    if (better) {
      bestByEmotion.set(item.coreEmotion, {
        spriteId: spriteName,
        isNormalBody,
        verified,
        confidence: item.confidence,
        bodyNote: note,
      });
    }
  }
  const emotions: Record<string, string> = {};
  const notes: Record<string, string> = {};
  for (const [emotion, picked] of [...bestByEmotion.entries()].sort((a, b) =>
    compareAsc(a[0], b[0]),
  )) {
    emotions[emotion] = picked.spriteId;
    if (picked.bodyNote !== null) {
      notes[emotion] = picked.bodyNote;
    }
  }
  return { emotions, notes };
}

function resolvePackBaseGroupIndex(
  packId: string,
  portraitLayouts: PortraitLayoutsFile | null | undefined,
  sortedGroups: readonly { readonly groupIndex: number }[],
): number {
  const layout = portraitLayouts?.portraits[packId];
  if (layout !== undefined) {
    const bodySpriteName = layout.bodySprite;
    if (typeof bodySpriteName === 'string' && bodySpriteName.length > 0) {
      const matched = layout.sprites.find((s) => s.name === bodySpriteName);
      if (matched?.groupIndex !== undefined) {
        return matched.groupIndex;
      }
    }
    const firstBody = layout.sprites.find((s) => s.isBody === true);
    if (firstBody?.groupIndex !== undefined) {
      return firstBody.groupIndex;
    }
  }
  const hasZero = sortedGroups.some((g) => g.groupIndex === 0);
  if (hasZero) return 0;
  return sortedGroups[0]?.groupIndex ?? 0;
}

function buildEmotionMapFromFaceEmotions(
  faceEmotions: FaceEmotionsFile | null | undefined,
  portraitLayouts?: PortraitLayoutsFile | null,
): {
  readonly emotionMap: Record<string, Record<string, string>>;
  readonly emotionNotes: Record<string, Record<string, string>>;
  readonly multiGroupVariants: ReadonlyMap<string, readonly MultiGroupVariantInfo[]>;
} {
  const emotionMap: Record<string, Record<string, string>> = {};
  const emotionNotes: Record<string, Record<string, string>> = {};
  const multiGroupVariants = new Map<string, MultiGroupVariantInfo[]>();
  if (faceEmotions === null || faceEmotions === undefined) {
    return { emotionMap, emotionNotes, multiGroupVariants };
  }
  const packIds = Object.keys(faceEmotions.faces).sort(compareAsc);
  for (const packId of packIds) {
    const facePack = faceEmotions.faces[packId];
    if (facePack === undefined || facePack.groups.length === 0) {
      continue;
    }
    const sortedGroups = [...facePack.groups].sort((a, b) => a.groupIndex - b.groupIndex);
    const baseGroupIndex = resolvePackBaseGroupIndex(packId, portraitLayouts, sortedGroups);
    const baseGroup = sortedGroups.find((g) => g.groupIndex === baseGroupIndex) ?? sortedGroups[0];
    if (baseGroup === undefined) {
      continue;
    }
    // 父包严格锁死只取基准组（通常为 g0）表情，绝不跨组混选 g1/g2 贴图，彻底杜绝换表情突然转身/闪现姿势
    const baseBuilt = buildSingleGroupEmotionRecord(baseGroup);
    if (Object.keys(baseBuilt.emotions).length > 0) {
      emotionMap[packId] = baseBuilt.emotions;
      if (Object.keys(baseBuilt.notes).length > 0) {
        emotionNotes[packId] = baseBuilt.notes;
      }
    }

    // 仅对已有真实中文区分标签的非基准组（排除「(形态1)」占位模板）自动派生独立子形态 `${packId}@g${groupIndex}`
    const variants: MultiGroupVariantInfo[] = [];
    for (const group of sortedGroups) {
      if (group.groupIndex === baseGroup.groupIndex || group.items.length === 0) {
        continue;
      }
      if (!isRealMultiGroupShortLabel(group.state?.shortLabel, baseGroup.state?.shortLabel)) {
        continue;
      }
      const subPackId = `${packId}@g${group.groupIndex}`;
      const subBuilt = buildSingleGroupEmotionRecord(group);
      if (Object.keys(subBuilt.emotions).length > 0) {
        emotionMap[subPackId] = subBuilt.emotions;
        if (Object.keys(subBuilt.notes).length > 0) {
          emotionNotes[subPackId] = subBuilt.notes;
        }
      }
      const firstSprite = extractFaceSpriteName(group.items[0]?.id ?? '');
      variants.push({
        subPackId,
        groupIndex: group.groupIndex,
        shortLabel: group.state.shortLabel.trim(),
        firstSpriteName: firstSprite.length > 0 ? firstSprite : `1$${group.groupIndex + 1}`,
      });
    }
    if (variants.length > 0) {
      multiGroupVariants.set(packId, variants);
    }
  }
  return { emotionMap, emotionNotes, multiGroupVariants };
}

function hasAprilFoolsSpecialTag(tags?: readonly string[]): boolean {
  return tags?.includes('april_fools') === true;
}

function hasShadowMaskSpecialTag(tags?: readonly string[], visualEffect?: string): boolean {
  return tags?.includes('shadow_mask') === true || visualEffect === 'shadow_mask';
}

function getSpecialPackRank(tags?: readonly string[], visualEffect?: string): number {
  if (hasAprilFoolsSpecialTag(tags)) return 2;
  if (hasShadowMaskSpecialTag(tags, visualEffect)) return 1;
  return 0;
}

/**
 * 汇总全套派生目录，产出解耦的导演索引、白名单、情绪映射与角色名/状态解析器。
 */
export function buildDirectorCatalogBundle(sources: DirectorCatalogSources): DirectorCatalogBundle {
  const { emotionMap, emotionNotes, multiGroupVariants } = buildEmotionMapFromFaceEmotions(
    sources.faceEmotions,
    sources.portraitLayouts,
  );
  const defaultSprites: Record<string, string> = {};
  const packMeta: Record<string, CharacterPackMeta> = {};

  // 先建立各包标准基准贴图映射（供未标表情时确认默认立绘）
  const allPackIds = Object.keys(sources.characters.characters).sort(compareAsc);
  const allowedPortraitSet = new Set<string>(allPackIds);
  const genericNpcPackLowerSet = new Set<string>();
  for (const packId of allPackIds) {
    const layout = sources.portraitLayouts?.portraits[packId];
    const catalogEntry = sources.characters.characters[packId];
    if (catalogEntry?.isGenericNpc === true) {
      genericNpcPackLowerSet.add(packId.toLowerCase());
    }
    const baseSprite =
      layout?.bodySprite ??
      layout?.sprites.find((s) => s.isBody || s.isWholeBody)?.name ??
      layout?.sprites[0]?.name ??
      catalogEntry?.sprites[0]?.name ??
      '1$1';
    defaultSprites[packId] = baseSprite;
  }

  // 按实体聚合规范角色及多状态包
  const packsByEntity = new Map<string, string[]>();
  for (const packId of allPackIds) {
    const entry = sources.characters.characters[packId];
    if (entry === undefined) continue;
    if (entry.nameStatus !== 'mapped' || entry.isGenericNpc || entry.nonCharacter === true) {
      continue;
    }
    const entityId = entry.entityId ?? entry.baseCharId ?? entry.charId ?? packId;
    const list = packsByEntity.get(entityId) ?? [];
    list.push(packId);
    packsByEntity.set(entityId, list);
  }

  const entities: CharacterEntitySummary[] = [];
  const entityByLowerName = new Map<string, CharacterEntitySummary>();
  const entityByLowerAlias = new Map<string, CharacterEntitySummary>();
  const packIdByLower = new Map<string, string>();
  for (const packId of allPackIds) {
    packIdByLower.set(packId.toLowerCase(), packId);
  }

  for (const [entityId, packIds] of packsByEntity.entries()) {
    const entityRecord = sources.characters.entities[entityId];
    const entries = packIds
      .map((id) => ({ id, entry: sources.characters.characters[id] }))
      .filter((x): x is { id: string; entry: CharacterCatalogEntry } => x.entry !== undefined);
    if (entries.length === 0) continue;

    const hasPrimaryDefault = entries.some(
      (x) =>
        (x.entry.packRole === 'story_default' || x.entry.packRole === 'operator') &&
        getSpecialPackRank(x.entry.specialTags, x.entry.visualEffect) === 0,
    );
    const canonicalName =
      entityRecord?.canonicalName ??
      entries.find((x) => x.entry.canonicalName)?.entry.canonicalName ??
      entries.find((x) => x.entry.name)?.entry.name ??
      entityId;

    const rawPacks: CharacterPackMeta[] = [];
    for (const { id, entry } of entries) {
      const ems = Object.keys(emotionMap[id] ?? {}) as CoreEmotion[];
      const baseState = formatPackStateLabel(entry, hasPrimaryDefault);
      const groupLabels = dedupeStrings(entry.groupLabels ?? []).filter((g) => g !== baseState);
      const specialTags = dedupeStrings(entry.specialTags ?? []);
      const visualEffect =
        typeof entry.visualEffect === 'string' && entry.visualEffect.trim().length > 0
          ? entry.visualEffect.trim()
          : undefined;
      const isAprilFools = hasAprilFoolsSpecialTag(specialTags);
      const isShadowMask = hasShadowMaskSpecialTag(specialTags, visualEffect);
      let mergedStateLabel =
        groupLabels.length > 0 ? `${baseState}·${groupLabels.slice(0, 3).join('/')}` : baseState;
      if (isAprilFools && !mergedStateLabel.includes('愚人节整活·非正剧')) {
        mergedStateLabel = `${mergedStateLabel} [愚人节整活·非正剧]`;
      } else if (isShadowMask && !mergedStateLabel.includes('剪影遮罩·未露面')) {
        mergedStateLabel = `${mergedStateLabel} [剪影遮罩·未露面]`;
      }
      const meta: CharacterPackMeta = {
        packId: id,
        entityId,
        name: canonicalName,
        packRole: entry.packRole,
        stateLabel: mergedStateLabel,
        ...(entry.visualDuplicateOf === undefined
          ? {}
          : { visualDuplicateOf: entry.visualDuplicateOf }),
        ...(groupLabels.length === 0 ? {} : { groupLabels }),
        ...(specialTags.length === 0 ? {} : { specialTags }),
        ...(visualEffect === undefined ? {} : { visualEffect }),
        ...(entry.chapterHint === undefined ? {} : { chapterHint: entry.chapterHint }),
        frequency: entry.frequency,
        hasFaceEmotions: ems.length > 0,
        emotions: ems,
      };
      packMeta[id] = meta;
      rawPacks.push(meta);

      // 派生已有真实中文描述的多组子形态（如 avg_1014_nearl2_1@g1「光刃燃枪」）
      if (entry.visualDuplicateOf === undefined) {
        const variants = multiGroupVariants.get(id);
        if (variants !== undefined && variants.length > 0) {
          const layout = sources.portraitLayouts?.portraits[id];
          for (const variant of variants) {
            const subEms = Object.keys(emotionMap[variant.subPackId] ?? {}) as CoreEmotion[];
            const groupBodySprite =
              layout?.sprites.find((s) => s.groupIndex === variant.groupIndex && s.isBody === true)
                ?.name ??
              layout?.sprites.find((s) => s.groupIndex === variant.groupIndex)?.name ??
              variant.firstSpriteName;
            allowedPortraitSet.add(variant.subPackId);
            packIdByLower.set(variant.subPackId.toLowerCase(), variant.subPackId);
            defaultSprites[variant.subPackId] = groupBodySprite;
            const subMeta: CharacterPackMeta = {
              packId: variant.subPackId,
              entityId,
              name: canonicalName,
              packRole: 'outfit_or_state',
              stateLabel: variant.shortLabel,
              ...(specialTags.length === 0 ? {} : { specialTags }),
              ...(visualEffect === undefined ? {} : { visualEffect }),
              ...(entry.chapterHint === undefined ? {} : { chapterHint: entry.chapterHint }),
              frequency: entry.frequency,
              hasFaceEmotions: subEms.length > 0,
              emotions: subEms,
            };
            packMeta[variant.subPackId] = subMeta;
            rawPacks.push(subMeta);
          }
        }
      }
    }
    const sortedPacks: CharacterPackMeta[] = rawPacks.sort((a, b) => {
      const aDup = a.visualDuplicateOf !== undefined ? 1 : 0;
      const bDup = b.visualDuplicateOf !== undefined ? 1 : 0;
      if (aDup !== bDup) return aDup - bDup;
      const aSpec = getSpecialPackRank(a.specialTags, a.visualEffect);
      const bSpec = getSpecialPackRank(b.specialTags, b.visualEffect);
      if (aSpec !== bSpec) return aSpec - bSpec;
      const rp = ROLE_PRIORITY[a.packRole] - ROLE_PRIORITY[b.packRole];
      if (rp !== 0) return rp;
      if (b.frequency !== a.frequency) return b.frequency - a.frequency;
      return compareAsc(a.packId, b.packId);
    });

    const aliasPool: string[] = [];
    let totalFrequency = 0;
    for (const { entry } of entries) {
      totalFrequency += entry.frequency;
      if (entry.name && entry.name !== canonicalName) {
        aliasPool.push(entry.name);
      }
      aliasPool.push(...entry.aliases, ...entry.extraAliases);
      for (const form of entry.forms) {
        if (form.name && form.name !== canonicalName) {
          aliasPool.push(form.name);
        }
      }
      for (const obs of entry.observedSpeakers) {
        if (obs.count >= 5 && obs.name !== canonicalName && obs.name.length <= 12) {
          aliasPool.push(obs.name);
        }
      }
    }
    const aliases = dedupeStrings(aliasPool).filter((a) => a !== canonicalName);
    const defaultPackId = sortedPacks[0]?.packId ?? packIds[0] ?? entityId;

    const summary: CharacterEntitySummary = {
      entityId,
      name: canonicalName,
      aliases,
      totalFrequency,
      defaultPackId,
      packs: sortedPacks,
    };
    entities.push(summary);
  }

  // 按出现频次降序、entityId 升序，保证字节序绝对稳定
  entities.sort((a, b) =>
    b.totalFrequency !== a.totalFrequency
      ? b.totalFrequency - a.totalFrequency
      : compareAsc(a.entityId, b.entityId),
  );

  const entityById = new Map<string, CharacterEntitySummary>();
  for (const entity of entities) {
    entityById.set(entity.entityId, entity);
    const key = normalizeLookup(entity.name);
    if (!entityByLowerName.has(key)) {
      entityByLowerName.set(key, entity);
    }
    for (const alias of entity.aliases) {
      const aKey = normalizeLookup(alias);
      if (!entityByLowerAlias.has(aKey)) {
        entityByLowerAlias.set(aKey, entity);
      }
    }
  }

  // 构建 DirectorIndex.characters（跳过 visualDuplicateOf 视觉重复包以防混淆，并回写父实体全量跨名别名）
  const indexCharacters: CharacterEntry[] = [];
  let dedupedDuplicatePacks = 0;
  for (const packId of allPackIds) {
    const entry = sources.characters.characters[packId];
    if (entry === undefined || entry.nonCharacter === true) continue;
    if (entry.visualDuplicateOf !== undefined) {
      dedupedDuplicatePacks += 1;
      continue;
    }
    const meta = packMeta[packId];
    const parentEntity = meta ? entityById.get(meta.entityId) : undefined;
    const name = meta?.name ?? entry.canonicalName ?? entry.name ?? packId;
    const aliases = dedupeStrings([
      ...(entry.name && entry.name !== name ? [entry.name] : []),
      ...entry.aliases,
      ...entry.extraAliases,
      ...(parentEntity ? [parentEntity.name, ...parentEntity.aliases] : []),
      ...(meta?.stateLabel ? [`${name}#${meta.stateLabel}`] : []),
      ...entry.observedSpeakers.filter((o) => o.count >= 5).map((o) => o.name),
    ]).filter((a) => a !== name);
    const packEmotionNotes = emotionNotes[packId];
    const displayEmotions = (meta?.emotions ?? []).map((emotion) => {
      const note = packEmotionNotes?.[emotion];
      return note ? `${emotion}(${note})` : emotion;
    });
    indexCharacters.push({
      id: packId,
      name,
      ...(meta?.stateLabel ? { form: meta.stateLabel } : {}),
      aliases,
      emotions: displayEmotions,
      ...(meta?.specialTags && meta.specialTags.length > 0
        ? { specialTags: [...meta.specialTags] }
        : {}),
      ...(meta?.visualEffect !== undefined ? { visualEffect: meta.visualEffect } : {}),
      ...(meta?.chapterHint !== undefined ? { chapterHint: meta.chapterHint } : {}),
    });

    // 同步暴露已派生的真实多组子形态（如 avg_1014_nearl2_1@g1「光刃燃枪」）供 search_characters 与 VFS 检索
    const variants = multiGroupVariants.get(packId);
    if (variants !== undefined && variants.length > 0) {
      for (const variant of variants) {
        const subMeta = packMeta[variant.subPackId];
        if (subMeta === undefined) continue;
        const subNotes = emotionNotes[variant.subPackId];
        const subDisplayEmotions = subMeta.emotions.map((emotion) => {
          const note = subNotes?.[emotion];
          return note ? `${emotion}(${note})` : emotion;
        });
        const subAliases = dedupeStrings([...aliases, `${name}#${variant.shortLabel}`]).filter(
          (a) => a !== name,
        );
        indexCharacters.push({
          id: variant.subPackId,
          name,
          form: variant.shortLabel,
          aliases: subAliases,
          emotions: subDisplayEmotions,
          ...(subMeta.specialTags && subMeta.specialTags.length > 0
            ? { specialTags: [...subMeta.specialTags] }
            : {}),
          ...(subMeta.visualEffect !== undefined ? { visualEffect: subMeta.visualEffect } : {}),
          ...(subMeta.chapterHint !== undefined ? { chapterHint: subMeta.chapterHint } : {}),
        });
      }
    }
  }

  // 泛化人群 / 通用路人 NPC（§16）：零静态 System Prompt 注入，全量纳入白名单、默认贴图、VFS 与结构化检索；
  // 已晋升为具名角色或标记 nonCharacter 的包自动退池去重，多差分路人透出可用情绪（含 bodyNote 括号）
  const genericNpcsMeta: GenericNpcMeta[] = [];
  const indexGenericNpcs: GenericNpcEntry[] = [];
  if (sources.genericNpcSemantics !== null && sources.genericNpcSemantics !== undefined) {
    for (const packId of Object.keys(sources.genericNpcSemantics).sort(compareAsc)) {
      const sem = sources.genericNpcSemantics[packId];
      if (sem === undefined) continue;
      const catalogEntry = sources.characters.characters[packId];
      if (catalogEntry?.nonCharacter === true) continue;
      const existingMeta = packMeta[packId];
      if (existingMeta !== undefined && existingMeta.isGenericNpc !== true) continue;

      const keywords = dedupeStrings(sem.keywords);
      const race = sem.race?.trim();
      const ems = Object.keys(emotionMap[packId] ?? {}) as CoreEmotion[];
      const noteMap = emotionNotes[packId];
      const displayEmotions = ems.map((emotion) => {
        const note = noteMap?.[emotion];
        return note ? `${emotion}(${note})` : emotion;
      });
      genericNpcsMeta.push({
        packId,
        region: sem.region.trim(),
        role: sem.role,
        gender: sem.gender,
        ageGroup: sem.ageGroup,
        ...(race !== undefined && race.length > 0 ? { race } : {}),
        visualBrief: sem.visualBrief.trim(),
        keywords,
        ...(displayEmotions.length > 0 ? { emotions: displayEmotions } : {}),
      });
      indexGenericNpcs.push({
        packId,
        region: sem.region.trim(),
        role: sem.role,
        gender: sem.gender,
        ageGroup: sem.ageGroup,
        ...(race !== undefined && race.length > 0 ? { race } : {}),
        visualBrief: sem.visualBrief.trim(),
        keywords,
        ...(displayEmotions.length > 0 ? { emotions: displayEmotions } : {}),
      });
      allowedPortraitSet.add(packId);
      genericNpcPackLowerSet.add(packId.toLowerCase());
      if (!packIdByLower.has(packId.toLowerCase())) {
        packIdByLower.set(packId.toLowerCase(), packId);
      }
      if (defaultSprites[packId] === undefined) {
        const layout = sources.portraitLayouts?.portraits[packId];
        defaultSprites[packId] =
          layout?.bodySprite ??
          layout?.sprites.find((s) => s.isBody || s.isWholeBody)?.name ??
          layout?.sprites[0]?.name ??
          '1$1';
      }
      if (packMeta[packId] === undefined) {
        packMeta[packId] = {
          packId,
          entityId: packId,
          name: sem.visualBrief.trim() || sem.role,
          packRole: 'story_default',
          stateLabel: `${sem.region.trim()}·${sem.role}`,
          isGenericNpc: true,
          frequency: 0,
          hasFaceEmotions: ems.length > 0,
          emotions: ems,
        };
      }
    }
  }

  // 背景目录（合并旁路语义 > catalog 字段 > 确定性词根初分）
  const allBgIds = Object.keys(sources.backgrounds.backgrounds).sort(compareAsc);
  const backgroundsMeta: BackgroundMeta[] = [];
  const indexBackgrounds: BackgroundEntry[] = [];
  let semanticTaggedBackgrounds = 0;

  for (const bgId of allBgIds) {
    const entry = sources.backgrounds.backgrounds[bgId];
    if (entry === undefined) {
      continue;
    }
    const sidecar = sources.backgroundSemantics?.[bgId] ?? null;
    // 排除纯色卡，泛化纳入全部 scene 以及已具备语义标注的非纯色线上背景
    if (entry.kind === 'solid') {
      continue;
    }
    if (entry.kind !== 'scene' && sidecar === null) {
      continue;
    }
    const meta = deriveBackgroundSemantics(bgId, entry, sidecar);
    if (meta.semanticSource !== 'heuristic') {
      semanticTaggedBackgrounds += 1;
    }
    backgroundsMeta.push(meta);
    indexBackgrounds.push({
      id: meta.id,
      label: meta.label,
      ...(meta.region === undefined ? {} : { region: meta.region }),
      ...(meta.indoor === undefined ? {} : { indoor: meta.indoor }),
      ...(meta.timeOfDay === undefined ? {} : { timeOfDay: meta.timeOfDay }),
      keywords: [...meta.keywords],
    });
  }
  backgroundsMeta.sort((a, b) =>
    b.frequency !== a.frequency ? b.frequency - a.frequency : compareAsc(a.id, b.id),
  );

  // BGM 目录（热合并 §15 bgm_semantics.json）
  const allBgmKeys = Object.keys(sources.bgms.bgm).sort(compareAsc);
  const bgmsMeta: BgmMeta[] = [];
  const indexBgms: BgmEntry[] = [];
  let semanticTaggedBgms = 0;
  for (const key of allBgmKeys) {
    const entry = sources.bgms.bgm[key];
    if (entry === undefined) continue;
    const sidecar = sources.bgmSemantics?.[key] ?? null;
    const meta = deriveBgmSemantics(key, entry, sidecar);
    if (meta.semanticSource === 'sidecar') {
      semanticTaggedBgms += 1;
    }
    bgmsMeta.push(meta);
    indexBgms.push({
      key: meta.key,
      mood: [...meta.mood],
      ...(meta.region === undefined ? {} : { region: meta.region }),
      intensity: meta.intensity,
      ...(meta.titleZh === undefined ? {} : { titleZh: meta.titleZh }),
      ...(meta.scenes === undefined ? {} : { scenes: [...meta.scenes] }),
      ...(meta.keywords === undefined ? {} : { keywords: [...meta.keywords] }),
      ...(meta.summary === undefined ? {} : { summary: meta.summary }),
      ...(meta.contrastUse === undefined ? {} : { contrastUse: meta.contrastUse }),
    });
  }
  bgmsMeta.sort((a, b) =>
    b.frequency !== a.frequency ? b.frequency - a.frequency : compareAsc(a.key, b.key),
  );

  // SFX 目录（可选；仅纳入带 online 可播链的条目，热合并 §17 sfx_semantics.json）
  const sfxMeta: SfxMeta[] = [];
  const allSfxKeys: string[] = [];
  let semanticTaggedSfx = 0;
  if (sources.sfx !== null && sources.sfx !== undefined) {
    for (const key of Object.keys(sources.sfx.sfx).sort(compareAsc)) {
      const entry = sources.sfx.sfx[key];
      if (entry === undefined) continue;
      if (
        entry.online === null ||
        (entry.online.single === undefined &&
          entry.online.loop === undefined &&
          entry.online.intro === undefined)
      ) {
        continue;
      }
      allSfxKeys.push(key);
      const sidecar = sources.sfxSemantics?.[key] ?? null;
      const meta = deriveSfxMeta(key, entry, sidecar);
      if (meta.semanticSource === 'sidecar') {
        semanticTaggedSfx += 1;
      }
      sfxMeta.push(meta);
    }
  }
  sfxMeta.sort((a, b) =>
    b.frequency !== a.frequency ? b.frequency - a.frequency : compareAsc(a.key, b.key),
  );
  const loopableSfxKeys = sfxMeta.filter((item) => item.isLoop).map((item) => item.key);

  // CG 目录（可选）
  const indexCgs: CgEntry[] = [];
  if (sources.cgs !== null && sources.cgs !== undefined) {
    for (const cgId of Object.keys(sources.cgs.cgs).sort(compareAsc)) {
      const cg = sources.cgs.cgs[cgId];
      if (cg === undefined) continue;
      indexCgs.push({
        id: cgId,
        keywords: dedupeStrings([cgId, ...(cg.group ? [cg.group] : [])]),
        characters: [...(cg.nearbyCharacters ?? [])],
      });
    }
  }

  const allAllowedPortraits = [...allowedPortraitSet].sort(compareAsc);

  function isGenericNpcPortrait(portraitId: string): boolean {
    const trimmed = portraitId.trim().toLowerCase();
    if (trimmed.length === 0) return false;
    if (genericNpcPackLowerSet.has(trimmed)) return true;
    const canonical = packIdByLower.get(trimmed);
    return canonical !== undefined && packMeta[canonical]?.isGenericNpc === true;
  }

  function resolvePortraitRef(rawRef: string): string | null {
    const trimmed = rawRef.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const lower = trimmed.toLowerCase();
    const directPack = packIdByLower.get(lower);
    if (directPack !== undefined) {
      const dupTarget = packMeta[directPack]?.visualDuplicateOf;
      if (dupTarget !== undefined) {
        const canonical = packIdByLower.get(dupTarget.toLowerCase());
        if (canonical !== undefined) {
          return canonical;
        }
      }
      return directPack;
    }

    // 支持 `角色名#状态` 或 `角色名[状态]` 语法
    const hashMatch = /^([^#[\]]+?)(?:#|\[)([^#[\]]+)\]?$/u.exec(trimmed);
    const namePart = normalizeLookup(hashMatch?.[1] ?? trimmed);
    const statePart = hashMatch?.[2] ? normalizeLookup(hashMatch[2]) : null;
    const entity = entityByLowerName.get(namePart) ?? entityByLowerAlias.get(namePart);
    if (entity === undefined) {
      return null;
    }
    if (statePart !== null && statePart.length > 0) {
      const exactState = entity.packs.find(
        (p) =>
          normalizeLookup(p.stateLabel) === statePart || p.packRole.toLowerCase() === statePart,
      );
      if (exactState !== undefined) {
        return exactState.packId;
      }
      const fuzzyState = entity.packs.find((p) =>
        normalizeLookup(p.stateLabel).includes(statePart),
      );
      if (fuzzyState !== undefined) {
        return fuzzyState.packId;
      }
    }
    return entity.defaultPackId;
  }

  function matchSpeakerToPortrait(speaker: string, portraitId: string): boolean {
    const rawSpeaker = speaker.trim();
    if (rawSpeaker.length === 0 || portraitId.trim().length === 0) {
      return false;
    }
    const canonicalPack = packIdByLower.get(portraitId.trim().toLowerCase()) ?? portraitId.trim();
    const meta = packMeta[canonicalPack];
    if (meta === undefined) {
      return false;
    }
    const baseSpeaker = rawSpeaker.replace(/[（(][^）)]*[）)]\s*$/u, '').trim();
    const candidates = dedupeStrings([rawSpeaker, baseSpeaker]).map(normalizeLookup);
    const entity = entityById.get(meta.entityId);
    const metaName = normalizeLookup(meta.name);
    const entityName = entity ? normalizeLookup(entity.name) : '';
    const aliasSet = new Set((entity?.aliases ?? []).map(normalizeLookup));
    for (const candidate of candidates) {
      if (candidate.length === 0) continue;
      if (candidate === metaName || (entityName.length > 0 && candidate === entityName)) {
        return true;
      }
      if (aliasSet.has(candidate)) {
        return true;
      }
      const resolved = resolvePortraitRef(candidate);
      if (resolved !== null) {
        const resolvedMeta = packMeta[resolved];
        if (resolvedMeta !== undefined && resolvedMeta.entityId === meta.entityId) {
          return true;
        }
      }
    }
    return false;
  }

  return {
    index: {
      characters: indexCharacters,
      backgrounds: indexBackgrounds,
      bgms: indexBgms,
      sfx: sfxMeta.map((item) => ({
        key: item.key,
        category: item.category,
        durationMs: item.durationMs,
        isLoop: item.isLoop,
        frequency: item.frequency,
        ...(item.nameZh === undefined ? {} : { nameZh: item.nameZh }),
        ...(item.scenes === undefined ? {} : { scenes: [...item.scenes] }),
        ...(item.intensity === undefined ? {} : { intensity: item.intensity }),
        ...(item.keywords === undefined ? {} : { keywords: [...item.keywords] }),
      })),
      cgs: indexCgs,
      genericNpcs: indexGenericNpcs,
    },
    allowedAssets: {
      backgrounds: allBgIds,
      portraits: allAllowedPortraits,
      bgms: allBgmKeys,
      ...(allSfxKeys.length > 0 ? { sfx: allSfxKeys } : {}),
      ...(loopableSfxKeys.length > 0 ? { loopableSfx: loopableSfxKeys } : {}),
    },
    emotionMap,
    emotionNotes,
    defaultSprites,
    entities,
    packMeta,
    genericNpcs: genericNpcsMeta,
    backgrounds: backgroundsMeta,
    bgms: bgmsMeta,
    sfx: sfxMeta,
    stats: {
      characterPacks: allAllowedPortraits.length,
      mappedEntities: entities.length,
      dedupedDuplicatePacks,
      genericNpcPacks: genericNpcsMeta.length,
      sceneBackgrounds: backgroundsMeta.length,
      bgmTracks: bgmsMeta.length,
      semanticTaggedBgms,
      sfxTracks: sfxMeta.length,
      semanticTaggedSfx,
      faceTaggedPacks: Object.keys(emotionMap).length,
      semanticTaggedBackgrounds,
    },
    resolvePortraitRef,
    matchSpeakerToPortrait,
    isGenericNpcPortrait,
  };
}
