/**
 * 阶段④ Batch 4.3 长尾演出特效模块：
 * - `LargeBg` / `LargeBgTween`（多图拼合滚动大背景，位于 `.ark-sp-camera` 内 `bg` 之上）
 * - `CgItem`（前景独立物件贴片层，位于 `.ark-sp-camera` 内 `cg` 之上）
 * - `CharacterCutin`（多 `widgetId` 立绘窄条特写切入）
 * - `Interlude`（多通道画中画过场窗口，0.7167s Ease-Out 弹出）
 * - `AnimText`（相机外印章式动态地点/章节铭文）
 * - `Focusout`（`bg`/`char`/`cg`/`cgitem` 景深高斯模糊，DOTween `Ease.OutQuad`）
 */

import type { PortraitLayoutTable } from '../core/data/catalogs';
import type { StageOp } from '../core/ir/schema';
import type { AssetLoader } from './asset-loader';
import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';
import { renderRichText } from './rich-text-dom';
import { portraitLogicalId, resolvePortraitRenderPlan } from './stage-layout';

export interface StageExtrasLayer {
  readonly largeBgEl: HTMLElement;
  readonly cgItemsEl: HTMLElement;
  readonly interludesEl: HTMLElement;
  readonly cutinsEl: HTMLElement;
  readonly animTextEl: HTMLElement;
  applyLargeBg(op: Extract<StageOp, { op: 'stage.largeBg' }>, instant?: boolean): Promise<void>;
  applyLargeBgTween(
    op: Extract<StageOp, { op: 'stage.largeBgTween' }>,
    instant?: boolean,
  ): Promise<void>;
  applyCgItem(
    op: Extract<StageOp, { op: 'stage.cgItem' }>,
    warnings: string[],
    instant?: boolean,
  ): Promise<void>;
  applyCutin(
    op: Extract<StageOp, { op: 'stage.cutin' }>,
    warnings: string[],
    instant?: boolean,
  ): Promise<void>;
  applyInterlude(
    op: Extract<StageOp, { op: 'stage.interlude' }>,
    warnings: string[],
    instant?: boolean,
  ): Promise<void>;
  applyAnimText(op: Extract<StageOp, { op: 'text.anim' }>): void;
  applyFocusout(
    op: Extract<StageOp, { op: 'camera.focusout' }>,
    targets: {
      bg: readonly HTMLElement[];
      char: HTMLElement;
      cg: HTMLElement;
      cgitem: HTMLElement;
    },
    instant?: boolean,
  ): Promise<void>;
  getFocusoutMap(): Readonly<Record<'bg' | 'char' | 'cg' | 'cgitem', number>>;
  setPortraitLayouts(next?: PortraitLayoutTable): void;
  reset(targets?: {
    bg: readonly HTMLElement[];
    char: HTMLElement;
    cg: HTMLElement;
    cgitem: HTMLElement;
  }): void;
  dispose(): void;
}

const EASE_OUT_QUAD = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
const MAX_BLUR_PX = 14;
const STORY_WIDTH = 1280;
const STORY_HEIGHT = 720;

interface LargeBgGeometry {
  readonly layout: 'large' | 'vertical' | 'grid';
  readonly pivotX: number;
  readonly pivotY: number;
  readonly initOffsetX: number;
  readonly initOffsetY: number;
}

/**
 * 对齐 PC 2.7.71 `LargeBackgroundPanel`（`_ExecuteVerticalBG` / `_ExecuteImage` / `_ExecuteGridBG`）
 * 与 PRTS `SceneGeometry.ts` 的真实 `POSITION_INIT_FUNCTION` 偏移公式。
 */
function computeLargeBgInitOffset(
  layout: 'large' | 'vertical' | 'grid',
  solidWidths: readonly number[],
  solidHeights: readonly number[],
  mode: 'default' | 'center' | 'upperleft' | 'lowercenter',
): { x: number; y: number } {
  if (mode === 'center') {
    return { x: 0, y: 0 };
  }
  const w0 = solidWidths[0] ?? STORY_WIDTH;
  const w1 = solidWidths[1] ?? 0;
  const h0 = solidHeights[0] ?? STORY_HEIGHT;
  const h1 = solidHeights[1] ?? 0;

  if (layout === 'vertical') {
    const heightSum = h0 + h1;
    if (mode === 'upperleft') {
      return { x: (w0 - STORY_WIDTH) / 2, y: (STORY_HEIGHT - heightSum) / 2 };
    }
    if (mode === 'lowercenter') {
      return { x: 0, y: (heightSum - STORY_HEIGHT) / 2 };
    }
    return { x: 0, y: -h1 / 2 };
  }

  if (layout === 'grid') {
    const totalHeight = h0 + h1;
    if (mode === 'upperleft') {
      return { x: (w0 + w1 - STORY_WIDTH) / 2, y: (STORY_HEIGHT - totalHeight) / 2 };
    }
    if (mode === 'lowercenter') {
      return { x: 0, y: (totalHeight - STORY_HEIGHT) / 2 };
    }
    return { x: w1 / 2, y: -h1 / 2 };
  }

  // `large`（横向单行）
  if (mode === 'upperleft') {
    const widthSum = solidWidths.reduce((sum, w) => sum + w, 0);
    return { x: (widthSum - STORY_WIDTH) / 2, y: (STORY_HEIGHT - h0) / 2 };
  }
  if (mode === 'lowercenter') {
    return { x: 0, y: (h0 - STORY_HEIGHT) / 2 };
  }
  return { x: w1 / 2, y: 0 };
}

function resolveLargeBgEase(ease?: string): string {
  const token = ease?.trim().toLowerCase();
  switch (token) {
    case 'outquad':
      return 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
    case 'inquad':
      return 'cubic-bezier(0.55, 0.085, 0.68, 0.53)';
    case 'inoutquad':
      return 'cubic-bezier(0.455, 0.03, 0.515, 0.955)';
    case 'outcubic':
      return 'cubic-bezier(0.215, 0.61, 0.355, 1)';
    case 'inoutcubic':
      return 'cubic-bezier(0.645, 0.045, 0.355, 1)';
    default:
      return 'linear';
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function createStageExtrasLayer(options: {
  doc: Document;
  loader: AssetLoader;
  portraitLayouts?: PortraitLayoutTable;
  clock?: TimerClock;
  reducedMotion?: boolean;
}): StageExtrasLayer {
  const { doc, loader } = options;
  let portraitLayouts = options.portraitLayouts;
  const clock = options.clock ?? createTimerClock(doc);
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);

  const largeBgEl = doc.createElement('div');
  largeBgEl.className = 'ark-sp-large-bg';
  largeBgEl.hidden = true;

  const largeBgStrip = doc.createElement('div');
  largeBgStrip.className = 'ark-sp-large-bg-strip';
  largeBgEl.appendChild(largeBgStrip);

  const cgItemsEl = doc.createElement('div');
  cgItemsEl.className = 'ark-sp-cgitems';

  const interludesEl = doc.createElement('div');
  interludesEl.className = 'ark-sp-interludes';

  const cutinsEl = doc.createElement('div');
  cutinsEl.className = 'ark-sp-cutins';

  const animTextEl = doc.createElement('div');
  animTextEl.className = 'ark-sp-animtexts';

  const cutinMap = new Map<string, HTMLElement>();
  const interludeMap = new Map<number, HTMLElement>();
  const animTextMap = new Map<string, HTMLElement>();
  const focusoutState: Record<'bg' | 'char' | 'cg' | 'cgitem', number> = {
    bg: 0,
    char: 0,
    cg: 0,
    cgitem: 0,
  };
  let largeBgPos = { x: 0, y: 0, xScale: 1, yScale: 1 };
  let largeBgGeom: LargeBgGeometry = {
    layout: 'large',
    pivotX: STORY_WIDTH / 2,
    pivotY: STORY_HEIGHT / 2,
    initOffsetX: 0,
    initOffsetY: 0,
  };
  const timers = new Set<unknown>();
  let disposed = false;

  function formatLargeBgTransform(pos: typeof largeBgPos): string {
    const left = STORY_WIDTH / 2 + largeBgGeom.initOffsetX + pos.x - largeBgGeom.pivotX;
    const top = STORY_HEIGHT / 2 - largeBgGeom.initOffsetY - pos.y - largeBgGeom.pivotY;
    const scalePart =
      pos.xScale === 1 && pos.yScale === 1 ? '' : ` scale(${pos.xScale}, ${pos.yScale})`;
    return `translate3d(${left}px, ${top}px, 0)${scalePart}`;
  }

  function delay(ms: number): Promise<void> {
    if (ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const handle = clock.setTimeout(() => {
        timers.delete(handle);
        resolve();
      }, ms);
      timers.add(handle);
    });
  }

  async function resolvePortraitImg(
    portraitId: string,
    expr?: string,
  ): Promise<HTMLImageElement | null> {
    if (portraitLayouts !== undefined) {
      const hash = portraitId.indexOf('#');
      const packId = hash >= 0 ? portraitId.slice(0, hash) : portraitId;
      const diff = expr ?? (hash >= 0 ? portraitId.slice(hash + 1) : null);
      const plan = resolvePortraitRenderPlan(packId, diff, portraitLayouts);
      if (plan !== null) {
        const spriteName = plan.mode === 'whole' ? plan.sprite : plan.baseSprite;
        try {
          return await loader.loadImage(portraitLogicalId(plan.packId, spriteName), 'portrait');
        } catch {
          return null;
        }
      }
    }
    try {
      return await loader.loadImage(portraitId, 'portrait');
    } catch {
      return null;
    }
  }

  /** 为 CharacterCutin 构建支持整身图与脸部贴片（face-patch）双模式的立绘节点，保留表情差分。 */
  async function resolveCutinPortraitNode(
    portraitId: string,
    expr?: string,
  ): Promise<HTMLElement | null> {
    if (portraitLayouts !== undefined) {
      const hash = portraitId.indexOf('#');
      const packId = hash >= 0 ? portraitId.slice(0, hash) : portraitId;
      const diff = expr ?? (hash >= 0 ? portraitId.slice(hash + 1) : null);
      const plan = resolvePortraitRenderPlan(packId, diff, portraitLayouts);
      if (plan !== null && plan.mode === 'face-patch') {
        try {
          const [baseImg, patchImg] = await Promise.all([
            loader.loadImage(portraitLogicalId(plan.packId, plan.baseSprite), 'portrait'),
            loader.loadImage(portraitLogicalId(plan.packId, plan.patchSprite), 'portrait'),
          ]);
          const wrap = doc.createElement('div');
          wrap.className = 'ark-sp-cutin-composite';
          baseImg.className = 'ark-sp-cutin-composite-base';
          patchImg.className = 'ark-sp-cutin-composite-face';
          const [x0, y0, x1, y1] = plan.faceRect;
          const baseRawFitsFace =
            plan.baseRawWidth > 0 &&
            plan.baseRawHeight > 0 &&
            x1 <= plan.baseRawWidth &&
            y1 <= plan.baseRawHeight;
          const bw = Math.max(
            1,
            baseRawFitsFace
              ? plan.baseRawWidth
              : baseImg.naturalWidth > 0
                ? baseImg.naturalWidth
                : plan.baseRawWidth,
          );
          const bh = Math.max(
            1,
            baseRawFitsFace
              ? plan.baseRawHeight
              : baseImg.naturalHeight > 0
                ? baseImg.naturalHeight
                : plan.baseRawHeight,
          );
          const canvas = doc.createElement('canvas');
          canvas.width = bw;
          canvas.height = bh;
          const ctx = canvas.getContext('2d');
          if (ctx !== null && bw > 1 && bh > 1) {
            canvas.className = 'ark-sp-cutin-img';
            ctx.clearRect(0, 0, bw, bh);
            ctx.drawImage(baseImg, 0, 0, bw, bh);
            // 与舞台立绘保持一致：清空脸区再绘贴片，避免垂耳/形变差分透出基体旧轮廓
            ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
            ctx.drawImage(patchImg, x0, y0, x1 - x0, y1 - y0);
            return canvas;
          }
          patchImg.style.left = `${(x0 / bw) * 100}%`;
          patchImg.style.top = `${(y0 / bh) * 100}%`;
          patchImg.style.width = `${((x1 - x0) / bw) * 100}%`;
          patchImg.style.height = `${((y1 - y0) / bh) * 100}%`;
          wrap.append(baseImg, patchImg);
          return wrap;
        } catch {
          // 补丁加载失败时降级仅加载基体立绘
        }
      }
    }
    const img = await resolvePortraitImg(portraitId, expr);
    if (img === null) {
      return null;
    }
    img.className = 'ark-sp-cutin-img';
    return img;
  }

  function applyBlurToNodes(nodes: readonly HTMLElement[], amount: number, ms: number): void {
    const px = clamp01(amount) * MAX_BLUR_PX;
    const filterValue = px > 0.05 ? `blur(${px.toFixed(1)}px)` : '';
    for (const node of nodes) {
      node.style.transition = ms > 0 ? `filter ${ms}ms ${EASE_OUT_QUAD}` : 'none';
      if (filterValue.length > 0) {
        node.style.filter = filterValue;
      } else {
        node.style.removeProperty('filter');
      }
    }
  }

  return {
    largeBgEl,
    cgItemsEl,
    interludesEl,
    cutinsEl,
    animTextEl,
    async applyLargeBg(op, instant = false) {
      if (disposed) {
        return;
      }
      if (op.images.length === 0) {
        largeBgStrip.replaceChildren();
        largeBgEl.hidden = true;
        largeBgEl.removeAttribute('data-layout');
        return;
      }
      const layout = op.layout ?? 'large';
      const solidWidths =
        op.solidWidths !== undefined && op.solidWidths.length > 0
          ? op.solidWidths
          : layout === 'vertical'
            ? [STORY_WIDTH]
            : layout === 'grid'
              ? [STORY_WIDTH / 2, STORY_WIDTH / 2]
              : op.images.map(() => STORY_WIDTH);
      const solidHeights =
        op.solidHeights !== undefined && op.solidHeights.length > 0
          ? op.solidHeights
          : layout === 'large'
            ? [STORY_HEIGHT]
            : op.images.map(() => STORY_HEIGHT);

      largeBgStrip.replaceChildren();
      let pivotX = STORY_WIDTH / 2;
      let pivotY = STORY_HEIGHT / 2;

      // 非整数视口缩放下，为相邻拼接图块的内接缝边追加 2px 底层微重叠出血，
      // 后续图块以更高 zIndex 精准贴齐逻辑坐标，彻底消除亚像素舍入产生的 <1px 黑缝且不改变外框与滚屏坐标。
      const TILE_SEAM_BLEED_PX = 2;

      const makeTile = (
        id: string,
        left: number,
        top: number,
        width: number,
        height: number,
        options?: {
          readonly bleedRight?: number;
          readonly bleedBottom?: number;
          readonly zIndex?: number;
        },
      ): void => {
        const url = loader.resolveUrl(id, 'background');
        if (url === null) {
          return;
        }
        const tile = doc.createElement('div');
        tile.className = 'ark-sp-large-bg-tile';
        tile.dataset.tileId = id;
        tile.style.left = `${left}px`;
        tile.style.top = `${top}px`;
        tile.style.width = `${width + (options?.bleedRight ?? 0)}px`;
        tile.style.height = `${height + (options?.bleedBottom ?? 0)}px`;
        if (options?.zIndex !== undefined) {
          tile.style.zIndex = String(options.zIndex);
        }
        tile.style.backgroundImage = `url("${url.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}")`;
        largeBgStrip.appendChild(tile);
      };

      if (layout === 'vertical') {
        const tileW = solidWidths[0] ?? STORY_WIDTH;
        let offsetY = 0;
        for (let i = 0; i < op.images.length; i += 1) {
          const id = op.images[i];
          if (id === undefined) {
            continue;
          }
          const tileH = solidHeights[i] ?? solidHeights[0] ?? STORY_HEIGHT;
          const isLast = i === op.images.length - 1;
          makeTile(id, 0, offsetY, tileW, tileH, {
            bleedBottom: isLast ? 0 : TILE_SEAM_BLEED_PX,
            zIndex: i + 1,
          });
          offsetY += tileH;
        }
        // 对齐客户端 `_ExecuteVerticalBG`：pivot 始终取前两块高度之和的一半。
        const h0 = solidHeights[0] ?? STORY_HEIGHT;
        const h1 = solidHeights[1] ?? 0;
        pivotX = tileW / 2;
        pivotY = (h0 + h1) / 2;
      } else if (layout === 'grid') {
        let offsetY = 0;
        let maxRowWidth = 0;
        const totalRows = Math.ceil(op.images.length / 2);
        for (let i = 0; i < op.images.length; i += 2) {
          const rowIndex = Math.floor(i / 2);
          const rowH = solidHeights[rowIndex] ?? solidHeights[0] ?? STORY_HEIGHT;
          const isLastRow = rowIndex === totalRows - 1;
          let offsetX = 0;
          for (let col = 0; col < 2 && i + col < op.images.length; col += 1) {
            const id = op.images[i + col];
            if (id === undefined) {
              continue;
            }
            const colW = solidWidths[col] ?? solidWidths[0] ?? STORY_WIDTH / 2;
            const hasRightNeighbor = col === 0 && i + 1 < op.images.length;
            makeTile(id, offsetX, offsetY, colW, rowH, {
              bleedRight: hasRightNeighbor ? TILE_SEAM_BLEED_PX : 0,
              bleedBottom: isLastRow ? 0 : TILE_SEAM_BLEED_PX,
              zIndex: i + col + 1,
            });
            offsetX += colW;
          }
          maxRowWidth = Math.max(maxRowWidth, offsetX);
          offsetY += rowH;
        }
        pivotX = maxRowWidth / 2;
        pivotY = offsetY / 2;
      } else {
        const tileH = solidHeights[0] ?? STORY_HEIGHT;
        let offsetX = 0;
        for (let i = 0; i < op.images.length; i += 1) {
          const id = op.images[i];
          if (id === undefined) {
            continue;
          }
          const tileW = solidWidths[i] ?? solidWidths[0] ?? STORY_WIDTH;
          const isLast = i === op.images.length - 1;
          makeTile(id, offsetX, 0, tileW, tileH, {
            bleedRight: isLast ? 0 : TILE_SEAM_BLEED_PX,
            zIndex: i + 1,
          });
          offsetX += tileW;
        }
        const w0 = solidWidths[0] ?? STORY_WIDTH;
        const w1 = solidWidths[1] ?? 0;
        pivotX = (w0 + w1) / 2;
        pivotY = tileH / 2;
      }

      const initMode = op.initPosMode ?? 'default';
      const initOffset = computeLargeBgInitOffset(layout, solidWidths, solidHeights, initMode);
      largeBgGeom = {
        layout,
        pivotX,
        pivotY,
        initOffsetX: initOffset.x,
        initOffsetY: initOffset.y,
      };
      largeBgPos = {
        x: op.x ?? 0,
        y: op.y ?? 0,
        xScale: op.xScale ?? 1,
        yScale: op.yScale ?? 1,
      };
      largeBgEl.dataset.layout = layout;
      largeBgStrip.style.transformOrigin = `${pivotX}px ${pivotY}px`;
      largeBgStrip.style.transition = 'none';
      largeBgStrip.style.transform = formatLargeBgTransform(largeBgPos);
      largeBgEl.hidden = false;

      const ms = instant || reduced ? 0 : Math.max(0, op.fadeMs);
      if (ms > 0) {
        largeBgEl.style.transition = 'none';
        largeBgEl.style.opacity = '0';
        void largeBgEl.offsetWidth;
        largeBgEl.style.transition = `opacity ${ms}ms linear`;
        largeBgEl.style.opacity = '1';
        if (op.block === true) {
          await delay(ms);
        }
      } else {
        largeBgEl.style.transition = 'none';
        largeBgEl.style.opacity = '1';
      }
    },
    async applyLargeBgTween(op, instant = false) {
      if (disposed) {
        return;
      }
      const from = {
        x: op.xFrom ?? largeBgPos.x,
        y: op.yFrom ?? largeBgPos.y,
        xScale: op.xScaleFrom ?? largeBgPos.xScale,
        yScale: op.yScaleFrom ?? largeBgPos.yScale,
      };
      const to = {
        x: op.xTo ?? from.x,
        y: op.yTo ?? from.y,
        xScale: op.xScaleTo ?? from.xScale,
        yScale: op.yScaleTo ?? from.yScale,
      };
      largeBgPos = to;
      const ms = instant || reduced ? 0 : Math.max(0, op.durationMs);
      if (ms > 0) {
        largeBgStrip.style.transition = 'none';
        largeBgStrip.style.transform = formatLargeBgTransform(from);
        void largeBgStrip.offsetWidth;
        largeBgStrip.style.transition = `transform ${ms}ms ${resolveLargeBgEase(op.ease)}`;
        largeBgStrip.style.transform = formatLargeBgTransform(to);
        if (op.block === true) {
          await delay(ms);
        }
      } else {
        largeBgStrip.style.transition = 'none';
        largeBgStrip.style.transform = formatLargeBgTransform(to);
      }
    },
    async applyCgItem(op, warnings, instant = false) {
      if (disposed) {
        return;
      }
      if (op.image === null) {
        cgItemsEl.replaceChildren();
        return;
      }
      let img: HTMLImageElement;
      try {
        img = await loader.loadImage(op.image, 'item');
      } catch {
        try {
          img = await loader.loadImage(op.image, 'cg');
        } catch (error) {
          warnings.push(
            `CgItem 不可用：${op.image}（${error instanceof Error ? error.message : String(error)}）`,
          );
          return;
        }
      }
      if (disposed) {
        return;
      }
      const holder = doc.createElement('div');
      holder.className = 'ark-sp-cgitem-entry';
      holder.dataset.cgitem = op.image;
      holder.style.zIndex = String(op.layer ?? 1);
      const tx = op.x ?? 0;
      const ty = op.y ?? 0;
      holder.style.transform = `translate3d(${tx}px, ${-ty}px, 0)`;
      img.className = 'ark-sp-cgitem-img';
      holder.appendChild(img);
      const ms = instant || reduced ? 0 : Math.max(0, op.fadeMs);
      const targetAlpha = op.alphaTo ?? 1;
      if (ms > 0) {
        holder.style.opacity = String(op.alphaFrom ?? 0);
        cgItemsEl.appendChild(holder);
        void holder.offsetWidth;
        holder.style.transition = `opacity ${ms}ms linear`;
        holder.style.opacity = String(targetAlpha);
        if (op.block === true) {
          await delay(ms);
        }
      } else {
        holder.style.opacity = String(targetAlpha);
        cgItemsEl.appendChild(holder);
      }
    },
    async applyCutin(op, warnings, instant = false) {
      if (disposed) {
        return;
      }
      const existing = cutinMap.get(op.widgetId);
      const ms = instant || reduced ? 0 : Math.max(0, op.fadeMs);
      if (op.portraitId === null) {
        if (existing !== undefined) {
          cutinMap.delete(op.widgetId);
          if (ms > 0) {
            // 原版 CharacterCutin 退场：水平向中心收拢成细缝并淡出
            existing.style.transition = `clip-path ${ms}ms ${EASE_OUT_QUAD}, opacity ${ms}ms linear`;
            existing.style.clipPath = 'inset(0 50% 0 50%)';
            existing.style.opacity = '0';
            if (op.block === true) {
              await delay(ms);
              existing.remove();
            } else {
              void delay(ms).then(() => existing.remove());
            }
          } else {
            existing.remove();
          }
        }
        return;
      }
      const portraitNode = await resolveCutinPortraitNode(op.portraitId, op.expr);
      if (disposed) {
        return;
      }
      if (portraitNode === null) {
        warnings.push(`CharacterCutin 立绘不可用：${op.portraitId}`);
        return;
      }
      const strip = existing ?? doc.createElement('div');
      strip.className = 'ark-sp-cutin';
      strip.dataset.widgetId = op.widgetId;
      const width = op.width ?? 200;
      const offsetX = op.offsetX ?? 0;
      const offsetY = op.offsetY ?? 0;
      strip.style.width = `${width}px`;
      strip.style.left = `${640 + offsetX - width / 2}px`;
      strip.style.top = `${-offsetY}px`;
      strip.replaceChildren(portraitNode);
      if (existing === undefined) {
        cutinsEl.appendChild(strip);
        cutinMap.set(op.widgetId, strip);
      }
      if (ms > 0) {
        // 对齐官剧 fadestyle="horiz_expand_center"：从中心竖缝向两侧水平展开
        strip.style.transition = 'none';
        strip.style.clipPath = 'inset(0 50% 0 50%)';
        strip.style.opacity = '0.25';
        void strip.offsetWidth;
        strip.style.transition = `clip-path ${ms}ms ${EASE_OUT_QUAD}, opacity ${Math.round(ms * 0.65)}ms linear`;
        strip.style.clipPath = 'inset(0 0 0 0)';
        strip.style.opacity = '1';
        if (op.block === true) {
          await delay(ms);
        }
      } else {
        strip.style.transition = 'none';
        strip.style.clipPath = 'inset(0 0 0 0)';
        strip.style.opacity = '1';
      }
    },
    async applyInterlude(op, warnings, instant = false) {
      if (disposed) {
        return;
      }
      const ms = instant || reduced ? 0 : Math.max(0, op.fadeMs ?? 0);
      if (op.clear === true) {
        const existing = interludeMap.get(op.channel);
        if (existing !== undefined) {
          interludeMap.delete(op.channel);
          if (ms > 0) {
            // 远程通讯终端挂断：纵向收束成高亮水平细线后熄灭
            existing.style.transition = `transform ${ms}ms ${EASE_OUT_QUAD}, opacity ${ms}ms linear`;
            existing.style.transform = 'scaleY(0.03) scaleX(0.92)';
            existing.style.opacity = '0';
            void delay(ms).then(() => existing.remove());
          } else {
            existing.remove();
          }
        }
        return;
      }
      const isNew = !interludeMap.has(op.channel);
      let box = interludeMap.get(op.channel);
      if (box === undefined) {
        box = doc.createElement('div');
        box.className = 'ark-sp-interlude';
        box.dataset.channel = String(op.channel);
        interludesEl.appendChild(box);
        interludeMap.set(op.channel, box);
      }
      if (op.sizeW !== undefined && op.sizeH !== undefined) {
        box.style.width = `${op.sizeW}px`;
        box.style.height = `${Math.min(720, op.sizeH)}px`;
      } else if (!box.style.width) {
        box.style.width = '290px';
        box.style.height = '560px';
      }
      const w = Number.parseFloat(box.style.width || '290');
      const h = Number.parseFloat(box.style.height || '560');
      if (op.offsetX !== undefined || op.offsetY !== undefined || !box.style.left) {
        box.style.left = `${640 + (op.offsetX ?? 0) - w / 2}px`;
        box.style.top = `${360 - (op.offsetY ?? 0) - h / 2}px`;
      }
      if (op.portraitId !== undefined) {
        const img = await resolvePortraitImg(op.portraitId);
        if (disposed) {
          return;
        }
        if (img === null) {
          warnings.push(`Interlude 立绘不可用：${op.portraitId}`);
        } else {
          img.className = 'ark-sp-interlude-img';
          if (op.x !== undefined || op.y !== undefined) {
            img.style.transform = `translate3d(${op.x ?? 0}px, ${-(op.y ?? 0)}px, 0)`;
          }
          box.replaceChildren(img);
        }
      }
      const targetAlpha = String(op.alpha ?? 1);
      if (ms > 0 && isNew) {
        // 远程通讯终端接通：自中心水平细线纵向弹开并亮起
        box.style.transition = 'none';
        box.style.transform = 'scaleY(0.04) scaleX(0.92)';
        box.style.opacity = '0.35';
        void box.offsetWidth;
        box.style.transition = `transform ${ms}ms ${EASE_OUT_QUAD}, opacity ${Math.round(ms * 0.7)}ms linear`;
        box.style.transform = 'scaleY(1) scaleX(1)';
        box.style.opacity = targetAlpha;
      } else {
        box.style.transition = ms > 0 ? `opacity ${ms}ms ${EASE_OUT_QUAD}` : 'none';
        box.style.transform = 'scaleY(1) scaleX(1)';
        box.style.opacity = targetAlpha;
      }
    },
    applyAnimText(op) {
      if (disposed) {
        return;
      }
      if (op.text === null) {
        for (const node of animTextMap.values()) {
          node.remove();
        }
        animTextMap.clear();
        return;
      }
      const id = op.id ?? 'default';
      let node = animTextMap.get(id);
      if (node === undefined) {
        node = doc.createElement('div');
        node.className = 'ark-sp-animtext';
        node.dataset.animId = id;
        animTextEl.appendChild(node);
        animTextMap.set(id, node);
      }
      const left = Math.max(40, Math.min(960, 640 + (op.x ?? -360)));
      const top = Math.max(76, Math.min(560, 360 - (op.y ?? -180)));
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
      renderRichText(doc, node, op.text);
    },
    async applyFocusout(op, targets, instant = false) {
      if (disposed) {
        return;
      }
      const ms = instant || reduced ? 0 : Math.max(0, op.durationMs);
      const targetNodes =
        op.target === 'bg'
          ? targets.bg
          : op.target === 'char'
            ? [targets.char]
            : op.target === 'cg'
              ? [targets.cg]
              : [targets.cgitem];
      focusoutState[op.target] = clamp01(op.to);
      if (ms > 0 && op.from !== undefined) {
        applyBlurToNodes(targetNodes, op.from, 0);
        for (const n of targetNodes) {
          void n.offsetWidth;
        }
      }
      applyBlurToNodes(targetNodes, op.to, ms);
      if (ms > 0 && op.block === true) {
        await delay(ms);
      }
    },
    getFocusoutMap() {
      return { ...focusoutState };
    },
    setPortraitLayouts(next) {
      portraitLayouts = next;
    },
    reset(targets) {
      largeBgStrip.replaceChildren();
      largeBgEl.hidden = true;
      largeBgEl.removeAttribute('data-layout');
      largeBgPos = { x: 0, y: 0, xScale: 1, yScale: 1 };
      cgItemsEl.replaceChildren();
      for (const n of cutinMap.values()) {
        n.remove();
      }
      cutinMap.clear();
      for (const n of interludeMap.values()) {
        n.remove();
      }
      interludeMap.clear();
      for (const n of animTextMap.values()) {
        n.remove();
      }
      animTextMap.clear();
      focusoutState.bg = 0;
      focusoutState.char = 0;
      focusoutState.cg = 0;
      focusoutState.cgitem = 0;
      if (targets !== undefined) {
        applyBlurToNodes(targets.bg, 0, 0);
        applyBlurToNodes([targets.char, targets.cg, targets.cgitem], 0, 0);
      }
    },
    dispose() {
      disposed = true;
      for (const handle of timers) {
        clock.clearTimeout(handle);
      }
      timers.clear();
      largeBgEl.remove();
      cgItemsEl.remove();
      interludesEl.remove();
      cutinsEl.remove();
      animTextEl.remove();
    },
  };
}
