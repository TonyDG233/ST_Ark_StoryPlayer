/**
 * 原版方括号 DSL → 演出 IR 的确定性编译器。
 * 纯函数；非法参数只丢弃该指令并记录带行号 warning，绝不向外抛异常。
 */

import {
  parseStageScript,
  type StageOp,
  type StageOpName,
  StageOpSchema,
  type StageScript,
} from '../ir/schema';
import { type DslCommand, type DslDialogue, parseAvgDsl } from '../story/parse-story';

export interface DslCompileStats {
  mappedCount: number;
  approxCount: number;
  unmappedCount: number;
  unmappedOps: string[];
}

export interface DslCompileResult {
  script: StageScript;
  stats: DslCompileStats;
  warnings: string[];
}

type DslArgs = Record<string, string | number | boolean>;

type MapOutcome =
  | { kind: 'op'; op: StageOp; mapped: 'mapped' | 'approx' }
  | { kind: 'ops'; ops: StageOp[]; mapped: 'mapped' | 'approx' }
  | { kind: 'none' }
  | { kind: 'unmapped'; name: string }
  | { kind: 'invalid'; reason: string };

interface CompileContext {
  speaker: string | null;
}

export interface DslCommandMapping {
  /** 原版 DSL 的语义原语名；同一原语的别名共享同一个值。 */
  readonly primitive: string;
  /** 对应 IR op；`null` 表示暂无原语（按未映射统计）。 */
  readonly ir: StageOpName | null;
  readonly quality: 'exact' | 'approx' | 'unsupported';
}

/**
 * 原版 DSL 命令 → 舞台原语的显式映射表，键为解析器折叠后的小写名称。
 * `ir` 只引用 IR 中真实存在的 17 个 op，不臆造新原语；
 * `name` 是上下文指令（不产 op），在查表前先消费。
 */
export const DSL_COMMAND_MAP: Record<string, DslCommandMapping> = {
  background: { primitive: 'background', ir: 'stage.background', quality: 'exact' },
  character: { primitive: 'character-enter', ir: 'actor.enter', quality: 'exact' },
  char: { primitive: 'character-enter', ir: 'actor.enter', quality: 'exact' },
  charslot: { primitive: 'character-slot', ir: 'actor.enter', quality: 'exact' },
  characteraction: { primitive: 'character-pose', ir: 'actor.pose', quality: 'exact' },
  characterexit: { primitive: 'character-exit', ir: 'actor.exit', quality: 'exact' },
  exit: { primitive: 'character-exit', ir: 'actor.exit', quality: 'exact' },
  dialog: { primitive: 'dialog-box', ir: 'ui.dialog', quality: 'exact' },
  text: { primitive: 'dialogue-line', ir: 'text.say', quality: 'exact' },
  delay: { primitive: 'delay-timer', ir: 'ctrl.delay', quality: 'exact' },
  block: { primitive: 'block', ir: 'ctrl.block', quality: 'exact' },
  camerashake: { primitive: 'camera-shake', ir: 'camera.shake', quality: 'exact' },
  camerazoom: { primitive: 'camera-zoom', ir: 'camera.zoom', quality: 'exact' },
  playmusic: { primitive: 'bgm-play', ir: 'audio.bgm', quality: 'exact' },
  stopmusic: { primitive: 'bgm-stop', ir: 'audio.stopBgm', quality: 'exact' },
  playsound: { primitive: 'sfx-play', ir: 'audio.sfx', quality: 'exact' },
  blackstart: { primitive: 'screen-fade', ir: 'screen.fade', quality: 'approx' },
  blackend: { primitive: 'screen-fade', ir: 'screen.fade', quality: 'approx' },
  flash: { primitive: 'screen-flash', ir: 'screen.flash', quality: 'approx' },
  focus: { primitive: 'actor-focus', ir: 'actor.focus', quality: 'exact' },
  focusout: { primitive: 'actor-focus', ir: 'actor.focus', quality: 'approx' },
  name: { primitive: 'speaker-context', ir: null, quality: 'unsupported' },
  image: { primitive: 'cg-image', ir: null, quality: 'unsupported' },
  video: { primitive: 'video', ir: null, quality: 'unsupported' },
  curtain: { primitive: 'curtain', ir: null, quality: 'unsupported' },
  effect: { primitive: 'effect', ir: null, quality: 'unsupported' },
  bgeffect: { primitive: 'background-effect', ir: null, quality: 'unsupported' },
  subtitle: { primitive: 'subtitle', ir: null, quality: 'unsupported' },
  sticker: { primitive: 'sticker', ir: null, quality: 'unsupported' },
  multiline: { primitive: 'multiline-text', ir: null, quality: 'unsupported' },
  theater: { primitive: 'theater-mode', ir: null, quality: 'unsupported' },
  cgitem: { primitive: 'cg-item', ir: null, quality: 'unsupported' },
  cutin: { primitive: 'cutin', ir: null, quality: 'unsupported' },
  decision: { primitive: 'decision', ir: null, quality: 'unsupported' },
  actorfocus: { primitive: 'actor-focus-select', ir: null, quality: 'unsupported' },
  screenfade: { primitive: 'screen-fade-param', ir: null, quality: 'unsupported' },
  screenflash: { primitive: 'screen-flash-param', ir: null, quality: 'unsupported' },
  uidialog: { primitive: 'ui-dialog-advanced', ir: null, quality: 'unsupported' },
  musicvolume: { primitive: 'bgm-volume', ir: null, quality: 'unsupported' },
  soundvolume: { primitive: 'sfx-volume', ir: null, quality: 'unsupported' },
  bgm: { primitive: 'bgm-legacy', ir: null, quality: 'unsupported' },
  sfx: { primitive: 'sfx-legacy', ir: null, quality: 'unsupported' },
  wait: { primitive: 'wait-timer', ir: null, quality: 'unsupported' },
  click: { primitive: 'click-gate', ir: null, quality: 'unsupported' },
  jump: { primitive: 'jump', ir: null, quality: 'unsupported' },
  setvar: { primitive: 'var-set', ir: null, quality: 'unsupported' },
  if: { primitive: 'branch-if', ir: null, quality: 'unsupported' },
  goto: { primitive: 'branch-goto', ir: null, quality: 'unsupported' },
  end: { primitive: 'story-end', ir: null, quality: 'unsupported' },
};

function lowerArgs(args: DslArgs): DslArgs {
  const lowered: DslArgs = {};
  for (const [key, value] of Object.entries(args)) {
    lowered[key.toLowerCase()] = value;
  }
  return lowered;
}

function pickArg(args: DslArgs, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (Object.hasOwn(args, key)) {
      return args[key];
    }
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return value.trim().length > 0 ? value : undefined;
}

function firstString(args: DslArgs, keys: readonly string[]): string | undefined {
  return asNonEmptyString(pickArg(args, keys));
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return undefined;
}

function toSlot(value: number | undefined): 0 | 1 | 2 | 3 | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return undefined;
}

const SLOT_LETTERS: Readonly<Record<string, 0 | 1 | 2 | 3>> = {
  l: 0,
  m: 1,
  r: 2,
  c: 3,
};

/** 站位标记：l/m/r/c 或 0..3；非法返回 undefined。 */
function slotFromToken(raw: unknown): 0 | 1 | 2 | 3 | undefined {
  if (typeof raw === 'string') {
    const letter = SLOT_LETTERS[raw.trim().toLowerCase()];
    if (letter !== undefined) {
      return letter;
    }
  }
  return toSlot(asFiniteNumber(raw));
}

interface Placement {
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
}

function parsePair(raw: unknown): { x: number; y: number } | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const parts = raw.split(',');
  if (parts.length !== 2) {
    return undefined;
  }
  const x = asFiniteNumber(parts[0]);
  const y = asFiniteNumber(parts[1]);
  if (x === undefined || y === undefined) {
    return undefined;
  }
  return { x, y };
}

/** 位置参数：posto 优先于 posfrom；xpos/ypos 覆盖单轴；scale/power 要求 >0。 */
function readPlacement(args: DslArgs): Placement | 'invalid' {
  let x: number | undefined;
  let y: number | undefined;
  const posto = pickArg(args, ['posto']);
  const posfrom = pickArg(args, ['posfrom']);
  const rawPair = posto !== undefined ? posto : posfrom;
  if (rawPair !== undefined) {
    const pair = parsePair(rawPair);
    if (pair === undefined) {
      return 'invalid';
    }
    x = pair.x;
    y = pair.y;
  }

  const rawX = pickArg(args, ['xpos']);
  if (rawX !== undefined) {
    const parsed = asFiniteNumber(rawX);
    if (parsed === undefined) {
      return 'invalid';
    }
    x = parsed;
  }
  const rawY = pickArg(args, ['ypos']);
  if (rawY !== undefined) {
    const parsed = asFiniteNumber(rawY);
    if (parsed === undefined) {
      return 'invalid';
    }
    y = parsed;
  }

  const rawScale = pickArg(args, ['scale', 'power']);
  let scale: number | undefined;
  if (rawScale !== undefined) {
    const parsed = asFiniteNumber(rawScale);
    if (parsed === undefined || parsed <= 0) {
      return 'invalid';
    }
    scale = parsed;
  }

  return {
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(scale === undefined ? {} : { scale }),
  };
}

function makeEnter(
  slot: 0 | 1 | 2 | 3,
  portraitId: string,
  expr: string | undefined,
  placement: Placement,
): StageOp {
  return {
    op: 'actor.enter',
    slot,
    portraitId,
    ...(expr === undefined ? {} : { expr }),
    ...(placement.x === undefined ? {} : { x: placement.x }),
    ...(placement.y === undefined ? {} : { y: placement.y }),
    ...(placement.scale === undefined ? {} : { scale: placement.scale }),
  };
}

/** 缺省返回 undefined；出现但非法返回 'invalid'。 */
function optionalNonNegative(raw: unknown): number | 'invalid' | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = asFiniteNumber(raw);
  if (value === undefined || value < 0) {
    return 'invalid';
  }
  return value;
}

function requiredNonNegative(raw: unknown): number | 'invalid' {
  const value = optionalNonNegative(raw);
  return value === undefined ? 0 : value;
}

function mapBackground(cmd: DslCommand, args: DslArgs): MapOutcome {
  const id = firstString(args, ['id', 'background', 'name', 'bg', 'image']) ?? cmd.positional[0];
  if (id === undefined) {
    return { kind: 'invalid', reason: 'background 缺少 id' };
  }
  const fadeMs = optionalNonNegative(pickArg(args, ['fadems']));
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'background.fadeMs 非法（必须为非负数）' };
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'stage.background', id } : { op: 'stage.background', id, fadeMs };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapCharacter(cmd: DslCommand, args: DslArgs): MapOutcome {
  const portraitId =
    firstString(args, ['portraitid', 'portrait', 'name', 'id']) ?? cmd.positional[0];
  if (portraitId === undefined) {
    return { kind: 'invalid', reason: 'character 缺少 portraitId' };
  }
  const rawExpr = pickArg(args, ['expr']);
  if (rawExpr !== undefined && asNonEmptyString(rawExpr) === undefined) {
    return { kind: 'invalid', reason: 'character.expr 非法（应为非空字符串）' };
  }
  const expr = asNonEmptyString(rawExpr);
  const placement = readPlacement(args);
  if (placement === 'invalid') {
    return { kind: 'invalid', reason: 'character 位置/缩放参数非法' };
  }

  const rawFocus = pickArg(args, ['focus']);
  let focusOp: StageOp | null = null;
  if (rawFocus !== undefined) {
    const focusValue = asFiniteNumber(rawFocus);
    const focusSlot =
      focusValue === 1 ? 0 : focusValue === 2 ? 2 : focusValue === 3 ? 1 : undefined;
    if (focusValue === -1) {
      focusOp = { op: 'actor.focus', slots: [], dimOthers: true };
    } else if (focusSlot !== undefined) {
      focusOp = { op: 'actor.focus', slots: [focusSlot], dimOthers: true };
    } else {
      return { kind: 'invalid', reason: 'character.focus 非法（应为 1/2/3/-1）' };
    }
  }

  const name2 = firstString(args, ['name2']);
  if (name2 !== undefined) {
    const ops: StageOp[] = [
      makeEnter(0, portraitId, expr, placement),
      makeEnter(2, name2, expr, placement),
    ];
    if (focusOp !== null) {
      ops.push(focusOp);
    }
    return { kind: 'ops', ops, mapped: 'mapped' };
  }

  const rawSlot = pickArg(args, ['slot']);
  let slot: 0 | 1 | 2 | 3;
  if (rawSlot === undefined) {
    slot = 1;
  } else {
    const resolved = slotFromToken(rawSlot);
    if (resolved === undefined) {
      return { kind: 'invalid', reason: 'character.slot 越界（应为 0..3 或 l/m/r）' };
    }
    slot = resolved;
  }
  const enter = makeEnter(slot, portraitId, expr, placement);
  if (focusOp !== null) {
    return { kind: 'ops', ops: [enter, focusOp], mapped: 'mapped' };
  }
  return { kind: 'op', op: enter, mapped: 'mapped' };
}

function mapCharSlot(cmd: DslCommand, args: DslArgs): MapOutcome {
  const name = firstString(args, ['name']) ?? cmd.positional[0];
  const name2 = firstString(args, ['name2']);
  const placement = readPlacement(args);
  if (placement === 'invalid') {
    return { kind: 'invalid', reason: 'charslot 位置/缩放参数非法' };
  }

  if (name === undefined && name2 === undefined) {
    return {
      kind: 'ops',
      ops: [0, 1, 2, 3].map((slot) => ({ op: 'actor.exit', slot }) as StageOp),
      mapped: 'mapped',
    };
  }
  if (name !== undefined && name2 !== undefined) {
    return {
      kind: 'ops',
      ops: [makeEnter(0, name, undefined, placement), makeEnter(2, name2, undefined, placement)],
      mapped: 'mapped',
    };
  }

  const rawSlot = pickArg(args, ['slot']);
  let slot: 0 | 1 | 2 | 3;
  if (rawSlot === undefined) {
    slot = name === undefined ? 2 : 1;
  } else {
    const resolved = slotFromToken(rawSlot);
    if (resolved === undefined) {
      return { kind: 'invalid', reason: 'charslot.slot 越界（应为 0..3 或 l/m/r）' };
    }
    slot = resolved;
  }
  const portraitId = name ?? name2;
  if (portraitId === undefined) {
    return { kind: 'invalid', reason: 'charslot 缺少 name' };
  }
  return { kind: 'op', op: makeEnter(slot, portraitId, undefined, placement), mapped: 'mapped' };
}

function mapCharacterAction(args: DslArgs): MapOutcome {
  const slot = toSlot(asFiniteNumber(pickArg(args, ['slot'])));
  if (slot === undefined) {
    return { kind: 'invalid', reason: 'characterAction.slot 缺失或越界（应为 0..3）' };
  }
  const rawPortrait = pickArg(args, ['portraitid', 'portrait']);
  if (rawPortrait !== undefined && asNonEmptyString(rawPortrait) === undefined) {
    return { kind: 'invalid', reason: 'characterAction.portraitId 非法' };
  }
  const rawExpr = pickArg(args, ['expr']);
  if (rawExpr !== undefined && asNonEmptyString(rawExpr) === undefined) {
    return { kind: 'invalid', reason: 'characterAction.expr 非法' };
  }
  const portraitId = asNonEmptyString(rawPortrait);
  const expr = asNonEmptyString(rawExpr);
  const op: StageOp = {
    op: 'actor.pose',
    slot,
    ...(portraitId === undefined ? {} : { portraitId }),
    ...(expr === undefined ? {} : { expr }),
  };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapExit(args: DslArgs): MapOutcome {
  const slot = toSlot(asFiniteNumber(pickArg(args, ['slot'])));
  if (slot === undefined) {
    return { kind: 'invalid', reason: 'exit.slot 缺失或越界（应为 0..3）' };
  }
  const fadeMs = optionalNonNegative(pickArg(args, ['fadems']));
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'exit.fadeMs 非法（必须为非负数）' };
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'actor.exit', slot } : { op: 'actor.exit', slot, fadeMs };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapDialog(args: DslArgs): MapOutcome {
  const rawVariant = pickArg(args, ['variant']);
  let variant: 'normal' | 'comm' | 'banner' = 'normal';
  if (rawVariant !== undefined) {
    if (rawVariant === 'normal' || rawVariant === 'comm' || rawVariant === 'banner') {
      variant = rawVariant;
    } else {
      return { kind: 'invalid', reason: 'dialog.variant 非法（应为 normal/comm/banner）' };
    }
  }
  const rawVisible = pickArg(args, ['visible']);
  let visible = true;
  if (rawVisible !== undefined) {
    const resolved = asBoolean(rawVisible);
    if (resolved === undefined) {
      return { kind: 'invalid', reason: 'dialog.visible 非法（应为布尔值）' };
    }
    visible = resolved;
  }
  return { kind: 'op', op: { op: 'ui.dialog', variant, visible }, mapped: 'mapped' };
}

function mapText(cmd: DslCommand, args: DslArgs, context: CompileContext): MapOutcome {
  const text =
    firstString(args, ['text', 'content']) ?? (cmd.positional.join(' ').trim() || undefined);
  if (text === undefined) {
    return { kind: 'invalid', reason: 'text 缺少正文' };
  }
  if (context.speaker === null) {
    return { kind: 'op', op: { op: 'text.narrate', text }, mapped: 'mapped' };
  }
  return {
    kind: 'op',
    op: { op: 'text.say', speaker: context.speaker, text },
    mapped: 'mapped',
  };
}

function mapDelay(args: DslArgs): MapOutcome {
  const ms = requiredNonNegative(pickArg(args, ['ms', 'duration', 'durationms', 'time']));
  if (ms === 'invalid') {
    return { kind: 'invalid', reason: 'delay.ms 非法（必须为非负数）' };
  }
  return { kind: 'op', op: { op: 'ctrl.delay', ms }, mapped: 'mapped' };
}

function mapBlock(args: DslArgs): MapOutcome {
  const rawUntil = pickArg(args, ['until']);
  let until: 'click' | 'timer' = 'click';
  if (rawUntil !== undefined) {
    if (rawUntil === 'click' || rawUntil === 'timer') {
      until = rawUntil;
    } else {
      return { kind: 'invalid', reason: 'block.until 非法（应为 click/timer）' };
    }
  }
  const ms = optionalNonNegative(pickArg(args, ['ms', 'duration']));
  if (ms === 'invalid') {
    return { kind: 'invalid', reason: 'block.ms 非法（必须为非负数）' };
  }
  const op: StageOp =
    ms === undefined ? { op: 'ctrl.block', until } : { op: 'ctrl.block', until, ms };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapCameraShake(args: DslArgs): MapOutcome {
  const amplitude = requiredNonNegative(pickArg(args, ['amplitude', 'amount']));
  const durationMs = requiredNonNegative(pickArg(args, ['durationms', 'duration']));
  if (amplitude === 'invalid' || amplitude > 100) {
    return { kind: 'invalid', reason: 'cameraShake.amplitude 非法（应为 0..100）' };
  }
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'cameraShake.durationMs 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: { op: 'camera.shake', amplitude, durationMs },
    mapped: 'mapped',
  };
}

function mapCameraZoom(args: DslArgs): MapOutcome {
  const rawScale = pickArg(args, ['scale', 'zoom']);
  const scale = rawScale === undefined ? 1 : asFiniteNumber(rawScale);
  if (scale === undefined || scale <= 0 || scale > 10) {
    return { kind: 'invalid', reason: 'cameraZoom.scale 非法（应为 (0,10]）' };
  }
  const durationMs = requiredNonNegative(pickArg(args, ['durationms', 'duration']));
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'cameraZoom.durationMs 非法（必须为非负数）' };
  }
  return { kind: 'op', op: { op: 'camera.zoom', scale, durationMs }, mapped: 'mapped' };
}

function mapPlayMusic(cmd: DslCommand, args: DslArgs): MapOutcome {
  const key = firstString(args, ['key', 'id', 'name', 'music']) ?? cmd.positional[0];
  if (key === undefined) {
    return { kind: 'invalid', reason: 'playMusic 缺少 key' };
  }
  const fadeMs = optionalNonNegative(pickArg(args, ['fadems']));
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'playMusic.fadeMs 非法（必须为非负数）' };
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'audio.bgm', key } : { op: 'audio.bgm', key, fadeMs };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapStopMusic(args: DslArgs): MapOutcome {
  const fadeMs = optionalNonNegative(pickArg(args, ['fadems']));
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'stopMusic.fadeMs 非法（必须为非负数）' };
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'audio.stopBgm' } : { op: 'audio.stopBgm', fadeMs };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapPlaySound(cmd: DslCommand, args: DslArgs): MapOutcome {
  const key = firstString(args, ['key', 'id', 'name', 'sound']) ?? cmd.positional[0];
  if (key === undefined) {
    return { kind: 'invalid', reason: 'playSound 缺少 key' };
  }
  return { kind: 'op', op: { op: 'audio.sfx', key }, mapped: 'mapped' };
}

function mapFlash(args: DslArgs): MapOutcome {
  const rawColor = pickArg(args, ['color']);
  if (rawColor !== undefined && asNonEmptyString(rawColor) === undefined) {
    return { kind: 'invalid', reason: 'flash.color 非法' };
  }
  const color = asNonEmptyString(rawColor) ?? '#ffffff';
  const durationMs = requiredNonNegative(pickArg(args, ['durationms', 'duration']));
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'flash.durationMs 非法（必须为非负数）' };
  }
  return { kind: 'op', op: { op: 'screen.flash', color, durationMs }, mapped: 'mapped' };
}

function mapBlack(direction: 'in' | 'out'): MapOutcome {
  return {
    kind: 'op',
    op: { op: 'screen.fade', direction, color: '#000000', durationMs: 0 },
    mapped: 'mapped',
  };
}

function mapFocus(cmd: DslCommand, args: DslArgs): MapOutcome {
  const raw = pickArg(args, ['focus', 'slot', 'target']) ?? cmd.positional[0];
  if (raw === undefined) {
    return { kind: 'invalid', reason: 'focus 缺少目标（l/m/r/n）' };
  }
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'n') {
    return { kind: 'op', op: { op: 'actor.focus', slots: [], dimOthers: false }, mapped: 'mapped' };
  }
  const slot = slotFromToken(raw);
  if (slot === undefined) {
    return { kind: 'invalid', reason: 'focus 目标非法（应为 l/m/r/n 或 0..3）' };
  }
  return {
    kind: 'op',
    op: { op: 'actor.focus', slots: [slot], dimOthers: true },
    mapped: 'mapped',
  };
}

function mapFocusOut(): MapOutcome {
  return { kind: 'op', op: { op: 'actor.focus', slots: [], dimOthers: true }, mapped: 'mapped' };
}

type OpBuilder = (cmd: DslCommand, args: DslArgs, context: CompileContext) => MapOutcome;

/** IR op → 参数构造器；`quality` 由映射表统一决定，这里只负责把参数收窄。 */
const OP_BUILDERS: Partial<Record<StageOpName, OpBuilder>> = {
  'stage.background': (cmd, args) => mapBackground(cmd, args),
  'actor.enter': (cmd, args) => mapCharacter(cmd, args),
  'actor.pose': (_cmd, args) => mapCharacterAction(args),
  'actor.exit': (_cmd, args) => mapExit(args),
  'actor.focus': (cmd, args) => (cmd.name === 'focus' ? mapFocus(cmd, args) : mapFocusOut()),
  'camera.shake': (_cmd, args) => mapCameraShake(args),
  'camera.zoom': (_cmd, args) => mapCameraZoom(args),
  'screen.fade': (cmd) => mapBlack(cmd.name === 'blackstart' ? 'out' : 'in'),
  'screen.flash': (_cmd, args) => mapFlash(args),
  'text.say': (cmd, args, context) => mapText(cmd, args, context),
  'ui.dialog': (_cmd, args) => mapDialog(args),
  'audio.bgm': (cmd, args) => mapPlayMusic(cmd, args),
  'audio.stopBgm': (_cmd, args) => mapStopMusic(args),
  'audio.sfx': (cmd, args) => mapPlaySound(cmd, args),
  'ctrl.delay': (_cmd, args) => mapDelay(args),
  'ctrl.block': (_cmd, args) => mapBlock(args),
};

function mapCommand(cmd: DslCommand, context: CompileContext): MapOutcome {
  const args = lowerArgs(cmd.args);
  if (cmd.name === 'name') {
    const speaker = firstString(args, ['name', 'nameage']) ?? cmd.positional[0];
    if (speaker === undefined) {
      return { kind: 'invalid', reason: 'name 缺少说话人' };
    }
    context.speaker = speaker;
    return { kind: 'none' };
  }
  if (cmd.name === 'charslot') {
    return mapCharSlot(cmd, args);
  }
  const mapping = DSL_COMMAND_MAP[cmd.name];
  if (mapping === undefined || mapping.ir === null) {
    return { kind: 'unmapped', name: cmd.name };
  }
  const builder = OP_BUILDERS[mapping.ir];
  if (builder === undefined) {
    return { kind: 'unmapped', name: cmd.name };
  }
  const outcome = builder(cmd, args, context);
  if (outcome.kind === 'op' && mapping.quality === 'approx') {
    return { ...outcome, mapped: 'approx' };
  }
  return outcome;
}

function validateOp(op: StageOp, line: number, warnings: string[]): boolean {
  const result = StageOpSchema.safeParse(op);
  if (result.success) {
    return true;
  }
  const message = result.error.issues[0]?.message ?? '未知错误';
  warnings.push(`第${line}行：生成的 op 未通过 IR 校验（${message}）`);
  return false;
}

/** 把原版 DSL 编译为 IR；同文本的序列化结果逐字节稳定。 */
export function compileFromDsl(text: string): DslCompileResult {
  const parsed = parseAvgDsl(text);
  const warnings: string[] = [...parsed.warnings];
  const ops: StageOp[] = [];
  const stats: DslCompileStats = {
    mappedCount: 0,
    approxCount: 0,
    unmappedCount: 0,
    unmappedOps: [],
  };
  const seenUnmapped = new Set<string>();
  const context: CompileContext = { speaker: null };

  /**
   * 原版 `[name="阿米娅"]对白正文` 的正文落在 parsed.dialogue 而不是 commands。
   * 按行号把命令与对白合并处理，保证「先切背景/立绘、再出对白」的舞台顺序。
   */
  type CompileEvent =
    | { readonly kind: 'command'; readonly line: number; readonly command: DslCommand }
    | { readonly kind: 'dialogue'; readonly line: number; readonly dialogue: DslDialogue };

  const events: CompileEvent[] = [
    ...parsed.commands.map<CompileEvent>((command) => ({
      kind: 'command',
      line: command.line,
      command,
    })),
    ...parsed.dialogue.map<CompileEvent>((dialogue) => ({
      kind: 'dialogue',
      line: dialogue.line,
      dialogue,
    })),
  ];
  events.sort((left, right) => {
    if (left.line !== right.line) {
      return left.line - right.line;
    }
    return left.kind === right.kind ? 0 : left.kind === 'command' ? -1 : 1;
  });

  const textLines = new Set<number>();

  function emitOp(op: StageOp, line: number, quality: 'mapped' | 'approx'): void {
    if (!validateOp(op, line, warnings)) {
      return;
    }
    ops.push(op);
    if (quality === 'approx') {
      stats.approxCount += 1;
    } else {
      stats.mappedCount += 1;
    }
  }

  for (const event of events) {
    if (event.kind === 'dialogue') {
      if (textLines.has(event.line)) {
        continue;
      }
      const speaker = event.dialogue.speaker;
      const op: StageOp =
        speaker === null
          ? { op: 'text.narrate', text: event.dialogue.text }
          : { op: 'text.say', speaker, text: event.dialogue.text };
      emitOp(op, event.line, 'mapped');
      continue;
    }

    const cmd = event.command;
    const outcome = mapCommand(cmd, context);
    switch (outcome.kind) {
      case 'none':
        break;
      case 'unmapped':
        stats.unmappedCount += 1;
        if (!seenUnmapped.has(outcome.name)) {
          seenUnmapped.add(outcome.name);
          stats.unmappedOps.push(outcome.name);
        }
        break;
      case 'invalid':
        warnings.push(`第${cmd.line}行：${outcome.reason}`);
        break;
      case 'op':
        if (outcome.op.op === 'text.say' || outcome.op.op === 'text.narrate') {
          textLines.add(cmd.line);
        }
        emitOp(outcome.op, cmd.line, outcome.mapped);
        break;
      case 'ops':
        for (const op of outcome.ops) {
          emitOp(op, cmd.line, outcome.mapped);
        }
        break;
      default: {
        const exhaustive: never = outcome;
        throw new Error(`未覆盖的映射结果：${String(exhaustive)}`);
      }
    }
  }

  const script = parseStageScript({ irVersion: 1, source: 'dsl', ops });
  return { script, stats, warnings };
}
