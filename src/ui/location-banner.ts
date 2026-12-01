/**
 * 《明日方舟》原版地点/时间跳转报幕组件（1280×720 舞台左下角 1:1 复刻）：
 * - 四层无硬框结构：极柔无边界暗色渐隐背光 + 左侧三层同心旋转 45° 菱形徽标 +
 *   右侧 1px 水平渐隐细线 + 主/副双行标题（单行时主标题垂直居中对齐菱形中心）；
 * - 逐帧时间轴（0 → 4400ms）：
 *   - 极速入场（0 → 180ms）：中层暗菱/核心白菱/文字 0→100ms 跃升至 0.9，外框白菱滞后 ~30ms 微扩（0.86→1.0）+ 细线自左向右展开；
 *   - 稳定停留（180 → 3560ms）：全层静止稳重，支持点击屏幕平滑快进进入退场；
 *   - 错峰退场（3560 → 4400ms）：菱形徽标 + 细线率先在 420ms 内淡出（外框微缩 1.0→0.96），文字慢速拖尾 ~800ms 柔和溶解；
 *   - 尾段非阻塞（最后 ~250ms）：提前 resolve Promise，允许下一条舞台指令并行启动；切场/回跳/跳过/关动效零残留。
 */

import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';
import { renderRichText } from './rich-text-dom';

export const LOCATION_BANNER_ENTER_MS = 180;
export const LOCATION_BANNER_OUTER_LAG_MS = 30;
export const LOCATION_BANNER_RIPPLE_DURATION_MS = 3000;
export const LOCATION_BANNER_STEADY_END_MS = 3560;
export const LOCATION_BANNER_EMBLEM_EXIT_MS = 420;
export const LOCATION_BANNER_TEXT_EXIT_MS = 800;
export const LOCATION_BANNER_TOTAL_MS = 4400;
export const LOCATION_BANNER_NON_BLOCKING_TAIL_MS = 250;

export interface LocationBannerFrame {
  readonly visible: boolean;
  readonly done: boolean;
  readonly glowOpacity: number;
  readonly midCoreOpacity: number;
  readonly outerOpacity: number;
  readonly outerScale: number;
  readonly rippleOpacity: number;
  readonly rippleScale: number;
  readonly coreDotOpacity: number;
  readonly coreDotScale: number;
  readonly coreGridOpacity: number;
  readonly coreGridRotateDeg: number;
  readonly coreGridScale: number;
  readonly coreNeedleOpacity: number;
  readonly coreNeedleScaleY: number;
  readonly lineOpacity: number;
  readonly lineScaleX: number;
  readonly textOpacity: number;
  readonly textTranslateX: number;
}

export interface LocationBannerShowInput {
  readonly title: string;
  readonly subtitle?: string;
  readonly durationMs?: number;
}

export interface LocationBannerLayerOptions {
  readonly clock?: TimerClock;
  readonly reducedMotion?: boolean;
}

export interface LocationBannerLayer {
  readonly element: HTMLElement;
  show(input: LocationBannerShowInput, options?: { readonly instant?: boolean }): Promise<void>;
  fastForwardExit(): boolean;
  seekForTest(elapsedMs: number): void;
  setReducedMotion(reduced: boolean): void;
  isActive(): boolean;
  getCurrentState(): {
    readonly title: string;
    readonly subtitle: string;
    readonly elapsedMs: number;
  } | null;
  clear(): void;
  dispose(): void;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** `cubic-bezier(0.22, 1, 0.36, 1)` 牛顿迭代求解，无过冲、极速到位。 */
function evalCubicBezierOut(x: number): number {
  const t0 = clamp01(x);
  if (t0 === 0 || t0 === 1) return t0;
  const x1 = 0.22;
  const y1 = 1.0;
  const x2 = 0.36;
  const y2 = 1.0;

  const sampleX = (u: number): number =>
    3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
  const sampleDX = (u: number): number =>
    3 * (1 - u) * (1 - u) * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
  const sampleY = (u: number): number =>
    3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;

  let u = t0;
  for (let i = 0; i < 6; i += 1) {
    const err = sampleX(u) - t0;
    const dx = sampleDX(u);
    if (Math.abs(err) < 1e-4 || Math.abs(dx) < 1e-5) break;
    u = clamp01(u - err / dx);
  }
  return clamp01(sampleY(u));
}

function smoothstep(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

function evaluateRippleAndCore(t: number): {
  readonly rippleOpacity: number;
  readonly rippleScale: number;
  readonly coreDotOpacity: number;
  readonly coreDotScale: number;
  readonly coreGridOpacity: number;
  readonly coreGridRotateDeg: number;
  readonly coreGridScale: number;
  readonly coreNeedleOpacity: number;
  readonly coreNeedleScaleY: number;
} {
  // 宽边菱形波纹：0 → 3000ms 单次大幅减速外扩（起亮快、尾段柔和消散）
  let rippleOpacity = 0;
  let rippleScale = 0.5;
  if (t > 0 && t < LOCATION_BANNER_RIPPLE_DURATION_MS) {
    const rp = t / LOCATION_BANNER_RIPPLE_DURATION_MS;
    const expandEase = 1 - (1 - rp) ** 3.2;
    rippleScale = 0.5 + 0.88 * expandEase;
    if (t <= 220) {
      rippleOpacity = 0.86 * evalCubicBezierOut(t / 220);
    } else {
      const fadeP = (t - 220) / (LOCATION_BANNER_RIPPLE_DURATION_MS - 220);
      rippleOpacity = 0.86 * (1 - fadeP) ** 1.55;
    }
  }

  // 中心三段微动效：0→280ms 中心白点平滑放大 → 210→560ms 2×2 四格风车旋转 → 480ms+ 垂直罗盘指针定型
  let coreDotOpacity = 0;
  let coreDotScale = 0.18;
  if (t > 0 && t < 280) {
    if (t <= 210) {
      const p = clamp01(t / 210);
      coreDotScale = 0.18 + 0.78 * (p * p * (3 - 2 * p));
      coreDotOpacity = 1;
    } else {
      const p = (t - 210) / 70;
      coreDotScale = 0.96 + 0.12 * p;
      coreDotOpacity = 1 - smoothstep(p);
    }
  }

  let coreGridOpacity = 0;
  let coreGridRotateDeg = 45;
  let coreGridScale = 0.86;
  if (t >= 210 && t < 560) {
    const gp = (t - 210) / 350;
    coreGridRotateDeg = 45 + 90 * evalCubicBezierOut(gp);
    if (t < 280) {
      const p = (t - 210) / 70;
      coreGridOpacity = smoothstep(p);
      coreGridScale = 0.84 + 0.18 * evalCubicBezierOut(p);
    } else if (t <= 470) {
      coreGridOpacity = 1;
      coreGridScale = 1.02 - 0.04 * ((t - 280) / 190);
    } else {
      const p = (t - 470) / 90;
      coreGridOpacity = 1 - smoothstep(p);
      coreGridScale = 0.98 - 0.16 * p;
    }
  }

  let coreNeedleOpacity = 0;
  let coreNeedleScaleY = 0.55;
  if (t >= 480) {
    if (t < 620) {
      const np = evalCubicBezierOut((t - 480) / 140);
      coreNeedleOpacity = np;
      coreNeedleScaleY = 0.55 + 0.45 * np;
    } else {
      coreNeedleOpacity = 1;
      coreNeedleScaleY = 1;
    }
  }

  return {
    rippleOpacity,
    rippleScale,
    coreDotOpacity,
    coreDotScale,
    coreGridOpacity,
    coreGridRotateDeg,
    coreGridScale,
    coreNeedleOpacity,
    coreNeedleScaleY,
  };
}

/** 纯函数时间轴求值器：按毫秒时间戳计算 4 层 + 宽边波纹 + 中心三段微动效，支持单测与精确截帧。 */
export function evaluateLocationBannerFrame(
  rawElapsedMs: number,
  totalDurationMs = LOCATION_BANNER_TOTAL_MS,
): LocationBannerFrame {
  const totalMs = Math.max(600, totalDurationMs);
  const scale = totalMs / LOCATION_BANNER_TOTAL_MS;
  const t = rawElapsedMs / scale;

  if (t <= 0) {
    return {
      visible: true,
      done: false,
      glowOpacity: 0,
      midCoreOpacity: 0,
      outerOpacity: 0,
      outerScale: 0.86,
      rippleOpacity: 0,
      rippleScale: 0.5,
      coreDotOpacity: 0,
      coreDotScale: 0.25,
      coreGridOpacity: 0,
      coreGridRotateDeg: 45,
      coreGridScale: 0.86,
      coreNeedleOpacity: 0,
      coreNeedleScaleY: 0.55,
      lineOpacity: 0,
      lineScaleX: 0,
      textOpacity: 0,
      textTranslateX: -4,
    };
  }

  if (t >= LOCATION_BANNER_TOTAL_MS) {
    return {
      visible: false,
      done: true,
      glowOpacity: 0,
      midCoreOpacity: 0,
      outerOpacity: 0,
      outerScale: 0.96,
      rippleOpacity: 0,
      rippleScale: 1.38,
      coreDotOpacity: 0,
      coreDotScale: 1,
      coreGridOpacity: 0,
      coreGridRotateDeg: 135,
      coreGridScale: 0.82,
      coreNeedleOpacity: 0,
      coreNeedleScaleY: 1,
      lineOpacity: 0,
      lineScaleX: 1,
      textOpacity: 0,
      textTranslateX: 0,
    };
  }

  const extra = evaluateRippleAndCore(t);

  // 1. 极速入场（0 → 180ms）
  if (t < LOCATION_BANNER_ENTER_MS) {
    // 中层灰菱 + 中心徽标 + 文字：0→100ms 极速跃升至 0.9，100→180ms 补满至 1.0
    const rapidOpacity =
      t <= 100
        ? 0.9 * evalCubicBezierOut(t / 100)
        : 0.9 + 0.1 * clamp01((t - 100) / (LOCATION_BANNER_ENTER_MS - 100));
    const enterEase = evalCubicBezierOut(t / LOCATION_BANNER_ENTER_MS);
    const outerP = clamp01(
      (t - LOCATION_BANNER_OUTER_LAG_MS) /
        (LOCATION_BANNER_ENTER_MS - LOCATION_BANNER_OUTER_LAG_MS),
    );
    const outerEase = evalCubicBezierOut(outerP);
    return {
      visible: true,
      done: false,
      glowOpacity: enterEase,
      midCoreOpacity: rapidOpacity,
      outerOpacity: outerEase,
      outerScale: 0.86 + 0.14 * outerEase,
      ...extra,
      lineOpacity: outerEase,
      lineScaleX: outerEase,
      textOpacity: rapidOpacity,
      textTranslateX: -4 * (1 - enterEase),
    };
  }

  // 2. 稳定停留（180 → 3560ms）：期间波纹持续外扩渐隐，中心完成四格风车→罗盘指针定型
  if (t <= LOCATION_BANNER_STEADY_END_MS) {
    return {
      visible: true,
      done: false,
      glowOpacity: 1,
      midCoreOpacity: 1,
      outerOpacity: 1,
      outerScale: 1,
      ...extra,
      lineOpacity: 1,
      lineScaleX: 1,
      textOpacity: 1,
      textTranslateX: 0,
    };
  }

  // 3. 错峰退场（3560 → 4400ms）：菱形与细线 420ms 率先归零，文字 800ms 柔和拖尾溶解
  const exitElapsed = t - LOCATION_BANNER_STEADY_END_MS;
  const emblemP = smoothstep(exitElapsed / LOCATION_BANNER_EMBLEM_EXIT_MS);
  const textP = smoothstep(exitElapsed / LOCATION_BANNER_TEXT_EXIT_MS);
  const emblemAlpha = 1 - emblemP;
  const textAlpha = 1 - textP;

  return {
    visible: true,
    done: false,
    glowOpacity: textAlpha,
    midCoreOpacity: emblemAlpha,
    outerOpacity: emblemAlpha,
    outerScale: 1 - 0.04 * emblemP,
    ...extra,
    rippleOpacity: 0,
    lineOpacity: emblemAlpha,
    lineScaleX: 1,
    textOpacity: textAlpha,
    textTranslateX: 0,
  };
}

export function createLocationBannerLayer(
  doc: Document,
  options: LocationBannerLayerOptions = {},
): LocationBannerLayer {
  const clock = options.clock ?? createTimerClock(doc);
  let reduced = options.reducedMotion ?? prefersReducedMotion(doc);

  const element = doc.createElement('div');
  element.className = 'ark-sp-loc-banner ark-sp-location-banner';
  element.setAttribute('aria-live', 'polite');
  element.hidden = true;

  const glowEl = doc.createElement('div');
  glowEl.className = 'ark-sp-loc-glow';

  const emblemEl = doc.createElement('div');
  emblemEl.className = 'ark-sp-loc-emblem';

  const rippleEl = doc.createElement('div');
  rippleEl.className = 'ark-sp-loc-diamond ark-sp-loc-ripple';

  const outerEl = doc.createElement('div');
  outerEl.className = 'ark-sp-loc-diamond ark-sp-loc-diamond-outer';

  const midEl = doc.createElement('div');
  midEl.className = 'ark-sp-loc-diamond ark-sp-loc-diamond-mid';

  const coreEl = doc.createElement('div');
  coreEl.className = 'ark-sp-loc-core';

  const coreDotEl = doc.createElement('div');
  coreDotEl.className = 'ark-sp-loc-diamond ark-sp-loc-diamond-core';

  const coreGridEl = doc.createElement('div');
  coreGridEl.className = 'ark-sp-loc-core-grid';
  for (let i = 0; i < 4; i += 1) {
    const cell = doc.createElement('span');
    cell.className = 'ark-sp-loc-core-cell';
    coreGridEl.appendChild(cell);
  }

  const coreNeedleEl = doc.createElement('div');
  coreNeedleEl.className = 'ark-sp-loc-core-needle';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const needleSvg = doc.createElementNS(SVG_NS, 'svg');
  needleSvg.setAttribute('viewBox', '0 0 28 42');
  needleSvg.setAttribute('width', '28');
  needleSvg.setAttribute('height', '42');
  needleSvg.setAttribute('aria-hidden', 'true');
  // 严格对齐原版上下对分指南针造型（放大至内灰菱形 ~76% 高度）：上半三角白边镂空、下半三角实心纯白
  const topHalf = doc.createElementNS(SVG_NS, 'polygon');
  topHalf.setAttribute('points', '14,3 21.6,21 6.4,21');
  topHalf.setAttribute('fill', 'none');
  topHalf.setAttribute('stroke', '#ffffff');
  topHalf.setAttribute('stroke-width', '2.4');
  topHalf.setAttribute('stroke-linejoin', 'miter');
  const bottomHalf = doc.createElementNS(SVG_NS, 'polygon');
  bottomHalf.setAttribute('points', '14,39 22.8,21 5.2,21');
  bottomHalf.setAttribute('fill', '#ffffff');
  needleSvg.append(topHalf, bottomHalf);
  coreNeedleEl.appendChild(needleSvg);

  coreEl.append(coreDotEl, coreGridEl, coreNeedleEl);
  emblemEl.append(rippleEl, outerEl, midEl, coreEl);

  const contentEl = doc.createElement('div');
  contentEl.className = 'ark-sp-loc-content';

  const titleEl = doc.createElement('div');
  titleEl.className = 'ark-sp-loc-title';

  const lineEl = doc.createElement('div');
  lineEl.className = 'ark-sp-loc-line';

  const subtitleEl = doc.createElement('div');
  subtitleEl.className = 'ark-sp-loc-subtitle';

  contentEl.append(titleEl, lineEl, subtitleEl);
  element.append(glowEl, emblemEl, contentEl);

  let active = false;
  let disposed = false;
  let currentTitle = '';
  let currentSubtitle = '';
  let currentDurationMs = LOCATION_BANNER_TOTAL_MS;
  let elapsedMs = 0;
  let lastTickTs = 0;
  let rafId: number | null = null;
  let timerId: unknown = null;
  let resolveWait: (() => void) | null = null;
  let tailReleased = false;
  let frozenForTest = false;

  const win = doc.defaultView;

  function nowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function stopLoop(): void {
    if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = null;
    if (timerId !== null) {
      clock.clearTimeout(timerId);
      timerId = null;
    }
  }

  function releaseWait(): void {
    if (resolveWait !== null) {
      const fn = resolveWait;
      resolveWait = null;
      fn();
    }
  }

  function applyFrame(frame: LocationBannerFrame): void {
    element.hidden = !frame.visible;
    glowEl.style.opacity = frame.glowOpacity.toFixed(4);
    rippleEl.style.opacity = frame.rippleOpacity.toFixed(4);
    rippleEl.style.transform = `translate(-50%, -50%) rotate(45deg) scale(${frame.rippleScale.toFixed(4)})`;
    outerEl.style.opacity = frame.outerOpacity.toFixed(4);
    outerEl.style.transform = `translate(-50%, -50%) rotate(45deg) scale(${frame.outerScale.toFixed(4)})`;
    midEl.style.opacity = frame.midCoreOpacity.toFixed(4);
    coreDotEl.style.opacity = (frame.coreDotOpacity * frame.midCoreOpacity).toFixed(4);
    coreDotEl.style.transform = `translate(-50%, -50%) rotate(45deg) scale(${frame.coreDotScale.toFixed(4)})`;
    coreGridEl.style.opacity = (frame.coreGridOpacity * frame.midCoreOpacity).toFixed(4);
    coreGridEl.style.transform = `translate(-50%, -50%) rotate(${frame.coreGridRotateDeg.toFixed(2)}deg) scale(${frame.coreGridScale.toFixed(4)})`;
    coreNeedleEl.style.opacity = (frame.coreNeedleOpacity * frame.midCoreOpacity).toFixed(4);
    coreNeedleEl.style.transform = `translate(-50%, -50%) scaleY(${frame.coreNeedleScaleY.toFixed(4)})`;
    lineEl.style.opacity = frame.lineOpacity.toFixed(4);
    lineEl.style.transform = `scaleX(${frame.lineScaleX.toFixed(4)})`;
    titleEl.style.opacity = frame.textOpacity.toFixed(4);
    subtitleEl.style.opacity = frame.textOpacity.toFixed(4);
    const tx = frame.textTranslateX.toFixed(2);
    titleEl.style.transform = `translate3d(${tx}px, 0, 0)`;
    subtitleEl.style.transform = `translate3d(${tx}px, 0, 0)`;
  }

  function clear(): void {
    stopLoop();
    active = false;
    frozenForTest = false;
    tailReleased = false;
    currentTitle = '';
    currentSubtitle = '';
    elapsedMs = 0;
    element.hidden = true;
    element.removeAttribute('data-single-line');
    titleEl.replaceChildren();
    subtitleEl.replaceChildren();
    releaseWait();
  }

  function scheduleNextTick(): void {
    if (disposed || !active || frozenForTest) {
      return;
    }
    if (win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        tick();
      });
    } else {
      timerId = clock.setTimeout(() => {
        timerId = null;
        tick();
      }, 16);
    }
  }

  function tick(): void {
    if (disposed || !active || frozenForTest) {
      return;
    }
    const now = nowMs();
    const dt = Math.max(0, Math.min(80, now - lastTickTs));
    lastTickTs = now;
    elapsedMs += dt;

    const frame = evaluateLocationBannerFrame(elapsedMs, currentDurationMs);
    applyFrame(frame);

    const releaseAt = Math.max(0, currentDurationMs - LOCATION_BANNER_NON_BLOCKING_TAIL_MS);
    if (!tailReleased && elapsedMs >= releaseAt) {
      tailReleased = true;
      releaseWait();
    }

    if (frame.done) {
      clear();
      return;
    }
    scheduleNextTick();
  }

  return {
    element,
    show(input, showOptions = {}) {
      clear();
      if (disposed) {
        return Promise.resolve();
      }
      const title = input.title.trim();
      const subtitle = (input.subtitle ?? '').trim();
      if (title.length === 0) {
        return Promise.resolve();
      }

      if (showOptions.instant === true) {
        return Promise.resolve();
      }

      currentTitle = title;
      currentSubtitle = subtitle;
      currentDurationMs =
        input.durationMs !== undefined && input.durationMs > 0
          ? input.durationMs
          : LOCATION_BANNER_TOTAL_MS;

      renderRichText(doc, titleEl, title);
      if (subtitle.length > 0) {
        subtitleEl.hidden = false;
        renderRichText(doc, subtitleEl, subtitle);
        element.removeAttribute('data-single-line');
      } else {
        subtitleEl.hidden = true;
        subtitleEl.replaceChildren();
        element.setAttribute('data-single-line', '');
      }

      active = true;
      frozenForTest = false;
      tailReleased = false;
      elapsedMs = 0;

      if (reduced) {
        // 减弱动效模式：无位移无波纹无风车闪烁，直接定格稳态罗盘指针，短暂停留后干净回收且不阻塞。
        applyFrame(evaluateLocationBannerFrame(3100, currentDurationMs));
        timerId = clock.setTimeout(() => {
          timerId = null;
          clear();
        }, 1200);
        return Promise.resolve();
      }

      applyFrame(evaluateLocationBannerFrame(0, currentDurationMs));
      lastTickTs = nowMs();

      return new Promise<void>((resolve) => {
        resolveWait = resolve;
        scheduleNextTick();
      });
    },
    fastForwardExit() {
      if (!active || disposed) {
        return false;
      }
      if (reduced) {
        clear();
        return true;
      }
      const scale = currentDurationMs / LOCATION_BANNER_TOTAL_MS;
      const steadyEnd = LOCATION_BANNER_STEADY_END_MS * scale;
      if (elapsedMs < steadyEnd) {
        elapsedMs = steadyEnd;
        lastTickTs = nowMs();
        applyFrame(evaluateLocationBannerFrame(elapsedMs, currentDurationMs));
        return true;
      }
      return false;
    },
    seekForTest(targetMs) {
      if (!active || disposed) {
        return;
      }
      frozenForTest = true;
      stopLoop();
      elapsedMs = Math.max(0, targetMs);
      applyFrame(evaluateLocationBannerFrame(elapsedMs, currentDurationMs));
    },
    setReducedMotion(nextReduced) {
      reduced = nextReduced;
      if (reduced && active) {
        clear();
      }
    },
    isActive: () => active,
    getCurrentState() {
      if (!active) {
        return null;
      }
      return {
        title: currentTitle,
        subtitle: currentSubtitle,
        elapsedMs,
      };
    },
    clear,
    dispose() {
      disposed = true;
      clear();
      element.remove();
    },
  };
}
