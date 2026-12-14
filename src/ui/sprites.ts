/**
 * 四槽位立绘层：IR 驱动的进入/换姿/退出/聚焦。
 * 由 `portrait_layouts.json` v2 驱动站位与渲染分流：
 * - 整身立绘直出 `<img>`（生产端与本地代理均直接返回透明 RGBA，不混入解包 alpha 拼接）；
 * - 局部换脸贴片走可见 `<canvas>` 叠加（仅 `drawImage`，绝不读回像素）；
 * - 两者复用同一套盒模型与缩放定位样式，切换表情时画面尺寸零跳动。
 */

import { isCustomPortraitUrl } from '../core/compile/annotation-normalize';
import {
  type CustomPortraitAutoFrame,
  inferFallbackCustomFrameByAspect,
  type PortraitTransformOverride,
} from '../core/compile/portrait-auto-frame';
import type { PortraitLayoutPack, PortraitLayoutTable } from '../core/data/catalogs';
import type { StageOp } from '../core/ir/schema';
import type { AssetLoader } from './asset-loader';
import { createTimerClock, type TimerClock } from './internal/clock';
import {
  type ActorBoxGeometry,
  computeActorBox,
  findPortraitLayoutPack,
  portraitLogicalId,
  resolvePortraitRenderPlan,
  SLOT_POS,
} from './stage-layout';

export type SlotIndex = 0 | 1 | 2 | 3;

export type SpriteLevel = 'full' | 'partial' | 'static' | 'none';

export interface FaceRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 单张立绘的合成元数据（无 `portraitLayouts` 时的回退换脸配置）。 */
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
  portraitLayouts?: PortraitLayoutTable;
  /** 是否开启旧式槽位记忆（默认关闭，严格遵从剧本显式 slot 迁移）。 */
  slotMemory?: boolean;
  /** 瞬时模式：跳过立绘滑入与淡入过渡。 */
  instant?: boolean;
  clock?: TimerClock;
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

export interface CustomPortraitMeta {
  readonly autoFrames?: Readonly<Record<string, CustomPortraitAutoFrame>>;
  readonly transforms?: Readonly<Record<string, PortraitTransformOverride>>;
  readonly userPortraitId?: string;
}

export interface SpriteLayer {
  readonly element: HTMLElement;
  apply(ops: readonly StageOp[], options?: { instant?: boolean }): Promise<SpriteApplyResult>;
  preload(portraitId: string, expr?: string | null): Promise<void>;
  focus(slots: readonly SlotIndex[], dimOthers?: boolean): void;
  setPortraitLayouts(next?: PortraitLayoutTable): void;
  setCustomPortraitMeta(meta: CustomPortraitMeta): void;
  clearAll(): void;
  getSlots(): readonly SpriteSlotSnapshot[];
  dispose(): void;
}

const SLOT_INDICES: readonly SlotIndex[] = [0, 1, 2, 3];
const FALLBACK_GEOMETRY: ActorBoxGeometry = {
  size: { x: 1024, y: 1024 },
  pos: { x: 0, y: 0 },
};
/** 非官方图集的自定义整身立绘（本地上传 / data URL / 外链）默认兜底几何（半身比例友好）。 */
export const CUSTOM_PORTRAIT_GEOMETRY: ActorBoxGeometry = {
  width: 900,
  height: 900,
  left: -450,
  top: 75,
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
  exiting: boolean;
  x: number;
  y: number;
  scale: number;
  token: number;
  cachedCanvas: HTMLCanvasElement | null;
  cachedContext: SpriteCanvasContext | null;
  cachedWidth: number;
  cachedHeight: number;
  cachedBaseImage: HTMLImageElement | null;
  cachedPatchImage: HTMLImageElement | null;
  cachedFaceRectKey: string | null;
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

/** 角色淡变身份：忽略 `#表情`、`@gN` 派生子组与 `$形态` 后缀，用于识别同槽换表情/切形态与跨槽迁移。 */
function portraitIdentity(portraitId: string): string {
  const { packId } = splitPortraitId(portraitId);
  const at = packId.indexOf('@');
  const withoutGroup = at >= 0 ? packId.slice(0, at) : packId;
  const dollar = withoutGroup.indexOf('$');
  return (dollar >= 0 ? withoutGroup.slice(0, dollar) : withoutGroup).toLowerCase();
}

export function createSpriteLayer(options: SpriteLayerOptions): SpriteLayer {
  const { doc, loader } = options;
  const canvasFactory = options.canvasFactory ?? createDefaultCanvasFactory(doc);
  const meta: SpriteMeta = options.spriteMeta ?? {};
  let portraitLayouts = options.portraitLayouts;
  let customAutoFrames: Readonly<Record<string, CustomPortraitAutoFrame>> = {};
  let customTransforms: Readonly<Record<string, PortraitTransformOverride>> = {};
  let customUserPortraitId: string | undefined;
  const inferredAutoFrames = new Map<string, CustomPortraitAutoFrame>();
  const slotMemory = options.slotMemory ?? false;
  const defaultInstant = options.instant ?? false;
  const clock = options.clock ?? createTimerClock(doc);
  const activeTimers = new Set<unknown>();

  function waitMs(ms: number): Promise<void> {
    if (ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const handle = clock.setTimeout(() => {
        activeTimers.delete(handle);
        resolve();
      }, ms);
      activeTimers.add(handle);
    });
  }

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
      exiting: false,
      x: 0,
      y: 0,
      scale: 1,
      token: 0,
      cachedCanvas: null,
      cachedContext: null,
      cachedWidth: 0,
      cachedHeight: 0,
      cachedBaseImage: null,
      cachedPatchImage: null,
      cachedFaceRectKey: null,
    };
    return state;
  });

  /** portraitId → 槽位记忆，仅在显式开启 `slotMemory` 时生效。 */
  const memory = new Map<string, SlotIndex>();
  const stateOf = (slot: SlotIndex): SlotState => {
    const state = slots[slot];
    if (state === undefined) {
      throw new RangeError(`非法槽位：${slot}`);
    }
    return state;
  };

  function layoutPackFor(portraitId: string): PortraitLayoutPack | undefined {
    if (portraitLayouts === undefined) {
      return undefined;
    }
    return findPortraitLayoutPack(portraitLayouts, splitPortraitId(portraitId).packId)?.pack;
  }

  function resolveTransformFor(portraitId: string | null): PortraitTransformOverride | undefined {
    if (portraitId === null) {
      return undefined;
    }
    const direct = customTransforms[portraitId];
    if (direct !== undefined) {
      return direct;
    }
    const { packId } = splitPortraitId(portraitId);
    const byPack = customTransforms[packId];
    if (byPack !== undefined) {
      return byPack;
    }
    if (
      customUserPortraitId !== undefined &&
      (portraitId === customUserPortraitId || packId === customUserPortraitId)
    ) {
      return customTransforms.__user__;
    }
    return undefined;
  }

  function applyLayout(state: SlotState): void {
    const pid = state.portraitId;
    const pack = pid === null ? undefined : layoutPackFor(pid);
    const source: ActorBoxGeometry =
      pack ??
      (pid !== null && isCustomPortraitUrl(pid)
        ? (customAutoFrames[pid] ?? inferredAutoFrames.get(pid) ?? CUSTOM_PORTRAIT_GEOMETRY)
        : FALLBACK_GEOMETRY);
    const adj = resolveTransformFor(pid);
    const effectiveScale = state.scale * (adj?.scale ?? 1);
    const effectiveDx = state.x + (adj?.offsetX ?? 0);
    const effectiveDy = state.y + (adj?.offsetY ?? 0);
    const box = computeActorBox(source, SLOT_POS[state.slot], {
      scale: effectiveScale,
      dx: effectiveDx,
      dy: effectiveDy,
    });
    const style = state.element.style;
    style.left = `${box.left}px`;
    style.top = `${box.top}px`;
    style.width = `${box.width}px`;
    style.height = `${box.height}px`;
    // 常规保持客户端固定叠放序 m(1) < l(2) < r(3) < c(4)；
    // 当槽位处于聚焦高亮态（focused && !dimmed）时提层 +10，防止压暗角色的武器/衣摆遮挡说话者面部。
    const effectiveZ = state.focused && !state.dimmed ? box.z + 10 : box.z;
    style.zIndex = String(effectiveZ);
    style.transformOrigin = 'bottom center';
  }

  for (const state of slots) {
    applyLayout(state);
  }

  function resetCanvasCache(state: SlotState): void {
    state.cachedCanvas = null;
    state.cachedContext = null;
    state.cachedWidth = 0;
    state.cachedHeight = 0;
    state.cachedBaseImage = null;
    state.cachedPatchImage = null;
    state.cachedFaceRectKey = null;
  }

  function clearSlot(state: SlotState): void {
    state.token += 1;
    state.portraitId = null;
    state.expr = null;
    state.level = 'none';
    state.x = 0;
    state.y = 0;
    state.scale = 1;
    resetCanvasCache(state);
    state.element.replaceChildren();
    state.element.style.removeProperty('opacity');
    state.element.style.removeProperty('transition');
    state.element.style.removeProperty('transform');
    state.element.classList.remove(
      'ark-sp-active',
      'ark-sp-focus',
      'ark-sp-dim',
      'ark-sp-silhouette',
    );
    state.focused = false;
    state.dimmed = false;
    state.exiting = false;
    applyLayout(state);
  }

  function findSlotOf(
    portraitId: string,
    excludeSlots?: ReadonlySet<SlotIndex>,
  ): SlotIndex | undefined {
    const idKey = portraitIdentity(portraitId);
    for (const state of slots) {
      if (excludeSlots?.has(state.slot)) {
        continue;
      }
      if (state.portraitId !== null && portraitIdentity(state.portraitId) === idKey) {
        return state.slot;
      }
    }
    return undefined;
  }

  function applyStatic(state: SlotState, portraitId: string): void {
    state.cachedBaseImage = null;
    state.cachedPatchImage = null;
    state.cachedFaceRectKey = null;
    const fallback = doc.createElement('div');
    fallback.className = 'ark-sp-sprite-static';
    fallback.textContent = portraitId;
    state.element.replaceChildren(fallback);
    state.element.classList.add('ark-sp-active');
    state.level = 'static';
  }

  /** 整身 `<img>` 与局部换脸 `<canvas>` 共享完全一致的盒模型与定位类，避免切表情尺寸跳动。 */
  function mountWholeImage(state: SlotState, image: HTMLImageElement, level: SpriteLevel): void {
    state.cachedBaseImage = null;
    state.cachedPatchImage = null;
    state.cachedFaceRectKey = null;
    image.className = 'ark-sp-sprite-media ark-sp-sprite-img';
    state.element.replaceChildren(image);
    state.element.classList.add('ark-sp-active');
    state.level = level;

    const pid = state.portraitId;
    if (
      pid !== null &&
      isCustomPortraitUrl(pid) &&
      customAutoFrames[pid] === undefined &&
      !inferredAutoFrames.has(pid)
    ) {
      const applyInferred = (): void => {
        if (image.naturalWidth > 0 && image.naturalHeight > 0) {
          inferredAutoFrames.set(
            pid,
            inferFallbackCustomFrameByAspect(image.naturalWidth, image.naturalHeight),
          );
          if (state.portraitId === pid) {
            applyLayout(state);
          }
        }
      };
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        applyInferred();
      } else {
        image.addEventListener('load', applyInferred, { once: true });
      }
    }
  }

  function composeFacePatch(
    state: SlotState,
    base: HTMLImageElement,
    patch: HTMLImageElement,
    rect: FaceRect,
    canvasWidth: number,
    canvasHeight: number,
  ): boolean {
    const rectKey = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    const canReuseCanvas =
      state.cachedCanvas !== null &&
      state.cachedContext !== null &&
      state.cachedWidth === canvasWidth &&
      state.cachedHeight === canvasHeight;

    let canvas: HTMLCanvasElement;
    let context: SpriteCanvasContext | null;
    if (canReuseCanvas && state.cachedCanvas !== null) {
      canvas = state.cachedCanvas;
      context = state.cachedContext;
    } else {
      try {
        const made = canvasFactory.create(canvasWidth, canvasHeight);
        canvas = made.canvas;
        context = made.context;
      } catch {
        return false;
      }
      if (context === null) {
        return false;
      }
      canvas.className = 'ark-sp-sprite-media ark-sp-sprite-canvas';
      state.cachedCanvas = canvas;
      state.cachedContext = context;
      state.cachedWidth = canvasWidth;
      state.cachedHeight = canvasHeight;
      state.cachedBaseImage = null;
      state.cachedPatchImage = null;
      state.cachedFaceRectKey = null;
    }
    if (context === null) {
      return false;
    }

    const mountedOnSlot =
      state.element.firstChild === canvas && state.element.childNodes.length === 1;
    // 同槽同基体同表情贴片已挂载时直接零成本复用，避免移动端重复光栅化
    if (
      mountedOnSlot &&
      state.cachedBaseImage === base &&
      state.cachedPatchImage === patch &&
      state.cachedFaceRectKey === rectKey
    ) {
      state.element.classList.add('ark-sp-active');
      return true;
    }

    const canPartialRedraw =
      mountedOnSlot &&
      state.cachedBaseImage === base &&
      state.cachedFaceRectKey === rectKey &&
      canvasWidth > 0 &&
      canvasHeight > 0;

    if (canPartialRedraw) {
      // 仅重绘脸部脏矩形：从基体回填脸区再叠新贴片，省去整幅 1024²/2048² 主线程重画与显存抖动
      context.clearRect(rect.x, rect.y, rect.width, rect.height);
      context.setCompositeOperation('source-over');
      const baseSrcW = base.naturalWidth > 0 ? base.naturalWidth : canvasWidth;
      const baseSrcH = base.naturalHeight > 0 ? base.naturalHeight : canvasHeight;
      const sx = (rect.x / canvasWidth) * baseSrcW;
      const sy = (rect.y / canvasHeight) * baseSrcH;
      const sw = (rect.width / canvasWidth) * baseSrcW;
      const sh = (rect.height / canvasHeight) * baseSrcH;
      context.drawImage(base, sx, sy, sw, sh, rect.x, rect.y, rect.width, rect.height);
    } else {
      context.clearRect(0, 0, canvasWidth, canvasHeight);
      context.setCompositeOperation('source-over');
      context.drawImage(base, 0, 0, canvasWidth, canvasHeight);
    }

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
    if (!mountedOnSlot) {
      state.element.replaceChildren(canvas);
    }
    state.cachedBaseImage = base;
    state.cachedPatchImage = patch;
    state.cachedFaceRectKey = rectKey;
    state.element.classList.add('ark-sp-active');
    return true;
  }

  async function renderFromLayouts(
    state: SlotState,
    portraitId: string,
    expr: string | null,
    token: number,
    layouts: PortraitLayoutTable,
    warnings: string[],
  ): Promise<boolean> {
    const { packId, diffToken } = splitPortraitId(portraitId);
    const effectiveToken = diffToken ?? expr;
    const plan = resolvePortraitRenderPlan(packId, effectiveToken, layouts);
    if (plan === null) {
      return false;
    }

    if (plan.mode === 'whole') {
      const logicalId = portraitLogicalId(plan.packId, plan.sprite);
      let image: HTMLImageElement;
      try {
        image = await loader.loadImage(logicalId, 'portrait');
      } catch (error) {
        if (token === state.token) {
          applyStatic(state, portraitId);
          warnings.push(`立绘整身加载失败，降级为剪影：${portraitId}（${describeError(error)}）`);
        }
        return true;
      }
      if (token !== state.token) {
        return true;
      }
      mountWholeImage(state, image, 'full');
      return true;
    }

    const baseLogicalId = portraitLogicalId(plan.packId, plan.baseSprite);
    const patchLogicalId = portraitLogicalId(plan.packId, plan.patchSprite);
    // 并行拉取基体与脸部贴片，砍半微表情切换首载延迟
    const [baseResult, patchResult] = await Promise.allSettled([
      loader.loadImage(baseLogicalId, 'portrait'),
      loader.loadImage(patchLogicalId, 'portrait'),
    ]);
    if (baseResult.status === 'rejected') {
      if (token === state.token) {
        applyStatic(state, portraitId);
        warnings.push(
          `立绘基体加载失败，降级为剪影：${portraitId}（${describeError(baseResult.reason)}）`,
        );
      }
      return true;
    }
    const base = baseResult.value;
    if (token !== state.token) {
      return true;
    }

    const [x0, y0, x1, y1] = plan.faceRect;
    const faceRect: FaceRect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const baseRawFitsFace =
      plan.baseRawWidth > 0 &&
      plan.baseRawHeight > 0 &&
      x1 <= plan.baseRawWidth &&
      y1 <= plan.baseRawHeight;
    const canvasWidth = baseRawFitsFace
      ? plan.baseRawWidth
      : base.naturalWidth > 0
        ? base.naturalWidth
        : plan.baseRawWidth;
    const canvasHeight = baseRawFitsFace
      ? plan.baseRawHeight
      : base.naturalHeight > 0
        ? base.naturalHeight
        : plan.baseRawHeight;
    if (patchResult.status === 'fulfilled') {
      const patch = patchResult.value;
      if (
        canvasWidth > 0 &&
        canvasHeight > 0 &&
        composeFacePatch(state, base, patch, faceRect, canvasWidth, canvasHeight)
      ) {
        state.level = 'full';
        return true;
      }
      warnings.push(`画布合成不可用，降级为基体整图：${portraitId}`);
    } else {
      warnings.push(
        `表情贴片加载失败，降级为基体整图：${portraitId}/${plan.patchSprite}（${describeError(patchResult.reason)}）`,
      );
    }
    if (token !== state.token) {
      return true;
    }
    mountWholeImage(state, base, 'partial');
    return true;
  }

  async function renderSlot(state: SlotState, warnings: string[]): Promise<void> {
    const portraitId = state.portraitId;
    if (portraitId === null) {
      return;
    }
    const token = state.token;
    const expr = state.expr;

    if (portraitLayouts !== undefined) {
      const handled = await renderFromLayouts(
        state,
        portraitId,
        expr,
        token,
        portraitLayouts,
        warnings,
      );
      if (handled) {
        return;
      }
    }

    let base: HTMLImageElement;
    try {
      base = await loader.loadImage(portraitId, 'portrait');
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
        if (
          composeFacePatch(
            state,
            base,
            patch,
            entry.faceSize,
            entry.canvasWidth ?? 1024,
            entry.canvasHeight ?? 1024,
          )
        ) {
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

    mountWholeImage(state, base, 'partial');
  }

  async function enter(
    op: Extract<StageOp, { op: 'actor.enter' }>,
    warnings: string[],
    instantMode: boolean,
    enteredInBatch?: Set<SlotIndex>,
  ): Promise<void> {
    const portraitId = op.portraitId;
    const idKey = portraitIdentity(portraitId);
    let target = op.slot;
    if (slotMemory) {
      const existing = memory.get(idKey) ?? findSlotOf(portraitId);
      if (existing !== undefined && existing !== op.slot) {
        target = existing;
        warnings.push(`立绘槽位记忆生效：${portraitId} 请求槽位 ${op.slot}，沿用槽位 ${existing}`);
      }
    } else {
      // 同一角色跨槽位迁移（如单人 slot 1 → 双人 slot 0/2 或 0 ↔ 2）时立即清理原槽位，防止立绘残留形成复制人；
      // 同一次 apply(ops) 批内显式同拍入场的双槽位（如双人对照同图/双路人）予以保留。
      const previousSlot = findSlotOf(portraitId, enteredInBatch);
      if (previousSlot !== undefined && previousSlot !== op.slot) {
        clearSlot(stateOf(previousSlot));
      }
    }

    const state = stateOf(target);
    const prevPortraitId = state.portraitId;
    const sameCharacterInSlot =
      !state.exiting && prevPortraitId !== null && portraitIdentity(prevPortraitId) === idKey;
    const replacingOccupiedSlot = prevPortraitId !== null && !sameCharacterInSlot;
    state.exiting = false;
    enteredInBatch?.add(target);

    if (replacingOccupiedSlot) {
      warnings.push(`槽位 ${target} 原占用者 ${prevPortraitId} 被退出`);
      memory.delete(portraitIdentity(prevPortraitId));
    }

    if (slotMemory) {
      memory.set(idKey, target);
    }
    state.portraitId = portraitId;
    state.expr = op.expr ?? null;
    if (sameCharacterInSlot) {
      if (op.x !== undefined) {
        state.x = op.x;
      }
      if (op.y !== undefined) {
        state.y = op.y;
      }
      if (op.scale !== undefined) {
        state.scale = op.scale;
      }
    } else {
      state.x = op.x ?? 0;
      state.y = op.y ?? 0;
      state.scale = op.scale ?? 1;
    }
    state.token += 1;

    const fadeMs = instantMode ? 0 : (op.fadeMs ?? 150);
    const hasPosTween = !instantMode && (op.fromX !== undefined || op.fromY !== undefined);
    const hasAlphaFrom = !instantMode && op.alphaFrom !== undefined && fadeMs > 0;
    const token = state.token;
    if ((hasPosTween || hasAlphaFrom) && fadeMs > 0) {
      if (replacingOccupiedSlot) {
        clearSlot(state);
        state.portraitId = portraitId;
        state.expr = op.expr ?? null;
        state.x = op.x ?? 0;
        state.y = op.y ?? 0;
        state.scale = op.scale ?? 1;
      }
      const endX = state.x;
      const endY = state.y;
      if (hasPosTween) {
        state.x = op.fromX ?? endX;
        state.y = op.fromY ?? endY;
      }
      state.element.style.transition = 'none';
      if (hasAlphaFrom) {
        state.element.style.opacity = String(op.alphaFrom);
      }
      applyLayout(state);
      await renderSlot(state, warnings);
      if (token !== state.token) {
        return;
      }
      void state.element.offsetWidth;
      state.x = endX;
      state.y = endY;
      state.element.style.transition = `left ${fadeMs}ms cubic-bezier(0.215, 0.61, 0.355, 1), top ${fadeMs}ms cubic-bezier(0.215, 0.61, 0.355, 1), opacity ${fadeMs}ms linear, filter 180ms linear`;
      applyLayout(state);
    } else if (replacingOccupiedSlot) {
      // 同槽替换角色零闪屏：先异步解码新立绘并保留旧图在屏，解码完成后原子换图并应用布局，消除空白闪烁空隙。
      await renderSlot(state, warnings);
      if (token !== state.token) {
        return;
      }
      state.element.style.transition =
        fadeMs <= 0 ? 'none' : `opacity ${fadeMs}ms linear, filter 180ms linear`;
      state.element.style.removeProperty('transform');
      applyLayout(state);
    } else {
      state.element.style.transition =
        fadeMs <= 0 ? 'none' : `opacity ${fadeMs}ms linear, filter 180ms linear`;
      applyLayout(state);
      if (!sameCharacterInSlot && fadeMs > 0) {
        void state.element.offsetWidth;
      }
      await renderSlot(state, warnings);
      if (token !== state.token) {
        return;
      }
    }
    if (op.silhouette !== undefined) {
      state.element.classList.toggle('ark-sp-silhouette', op.silhouette);
    } else if (!sameCharacterInSlot) {
      state.element.classList.remove('ark-sp-silhouette');
    }
    if (op.alpha !== undefined) {
      state.element.style.opacity = String(op.alpha);
    } else {
      state.element.style.removeProperty('opacity');
    }
    if (!instantMode && op.block === true && fadeMs > 0) {
      await waitMs(fadeMs);
    }
  }

  async function runAction(
    op: Extract<StageOp, { op: 'actor.action' }>,
    warnings: string[],
    instantMode: boolean,
  ): Promise<void> {
    const state = stateOf(op.slot);
    if (state.portraitId === null) {
      warnings.push(`角色动作跳过：槽位 ${op.slot} 当前无立绘`);
      return;
    }
    const ms = instantMode ? 0 : Math.max(0, op.durationMs);
    const token = state.token;

    if (op.action === 'move' || op.action === 'zoom') {
      const endX = op.x ?? state.x;
      const endY = op.y ?? state.y;
      const endScale = op.scale ?? state.scale;
      if (ms > 0) {
        if (op.fromX !== undefined) {
          state.x = op.fromX;
        }
        if (op.fromY !== undefined) {
          state.y = op.fromY;
        }
        state.element.style.transition = 'none';
        if (op.alphaFrom !== undefined) {
          state.element.style.opacity = String(op.alphaFrom);
        }
        applyLayout(state);
        void state.element.offsetWidth;
        state.x = endX;
        state.y = endY;
        state.scale = endScale;
        state.element.style.transition = `left ${ms}ms cubic-bezier(0.215, 0.61, 0.355, 1), top ${ms}ms cubic-bezier(0.215, 0.61, 0.355, 1), width ${ms}ms cubic-bezier(0.215, 0.61, 0.355, 1), height ${ms}ms cubic-bezier(0.215, 0.61, 0.355, 1), opacity ${ms}ms linear, filter 180ms linear`;
        applyLayout(state);
        if (op.alphaTo !== undefined) {
          state.element.style.opacity = String(op.alphaTo);
        }
        if (op.block === true) {
          await waitMs(ms);
        }
      } else {
        state.x = endX;
        state.y = endY;
        state.scale = endScale;
        state.element.style.transition = 'none';
        applyLayout(state);
        if (op.alphaTo !== undefined) {
          state.element.style.opacity = String(op.alphaTo);
        }
      }
      return;
    }

    if (op.action === 'exit') {
      if (ms <= 0) {
        memory.delete(portraitIdentity(state.portraitId));
        clearSlot(state);
        return;
      }
      const deltaX =
        op.x !== undefined
          ? op.x - state.x
          : op.direction === 'left'
            ? -220
            : op.direction === 'right'
              ? 220
              : 0;
      const deltaY =
        op.y !== undefined
          ? op.y - state.y
          : op.direction === 'down'
            ? -180
            : op.direction === 'up'
              ? 180
              : 0;
      state.exiting = true;
      state.x += deltaX;
      state.y += deltaY;
      state.element.style.transition = `left ${ms}ms cubic-bezier(0.215, 0.61, 0.355, 1), top ${ms}ms cubic-bezier(0.215, 0.61, 0.355, 1), opacity ${ms}ms linear`;
      applyLayout(state);
      state.element.style.opacity = '0';
      const finishExit = (): void => {
        if (token === state.token && state.portraitId !== null) {
          memory.delete(portraitIdentity(state.portraitId));
          clearSlot(state);
        }
      };
      if (op.block === true) {
        await waitMs(ms);
        finishExit();
      } else {
        void waitMs(ms).then(finishExit);
      }
      return;
    }

    if (ms <= 0) {
      return;
    }

    // jump / shake：独立于 left/top，按真实时钟流逝驱动 transform（杜绝 setTimeout(16) 计步漂移导致偏慢 40%+）。
    const power = op.power ?? (op.action === 'jump' ? 28 : 16);
    const times = Math.max(1, Math.round(op.times ?? (op.action === 'jump' ? 2 : 6)));
    const view = doc.defaultView;
    const useRaf =
      options.clock === undefined &&
      view !== null &&
      typeof view.requestAnimationFrame === 'function';
    const nextFrame = (): Promise<void> =>
      useRaf
        ? new Promise<void>((resolve) => {
            view.requestAnimationFrame(() => resolve());
          })
        : waitMs(16);

    const animate = async (): Promise<void> => {
      const startMs = Date.now();
      let step = 0;
      while (token === state.token) {
        await nextFrame();
        if (token !== state.token) {
          return;
        }
        step += 1;
        const elapsed = Date.now() - startMs;
        const progress = Math.min(1, elapsed / ms);
        if (op.action === 'jump') {
          const cycle = progress >= 1 ? 0 : (progress * times) % 1;
          const arc = 4 * cycle * (1 - cycle);
          const offsetX = (op.x ?? 0) * progress;
          const offsetY = -(power * arc) - (op.y ?? 0) * progress;
          state.element.style.transform = `translate3d(${offsetX.toFixed(1)}px, ${offsetY.toFixed(1)}px, 0)`;
        } else {
          const decay = 1 - progress;
          const angle = step * 2.399963229728653;
          const dx = Math.cos(angle) * power * decay;
          const dy = Math.sin(angle) * power * 0.5 * decay;
          state.element.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
        }
        if (progress >= 1) {
          break;
        }
      }
      if (token === state.token) {
        state.element.style.removeProperty('transform');
      }
    };
    const running = animate();
    if (op.block === true) {
      await running;
    }
  }

  async function pose(
    op: Extract<StageOp, { op: 'actor.pose' }>,
    warnings: string[],
  ): Promise<void> {
    let target = op.slot;
    if (op.portraitId !== undefined) {
      const idKey = portraitIdentity(op.portraitId);
      const existing = slotMemory ? (memory.get(idKey) ?? findSlotOf(op.portraitId)) : undefined;
      if (existing !== undefined) {
        if (existing !== op.slot) {
          warnings.push(
            `换姿槽位记忆生效：${op.portraitId} 请求槽位 ${op.slot}，沿用槽位 ${existing}`,
          );
        }
        target = existing;
      } else if (stateOf(op.slot).portraitId === null) {
        return enter(
          {
            op: 'actor.enter',
            slot: op.slot,
            portraitId: op.portraitId,
            ...(op.expr === undefined ? {} : { expr: op.expr }),
          },
          warnings,
          defaultInstant,
        );
      }
    }

    const state = stateOf(target);
    if (state.portraitId === null || state.exiting) {
      warnings.push(`换姿失败：槽位 ${target} 当前无立绘`);
      return;
    }
    if (op.expr !== undefined) {
      state.expr = op.expr;
    }
    if (op.portraitId !== undefined) {
      if (slotMemory) {
        memory.set(portraitIdentity(op.portraitId), target);
      }
      state.portraitId = op.portraitId;
    }
    if (op.silhouette !== undefined) {
      state.element.classList.toggle('ark-sp-silhouette', op.silhouette);
    }
    state.token += 1;
    applyLayout(state);
    await renderSlot(state, warnings);
  }

  const layer: SpriteLayer = {
    element,
    async apply(ops, applyOptions) {
      const warnings: string[] = [];
      const instantMode = applyOptions?.instant ?? defaultInstant;
      const enteredInBatch = new Set<SlotIndex>();
      for (const op of ops) {
        try {
          if (op.op === 'actor.enter') {
            await enter(op, warnings, instantMode, enteredInBatch);
          } else if (op.op === 'actor.pose') {
            await pose(op, warnings);
          } else if (op.op === 'actor.action') {
            await runAction(op, warnings, instantMode);
          } else if (op.op === 'actor.exit') {
            const state = stateOf(op.slot);
            if (state.portraitId !== null) {
              const fadeMs = instantMode ? 0 : Math.max(0, op.fadeMs ?? 0);
              if (fadeMs <= 0) {
                memory.delete(portraitIdentity(state.portraitId));
                clearSlot(state);
              } else {
                state.exiting = true;
                const exitToken = state.token;
                const exitIdKey = portraitIdentity(state.portraitId);
                state.element.style.transition = `opacity ${fadeMs}ms linear`;
                state.element.style.opacity = '0';
                void waitMs(fadeMs).then(() => {
                  if (exitToken === state.token && state.portraitId !== null) {
                    memory.delete(exitIdKey);
                    clearSlot(state);
                  }
                });
              }
            } else {
              clearSlot(state);
            }
          } else if (op.op === 'actor.focus') {
            layer.focus(op.slots, op.dimOthers ?? true);
          }
        } catch (error) {
          warnings.push(`立绘指令 ${op.op} 失败：${describeError(error)}`);
        }
      }
      return { level: overallLevel(), warnings };
    },
    async preload(portraitId, expr = null) {
      if (portraitLayouts !== undefined) {
        const { packId, diffToken } = splitPortraitId(portraitId);
        const plan = resolvePortraitRenderPlan(packId, diffToken ?? expr, portraitLayouts);
        if (plan !== null) {
          if (plan.mode === 'whole') {
            await loader
              .loadImage(portraitLogicalId(plan.packId, plan.sprite), 'portrait')
              .catch(() => undefined);
            return;
          }
          await Promise.all([
            loader
              .loadImage(portraitLogicalId(plan.packId, plan.baseSprite), 'portrait')
              .catch(() => undefined),
            loader
              .loadImage(portraitLogicalId(plan.packId, plan.patchSprite), 'portrait')
              .catch(() => undefined),
          ]);
          return;
        }
      }
      await loader.loadImage(portraitId, 'portrait').catch(() => undefined);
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
    setPortraitLayouts(next) {
      portraitLayouts = next;
      for (const state of slots) {
        applyLayout(state);
      }
    },
    setCustomPortraitMeta(nextMeta) {
      customAutoFrames = nextMeta.autoFrames ? { ...nextMeta.autoFrames } : {};
      customTransforms = nextMeta.transforms ? { ...nextMeta.transforms } : {};
      customUserPortraitId = nextMeta.userPortraitId;
      for (const state of slots) {
        applyLayout(state);
      }
    },
    clearAll() {
      for (const state of slots) {
        clearSlot(state);
      }
      memory.clear();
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
      for (const handle of activeTimers) {
        clock.clearTimeout(handle);
      }
      activeTimers.clear();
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
