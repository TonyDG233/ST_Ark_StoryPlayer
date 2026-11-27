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
import { unescapeStoryText } from '../text/rich-text';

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
  dialogueByLine: ReadonlyMap<number, DslDialogue>;
  consumedLines: Set<number>;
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
 * `ir` 只引用 IR 中真实存在的 op，不臆造未注册原语；
 * `name` / `header` 是上下文/元数据指令，在查表前先消费。
 */
export const DSL_COMMAND_MAP: Record<string, DslCommandMapping> = {
  background: { primitive: 'background', ir: 'stage.background', quality: 'exact' },
  backgroundtween: {
    primitive: 'background-tween',
    ir: 'stage.backgroundTween',
    quality: 'exact',
  },
  largebg: { primitive: 'large-bg', ir: 'stage.largeBg', quality: 'exact' },
  gridbg: { primitive: 'large-bg', ir: 'stage.largeBg', quality: 'exact' },
  verticalbg: { primitive: 'large-bg', ir: 'stage.largeBg', quality: 'exact' },
  largebgtween: { primitive: 'large-bg-tween', ir: 'stage.largeBgTween', quality: 'exact' },
  image: { primitive: 'cg-image', ir: 'stage.image', quality: 'exact' },
  imagetween: { primitive: 'image-tween', ir: 'stage.imageTween', quality: 'exact' },
  imagerotate: { primitive: 'image-rotate', ir: 'stage.imageRotate', quality: 'exact' },
  cgitem: { primitive: 'cg-item', ir: 'stage.cgItem', quality: 'exact' },
  hidecgitem: { primitive: 'cg-item', ir: 'stage.cgItem', quality: 'exact' },
  charactercutin: { primitive: 'character-cutin', ir: 'stage.cutin', quality: 'exact' },
  interlude: { primitive: 'interlude', ir: 'stage.interlude', quality: 'exact' },
  showitem: { primitive: 'item-show', ir: 'stage.itemShow', quality: 'exact' },
  hideitem: { primitive: 'item-hide', ir: 'stage.itemHide', quality: 'exact' },
  bgeffect: { primitive: 'background-effect', ir: 'stage.bgEffect', quality: 'exact' },
  effect: { primitive: 'effect', ir: 'stage.effect', quality: 'exact' },
  character: { primitive: 'character-enter', ir: 'actor.enter', quality: 'exact' },
  char: { primitive: 'character-enter', ir: 'actor.enter', quality: 'exact' },
  charslot: { primitive: 'character-slot', ir: 'actor.enter', quality: 'exact' },
  characteraction: { primitive: 'character-action', ir: 'actor.action', quality: 'exact' },
  characterexit: { primitive: 'character-exit', ir: 'actor.exit', quality: 'exact' },
  exit: { primitive: 'character-exit', ir: 'actor.exit', quality: 'exact' },
  dialog: { primitive: 'dialog-box', ir: 'ui.dialog', quality: 'exact' },
  popupdialog: { primitive: 'popup-dialog', ir: 'ui.popup', quality: 'exact' },
  text: { primitive: 'dialogue-line', ir: 'text.say', quality: 'exact' },
  multiline: { primitive: 'multiline-text', ir: 'text.multiline', quality: 'exact' },
  subtitle: { primitive: 'subtitle', ir: 'text.subtitle', quality: 'exact' },
  sticker: { primitive: 'sticker', ir: 'text.sticker', quality: 'exact' },
  stickerclear: { primitive: 'sticker-clear', ir: 'text.stickerClear', quality: 'exact' },
  animtext: { primitive: 'anim-text', ir: 'text.anim', quality: 'exact' },
  animtextclean: { primitive: 'anim-text', ir: 'text.anim', quality: 'exact' },
  delay: { primitive: 'delay-timer', ir: 'ctrl.delay', quality: 'exact' },
  block: { primitive: 'block', ir: 'ctrl.block', quality: 'exact' },
  blocker: { primitive: 'screen-blocker', ir: 'screen.blocker', quality: 'exact' },
  curtain: { primitive: 'curtain', ir: 'screen.curtain', quality: 'exact' },
  camerashake: { primitive: 'camera-shake', ir: 'camera.shake', quality: 'exact' },
  camerazoom: { primitive: 'camera-zoom', ir: 'camera.zoom', quality: 'exact' },
  cameraeffect: { primitive: 'camera-effect', ir: 'camera.effect', quality: 'exact' },
  playmusic: { primitive: 'bgm-play', ir: 'audio.bgm', quality: 'exact' },
  musicvolume: { primitive: 'bgm-volume', ir: 'audio.bgmVolume', quality: 'exact' },
  stopmusic: { primitive: 'bgm-stop', ir: 'audio.stopBgm', quality: 'exact' },
  playsound: { primitive: 'sfx-play', ir: 'audio.sfx', quality: 'exact' },
  stopsound: { primitive: 'sfx-stop', ir: 'audio.stopSfx', quality: 'exact' },
  soundvolume: { primitive: 'sfx-volume', ir: 'audio.sfxVolume', quality: 'exact' },
  decision: { primitive: 'decision', ir: 'flow.decision', quality: 'exact' },
  predicate: { primitive: 'predicate', ir: 'flow.predicate', quality: 'exact' },
  theater: { primitive: 'theater-mode', ir: 'flow.theater', quality: 'exact' },
  label: { primitive: 'flow-label', ir: 'flow.label', quality: 'exact' },
  warp: { primitive: 'flow-warp', ir: 'flow.warp', quality: 'exact' },
  blackstart: { primitive: 'screen-fade', ir: 'screen.fade', quality: 'approx' },
  blackend: { primitive: 'screen-fade', ir: 'screen.fade', quality: 'approx' },
  flash: { primitive: 'screen-flash', ir: 'screen.flash', quality: 'approx' },
  focus: { primitive: 'actor-focus', ir: 'actor.focus', quality: 'exact' },
  focusout: { primitive: 'actor-focus', ir: 'actor.focus', quality: 'approx' },
  name: { primitive: 'speaker-context', ir: null, quality: 'unsupported' },
  video: { primitive: 'video', ir: null, quality: 'unsupported' },
  cutin: { primitive: 'cutin', ir: null, quality: 'unsupported' },
  actorfocus: { primitive: 'actor-focus-select', ir: null, quality: 'unsupported' },
  screenfade: { primitive: 'screen-fade-param', ir: null, quality: 'unsupported' },
  screenflash: { primitive: 'screen-flash-param', ir: null, quality: 'unsupported' },
  uidialog: { primitive: 'ui-dialog-advanced', ir: null, quality: 'unsupported' },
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

const EMPTY_CHARACTER = 'char_empty';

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
  if (typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') {
      return true;
    }
    if (lower === 'false') {
      return false;
    }
  }
  return undefined;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function toSlot(value: number | undefined): 0 | 1 | 2 | 3 | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return undefined;
}

const SLOT_TOKENS: Readonly<Record<string, 0 | 1 | 2 | 3>> = {
  l: 0,
  left: 0,
  char_left: 0,
  m: 1,
  middle: 1,
  center: 1,
  char_middle: 1,
  r: 2,
  right: 2,
  char_right: 2,
  c: 3,
};

/** 站位标记：l/left/char_left、m/middle/center/char_middle、r/right/char_right、c 或 0..3。 */
function slotFromToken(raw: unknown): 0 | 1 | 2 | 3 | undefined {
  if (typeof raw === 'string') {
    const token = SLOT_TOKENS[raw.trim().toLowerCase()];
    if (token !== undefined) {
      return token;
    }
  }
  return toSlot(asFiniteNumber(raw));
}

const FOCUS_SLOT_TOKENS: Readonly<Record<string, 0 | 1 | 2>> = {
  l: 0,
  left: 0,
  m: 1,
  middle: 1,
  r: 2,
  right: 2,
};

/**
 * 原版 `AVGCharacterslotPanel._ProcessFocusArray` 焦点语义：
 * - 缺省或 `all`：全亮（`dimOthers: false`）；
 * - 逗号分隔槽位名（`l/left`、`m/middle`、`r/right`）：仅命中槽位亮，其余压暗；
 * - 未识别值（如 `n` / `none`）：全部槽位压暗（`slots: [], dimOthers: true`）。
 */
function parseCharslotFocus(raw: unknown): Extract<StageOp, { op: 'actor.focus' }> {
  const token = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (token.length === 0 || token === 'all') {
    return { op: 'actor.focus', slots: [0, 1, 2], dimOthers: false };
  }
  const slots: (0 | 1 | 2)[] = [];
  for (const part of token.split(',')) {
    const mapped = FOCUS_SLOT_TOKENS[part.trim()];
    if (mapped !== undefined && !slots.includes(mapped)) {
      slots.push(mapped);
    }
  }
  return { op: 'actor.focus', slots, dimOthers: true };
}

interface Placement {
  readonly x?: number;
  readonly y?: number;
  readonly fromX?: number;
  readonly fromY?: number;
  readonly scale?: number;
}

function parsePair(raw: unknown): { x: number; y: number } | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw === 0) {
    return { x: 0, y: 0 };
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === '0') {
    return { x: 0, y: 0 };
  }
  const parts = trimmed.split(',');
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

/** 位置参数：同时保留 posfrom/posto 轨迹，posto 优先作为终态，xpos/ypos 覆盖单轴；scale/power 要求 >0。 */
function readPlacement(args: DslArgs): Placement | 'invalid' {
  let x: number | undefined;
  let y: number | undefined;
  let fromX: number | undefined;
  let fromY: number | undefined;

  const rawFrom = pickArg(args, ['posfrom']);
  const rawTo = pickArg(args, ['posto']);
  let fromPair: { x: number; y: number } | undefined;
  let toPair: { x: number; y: number } | undefined;

  if (rawFrom !== undefined) {
    fromPair = parsePair(rawFrom);
    if (fromPair === undefined) {
      return 'invalid';
    }
  }
  if (rawTo !== undefined) {
    toPair = parsePair(rawTo);
    if (toPair === undefined) {
      return 'invalid';
    }
  }

  if (toPair !== undefined) {
    x = toPair.x;
    y = toPair.y;
    if (fromPair !== undefined && (fromPair.x !== toPair.x || fromPair.y !== toPair.y)) {
      fromX = fromPair.x;
      fromY = fromPair.y;
    }
  } else if (fromPair !== undefined) {
    x = fromPair.x;
    y = fromPair.y;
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

  const hasAction = Object.hasOwn(args, 'action');
  const rawScale = pickArg(args, hasAction ? ['scale'] : ['scale', 'power']);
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
    ...(fromX === undefined ? {} : { fromX }),
    ...(fromY === undefined ? {} : { fromY }),
    ...(scale === undefined ? {} : { scale }),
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

/**
 * 统一读取时间参数为毫秒：
 * - `msKeys`（如 `ms`/`fadems`/`durationms`）直接按毫秒读取；
 * - `secKeys`（原版 DSL 的 `time`/`fadetime`/`duration`/`crossfade`/`delay`）按秒 × 1000 转换。
 */
function readTimeMs(
  args: DslArgs,
  msKeys: readonly string[],
  secKeys: readonly string[],
): number | 'invalid' | undefined {
  const rawMs = pickArg(args, msKeys);
  if (rawMs !== undefined) {
    return optionalNonNegative(rawMs);
  }
  const rawSec = pickArg(args, secKeys);
  if (rawSec !== undefined) {
    const sec = optionalNonNegative(rawSec);
    if (sec === 'invalid' || sec === undefined) {
      return sec;
    }
    return Math.round(sec * 1000);
  }
  return undefined;
}

function makeEnter(
  slot: 0 | 1 | 2 | 3,
  portraitId: string,
  expr: string | undefined,
  placement: Placement,
  extra?: { fadeMs?: number; alphaFrom?: number; alpha?: number; block?: boolean },
): StageOp {
  return {
    op: 'actor.enter',
    slot,
    portraitId,
    ...(expr === undefined ? {} : { expr }),
    ...(placement.x === undefined ? {} : { x: placement.x }),
    ...(placement.y === undefined ? {} : { y: placement.y }),
    ...(placement.fromX === undefined ? {} : { fromX: placement.fromX }),
    ...(placement.fromY === undefined ? {} : { fromY: placement.fromY }),
    ...(placement.scale === undefined ? {} : { scale: placement.scale }),
    ...(extra?.alphaFrom === undefined ? {} : { alphaFrom: extra.alphaFrom }),
    ...(extra?.alpha === undefined ? {} : { alpha: extra.alpha }),
    ...(extra?.fadeMs === undefined ? {} : { fadeMs: extra.fadeMs }),
    ...(extra?.block === undefined ? {} : { block: extra.block }),
  };
}

function readOptionalScale(raw: unknown): number | 'invalid' | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = asFiniteNumber(raw);
  if (value === undefined || value <= 0 || value > 10) {
    return 'invalid';
  }
  return value;
}

function mapBackground(cmd: DslCommand, args: DslArgs): MapOutcome {
  const id = firstString(args, ['id', 'background', 'name', 'bg', 'image']) ?? cmd.positional[0];
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'background.fadeMs 非法（必须为非负数）' };
  }
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y']));
  const xScale = readOptionalScale(pickArg(args, ['xscale']));
  const yScale = readOptionalScale(pickArg(args, ['yscale']));
  if (xScale === 'invalid' || yScale === 'invalid') {
    return { kind: 'invalid', reason: 'background 缩放参数非法' };
  }
  const block = asBoolean(pickArg(args, ['block']));
  const op: StageOp = {
    op: 'stage.background',
    id: id ?? null,
    ...(fadeMs === undefined ? {} : { fadeMs }),
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(xScale === undefined ? {} : { xScale }),
    ...(yScale === undefined ? {} : { yScale }),
    ...(block === undefined ? {} : { block }),
  };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapImage(cmd: DslCommand, args: DslArgs): MapOutcome {
  const id = firstString(args, ['image', 'id', 'name']) ?? cmd.positional[0];
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'image.fadeMs 非法（必须为非负数）' };
  }
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y']));
  const xScale = readOptionalScale(pickArg(args, ['xscale']));
  const yScale = readOptionalScale(pickArg(args, ['yscale']));
  if (xScale === 'invalid' || yScale === 'invalid') {
    return { kind: 'invalid', reason: 'image 缩放参数非法' };
  }
  const block = asBoolean(pickArg(args, ['block']));
  const op: StageOp = {
    op: 'stage.image',
    id: id ?? null,
    ...(fadeMs === undefined ? {} : { fadeMs }),
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(xScale === undefined ? {} : { xScale }),
    ...(yScale === undefined ? {} : { yScale }),
    ...(block === undefined ? {} : { block }),
  };
  return { kind: 'op', op, mapped: 'mapped' };
}

function normalizeCharName(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim().toLowerCase() === EMPTY_CHARACTER) {
    return undefined;
  }
  return raw;
}

function mapCharacterFocus(rawFocus: unknown): Extract<StageOp, { op: 'actor.focus' }> | 'invalid' {
  const focusValue = asFiniteNumber(rawFocus);
  if (focusValue === undefined) {
    return 'invalid';
  }
  if (focusValue === 0) {
    return { op: 'actor.focus', slots: [0, 1, 2], dimOthers: false };
  }
  if (focusValue === -1) {
    return { op: 'actor.focus', slots: [], dimOthers: true };
  }
  if (focusValue === 1) {
    return { op: 'actor.focus', slots: [0, 1], dimOthers: true };
  }
  if (focusValue === 2) {
    return { op: 'actor.focus', slots: [2], dimOthers: true };
  }
  if (focusValue === 3) {
    return { op: 'actor.focus', slots: [1], dimOthers: true };
  }
  return 'invalid';
}

function mapCharacter(cmd: DslCommand, args: DslArgs): MapOutcome {
  const rawName = firstString(args, ['portraitid', 'portrait', 'name', 'id']) ?? cmd.positional[0];
  const rawName2 = firstString(args, ['name2']);
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'character.fadeMs 非法（必须为非负数）' };
  }

  // 原版空 [Character]（无 name/name2/slot）表示清空所有内置槽位（16,336 次真实调用）。
  const hasExplicitSlot = Object.hasOwn(args, 'slot');
  const name = normalizeCharName(rawName);
  const name2 = normalizeCharName(rawName2);
  if (name === undefined && name2 === undefined && !hasExplicitSlot) {
    const exitOps: StageOp[] = ([0, 1, 2] as const).map((slot) => ({
      op: 'actor.exit',
      slot,
      ...(fadeMs === undefined ? {} : { fadeMs }),
    }));
    return { kind: 'ops', ops: exitOps, mapped: 'mapped' };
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
    const resolvedFocus = mapCharacterFocus(rawFocus);
    if (resolvedFocus === 'invalid') {
      return { kind: 'invalid', reason: 'character.focus 非法（应为 0/1/2/3/-1）' };
    }
    focusOp = resolvedFocus;
  }

  const block = asBoolean(pickArg(args, ['block']));
  const extra = {
    ...(fadeMs === undefined ? {} : { fadeMs }),
    ...(block === undefined ? {} : { block }),
  };

  // 合成扩展语法：显式带 slot 时仅操作目标槽，不影响其他槽。
  if (hasExplicitSlot) {
    const resolved = slotFromToken(pickArg(args, ['slot']));
    if (resolved === undefined) {
      return { kind: 'invalid', reason: 'character.slot 越界（应为 0..3 或 l/m/r）' };
    }
    if (name === undefined) {
      return {
        kind: 'op',
        op: { op: 'actor.exit', slot: resolved, ...(fadeMs === undefined ? {} : { fadeMs }) },
        mapped: 'mapped',
      };
    }
    const enter = makeEnter(resolved, name, expr, placement, extra);
    return focusOp !== null
      ? { kind: 'ops', ops: [enter, focusOp], mapped: 'mapped' }
      : { kind: 'op', op: enter, mapped: 'mapped' };
  }

  // 原版 CharacterPanel 语义：双人占 l(0)+r(2) 并清 m(1)；单人占 m(1) 并清 l/r。
  const ops: StageOp[] = [];
  if (name !== undefined && name2 !== undefined) {
    ops.push({ op: 'actor.exit', slot: 1, ...(fadeMs === undefined ? {} : { fadeMs }) });
    ops.push(makeEnter(0, name, expr, placement, extra));
    ops.push(makeEnter(2, name2, expr, placement, extra));
  } else if (name !== undefined) {
    // 保留 `[char(portraitId=...)]` 合成用法不误清；仅在真源 Character 且非显式单槽时清左右。
    if (cmd.name === 'character' && Object.hasOwn(args, 'name')) {
      ops.push({ op: 'actor.exit', slot: 0, ...(fadeMs === undefined ? {} : { fadeMs }) });
      ops.push({ op: 'actor.exit', slot: 2, ...(fadeMs === undefined ? {} : { fadeMs }) });
    }
    ops.push(makeEnter(1, name, expr, placement, extra));
  } else if (name2 !== undefined) {
    ops.push({ op: 'actor.exit', slot: 0, ...(fadeMs === undefined ? {} : { fadeMs }) });
    ops.push({ op: 'actor.exit', slot: 1, ...(fadeMs === undefined ? {} : { fadeMs }) });
    ops.push(makeEnter(2, name2, expr, placement, extra));
  }
  if (focusOp !== null) {
    ops.push(focusOp);
  }
  if (ops.length === 0) {
    return { kind: 'invalid', reason: 'character 缺少 portraitId' };
  }
  if (ops.length === 1 && ops[0] !== undefined) {
    return { kind: 'op', op: ops[0], mapped: 'mapped' };
  }
  return { kind: 'ops', ops, mapped: 'mapped' };
}

function mapCharSlot(cmd: DslCommand, args: DslArgs): MapOutcome {
  const rawSlot = pickArg(args, ['slot']);
  const rawName = firstString(args, ['name']) ?? cmd.positional[0];
  const rawName2 = firstString(args, ['name2']);
  const hasFocus = Object.hasOwn(args, 'focus');
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['duration', 'fadetime']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'charslot.duration 非法（必须为非负数）' };
  }
  const placement = readPlacement(args);
  if (placement === 'invalid') {
    return { kind: 'invalid', reason: 'charslot 位置/缩放参数非法' };
  }

  // 1) 无 slot 且无 name/name2/focus → 原版清空全部槽位（29,044 次）。
  if (rawSlot === undefined && rawName === undefined && rawName2 === undefined && !hasFocus) {
    return {
      kind: 'ops',
      ops: ([0, 1, 2, 3] as const).map((slot) => ({
        op: 'actor.exit',
        slot,
        ...(fadeMs === undefined ? {} : { fadeMs }),
      })),
      mapped: 'mapped',
    };
  }

  // 2) 仅切焦点无 slot/name（如 [charslot(focus="m")]）→ 绝不清场！
  if (rawSlot === undefined && rawName === undefined && rawName2 === undefined && hasFocus) {
    return { kind: 'op', op: parseCharslotFocus(pickArg(args, ['focus'])), mapped: 'mapped' };
  }

  // 3) 兼容合成双人写法 [charslot(name=a,name2=b)]。
  if (rawName !== undefined && rawName2 !== undefined) {
    const ops: StageOp[] = [];
    const n1 = normalizeCharName(rawName);
    const n2 = normalizeCharName(rawName2);
    if (n1 !== undefined) {
      ops.push(
        makeEnter(0, n1, undefined, placement, fadeMs === undefined ? undefined : { fadeMs }),
      );
    }
    if (n2 !== undefined) {
      ops.push(
        makeEnter(2, n2, undefined, placement, fadeMs === undefined ? undefined : { fadeMs }),
      );
    }
    if (hasFocus) {
      ops.push(parseCharslotFocus(pickArg(args, ['focus'])));
    }
    return ops.length > 0 ? { kind: 'ops', ops, mapped: 'mapped' } : { kind: 'none' };
  }

  let slot: 0 | 1 | 2 | 3;
  if (rawSlot === undefined) {
    slot = rawName === undefined ? 2 : 1;
  } else {
    const resolved = slotFromToken(rawSlot);
    if (resolved === undefined) {
      return {
        kind: 'invalid',
        reason: 'charslot.slot 越界（应为 0..3 或 l/m/r/left/middle/right）',
      };
    }
    slot = resolved;
  }

  const rawAlphaTo = asFiniteNumber(pickArg(args, ['ato']));
  const rawAlphaFrom = asFiniteNumber(pickArg(args, ['afrom']));
  const block = asBoolean(pickArg(args, ['isblock', 'block']));
  const rawAction = firstString(args, ['action'])?.trim().toLowerCase();
  const actionKind: 'shake' | 'jump' | 'zoom' | undefined =
    rawAction === 'shake' || rawAction === 'jump' || rawAction === 'zoom' ? rawAction : undefined;
  const actionPower = optionalNonNegative(pickArg(args, ['power']));
  const actionTimes = optionalNonNegative(pickArg(args, ['times']));
  const actionRandom = optionalNonNegative(pickArg(args, ['random']));
  const portraitId = rawName ?? rawName2;

  const resolvedPlacement: Placement = placement;
  const resolvedFadeMs: number | undefined = fadeMs;

  function buildSlotAction(
    kind: 'move' | 'jump' | 'shake' | 'zoom' | 'exit',
    extraAlpha?: { alphaFrom?: number; alphaTo?: number },
  ): Extract<StageOp, { op: 'actor.action' }> {
    const defaultDuration = kind === 'zoom' || kind === 'exit' ? 1000 : 500;
    return {
      op: 'actor.action',
      slot,
      action: kind,
      ...(resolvedPlacement.x === undefined ? {} : { x: resolvedPlacement.x }),
      ...(resolvedPlacement.y === undefined ? {} : { y: resolvedPlacement.y }),
      ...(resolvedPlacement.fromX === undefined ? {} : { fromX: resolvedPlacement.fromX }),
      ...(resolvedPlacement.fromY === undefined ? {} : { fromY: resolvedPlacement.fromY }),
      ...(resolvedPlacement.scale === undefined ? {} : { scale: resolvedPlacement.scale }),
      ...(extraAlpha?.alphaFrom === undefined ? {} : { alphaFrom: extraAlpha.alphaFrom }),
      ...(extraAlpha?.alphaTo === undefined ? {} : { alphaTo: extraAlpha.alphaTo }),
      ...(typeof actionTimes === 'number' ? { times: actionTimes } : {}),
      ...(typeof actionPower === 'number' ? { power: actionPower } : {}),
      ...(typeof actionRandom === 'number' ? { random: actionRandom } : {}),
      durationMs: resolvedFadeMs ?? defaultDuration,
      ...(block === undefined ? {} : { block }),
    };
  }

  // 4) 有 slot 但无 name（10,758 次真实调用）：只改该槽位移/淡出/动作或切换焦点，严禁清全槽！
  if (portraitId === undefined) {
    const ops: StageOp[] = [];
    const isFadeOutExit =
      (rawAlphaTo !== undefined && rawAlphaTo <= 0) ||
      (rawAlphaFrom !== undefined && rawAlphaFrom > 0 && rawAlphaTo === undefined);
    const hasMoveOrAlpha =
      placement.x !== undefined ||
      placement.y !== undefined ||
      placement.fromX !== undefined ||
      placement.fromY !== undefined ||
      placement.scale !== undefined ||
      rawAlphaFrom !== undefined ||
      rawAlphaTo !== undefined;

    if (isFadeOutExit) {
      if (placement.x !== undefined || placement.y !== undefined) {
        ops.push(
          buildSlotAction('exit', {
            ...(rawAlphaFrom === undefined ? {} : { alphaFrom: clamp01(rawAlphaFrom) }),
            alphaTo: 0,
          }),
        );
      } else {
        ops.push({ op: 'actor.exit', slot, ...(fadeMs === undefined ? {} : { fadeMs }) });
      }
    } else if (actionKind !== undefined) {
      ops.push(
        buildSlotAction(actionKind, {
          ...(rawAlphaFrom === undefined ? {} : { alphaFrom: clamp01(rawAlphaFrom) }),
          ...(rawAlphaTo === undefined ? {} : { alphaTo: clamp01(rawAlphaTo) }),
        }),
      );
    } else if (hasMoveOrAlpha) {
      ops.push(
        buildSlotAction('move', {
          ...(rawAlphaFrom === undefined ? {} : { alphaFrom: clamp01(rawAlphaFrom) }),
          ...(rawAlphaTo === undefined ? {} : { alphaTo: clamp01(rawAlphaTo) }),
        }),
      );
    }
    if (hasFocus) {
      ops.push(parseCharslotFocus(pickArg(args, ['focus'])));
    }
    if (ops.length === 0) {
      return { kind: 'none' };
    }
    return ops.length === 1 && ops[0] !== undefined
      ? { kind: 'op', op: ops[0], mapped: 'mapped' }
      : { kind: 'ops', ops, mapped: 'mapped' };
  }

  // 5) 有 slot 且有 name（char_empty 视为清空该单槽）。
  const ops: StageOp[] = [];
  if (portraitId.trim().toLowerCase() === EMPTY_CHARACTER) {
    ops.push({ op: 'actor.exit', slot, ...(fadeMs === undefined ? {} : { fadeMs }) });
  } else {
    const alpha = rawAlphaTo !== undefined && rawAlphaTo >= 0 ? clamp01(rawAlphaTo) : undefined;
    const alphaFrom =
      rawAlphaFrom !== undefined && rawAlphaFrom >= 0 ? clamp01(rawAlphaFrom) : undefined;
    ops.push(
      makeEnter(slot, portraitId, undefined, placement, {
        ...(fadeMs === undefined ? {} : { fadeMs }),
        ...(alphaFrom === undefined ? {} : { alphaFrom }),
        ...(alpha === undefined ? {} : { alpha }),
        ...(block === undefined ? {} : { block }),
      }),
    );
    if (actionKind !== undefined) {
      ops.push(buildSlotAction(actionKind));
    }
  }
  if (hasFocus) {
    ops.push(parseCharslotFocus(pickArg(args, ['focus'])));
  }
  return ops.length === 1 && ops[0] !== undefined
    ? { kind: 'op', op: ops[0], mapped: 'mapped' }
    : { kind: 'ops', ops, mapped: 'mapped' };
}

function mapCharacterAction(args: DslArgs): MapOutcome {
  const rawType = firstString(args, ['type'])?.trim().toLowerCase();
  if (rawType !== undefined) {
    if (
      rawType !== 'move' &&
      rawType !== 'jump' &&
      rawType !== 'shake' &&
      rawType !== 'zoom' &&
      rawType !== 'exit'
    ) {
      return { kind: 'invalid', reason: `characterAction.type 不支持：${rawType}` };
    }
    const slot = slotFromToken(pickArg(args, ['name', 'slot']));
    if (slot === undefined) {
      return { kind: 'invalid', reason: 'characterAction 缺少有效 name/slot' };
    }
    const durationMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
    if (durationMs === 'invalid') {
      return { kind: 'invalid', reason: 'characterAction.fadetime 非法（必须为非负数）' };
    }
    const x = asFiniteNumber(pickArg(args, ['xpos']));
    const y = asFiniteNumber(pickArg(args, ['ypos']));
    const scale = readOptionalScale(pickArg(args, ['scale']));
    if (scale === 'invalid') {
      return { kind: 'invalid', reason: 'characterAction.scale 非法' };
    }
    const times = optionalNonNegative(pickArg(args, ['times']));
    const power = optionalNonNegative(pickArg(args, ['power']));
    const random = optionalNonNegative(pickArg(args, ['random']));
    if (times === 'invalid' || power === 'invalid' || random === 'invalid') {
      return { kind: 'invalid', reason: 'characterAction 数值参数非法' };
    }
    const rawDir = firstString(args, ['direction'])?.trim().toLowerCase();
    const direction: 'left' | 'right' | 'up' | 'down' | undefined =
      rawDir === 'left' || rawDir === 'right' || rawDir === 'up' || rawDir === 'down'
        ? rawDir
        : undefined;
    const block = asBoolean(pickArg(args, ['isblock', 'block']));
    const defaultDuration = rawType === 'exit' || rawType === 'zoom' ? 1000 : 500;
    return {
      kind: 'op',
      op: {
        op: 'actor.action',
        slot,
        action: rawType,
        ...(x === undefined ? {} : { x }),
        ...(y === undefined ? {} : { y }),
        ...(scale === undefined ? {} : { scale }),
        ...(times === undefined ? {} : { times }),
        ...(power === undefined ? {} : { power }),
        ...(random === undefined ? {} : { random }),
        ...(direction === undefined ? {} : { direction }),
        durationMs: durationMs ?? defaultDuration,
        ...(block === undefined ? {} : { block }),
      },
      mapped: 'mapped',
    };
  }

  // 兼容合成扩展写法 `[characterAction(slot=0, portraitId="...", expr="smile")]`。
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

function mapLayerTween(
  opName: 'stage.backgroundTween' | 'stage.imageTween',
  args: DslArgs,
): MapOutcome {
  const durationMs = readTimeMs(args, ['durationms', 'fadems'], ['duration', 'fadetime']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: `${opName}.duration 非法（必须为非负数）` };
  }
  const xFrom = asFiniteNumber(pickArg(args, ['xfrom']));
  const xTo = asFiniteNumber(pickArg(args, ['xto']));
  const yFrom = asFiniteNumber(pickArg(args, ['yfrom']));
  const yTo = asFiniteNumber(pickArg(args, ['yto']));
  const xScaleFrom = readOptionalScale(pickArg(args, ['xscalefrom']));
  const xScaleTo = readOptionalScale(pickArg(args, ['xscaleto']));
  const yScaleFrom = readOptionalScale(pickArg(args, ['yscalefrom']));
  const yScaleTo = readOptionalScale(pickArg(args, ['yscaleto']));
  if (
    xScaleFrom === 'invalid' ||
    xScaleTo === 'invalid' ||
    yScaleFrom === 'invalid' ||
    yScaleTo === 'invalid'
  ) {
    return { kind: 'invalid', reason: `${opName} 缩放参数非法` };
  }
  const ease = firstString(args, ['ease']);
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: opName,
      ...(xFrom === undefined ? {} : { xFrom }),
      ...(xTo === undefined ? {} : { xTo }),
      ...(yFrom === undefined ? {} : { yFrom }),
      ...(yTo === undefined ? {} : { yTo }),
      ...(xScaleFrom === undefined ? {} : { xScaleFrom }),
      ...(xScaleTo === undefined ? {} : { xScaleTo }),
      ...(yScaleFrom === undefined ? {} : { yScaleFrom }),
      ...(yScaleTo === undefined ? {} : { yScaleTo }),
      durationMs: durationMs ?? 0,
      ...(ease === undefined ? {} : { ease }),
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapCameraEffect(args: DslArgs): MapOutcome {
  const rawEffect = firstString(args, ['effect'])?.trim().toLowerCase();
  const effect: 'grayscale' | 'colorinverse' | 'chaos' | undefined =
    rawEffect === 'grayscale' || rawEffect === 'colorinverse' || rawEffect === 'chaos'
      ? rawEffect
      : undefined;
  if (effect === undefined) {
    return { kind: 'invalid', reason: 'cameraEffect.effect 缺失或不受支持' };
  }
  const rawAmount = asFiniteNumber(pickArg(args, ['amount']));
  const amount = rawAmount === undefined ? 0 : clamp01(rawAmount);
  const initAmount = asFiniteNumber(pickArg(args, ['initamount']));
  const durationMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'cameraEffect.fadetime 非法（必须为非负数）' };
  }
  const keep = asBoolean(pickArg(args, ['keep']));
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'camera.effect',
      effect,
      amount,
      ...(initAmount === undefined ? {} : { initAmount }),
      durationMs: durationMs ?? 400,
      ...(keep === undefined ? {} : { keep }),
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapMusicVolume(args: DslArgs): MapOutcome {
  const rawVol = asFiniteNumber(pickArg(args, ['volume']));
  if (rawVol === undefined) {
    return { kind: 'invalid', reason: 'musicVolume 缺少 volume' };
  }
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'duration', 'time']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'musicVolume.fadetime 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: { op: 'audio.bgmVolume', volume: clamp01(rawVol), fadeMs: fadeMs ?? 0 },
    mapped: 'mapped',
  };
}

function mapStopSound(args: DslArgs): MapOutcome {
  const channel = firstString(args, ['channel', 'key']);
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'duration', 'time']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'stopSound.fadetime 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: {
      op: 'audio.stopSfx',
      ...(channel === undefined ? {} : { channel }),
      ...(fadeMs === undefined ? {} : { fadeMs }),
    },
    mapped: 'mapped',
  };
}

function mapSoundVolume(args: DslArgs): MapOutcome {
  const rawVol = asFiniteNumber(pickArg(args, ['volume']));
  if (rawVol === undefined) {
    return { kind: 'invalid', reason: 'soundVolume 缺少 volume' };
  }
  const channel = firstString(args, ['channel', 'key']);
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'duration', 'time']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'soundVolume.fadetime 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: {
      op: 'audio.sfxVolume',
      ...(channel === undefined ? {} : { channel }),
      volume: clamp01(rawVol),
      fadeMs: fadeMs ?? 0,
    },
    mapped: 'mapped',
  };
}

function mapExit(args: DslArgs): MapOutcome {
  const slot = slotFromToken(pickArg(args, ['slot']));
  if (slot === undefined) {
    return { kind: 'invalid', reason: 'exit.slot 缺失或越界（应为 0..3）' };
  }
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'exit.fadeMs 非法（必须为非负数）' };
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'actor.exit', slot } : { op: 'actor.exit', slot, fadeMs };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapDialog(cmd: DslCommand, args: DslArgs, context: CompileContext): MapOutcome {
  const head = firstString(args, ['head', 'dialoghead']);
  const style = firstString(args, ['style']);
  const hasTrailingLine = context.dialogueByLine.has(cmd.line);
  const rawVariant = pickArg(args, ['variant']);
  let variant: 'normal' | 'comm' | 'banner' = head !== undefined ? 'comm' : 'normal';
  if (rawVariant !== undefined) {
    if (rawVariant === 'normal' || rawVariant === 'comm' || rawVariant === 'banner') {
      variant = rawVariant;
    } else {
      return { kind: 'invalid', reason: 'dialog.variant 非法（应为 normal/comm/banner）' };
    }
  }
  const rawVisible = pickArg(args, ['visible']);
  let visible: boolean;
  if (rawVisible !== undefined) {
    const resolved = asBoolean(rawVisible);
    if (resolved === undefined) {
      return { kind: 'invalid', reason: 'dialog.visible 非法（应为布尔值）' };
    }
    visible = resolved;
  } else {
    // 原版无参 [Dialog]（66,571 次调用）语义为关闭并隐藏对话框；携带 head 或同行正文则展示通讯栏。
    visible = head !== undefined || hasTrailingLine;
  }
  return {
    kind: 'op',
    op: {
      op: 'ui.dialog',
      variant,
      visible,
      ...(head === undefined ? {} : { head }),
      ...(style === undefined ? {} : { style }),
    },
    mapped: 'mapped',
  };
}

function mapPopupDialog(cmd: DslCommand, args: DslArgs, context: CompileContext): MapOutcome {
  const head = firstString(args, ['dialoghead', 'head']);
  const trailing = context.dialogueByLine.get(cmd.line);
  const rawText = firstString(args, ['text', 'content']) ?? trailing?.text;
  const text = rawText === undefined ? undefined : unescapeStoryText(rawText);
  if (text === undefined || text.length === 0) {
    return { kind: 'none' };
  }
  if (trailing !== undefined) {
    context.consumedLines.add(cmd.line);
  }
  const x = asFiniteNumber(pickArg(args, ['dialogx', 'x']));
  const y = asFiniteNumber(pickArg(args, ['dialogy', 'y']));
  const style = firstString(args, ['animstyle', 'style']);
  return {
    kind: 'op',
    op: {
      op: 'ui.popup',
      ...(head === undefined ? {} : { head }),
      text,
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(style === undefined ? {} : { style }),
    },
    mapped: 'mapped',
  };
}

function mapMultiline(cmd: DslCommand, args: DslArgs, context: CompileContext): MapOutcome {
  const speaker = firstString(args, ['name']) ?? context.speaker ?? undefined;
  const trailing = context.dialogueByLine.get(cmd.line);
  const rawText = firstString(args, ['text']) ?? trailing?.text;
  const text = rawText === undefined ? undefined : unescapeStoryText(rawText);
  if (text === undefined || text.length === 0) {
    return { kind: 'none' };
  }
  if (trailing !== undefined) {
    context.consumedLines.add(cmd.line);
  }
  const end = asBoolean(pickArg(args, ['end'])) ?? false;
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  if (delayMs === 'invalid') {
    return { kind: 'invalid', reason: 'multiline.delay 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: {
      op: 'text.multiline',
      ...(speaker === undefined ? {} : { speaker }),
      text,
      end,
      ...(delayMs === undefined ? {} : { delayMs }),
    },
    mapped: 'mapped',
  };
}

function parseAlignment(raw: unknown): 'left' | 'center' | 'right' | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const lower = raw.trim().toLowerCase();
  if (lower === 'left' || lower === 'center' || lower === 'right') {
    return lower;
  }
  return undefined;
}

function mapSubtitle(args: DslArgs): MapOutcome {
  const rawText = pickArg(args, ['text']);
  const text =
    typeof rawText === 'string' && rawText.length > 0 ? unescapeStoryText(rawText) : null;
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y']));
  const width = asFiniteNumber(pickArg(args, ['width']));
  const size = asFiniteNumber(pickArg(args, ['size']));
  const alignment = parseAlignment(pickArg(args, ['alignment']));
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  if (delayMs === 'invalid') {
    return { kind: 'invalid', reason: 'subtitle.delay 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: {
      op: 'text.subtitle',
      text,
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(width !== undefined && width > 0 ? { width } : {}),
      ...(size !== undefined && size > 0 ? { size } : {}),
      ...(alignment === undefined ? {} : { alignment }),
      ...(delayMs === undefined ? {} : { delayMs }),
    },
    mapped: 'mapped',
  };
}

function mapSticker(args: DslArgs): MapOutcome {
  const id = firstString(args, ['id']) ?? 'default';
  const rawText = pickArg(args, ['text']);
  const text =
    typeof rawText === 'string' && rawText.length > 0 ? unescapeStoryText(rawText) : null;
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y']));
  const width = asFiniteNumber(pickArg(args, ['width']));
  const size = asFiniteNumber(pickArg(args, ['size']));
  const alignment = parseAlignment(pickArg(args, ['alignment']));
  const color = firstString(args, ['color']);
  const rawAFrom = asFiniteNumber(pickArg(args, ['afrom']));
  const rawATo = asFiniteNumber(pickArg(args, ['ato']));
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  const durationMs = readTimeMs(
    args,
    ['durationms', 'fadems'],
    ['duration', 'fadetime', 'aduration'],
  );
  if (delayMs === 'invalid' || durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'sticker 时间参数非法（必须为非负数）' };
  }
  const multi = asBoolean(pickArg(args, ['multi']));
  const hideLog = asBoolean(pickArg(args, ['hidelog']));
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'text.sticker',
      id,
      text,
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(width !== undefined && width > 0 ? { width } : {}),
      ...(size !== undefined && size > 0 ? { size } : {}),
      ...(alignment === undefined ? {} : { alignment }),
      ...(color === undefined ? {} : { color }),
      ...(rawAFrom === undefined ? {} : { alphaFrom: clamp01(rawAFrom) }),
      ...(rawATo === undefined ? {} : { alphaTo: clamp01(rawATo) }),
      ...(delayMs === undefined ? {} : { delayMs }),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(multi === undefined ? {} : { multi }),
      ...(hideLog === undefined ? {} : { hideLog }),
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapCurtain(args: DslArgs): MapOutcome {
  const rawDir = asFiniteNumber(pickArg(args, ['direction']));
  const direction = rawDir === undefined ? -1 : Math.trunc(rawDir);
  if (direction < -1 || direction > 7) {
    return { kind: 'invalid', reason: 'curtain.direction 越界（应为 -1..7）' };
  }
  const rawFillFrom = asFiniteNumber(pickArg(args, ['fillfrom']));
  const rawFillTo = asFiniteNumber(pickArg(args, ['fillto']));
  const rawAlpha = asFiniteNumber(pickArg(args, ['a']));
  const rawAlphaFrom = asFiniteNumber(pickArg(args, ['afrom']));
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  if (fadeMs === 'invalid' || delayMs === 'invalid') {
    return { kind: 'invalid', reason: 'curtain 时间参数非法' };
  }
  const grad = asBoolean(pickArg(args, ['grad']));
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'screen.curtain',
      direction,
      ...(rawFillFrom === undefined ? {} : { fillFrom: clamp01(rawFillFrom) }),
      ...(rawFillTo === undefined ? {} : { fillTo: clamp01(rawFillTo) }),
      ...(rawAlpha === undefined ? {} : { alpha: clamp01(rawAlpha) }),
      ...(rawAlphaFrom === undefined ? {} : { alphaFrom: clamp01(rawAlphaFrom) }),
      fadeMs: fadeMs ?? 400,
      ...(grad === undefined ? {} : { grad }),
      ...(delayMs === undefined ? {} : { delayMs }),
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapShowItem(cmd: DslCommand, args: DslArgs): MapOutcome {
  const image = firstString(args, ['image', 'id', 'name']) ?? cmd.positional[0];
  if (image === undefined) {
    return { kind: 'invalid', reason: 'showItem 缺少 image' };
  }
  const fadeStyle = firstString(args, ['fadestyle']);
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'showItem.fadetime 非法' };
  }
  const offsetX = asFiniteNumber(pickArg(args, ['offsetx', 'x']));
  const offsetY = asFiniteNumber(pickArg(args, ['offsety', 'y']));
  const width = asFiniteNumber(pickArg(args, ['width']));
  return {
    kind: 'op',
    op: {
      op: 'stage.itemShow',
      image,
      ...(fadeStyle === undefined ? {} : { fadeStyle }),
      fadeMs: fadeMs ?? 400,
      ...(offsetX === undefined ? {} : { offsetX }),
      ...(offsetY === undefined ? {} : { offsetY }),
      ...(width !== undefined && width > 0 ? { width } : {}),
    },
    mapped: 'mapped',
  };
}

function mapHideItem(args: DslArgs): MapOutcome {
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'hideItem.fadetime 非法' };
  }
  return {
    kind: 'op',
    op: { op: 'stage.itemHide', fadeMs: fadeMs ?? 400 },
    mapped: 'mapped',
  };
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
  const ms = readTimeMs(args, ['ms', 'durationms'], ['time', 'duration']);
  if (ms === 'invalid') {
    return { kind: 'invalid', reason: 'delay.ms 非法（必须为非负数）' };
  }
  return { kind: 'op', op: { op: 'ctrl.delay', ms: ms ?? 0 }, mapped: 'mapped' };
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
  const ms = readTimeMs(args, ['ms', 'durationms'], ['duration']);
  if (ms === 'invalid') {
    return { kind: 'invalid', reason: 'block.ms 非法（必须为非负数）' };
  }
  const op: StageOp =
    ms === undefined ? { op: 'ctrl.block', until } : { op: 'ctrl.block', until, ms };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapBlocker(args: DslArgs): MapOutcome {
  const r = clamp01(asFiniteNumber(pickArg(args, ['r'])) ?? 0);
  const g = clamp01(asFiniteNumber(pickArg(args, ['g'])) ?? 0);
  const b = clamp01(asFiniteNumber(pickArg(args, ['b'])) ?? 0);
  const a = clamp01(asFiniteNumber(pickArg(args, ['a'])) ?? 1);
  const rFrom = asFiniteNumber(pickArg(args, ['rfrom']));
  const gFrom = asFiniteNumber(pickArg(args, ['gfrom']));
  const bFrom = asFiniteNumber(pickArg(args, ['bfrom']));
  const aFrom = asFiniteNumber(pickArg(args, ['afrom']));
  const durationMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'blocker.fadetime 非法（必须为非负数）' };
  }
  const block = asBoolean(pickArg(args, ['block']));
  return {
    kind: 'op',
    op: {
      op: 'screen.blocker',
      r,
      g,
      b,
      a,
      ...(rFrom === undefined ? {} : { rFrom: clamp01(rFrom) }),
      ...(gFrom === undefined ? {} : { gFrom: clamp01(gFrom) }),
      ...(bFrom === undefined ? {} : { bFrom: clamp01(bFrom) }),
      ...(aFrom === undefined ? {} : { aFrom: clamp01(aFrom) }),
      durationMs: durationMs ?? 400,
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapCameraShake(args: DslArgs): MapOutcome {
  const rawAmplitude = pickArg(args, ['amplitude', 'amount']);
  const xStrength = asFiniteNumber(pickArg(args, ['xstrength']));
  const yStrength = asFiniteNumber(pickArg(args, ['ystrength']));
  const vibrato = optionalNonNegative(pickArg(args, ['vibrato']));
  const randomness = optionalNonNegative(pickArg(args, ['randomness']));
  const fadeOut = asBoolean(pickArg(args, ['fadeout']));
  const block = asBoolean(pickArg(args, ['block']));
  const stop = asBoolean(pickArg(args, ['stop']));

  const rawDur = pickArg(args, ['durationms', 'duration']);
  let durationMs: number | 'invalid' = 0;
  if (Object.hasOwn(args, 'durationms')) {
    const parsed = optionalNonNegative(args.durationms);
    durationMs = parsed === undefined ? 0 : parsed;
  } else if (rawDur !== undefined) {
    const sec = asFiniteNumber(rawDur);
    if (sec === undefined) {
      durationMs = 'invalid';
    } else if (sec < 0) {
      // 原版 duration < 0 表示持续震动（单周期 10s）。
      durationMs = 10_000;
    } else {
      durationMs = Math.round(sec * 1000);
    }
  }

  let amplitude: number | 'invalid';
  if (rawAmplitude !== undefined) {
    const parsed = optionalNonNegative(rawAmplitude);
    amplitude = parsed === undefined ? 0 : parsed;
  } else if (xStrength !== undefined || yStrength !== undefined) {
    amplitude = Math.min(100, Math.max(Math.abs(xStrength ?? 0), Math.abs(yStrength ?? 0)));
  } else {
    amplitude = 0;
  }

  if (amplitude === 'invalid' || amplitude > 100) {
    return { kind: 'invalid', reason: 'cameraShake.amplitude 非法（应为 0..100）' };
  }
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'cameraShake.durationMs 非法（必须为非负数）' };
  }
  if (vibrato === 'invalid' || randomness === 'invalid') {
    return { kind: 'invalid', reason: 'cameraShake 参数非法' };
  }

  return {
    kind: 'op',
    op: {
      op: 'camera.shake',
      amplitude,
      durationMs,
      ...(xStrength === undefined ? {} : { xStrength }),
      ...(yStrength === undefined ? {} : { yStrength }),
      ...(vibrato === undefined ? {} : { vibrato }),
      ...(randomness === undefined ? {} : { randomness }),
      ...(fadeOut === undefined ? {} : { fadeOut }),
      ...(block === undefined ? {} : { block }),
      ...(stop === undefined ? {} : { stop }),
    },
    mapped: 'mapped',
  };
}

function mapCameraZoom(args: DslArgs): MapOutcome {
  const rawScale = pickArg(args, ['scale', 'zoom']);
  const scale = rawScale === undefined ? 1 : asFiniteNumber(rawScale);
  if (scale === undefined || scale <= 0 || scale > 10) {
    return { kind: 'invalid', reason: 'cameraZoom.scale 非法（应为 (0,10]）' };
  }
  const durationMs = readTimeMs(args, ['durationms'], ['duration']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'cameraZoom.durationMs 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: { op: 'camera.zoom', scale, durationMs: durationMs ?? 0 },
    mapped: 'mapped',
  };
}

function mapPlayMusic(cmd: DslCommand, args: DslArgs): MapOutcome {
  const key = firstString(args, ['key', 'id', 'name', 'music']) ?? cmd.positional[0];
  if (key === undefined) {
    return { kind: 'invalid', reason: 'playMusic 缺少 key' };
  }
  const fadeMs = readTimeMs(args, ['fadems'], ['crossfade', 'fadetime']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'playMusic.fadeMs 非法（必须为非负数）' };
  }
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  if (delayMs === 'invalid') {
    return { kind: 'invalid', reason: 'playMusic.delay 非法（必须为非负数）' };
  }
  const intro = firstString(args, ['intro']);
  const rawVol = asFiniteNumber(pickArg(args, ['volume']));
  const op: StageOp = {
    op: 'audio.bgm',
    key,
    ...(fadeMs === undefined ? {} : { fadeMs }),
    ...(intro === undefined ? {} : { intro }),
    ...(rawVol === undefined ? {} : { volume: clamp01(rawVol) }),
    ...(delayMs === undefined ? {} : { delayMs }),
  };
  return { kind: 'op', op, mapped: 'mapped' };
}

function mapStopMusic(args: DslArgs): MapOutcome {
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'time']);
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
  const channel = firstString(args, ['channel']);
  const rawVol = asFiniteNumber(pickArg(args, ['volume']));
  const loop = asBoolean(pickArg(args, ['loop']));
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  if (delayMs === 'invalid') {
    return { kind: 'invalid', reason: 'playSound.delay 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: {
      op: 'audio.sfx',
      key,
      ...(channel === undefined ? {} : { channel }),
      ...(rawVol === undefined ? {} : { volume: clamp01(rawVol) }),
      ...(loop === undefined ? {} : { loop }),
      ...(delayMs === undefined ? {} : { delayMs }),
    },
    mapped: 'mapped',
  };
}

function mapDecision(args: DslArgs): MapOutcome {
  const options: string[] = [];
  const values: string[] = [];

  const rawOptions = firstString(args, ['options']);
  const rawValues = firstString(args, ['values']);
  if (rawOptions !== undefined) {
    const splitOpts = rawOptions
      .split(';')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const splitVals = (rawValues ?? '')
      .split(';')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    splitOpts.forEach((opt, idx) => {
      options.push(opt);
      values.push(splitVals[idx] ?? String(idx + 1));
    });
  } else {
    for (let index = 1; index <= 6; index += 1) {
      const opt = firstString(args, [`option${index}`]);
      if (opt === undefined) {
        continue;
      }
      const val = firstString(args, [`value${index}`]) ?? String(index);
      options.push(opt);
      values.push(val);
    }
  }

  if (options.length === 0) {
    return { kind: 'invalid', reason: 'decision 缺少有效 options' };
  }
  return { kind: 'op', op: { op: 'flow.decision', options, values }, mapped: 'mapped' };
}

function mapPredicate(args: DslArgs): MapOutcome {
  const rawRefs = pickArg(args, ['references']);
  if (rawRefs === undefined) {
    return { kind: 'op', op: { op: 'flow.predicate', references: null }, mapped: 'mapped' };
  }
  const refs = String(rawRefs)
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return {
    kind: 'op',
    op: { op: 'flow.predicate', references: refs.length > 0 ? refs : null },
    mapped: 'mapped',
  };
}

function mapFlash(args: DslArgs): MapOutcome {
  const rawColor = pickArg(args, ['color']);
  if (rawColor !== undefined && asNonEmptyString(rawColor) === undefined) {
    return { kind: 'invalid', reason: 'flash.color 非法' };
  }
  const color = asNonEmptyString(rawColor) ?? '#ffffff';
  const durationMs = readTimeMs(args, ['durationms'], ['duration']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'flash.durationMs 非法（必须为非负数）' };
  }
  return {
    kind: 'op',
    op: { op: 'screen.flash', color, durationMs: durationMs ?? 0 },
    mapped: 'mapped',
  };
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

function mapFocusOut(args: DslArgs): MapOutcome {
  const rawType = firstString(args, ['type'])?.trim().toLowerCase();
  const hasDepthArgs =
    rawType !== undefined || Object.hasOwn(args, 'from') || Object.hasOwn(args, 'to');
  if (!hasDepthArgs) {
    // 兼容旧合成无参 `[focusOut]` 近似语义。
    return { kind: 'op', op: { op: 'actor.focus', slots: [], dimOthers: true }, mapped: 'approx' };
  }
  const target: 'bg' | 'char' | 'cg' | 'cgitem' =
    rawType === 'char' || rawType === 'cg' || rawType === 'cgitem' ? rawType : 'bg';
  const id = firstString(args, ['id']);
  const rawFrom = asFiniteNumber(pickArg(args, ['from']));
  const rawTo = asFiniteNumber(pickArg(args, ['to']));
  const durationMs = readTimeMs(args, ['durationms', 'fadems'], ['duration', 'fadetime']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'focusout.duration 非法' };
  }
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'camera.focusout',
      target,
      ...(id === undefined ? {} : { id }),
      ...(rawFrom === undefined ? {} : { from: clamp01(rawFrom) }),
      to: clamp01(rawTo ?? 0),
      durationMs: durationMs ?? 400,
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function parsePositiveList(raw: unknown): number[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? [raw] : undefined;
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  const parts = raw
    .split(/[/;,\s]+/u)
    .map((token) => asFiniteNumber(token))
    .filter((value): value is number => value !== undefined && value > 0);
  return parts.length > 0 ? parts : undefined;
}

function parseInitPosMode(
  raw: unknown,
): 'default' | 'center' | 'upperleft' | 'lowercenter' | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const lower = raw.trim().toLowerCase();
  if (
    lower === 'default' ||
    lower === 'center' ||
    lower === 'upperleft' ||
    lower === 'lowercenter'
  ) {
    return lower;
  }
  return undefined;
}

function mapLargeBg(cmd: DslCommand, args: DslArgs): MapOutcome {
  const layout: 'large' | 'vertical' | 'grid' =
    cmd.name === 'verticalbg' ? 'vertical' : cmd.name === 'gridbg' ? 'grid' : 'large';
  const rawGroup = firstString(args, ['imagegroup', 'image', 'images']);
  const images =
    rawGroup === undefined
      ? []
      : rawGroup
          .split(/[/;,\s]+/u)
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
  const solidWidths = parsePositiveList(pickArg(args, ['solidwidth']));
  const solidHeights = parsePositiveList(pickArg(args, ['solidheight']));
  const initPosMode = parseInitPosMode(pickArg(args, ['initposmode']));
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y']));
  const xScale = readOptionalScale(pickArg(args, ['xscale']));
  const yScale = readOptionalScale(pickArg(args, ['yscale']));
  if (xScale === 'invalid' || yScale === 'invalid') {
    return { kind: 'invalid', reason: 'largeBg 缩放参数非法' };
  }
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'largeBg.fadetime 非法' };
  }
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'stage.largeBg',
      images,
      layout,
      ...(solidWidths === undefined ? {} : { solidWidths }),
      ...(solidHeights === undefined ? {} : { solidHeights }),
      ...(initPosMode === undefined ? {} : { initPosMode }),
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(xScale === undefined ? {} : { xScale }),
      ...(yScale === undefined ? {} : { yScale }),
      fadeMs: fadeMs ?? 0,
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapLargeBgTween(args: DslArgs): MapOutcome {
  const durationMs = readTimeMs(args, ['durationms', 'fadems'], ['duration', 'fadetime']);
  if (durationMs === 'invalid') {
    return { kind: 'invalid', reason: 'largeBgTween.duration 非法' };
  }
  const xFrom = asFiniteNumber(pickArg(args, ['xfrom']));
  const xTo = asFiniteNumber(pickArg(args, ['xto']));
  const yFrom = asFiniteNumber(pickArg(args, ['yfrom']));
  const yTo = asFiniteNumber(pickArg(args, ['yto']));
  const xScaleFrom = readOptionalScale(pickArg(args, ['xscalefrom']));
  const xScaleTo = readOptionalScale(pickArg(args, ['xscaleto']));
  const yScaleFrom = readOptionalScale(pickArg(args, ['yscalefrom']));
  const yScaleTo = readOptionalScale(pickArg(args, ['yscaleto']));
  if (
    xScaleFrom === 'invalid' ||
    xScaleTo === 'invalid' ||
    yScaleFrom === 'invalid' ||
    yScaleTo === 'invalid'
  ) {
    return { kind: 'invalid', reason: 'largeBgTween 缩放参数非法' };
  }
  const ease = firstString(args, ['ease']);
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'stage.largeBgTween',
      ...(xFrom === undefined ? {} : { xFrom }),
      ...(xTo === undefined ? {} : { xTo }),
      ...(yFrom === undefined ? {} : { yFrom }),
      ...(yTo === undefined ? {} : { yTo }),
      ...(xScaleFrom === undefined ? {} : { xScaleFrom }),
      ...(xScaleTo === undefined ? {} : { xScaleTo }),
      ...(yScaleFrom === undefined ? {} : { yScaleFrom }),
      ...(yScaleTo === undefined ? {} : { yScaleTo }),
      durationMs: durationMs ?? 0,
      ...(ease === undefined ? {} : { ease }),
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapImageRotate(args: DslArgs): MapOutcome {
  const angle = asFiniteNumber(pickArg(args, ['angle'])) ?? 0;
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'imageRotate.fadetime 非法' };
  }
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'stage.imageRotate',
      angle,
      fadeMs: fadeMs ?? 0,
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapCgItem(cmd: DslCommand, args: DslArgs): MapOutcome {
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['aduration', 'fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'cgItem.fadetime 非法' };
  }
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  if (cmd.name === 'hidecgitem') {
    return {
      kind: 'op',
      op: {
        op: 'stage.cgItem',
        image: null,
        fadeMs: fadeMs ?? 0,
        ...(block === undefined ? {} : { block }),
      },
      mapped: 'mapped',
    };
  }
  const image = firstString(args, ['image', 'id', 'name']) ?? null;
  const layer = asFiniteNumber(pickArg(args, ['layer']));
  const pfrom = parsePair(pickArg(args, ['pfrom']));
  const pto = parsePair(pickArg(args, ['pto']));
  const x = pto?.x ?? pfrom?.x ?? asFiniteNumber(pickArg(args, ['x']));
  const y = pto?.y ?? pfrom?.y ?? asFiniteNumber(pickArg(args, ['y']));
  const rawAFrom = asFiniteNumber(pickArg(args, ['afrom']));
  const rawATo = asFiniteNumber(pickArg(args, ['ato']));
  return {
    kind: 'op',
    op: {
      op: 'stage.cgItem',
      image,
      ...(layer === undefined ? {} : { layer: Math.trunc(layer) }),
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(pfrom !== undefined && pto !== undefined ? { fromX: pfrom.x, fromY: pfrom.y } : {}),
      ...(rawAFrom === undefined ? {} : { alphaFrom: clamp01(rawAFrom) }),
      ...(rawATo === undefined ? {} : { alphaTo: clamp01(rawATo) }),
      fadeMs: fadeMs ?? 0,
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapCharacterCutin(args: DslArgs): MapOutcome {
  const widgetId = firstString(args, ['widgetid', 'id']) ?? '1';
  const portraitId = firstString(args, ['name', 'portrait']) ?? null;
  const width = asFiniteNumber(pickArg(args, ['width']));
  const offsetX = asFiniteNumber(pickArg(args, ['offsetx', 'x']));
  const offsetY = asFiniteNumber(pickArg(args, ['offsety', 'y']));
  const fadeStyle = firstString(args, ['fadestyle']);
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'characterCutin.fadetime 非法' };
  }
  const block = asBoolean(pickArg(args, ['block', 'isblock']));
  return {
    kind: 'op',
    op: {
      op: 'stage.cutin',
      widgetId,
      portraitId,
      ...(width !== undefined && width > 0 ? { width } : {}),
      ...(offsetX === undefined ? {} : { offsetX }),
      ...(offsetY === undefined ? {} : { offsetY }),
      ...(fadeStyle === undefined ? {} : { fadeStyle }),
      fadeMs: fadeMs ?? 400,
      ...(block === undefined ? {} : { block }),
    },
    mapped: 'mapped',
  };
}

function mapInterlude(args: DslArgs): MapOutcome {
  const channel = Math.trunc(asFiniteNumber(pickArg(args, ['channel'])) ?? 1);
  const clear = asBoolean(pickArg(args, ['clear']));
  const size = parsePair(pickArg(args, ['size']));
  const offset = parsePair(pickArg(args, ['offset']));
  const pto = parsePair(pickArg(args, ['pto'])) ?? parsePair(pickArg(args, ['pfrom']));
  const portraitId = firstString(args, ['name']);
  const rawAlpha = asFiniteNumber(pickArg(args, ['a', 'ato']));
  const fadeMs = readTimeMs(args, ['fadems', 'durationms'], ['duration', 'tsduration', 'fadetime']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'interlude.duration 非法' };
  }
  return {
    kind: 'op',
    op: {
      op: 'stage.interlude',
      channel,
      ...(clear === undefined ? {} : { clear }),
      ...(size !== undefined && size.x > 0 && size.y > 0 ? { sizeW: size.x, sizeH: size.y } : {}),
      ...(offset === undefined ? {} : { offsetX: offset.x, offsetY: offset.y }),
      ...(portraitId === undefined ? {} : { portraitId }),
      ...(pto === undefined ? {} : { x: pto.x, y: pto.y }),
      ...(rawAlpha === undefined ? {} : { alpha: clamp01(rawAlpha) }),
      ...(fadeMs === undefined ? {} : { fadeMs }),
    },
    mapped: 'mapped',
  };
}

function mapAnimText(cmd: DslCommand, args: DslArgs, context: CompileContext): MapOutcome {
  if (cmd.name === 'animtextclean') {
    return { kind: 'op', op: { op: 'text.anim', text: null }, mapped: 'mapped' };
  }
  const trailing = context.dialogueByLine.get(cmd.line);
  const rawText = firstString(args, ['text']) ?? trailing?.text ?? null;
  const text =
    rawText === null
      ? null
      : unescapeStoryText(rawText)
          .replace(/<p(?:\s*=\s*[^<>]+)?>/giu, '\n')
          .replace(/^\n+|\n+$/gu, '');
  if (trailing !== undefined) {
    context.consumedLines.add(cmd.line);
  }
  const id = firstString(args, ['id']);
  const pos = parsePair(pickArg(args, ['pos']));
  const style = firstString(args, ['style', 'name']);
  return {
    kind: 'op',
    op: {
      op: 'text.anim',
      ...(id === undefined ? {} : { id }),
      text: text !== null && text.length > 0 ? text : null,
      ...(pos === undefined ? {} : { x: pos.x, y: pos.y }),
      ...(style === undefined ? {} : { style }),
    },
    mapped: 'mapped',
  };
}

function mapTheater(args: DslArgs): MapOutcome {
  const enabled = asBoolean(pickArg(args, ['mode', 'enable', 'enabled'])) ?? false;
  return { kind: 'op', op: { op: 'flow.theater', enabled }, mapped: 'mapped' };
}

function mapLabel(cmd: DslCommand, args: DslArgs): MapOutcome {
  const id = firstString(args, ['id', 'name', 'label']) ?? cmd.positional[0];
  if (id === undefined) {
    return { kind: 'none' };
  }
  return { kind: 'op', op: { op: 'flow.label', id }, mapped: 'mapped' };
}

function mapWarp(cmd: DslCommand, args: DslArgs): MapOutcome {
  const target = firstString(args, ['target', 'name', 'id', 'label']) ?? cmd.positional[0];
  if (target === undefined) {
    return { kind: 'none' };
  }
  return { kind: 'op', op: { op: 'flow.warp', target }, mapped: 'mapped' };
}

function mapBgEffect(cmd: DslCommand, args: DslArgs): MapOutcome {
  const name = firstString(args, ['name', 'id']) ?? cmd.positional[0] ?? null;
  const layer = asFiniteNumber(pickArg(args, ['layer']));
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y']));
  const fadeMs = readTimeMs(args, ['fadems'], ['fadetime', 'duration']);
  if (fadeMs === 'invalid') {
    return { kind: 'invalid', reason: 'bgeffect.fadetime 非法' };
  }
  const flip = asBoolean(pickArg(args, ['flip']));
  return {
    kind: 'op',
    op: {
      op: 'stage.bgEffect',
      name,
      ...(layer === undefined ? {} : { layer: Math.trunc(layer) }),
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(fadeMs === undefined ? {} : { fadeMs }),
      ...(flip === undefined ? {} : { flip }),
    },
    mapped: 'mapped',
  };
}

function mapEffect(cmd: DslCommand, args: DslArgs): MapOutcome {
  const name = firstString(args, ['name', 'id']) ?? cmd.positional[0] ?? null;
  const layer = asFiniteNumber(pickArg(args, ['layer']));
  const x = asFiniteNumber(pickArg(args, ['x']));
  const y = asFiniteNumber(pickArg(args, ['y', 'ypos']));
  const roz = asFiniteNumber(pickArg(args, ['roz']));
  const delayMs = readTimeMs(args, ['delayms'], ['delay']);
  if (delayMs === 'invalid') {
    return { kind: 'invalid', reason: 'effect.delay 非法' };
  }
  return {
    kind: 'op',
    op: {
      op: 'stage.effect',
      name,
      ...(layer === undefined ? {} : { layer: Math.trunc(layer) }),
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(roz === undefined ? {} : { roz }),
      ...(delayMs === undefined ? {} : { delayMs }),
    },
    mapped: 'mapped',
  };
}

/** 明确静默跳过的非 AVG 战斗/教程/生息演算宿主指令与官方笔误标签。 */
const SILENT_SKIP_PREFIXES = [
  'battle.',
  'sandboxv2.',
  'sandboxv3.',
  'crisisv2.',
  'autochess.',
  'building.',
  'carving.',
] as const;

const SILENT_SKIP_COMMANDS = new Set<string>([
  'focusparam',
  'skipnode',
  'skiptothis',
  'skiptoend',
  'avgdisplay',
  'cgitemshake',
  'stickertween',
  'timersticker',
  'timerclear',
  'spellsticker',
  'spellstickerclear',
  'tutorial',
  'inputblocker',
  'narration',
  'playanim',
  'withdraw',
  'camerafocusto',
  'resetcamera',
  'summonenemy',
  'summontrap',
  'div',
  'delat',
  'palysound',
  'dealy',
  'delau',
  'daley',
  'delya',
  'stopmucis',
  'musicvolune',
  'dialo',
  'delayt',
  'chaa',
  'charslsot',
  'dialogs',
  'dalay',
  'delay9ti',
  'duration',
  'fadetime',
]);

type OpBuilder = (cmd: DslCommand, args: DslArgs, context: CompileContext) => MapOutcome;

/** IR op → 参数构造器；`quality` 由映射表统一决定，这里只负责把参数收窄。 */
const OP_BUILDERS: Partial<Record<StageOpName, OpBuilder>> = {
  'stage.background': (cmd, args) => mapBackground(cmd, args),
  'stage.backgroundTween': (_cmd, args) => mapLayerTween('stage.backgroundTween', args),
  'stage.largeBg': (cmd, args) => mapLargeBg(cmd, args),
  'stage.largeBgTween': (_cmd, args) => mapLargeBgTween(args),
  'stage.image': (cmd, args) => mapImage(cmd, args),
  'stage.imageTween': (_cmd, args) => mapLayerTween('stage.imageTween', args),
  'stage.imageRotate': (_cmd, args) => mapImageRotate(args),
  'stage.cgItem': (cmd, args) => mapCgItem(cmd, args),
  'stage.cutin': (_cmd, args) => mapCharacterCutin(args),
  'stage.interlude': (_cmd, args) => mapInterlude(args),
  'stage.itemShow': (cmd, args) => mapShowItem(cmd, args),
  'stage.itemHide': (_cmd, args) => mapHideItem(args),
  'stage.bgEffect': (cmd, args) => mapBgEffect(cmd, args),
  'stage.effect': (cmd, args) => mapEffect(cmd, args),
  'actor.enter': (cmd, args) => mapCharacter(cmd, args),
  'actor.pose': (_cmd, args) => mapCharacterAction(args),
  'actor.action': (_cmd, args) => mapCharacterAction(args),
  'actor.exit': (_cmd, args) => mapExit(args),
  'actor.focus': (cmd, args) => (cmd.name === 'focus' ? mapFocus(cmd, args) : mapFocusOut(args)),
  'camera.shake': (_cmd, args) => mapCameraShake(args),
  'camera.zoom': (_cmd, args) => mapCameraZoom(args),
  'camera.effect': (_cmd, args) => mapCameraEffect(args),
  'camera.focusout': (_cmd, args) => mapFocusOut(args),
  'screen.fade': (cmd) => mapBlack(cmd.name === 'blackstart' ? 'out' : 'in'),
  'screen.flash': (_cmd, args) => mapFlash(args),
  'screen.blocker': (_cmd, args) => mapBlocker(args),
  'screen.curtain': (_cmd, args) => mapCurtain(args),
  'text.say': (cmd, args, context) => mapText(cmd, args, context),
  'text.multiline': (cmd, args, context) => mapMultiline(cmd, args, context),
  'text.subtitle': (_cmd, args) => mapSubtitle(args),
  'text.sticker': (_cmd, args) => mapSticker(args),
  'text.stickerClear': () => ({ kind: 'op', op: { op: 'text.stickerClear' }, mapped: 'mapped' }),
  'text.anim': (cmd, args, context) => mapAnimText(cmd, args, context),
  'ui.dialog': (cmd, args, context) => mapDialog(cmd, args, context),
  'ui.popup': (cmd, args, context) => mapPopupDialog(cmd, args, context),
  'audio.bgm': (cmd, args) => mapPlayMusic(cmd, args),
  'audio.bgmVolume': (_cmd, args) => mapMusicVolume(args),
  'audio.stopBgm': (_cmd, args) => mapStopMusic(args),
  'audio.sfx': (cmd, args) => mapPlaySound(cmd, args),
  'audio.stopSfx': (_cmd, args) => mapStopSound(args),
  'audio.sfxVolume': (_cmd, args) => mapSoundVolume(args),
  'ctrl.delay': (_cmd, args) => mapDelay(args),
  'ctrl.block': (_cmd, args) => mapBlock(args),
  'flow.decision': (_cmd, args) => mapDecision(args),
  'flow.predicate': (_cmd, args) => mapPredicate(args),
  'flow.theater': (_cmd, args) => mapTheater(args),
  'flow.label': (cmd, args) => mapLabel(cmd, args),
  'flow.warp': (cmd, args) => mapWarp(cmd, args),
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
  if (cmd.name === 'header') {
    const title = firstString(args, ['title', 'location']);
    if (title !== undefined) {
      const subtitle = firstString(args, ['subtitle', 'time', 'sub']);
      return {
        kind: 'op',
        op: {
          op: 'ui.location',
          title: unescapeStoryText(title),
          ...(subtitle === undefined ? {} : { subtitle: unescapeStoryText(subtitle) }),
        },
        mapped: 'mapped',
      };
    }
    return { kind: 'none' };
  }
  if (
    SILENT_SKIP_COMMANDS.has(cmd.name) ||
    SILENT_SKIP_PREFIXES.some((prefix) => cmd.name.startsWith(prefix))
  ) {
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
  if (
    outcome.kind === 'op' &&
    mapping.quality === 'approx' &&
    outcome.op.op !== 'camera.focusout'
  ) {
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
  const dialogueByLine = new Map<number, DslDialogue>();
  for (const item of parsed.dialogue) {
    dialogueByLine.set(item.line, item);
  }
  const textLines = new Set<number>();
  const context: CompileContext = {
    speaker: null,
    dialogueByLine,
    consumedLines: textLines,
  };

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
      const dialogueText = unescapeStoryText(event.dialogue.text);
      const op: StageOp =
        speaker === null
          ? { op: 'text.narrate', text: dialogueText }
          : { op: 'text.say', speaker, text: dialogueText };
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
