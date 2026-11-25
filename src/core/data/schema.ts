/**
 * `data/*.json` 机器派生索引契约。
 * 只允许 id、路径、统计与坐标；禁止任何剧情正文（无 text/content 字段）。
 * 本文件不依赖 DOM / ST / Node。
 *
 * 注意：`CharactersFileSchema` / `BackgroundsFileSchema` / `AudioFileSchema` / `StoriesFileSchema`
 * 为 Phase-1 legacy 数组契约（保留以兼容既有单测）；
 * `data/generated/` 全 8 张正式派生表契约请使用 `src/core/data/catalogs.ts`。
 */

import { z } from 'zod';
import { CoreEmotionSchema } from './catalogs';

const NonEmptyStringSchema = z.string().min(1);
const NonNegativeIntSchema = z.number().int().nonnegative();
const PositiveIntSchema = z.number().int().positive();

export const CharacterFaceSchema = z
  .object({
    b: NonNegativeIntSchema.optional(),
    e: NonNegativeIntSchema.optional(),
  })
  .strict();

export const CharacterPackSchema = z
  .object({
    packId: NonEmptyStringSchema,
    items: z.array(NonEmptyStringSchema),
  })
  .strict();

/** 13 核心情绪白名单（唯一真源：`DATA_SCHEMAS.md` §13.1 / `catalogs.ts`）。 */
export const EmotionNameSchema = CoreEmotionSchema;

export const EmotionTagSchema = z
  .object({
    emotion: EmotionNameSchema,
    confidence: z.number().min(0).max(1).optional(),
    source: z.enum(['ai', 'human']).optional(),
  })
  .strict();

export const CharacterEntrySchema = z
  .object({
    id: NonEmptyStringSchema,
    aliases: z.array(NonEmptyStringSchema).optional(),
    packs: z.array(CharacterPackSchema),
    faces: z.record(z.string(), CharacterFaceSchema).optional(),
    emotionTags: z.record(NonEmptyStringSchema, EmotionTagSchema).optional(),
    source: NonEmptyStringSchema.optional(),
  })
  .strict();

/** @deprecated Phase-1 legacy 数组契约；正式派生表请使用 `CharacterCatalogFileSchema`。 */
export const CharactersFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    characters: z.array(CharacterEntrySchema),
  })
  .strict();

export const BackgroundEntrySchema = z
  .object({
    id: NonEmptyStringSchema,
    path: NonEmptyStringSchema,
    width: PositiveIntSchema.optional(),
    height: PositiveIntSchema.optional(),
    source: NonEmptyStringSchema.optional(),
  })
  .strict();

/** @deprecated Phase-1 legacy 数组契约；正式派生表请使用 `BackgroundCatalogFileSchema`。 */
export const BackgroundsFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    backgrounds: z.array(BackgroundEntrySchema),
  })
  .strict();

export const AudioEntrySchema = z
  .object({
    key: NonEmptyStringSchema,
    container: NonEmptyStringSchema.optional(),
    pathId: NonEmptyStringSchema.optional(),
    intro: NonEmptyStringSchema.optional(),
    loop: NonEmptyStringSchema.optional(),
    durationMs: z.number().nonnegative().optional(),
  })
  .strict();

/** @deprecated Phase-1 legacy 数组契约；正式派生表请使用 `BgmCatalogFileSchema` / `SfxCatalogFileSchema`。 */
export const AudioFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    audio: z.array(AudioEntrySchema),
  })
  .strict();

export const StoryEntrySchema = z
  .object({
    id: NonEmptyStringSchema,
    /** 短标题；数据层只允许标题，不允许正文。 */
    title: NonEmptyStringSchema.max(200).optional(),
    chapter: NonEmptyStringSchema.optional(),
    actors: z.array(NonEmptyStringSchema),
    backgrounds: z.array(NonEmptyStringSchema),
    bgms: z.array(NonEmptyStringSchema),
    unmappedOps: z.array(NonEmptyStringSchema).optional(),
  })
  .strict();

/** @deprecated Phase-1 legacy 数组契约。 */
export const StoriesFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    stories: z.array(StoryEntrySchema),
  })
  .strict();

export const SourceVersionFileSchema = z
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
        images: NonNegativeIntSchema.optional(),
        stories: NonNegativeIntSchema.optional(),
      })
      .strict()
      .refine((counts) => counts.images !== undefined || counts.stories !== undefined, {
        message: 'counts 必须包含 images（正式表）或 stories（legacy）',
      }),
    lastError: NonEmptyStringSchema.optional(),
  })
  .strict();

export interface CharacterFaceOffset {
  readonly b?: number;
  readonly e?: number;
}

export interface CharacterPack {
  readonly packId: string;
  readonly items: readonly string[];
}

export type EmotionName = z.infer<typeof EmotionNameSchema>;

export interface EmotionTag {
  readonly emotion: EmotionName;
  readonly confidence?: number;
  readonly source?: 'ai' | 'human';
}

export interface CharacterEntry {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly packs: readonly CharacterPack[];
  readonly faces?: Readonly<Record<string, CharacterFaceOffset>>;
  readonly emotionTags?: Readonly<Record<string, EmotionTag>>;
  readonly source?: string;
}

export interface CharactersFile {
  readonly schemaVersion: 1;
  readonly characters: readonly CharacterEntry[];
}

export interface BackgroundEntry {
  readonly id: string;
  readonly path: string;
  readonly width?: number;
  readonly height?: number;
  readonly source?: string;
}

export interface BackgroundsFile {
  readonly schemaVersion: 1;
  readonly backgrounds: readonly BackgroundEntry[];
}

export interface AudioEntry {
  readonly key: string;
  readonly container?: string;
  readonly pathId?: string;
  readonly intro?: string;
  readonly loop?: string;
  readonly durationMs?: number;
}

export interface AudioFile {
  readonly schemaVersion: 1;
  readonly audio: readonly AudioEntry[];
}

export interface StoryEntry {
  readonly id: string;
  readonly title?: string;
  readonly chapter?: string;
  readonly actors: readonly string[];
  readonly backgrounds: readonly string[];
  readonly bgms: readonly string[];
  readonly unmappedOps?: readonly string[];
}

export interface StoriesFile {
  readonly schemaVersion: 1;
  readonly stories: readonly StoryEntry[];
}

export interface SourceVersionFile {
  readonly schemaVersion: 1;
  readonly indexBuiltAt: string;
  readonly prts: {
    readonly latestId: number;
    readonly clientVersion: string;
    readonly resVersion: string;
  };
  readonly local: {
    readonly baselineResVersion: string;
    readonly assetsDigest: string;
  };
  readonly counts: {
    readonly characters: number;
    readonly backgrounds: number;
    readonly audio: number;
    readonly images?: number;
    readonly stories?: number;
  };
  readonly lastError?: string;
}

export type DataFileName = 'characters' | 'backgrounds' | 'audio' | 'stories' | 'sourceVersion';

export class DataValidationError extends Error {
  readonly file: DataFileName;
  readonly issues: readonly string[];

  constructor(file: DataFileName, issues: readonly string[]) {
    super(`${file} 数据校验失败：共 ${issues.length} 处问题`);
    this.name = 'DataValidationError';
    this.file = file;
    this.issues = issues;
  }
}

type ParseOutcome<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: z.ZodError };

function unwrap<T>(file: DataFileName, outcome: ParseOutcome<T>): T {
  if (outcome.success) {
    return outcome.data;
  }
  const issues = outcome.error.issues.map(
    (issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.message}`,
  );
  throw new DataValidationError(file, issues);
}

export function parseCharactersFile(input: unknown): CharactersFile {
  return unwrap('characters', CharactersFileSchema.safeParse(input));
}

export function parseBackgroundsFile(input: unknown): BackgroundsFile {
  return unwrap('backgrounds', BackgroundsFileSchema.safeParse(input));
}

export function parseAudioFile(input: unknown): AudioFile {
  return unwrap('audio', AudioFileSchema.safeParse(input));
}

export function parseStoriesFile(input: unknown): StoriesFile {
  return unwrap('stories', StoriesFileSchema.safeParse(input));
}

export function parseSourceVersionFile(input: unknown): SourceVersionFile {
  return unwrap('sourceVersion', SourceVersionFileSchema.safeParse(input));
}
