/**
 * 居中道具展示层（`ShowItem` / `HideItem`）：
 * - 对齐 PC 2.7.91 `slot_showItem_photo`（32px 衬边相框）与 `slot_showItem_cutin`（`width × 720` 裁切窗）；
 * - 位于 `.ark-sp-camera` 内层（CG 之上）。
 */

import type { AssetLoader } from './asset-loader';
import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';

export const SHOWITEM_FRAME_BORDER = 32;

export interface ShowItemOptions {
  readonly image: string;
  readonly fadeStyle?: string;
  readonly fadeMs: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly width?: number;
}

export interface ShowItemLayer {
  readonly element: HTMLElement;
  show(options: ShowItemOptions, instant?: boolean): Promise<string | null>;
  hide(fadeMs: number, instant?: boolean): Promise<void>;
  clear(): void;
  getCurrentImage(): string | null;
  dispose(): void;
}

export function createShowItemLayer(options: {
  doc: Document;
  loader: AssetLoader;
  clock?: TimerClock;
  reducedMotion?: boolean;
}): ShowItemLayer {
  const { doc, loader } = options;
  const clock = options.clock ?? createTimerClock(doc);
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);

  const element = doc.createElement('div');
  element.className = 'ark-sp-item';
  element.hidden = true;

  let currentImage: string | null = null;
  let token = 0;
  let disposed = false;
  const timers = new Set<unknown>();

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

  function clear(): void {
    token += 1;
    currentImage = null;
    element.hidden = true;
    element.style.transition = 'none';
    element.style.opacity = '0';
    element.replaceChildren();
  }

  return {
    element,
    async show(showOptions, instant = false) {
      if (disposed) {
        return null;
      }
      token += 1;
      const myToken = token;
      let img: HTMLImageElement;
      try {
        img = await loader.loadImage(showOptions.image, 'item');
      } catch (error) {
        return `道具图片不可用：${showOptions.image}（${error instanceof Error ? error.message : String(error)}）`;
      }
      if (disposed || myToken !== token) {
        return null;
      }

      currentImage = showOptions.image;
      const frame = doc.createElement('div');
      const isCutin = showOptions.width !== undefined && showOptions.width > 0;
      frame.className = isCutin ? 'ark-sp-item-cutin' : 'ark-sp-item-photo';
      if (isCutin && showOptions.width !== undefined) {
        frame.style.width = `${showOptions.width}px`;
      }
      if (showOptions.offsetX !== undefined || showOptions.offsetY !== undefined) {
        const ox = showOptions.offsetX ?? 0;
        const oy = showOptions.offsetY ?? 0;
        frame.style.transform = `translate3d(${ox}px, ${-oy}px, 0)`;
      }
      img.className = 'ark-sp-item-img';
      frame.appendChild(img);
      element.replaceChildren(frame);
      element.hidden = false;

      const ms = instant || reduced ? 0 : Math.max(0, showOptions.fadeMs);
      if (ms > 0) {
        element.style.transition = 'none';
        element.style.opacity = '0';
        void element.offsetWidth;
        element.style.transition = `opacity ${ms}ms ease-out`;
        element.style.opacity = '1';
        await delay(ms);
      } else {
        element.style.transition = 'none';
        element.style.opacity = '1';
      }
      return null;
    },
    async hide(fadeMs, instant = false) {
      if (disposed || currentImage === null) {
        return;
      }
      token += 1;
      const myToken = token;
      const ms = instant || reduced ? 0 : Math.max(0, fadeMs);
      element.style.transition = ms > 0 ? `opacity ${ms}ms ease-out` : 'none';
      element.style.opacity = '0';
      await delay(ms);
      if (!disposed && myToken === token) {
        currentImage = null;
        element.hidden = true;
        element.replaceChildren();
      }
    },
    clear,
    getCurrentImage() {
      return currentImage;
    },
    dispose() {
      disposed = true;
      for (const handle of timers) {
        clock.clearTimeout(handle);
      }
      timers.clear();
      clear();
      element.remove();
    },
  };
}
