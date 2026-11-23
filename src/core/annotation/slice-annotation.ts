/**
 * 切片标注的确定性白名单校验入口 —— 这是「杜绝整楼报错」的第一道闸。
 * 任何一条不符合 schema 或顺序的标注只会被标记为 rejected，绝不向外抛异常。
 * 本文件不依赖 DOM / ST API / Node API。
 */

import { z } from 'zod';
import { SLICE_OPS, type SliceAnnotation } from '../../types/domain';

export const SliceAnnotationSchema = z
  .object({
    // 协议版本 v=1 可选；strict 仍会拒绝 v=2 等未知值，缺失保持兼容。
    v: z.literal(1).optional(),
    slice: z.number().int().nonnegative(),
    op: z.enum(SLICE_OPS),
    target: z.string().min(1).optional(),
    payload: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

export type RejectedAnnotationCode = 'EMPTY' | 'PARSE_ERROR' | 'SCHEMA_ERROR' | 'ORDER_VIOLATION';

export interface RejectedAnnotation {
  readonly code: RejectedAnnotationCode;
  readonly message: string;
  readonly raw: string;
}

export type ParseResult =
  | { ok: true; value: SliceAnnotation }
  | ({ ok: false } & RejectedAnnotation);

/** 解析单行标注；永不抛异常。 */
export function parseAnnotationLine(line: string): ParseResult {
  const raw = line.trim();
  if (raw.length === 0) {
    return { ok: false, code: 'EMPTY', message: '空行', raw: line };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'PARSE_ERROR', message: '标注不是合法 JSON', raw };
  }

  const result = SliceAnnotationSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      code: 'SCHEMA_ERROR',
      message: `标注不符合 schema: ${result.error.issues[0]?.message ?? '未知错误'}`,
      raw,
    };
  }

  return { ok: true, value: result.data };
}

/**
 * 批量解析：空白行静默跳过（不计入 rejected）。
 * `slice` 必须严格递增；回退/重复的行被标记为 ORDER_VIOLATION，但**不中断后续行**。
 */
export function parseAnnotationLines(lines: readonly string[]): {
  accepted: SliceAnnotation[];
  rejected: RejectedAnnotation[];
} {
  const accepted: SliceAnnotation[] = [];
  const rejected: RejectedAnnotation[] = [];
  let lastSlice = -1;

  for (const line of lines) {
    const result = parseAnnotationLine(line);
    if (!result.ok) {
      if (result.code !== 'EMPTY') {
        rejected.push({ code: result.code, message: result.message, raw: result.raw });
      }
      continue;
    }

    if (result.value.slice <= lastSlice) {
      rejected.push({
        code: 'ORDER_VIOLATION',
        message: `slice 必须严格递增：当前 ${result.value.slice} 不大于上一个 ${lastSlice}`,
        raw: line.trim(),
      });
      continue;
    }

    lastSlice = result.value.slice;
    accepted.push(result.value);
  }

  return { accepted, rejected };
}
