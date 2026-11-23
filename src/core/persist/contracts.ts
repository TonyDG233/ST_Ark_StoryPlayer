/**
 * 分层持久化契约（ADR-004 修订版），仅定义类型与校验，不含 IndexedDB 实现。
 *
 * 存储边界：
 * - `extension_settings` 只存轻量配置（< 8 KB），本文件描述的数据一律不写 settings。
 * - 标注缓存 / 未确认草稿 / 人工舞台修正只落浏览器 IndexedDB。
 * - IndexedDB 不可用时由调用方降级到内存态，**不得回退 settings**。
 */

import { z } from 'zod';
import { type StageOp, StageOpSchema } from '../ir/schema';

/**
 * 标识/元数据字段（chatIdentity / storyHash / 时间戳）：拒绝纯空白。
 * 正文字段（`rawJsonl` / `note`）保持 `z.string()`，不做 trim（保真）。
 */
const NonEmptyIdentifierSchema = z
  .string()
  .refine((value) => value.trim().length > 0, { message: '标识类字段不能为纯空白' });
const NonNegativeIntSchema = z.number().int().nonnegative();

/** 聊天身份 + 剧本哈希；`chatIdentity` 由角色/聊天 id 派生，不得含正文。 */
export const StoryKeySchema = z
  .object({
    chatIdentity: NonEmptyIdentifierSchema,
    storyHash: NonEmptyIdentifierSchema,
  })
  .strict();

export interface StoryKey {
  readonly chatIdentity: string;
  readonly storyHash: string;
}

export const AnnotationRecordSchema = z
  .object({
    key: StoryKeySchema,
    slice: NonNegativeIntSchema,
    ops: z.array(StageOpSchema),
    source: z.enum(['sidecar', 'manual']),
    createdAt: NonEmptyIdentifierSchema,
    updatedAt: NonEmptyIdentifierSchema,
    memoryDelta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export interface AnnotationRecord {
  readonly key: StoryKey;
  readonly slice: number;
  readonly ops: readonly StageOp[];
  readonly source: 'sidecar' | 'manual';
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly memoryDelta?: Record<string, unknown>;
}

export const UnconfirmedDraftSchema = z
  .object({
    key: StoryKeySchema,
    rawJsonl: z.string(),
    parsedAt: NonEmptyIdentifierSchema,
    warnings: z.array(z.string()),
  })
  .strict();

export interface UnconfirmedDraft {
  readonly key: StoryKey;
  readonly rawJsonl: string;
  readonly parsedAt: string;
  readonly warnings: readonly string[];
}

export const StageCorrectionSchema = z
  .object({
    key: StoryKeySchema,
    slice: NonNegativeIntSchema,
    patch: z.record(z.string(), z.unknown()),
    note: z.string().optional(),
    createdAt: NonEmptyIdentifierSchema,
  })
  .strict();

export interface StageCorrection {
  readonly key: StoryKey;
  readonly slice: number;
  readonly patch: Readonly<Record<string, unknown>>;
  readonly note?: string;
  readonly createdAt: string;
}

export const ExportBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    exportedAt: NonEmptyIdentifierSchema,
    records: z.array(AnnotationRecordSchema),
    drafts: z.array(UnconfirmedDraftSchema),
    corrections: z.array(StageCorrectionSchema),
  })
  .strict();

export interface ExportBundle {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly records: readonly AnnotationRecord[];
  readonly drafts: readonly UnconfirmedDraft[];
  readonly corrections: readonly StageCorrection[];
}

/**
 * 文件指针：`chatHash` 定位聊天，`seq` 单调递增，`filename` 指向当前真源文件。
 * 指针替换前旧文件必须保留，用于崩溃后回读上一版。
 */
export interface FilePointerEntry {
  chatHash: string;
  filename: string;
  seq: number;
  updatedAt: string;
}

/**
 * 标注持久化后端契约：IndexedDB 只作热缓存，文件（或宿主文件系统）是唯一真源。
 *
 * - 写入采用 COW：先写新文件 → 原子替换指针 → 最后清理旧文件；任一步失败保留旧指针。
 * - `saveChat` 返回的 `pointer` 是本次写入的提交凭据，调用方据此更新缓存。
 * - 失败时不得回退 `extension_settings`，只能降级到内存态或向调用方报错。
 */
export interface StageStorageBackend {
  loadChat(chatHash: string): Promise<unknown | null>;
  saveChat(chatHash: string, payload: unknown): Promise<{ pointer?: FilePointerEntry }>;
  deleteChat(chatHash: string): Promise<void>;
  exportAll(): Promise<unknown>;
  importAll(bundle: unknown): Promise<void>;
}

/** 只读查询 + 显式写入；所有方法异步，适配器可为 IndexedDB 或内存 fake。 */
export interface AnnotationStore {
  getRecord(key: StoryKey): Promise<AnnotationRecord | null>;
  putRecord(record: AnnotationRecord): Promise<void>;
  deleteRecord(key: StoryKey): Promise<void>;
  listKeys(): Promise<readonly StoryKey[]>;
  getDraft(key: StoryKey): Promise<UnconfirmedDraft | null>;
  putDraft(draft: UnconfirmedDraft): Promise<void>;
  deleteDraft(key: StoryKey): Promise<void>;
  listCorrections(key: StoryKey): Promise<readonly StageCorrection[]>;
  putCorrection(correction: StageCorrection): Promise<void>;
  deleteCorrection(key: StoryKey, slice: number): Promise<void>;
  exportAll(): Promise<ExportBundle>;
  importAll(bundle: ExportBundle): Promise<void>;
  clearChat(key: StoryKey): Promise<void>;
  clearAll(): Promise<void>;
}

export class PersistValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`持久化契约校验失败：共 ${issues.length} 处问题`);
    this.name = 'PersistValidationError';
    this.issues = issues;
  }
}

type ParseOutcome<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: z.ZodError };

function unwrap<T>(outcome: ParseOutcome<T>): T {
  if (outcome.success) {
    return outcome.data;
  }
  throw new PersistValidationError(
    outcome.error.issues.map(
      (issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.message}`,
    ),
  );
}

export function parseStoryKey(input: unknown): StoryKey {
  return unwrap(StoryKeySchema.safeParse(input));
}

export function parseAnnotationRecord(input: unknown): AnnotationRecord {
  return unwrap(AnnotationRecordSchema.safeParse(input));
}

export function parseUnconfirmedDraft(input: unknown): UnconfirmedDraft {
  return unwrap(UnconfirmedDraftSchema.safeParse(input));
}

export function parseStageCorrection(input: unknown): StageCorrection {
  return unwrap(StageCorrectionSchema.safeParse(input));
}

/** 导出/导入共用：外部 JSON 必须先过此校验。 */
export function parseExportBundle(input: unknown): ExportBundle {
  return unwrap(ExportBundleSchema.safeParse(input));
}
