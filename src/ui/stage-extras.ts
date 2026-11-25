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
import { renderSafeRichText } from './overlay-text';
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
  const { doc, loader, portraitLayouts } = options;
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
  let largeBgPos = { x: 0, y: 0 };
  const timers = new Set<unknown>();
  let disposed = false;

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

  async function resolvePortraitImg(portraitId: string): Promise<HTMLImageElement | null> {
    if (portraitLayouts !== undefined) {
      const hash = portraitId.indexOf('#');
      const packId = hash >= 0 ? portraitId.slice(0, hash) : portraitId;
      const diff = hash >= 0 ? portraitId.slice(hash + 1) : null;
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
        return;
      }
      largeBgStrip.replaceChildren();
      for (const id of op.images) {
        const url = loader.resolveUrl(id, 'background');
        if (url === null) {
          continue;
        }
        const tile = doc.createElement('div');
        tile.className = 'ark-sp-large-bg-tile';
        tile.style.backgroundImage = `url("${url.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}")`;
        largeBgStrip.appendChild(tile);
      }
      largeBgPos = { x: op.x ?? 0, y: op.y ?? 0 };
      largeBgStrip.style.transition = 'none';
      largeBgStrip.style.transform = `translate3d(${largeBgPos.x}px, ${-largeBgPos.y}px, 0)`;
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
      const fromX = op.xFrom ?? largeBgPos.x;
      const fromY = op.yFrom ?? largeBgPos.y;
      const toX = op.xTo ?? fromX;
      const toY = op.yTo ?? fromY;
      largeBgPos = { x: toX, y: toY };
      const ms = instant || reduced ? 0 : Math.max(0, op.durationMs);
      if (ms > 0) {
        largeBgStrip.style.transition = 'none';
        largeBgStrip.style.transform = `translate3d(${fromX}px, ${-fromY}px, 0)`;
        void largeBgStrip.offsetWidth;
        largeBgStrip.style.transition = `transform ${ms}ms linear`;
        largeBgStrip.style.transform = `translate3d(${toX}px, ${-toY}px, 0)`;
        if (op.block === true) {
          await delay(ms);
        }
      } else {
        largeBgStrip.style.transition = 'none';
        largeBgStrip.style.transform = `translate3d(${toX}px, ${-toY}px, 0)`;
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
      if (op.portraitId === null) {
        if (existing !== undefined) {
          existing.remove();
          cutinMap.delete(op.widgetId);
        }
        return;
      }
      const img = await resolvePortraitImg(op.portraitId);
      if (disposed) {
        return;
      }
      if (img === null) {
        warnings.push(`CharacterCutin 立绘不可用：${op.portraitId}`);
        return;
      }
      const strip = existing ?? doc.createElement('div');
      strip.className = 'ark-sp-cutin';
      strip.dataset.widgetId = op.widgetId;
      const width = op.width ?? 220;
      const offsetX = op.offsetX ?? 0;
      const offsetY = op.offsetY ?? 0;
      strip.style.width = `${width}px`;
      strip.style.left = `${640 + offsetX - width / 2}px`;
      strip.style.top = `${-offsetY}px`;
      img.className = 'ark-sp-cutin-img';
      strip.replaceChildren(img);
      if (existing === undefined) {
        cutinsEl.appendChild(strip);
        cutinMap.set(op.widgetId, strip);
      }
      const ms = instant || reduced ? 0 : Math.max(0, op.fadeMs);
      if (ms > 0) {
        strip.style.transition = 'none';
        strip.style.opacity = '0';
        void strip.offsetWidth;
        strip.style.transition = `opacity ${ms}ms ${EASE_OUT_QUAD}`;
        strip.style.opacity = '1';
        if (op.block === true) {
          await delay(ms);
        }
      } else {
        strip.style.transition = 'none';
        strip.style.opacity = '1';
      }
    },
    async applyInterlude(op, warnings, instant = false) {
      if (disposed) {
        return;
      }
      if (op.clear === true) {
        const existing = interludeMap.get(op.channel);
        if (existing !== undefined) {
          existing.remove();
          interludeMap.delete(op.channel);
        }
        return;
      }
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
      const ms = instant || reduced ? 0 : Math.max(0, op.fadeMs ?? 0);
      box.style.transition = ms > 0 ? `opacity ${ms}ms ${EASE_OUT_QUAD}` : 'none';
      box.style.opacity = String(op.alpha ?? 1);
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
      renderSafeRichText(doc, node, op.text);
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
    reset(targets) {
      largeBgStrip.replaceChildren();
      largeBgEl.hidden = true;
      largeBgPos = { x: 0, y: 0 };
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
