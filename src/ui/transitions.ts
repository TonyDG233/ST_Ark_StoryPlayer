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

export interface TransitionController {
  fade(options: FadeOptions): Promise<void>;
  flash(options: FlashOptions): Promise<void>;
  setBlocker(options: BlockerOptions): Promise<void>;
  clearBlocker(): void;
  crossfadeBackground(
    url: string,
    options?: { durationMs?: number; transform?: BackgroundTransform },
  ): Promise<void>;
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
  let side: BackgroundSide | null = null;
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
      const handle = clock.setTimeout(() => {
        timers.delete(handle);
        resolve();
      }, ms);
      timers.add(handle);
    });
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
      if (aFrom !== undefined && ms > 0) {
        overlay.style.transition = 'none';
        overlay.style.opacity = String(clampAlpha(aFrom));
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
    async crossfadeBackground(url, crossfadeOptions) {
      if (disposed || backgrounds === undefined) {
        return;
      }
      const ms = effective(crossfadeOptions?.durationMs ?? DEFAULT_BACKGROUND_MS);
      const incoming = side === 'a' ? backgrounds.b : backgrounds.a;
      const outgoing = side === null ? null : side === 'a' ? backgrounds.a : backgrounds.b;
      incoming.style.display = 'block';
      incoming.style.backgroundImage = quoteCssUrl(url);
      incoming.style.transform = formatBgTransform(crossfadeOptions?.transform);
      incoming.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms linear`;
      incoming.style.opacity = '1';
      if (outgoing !== null) {
        outgoing.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms linear`;
        outgoing.style.opacity = '0';
      }
      side = side === 'a' ? 'b' : 'a';
      await delay(ms);
    },
    async clearBackground(durationMs = 0) {
      if (disposed || backgrounds === undefined) {
        return;
      }
      const ms = effective(durationMs);
      for (const layer of [backgrounds.a, backgrounds.b]) {
        layer.style.transition = ms === 0 ? 'none' : `opacity ${ms}ms linear`;
        layer.style.opacity = '0';
      }
      await delay(ms);
    },
    getBackgroundSide() {
      return side ?? 'a';
    },
    dispose() {
      disposed = true;
      for (const handle of timers) {
        clock.clearTimeout(handle);
      }
      timers.clear();
    },
  };

  return controller;
}
