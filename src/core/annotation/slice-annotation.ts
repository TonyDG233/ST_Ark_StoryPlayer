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

const SLICE_OP_SET: ReadonlySet<string> = new Set<string>(SLICE_OPS);

/** 扁平协议顶层合法字段（含 Batch 3/4 预留特效/镜头字段，用于区分合法扁平拍与杂项 JSON 对象）。 */
const FLAT_BEAT_KNOWN_KEYS: ReadonlySet<string> = new Set([
  'background',
  'backgroundFadeMs',
  'bgm',
  'bgmFadeMs',
  'bgmVolume',
  'sfx',
  'location',
  'speaker',
  'text',
  'ref',
  'refs',
  'sourceLines',
  'actors',
  'focus',
  'dimOthers',
  'keepActors',
  'keepBgEffect',
  'keepSfx',
  'cameraShake',
  'cameraZoom',
  'cameraEffect',
  'focusout',
  'bgTween',
  'flash',
  'fade',
  'blocker',
  'bgeffect',
  'effect',
  'curtain',
  'hideDialog',
  'delayMs',
  'delay',
  'preset',
  'presets',
  'transition',
  'transitionSpeed',
  'subtitle',
  'sticker',
  'decision',
  'note',
]);

/**
 * 统一解析旧版 `{ slice, op, payload }` 封套与新版扁平拍 `{ speaker?, text?, sourceLines?, ... }`：
 * - 若顶层包含 `payload` 键，按严格旧版协议校验（100% 兼容既有存档与 strict 单测）；
 * - 否则按扁平协议归一化：`op` 省略默认 `stage.patch`，`slice` 省略按 `autoSlice` 自动顺延递增。
 */
export function parseSliceAnnotationObject(
  parsed: unknown,
  autoSlice = 1,
):
  | { readonly success: true; readonly data: SliceAnnotation; readonly sliceWasAuto: boolean }
  | { readonly success: false; readonly message: string } {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { success: false, message: '标注不是 JSON 对象' };
  }
  const rec = parsed as Record<string, unknown>;
  if ('payload' in rec) {
    const hasExplicitSlice = rec.slice !== undefined;
    const candidate = hasExplicitSlice ? rec : { ...rec, slice: autoSlice };
    const result = SliceAnnotationSchema.safeParse(candidate);
    if (!result.success) {
      return {
        success: false,
        message: `标注不符合 schema: ${result.error.issues[0]?.message ?? '未知错误'}`,
      };
    }
    return { success: true, data: result.data, sliceWasAuto: !hasExplicitSlice };
  }

  // 扁平协议校验：v / slice / op / target 为元字段，其余顶层键归入 payload
  if (rec.v !== undefined && rec.v !== 1) {
    return { success: false, message: '标注不符合 schema: v 必须为 1' };
  }
  let sliceWasAuto = false;
  let slice: number;
  if (rec.slice === undefined) {
    slice = autoSlice;
    sliceWasAuto = true;
  } else if (typeof rec.slice === 'number' && Number.isInteger(rec.slice) && rec.slice >= 0) {
    slice = rec.slice;
  } else {
    return { success: false, message: '标注不符合 schema: slice 必须为非负整数' };
  }

  let op: SliceAnnotation['op'];
  if (rec.op === undefined) {
    op = 'stage.patch';
  } else if (typeof rec.op === 'string' && SLICE_OP_SET.has(rec.op)) {
    op = rec.op as SliceAnnotation['op'];
  } else {
    return { success: false, message: `标注不符合 schema: 未知 op "${String(rec.op)}"` };
  }

  let target: string | undefined;
  if (rec.target !== undefined) {
    if (typeof rec.target === 'string' && rec.target.length > 0) {
      target = rec.target;
    } else {
      return { success: false, message: '标注不符合 schema: target 必须为非空字符串' };
    }
  }

  const payload: Record<string, unknown> = {};
  let hasKnownFlatKey = false;
  for (const [key, val] of Object.entries(rec)) {
    if (key === 'v' || key === 'slice' || key === 'op' || key === 'target') {
      continue;
    }
    payload[key] = val;
    if (FLAT_BEAT_KNOWN_KEYS.has(key)) {
      hasKnownFlatKey = true;
    }
  }

  if (op === 'meta.set' && Object.keys(payload).length > 0) {
    return {
      success: false,
      message: '标注不符合 schema: meta.set 顶层禁止携带多余字段（请放进 payload）',
    };
  }

  if (rec.op === undefined && !hasKnownFlatKey) {
    return {
      success: false,
      message: '标注不符合 schema: 缺少 op 且不含任何已知舞台字段',
    };
  }

  return {
    success: true,
    sliceWasAuto,
    data: {
      ...(rec.v === 1 ? { v: 1 as const } : {}),
      slice,
      op,
      ...(target === undefined ? {} : { target }),
      payload,
    },
  };
}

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

  const result = parseSliceAnnotationObject(parsed, 1);
  if (!result.success) {
    return {
      ok: false,
      code: 'SCHEMA_ERROR',
      message: result.message,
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
