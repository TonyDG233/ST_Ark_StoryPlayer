/**
 * 镜头控制：震屏与缩放都只写 transform，作用在调用方给定的父层上。
 * 减弱动效偏好下不做抖动，缩放改为瞬时完成。
 */

import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';

export interface ShakeOptions {
  amplitude: number;
  durationMs: number;
  xStrength?: number;
  yStrength?: number;
  vibrato?: number;
  randomness?: number;
  fadeOut?: boolean;
  stop?: boolean;
}

export interface ZoomOptions {
  scale: number;
  durationMs: number;
}

export interface CameraEffectOptions {
  effect: 'grayscale' | 'colorinverse' | 'chaos';
  amount: number;
  initAmount?: number;
  durationMs: number;
  keep?: boolean;
}

export interface CameraEffectSnapshot {
  readonly grayscale: number;
  readonly inverse: number;
  readonly chaos: number;
}

export interface CameraOptions {
  doc?: Document;
  reducedMotion?: boolean;
  clock?: TimerClock;
}

export interface CameraController {
  shake(options: ShakeOptions): void;
  zoom(options: ZoomOptions): void;
  setEffect(options: CameraEffectOptions): Promise<void>;
  getEffect(): CameraEffectSnapshot;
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
  let grayscale = 0;
  let inverse = 0;
  let chaos = 0;
  let effectToken = 0;
  let effectTimer: unknown = null;
  let disposed = false;
  let shakeStart = 0;
  let shakeDuration = 0;
  let shakeX = 0;
  let shakeY = 0;
  let shakeVibrato = 10;
  let shakeFadeOut = true;
  let shakeStep = -1;
  let frameHandle: unknown = null;
  let frameKind: 'none' | 'raf' | 'timer' = 'none';
  let zoomTimer: unknown = null;

  function clamp01(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.min(1, Math.max(0, value));
  }

  function paintFilter(): void {
    const parts: string[] = [];
    if (grayscale > 0.001) {
      parts.push(`grayscale(${grayscale.toFixed(3)})`);
    }
    if (inverse > 0.001) {
      parts.push(`invert(${inverse.toFixed(3)})`);
    }
    if (chaos > 0.001) {
      const contrast = 1 + 0.35 * chaos;
      const saturate = 1 + 0.5 * chaos;
      const hue = 25 * chaos;
      parts.push(
        `contrast(${contrast.toFixed(3)}) saturate(${saturate.toFixed(3)}) hue-rotate(${hue.toFixed(1)}deg)`,
      );
    }
    if (parts.length === 0) {
      host.style.removeProperty('filter');
    } else {
      host.style.filter = parts.join(' ');
    }
  }

  function cancelEffectTimer(): void {
    if (effectTimer !== null) {
      clock.clearTimeout(effectTimer);
      effectTimer = null;
    }
  }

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
    shakeX = 0;
    shakeY = 0;
    shakeStep = -1;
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
    const decay = shakeFadeOut ? 1 - progress : 1;
    const stepMs = 1000 / Math.max(1, shakeVibrato);
    const step = Math.floor(elapsed / stepMs);
    if (step !== shakeStep) {
      shakeStep = step;
      const angle = (step * 2.399963229728653) % (Math.PI * 2);
      offsetX = shakeX * decay * Math.cos(angle);
      offsetY = shakeY * decay * Math.sin(angle);
    }
    paint();
    scheduleFrame();
  }

  return {
    shake(options) {
      if (disposed) {
        return;
      }
      if (options.stop === true) {
        stopShake();
        paint();
        return;
      }
      const x = options.xStrength ?? options.amplitude;
      const y = options.yStrength ?? options.amplitude * 0.5;
      if (reduced || (Math.abs(x) <= 0 && Math.abs(y) <= 0) || options.durationMs <= 0) {
        return;
      }
      stopShake();
      shakeX = x;
      shakeY = y;
      shakeVibrato = Math.max(1, Math.trunc(options.vibrato ?? 10));
      shakeFadeOut = options.fadeOut ?? true;
      shakeDuration = options.durationMs;
      shakeStart = Date.now();
      offsetX = x * 0.5;
      offsetY = y * 0.5;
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
    async setEffect(effectOptions) {
      if (disposed) {
        return;
      }
      const targetAmount = clamp01(effectOptions.amount);
      if (effectOptions.effect === 'colorinverse') {
        inverse = targetAmount;
        paintFilter();
        return;
      }
      effectToken += 1;
      const token = effectToken;
      cancelEffectTimer();

      const currentValue = effectOptions.effect === 'grayscale' ? grayscale : chaos;
      const from =
        effectOptions.initAmount !== undefined && effectOptions.initAmount >= -1e-5
          ? clamp01(effectOptions.initAmount)
          : currentValue;
      const ms = reduced ? 0 : Math.max(0, effectOptions.durationMs);
      const writeValue = (val: number): void => {
        if (effectOptions.effect === 'grayscale') {
          grayscale = val;
        } else {
          chaos = val;
        }
        paintFilter();
      };

      if (ms <= 0) {
        writeValue(effectOptions.keep === false ? 0 : targetAmount);
        return;
      }

      writeValue(from);
      const steps = Math.max(1, Math.ceil(ms / FRAME_MS));
      await new Promise<void>((resolve) => {
        let step = 0;
        const tickEffect = (): void => {
          effectTimer = null;
          if (disposed || token !== effectToken) {
            resolve();
            return;
          }
          step += 1;
          const t = Math.min(1, step / steps);
          // 原版 AVGCameraEffect 使用 DOTween Ease.OutQuad。
          const eased = 1 - (1 - t) * (1 - t);
          writeValue(from + (targetAmount - from) * eased);
          if (step < steps) {
            effectTimer = clock.setTimeout(tickEffect, FRAME_MS);
            return;
          }
          if (effectOptions.keep === false) {
            writeValue(0);
          }
          resolve();
        };
        effectTimer = clock.setTimeout(tickEffect, FRAME_MS);
      });
    },
    getEffect() {
      return { grayscale, inverse, chaos };
    },
    reset() {
      stopShake();
      scale = 1;
      grayscale = 0;
      inverse = 0;
      chaos = 0;
      effectToken += 1;
      cancelEffectTimer();
      if (zoomTimer !== null) {
        clock.clearTimeout(zoomTimer);
        zoomTimer = null;
      }
      host.style.transition = 'none';
      host.style.removeProperty('transform');
      host.style.removeProperty('filter');
    },
    getTransform() {
      return host.style.transform;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      effectToken += 1;
      cancelEffectTimer();
      cancelFrame();
      if (zoomTimer !== null) {
        clock.clearTimeout(zoomTimer);
        zoomTimer = null;
      }
      host.style.transition = 'none';
      host.style.removeProperty('transform');
      host.style.removeProperty('filter');
      scale = 1;
      grayscale = 0;
      inverse = 0;
      chaos = 0;
      offsetX = 0;
      offsetY = 0;
    },
  };
}
