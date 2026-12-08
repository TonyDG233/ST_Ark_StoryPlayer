/**
 * `data/generated/*.json` 正式派生索引契约（8 张正式表 + 预留 `face_emotions.json` v3）。
 * 纯类型与 Zod 校验；禁止依赖 DOM / SillyTavern / Node API，禁止写入剧情正文。
 */

import { z } from 'zod';

const NonEmptyStringSchema = z.string().min(1);
const NonNegativeIntSchema = z.number().int().nonnegative();
const PositiveIntSchema = z.number().int().positive();
const FiniteNumberSchema = z.number().finite();

/**
 * 资产可用性口径：兼容契约态 `local-only` 与当前 Python 生成器实际写出的别名 `local`。
 * 消费层可用 `normalizeAvailability()` 统一收口为规范三态。
 */
export const CatalogAvailabilitySchema = z.enum([
  'local+online',
  'online-only',
  'local-only',
  'local',
]);

export type CatalogAvailability = z.infer<typeof CatalogAvailabilitySchema>;
export type NormalizedAvailability = 'local+online' | 'online-only' | 'local-only';

export function normalizeAvailability(value: CatalogAvailability): NormalizedAvailability {
  return value === 'local' ? 'local-only' : value;
}

/**
 * `DATA_SCHEMAS.md` §13.1 锁定的 13 核心情绪（顺序固定，禁止增删重排）。
 */
export const CORE_EMOTION_NAMES = [
  '微笑',
  '开心',
  '害羞',
  '平静',
  '沉思',
  '疑惑',
  '严肃',
  '生气',
  '惊讶',
  '担忧',
  '无奈',
  '悲伤',
  '痛苦',
] as const;

export const CoreEmotionSchema = z.enum(CORE_EMOTION_NAMES);
export type CoreEmotion = z.infer<typeof CoreEmotionSchema>;

const Vector2Schema = z
  .object({
    x: FiniteNumberSchema,
    y: FiniteNumberSchema,
  })
  .strict();

const Rect4TupleSchema = z.tuple([
  FiniteNumberSchema,
  FiniteNumberSchema,
  FiniteNumberSchema,
  FiniteNumberSchema,
]);

const IntRect4TupleSchema = z.tuple([
  z.number().int(),
  z.number().int(),
  z.number().int(),
  z.number().int(),
]);

const PrtsSummarySchema = z
  .object({
    latestId: NonNegativeIntSchema,
    clientVersion: NonEmptyStringSchema.optional(),
    resVersion: NonEmptyStringSchema,
  })
  .strict();

// ===== 1. `portrait_layouts.json` (schemaVersion: 2) =====

export const PortraitSpriteGeometrySourceSchema = z.enum(['face-rect', 'prts-pos-size', 'bbox-k']);

export const PortraitSpriteSchema = z
  .object({
    name: NonEmptyStringSchema,
    onlineName: NonEmptyStringSchema,
    alias: z.string(),
    availability: CatalogAvailabilitySchema,
    alpha: NonEmptyStringSchema.nullable().optional(),
    bbox: IntRect4TupleSchema.nullable().optional(),
    bboxNorm: Rect4TupleSchema.nullable().optional(),
    face: Rect4TupleSchema.nullable().optional(),
    geometrySource: PortraitSpriteGeometrySourceSchema.optional(),
    groupIndex: NonNegativeIntSchema.optional(),
    rawWidth: PositiveIntSchema.optional(),
    rawHeight: PositiveIntSchema.optional(),
    width: FiniteNumberSchema.optional(),
    height: FiniteNumberSchema.optional(),
    left: FiniteNumberSchema.optional(),
    top: FiniteNumberSchema.optional(),
    isBody: z.boolean().optional(),
    isWholeBody: z.boolean().optional(),
  })
  .strict();

export const PortraitOnlineGroupFaceRectSchema = z
  .object({
    x: FiniteNumberSchema,
    y: FiniteNumberSchema,
    w: FiniteNumberSchema,
    h: FiniteNumberSchema,
  })
  .strict();

export const PortraitOnlineGroupSpriteSchema = z
  .object({
    name: NonEmptyStringSchema,
    alias: z.string(),
  })
  .strict();

export const PortraitOnlineGroupSchema = z
  .object({
    base: NonEmptyStringSchema.nullable().optional(),
    mode: NonEmptyStringSchema.optional(),
    faceRect: PortraitOnlineGroupFaceRectSchema.nullable().optional(),
    sprites: z.array(PortraitOnlineGroupSpriteSchema),
  })
  .strict();

export const PortraitLayoutPackSchema = z
  .object({
    bodySprite: NonEmptyStringSchema.nullable().optional(),
    geometrySource: z.enum(['prts-pos-size', 'bbox-k']),
    width: FiniteNumberSchema.nullable().optional(),
    height: FiniteNumberSchema.nullable().optional(),
    left: FiniteNumberSchema.nullable().optional(),
    top: FiniteNumberSchema.nullable().optional(),
    pos: Vector2Schema.nullable().optional(),
    size: Vector2Schema.nullable().optional(),
    onlineBase: NonEmptyStringSchema,
    sprites: z.array(PortraitSpriteSchema),
    availability: CatalogAvailabilitySchema.optional(),
    bbox: IntRect4TupleSchema.nullable().optional(),
    bboxSource: NonEmptyStringSchema.optional(),
    groups: z.array(PortraitOnlineGroupSchema).optional(),
    id: NonEmptyStringSchema.optional(),
    source: NonEmptyStringSchema.optional(),
  })
  .strict();

export const PortraitLayoutsFileSchema = z
  .object({
    schemaVersion: z.literal(2),
    layoutScaleK: FiniteNumberSchema,
    onlineRules: z
      .object({
        portraitTemplate: NonEmptyStringSchema,
        alphaTemplate: NonEmptyStringSchema.nullable(),
        source: NonEmptyStringSchema,
      })
      .strict()
      .optional(),
    sourceVersion: z
      .object({
        charactersDirCount: NonNegativeIntSchema,
        hubsSha256: NonEmptyStringSchema,
        online: z
          .object({
            characterJsonKeys: NonNegativeIntSchema,
            onlineOnlyPacks: NonNegativeIntSchema,
            latestId: NonNegativeIntSchema,
            resVersion: NonEmptyStringSchema,
          })
          .strict()
          .optional(),
      })
      .strict(),
    portraits: z.record(NonEmptyStringSchema, PortraitLayoutPackSchema),
  })
  .strict();

// ===== 2. `character_catalog.json` (schemaVersion: 8) =====

export const CharacterNameSourceSchema = z.enum([
  'prts-wiki',
  'script_solo_focus',
  'manual_override',
  'none',
]);

export const CharacterNameStatusSchema = z.enum(['mapped', 'unmapped', 'generic', 'non_character']);

export const CharacterPackRoleSchema = z.enum([
  'operator',
  'story_default',
  'outfit_or_state',
  'young_or_past',
  'battle_damaged',
  'disguise',
  'alter',
  'early_npc',
]);

export const CharacterFormSchema = z
  .object({
    charId: NonEmptyStringSchema,
    kind: z.enum(['base', 'alter', 'patch']),
    name: z.string().nullable(),
    profession: z.string().nullable(),
    source: NonEmptyStringSchema,
  })
  .strict();

export const CharacterCatalogSpriteSchema = z
  .object({
    name: NonEmptyStringSchema,
    alias: z.string(),
    alpha: NonEmptyStringSchema.nullable(),
    isWholeBody: z.boolean(),
  })
  .strict();

export const CharacterObservedSpeakerSchema = z
  .object({
    name: NonEmptyStringSchema,
    count: NonNegativeIntSchema,
  })
  .strict();

export const CharacterCatalogEntrySchema = z
  .object({
    name: NonEmptyStringSchema.nullable(),
    nameSource: CharacterNameSourceSchema,
    nameStatus: CharacterNameStatusSchema,
    nonCharacter: z.boolean().optional(),
    assetKind: NonEmptyStringSchema.optional(),
    aliases: z.array(NonEmptyStringSchema),
    extraAliases: z.array(NonEmptyStringSchema),
    archetypeTags: z.array(NonEmptyStringSchema),
    observedSpeakers: z.array(CharacterObservedSpeakerSchema),
    charId: NonEmptyStringSchema.nullable(),
    baseCharId: NonEmptyStringSchema.nullable(),
    alterGroupId: NonEmptyStringSchema.nullable(),
    alterGroup: z.array(NonEmptyStringSchema),
    form: z.enum(['base', 'alter', 'outfit', 'npc']),
    isAlter: z.boolean().nullable(),
    forms: z.array(CharacterFormSchema),
    defaultPack: NonEmptyStringSchema,
    packPath: NonEmptyStringSchema,
    frequency: NonNegativeIntSchema,
    chapters: z.array(NonEmptyStringSchema),
    sortIndex: z.number().int().nullable(),
    mappingReason: NonEmptyStringSchema,
    sprites: z.array(CharacterCatalogSpriteSchema),
    entityId: NonEmptyStringSchema.optional(),
    canonicalName: NonEmptyStringSchema.optional(),
    isGenericNpc: z.boolean(),
    packRole: CharacterPackRoleSchema,
    stateLabel: NonEmptyStringSchema.nullable(),
    visualDiff: z.string().nullable().optional(),
    visualDuplicateOf: NonEmptyStringSchema.optional(),
    groupLabels: z.array(NonEmptyStringSchema).optional(),
    specialTags: z.array(NonEmptyStringSchema).optional(),
    visualEffect: NonEmptyStringSchema.optional(),
    chapterHint: NonEmptyStringSchema.optional(),
  })
  .strict();

export const CharacterEntitySchema = z
  .object({
    canonicalName: NonEmptyStringSchema,
    packs: z.array(NonEmptyStringSchema),
    packRoles: z.record(NonEmptyStringSchema, CharacterPackRoleSchema),
    isGenericNpc: z.boolean().optional(),
  })
  .strict();

export const CharacterMissingEntrySchema = z
  .object({
    id: NonEmptyStringSchema,
    packPath: NonEmptyStringSchema,
    frequency: NonNegativeIntSchema,
  })
  .strict();

export const CharacterCatalogFileSchema = z
  .object({
    schemaVersion: z.literal(8),
    characters: z.record(NonEmptyStringSchema, CharacterCatalogEntrySchema),
    entities: z.record(NonEmptyStringSchema, CharacterEntitySchema),
    missing: z.array(CharacterMissingEntrySchema),
    sourceVersion: z
      .object({
        counts: z.record(z.string(), z.unknown()),
        hubs: NonEmptyStringSchema,
        prts: PrtsSummarySchema.optional(),
        stories: z
          .object({
            fileCount: NonNegativeIntSchema,
            sha256: NonEmptyStringSchema,
            totalBytes: NonNegativeIntSchema,
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

// ===== 3. `alter_groups.json` (schemaVersion: 3) =====

export const AlterGroupMemberSchema = z
  .object({
    charId: NonEmptyStringSchema,
    kind: z.enum(['base', 'alter', 'patch']),
    name: NonEmptyStringSchema.nullable(),
    profession: NonEmptyStringSchema.nullable(),
  })
  .strict();

export const AlterGroupSchema = z
  .object({
    baseCharId: NonEmptyStringSchema,
    groupId: NonEmptyStringSchema,
    kind: z.enum(['alter', 'patch']),
    members: z.array(AlterGroupMemberSchema),
  })
  .strict();

export const AlterGroupsFileSchema = z
  .object({
    schemaVersion: z.literal(3),
    groups: z.array(AlterGroupSchema),
    unmatchedPacks: NonNegativeIntSchema,
    unmatchedPackIds: z.array(NonEmptyStringSchema),
    sourceVersion: z
      .object({
        counts: z.record(z.string(), NonNegativeIntSchema),
        prts: PrtsSummarySchema,
      })
      .strict(),
  })
  .strict();

// ===== 4. `background_catalog.json` (schemaVersion: 1) =====

export const BackgroundTimeOfDaySchema = z.enum(['day', 'night', 'dusk', 'dawn']);

export const BackgroundSemanticFieldsSchema = z.object({
  label: NonEmptyStringSchema.optional(),
  summary: NonEmptyStringSchema.optional(),
  region: NonEmptyStringSchema.optional(),
  setting: z.enum(['indoor', 'outdoor']).optional(),
  indoor: z.boolean().optional(),
  timeOfDay: BackgroundTimeOfDaySchema.optional(),
  keywords: z.array(NonEmptyStringSchema).optional(),
  tags: z.array(NonEmptyStringSchema).optional(),
});

export type BackgroundSemanticEntry = z.infer<typeof BackgroundSemanticFieldsSchema>;

export const BackgroundCatalogEntrySchema = z
  .object({
    path: NonEmptyStringSchema.optional(),
    group: NonEmptyStringSchema.optional(),
    width: PositiveIntSchema.nullable().optional(),
    height: PositiveIntSchema.nullable().optional(),
    kind: z.enum(['scene', 'solid', 'unknown']),
    frequency: NonNegativeIntSchema.optional(),
    chapters: z.array(NonEmptyStringSchema).optional(),
    online: NonEmptyStringSchema.nullable().optional(),
    availability: CatalogAvailabilitySchema,
    source: NonEmptyStringSchema.optional(),
    label: NonEmptyStringSchema.optional(),
    summary: NonEmptyStringSchema.optional(),
    region: NonEmptyStringSchema.optional(),
    setting: z.enum(['indoor', 'outdoor']).optional(),
    indoor: z.boolean().optional(),
    timeOfDay: BackgroundTimeOfDaySchema.optional(),
    keywords: z.array(NonEmptyStringSchema).optional(),
    tags: z.array(NonEmptyStringSchema).optional(),
  })
  .strict();

export const BackgroundCatalogFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    backgrounds: z.record(NonEmptyStringSchema, BackgroundCatalogEntrySchema),
    missing: z.array(
      z
        .object({
          id: NonEmptyStringSchema,
          frequency: NonNegativeIntSchema,
        })
        .strict(),
    ),
    onlineRules: z
      .object({
        template: NonEmptyStringSchema,
        source: NonEmptyStringSchema,
      })
      .strict()
      .optional(),
    sourceVersion: z
      .object({
        bgDirCount: NonNegativeIntSchema,
        prts: PrtsSummarySchema.optional(),
      })
      .strict(),
  })
  .strict();

// ===== 5 & 6. `bgm_catalog.json` / `sfx_catalog.json` (schemaVersion: 1) =====

const AudioFrequencyObjectSchema = z
  .object({
    key: NonNegativeIntSchema,
    intro: NonNegativeIntSchema,
    loop: NonNegativeIntSchema,
  })
  .strict();

const AudioOnlineLinksSchema = z
  .object({
    intro: NonEmptyStringSchema.optional(),
    loop: NonEmptyStringSchema.optional(),
    single: NonEmptyStringSchema.optional(),
  })
  .strict();

export const AudioVariantSchema = z
  .object({
    role: z.enum(['intro', 'loop', 'single']),
    path: NonEmptyStringSchema,
    container: NonEmptyStringSchema.nullable(),
    pathId: NonEmptyStringSchema.nullable(),
    bytes: NonNegativeIntSchema,
    durationMs: NonNegativeIntSchema,
    durationSource: NonEmptyStringSchema,
  })
  .strict();

const AudioOnlineRulesSchema = z
  .object({
    bgm: NonEmptyStringSchema,
    sfx: NonEmptyStringSchema,
    source: NonEmptyStringSchema,
  })
  .strict();

const AudioSourceVersionSchema = z
  .object({
    audioBytes: NonNegativeIntSchema,
    audioFileCount: NonNegativeIntSchema,
    avgMaterialsEntries: NonNegativeIntSchema,
    containerIndexEntries: NonNegativeIntSchema,
    duplicateStemCount: NonNegativeIntSchema,
    storyFileCount: NonNegativeIntSchema,
    audioMeta: z
      .object({
        bgmBankCount: NonNegativeIntSchema,
        musicCount: NonNegativeIntSchema,
      })
      .strict()
      .optional(),
    commands: z
      .object({
        playMusic: NonNegativeIntSchema,
        playSound: NonNegativeIntSchema,
        stopMusic: NonNegativeIntSchema,
        stopSound: NonNegativeIntSchema,
      })
      .strict(),
    online: z.record(z.string(), NonNegativeIntSchema).optional(),
    prts: PrtsSummarySchema.optional(),
  })
  .strict();

export const BgmCatalogEntrySchema = z
  .object({
    id: NonEmptyStringSchema.optional(),
    key: NonEmptyStringSchema.optional(),
    kind: z.literal('bgm'),
    availability: CatalogAvailabilitySchema,
    online: AudioOnlineLinksSchema.nullable().optional(),
    container: NonEmptyStringSchema.nullable().optional(),
    pathId: NonEmptyStringSchema.nullable().optional(),
    bank: NonEmptyStringSchema.optional(),
    bankVerified: z.boolean().optional(),
    displayName: NonEmptyStringSchema.optional(),
    frequency: z.union([NonNegativeIntSchema, AudioFrequencyObjectSchema]),
    path: NonEmptyStringSchema.optional(),
    bytes: NonNegativeIntSchema.optional(),
    durationMs: NonNegativeIntSchema.optional(),
    durationSource: NonEmptyStringSchema.optional(),
    intro: NonEmptyStringSchema.nullable().optional(),
    loop: NonEmptyStringSchema.nullable().optional(),
    chapters: z.array(NonEmptyStringSchema).optional(),
    variants: z.array(AudioVariantSchema).optional(),
    reason: NonEmptyStringSchema.optional(),
  })
  .strict();

export const BgmCatalogFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    bgm: z.record(NonEmptyStringSchema, BgmCatalogEntrySchema),
    onlineRules: AudioOnlineRulesSchema.optional(),
    sourceVersion: AudioSourceVersionSchema,
  })
  .strict();

export const SfxCatalogEntrySchema = z
  .object({
    key: NonEmptyStringSchema,
    kind: z.literal('sfx'),
    availability: CatalogAvailabilitySchema,
    online: AudioOnlineLinksSchema.nullable(),
    bytes: NonNegativeIntSchema,
    path: NonEmptyStringSchema,
    container: NonEmptyStringSchema.nullable(),
    pathId: NonEmptyStringSchema.nullable(),
    durationMs: NonNegativeIntSchema,
    durationSource: NonEmptyStringSchema,
    frequency: AudioFrequencyObjectSchema,
    intro: NonEmptyStringSchema.nullable(),
    loop: NonEmptyStringSchema.nullable(),
    variants: z.array(AudioVariantSchema),
    chapters: z.array(NonEmptyStringSchema),
    storyKeys: z.array(NonEmptyStringSchema).optional(),
    reason: NonEmptyStringSchema.optional(),
  })
  .strict();

export const SfxMissingEntrySchema = z
  .object({
    id: NonEmptyStringSchema,
    kind: z.literal('sfx'),
    availability: CatalogAvailabilitySchema,
    frequency: NonNegativeIntSchema,
    container: NonEmptyStringSchema.nullable(),
    pathId: NonEmptyStringSchema.nullable(),
    online: AudioOnlineLinksSchema.nullable(),
  })
  .strict();

export const SfxCatalogFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    sfx: z.record(NonEmptyStringSchema, SfxCatalogEntrySchema),
    missing: z.array(SfxMissingEntrySchema),
    onlineRules: AudioOnlineRulesSchema.optional(),
    sourceVersion: AudioSourceVersionSchema,
  })
  .strict();

// ===== 7. `cg_catalog.json` (schemaVersion: 1) =====

export const CgChapterRefSchema = z
  .object({
    chapter: NonEmptyStringSchema,
    count: NonNegativeIntSchema,
  })
  .strict();

export const CgCatalogEntrySchema = z
  .object({
    id: NonEmptyStringSchema.optional(),
    path: NonEmptyStringSchema.optional(),
    group: NonEmptyStringSchema.optional(),
    width: PositiveIntSchema.nullable().optional(),
    height: PositiveIntSchema.nullable().optional(),
    frequency: NonNegativeIntSchema.optional(),
    chapters: z.array(CgChapterRefSchema).optional(),
    nearbyCharacters: z.array(NonEmptyStringSchema).optional(),
    nearbyCharactersTruncated: z.boolean().optional(),
    online: NonEmptyStringSchema.nullable().optional(),
    availability: CatalogAvailabilitySchema,
    source: NonEmptyStringSchema.optional(),
  })
  .strict();

export const CgCatalogFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    cgs: z.record(NonEmptyStringSchema, CgCatalogEntrySchema),
    missing: z.array(
      z
        .object({
          id: NonEmptyStringSchema,
          frequency: NonNegativeIntSchema,
        })
        .strict(),
    ),
    onlineRules: z
      .object({
        template: NonEmptyStringSchema,
        cutinTemplate: NonEmptyStringSchema.optional(),
        source: NonEmptyStringSchema,
      })
      .strict()
      .optional(),
    sourceVersion: z
      .object({
        imageFileCount: NonNegativeIntSchema,
        imageBytes: NonNegativeIntSchema,
        storyFileCount: NonNegativeIntSchema,
        cgDirs: z.array(NonEmptyStringSchema),
        commands: z
          .object({
            image: NonNegativeIntSchema,
            character: NonNegativeIntSchema,
          })
          .strict(),
        online: z.record(z.string(), NonNegativeIntSchema).optional(),
        prts: PrtsSummarySchema.optional(),
      })
      .strict(),
  })
  .strict();

// ===== 8. `source-version.json` (schemaVersion: 1) =====

export const GeneratedSourceVersionFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    indexBuiltAt: NonEmptyStringSchema,
    prts: z
      .object({
        latestId: NonNegativeIntSchema,
        clientVersion: NonEmptyStringSchema,
        resVersion: NonEmptyStringSchema,
      })
      .strict(),
    local: z
      .object({
        baselineResVersion: NonEmptyStringSchema,
        assetsDigest: NonEmptyStringSchema,
      })
      .strict(),
    counts: z
      .object({
        characters: NonNegativeIntSchema,
        backgrounds: NonNegativeIntSchema,
        audio: NonNegativeIntSchema,
        images: NonNegativeIntSchema,
      })
      .strict(),
    lastError: NonEmptyStringSchema.optional(),
  })
  .strict();

// ===== 9. 预留 `face_emotions.json`（计划 schemaVersion: 3，DATA_SCHEMAS §6 / §13） =====

export const FaceEvidenceSourceSchema = z.enum([
  'visual',
  'script',
  'alias',
  'ref',
  'visual+script',
  'visual+alias',
  'visual+ref',
  'visual+ref+script',
  'visual+script+alias',
  'visual+ref+script+alias',
  'human',
]);

export const FaceEyesStateSchema = z.enum(['open', 'closed', 'narrowed', 'wide', 'occluded']);
export const FaceMouthStateSchema = z.enum([
  'closed',
  'talking',
  'smile',
  'frown',
  'open_wide',
  'occluded',
]);
/**
 * 体态分类（可选辅助字段；运行时以自由文本 `bodyNote` 为唯一主生效字段，新标数据可省略 `bodyCondition`）。
 * - 推荐精简 5 分类：`normal | injured | armed_or_prop | silhouette | special_form`；
 * - `battle_damaged | severe_injury | dying` 仅作历史兼容别名保留。
 */
export const FaceBodyConditionSchema = z.enum([
  'normal',
  'injured',
  'armed_or_prop',
  'silhouette',
  'special_form',
  'battle_damaged',
  'severe_injury',
  'dying',
]);
export type FaceBodyCondition = z.infer<typeof FaceBodyConditionSchema>;

export const FaceEmotionItemSchema = z
  .object({
    id: NonEmptyStringSchema,
    coreEmotion: CoreEmotionSchema.nullable(),
    faceOccluded: z.boolean(),
    nuanceTags: z.array(NonEmptyStringSchema).min(2).max(4),
    eyes: FaceEyesStateSchema,
    mouth: FaceMouthStateSchema,
    usageContexts: z.array(NonEmptyStringSchema).min(1).max(2),
    evidenceSource: FaceEvidenceSourceSchema,
    confidence: z.number().min(0.7).max(1),
    visualCue: NonEmptyStringSchema,
    reviewStatus: z.enum(['auto', 'verified']).optional(),
    inheritedFromGroup: NonNegativeIntSchema.optional(),
    bodyCondition: FaceBodyConditionSchema.optional(),
    bodyNote: NonEmptyStringSchema.optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (item.faceOccluded && item.coreEmotion !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['coreEmotion'],
        message: 'faceOccluded=true 时 coreEmotion 必须为 null',
      });
    }
    if (!item.faceOccluded && item.coreEmotion === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['coreEmotion'],
        message: 'faceOccluded=false 时 coreEmotion 必须为 13 核心情绪之一',
      });
    }
  });

export const FaceGroupStateSchema = z
  .object({
    outfit: NonEmptyStringSchema,
    prop: NonEmptyStringSchema,
    pose: NonEmptyStringSchema,
    sceneUsage: NonEmptyStringSchema,
    shortLabel: NonEmptyStringSchema,
  })
  .strict();

export const FaceEmotionGroupSchema = z
  .object({
    groupIndex: NonNegativeIntSchema,
    items: z.array(FaceEmotionItemSchema),
    state: FaceGroupStateSchema,
  })
  .strict();

export const FaceEmotionsFileSchema = z
  .object({
    schemaVersion: z.literal(3),
    sourceVersion: z
      .object({
        portraitLayoutsSchema: PositiveIntSchema,
        hubsSha256: NonEmptyStringSchema,
        prts: PrtsSummarySchema.optional(),
      })
      .strict(),
    faces: z.record(
      NonEmptyStringSchema,
      z
        .object({
          groups: z.array(FaceEmotionGroupSchema),
        })
        .strict(),
    ),
    missing: z.array(
      z
        .object({
          id: NonEmptyStringSchema,
          reason: NonEmptyStringSchema,
        })
        .strict(),
    ),
  })
  .strict();

// ===== 导出类型 =====

export type PortraitSprite = z.infer<typeof PortraitSpriteSchema>;
export type PortraitLayoutPack = z.infer<typeof PortraitLayoutPackSchema>;
export type PortraitLayoutsFile = z.infer<typeof PortraitLayoutsFileSchema>;
export type PortraitLayoutTable = Readonly<Record<string, PortraitLayoutPack>>;

export type CharacterCatalogEntry = z.infer<typeof CharacterCatalogEntrySchema>;
export type CharacterCatalogFile = z.infer<typeof CharacterCatalogFileSchema>;

export type AlterGroup = z.infer<typeof AlterGroupSchema>;
export type AlterGroupsFile = z.infer<typeof AlterGroupsFileSchema>;

export type BackgroundCatalogEntry = z.infer<typeof BackgroundCatalogEntrySchema>;
export type BackgroundCatalogFile = z.infer<typeof BackgroundCatalogFileSchema>;

export type BgmCatalogEntry = z.infer<typeof BgmCatalogEntrySchema>;
export type BgmCatalogFile = z.infer<typeof BgmCatalogFileSchema>;

export type SfxCatalogEntry = z.infer<typeof SfxCatalogEntrySchema>;
export type SfxCatalogFile = z.infer<typeof SfxCatalogFileSchema>;

export type CgCatalogEntry = z.infer<typeof CgCatalogEntrySchema>;
export type CgCatalogFile = z.infer<typeof CgCatalogFileSchema>;

export type GeneratedSourceVersionFile = z.infer<typeof GeneratedSourceVersionFileSchema>;

export type FaceEmotionItem = z.infer<typeof FaceEmotionItemSchema>;
export type FaceGroupState = z.infer<typeof FaceGroupStateSchema>;
export type FaceEmotionsFile = z.infer<typeof FaceEmotionsFileSchema>;

// ===== 10. 旁路语义表：§15 `bgm_semantics.json` / §16 `generic_npc_semantics.json` / §17 `sfx_semantics.json` =====

export const BgmSemanticEntrySchema = z.object({
  titleZh: NonEmptyStringSchema.nullable(),
  activity: NonEmptyStringSchema.nullable(),
  region: NonEmptyStringSchema.nullable(),
  moods: z.array(NonEmptyStringSchema).min(1),
  scenes: z.array(NonEmptyStringSchema).min(1),
  intensity: z.enum(['calm', 'mid', 'intense']),
  summary: NonEmptyStringSchema,
  contrastUse: NonEmptyStringSchema.nullable(),
  keywords: z.array(NonEmptyStringSchema).min(1),
});

export type BgmSemanticEntry = z.infer<typeof BgmSemanticEntrySchema>;

export const GENERIC_NPC_ROLES = [
  '士兵',
  '佣兵',
  '警卫',
  '骑士武人',
  '平民',
  '学生',
  '村长长老',
  '贵族官员',
  '医生科研',
  '商贩工人',
  '演艺文媒',
  '帮派匪徒',
  '囚犯',
  '感染者',
  '宗教人员',
  '动物生物',
  '机械无人机',
  '灵体异类',
] as const;

export const GenericNpcRoleSchema = z.enum(GENERIC_NPC_ROLES);
export type GenericNpcRole = z.infer<typeof GenericNpcRoleSchema>;

/** PRTS Wiki 权威 36 个官方泰拉人类种族（严格按 PRTS 官方汉字写法）。 */
export const GENERIC_NPC_TERRA_RACES = [
  '阿达克利斯',
  '阿戈尔',
  '阿斯兰',
  '阿纳缇',
  '阿纳萨',
  '埃拉菲亚',
  '安努拉',
  '德拉克',
  '杜林',
  '斐迪亚',
  '菲林',
  '丰蹄',
  '鬼',
  '精灵',
  '卡普里尼',
  '卡特斯',
  '库兰塔',
  '黎博利',
  '龙',
  '鲁珀',
  '曼提柯',
  '佩洛',
  '皮洛萨',
  '匹特拉姆',
  '麒麟',
  '奇美拉',
  '瑞柏巴',
  '萨弗拉',
  '萨卡兹',
  '萨科塔',
  '塞拉托',
  '瓦伊凡',
  '沃尔珀',
  '乌萨斯',
  '依特拉',
  '札拉克',
] as const;

export type GenericNpcTerraRace = (typeof GENERIC_NPC_TERRA_RACES)[number];

/** 4 个工程安全兜底值。 */
export const GENERIC_NPC_RACE_FALLBACKS = [
  '无显著特征',
  '蒙面遮挡',
  '兽耳未细分',
  '非人形',
] as const;

export type GenericNpcRaceFallback = (typeof GENERIC_NPC_RACE_FALLBACKS)[number];

export const GENERIC_NPC_RACES = [
  ...GENERIC_NPC_TERRA_RACES,
  ...GENERIC_NPC_RACE_FALLBACKS,
] as const;

export type GenericNpcRace = (typeof GENERIC_NPC_RACES)[number];

export const GenericNpcSemanticEntrySchema = z.object({
  region: NonEmptyStringSchema,
  role: GenericNpcRoleSchema,
  gender: z.enum(['male', 'female', 'unknown']),
  ageGroup: z.enum(['child', 'youth', 'adult', 'elder', 'unknown']),
  race: NonEmptyStringSchema.optional(),
  visualBrief: NonEmptyStringSchema,
  keywords: z.array(NonEmptyStringSchema).min(1),
});

export type GenericNpcSemanticEntry = z.infer<typeof GenericNpcSemanticEntrySchema>;

export const SfxSemanticEntrySchema = z.object({
  category: NonEmptyStringSchema,
  nameZh: NonEmptyStringSchema,
  scenes: z.array(NonEmptyStringSchema).min(1),
  intensity: z.union([
    z.enum(['calm', 'mid', 'intense']),
    z.literal(1),
    z.literal(2),
    z.literal(3),
  ]),
  isLoopable: z.boolean(),
  keywords: z.array(NonEmptyStringSchema).min(1),
});

export type SfxSemanticEntry = z.infer<typeof SfxSemanticEntrySchema>;

// ===== 11. 旁路世界书映射表：§18 `worldbook_portrait_map.json`（仅元数据，零正文） =====

export const WorldbookUidReuseGuardSchema = z.object({
  uid: NonNegativeIntSchema,
  entryId: NonEmptyStringSchema,
  nonCharVersions: z.array(NonEmptyStringSchema),
  charVersions: z.array(NonEmptyStringSchema),
  expectedPrefix: NonEmptyStringSchema,
  note: NonEmptyStringSchema,
});

export type WorldbookUidReuseGuard = z.infer<typeof WorldbookUidReuseGuardSchema>;

export const WorldbookPortraitMapEntrySchema = z.object({
  id: NonEmptyStringSchema,
  entityId: NonEmptyStringSchema.nullable(),
  packId: NonEmptyStringSchema.nullable(),
  fallbackPackId: NonEmptyStringSchema.nullable(),
  formTag: NonEmptyStringSchema,
  formDetail: NonEmptyStringSchema.nullable(),
  familyName: NonEmptyStringSchema,
  coreName: NonEmptyStringSchema,
  prefix: NonEmptyStringSchema,
  versions: z.array(NonEmptyStringSchema).min(1),
  uidsByVersion: z.record(NonEmptyStringSchema, z.array(NonNegativeIntSchema)),
  uids: z.array(NonNegativeIntSchema),
  comments: z.array(NonEmptyStringSchema),
  matchStatus: z.enum(['exact', 'fallback_only', 'unmatched']),
  matchReason: NonEmptyStringSchema,
  confidence: z.number().min(0).max(1),
  reviewStatus: z.enum(['auto', 'verified']),
});

export type WorldbookPortraitMapEntry = z.infer<typeof WorldbookPortraitMapEntrySchema>;

export const WorldbookPortraitMapFileSchema = z.object({
  schemaVersion: z.literal(1),
  versions: z.array(NonEmptyStringSchema).min(1),
  controlledFormTags: z.array(NonEmptyStringSchema),
  uidReuseGuards: z.array(WorldbookUidReuseGuardSchema),
  stats: z.object({
    totalEntries: NonNegativeIntSchema,
    exactMatched: NonNegativeIntSchema,
    fallbackOnly: NonNegativeIntSchema,
    unmatched: NonNegativeIntSchema,
    lowConfidenceCount: NonNegativeIntSchema,
  }),
  entries: z.array(WorldbookPortraitMapEntrySchema),
});

export type WorldbookPortraitMapFile = z.infer<typeof WorldbookPortraitMapFileSchema>;

export type CatalogFileName =
  | 'portraitLayouts'
  | 'characterCatalog'
  | 'alterGroups'
  | 'backgroundCatalog'
  | 'bgmCatalog'
  | 'sfxCatalog'
  | 'cgCatalog'
  | 'sourceVersion'
  | 'faceEmotions';

export class CatalogValidationError extends Error {
  readonly file: CatalogFileName;
  readonly issues: readonly string[];

  constructor(file: CatalogFileName, issues: readonly string[]) {
    super(`${file} 正式表校验失败：共 ${issues.length} 处问题`);
    this.name = 'CatalogValidationError';
    this.file = file;
    this.issues = issues;
  }
}

function unwrapCatalog<T>(
  file: CatalogFileName,
  outcome:
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: z.ZodError },
): T {
  if (outcome.success) {
    return outcome.data;
  }
  const issues = outcome.error.issues.map(
    (issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.message}`,
  );
  throw new CatalogValidationError(file, issues);
}

export function parsePortraitLayoutsFile(input: unknown): PortraitLayoutsFile {
  return unwrapCatalog('portraitLayouts', PortraitLayoutsFileSchema.safeParse(input));
}

export function parseCharacterCatalogFile(input: unknown): CharacterCatalogFile {
  return unwrapCatalog('characterCatalog', CharacterCatalogFileSchema.safeParse(input));
}

export function parseAlterGroupsFile(input: unknown): AlterGroupsFile {
  return unwrapCatalog('alterGroups', AlterGroupsFileSchema.safeParse(input));
}

export function parseBackgroundCatalogFile(input: unknown): BackgroundCatalogFile {
  return unwrapCatalog('backgroundCatalog', BackgroundCatalogFileSchema.safeParse(input));
}

export function parseBgmCatalogFile(input: unknown): BgmCatalogFile {
  return unwrapCatalog('bgmCatalog', BgmCatalogFileSchema.safeParse(input));
}

export function parseSfxCatalogFile(input: unknown): SfxCatalogFile {
  return unwrapCatalog('sfxCatalog', SfxCatalogFileSchema.safeParse(input));
}

export function parseCgCatalogFile(input: unknown): CgCatalogFile {
  return unwrapCatalog('cgCatalog', CgCatalogFileSchema.safeParse(input));
}

export function parseGeneratedSourceVersionFile(input: unknown): GeneratedSourceVersionFile {
  return unwrapCatalog('sourceVersion', GeneratedSourceVersionFileSchema.safeParse(input));
}

export function parseFaceEmotionsFile(input: unknown): FaceEmotionsFile {
  return unwrapCatalog('faceEmotions', FaceEmotionsFileSchema.safeParse(input));
}

/** `face_emotions.json` 尚未冻结前的优雅降级解析器：缺失或未通过校验时返回 null，不阻断渲染。 */
export function tryParseFaceEmotionsFile(input: unknown): FaceEmotionsFile | null {
  if (input === null || input === undefined) {
    return null;
  }
  const parsed = FaceEmotionsFileSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/**
 * 可选旁路背景语义文件（`data/generated/background_semantics.json`）的宽容解析器：
 * 兼容 `{ backgrounds: Record<id, ...> }` / `{ entries: ... }` / `{ items: ... }` / 顶层直出映射；
 * 文件缺省或局部字段不完整时优雅降级，绝不阻断导演与播放器初始化。
 */
export function tryParseBackgroundSemanticsFile(
  input: unknown,
): Readonly<Record<string, BackgroundSemanticEntry>> | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const obj = input as Record<string, unknown>;
  const rawMap =
    (isPlainRecord(obj.backgrounds) && obj.backgrounds) ||
    (isPlainRecord(obj.entries) && obj.entries) ||
    (isPlainRecord(obj.items) && obj.items) ||
    obj;
  const out: Record<string, BackgroundSemanticEntry> = {};
  let count = 0;
  for (const [id, value] of Object.entries(rawMap)) {
    if (
      id === 'schemaVersion' ||
      id === 'sourceVersion' ||
      id === 'generatedAt' ||
      !isPlainRecord(value)
    ) {
      continue;
    }
    const parsed = BackgroundSemanticFieldsSchema.safeParse(value);
    if (parsed.success) {
      const entry = parsed.data;
      if (
        entry.label !== undefined ||
        entry.summary !== undefined ||
        entry.region !== undefined ||
        entry.setting !== undefined ||
        entry.indoor !== undefined ||
        entry.timeOfDay !== undefined ||
        (entry.keywords !== undefined && entry.keywords.length > 0) ||
        (entry.tags !== undefined && entry.tags.length > 0)
      ) {
        out[id] = entry;
        count += 1;
      }
    }
  }
  return count > 0 ? out : null;
}

/** 可选旁路 BGM 语义表（§15 `data/generated/bgm_semantics.json`）宽容解析器。 */
export function tryParseBgmSemanticsFile(
  input: unknown,
): Readonly<Record<string, BgmSemanticEntry>> | null {
  if (!isPlainRecord(input)) {
    return null;
  }
  const rawMap =
    (isPlainRecord(input.bgm) && input.bgm) ||
    (isPlainRecord(input.entries) && input.entries) ||
    (isPlainRecord(input.items) && input.items) ||
    input;
  const out: Record<string, BgmSemanticEntry> = {};
  let count = 0;
  for (const [key, value] of Object.entries(rawMap)) {
    if (
      key === 'schemaVersion' ||
      key === 'sourceVersion' ||
      key === 'generatedAt' ||
      !isPlainRecord(value)
    ) {
      continue;
    }
    const parsed = BgmSemanticEntrySchema.safeParse(value);
    if (parsed.success) {
      out[key] = parsed.data;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

/** 可选旁路通用 NPC 语义表（§16 `data/generated/generic_npc_semantics.json`）宽容解析器。 */
export function tryParseGenericNpcSemanticsFile(
  input: unknown,
): Readonly<Record<string, GenericNpcSemanticEntry>> | null {
  if (!isPlainRecord(input)) {
    return null;
  }
  const rawMap =
    (isPlainRecord(input.npcs) && input.npcs) ||
    (isPlainRecord(input.entries) && input.entries) ||
    (isPlainRecord(input.items) && input.items) ||
    input;
  const out: Record<string, GenericNpcSemanticEntry> = {};
  let count = 0;
  for (const [packId, value] of Object.entries(rawMap)) {
    if (
      packId === 'schemaVersion' ||
      packId === 'sourceVersion' ||
      packId === 'generatedAt' ||
      !isPlainRecord(value)
    ) {
      continue;
    }
    const parsed = GenericNpcSemanticEntrySchema.safeParse(value);
    if (parsed.success) {
      out[packId] = parsed.data;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

/** 可选旁路 SFX 语义表（§17 `data/generated/sfx_semantics.json`）预埋热插拔解析器。 */
export function tryParseSfxSemanticsFile(
  input: unknown,
): Readonly<Record<string, SfxSemanticEntry>> | null {
  if (!isPlainRecord(input)) {
    return null;
  }
  const rawMap =
    (isPlainRecord(input.sfx) && input.sfx) ||
    (isPlainRecord(input.entries) && input.entries) ||
    (isPlainRecord(input.items) && input.items) ||
    input;
  const out: Record<string, SfxSemanticEntry> = {};
  let count = 0;
  for (const [key, value] of Object.entries(rawMap)) {
    if (
      key === 'schemaVersion' ||
      key === 'sourceVersion' ||
      key === 'generatedAt' ||
      !isPlainRecord(value)
    ) {
      continue;
    }
    const parsed = SfxSemanticEntrySchema.safeParse(value);
    if (parsed.success) {
      out[key] = parsed.data;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

/** 可选旁路世界书映射表（§18 `data/generated/worldbook_portrait_map.json`）宽容解析器。 */
export function tryParseWorldbookPortraitMapFile(input: unknown): WorldbookPortraitMapFile | null {
  if (!isPlainRecord(input)) {
    return null;
  }
  const parsed = WorldbookPortraitMapFileSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
