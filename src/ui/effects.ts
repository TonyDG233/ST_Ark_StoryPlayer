/**
 * 轻量 Canvas 2D 程序化粒子与屏幕特效引擎（零第三方依赖、零像素读回 API）：
 * - 基于全语料 2,829 次 `bgeffect`/`effect` 摸底提炼 14 类程序化原型（覆盖高频 80%+）；
 * - 严格分两张逻辑 1280×720 画布（位于 `.ark-sp-camera` 内层，绝不遮挡 HUD 与对白）：
 *   1. `bgCanvas`（`z-index: 8`）：背景之上、立绘之下；
 *   2. `fgCanvas`（`z-index: 26`）：立绘之上、CG/UI 之下；
 * - 支持多特效并发、坐标 `(x, y)` 与 `roz` 旋转、`name=null` 清除、快照还原，以及确定性静止帧（便于 Playwright 实拍）。
 */

export type EffectArchetype =
  | 'glitch'
  | 'eyelid'
  | 'embers'
  | 'snow'
  | 'smoke'
  | 'rain'
  | 'speedline'
  | 'dust'
  | 'light'
  | 'mask'
  | 'spark'
  | 'slash'
  | 'magic'
  | 'emoji';

export interface EffectClassification {
  readonly archetype: EffectArchetype | null;
  readonly variant: string | null;
  readonly matched: boolean;
}

export interface BgEffectInput {
  readonly name: string | null;
  readonly layer?: number;
  readonly x?: number;
  readonly y?: number;
  readonly fadeMs?: number;
  readonly flip?: boolean;
}

export interface OneshotEffectInput {
  readonly name: string | null;
  readonly layer?: number;
  readonly x?: number;
  readonly y?: number;
  readonly roz?: number;
  readonly delayMs?: number;
}

export interface EffectsLayerDiagnostics {
  readonly activeBgEffects: readonly string[];
  readonly activeOneshotEffects: readonly string[];
  readonly bgHasDrawn: boolean;
  readonly fgHasDrawn: boolean;
}

export interface EffectsLayer {
  readonly bgCanvas: HTMLCanvasElement;
  readonly fgCanvas: HTMLCanvasElement;
  applyBgEffect(input: BgEffectInput, instant?: boolean): string | null;
  applyEffect(input: OneshotEffectInput, instant?: boolean): string | null;
  clearAll(): void;
  getDiagnostics(): EffectsLayerDiagnostics;
  dispose(): void;
}

const STAGE_W = 1280;
const STAGE_H = 720;
const DETERMINISTIC_PHASE_SEC = 0.45;
const ONESHOT_LIFETIME_SEC = 0.75;

/** 按全语料高频名称规则将 `bgeffect`/`effect` 归类到 14 类程序化原型。 */
export function classifyEffectArchetype(rawName: string): EffectClassification {
  const lower = rawName.trim().toLowerCase().replace(/^\$/u, '');
  if (lower.length === 0) {
    return { archetype: null, variant: null, matched: false };
  }

  if (/signal|tvnoise|noise|glitch|hyper|interfere|static/u.test(lower)) {
    return {
      archetype: 'glitch',
      variant: lower.includes('tv') ? 'tv' : 'signal',
      matched: true,
    };
  }
  if (/openeye|closeeye|eyelid/u.test(lower)) {
    return {
      archetype: 'eyelid',
      variant: lower.includes('close') ? 'close' : 'open',
      matched: true,
    };
  }
  if (/blizzard|snow/u.test(lower)) {
    return {
      archetype: 'snow',
      variant: lower.includes('blizzard') ? 'heavy' : 'light',
      matched: true,
    };
  }
  if (/rain|shuihua|water|splash/u.test(lower)) {
    return {
      archetype: 'rain',
      variant: lower.includes('shuihua') ? 'splash' : 'rain',
      matched: true,
    };
  }
  if (/speedline/u.test(lower)) {
    return { archetype: 'speedline', variant: 'radial', matched: true };
  }
  if (/spotlight|sunlight|golden_ray|light(?:_|$)|glow|ray/u.test(lower)) {
    return {
      archetype: 'light',
      variant: lower.includes('sunlight_r')
        ? 'right'
        : lower.includes('sunlight_l')
          ? 'left'
          : lower.includes('golden')
            ? 'gold'
            : 'spot',
      matched: true,
    };
  }
  if (/whitemask|blackmask/u.test(lower)) {
    return {
      archetype: 'mask',
      variant: lower.includes('white') ? 'white' : 'black',
      matched: true,
    };
  }
  if (/burn|fire|scorch|flame|ember|lava/u.test(lower)) {
    return {
      archetype: 'embers',
      variant: lower.includes('purple') ? 'purple' : lower.includes('magic') ? 'burst' : 'fire',
      matched: true,
    };
  }
  if (/smoke|smog|smock|cloud|steam|mist|fog/u.test(lower)) {
    return {
      archetype: 'smoke',
      variant: lower.includes('black') ? 'dark' : lower.includes('steam') ? 'steam' : 'light',
      matched: true,
    };
  }
  if (/sand|dust|wind/u.test(lower)) {
    return {
      archetype: 'dust',
      variant: lower.includes('sand') ? 'sand' : lower.includes('wind') ? 'wind' : 'dust',
      matched: true,
    };
  }
  if (/slash|bladeline|daoguang|sword|cut/u.test(lower)) {
    return {
      archetype: 'slash',
      variant: lower.includes('red')
        ? 'red'
        : lower.includes('gold')
          ? 'gold'
          : lower.includes('blue')
            ? 'blue'
            : lower.includes('cross')
              ? 'cross'
              : 'white',
      matched: true,
    };
  }
  if (/spark|fist|hammer|hit|impact|explo|bomb|boom/u.test(lower)) {
    return {
      archetype: 'spark',
      variant: lower.includes('large') ? 'large' : 'mid',
      matched: true,
    };
  }
  if (/magic|lightning|thunder|amiya_atk|originium|vanish|arts|demon|infect|roar/u.test(lower)) {
    return {
      archetype: 'magic',
      variant: /lightning|thunder/u.test(lower)
        ? 'lightning'
        : /amiya|originium/u.test(lower)
          ? 'arts'
          : 'ring',
      matched: true,
    };
  }
  if (/emoji|kira|proud|question|blackline/u.test(lower)) {
    return {
      archetype: 'emoji',
      variant: lower.includes('question')
        ? 'question'
        : lower.includes('blackline')
          ? 'gloom'
          : 'sparkle',
      matched: true,
    };
  }
  return { archetype: null, variant: null, matched: false };
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ActiveEffectInstance {
  readonly id: string;
  readonly name: string;
  readonly target: 'bg' | 'fg';
  readonly layer: number;
  readonly archetype: EffectArchetype;
  readonly variant: string | null;
  readonly seed: number;
  readonly x: number;
  readonly y: number;
  readonly roz: number;
  readonly oneshot: boolean;
  elapsedSec: number;
}

function drawArchetype(
  ctx: CanvasRenderingContext2D,
  inst: ActiveEffectInstance,
  timeSec: number,
): void {
  const rng = mulberry32(inst.seed);
  const cx = STAGE_W / 2 + inst.x;
  const cy = STAGE_H / 2 - inst.y;

  ctx.save();
  switch (inst.archetype) {
    case 'rain': {
      const count = 95;
      ctx.strokeStyle = 'rgba(205, 225, 245, 0.48)';
      ctx.lineWidth = 1.4;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * (STAGE_W + 240) - 120;
        const by = rng() * STAGE_H;
        const speed = 560 + rng() * 340;
        const len = 26 + rng() * 26;
        const y = ((by + timeSec * speed) % (STAGE_H + 80)) - 40;
        const x = ((bx - timeSec * speed * 0.22 + STAGE_W * 4) % (STAGE_W + 120)) - 60;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - len * 0.22, y + len);
        ctx.stroke();
      }
      break;
    }
    case 'snow': {
      const heavy = inst.variant === 'heavy';
      const count = heavy ? 110 : 65;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * STAGE_W;
        const by = rng() * STAGE_H;
        const r = (heavy ? 1.8 : 1.4) + rng() * (heavy ? 3.2 : 2.2);
        const vy = (heavy ? 160 : 55) + rng() * (heavy ? 140 : 45);
        const vx = heavy ? -240 - rng() * 140 : Math.sin(timeSec * 1.4 + i) * 26;
        const x = (bx + vx * timeSec + STAGE_W * 8) % STAGE_W;
        const y = (by + vy * timeSec) % STAGE_H;
        ctx.fillStyle = `rgba(242, 248, 255, ${(0.35 + rng() * 0.55).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'embers': {
      const purple = inst.variant === 'purple';
      const glow = ctx.createLinearGradient(0, STAGE_H, 0, STAGE_H * 0.45);
      glow.addColorStop(0, purple ? 'rgba(130, 38, 210, 0.36)' : 'rgba(255, 86, 20, 0.34)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, STAGE_H * 0.45, STAGE_W, STAGE_H * 0.55);

      const count = 75;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * STAGE_W;
        const by = rng() * STAGE_H;
        const vy = 85 + rng() * 130;
        const sway = Math.sin(timeSec * 2.5 + i * 1.7) * 32;
        const x = (bx + sway + STAGE_W) % STAGE_W;
        const y = STAGE_H - ((by + timeSec * vy) % (STAGE_H + 40));
        const r = 1.5 + rng() * 3.4;
        ctx.fillStyle = purple
          ? `rgba(216, 120, 255, ${(0.55 + rng() * 0.4).toFixed(2)})`
          : `rgba(255, ${130 + Math.floor(rng() * 110)}, 40, ${(0.55 + rng() * 0.45).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'smoke': {
      const dark = inst.variant === 'dark';
      const count = 14;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * STAGE_W;
        const by = STAGE_H * (0.28 + rng() * 0.68);
        const rad = 110 + rng() * 150;
        const x = ((bx + timeSec * (18 + rng() * 24)) % (STAGE_W + rad * 2)) - rad;
        const grad = ctx.createRadialGradient(x, by, 8, x, by, rad);
        const rgb = dark ? '16, 18, 22' : '212, 218, 226';
        grad.addColorStop(0, `rgba(${rgb}, ${dark ? 0.34 : 0.2})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, by, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'dust': {
      const isSand = inst.variant === 'sand';
      const count = 80;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * STAGE_W;
        const by = rng() * STAGE_H;
        const vx = isSand ? 280 + rng() * 220 : 32 + rng() * 44;
        const x = (bx + vx * timeSec) % STAGE_W;
        const y = (by + Math.sin(timeSec * 1.6 + i) * 18 + STAGE_H) % STAGE_H;
        const r = 1.4 + rng() * 2.6;
        ctx.fillStyle = isSand
          ? `rgba(226, 186, 128, ${(0.35 + rng() * 0.45).toFixed(2)})`
          : `rgba(246, 232, 192, ${(0.3 + rng() * 0.45).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'glitch': {
      const bands = 18;
      for (let i = 0; i < bands; i += 1) {
        const y = (rng() * STAGE_H + timeSec * 180) % STAGE_H;
        const h = 2 + rng() * 10;
        const w = 120 + rng() * 520;
        const x = rng() * (STAGE_W - w * 0.5);
        const tint =
          i % 3 === 0
            ? 'rgba(0, 235, 255, 0.28)'
            : i % 3 === 1
              ? 'rgba(255, 48, 120, 0.24)'
              : 'rgba(255, 255, 255, 0.22)';
        ctx.fillStyle = tint;
        ctx.fillRect(x, y, w, h);
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
      for (let y = 0; y < STAGE_H; y += 6) {
        ctx.fillRect(0, y, STAGE_W, 1);
      }
      break;
    }
    case 'eyelid': {
      const closed = inst.variant === 'close';
      const depth = closed ? 260 : 140;
      const topG = ctx.createLinearGradient(0, 0, 0, depth);
      topG.addColorStop(0, 'rgba(0, 0, 0, 0.96)');
      topG.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = topG;
      ctx.fillRect(0, 0, STAGE_W, depth);

      const botG = ctx.createLinearGradient(0, STAGE_H, 0, STAGE_H - depth);
      botG.addColorStop(0, 'rgba(0, 0, 0, 0.96)');
      botG.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = botG;
      ctx.fillRect(0, STAGE_H - depth, STAGE_W, depth);
      break;
    }
    case 'speedline': {
      const lines = 48;
      ctx.strokeStyle = 'rgba(245, 248, 255, 0.42)';
      for (let i = 0; i < lines; i += 1) {
        const angle = (i / lines) * Math.PI * 2 + rng() * 0.08;
        const inner = 260 + rng() * 140;
        const outer = 820;
        ctx.lineWidth = 1.2 + rng() * 2.4;
        ctx.beginPath();
        ctx.moveTo(STAGE_W / 2 + Math.cos(angle) * inner, STAGE_H / 2 + Math.sin(angle) * inner);
        ctx.lineTo(STAGE_W / 2 + Math.cos(angle) * outer, STAGE_H / 2 + Math.sin(angle) * outer);
        ctx.stroke();
      }
      break;
    }
    case 'light': {
      const gold = inst.variant === 'gold';
      const originX =
        inst.variant === 'left' ? 180 : inst.variant === 'right' ? STAGE_W - 180 : STAGE_W / 2;
      const grad = ctx.createRadialGradient(originX, 40, 20, originX, 340, 560);
      grad.addColorStop(0, gold ? 'rgba(255, 220, 120, 0.34)' : 'rgba(255, 250, 232, 0.3)');
      grad.addColorStop(1, 'rgba(255, 250, 232, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      break;
    }
    case 'mask': {
      const white = inst.variant === 'white';
      ctx.fillStyle = white ? 'rgba(255, 255, 255, 0.24)' : 'rgba(0, 0, 0, 0.34)';
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      break;
    }
    case 'slash': {
      const progress = Math.min(1, timeSec / ONESHOT_LIFETIME_SEC);
      const alpha = Math.max(0.15, 1 - progress * 0.85);
      const color =
        inst.variant === 'red'
          ? `rgba(255, 62, 62, ${alpha.toFixed(2)})`
          : inst.variant === 'gold'
            ? `rgba(255, 214, 72, ${alpha.toFixed(2)})`
            : inst.variant === 'blue'
              ? `rgba(92, 198, 255, ${alpha.toFixed(2)})`
              : `rgba(235, 246, 255, ${alpha.toFixed(2)})`;
      ctx.translate(cx, cy);
      ctx.rotate((-inst.roz * Math.PI) / 180);
      const drawBlade = (rotDeg: number): void => {
        ctx.save();
        ctx.rotate((rotDeg * Math.PI) / 180);
        const grad = ctx.createLinearGradient(-340, 0, 340, 0);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(0.5, color);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(-340, 0);
        ctx.quadraticCurveTo(0, -18, 340, 0);
        ctx.quadraticCurveTo(0, 18, -340, 0);
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-280, 0);
        ctx.lineTo(280, 0);
        ctx.stroke();
        ctx.restore();
      };
      drawBlade(-22);
      if (inst.variant === 'cross') {
        drawBlade(28);
      }
      break;
    }
    case 'spark': {
      const progress = Math.min(1, timeSec / ONESHOT_LIFETIME_SEC);
      const alpha = Math.max(0.2, 1 - progress * 0.8);
      const scale = inst.variant === 'large' ? 1.55 : 1;
      ctx.translate(cx, cy);
      const core = ctx.createRadialGradient(0, 0, 2, 0, 0, 72 * scale);
      core.addColorStop(0, `rgba(255, 252, 232, ${alpha.toFixed(2)})`);
      core.addColorStop(0.45, `rgba(255, 190, 70, ${(alpha * 0.72).toFixed(2)})`);
      core.addColorStop(1, 'rgba(255, 120, 20, 0)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, 72 * scale, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(255, 235, 165, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 2.4;
      for (let i = 0; i < 16; i += 1) {
        const angle = (i / 16) * Math.PI * 2 + rng() * 0.25;
        const inner = (16 + rng() * 20) * scale;
        const outer = (55 + rng() * 95) * scale * (0.65 + progress * 0.55);
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
        ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
        ctx.stroke();
      }
      break;
    }
    case 'magic': {
      const progress = Math.min(1, timeSec / ONESHOT_LIFETIME_SEC);
      const alpha = Math.max(0.2, 1 - progress * 0.75);
      ctx.translate(cx, cy);
      if (inst.variant === 'lightning') {
        ctx.strokeStyle = `rgba(170, 232, 255, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        let lx = 0;
        let ly = -320;
        ctx.moveTo(lx, ly);
        for (let seg = 1; seg <= 10; seg += 1) {
          lx += (rng() - 0.5) * 90;
          ly = -320 + seg * 64;
          ctx.lineTo(lx, ly);
        }
        ctx.stroke();
      } else {
        const radius = 50 + progress * 150;
        ctx.strokeStyle =
          inst.variant === 'arts'
            ? `rgba(72, 212, 255, ${alpha.toFixed(2)})`
            : `rgba(255, 165, 72, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.75).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.7, 0, Math.PI * 2);
        ctx.stroke();
      }
      break;
    }
    case 'emoji': {
      ctx.translate(cx, cy);
      ctx.fillStyle = '#ffcf28';
      ctx.strokeStyle = '#141418';
      ctx.lineWidth = 4;
      ctx.font = 'bold 48px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const glyph = inst.variant === 'question' ? '?' : inst.variant === 'gloom' ? '|||' : '✦';
      ctx.strokeText(glyph, 0, 0);
      ctx.fillText(glyph, 0, 0);
      break;
    }
  }
  ctx.restore();
}

export function createEffectsLayer(options: {
  doc: Document;
  reducedMotion?: boolean;
}): EffectsLayer {
  const { doc } = options;
  const reduced = options.reducedMotion ?? false;
  const view = doc.defaultView;
  const raf = view?.requestAnimationFrame?.bind(view) ?? null;
  const caf = view?.cancelAnimationFrame?.bind(view) ?? null;

  const bgCanvas = doc.createElement('canvas');
  bgCanvas.className = 'ark-sp-fx-bg';
  bgCanvas.width = STAGE_W;
  bgCanvas.height = STAGE_H;
  bgCanvas.setAttribute('aria-hidden', 'true');

  const fgCanvas = doc.createElement('canvas');
  fgCanvas.className = 'ark-sp-fx-fg';
  fgCanvas.width = STAGE_W;
  fgCanvas.height = STAGE_H;
  fgCanvas.setAttribute('aria-hidden', 'true');

  const bgCtx = bgCanvas.getContext('2d');
  const fgCtx = fgCanvas.getContext('2d');

  const bgEffects = new Map<string, ActiveEffectInstance>();
  const oneshotEffects: ActiveEffectInstance[] = [];
  let seq = 0;
  let rafHandle: number | null = null;
  let lastTimestamp = 0;
  let bgHasDrawn = false;
  let fgHasDrawn = false;
  let disposed = false;

  function renderFrame(dtSec: number, deterministic: boolean): void {
    if (bgCtx !== null) {
      bgCtx.clearRect(0, 0, STAGE_W, STAGE_H);
    }
    if (fgCtx !== null) {
      fgCtx.clearRect(0, 0, STAGE_W, STAGE_H);
    }
    bgHasDrawn = false;
    fgHasDrawn = false;

    for (const inst of bgEffects.values()) {
      inst.elapsedSec = deterministic ? DETERMINISTIC_PHASE_SEC : inst.elapsedSec + dtSec;
      const ctx = inst.target === 'bg' ? bgCtx : fgCtx;
      if (ctx !== null) {
        drawArchetype(ctx, inst, inst.elapsedSec);
        if (inst.target === 'bg') {
          bgHasDrawn = true;
        } else {
          fgHasDrawn = true;
        }
      }
    }

    for (let i = oneshotEffects.length - 1; i >= 0; i -= 1) {
      const inst = oneshotEffects[i];
      if (inst === undefined) {
        continue;
      }
      inst.elapsedSec = deterministic ? DETERMINISTIC_PHASE_SEC : inst.elapsedSec + dtSec;
      if (!deterministic && inst.elapsedSec >= ONESHOT_LIFETIME_SEC) {
        oneshotEffects.splice(i, 1);
        continue;
      }
      const ctx = inst.target === 'bg' ? bgCtx : fgCtx;
      if (ctx !== null) {
        drawArchetype(ctx, inst, inst.elapsedSec);
        if (inst.target === 'bg') {
          bgHasDrawn = true;
        } else {
          fgHasDrawn = true;
        }
      }
    }
  }

  function stopLoop(): void {
    if (rafHandle !== null && caf !== null) {
      caf(rafHandle);
      rafHandle = null;
    }
    lastTimestamp = 0;
  }

  function ensureLoop(): void {
    if (disposed || reduced || raf === null || rafHandle !== null) {
      return;
    }
    if (bgEffects.size === 0 && oneshotEffects.length === 0) {
      return;
    }
    const step = (ts: number): void => {
      rafHandle = null;
      if (disposed) {
        return;
      }
      const dt =
        lastTimestamp === 0 ? 0.016 : Math.min(0.05, Math.max(0.001, (ts - lastTimestamp) / 1000));
      lastTimestamp = ts;
      renderFrame(dt, false);
      if (bgEffects.size > 0 || oneshotEffects.length > 0) {
        rafHandle = raf(step);
      } else {
        lastTimestamp = 0;
      }
    };
    rafHandle = raf(step);
  }

  function clearAll(): void {
    stopLoop();
    bgEffects.clear();
    oneshotEffects.length = 0;
    bgCtx?.clearRect(0, 0, STAGE_W, STAGE_H);
    fgCtx?.clearRect(0, 0, STAGE_W, STAGE_H);
    bgHasDrawn = false;
    fgHasDrawn = false;
  }

  return {
    bgCanvas,
    fgCanvas,
    applyBgEffect(input, instant = false) {
      if (disposed) {
        return null;
      }
      if (input.name === null || input.name.trim().length === 0) {
        if (input.layer !== undefined) {
          for (const [key, inst] of [...bgEffects]) {
            if (inst.layer === input.layer) {
              bgEffects.delete(key);
            }
          }
        } else {
          bgEffects.clear();
        }
        renderFrame(0, instant || reduced);
        if (bgEffects.size === 0 && oneshotEffects.length === 0) {
          stopLoop();
        }
        return null;
      }

      const classified = classifyEffectArchetype(input.name);
      if (!classified.matched || classified.archetype === null) {
        return `[info] bgeffect 未命中程序化原型，静默降级：${input.name}`;
      }
      const layer = input.layer ?? 1;
      const target: 'bg' | 'fg' = layer >= 2 ? 'fg' : 'bg';
      const key = `${layer}:${input.name.toLowerCase()}`;
      bgEffects.set(key, {
        id: key,
        name: input.name,
        target,
        layer,
        archetype: classified.archetype,
        variant: classified.variant,
        seed: hashSeed(input.name),
        x: input.x ?? 0,
        y: input.y ?? 0,
        roz: 0,
        oneshot: false,
        elapsedSec: instant || reduced ? DETERMINISTIC_PHASE_SEC : 0,
      });
      renderFrame(0, instant || reduced);
      if (!instant && !reduced) {
        ensureLoop();
      }
      return null;
    },
    applyEffect(input, instant = false) {
      if (disposed) {
        return null;
      }
      if (input.name === null || input.name.trim().length === 0) {
        oneshotEffects.length = 0;
        renderFrame(0, instant || reduced);
        return null;
      }
      const classified = classifyEffectArchetype(input.name);
      if (!classified.matched || classified.archetype === null) {
        return `[info] effect 未命中程序化原型，静默降级：${input.name}`;
      }
      seq += 1;
      const layer = input.layer ?? 2;
      oneshotEffects.push({
        id: `oneshot:${seq}`,
        name: input.name,
        target: layer <= 0 ? 'bg' : 'fg',
        layer,
        archetype: classified.archetype,
        variant: classified.variant,
        seed: hashSeed(`${input.name}#${seq}`),
        x: input.x ?? 0,
        y: input.y ?? 0,
        roz: input.roz ?? 0,
        oneshot: true,
        elapsedSec: instant || reduced ? DETERMINISTIC_PHASE_SEC : 0,
      });
      if (oneshotEffects.length > 16) {
        oneshotEffects.shift();
      }
      renderFrame(0, instant || reduced);
      if (!instant && !reduced) {
        ensureLoop();
      }
      return null;
    },
    clearAll,
    getDiagnostics() {
      return {
        activeBgEffects: Array.from(bgEffects.values(), (e) => e.name),
        activeOneshotEffects: oneshotEffects.map((e) => e.name),
        bgHasDrawn,
        fgHasDrawn,
      };
    },
    dispose() {
      disposed = true;
      clearAll();
      bgCanvas.remove();
      fgCanvas.remove();
    },
  };
}
