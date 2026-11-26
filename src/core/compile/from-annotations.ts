/**
 * 旁路 JSONL 标注 → 演出 IR 的确定性编译器。
 * 动态白名单拦幻觉资源；13 核心情绪本地查表 + 确定性回退；单行非法隔离；绝不抛异常。
 */

import type { SliceAnnotation } from '../../types/domain';
import { parseAnnotationJsonl } from '../annotation/jsonl';
import { CORE_EMOTION_NAMES, type CoreEmotion } from '../data/catalogs';
import { parseStageScript, type StageOp, StageOpSchema, type StageScript } from '../ir/schema';

export interface AllowedAssets {
  backgrounds: readonly string[];
  portraits: readonly string[];
  bgms: readonly string[];
}

export interface EmotionMap {
  readonly [portraitId: string]: Readonly<Record<string, string>>;
}

export interface CompileAnnotationsInput {
  jsonl: string;
  allowedAssets: AllowedAssets;
  emotionMap?: EmotionMap;
  /** 可选角色引用解析器：把「角色名」「角色名#状态」或大小写不敏感 packId 解析为规范 portraitId。 */
  resolvePortrait?: (rawRef: string) => string | null;
  /**
   * 为 true 时（导演管线解耦模式）：某角色包尚未完成 face_emotions 打标，
   * 仅记结构化 info 并静默回退标准基准立绘，不计入 degraded 也不产生污染性 warning。
   */
  silentMissingEmotionMap?: boolean;
  startSlice?: number;
}

export interface SliceOpRange {
  start: number;
  end: number;
}

export interface CompileAnnotationsResult {
  script: StageScript;
  sliceToOpRange: Record<number, SliceOpRange>;
  warnings: string[];
  infos: string[];
  repairHint: string | null;
  stats: { lines: number; accepted: number; rejected: number; degraded: number };
}

export const EMOTION_NAMES = CORE_EMOTION_NAMES;

const EMOTIONS: ReadonlySet<string> = new Set(EMOTION_NAMES);

/**
 * 13 核心情绪的确定性近邻回退链（命中即停，终态收口至「平静」）。
 * 用于立绘缺少某细分表情时给出稳定、可复现的近似差分。
 */
export const EMOTION_FALLBACK_CHAINS: Readonly<Record<CoreEmotion, readonly CoreEmotion[]>> = {
  微笑: ['平静'],
  开心: ['微笑', '平静'],
  害羞: ['微笑', '平静'],
  平静: [],
  沉思: ['严肃', '平静'],
  疑惑: ['沉思', '平静'],
  严肃: ['沉思', '平静'],
  生气: ['严肃', '平静'],
  惊讶: ['疑惑', '平静'],
  担忧: ['沉思', '严肃', '平静'],
  无奈: ['沉思', '担忧', '平静'],
  悲伤: ['担忧', '无奈', '平静'],
  痛苦: ['悲伤', '担忧', '严肃', '平静'],
};

const STAGE_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'background',
  'bgm',
  'sfx',
  'speaker',
  'text',
  'actors',
  'focus',
  'cameraShake',
  'flash',
  'fade',
]);

interface CompileContext {
  ops: StageOp[];
  warnings: string[];
  infos: string[];
  degraded: number;
  backgrounds: ReadonlySet<string>;
  portraits: ReadonlySet<string>;
  bgms: ReadonlySet<string>;
  emotionMap: EmotionMap | undefined;
  resolvePortrait: ((rawRef: string) => string | null) | undefined;
  silentMissingEmotionMap: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return value.trim().length > 0 ? value : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toSlot(value: number | undefined): 0 | 1 | 2 | 3 | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return undefined;
}

function degrade(context: CompileContext, message: string): void {
  context.degraded += 1;
  context.warnings.push(message);
}

function pushOp(context: CompileContext, slice: number, op: StageOp): void {
  const result = StageOpSchema.safeParse(op);
  if (result.success) {
    context.ops.push(op);
    return;
  }
  const message = result.error.issues[0]?.message ?? '未知错误';
  degrade(context, `slice ${slice}：生成的 op 未通过 IR 校验（${message}）`);
}

function resolveEmotion(
  context: CompileContext,
  slice: number,
  portraitId: string,
  emotion: string,
): string | undefined {
  if (!EMOTIONS.has(emotion)) {
    degrade(context, `slice ${slice}：情绪 "${emotion}" 不在 13 核心情绪白名单，未设置 expr`);
    return undefined;
  }
  const core = emotion as CoreEmotion;
  const table = context.emotionMap?.[portraitId];
  const direct = table?.[core];
  if (direct !== undefined && direct.trim().length > 0) {
    return direct;
  }
  const hasTaggedEntries = table !== undefined && Object.keys(table).length > 0;
  if (hasTaggedEntries) {
    for (const fallback of EMOTION_FALLBACK_CHAINS[core]) {
      const candidate = table[fallback];
      if (candidate !== undefined && candidate.trim().length > 0) {
        const msg = `slice ${slice}：portraitId "${portraitId}" 的情绪 "${core}" 未命中，已确定性回退至 "${fallback}"`;
        if (context.silentMissingEmotionMap) {
          context.infos.push(msg);
        } else {
          degrade(context, msg);
        }
        return candidate;
      }
    }
  }
  if (context.silentMissingEmotionMap) {
    context.infos.push(
      `slice ${slice}：portraitId "${portraitId}" 尚未完成表情打标，已静默回退标准基准立绘（请求情绪：${core}）`,
    );
    return undefined;
  }
  degrade(
    context,
    `slice ${slice}：portraitId "${portraitId}" 的情绪 "${core}" 未命中情绪表，未设置 expr`,
  );
  return undefined;
}

function resolvePortraitId(context: CompileContext, slice: number, rawId: string): string | null {
  if (context.portraits.has(rawId)) {
    return rawId;
  }
  if (context.resolvePortrait !== undefined) {
    const resolved = context.resolvePortrait(rawId);
    if (resolved !== null && context.portraits.has(resolved)) {
      if (resolved !== rawId) {
        context.infos.push(`slice ${slice}：立绘引用 "${rawId}" 已解析为 "${resolved}"`);
      }
      return resolved;
    }
  }
  return null;
}

function resolveActorEmotion(
  context: CompileContext,
  slice: number,
  portraitId: string,
  item: Record<string, unknown>,
): string | undefined {
  const emotion = item.emotion;
  if (emotion === undefined) {
    return undefined;
  }
  if (typeof emotion !== 'string') {
    degrade(context, `slice ${slice}：情绪值非法（应为 13 核心情绪之一），未设置 expr`);
    return undefined;
  }
  return resolveEmotion(context, slice, portraitId, emotion);
}

function processBackground(context: CompileContext, slice: number, raw: unknown): void {
  const id = asNonEmptyString(raw);
  if (id === undefined) {
    degrade(context, `slice ${slice}：background 值非法，已丢弃`);
    return;
  }
  if (!context.backgrounds.has(id)) {
    degrade(context, `slice ${slice}：背景 id "${id}" 不在白名单，已丢弃`);
    return;
  }
  pushOp(context, slice, { op: 'stage.background', id });
}

function processBgm(context: CompileContext, slice: number, raw: unknown): void {
  const key = asNonEmptyString(raw);
  if (key === undefined) {
    degrade(context, `slice ${slice}：bgm 值非法，已丢弃`);
    return;
  }
  if (!context.bgms.has(key)) {
    degrade(context, `slice ${slice}：BGM id "${key}" 不在白名单，已丢弃`);
    return;
  }
  pushOp(context, slice, { op: 'audio.bgm', key });
}

function processSfx(context: CompileContext, slice: number, raw: unknown): void {
  const key = asNonEmptyString(raw);
  if (key === undefined) {
    degrade(context, `slice ${slice}：sfx 值非法，已丢弃`);
    return;
  }
  pushOp(context, slice, { op: 'audio.sfx', key });
}

function processText(
  context: CompileContext,
  slice: number,
  payload: Record<string, unknown>,
): void {
  const text = asNonEmptyString(payload.text);
  if (text === undefined) {
    degrade(context, `slice ${slice}：text 非法（应为非空字符串），已丢弃`);
    return;
  }
  const speaker = asNonEmptyString(payload.speaker);
  if (speaker === undefined) {
    if (payload.speaker !== undefined) {
      degrade(context, `slice ${slice}：speaker 非法，已按旁白处理`);
    }
    pushOp(context, slice, { op: 'text.narrate', text });
    return;
  }
  pushOp(context, slice, { op: 'text.say', speaker, text });
}

function processEnterActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
): void {
  const rawPortraitId = asNonEmptyString(item.portraitId);
  if (rawPortraitId === undefined) {
    degrade(context, `slice ${slice}：enter 缺少合法 portraitId，已丢弃该元素`);
    return;
  }
  const portraitId = resolvePortraitId(context, slice, rawPortraitId);
  if (portraitId === null) {
    degrade(context, `slice ${slice}：立绘 id "${rawPortraitId}" 不在白名单，已丢弃该元素`);
    return;
  }
  const expr = resolveActorEmotion(context, slice, portraitId, item);
  const op: StageOp =
    expr === undefined
      ? { op: 'actor.enter', slot, portraitId }
      : { op: 'actor.enter', slot, portraitId, expr };
  pushOp(context, slice, op);
}

function processPoseActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
): void {
  let portraitId: string | undefined;
  let portraitDropped = false;
  if (item.portraitId !== undefined) {
    const parsed = asNonEmptyString(item.portraitId);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：pose 的 portraitId 非法，已丢弃该值`);
      portraitDropped = true;
    } else {
      const resolved = resolvePortraitId(context, slice, parsed);
      if (resolved === null) {
        degrade(context, `slice ${slice}：立绘 id "${parsed}" 不在白名单，已丢弃该值`);
        portraitDropped = true;
      } else {
        portraitId = resolved;
      }
    }
  }

  let expr: string | undefined;
  // 立绘已降级时情绪必然无法查表；不重复计数。
  if (item.emotion !== undefined && !portraitDropped) {
    if (portraitId === undefined) {
      degrade(context, `slice ${slice}：pose 缺少 portraitId，无法解析情绪，未设置 expr`);
    } else {
      expr = resolveActorEmotion(context, slice, portraitId, item);
    }
  }

  const op: StageOp = {
    op: 'actor.pose',
    slot,
    ...(portraitId === undefined ? {} : { portraitId }),
    ...(expr === undefined ? {} : { expr }),
  };
  pushOp(context, slice, op);
}

function processExitActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
): void {
  let fadeMs: number | undefined;
  if (item.fadeMs !== undefined) {
    const parsed = asFiniteNumber(item.fadeMs);
    if (parsed === undefined || parsed < 0) {
      degrade(context, `slice ${slice}：exit.fadeMs 非法，已丢弃该值`);
    } else {
      fadeMs = parsed;
    }
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'actor.exit', slot } : { op: 'actor.exit', slot, fadeMs };
  pushOp(context, slice, op);
}

function processActor(context: CompileContext, slice: number, index: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：actors[${index}] 不是对象，已丢弃`);
    return;
  }
  const action = raw.action;
  if (action !== 'enter' && action !== 'pose' && action !== 'exit') {
    degrade(context, `slice ${slice}：actors[${index}].action 非法，已丢弃`);
    return;
  }
  const slot = toSlot(asFiniteNumber(raw.slot));
  if (slot === undefined) {
    degrade(context, `slice ${slice}：actors[${index}].slot 缺失或越界，已丢弃`);
    return;
  }
  if (action === 'enter') {
    processEnterActor(context, slice, raw, slot);
    return;
  }
  if (action === 'pose') {
    processPoseActor(context, slice, raw, slot);
    return;
  }
  processExitActor(context, slice, raw, slot);
}

function processActors(context: CompileContext, slice: number, raw: unknown): void {
  if (!Array.isArray(raw)) {
    degrade(context, `slice ${slice}：actors 不是数组，已丢弃`);
    return;
  }
  for (let index = 0; index < raw.length; index += 1) {
    processActor(context, slice, index, raw[index]);
  }
}

function processCameraShake(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：cameraShake 不是对象，已丢弃`);
    return;
  }
  const amplitude = asFiniteNumber(raw.amplitude);
  if (amplitude === undefined || amplitude < 0 || amplitude > 100) {
    degrade(context, `slice ${slice}：cameraShake.amplitude 非法（应为 0..100）`);
    return;
  }
  const durationMs = asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：cameraShake.durationMs 非法（必须为非负数）`);
    return;
  }
  pushOp(context, slice, { op: 'camera.shake', amplitude, durationMs });
}

function processFlash(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：flash 不是对象，已丢弃`);
    return;
  }
  let color = '#ffffff';
  if (raw.color !== undefined) {
    const parsed = asNonEmptyString(raw.color);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：flash.color 非法，已丢弃`);
      return;
    }
    color = parsed;
  }
  const durationMs = raw.durationMs === undefined ? 0 : asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：flash.durationMs 非法（必须为非负数）`);
    return;
  }
  pushOp(context, slice, { op: 'screen.flash', color, durationMs });
}

function processFade(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：fade 不是对象，已丢弃`);
    return;
  }
  let direction: 'in' | 'out' = 'out';
  if (raw.direction !== undefined) {
    if (raw.direction === 'in' || raw.direction === 'out') {
      direction = raw.direction;
    } else {
      degrade(context, `slice ${slice}：fade.direction 非法（应为 in/out）`);
      return;
    }
  }
  let color: string | undefined;
  if (raw.color !== undefined) {
    const parsed = asNonEmptyString(raw.color);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：fade.color 非法，已丢弃`);
      return;
    }
    color = parsed;
  }
  const durationMs = raw.durationMs === undefined ? 0 : asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：fade.durationMs 非法（必须为非负数）`);
    return;
  }
  const op: StageOp =
    color === undefined
      ? { op: 'screen.fade', direction, durationMs }
      : { op: 'screen.fade', direction, color, durationMs };
  pushOp(context, slice, op);
}

function processFocus(context: CompileContext, slice: number, raw: unknown): void {
  let slots: (0 | 1 | 2 | 3)[] | null = null;
  if (typeof raw === 'number') {
    const single = toSlot(asFiniteNumber(raw));
    slots = single === undefined ? null : [single];
  } else if (typeof raw === 'string') {
    const lowered = raw.trim().toLowerCase();
    if (lowered === 'l' || lowered === 'left') {
      slots = [0];
    } else if (lowered === 'm' || lowered === 'mid' || lowered === 'center') {
      slots = [1];
    } else if (lowered === 'r' || lowered === 'right') {
      slots = [2];
    } else if (lowered === 'all') {
      slots = [0, 1, 2];
    } else if (lowered === 'none') {
      slots = [];
    }
  } else if (Array.isArray(raw)) {
    const picked: (0 | 1 | 2 | 3)[] = [];
    for (const item of raw) {
      const slot = toSlot(asFiniteNumber(item));
      if (slot !== undefined && !picked.includes(slot)) {
        picked.push(slot);
      }
    }
    slots = picked;
  }
  if (slots === null) {
    degrade(context, `slice ${slice}：focus 值非法，已丢弃`);
    return;
  }
  pushOp(context, slice, { op: 'actor.focus', slots, dimOthers: true });
}

function processStagePayload(
  context: CompileContext,
  slice: number,
  payload: Record<string, unknown>,
): void {
  for (const key of Object.keys(payload)) {
    if (!STAGE_PAYLOAD_KEYS.has(key)) {
      context.warnings.push(`slice ${slice}：未知 payload 键 "${key}" 已忽略`);
    }
  }
  if (payload.background !== undefined) {
    processBackground(context, slice, payload.background);
  }
  if (payload.bgm !== undefined) {
    processBgm(context, slice, payload.bgm);
  }
  if (payload.sfx !== undefined) {
    processSfx(context, slice, payload.sfx);
  }
  if (payload.actors !== undefined) {
    processActors(context, slice, payload.actors);
  }
  if (payload.focus !== undefined) {
    processFocus(context, slice, payload.focus);
  }
  if (payload.cameraShake !== undefined) {
    processCameraShake(context, slice, payload.cameraShake);
  }
  if (payload.flash !== undefined) {
    processFlash(context, slice, payload.flash);
  }
  if (payload.fade !== undefined) {
    processFade(context, slice, payload.fade);
  }
  if (payload.text !== undefined) {
    processText(context, slice, payload);
  } else if (payload.speaker !== undefined) {
    context.warnings.push(`slice ${slice}：speaker 缺少 text，已忽略`);
  }
}

function processClear(context: CompileContext, slice: number): void {
  for (const slot of [0, 1, 2, 3] as const) {
    pushOp(context, slice, { op: 'actor.exit', slot });
  }
  pushOp(context, slice, { op: 'screen.fade', direction: 'out', durationMs: 0 });
}

function processAnnotation(annotation: SliceAnnotation, context: CompileContext): void {
  switch (annotation.op) {
    case 'stage.set':
    case 'stage.patch':
      processStagePayload(context, annotation.slice, annotation.payload);
      return;
    case 'stage.clear':
      processClear(context, annotation.slice);
      return;
    case 'meta.set':
      degrade(context, `slice ${annotation.slice}：meta.set 不产生 IR，已降级`);
      return;
  }
}

function sampleList(items: readonly string[]): string {
  const samples = items.slice(0, 3);
  return samples.length === 0 ? '（无可用项）' : samples.join('、');
}

function buildRepairHint(rejected: number, allowed: AllowedAssets): string {
  return (
    `未收到任何有效标注（${rejected} 行被拒绝）。` +
    '请只输出 JSONL：每行一个 JSON 对象，包含整数 slice 与 op。' +
    `背景样例：${sampleList(allowed.backgrounds)}；立绘样例：${sampleList(allowed.portraits)}。`
  );
}

/** 把旁路 JSONL 编译为 IR；同输入的序列化结果逐字节稳定。 */
export function compileFromAnnotations(input: CompileAnnotationsInput): CompileAnnotationsResult {
  const parsed = parseAnnotationJsonl(input.jsonl);
  const context: CompileContext = {
    ops: [],
    warnings: [...parsed.warnings],
    infos: [],
    degraded: 0,
    backgrounds: new Set(input.allowedAssets.backgrounds),
    portraits: new Set(input.allowedAssets.portraits),
    bgms: new Set(input.allowedAssets.bgms),
    emotionMap: input.emotionMap,
    resolvePortrait: input.resolvePortrait,
    silentMissingEmotionMap: input.silentMissingEmotionMap ?? false,
  };
  const sliceToOpRange: Record<number, SliceOpRange> = {};
  const offset = input.startSlice ?? 0;

  for (const annotation of parsed.accepted) {
    const start = context.ops.length;
    processAnnotation(annotation, context);
    const end = context.ops.length;
    if (end > start) {
      sliceToOpRange[annotation.slice + offset] = { start, end };
    }
  }

  const script = parseStageScript({
    irVersion: 1,
    source: 'annotations',
    ops: context.ops,
  });
  const repairHint =
    parsed.accepted.length === 0 && parsed.rejected.length > 0
      ? buildRepairHint(parsed.rejected.length, input.allowedAssets)
      : null;

  return {
    script,
    sliceToOpRange,
    warnings: context.warnings,
    infos: context.infos,
    repairHint,
    stats: {
      lines: parsed.accepted.length + parsed.rejected.length,
      accepted: parsed.accepted.length,
      rejected: parsed.rejected.length,
      degraded: context.degraded,
    },
  };
}
