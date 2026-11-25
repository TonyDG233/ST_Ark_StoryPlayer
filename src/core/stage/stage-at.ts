/**
 * 舞台状态折叠：把不可变的 StageOp 序列按 slice 折叠成可渲染的确定性状态。
 * 纯函数；输入 op / corrections 永不被修改，非法 op 一律忽略并保留上一状态。
 */

import type { StageOp } from '../ir/schema';

export interface ActorState {
  slot: number;
  portraitId: string;
  expr?: string;
  x?: number;
  y?: number;
  scale?: number;
  focused: boolean;
  dimmed: boolean;
}

export interface BlockerState {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface LayerTransformState {
  x: number;
  y: number;
  xScale: number;
  yScale: number;
}

export interface CameraEffectState {
  grayscale: number;
  inverse: number;
  chaos: number;
}

export interface CurtainSlotState {
  direction: number;
  fill: number;
  alpha: number;
  grad: boolean;
}

export interface OverlayTextState {
  text: string;
  x?: number;
  y?: number;
  width?: number;
  size?: number;
  alignment?: 'left' | 'center' | 'right';
}

export interface ItemShowState {
  image: string;
  fadeStyle?: string;
  offsetX?: number;
  offsetY?: number;
  width?: number;
}

export interface PopupState {
  head?: string;
  text: string;
  x?: number;
  y?: number;
  style?: string;
}

export interface BgEffectState {
  name: string;
  layer?: number;
  x?: number;
  y?: number;
}

export interface StageState {
  background: string | null;
  backgroundTransform?: LayerTransformState;
  image: string | null;
  imageTransform?: LayerTransformState;
  item?: ItemShowState | null;
  bgEffects?: Record<string, BgEffectState>;
  actors: (ActorState | null)[];
  camera: {
    zoom: number;
    shake: { amplitude: number; durationMs: number } | null;
    effect?: CameraEffectState;
  };
  screen: {
    fade: 'none' | 'in' | 'out';
    flash: number;
    blocker: BlockerState | null;
    curtains?: Record<number, CurtainSlotState>;
  };
  audio: { bgm: string | null; bgmIntro?: string | null; bgmVolume?: number; sfx: string[] };
  subtitle?: OverlayTextState | null;
  stickers?: Record<string, OverlayTextState>;
  popup?: PopupState | null;
  lastText: { kind: 'say' | 'narrate'; speaker?: string; text: string } | null;
  dialogVisible: boolean;
  dialogHead?: string | null;
}

function createInitialState(): StageState {
  return {
    background: null,
    image: null,
    actors: [null, null, null, null],
    camera: { zoom: 1, shake: null },
    screen: { fade: 'none', flash: 0, blocker: null },
    audio: { bgm: null, sfx: [] },
    lastText: null,
    dialogVisible: false,
  };
}

export const INITIAL_STAGE_STATE: StageState = createInitialState();

const SLOT_COUNT = 4;

function isValidSlot(slot: unknown): slot is number {
  return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot < SLOT_COUNT;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function makeActor(op: Extract<StageOp, { op: 'actor.enter' }>): ActorState {
  const actor: ActorState = {
    slot: op.slot,
    portraitId: op.portraitId,
    focused: false,
    dimmed: false,
  };
  if (op.expr !== undefined) {
    actor.expr = op.expr;
  }
  if (op.x !== undefined) {
    actor.x = op.x;
  }
  if (op.y !== undefined) {
    actor.y = op.y;
  }
  if (op.scale !== undefined) {
    actor.scale = op.scale;
  }
  return actor;
}

function applyOp(state: StageState, op: StageOp): void {
  switch (op.op) {
    case 'stage.background': {
      if (op.id === null) {
        state.background = null;
        delete state.backgroundTransform;
      } else if (isNonEmptyString(op.id)) {
        state.background = op.id;
        if (
          op.x !== undefined ||
          op.y !== undefined ||
          op.xScale !== undefined ||
          op.yScale !== undefined
        ) {
          state.backgroundTransform = {
            x: op.x ?? 0,
            y: op.y ?? 0,
            xScale: op.xScale ?? 1,
            yScale: op.yScale ?? 1,
          };
        } else {
          delete state.backgroundTransform;
        }
      }
      return;
    }
    case 'stage.backgroundTween': {
      const prev = state.backgroundTransform ?? { x: 0, y: 0, xScale: 1, yScale: 1 };
      state.backgroundTransform = {
        x: op.xTo ?? op.xFrom ?? prev.x,
        y: op.yTo ?? op.yFrom ?? prev.y,
        xScale: op.xScaleTo ?? op.xScaleFrom ?? prev.xScale,
        yScale: op.yScaleTo ?? op.yScaleFrom ?? prev.yScale,
      };
      return;
    }
    case 'stage.image': {
      if (op.id === null) {
        state.image = null;
        delete state.imageTransform;
      } else if (isNonEmptyString(op.id)) {
        state.image = op.id;
        if (
          op.x !== undefined ||
          op.y !== undefined ||
          op.xScale !== undefined ||
          op.yScale !== undefined
        ) {
          state.imageTransform = {
            x: op.x ?? 0,
            y: op.y ?? 0,
            xScale: op.xScale ?? 1,
            yScale: op.yScale ?? 1,
          };
        } else {
          delete state.imageTransform;
        }
      }
      return;
    }
    case 'stage.imageTween': {
      const prev = state.imageTransform ?? { x: 0, y: 0, xScale: 1, yScale: 1 };
      state.imageTransform = {
        x: op.xTo ?? op.xFrom ?? prev.x,
        y: op.yTo ?? op.yFrom ?? prev.y,
        xScale: op.xScaleTo ?? op.xScaleFrom ?? prev.xScale,
        yScale: op.yScaleTo ?? op.yScaleFrom ?? prev.yScale,
      };
      return;
    }
    case 'stage.itemShow': {
      state.item = {
        image: op.image,
        ...(op.fadeStyle === undefined ? {} : { fadeStyle: op.fadeStyle }),
        ...(op.offsetX === undefined ? {} : { offsetX: op.offsetX }),
        ...(op.offsetY === undefined ? {} : { offsetY: op.offsetY }),
        ...(op.width === undefined ? {} : { width: op.width }),
      };
      return;
    }
    case 'stage.itemHide': {
      delete state.item;
      return;
    }
    case 'stage.bgEffect': {
      if (op.name === null) {
        if (op.layer !== undefined && state.bgEffects !== undefined) {
          for (const [k, v] of Object.entries(state.bgEffects)) {
            if ((v.layer ?? 1) === op.layer) {
              delete state.bgEffects[k];
            }
          }
          if (Object.keys(state.bgEffects).length === 0) {
            delete state.bgEffects;
          }
        } else {
          delete state.bgEffects;
        }
        return;
      }
      const key = `${op.layer ?? 1}:${op.name.toLowerCase()}`;
      state.bgEffects = {
        ...(state.bgEffects ?? {}),
        [key]: {
          name: op.name,
          ...(op.layer === undefined ? {} : { layer: op.layer }),
          ...(op.x === undefined ? {} : { x: op.x }),
          ...(op.y === undefined ? {} : { y: op.y }),
        },
      };
      return;
    }
    case 'stage.effect': {
      return;
    }
    case 'actor.enter': {
      if (!isValidSlot(op.slot) || !isNonEmptyString(op.portraitId)) {
        return;
      }
      state.actors[op.slot] = makeActor(op);
      return;
    }
    case 'actor.pose': {
      if (!isValidSlot(op.slot)) {
        return;
      }
      const current = state.actors[op.slot];
      if (current === null || current === undefined) {
        return;
      }
      const next: ActorState = { ...current };
      if (isNonEmptyString(op.portraitId)) {
        next.portraitId = op.portraitId;
      }
      if (isNonEmptyString(op.expr)) {
        next.expr = op.expr;
      }
      state.actors[op.slot] = next;
      return;
    }
    case 'actor.action': {
      if (!isValidSlot(op.slot)) {
        return;
      }
      if (op.action === 'exit') {
        state.actors[op.slot] = null;
        return;
      }
      const current = state.actors[op.slot];
      if (current === null || current === undefined) {
        return;
      }
      const next: ActorState = { ...current };
      if (op.action === 'move') {
        if (op.x !== undefined) {
          next.x = op.x;
        }
        if (op.y !== undefined) {
          next.y = op.y;
        }
      }
      if (op.scale !== undefined) {
        next.scale = op.scale;
      }
      state.actors[op.slot] = next;
      return;
    }
    case 'actor.exit': {
      if (isValidSlot(op.slot)) {
        state.actors[op.slot] = null;
      }
      return;
    }
    case 'actor.focus': {
      if (!Array.isArray(op.slots)) {
        return;
      }
      const focusedSlots = new Set<number>();
      for (const slot of op.slots) {
        if (isValidSlot(slot)) {
          focusedSlots.add(slot);
        }
      }
      const dimOthers = op.dimOthers === true;
      for (let slot = 0; slot < state.actors.length; slot += 1) {
        const actor = state.actors[slot];
        if (actor === null || actor === undefined) {
          continue;
        }
        const focused = focusedSlots.has(slot);
        state.actors[slot] = { ...actor, focused, dimmed: dimOthers && !focused };
      }
      return;
    }
    case 'camera.shake': {
      if (isNonNegativeFinite(op.amplitude) && isNonNegativeFinite(op.durationMs)) {
        state.camera.shake = { amplitude: op.amplitude, durationMs: op.durationMs };
      }
      return;
    }
    case 'camera.zoom': {
      if (typeof op.scale === 'number' && Number.isFinite(op.scale) && op.scale > 0) {
        state.camera.zoom = op.scale;
      }
      return;
    }
    case 'camera.effect': {
      const prev = state.camera.effect ?? { grayscale: 0, inverse: 0, chaos: 0 };
      const next: CameraEffectState = { ...prev };
      if (op.effect === 'colorinverse') {
        next.inverse = op.amount;
      } else if (op.effect === 'grayscale') {
        next.grayscale = op.keep === true ? op.amount : 0;
      } else if (op.effect === 'chaos') {
        next.chaos = op.keep === true ? op.amount : 0;
      }
      if (next.grayscale === 0 && next.inverse === 0 && next.chaos === 0) {
        delete state.camera.effect;
      } else {
        state.camera.effect = next;
      }
      return;
    }
    case 'screen.fade': {
      if (op.direction === 'in' || op.direction === 'out') {
        state.screen.fade = op.direction;
      }
      return;
    }
    case 'screen.flash': {
      if (isNonNegativeFinite(op.durationMs)) {
        state.screen.flash = op.durationMs;
      }
      return;
    }
    case 'screen.blocker': {
      state.screen.blocker = op.a <= 0 ? null : { r: op.r, g: op.g, b: op.b, a: op.a };
      return;
    }
    case 'screen.curtain': {
      if (op.direction < 0) {
        delete state.screen.curtains;
        return;
      }
      const fill = op.fillTo ?? op.fillFrom ?? 0;
      const alpha = op.alpha ?? 1;
      if (fill <= 0.001 || alpha <= 0.001) {
        if (state.screen.curtains !== undefined) {
          delete state.screen.curtains[op.direction];
          if (Object.keys(state.screen.curtains).length === 0) {
            delete state.screen.curtains;
          }
        }
        return;
      }
      state.screen.curtains = {
        ...(state.screen.curtains ?? {}),
        [op.direction]: { direction: op.direction, fill, alpha, grad: op.grad === true },
      };
      return;
    }
    case 'text.say': {
      if (isNonEmptyString(op.speaker) && isNonEmptyString(op.text)) {
        state.lastText = { kind: 'say', speaker: op.speaker, text: op.text };
        state.dialogVisible = true;
        delete state.popup;
      }
      return;
    }
    case 'text.narrate': {
      if (isNonEmptyString(op.text)) {
        state.lastText = { kind: 'narrate', text: op.text };
        state.dialogVisible = true;
        delete state.popup;
      }
      return;
    }
    case 'text.multiline': {
      const prevText = state.lastText?.text ?? '';
      const combined = prevText.length > 0 ? `${prevText}${op.text}` : op.text;
      state.lastText =
        op.speaker !== undefined
          ? { kind: 'say', speaker: op.speaker, text: combined }
          : { kind: 'narrate', text: combined };
      state.dialogVisible = true;
      return;
    }
    case 'text.subtitle': {
      if (op.text === null) {
        delete state.subtitle;
      } else {
        state.subtitle = {
          text: op.text,
          ...(op.x === undefined ? {} : { x: op.x }),
          ...(op.y === undefined ? {} : { y: op.y }),
          ...(op.width === undefined ? {} : { width: op.width }),
          ...(op.size === undefined ? {} : { size: op.size }),
          ...(op.alignment === undefined ? {} : { alignment: op.alignment }),
        };
      }
      return;
    }
    case 'text.sticker': {
      if (op.text === null) {
        if (state.stickers !== undefined) {
          delete state.stickers[op.id];
          if (Object.keys(state.stickers).length === 0) {
            delete state.stickers;
          }
        }
        return;
      }
      const nextStickers = op.multi === false ? {} : { ...(state.stickers ?? {}) };
      nextStickers[op.id] = {
        text: op.text,
        ...(op.x === undefined ? {} : { x: op.x }),
        ...(op.y === undefined ? {} : { y: op.y }),
        ...(op.width === undefined ? {} : { width: op.width }),
        ...(op.size === undefined ? {} : { size: op.size }),
        ...(op.alignment === undefined ? {} : { alignment: op.alignment }),
      };
      state.stickers = nextStickers;
      return;
    }
    case 'text.stickerClear': {
      delete state.stickers;
      return;
    }
    case 'ui.popup': {
      state.popup = {
        ...(op.head === undefined ? {} : { head: op.head }),
        text: op.text,
        ...(op.x === undefined ? {} : { x: op.x }),
        ...(op.y === undefined ? {} : { y: op.y }),
        ...(op.style === undefined ? {} : { style: op.style }),
      };
      return;
    }
    case 'audio.bgm': {
      if (isNonEmptyString(op.key)) {
        state.audio.bgm = op.key;
        state.audio.bgmIntro = op.intro ?? null;
        if (op.volume !== undefined) {
          state.audio.bgmVolume = op.volume;
        }
      }
      return;
    }
    case 'audio.bgmVolume': {
      state.audio.bgmVolume = op.volume;
      return;
    }
    case 'audio.stopBgm': {
      state.audio.bgm = null;
      delete state.audio.bgmIntro;
      return;
    }
    case 'audio.sfx': {
      if (isNonEmptyString(op.key)) {
        state.audio.sfx.push(op.key);
      }
      return;
    }
    case 'audio.stopSfx':
    case 'audio.sfxVolume':
      return;
    case 'ui.dialog': {
      state.dialogVisible = op.visible;
      if (op.head !== undefined) {
        state.dialogHead = op.head;
      } else if (!op.visible) {
        delete state.dialogHead;
      }
      if (!op.visible) {
        state.lastText = null;
        delete state.popup;
      }
      return;
    }
    case 'stage.imageRotate':
    case 'stage.largeBg':
    case 'stage.largeBgTween':
    case 'stage.cgItem':
    case 'stage.cutin':
    case 'stage.interlude':
    case 'camera.focusout':
    case 'text.anim':
    case 'flow.theater':
    case 'flow.label':
    case 'flow.warp':
    case 'ctrl.delay':
    case 'ctrl.block':
    case 'flow.decision':
    case 'flow.predicate':
      return;
    default:
      return;
  }
}

/** 折叠数组下标 <= slice 的全部 op（slice 即 op 在序列中的位置）。 */
export function stageAt(ops: readonly StageOp[], slice: number): StageState {
  const state = createInitialState();
  const limit = Number.isNaN(slice) ? -1 : slice;
  for (let index = 0; index < ops.length; index += 1) {
    if (index > limit) {
      break;
    }
    const op = ops[index];
    if (op !== undefined) {
      applyOp(state, op);
    }
  }
  return state;
}

/** 等价于 stageAt(ops, Infinity)。 */
export function foldStage(ops: readonly StageOp[]): StageState {
  return stageAt(ops, Number.POSITIVE_INFINITY);
}

export type StageCorrectionPatch = {
  slice: number;
  patch: Partial<{ background: string | null; bgm: string | null }> & {
    actors?: Record<string, Partial<ActorState> | null>;
  };
};

function cloneStageState(state: StageState): StageState {
  return {
    background: state.background,
    ...(state.backgroundTransform === undefined
      ? {}
      : { backgroundTransform: { ...state.backgroundTransform } }),
    image: state.image,
    ...(state.imageTransform === undefined ? {} : { imageTransform: { ...state.imageTransform } }),
    ...(state.item === undefined ? {} : { item: state.item === null ? null : { ...state.item } }),
    ...(state.bgEffects === undefined
      ? {}
      : {
          bgEffects: Object.fromEntries(
            Object.entries(state.bgEffects).map(([k, v]) => [k, { ...v }]),
          ),
        }),
    actors: state.actors.map((actor) => (actor === null ? null : { ...actor })),
    camera: {
      zoom: state.camera.zoom,
      shake:
        state.camera.shake === null
          ? null
          : { amplitude: state.camera.shake.amplitude, durationMs: state.camera.shake.durationMs },
      ...(state.camera.effect === undefined ? {} : { effect: { ...state.camera.effect } }),
    },
    screen: {
      fade: state.screen.fade,
      flash: state.screen.flash,
      blocker: state.screen.blocker === null ? null : { ...state.screen.blocker },
      ...(state.screen.curtains === undefined
        ? {}
        : {
            curtains: Object.fromEntries(
              Object.entries(state.screen.curtains).map(([k, v]) => [k, { ...v }]),
            ),
          }),
    },
    audio: {
      bgm: state.audio.bgm,
      ...(state.audio.bgmIntro === undefined ? {} : { bgmIntro: state.audio.bgmIntro }),
      ...(state.audio.bgmVolume === undefined ? {} : { bgmVolume: state.audio.bgmVolume }),
      sfx: [...state.audio.sfx],
    },
    ...(state.subtitle === undefined
      ? {}
      : { subtitle: state.subtitle === null ? null : { ...state.subtitle } }),
    ...(state.stickers === undefined
      ? {}
      : {
          stickers: Object.fromEntries(
            Object.entries(state.stickers).map(([k, v]) => [k, { ...v }]),
          ),
        }),
    ...(state.popup === undefined
      ? {}
      : { popup: state.popup === null ? null : { ...state.popup } }),
    lastText: state.lastText === null ? null : { ...state.lastText },
    dialogVisible: state.dialogVisible,
    ...(state.dialogHead === undefined ? {} : { dialogHead: state.dialogHead }),
  };
}

/** 按 slice 升序叠加人工修正；同 slice 后者覆盖前者。返回全新状态。 */
export function applyCorrections(
  state: StageState,
  corrections: readonly StageCorrectionPatch[],
): StageState {
  const next = cloneStageState(state);
  const ordered = [...corrections].sort((left, right) => left.slice - right.slice);

  for (const correction of ordered) {
    const { patch } = correction;
    if (patch.background !== undefined) {
      next.background = patch.background;
    }
    if (patch.bgm !== undefined) {
      next.audio.bgm = patch.bgm;
    }
    if (patch.actors === undefined) {
      continue;
    }
    for (const [key, actorPatch] of Object.entries(patch.actors)) {
      const slot = Number(key);
      if (!isValidSlot(slot)) {
        continue;
      }
      if (actorPatch === null) {
        next.actors[slot] = null;
        continue;
      }
      const current = next.actors[slot];
      if (current === null || current === undefined) {
        continue;
      }
      next.actors[slot] = { ...current, ...actorPatch, slot };
    }
  }

  return next;
}
