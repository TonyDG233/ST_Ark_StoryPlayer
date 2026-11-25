/**
 * 八向电影幕布层（`AVGCurtainPanel`）：
 * - 位于 `.ark-sp-camera` 外层（Blocker 之上、UI 之下），默认 DOTween `Ease.OutQuad`（400ms）；
 * - 方向 0=上 / 2=右 / 4=下 / 6=左；1/3/5/7 为四角 45° 斜切幕；`direction < 0` 撤回全部；
 * - `grad: true` 在内边缘附加 20px 羽化渐变（对齐 PC 2.7.91 `CURTAIN_GRADIENT_PX = 20`）。
 */

import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';

export interface CurtainOptions {
  readonly direction: number;
  readonly fillFrom?: number;
  readonly fillTo?: number;
  readonly alpha?: number;
  readonly alphaFrom?: number;
  readonly fadeMs: number;
  readonly grad?: boolean;
  readonly delayMs?: number;
}

export interface CurtainLayer {
  readonly element: HTMLElement;
  apply(options: CurtainOptions, instant?: boolean): Promise<void>;
  clearAll(): void;
  getActiveDirections(): number[];
  dispose(): void;
}

const STAGE_W = 1280;
const STAGE_H = 720;
const FEATHER_PX = 20;
const EASE_OUT_QUAD = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

function backgroundForDirection(direction: number, grad: boolean): string {
  if (!grad) {
    return '#000000';
  }
  const dirCss: Readonly<Record<number, string>> = {
    0: 'to bottom',
    1: 'to bottom left',
    2: 'to left',
    3: 'to top left',
    4: 'to top',
    5: 'to top right',
    6: 'to right',
    7: 'to bottom right',
  };
  const cssDir = dirCss[direction] ?? 'to bottom';
  return `linear-gradient(${cssDir}, #000000 0%, #000000 calc(100% - ${FEATHER_PX}px), rgba(0, 0, 0, 0) 100%)`;
}

function applyRectForDirection(el: HTMLElement, direction: number, fill: number): void {
  const clamped = clamp01(fill);
  el.style.removeProperty('top');
  el.style.removeProperty('right');
  el.style.removeProperty('bottom');
  el.style.removeProperty('left');
  el.style.removeProperty('transform');

  if (direction === 0) {
    el.style.top = '0';
    el.style.left = '0';
    el.style.width = `${STAGE_W}px`;
    el.style.height = `${(STAGE_H * clamped).toFixed(2)}px`;
    return;
  }
  if (direction === 4) {
    el.style.bottom = '0';
    el.style.left = '0';
    el.style.width = `${STAGE_W}px`;
    el.style.height = `${(STAGE_H * clamped).toFixed(2)}px`;
    return;
  }
  if (direction === 2) {
    el.style.top = '0';
    el.style.right = '0';
    el.style.width = `${(STAGE_W * clamped).toFixed(2)}px`;
    el.style.height = `${STAGE_H}px`;
    return;
  }
  if (direction === 6) {
    el.style.top = '0';
    el.style.left = '0';
    el.style.width = `${(STAGE_W * clamped).toFixed(2)}px`;
    el.style.height = `${STAGE_H}px`;
    return;
  }

  // 四角 45° 斜切幕（direction 1/3/5/7）：以 1600px 宽带按对应旋转角向舞台中心推进。
  const depth = Math.round(1600 * clamped);
  el.style.width = '1800px';
  el.style.height = `${depth}px`;
  if (direction === 1) {
    el.style.top = '0';
    el.style.right = '0';
    el.style.transformOrigin = 'top right';
    el.style.transform = 'translate(35%, -35%) rotate(45deg)';
  } else if (direction === 3) {
    el.style.bottom = '0';
    el.style.right = '0';
    el.style.transformOrigin = 'bottom right';
    el.style.transform = 'translate(35%, 35%) rotate(-45deg)';
  } else if (direction === 5) {
    el.style.bottom = '0';
    el.style.left = '0';
    el.style.transformOrigin = 'bottom left';
    el.style.transform = 'translate(-35%, 35%) rotate(45deg)';
  } else {
    el.style.top = '0';
    el.style.left = '0';
    el.style.transformOrigin = 'top left';
    el.style.transform = 'translate(-35%, -35%) rotate(-45deg)';
  }
}

export function createCurtainLayer(options: {
  doc: Document;
  clock?: TimerClock;
  reducedMotion?: boolean;
}): CurtainLayer {
  const { doc } = options;
  const clock = options.clock ?? createTimerClock(doc);
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);
  const element = doc.createElement('div');
  element.className = 'ark-sp-curtains';
  element.setAttribute('aria-hidden', 'true');

  const panels = new Map<number, HTMLElement>();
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

  function clearAll(): void {
    for (const panel of panels.values()) {
      panel.remove();
    }
    panels.clear();
  }

  return {
    element,
    async apply(curtainOptions, instant = false) {
      if (disposed) {
        return;
      }
      if (curtainOptions.direction < 0) {
        clearAll();
        return;
      }
      const dir = curtainOptions.direction;
      if (!instant && curtainOptions.delayMs !== undefined && curtainOptions.delayMs > 0) {
        await delay(curtainOptions.delayMs);
        if (disposed) {
          return;
        }
      }

      let panel = panels.get(dir);
      if (panel === undefined) {
        panel = doc.createElement('div');
        panel.className = 'ark-sp-curtain';
        panel.dataset.direction = String(dir);
        element.appendChild(panel);
        panels.set(dir, panel);
      }

      const fillTo = clamp01(curtainOptions.fillTo ?? curtainOptions.fillFrom ?? 0);
      const fillFrom =
        curtainOptions.fillFrom !== undefined ? clamp01(curtainOptions.fillFrom) : undefined;
      const alphaTo = clamp01(curtainOptions.alpha ?? 1);
      const alphaFrom =
        curtainOptions.alphaFrom !== undefined ? clamp01(curtainOptions.alphaFrom) : undefined;
      const ms = instant || reduced ? 0 : Math.max(0, curtainOptions.fadeMs);

      panel.style.background = backgroundForDirection(dir, curtainOptions.grad === true);
      if (ms > 0 && (fillFrom !== undefined || alphaFrom !== undefined)) {
        panel.style.transition = 'none';
        applyRectForDirection(panel, dir, fillFrom ?? fillTo);
        panel.style.opacity = String(alphaFrom ?? alphaTo);
        void panel.offsetWidth;
        panel.style.transition = `width ${ms}ms ${EASE_OUT_QUAD}, height ${ms}ms ${EASE_OUT_QUAD}, opacity ${ms}ms ${EASE_OUT_QUAD}`;
      } else {
        panel.style.transition =
          ms > 0
            ? `width ${ms}ms ${EASE_OUT_QUAD}, height ${ms}ms ${EASE_OUT_QUAD}, opacity ${ms}ms ${EASE_OUT_QUAD}`
            : 'none';
      }
      applyRectForDirection(panel, dir, fillTo);
      panel.style.opacity = String(alphaTo);

      await delay(ms);
      if (!disposed && (fillTo <= 0.001 || alphaTo <= 0.001)) {
        panel.remove();
        if (panels.get(dir) === panel) {
          panels.delete(dir);
        }
      }
    },
    clearAll,
    getActiveDirections() {
      return Array.from(panels.keys()).sort((a, b) => a - b);
    },
    dispose() {
      disposed = true;
      for (const handle of timers) {
        clock.clearTimeout(handle);
      }
      timers.clear();
      clearAll();
      element.remove();
    },
  };
}
