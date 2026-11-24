/**
 * 四槽位立绘层：IR 驱动的进入/换姿/退出/聚焦。
 * 立绘可走「RGB 底图 + alphaTex 蒙版」的 canvas 合成；合成只在可见 canvas 上
 * drawImage，不读取画布像素；任何异常降级为警告。
 */

import type { CharacterGeometry, GeometryTable } from '../core/data/geometry';
import type { StageOp } from '../core/ir/schema';
import type { AssetLoader } from './asset-loader';
import { computeActorBox, findCharacterGeometry, resolveSpriteKey, SLOT_POS } from './stage-layout';

export type SlotIndex = 0 | 1 | 2 | 3;

export type SpriteLevel = 'full' | 'partial' | 'static' | 'none';

export interface FaceRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 单张立绘的合成元数据；表情贴片仍以逻辑 id 表示，由 AssetResolver 解析。 */
export interface SpriteMetaEntry {
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
  readonly faceSize?: FaceRect;
  readonly exprLogicalIds?: Readonly<Record<string, string>>;
  readonly fallbackExprLogicalId?: string;
}

export type SpriteMeta = Readonly<Record<string, SpriteMetaEntry>>;

export interface SpriteCanvasContext {
  clearRect(x: number, y: number, width: number, height: number): void;
  setCompositeOperation(value: string): void;
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    image: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}

export interface SpriteCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly context: SpriteCanvasContext | null;
}

export interface CanvasFactory {
  create(width: number, height: number): SpriteCanvas;
}

export interface SpriteLayerOptions {
  doc: Document;
  loader: AssetLoader;
  canvasFactory?: CanvasFactory;
  spriteMeta?: SpriteMeta;
  geometry?: GeometryTable;
}

export interface SpriteApplyResult {
  readonly level: SpriteLevel;
  readonly warnings: readonly string[];
}

export interface SpriteSlotSnapshot {
  readonly slot: SlotIndex;
  readonly portraitId: string | null;
  readonly expr: string | null;
  readonly level: SpriteLevel;
  readonly focused: boolean;
  readonly dimmed: boolean;
}

export interface SpriteLayer {
  readonly element: HTMLElement;
  apply(ops: readonly StageOp[]): Promise<SpriteApplyResult>;
  focus(slots: readonly SlotIndex[], dimOthers?: boolean): void;
  getSlots(): readonly SpriteSlotSnapshot[];
  dispose(): void;
}

const SLOT_INDICES: readonly SlotIndex[] = [0, 1, 2, 3];
const FALLBACK_GEOMETRY: Pick<CharacterGeometry, 'size' | 'pos'> = {
  size: { x: 1024, y: 1024 },
  pos: { x: 0, y: 0 },
};
const LEVEL_RANK: Readonly<Record<SpriteLevel, number>> = {
  full: 4,
  partial: 3,
  static: 2,
  none: 1,
};

interface SlotState {
  readonly slot: SlotIndex;
  readonly element: HTMLElement;
  portraitId: string | null;
  expr: string | null;
  level: SpriteLevel;
  focused: boolean;
  dimmed: boolean;
  x: number;
  y: number;
  scale: number;
  token: number;
}

function createDefaultCanvasFactory(doc: Document): CanvasFactory {
  return {
    create(width, height) {
      const canvas = doc.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const raw = canvas.getContext('2d');
      if (raw === null) {
        return { canvas, context: null };
      }
      const context: SpriteCanvasContext = {
        clearRect: (x, y, w, h) => {
          raw.clearRect(x, y, w, h);
        },
        setCompositeOperation: (value) => {
          raw.globalCompositeOperation = value as GlobalCompositeOperation;
        },
        drawImage: ((...args: unknown[]) => {
          (raw.drawImage as unknown as (...rest: unknown[]) => void)(...args);
        }) as SpriteCanvasContext['drawImage'],
      };
      return { canvas, context };
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createSpriteLayer(options: SpriteLayerOptions): SpriteLayer {
  const { doc, loader } = options;
  const canvasFactory = options.canvasFactory ?? createDefaultCanvasFactory(doc);
  const meta: SpriteMeta = options.spriteMeta ?? {};
  const geometry = options.geometry;

  const element = doc.createElement('div');
  element.className = 'ark-sp-sprites';

  const slots = SLOT_INDICES.map((slot) => {
    const slotElement = doc.createElement('div');
    slotElement.className = 'ark-sp-sprite';
    slotElement.dataset.slot = String(slot);
    element.appendChild(slotElement);
    const state: SlotState = {
      slot,
      element: slotElement,
      portraitId: null,
      expr: null,
      level: 'none',
      focused: false,
      dimmed: false,
      x: 0,
      y: 0,
      scale: 1,
      token: 0,
    };
    return state;
  });

  /** portraitId → 槽位记忆，用于跨帧防瞬移。 */
  const memory = new Map<string, SlotIndex>();
  const stateOf = (slot: SlotIndex): SlotState => {
    const state = slots[slot];
    if (state === undefined) {
      throw new RangeError(`非法槽位：${slot}`);
    }
    return state;
  };

  function splitPortraitId(portraitId: string): {
    packId: string;
    diffToken: string | undefined;
  } {
    const hash = portraitId.indexOf('#');
    if (hash >= 0) {
      return { packId: portraitId.slice(0, hash), diffToken: portraitId.slice(hash + 1) };
    }
    return { packId: portraitId, diffToken: undefined };
  }

  function geometryFor(portraitId: string): CharacterGeometry | undefined {
    if (geometry === undefined) {
      return undefined;
    }
    return findCharacterGeometry(geometry, splitPortraitId(portraitId).packId);
  }

  function applyLayout(state: SlotState): void {
    const entry = state.portraitId === null ? undefined : geometryFor(state.portraitId);
    const source = entry ?? FALLBACK_GEOMETRY;
    const box = computeActorBox(source, SLOT_POS[state.slot], {
      scale: state.scale,
      dx: state.x,
      dy: state.y,
    });
    const style = state.element.style;
    style.left = `${box.left}px`;
    style.top = `${box.top}px`;
    style.width = `${box.width}px`;
    style.height = `${box.height}px`;
    style.zIndex = String(state.focused ? 1000 + state.slot : box.z);
    style.transformOrigin = 'bottom center';
  }

  for (const state of slots) {
    applyLayout(state);
  }

  function clearSlot(state: SlotState): void {
    state.token += 1;
    state.portraitId = null;
    state.expr = null;
    state.level = 'none';
    state.x = 0;
    state.y = 0;
    state.scale = 1;
    state.element.replaceChildren();
    state.element.classList.remove('ark-sp-active', 'ark-sp-focus', 'ark-sp-dim');
    state.focused = false;
    state.dimmed = false;
    applyLayout(state);
  }

  function findSlotOf(portraitId: string): SlotIndex | undefined {
    for (const state of slots) {
      if (state.portraitId === portraitId) {
        return state.slot;
      }
    }
    return undefined;
  }

  function applyStatic(state: SlotState, portraitId: string): void {
    const fallback = doc.createElement('div');
    fallback.className = 'ark-sp-sprite-static';
    fallback.textContent = portraitId;
    state.element.replaceChildren(fallback);
    state.element.classList.add('ark-sp-active');
    state.level = 'static';
  }

  interface SourceIds {
    readonly base: string;
    readonly alpha: string | null;
    readonly entry: CharacterGeometry | undefined;
  }

  function resolveSource(portraitId: string): SourceIds {
    if (geometry === undefined) {
      return { base: portraitId, alpha: null, entry: undefined };
    }
    const { packId, diffToken } = splitPortraitId(portraitId);
    const entry = findCharacterGeometry(geometry, packId);
    const resolved = resolveSpriteKey(packId, diffToken, geometry);
    if (resolved === null) {
      return { base: portraitId, alpha: null, entry };
    }
    return {
      base: `T_${resolved.sprite}`,
      alpha: resolved.alpha === null ? null : `T_${resolved.alpha}`,
      entry,
    };
  }

  /**
   * 方舟 alphaTex 是不透明的灰度图（黑=透明），destination-in 只看 alpha 通道无法抠图。
   * 因此额外用 CSS luminance 蒙版：canvas 只负责 drawImage，不做像素读写。
   */
  function applyLuminanceMask(canvas: HTMLCanvasElement, maskUrl: string): void {
    if (maskUrl.length === 0) {
      return;
    }
    const url = `url("${maskUrl.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}")`;
    const style = canvas.style;
    style.setProperty('mask-image', url);
    style.setProperty('mask-mode', 'luminance');
    style.setProperty('mask-size', '100% 100%');
    style.setProperty('mask-position', 'center');
    style.setProperty('mask-repeat', 'no-repeat');
    style.setProperty('-webkit-mask-image', url);
    style.setProperty('-webkit-mask-size', '100% 100%');
    style.setProperty('-webkit-mask-position', 'center');
    style.setProperty('-webkit-mask-repeat', 'no-repeat');
    style.setProperty('-webkit-mask-source-type', 'luminance');
  }

  function composeAlpha(
    state: SlotState,
    base: HTMLImageElement,
    mask: HTMLImageElement,
    entry: CharacterGeometry | undefined,
  ): boolean {
    const width =
      entry !== undefined && entry.size.x > 0
        ? entry.size.x
        : base.naturalWidth > 0
          ? base.naturalWidth
          : 1024;
    const height =
      entry !== undefined && entry.size.y > 0
        ? entry.size.y
        : base.naturalHeight > 0
          ? base.naturalHeight
          : 1024;
    let canvas: HTMLCanvasElement;
    let context: SpriteCanvasContext | null;
    try {
      const made = canvasFactory.create(width, height);
      canvas = made.canvas;
      context = made.context;
    } catch {
      return false;
    }
    if (context === null) {
      return false;
    }
    context.clearRect(0, 0, width, height);
    context.setCompositeOperation('source-over');
    context.drawImage(base, 0, 0, width, height);
    context.setCompositeOperation('destination-in');
    context.drawImage(mask, 0, 0, width, height);
    context.setCompositeOperation('source-over');
    applyLuminanceMask(canvas, mask.src);
    canvas.className = 'ark-sp-sprite-canvas';
    state.element.replaceChildren(canvas);
    state.element.classList.add('ark-sp-active');
    return true;
  }

  function compose(
    state: SlotState,
    base: HTMLImageElement,
    patch: HTMLImageElement,
    rect: FaceRect,
    entry: SpriteMetaEntry,
  ): boolean {
    const width = entry.canvasWidth ?? 1024;
    const height = entry.canvasHeight ?? 1024;
    let canvas: HTMLCanvasElement;
    let context: SpriteCanvasContext | null;
    try {
      const made = canvasFactory.create(width, height);
      canvas = made.canvas;
      context = made.context;
    } catch {
      return false;
    }
    if (context === null) {
      return false;
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(base, 0, 0, width, height);
    const sourceWidth = patch.naturalWidth > 0 ? patch.naturalWidth : rect.width;
    const sourceHeight = patch.naturalHeight > 0 ? patch.naturalHeight : rect.height;
    context.drawImage(
      patch,
      0,
      0,
      sourceWidth,
      sourceHeight,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );
    canvas.className = 'ark-sp-sprite-canvas';
    state.element.replaceChildren(canvas);
    state.element.classList.add('ark-sp-active');
    return true;
  }

  async function renderSlot(state: SlotState, warnings: string[]): Promise<void> {
    const portraitId = state.portraitId;
    if (portraitId === null) {
      return;
    }
    const token = state.token;
    const expr = state.expr;
    const source = resolveSource(portraitId);

    let base: HTMLImageElement;
    try {
      base = await loader.loadImage(source.base, 'portrait');
    } catch (error) {
      if (token === state.token) {
        applyStatic(state, portraitId);
        warnings.push(`立绘整身加载失败，降级为剪影：${portraitId}（${describeError(error)}）`);
      }
      return;
    }
    if (token !== state.token) {
      return;
    }

    if (source.alpha !== null) {
      try {
        const mask = await loader.loadImage(source.alpha, 'portrait');
        if (token !== state.token) {
          return;
        }
        if (composeAlpha(state, base, mask, source.entry)) {
          state.level = 'full';
          return;
        }
        warnings.push(`alpha 蒙版合成不可用，降级为整身图：${portraitId}`);
      } catch (error) {
        warnings.push(`alpha 蒙版加载失败，降级为整身图：${portraitId}（${describeError(error)}）`);
      }
      if (token !== state.token) {
        return;
      }
    }

    const entry = meta[portraitId];
    const patchLogicalId =
      entry !== undefined && expr !== null
        ? (entry.exprLogicalIds?.[expr] ?? entry.fallbackExprLogicalId)
        : undefined;

    if (entry?.faceSize !== undefined && patchLogicalId !== undefined) {
      try {
        const patch = await loader.loadImage(patchLogicalId, 'portrait');
        if (token !== state.token) {
          return;
        }
        if (compose(state, base, patch, entry.faceSize, entry)) {
          state.level = 'full';
          return;
        }
        warnings.push(`画布合成不可用，降级为整身图：${portraitId}`);
      } catch (error) {
        warnings.push(
          `表情贴片加载失败，降级为整身图：${portraitId}/${expr ?? ''}（${describeError(error)}）`,
        );
      }
      if (token !== state.token) {
        return;
      }
    }

    base.className = 'ark-sp-sprite-img';
    state.element.replaceChildren(base);
    state.element.classList.add('ark-sp-active');
    state.level = 'partial';
  }

  async function enter(
    op: Extract<StageOp, { op: 'actor.enter' }>,
    warnings: string[],
  ): Promise<void> {
    const portraitId = op.portraitId;
    const existing = memory.get(portraitId) ?? findSlotOf(portraitId);
    let target = op.slot;
    if (existing !== undefined && existing !== op.slot) {
      target = existing;
      warnings.push(`立绘槽位记忆生效：${portraitId} 请求槽位 ${op.slot}，沿用槽位 ${existing}`);
    }

    const state = stateOf(target);
    if (state.portraitId !== null && state.portraitId !== portraitId) {
      warnings.push(`槽位 ${target} 原占用者 ${state.portraitId} 被退出`);
      memory.delete(state.portraitId);
      clearSlot(state);
    }

    memory.set(portraitId, target);
    state.portraitId = portraitId;
    state.expr = op.expr ?? null;
    state.x = op.x ?? 0;
    state.y = op.y ?? 0;
    state.scale = op.scale ?? 1;
    state.token += 1;
    applyLayout(state);
    await renderSlot(state, warnings);
  }

  async function pose(
    op: Extract<StageOp, { op: 'actor.pose' }>,
    warnings: string[],
  ): Promise<void> {
    let target = op.slot;
    if (op.portraitId !== undefined) {
      const existing = memory.get(op.portraitId) ?? findSlotOf(op.portraitId);
      if (existing !== undefined) {
        if (existing !== op.slot) {
          warnings.push(
            `换姿槽位记忆生效：${op.portraitId} 请求槽位 ${op.slot}，沿用槽位 ${existing}`,
          );
        }
        target = existing;
      } else {
        return enter(
          {
            op: 'actor.enter',
            slot: op.slot,
            portraitId: op.portraitId,
            ...(op.expr === undefined ? {} : { expr: op.expr }),
          },
          warnings,
        );
      }
    }

    const state = stateOf(target);
    if (state.portraitId === null) {
      warnings.push(`换姿失败：槽位 ${target} 当前无立绘`);
      return;
    }
    if (op.expr !== undefined) {
      state.expr = op.expr;
    }
    if (op.portraitId !== undefined) {
      memory.set(op.portraitId, target);
      state.portraitId = op.portraitId;
    }
    state.token += 1;
    applyLayout(state);
    await renderSlot(state, warnings);
  }

  const layer: SpriteLayer = {
    element,
    async apply(ops) {
      const warnings: string[] = [];
      for (const op of ops) {
        try {
          if (op.op === 'actor.enter') {
            await enter(op, warnings);
          } else if (op.op === 'actor.pose') {
            await pose(op, warnings);
          } else if (op.op === 'actor.exit') {
            const state = stateOf(op.slot);
            if (state.portraitId !== null) {
              memory.delete(state.portraitId);
            }
            clearSlot(state);
          } else if (op.op === 'actor.focus') {
            layer.focus(op.slots, op.dimOthers ?? true);
          }
        } catch (error) {
          warnings.push(`立绘指令 ${op.op} 失败：${describeError(error)}`);
        }
      }
      return { level: overallLevel(), warnings };
    },
    focus(targets, dimOthers = true) {
      const focused = new Set<number>(targets);
      for (const state of slots) {
        state.focused = focused.has(state.slot);
        state.dimmed = dimOthers && !state.focused;
        state.element.classList.toggle('ark-sp-focus', state.focused);
        state.element.classList.toggle('ark-sp-dim', state.dimmed);
        applyLayout(state);
      }
    },
    getSlots() {
      return slots.map<SpriteSlotSnapshot>((state) => ({
        slot: state.slot,
        portraitId: state.portraitId,
        expr: state.expr,
        level: state.level,
        focused: state.focused,
        dimmed: state.dimmed,
      }));
    },
    dispose() {
      for (const state of slots) {
        clearSlot(state);
      }
      memory.clear();
      element.remove();
    },
  };

  function overallLevel(): SpriteLevel {
    let result: SpriteLevel | null = null;
    for (const state of slots) {
      if (state.portraitId === null) {
        continue;
      }
      if (result === null || LEVEL_RANK[state.level] < LEVEL_RANK[result]) {
        result = state.level;
      }
    }
    return result ?? 'none';
  }

  return layer;
}
