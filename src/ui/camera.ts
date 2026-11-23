/**
 * 镜头控制：震屏与缩放都只写 transform，作用在调用方给定的父层上。
 * 减弱动效偏好下不做抖动，缩放改为瞬时完成。
 */

import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';

export interface ShakeOptions {
  amplitude: number;
  durationMs: number;
}

export interface ZoomOptions {
  scale: number;
  durationMs: number;
}

export interface CameraOptions {
  doc?: Document;
  reducedMotion?: boolean;
  clock?: TimerClock;
}

export interface CameraController {
  shake(options: ShakeOptions): void;
  zoom(options: ZoomOptions): void;
  reset(): void;
  getTransform(): string;
  dispose(): void;
}

const FRAME_MS = 16;

function clampScale(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 1;
  }
  return Math.min(10, Math.max(0.01, value));
}

export function createCamera(host: HTMLElement, options: CameraOptions = {}): CameraController {
  const doc = options.doc ?? host.ownerDocument;
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);
  const clock = options.clock ?? createTimerClock(doc);
  const view = doc.defaultView;
  const raf = view?.requestAnimationFrame?.bind(view) ?? null;
  const caf = view?.cancelAnimationFrame?.bind(view) ?? null;
  const useAnimationFrame = options.clock === undefined && raf !== null && caf !== null;

  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let disposed = false;
  let shakeStart = 0;
  let shakeDuration = 0;
  let shakeAmplitude = 0;
  let frameHandle: unknown = null;
  let frameKind: 'none' | 'raf' | 'timer' = 'none';
  let zoomTimer: unknown = null;

  function transformValue(): string {
    return `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
  }

  function paint(): void {
    host.style.transform = transformValue();
  }

  function cancelFrame(): void {
    if (frameKind === 'raf' && frameHandle !== null && caf !== null) {
      caf(frameHandle as number);
    } else if (frameKind === 'timer' && frameHandle !== null) {
      clock.clearTimeout(frameHandle);
    }
    frameHandle = null;
    frameKind = 'none';
  }

  function scheduleFrame(): void {
    if (disposed) {
      return;
    }
    if (useAnimationFrame && raf !== null) {
      frameKind = 'raf';
      frameHandle = raf(tick);
    } else {
      frameKind = 'timer';
      frameHandle = clock.setTimeout(tick, FRAME_MS);
    }
  }

  function stopShake(): void {
    cancelFrame();
    shakeAmplitude = 0;
    offsetX = 0;
    offsetY = 0;
  }

  function tick(): void {
    frameHandle = null;
    frameKind = 'none';
    const elapsed = Date.now() - shakeStart;
    if (shakeDuration <= 0 || elapsed >= shakeDuration) {
      stopShake();
      paint();
      return;
    }
    const progress = elapsed / shakeDuration;
    const decay = 1 - progress;
    offsetX = shakeAmplitude * decay * Math.sin(progress * Math.PI * 8);
    offsetY = shakeAmplitude * 0.5 * decay * Math.cos(progress * Math.PI * 10);
    paint();
    scheduleFrame();
  }

  return {
    shake({ amplitude, durationMs }) {
      if (disposed || reduced || amplitude <= 0 || durationMs <= 0) {
        return;
      }
      stopShake();
      shakeAmplitude = amplitude;
      shakeDuration = durationMs;
      shakeStart = Date.now();
      offsetX = amplitude * 0.5;
      offsetY = amplitude * 0.25;
      host.style.transition = 'none';
      paint();
      scheduleFrame();
    },
    zoom({ scale: target, durationMs }) {
      if (disposed) {
        return;
      }
      scale = clampScale(target);
      const ms = reduced ? 0 : Math.max(0, durationMs);
      if (zoomTimer !== null) {
        clock.clearTimeout(zoomTimer);
        zoomTimer = null;
      }
      if (ms === 0) {
        host.style.transition = 'none';
      } else {
        host.style.transition = `transform ${ms}ms ease-out`;
        zoomTimer = clock.setTimeout(() => {
          zoomTimer = null;
          if (!disposed) {
            host.style.transition = 'none';
          }
        }, ms);
      }
      paint();
    },
    reset() {
      stopShake();
      scale = 1;
      if (zoomTimer !== null) {
        clock.clearTimeout(zoomTimer);
        zoomTimer = null;
      }
      host.style.transition = 'none';
      host.style.removeProperty('transform');
    },
    getTransform() {
      return host.style.transform;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      cancelFrame();
      if (zoomTimer !== null) {
        clock.clearTimeout(zoomTimer);
        zoomTimer = null;
      }
      host.style.transition = 'none';
      host.style.removeProperty('transform');
      scale = 1;
      offsetX = 0;
      offsetY = 0;
    },
  };
}
