/**
 * 演出 IR（与来源无关的舞台指令序列）契约。
 * 只描述「要发生什么」，不含资源绝对路径 / URL；本文件不依赖 DOM / ST / Node。
 */

import { z } from 'zod';

/** 演出 IR 原语 op 名，作为 schema 与夹具的单一来源。 */
export const STAGE_OP_NAMES = [
  'stage.background',
  'stage.backgroundTween',
  'stage.largeBg',
  'stage.largeBgTween',
  'stage.image',
  'stage.imageTween',
  'stage.imageRotate',
  'stage.cgItem',
  'stage.cutin',
  'stage.interlude',
  'stage.itemShow',
  'stage.itemHide',
  'stage.bgEffect',
  'stage.effect',
  'actor.enter',
  'actor.pose',
  'actor.action',
  'actor.exit',
  'actor.focus',
  'camera.shake',
  'camera.zoom',
  'camera.effect',
  'camera.focusout',
  'screen.fade',
  'screen.flash',
  'screen.blocker',
  'screen.curtain',
  'text.say',
  'text.narrate',
  'text.multiline',
  'text.subtitle',
  'text.sticker',
  'text.stickerClear',
  'text.anim',
  'ui.dialog',
  'ui.popup',
  'ui.location',
  'audio.bgm',
  'audio.bgmVolume',
  'audio.stopBgm',
  'audio.sfx',
  'audio.stopSfx',
  'audio.sfxVolume',
  'ctrl.delay',
  'ctrl.block',
  'flow.decision',
  'flow.predicate',
  'flow.theater',
  'flow.label',
  'flow.warp',
] as const;

export type StageOpName = (typeof STAGE_OP_NAMES)[number];

/** 正文字段（对白/旁白）：只要求非空，不做 trim，保留原始空白与排版。 */
const NonEmptyStringSchema = z.string().min(1);
/** 标识类字段（id / key / 名称 / 资源引用）：拒绝纯空白字符串。 */
const NonEmptyIdentifierSchema = z
  .string()
  .refine((value) => value.trim().length > 0, { message: '标识类字段不能为纯空白' });
const NonNegativeNumberSchema = z.number().nonnegative();
const UnitIntervalSchema = z.number().min(0).max(1);
const SlotSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

export const StageOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('stage.background'),
      id: NonEmptyIdentifierSchema.nullable(),
      fadeMs: NonNegativeNumberSchema.optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      xScale: z.number().gt(0).lte(10).optional(),
      yScale: z.number().gt(0).lte(10).optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.backgroundTween'),
      xFrom: z.number().optional(),
      xTo: z.number().optional(),
      yFrom: z.number().optional(),
      yTo: z.number().optional(),
      xScaleFrom: z.number().gt(0).lte(10).optional(),
      xScaleTo: z.number().gt(0).lte(10).optional(),
      yScaleFrom: z.number().gt(0).lte(10).optional(),
      yScaleTo: z.number().gt(0).lte(10).optional(),
      durationMs: NonNegativeNumberSchema,
      ease: NonEmptyIdentifierSchema.optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.largeBg'),
      images: z.array(NonEmptyIdentifierSchema),
      layout: z.enum(['large', 'vertical', 'grid']).optional(),
      solidWidths: z.array(z.number().positive()).optional(),
      solidHeights: z.array(z.number().positive()).optional(),
      initPosMode: z.enum(['default', 'center', 'upperleft', 'lowercenter']).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      xScale: z.number().gt(0).lte(10).optional(),
      yScale: z.number().gt(0).lte(10).optional(),
      fadeMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.largeBgTween'),
      xFrom: z.number().optional(),
      xTo: z.number().optional(),
      yFrom: z.number().optional(),
      yTo: z.number().optional(),
      xScaleFrom: z.number().gt(0).lte(10).optional(),
      xScaleTo: z.number().gt(0).lte(10).optional(),
      yScaleFrom: z.number().gt(0).lte(10).optional(),
      yScaleTo: z.number().gt(0).lte(10).optional(),
      durationMs: NonNegativeNumberSchema,
      ease: NonEmptyIdentifierSchema.optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.image'),
      id: NonEmptyIdentifierSchema.nullable(),
      fadeMs: NonNegativeNumberSchema.optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      xScale: z.number().gt(0).lte(10).optional(),
      yScale: z.number().gt(0).lte(10).optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.imageTween'),
      xFrom: z.number().optional(),
      xTo: z.number().optional(),
      yFrom: z.number().optional(),
      yTo: z.number().optional(),
      xScaleFrom: z.number().gt(0).lte(10).optional(),
      xScaleTo: z.number().gt(0).lte(10).optional(),
      yScaleFrom: z.number().gt(0).lte(10).optional(),
      yScaleTo: z.number().gt(0).lte(10).optional(),
      durationMs: NonNegativeNumberSchema,
      ease: NonEmptyIdentifierSchema.optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.imageRotate'),
      angle: z.number(),
      fadeMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.cgItem'),
      image: NonEmptyIdentifierSchema.nullable(),
      layer: z.number().int().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      fromX: z.number().optional(),
      fromY: z.number().optional(),
      alphaFrom: UnitIntervalSchema.optional(),
      alphaTo: UnitIntervalSchema.optional(),
      fadeMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.cutin'),
      widgetId: NonEmptyIdentifierSchema,
      portraitId: NonEmptyIdentifierSchema.nullable(),
      expr: NonEmptyIdentifierSchema.optional(),
      width: z.number().positive().optional(),
      offsetX: z.number().optional(),
      offsetY: z.number().optional(),
      fadeStyle: NonEmptyIdentifierSchema.optional(),
      fadeMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.interlude'),
      channel: z.number().int(),
      clear: z.boolean().optional(),
      sizeW: z.number().positive().optional(),
      sizeH: z.number().positive().optional(),
      offsetX: z.number().optional(),
      offsetY: z.number().optional(),
      portraitId: NonEmptyIdentifierSchema.optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      alpha: UnitIntervalSchema.optional(),
      fadeMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.itemShow'),
      image: NonEmptyIdentifierSchema,
      fadeStyle: NonEmptyIdentifierSchema.optional(),
      fadeMs: NonNegativeNumberSchema,
      offsetX: z.number().optional(),
      offsetY: z.number().optional(),
      width: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.itemHide'),
      fadeMs: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.bgEffect'),
      name: NonEmptyIdentifierSchema.nullable(),
      layer: z.number().int().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      fadeMs: NonNegativeNumberSchema.optional(),
      flip: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('stage.effect'),
      name: NonEmptyIdentifierSchema.nullable(),
      layer: z.number().int().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      roz: z.number().optional(),
      delayMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('actor.enter'),
      slot: SlotSchema,
      portraitId: NonEmptyIdentifierSchema,
      expr: NonEmptyIdentifierSchema.optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      fromX: z.number().optional(),
      fromY: z.number().optional(),
      scale: z.number().gt(0).lte(10).optional(),
      alphaFrom: UnitIntervalSchema.optional(),
      alpha: UnitIntervalSchema.optional(),
      silhouette: z.boolean().optional(),
      fadeMs: NonNegativeNumberSchema.optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('actor.pose'),
      slot: SlotSchema,
      portraitId: NonEmptyIdentifierSchema.optional(),
      expr: NonEmptyIdentifierSchema.optional(),
      silhouette: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('actor.action'),
      slot: SlotSchema,
      action: z.enum(['move', 'jump', 'shake', 'zoom', 'exit']),
      x: z.number().optional(),
      y: z.number().optional(),
      fromX: z.number().optional(),
      fromY: z.number().optional(),
      alphaFrom: UnitIntervalSchema.optional(),
      alphaTo: UnitIntervalSchema.optional(),
      scale: z.number().gt(0).lte(10).optional(),
      times: NonNegativeNumberSchema.optional(),
      power: NonNegativeNumberSchema.optional(),
      random: NonNegativeNumberSchema.optional(),
      direction: z.enum(['left', 'right', 'up', 'down']).optional(),
      durationMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('actor.exit'),
      slot: SlotSchema,
      fadeMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('actor.focus'),
      slots: z.array(SlotSchema),
      dimOthers: z.boolean().optional(),
      durationMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('camera.shake'),
      amplitude: z.number().min(0).max(100),
      durationMs: NonNegativeNumberSchema,
      xStrength: z.number().optional(),
      yStrength: z.number().optional(),
      vibrato: NonNegativeNumberSchema.optional(),
      randomness: NonNegativeNumberSchema.optional(),
      fadeOut: z.boolean().optional(),
      block: z.boolean().optional(),
      stop: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('camera.zoom'),
      scale: z.number().gt(0).lte(10),
      durationMs: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('camera.effect'),
      effect: z.enum(['grayscale', 'colorinverse', 'chaos']),
      amount: UnitIntervalSchema,
      initAmount: z.number().optional(),
      durationMs: NonNegativeNumberSchema,
      keep: z.boolean().optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('camera.focusout'),
      target: z.enum(['bg', 'char', 'cg', 'cgitem']),
      id: NonEmptyIdentifierSchema.optional(),
      from: UnitIntervalSchema.optional(),
      to: UnitIntervalSchema,
      durationMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('screen.fade'),
      direction: z.enum(['in', 'out']),
      color: NonEmptyIdentifierSchema.optional(),
      durationMs: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('screen.flash'),
      color: NonEmptyIdentifierSchema,
      durationMs: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('screen.blocker'),
      r: UnitIntervalSchema,
      g: UnitIntervalSchema,
      b: UnitIntervalSchema,
      a: UnitIntervalSchema,
      rFrom: UnitIntervalSchema.optional(),
      gFrom: UnitIntervalSchema.optional(),
      bFrom: UnitIntervalSchema.optional(),
      aFrom: UnitIntervalSchema.optional(),
      durationMs: NonNegativeNumberSchema,
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('screen.curtain'),
      direction: z.number().int().min(-1).max(7),
      fillFrom: UnitIntervalSchema.optional(),
      fillTo: UnitIntervalSchema.optional(),
      alpha: UnitIntervalSchema.optional(),
      alphaFrom: UnitIntervalSchema.optional(),
      fadeMs: NonNegativeNumberSchema,
      grad: z.boolean().optional(),
      delayMs: NonNegativeNumberSchema.optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('text.say'),
      speaker: NonEmptyIdentifierSchema,
      text: NonEmptyStringSchema,
      expr: NonEmptyIdentifierSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('text.narrate'),
      text: NonEmptyStringSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('text.multiline'),
      speaker: NonEmptyIdentifierSchema.optional(),
      text: NonEmptyStringSchema,
      end: z.boolean(),
      delayMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('text.subtitle'),
      text: NonEmptyStringSchema.nullable(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().positive().optional(),
      size: z.number().positive().optional(),
      alignment: z.enum(['left', 'center', 'right']).optional(),
      delayMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('text.sticker'),
      id: NonEmptyIdentifierSchema,
      text: NonEmptyStringSchema.nullable(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().positive().optional(),
      size: z.number().positive().optional(),
      alignment: z.enum(['left', 'center', 'right']).optional(),
      color: NonEmptyIdentifierSchema.optional(),
      alphaFrom: UnitIntervalSchema.optional(),
      alphaTo: UnitIntervalSchema.optional(),
      delayMs: NonNegativeNumberSchema.optional(),
      durationMs: NonNegativeNumberSchema.optional(),
      multi: z.boolean().optional(),
      hideLog: z.boolean().optional(),
      block: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('text.stickerClear'),
    })
    .strict(),
  z
    .object({
      op: z.literal('text.anim'),
      id: NonEmptyIdentifierSchema.optional(),
      text: NonEmptyStringSchema.nullable(),
      x: z.number().optional(),
      y: z.number().optional(),
      style: NonEmptyIdentifierSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('ui.dialog'),
      variant: z.enum(['normal', 'comm', 'banner']),
      visible: z.boolean(),
      head: NonEmptyIdentifierSchema.optional(),
      style: NonEmptyIdentifierSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('ui.popup'),
      head: NonEmptyIdentifierSchema.optional(),
      text: NonEmptyStringSchema,
      x: z.number().optional(),
      y: z.number().optional(),
      style: NonEmptyIdentifierSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('ui.location'),
      title: NonEmptyStringSchema.nullable(),
      subtitle: NonEmptyStringSchema.optional(),
      durationMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('audio.bgm'),
      key: NonEmptyIdentifierSchema,
      fadeMs: NonNegativeNumberSchema.optional(),
      intro: NonEmptyIdentifierSchema.optional(),
      volume: UnitIntervalSchema.optional(),
      delayMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('audio.bgmVolume'),
      volume: UnitIntervalSchema,
      fadeMs: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('audio.stopBgm'),
      fadeMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('audio.sfx'),
      key: NonEmptyIdentifierSchema,
      channel: NonEmptyIdentifierSchema.optional(),
      volume: UnitIntervalSchema.optional(),
      loop: z.boolean().optional(),
      delayMs: NonNegativeNumberSchema.optional(),
      durationMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('audio.stopSfx'),
      channel: NonEmptyIdentifierSchema.optional(),
      fadeMs: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('audio.sfxVolume'),
      channel: NonEmptyIdentifierSchema.optional(),
      volume: UnitIntervalSchema,
      fadeMs: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('ctrl.delay'),
      ms: NonNegativeNumberSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('ctrl.block'),
      until: z.enum(['click', 'timer']),
      ms: NonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('flow.decision'),
      options: z.array(NonEmptyStringSchema).min(1),
      values: z.array(NonEmptyStringSchema).min(1),
    })
    .strict(),
  z
    .object({
      op: z.literal('flow.predicate'),
      references: z.array(NonEmptyStringSchema).nullable(),
    })
    .strict(),
  z
    .object({
      op: z.literal('flow.theater'),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      op: z.literal('flow.label'),
      id: NonEmptyIdentifierSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('flow.warp'),
      target: NonEmptyIdentifierSchema,
    })
    .strict(),
]);

export type StageOp = z.infer<typeof StageOpSchema>;

export const StageScriptSchema = z
  .object({
    irVersion: z.literal(1),
    source: z.enum(['dsl', 'annotations']),
    ops: z.array(StageOpSchema),
  })
  .strict();

export interface StageScript {
  readonly irVersion: 1;
  readonly source: 'dsl' | 'annotations';
  readonly ops: readonly StageOp[];
}

/** 与 zod 解耦的可序列化校验问题，便于测试与日志。 */
export interface IrIssue {
  readonly path: readonly (string | number)[];
  readonly code: string;
  readonly message: string;
}

export class IrValidationError extends Error {
  readonly issues: readonly IrIssue[];

  constructor(issues: readonly IrIssue[]) {
    const first = issues[0];
    const detail =
      first === undefined
        ? ''
        : `（首个：${first.path.map(String).join('.') || '<root>'} ${first.message}）`;
    super(`IR 校验失败：共 ${issues.length} 处问题${detail}`);
    this.name = 'IrValidationError';
    this.issues = issues;
  }
}

function toIssues(error: z.ZodError): IrIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((segment) => (typeof segment === 'number' ? segment : String(segment))),
    code: issue.code,
    message: issue.message,
  }));
}

/** 校验任意输入；失败抛 `IrValidationError`（携带全部 issues）。 */
export function parseStageScript(input: unknown): StageScript {
  const result = StageScriptSchema.safeParse(input);
  if (!result.success) {
    throw new IrValidationError(toIssues(result.error));
  }
  return result.data;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = sortKeysDeep(entry);
      }
    }
    return sorted;
  }
  return value;
}

/** 确定性序列化：对象键递归排序、数组保序、无多余空白。 */
export function serializeStageScript(script: StageScript): string {
  return JSON.stringify(sortKeysDeep(script));
}
