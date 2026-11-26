/**
 * 转场：遮罩式淡入淡出 / 闪白，以及背景双层 crossfade。
 * 背景切换只改 opacity 与 background-image，两个背景层始终保留在文档流中。
 */

import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';

export interface FadeOptions {
  direction: 'in' | 'out';
  color?: string;
  durationMs: number;
}

export interface FlashOptions {
  color: string;
  durationMs: number;
}

export interface BackgroundLayers {
  readonly a: HTMLElement;
  readonly b: HTMLElement;
}

export interface TransitionOptions {
  doc?: Document;
  overlay: HTMLElement;
  backgrounds?: BackgroundLayers;
  clock?: TimerClock;
  reducedMotion?: boolean;
}

export type BackgroundSide = 'a' | 'b';

export interface BlockerOptions {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly aFrom?: number;
  readonly durationMs: number;
}

export interface BackgroundTransform {
  readonly x?: number;
  readonly y?: number;
  readonly xScale?: number;
  readonly yScale?: number;
}

export interface BackgroundTweenOptions {
  readonly xFrom?: number;
  readonly xTo?: number;
  readonly yFrom?: number;
  readonly yTo?: number;
  readonly xScaleFrom?: number;
  readonly xScaleTo?: number;
  readonly yScaleFrom?: number;
  readonly yScaleTo?: number;
  readonly durationMs: number;
  readonly ease?: string;
}

export interface TransitionController {
  fade(options: FadeOptions): Promise<void>;
  flash(options: FlashOptions): Promise<void>;
  setBlocker(options: BlockerOptions): Promise<void>;
  clearBlocker(): void;
  cancelPending(): void;
  crossfadeBackground(
    url: string,
    options?: { durationMs?: number; transform?: BackgroundTransform },
  ): Promise<void>;
  tweenBackground(options: BackgroundTweenOptions): Promise<void>;
  clearBackground(durationMs?: number): Promise<void>;
  getBackgroundSide(): BackgroundSide;
  dispose(): void;
}

const DEFAULT_BACKGROUND_MS = 300;

function quoteCssUrl(url: string): string {
  return `url("${url.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`;
}

export function createTransitions(options: TransitionOptions): TransitionController {
  const { overlay, backgrounds } = options;
  const doc = options.doc ?? overlay.ownerDocument;
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);
  const clock = options.clock ?? createTimerClock(doc);
  const timers = new Set<unknown>();
  const pendingResolvers = new Set<() => void>();
  let side: BackgroundSide | null = null;
  let currentBgTransform = { x: 0, y: 0, xScale: 1, yScale: 1 };
  let disposed = false;

  if (backgrounds !== undefined) {
    for (const layer of [backgrounds.a, backgrounds.b]) {
      layer.style.opacity = '0';
      layer.style.transition = 'none';
    }
  }

  function delay(ms: number): Promise<void> {
    if (ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = (): void => {
        pendingResolvers.delete(done);
        resolve();
      };
      pendingResolvers.add(done);
      const handle = clock.setTimeout(() => {
        timers.delete(handle);
        done();
      }, ms);
      timers.add(handle);
    });
  }

  function cancelPending(): void {
    for (const handle of timers) {
      clock.clearTimeout(handle);
    }
    timers.clear();
    for (const done of [...pendingResolvers]) {
      done();
    }
    pendingResolvers.clear();
  }

  function effective(ms: number): number {
    return reduced ? 0 : Math.max(0, ms);
  }

  function applyOpacity(layer: HTMLElement, value: string, ms: number): void {
    layer.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms ease`;
    layer.style.opacity = value;
  }

  function clampChannel(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    const scaled = value <= 1 ? value * 255 : value;
    return Math.max(0, Math.min(255, Math.round(scaled)));
  }

  function clampAlpha(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.min(1, value));
  }

  function formatBgTransform(transform?: BackgroundTransform): string {
    if (transform === undefined) {
      return '';
    }
    const x = transform.x ?? 0;
    const y = transform.y ?? 0;
    const xs = transform.xScale ?? 1;
    const ys = transform.yScale ?? 1;
    if (x === 0 && y === 0 && xs === 1 && ys === 1) {
      return '';
    }
    return `translate3d(${x}px, ${-y}px, 0) scale(${xs}, ${ys})`;
  }

  function resolveCssEase(ease?: string): string {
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

  const controller: TransitionController = {
    async fade({ direction, color, durationMs }) {
      if (disposed) {
        return;
      }
      const ms = effective(durationMs);
      overlay.style.background = color ?? '#000000';
      applyOpacity(overlay, direction === 'out' ? '1' : '0', ms);
      await delay(ms);
    },
    async flash({ color, durationMs }) {
      if (disposed) {
        return;
      }
      const ms = effective(durationMs);
      overlay.style.background = color;
      overlay.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms ease-out`;
      overlay.style.opacity = '1';
      if (ms === 0) {
        overlay.style.opacity = '0';
        return;
      }
      await delay(ms);
      if (!disposed) {
        overlay.style.opacity = '0';
      }
    },
    async setBlocker({ r, g, b, a, aFrom, durationMs }) {
      if (disposed) {
        return;
      }
      const ms = effective(durationMs);
      overlay.style.background = `rgb(${clampChannel(r)}, ${clampChannel(g)}, ${clampChannel(b)})`;
      if (ms > 0) {
        if (aFrom !== undefined) {
          overlay.style.transition = 'none';
          overlay.style.opacity = String(clampAlpha(aFrom));
        }
        // 强制回流，避免前一条 fadetime=0 立即设 opacity 与本条渐入/渐出被浏览器合并跳过动画。
        void overlay.offsetWidth;
      }
      overlay.style.transition =
        ms === 0 ? 'none' : `opacity ${ms}ms cubic-bezier(0.25, 0.46, 0.45, 0.94)`;
      overlay.style.opacity = String(clampAlpha(a));
      await delay(ms);
    },
    clearBlocker() {
      if (disposed) {
        return;
      }
      overlay.style.transition = 'none';
      overlay.style.opacity = '0';
    },
    cancelPending,
    async crossfadeBackground(url, crossfadeOptions) {
      if (disposed || backgrounds === undefined) {
        return;
      }
      const ms = effective(crossfadeOptions?.durationMs ?? DEFAULT_BACKGROUND_MS);
      const incoming = side === 'a' ? backgrounds.b : backgrounds.a;
      const outgoing = side === null ? null : side === 'a' ? backgrounds.a : backgrounds.b;
      currentBgTransform = {
        x: crossfadeOptions?.transform?.x ?? 0,
        y: crossfadeOptions?.transform?.y ?? 0,
        xScale: crossfadeOptions?.transform?.xScale ?? 1,
        yScale: crossfadeOptions?.transform?.yScale ?? 1,
      };
      incoming.style.display = 'block';
      incoming.style.backgroundImage = quoteCssUrl(url);
      incoming.style.transform = formatBgTransform(currentBgTransform);
      incoming.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms linear`;
      incoming.style.opacity = '1';
      if (outgoing !== null) {
        outgoing.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms linear`;
        outgoing.style.opacity = '0';
      }
      side = side === 'a' ? 'b' : 'a';
      await delay(ms);
    },
    async tweenBackground(tweenOptions) {
      if (disposed || backgrounds === undefined) {
        return;
      }
      const activeLayer = side === 'b' ? backgrounds.b : backgrounds.a;
      const ms = effective(tweenOptions.durationMs);
      const from = {
        x: tweenOptions.xFrom ?? currentBgTransform.x,
        y: tweenOptions.yFrom ?? currentBgTransform.y,
        xScale: tweenOptions.xScaleFrom ?? currentBgTransform.xScale,
        yScale: tweenOptions.yScaleFrom ?? currentBgTransform.yScale,
      };
      const to = {
        x: tweenOptions.xTo ?? from.x,
        y: tweenOptions.yTo ?? from.y,
        xScale: tweenOptions.xScaleTo ?? from.xScale,
        yScale: tweenOptions.yScaleTo ?? from.yScale,
      };
      currentBgTransform = to;
      if (ms > 0) {
        activeLayer.style.transition = 'none';
        activeLayer.style.transform = formatBgTransform(from);
        void activeLayer.offsetWidth;
        activeLayer.style.transition = `transform ${ms}ms ${resolveCssEase(tweenOptions.ease)}`;
        activeLayer.style.transform = formatBgTransform(to);
        await delay(ms);
      } else {
        activeLayer.style.transition = 'none';
        activeLayer.style.transform = formatBgTransform(to);
      }
    },
    async clearBackground(durationMs = 0) {
      if (disposed || backgrounds === undefined) {
        return;
      }
      const ms = effective(durationMs);
      currentBgTransform = { x: 0, y: 0, xScale: 1, yScale: 1 };
      for (const layer of [backgrounds.a, backgrounds.b]) {
        layer.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms linear`;
        layer.style.opacity = '0';
        layer.style.removeProperty('transform');
      }
      await delay(ms);
    },
    getBackgroundSide() {
      return side ?? 'a';
    },
    dispose() {
      disposed = true;
      cancelPending();
    },
  };

  return controller;
}
