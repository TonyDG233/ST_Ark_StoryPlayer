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
  | 'sparkle'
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
const DETERMINISTIC_ONESHOT_PHASE_SEC = 0.08;
const DEFAULT_ONESHOT_LIFETIME_SEC = 0.42;

function lifetimeForArchetype(archetype: EffectArchetype): number {
  if (archetype === 'slash') {
    return 0.28;
  }
  if (archetype === 'spark') {
    return 0.32;
  }
  if (archetype === 'magic') {
    return 0.4;
  }
  if (archetype === 'emoji') {
    return 0.95;
  }
  return DEFAULT_ONESHOT_LIFETIME_SEC;
}

function easeOutExpo(t: number): number {
  return t >= 1 ? 1 : 1 - 2 ** (-10 * Math.max(0, t));
}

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
  // 星光/浮光必须在 /spark/ 之前匹配，避免 sparkles 误落金属冲击火花原型
  if (/sparkles?|starlight|twinkle|glitter|firefly/u.test(lower)) {
    return {
      archetype: 'sparkle',
      variant: lower.includes('gold') ? 'gold' : 'starlight',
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

const stampCache = new Map<string, HTMLCanvasElement>();

function getRadialStamp(
  doc: Document | null,
  key: string,
  size: number,
  stops: readonly [number, string][],
): HTMLCanvasElement | null {
  const cached = stampCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  if (doc === null) {
    return null;
  }
  try {
    const off = doc.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    if (octx === null) {
      return null;
    }
    const half = size / 2;
    const grad = octx.createRadialGradient(half, half, 0.5, half, half, half);
    for (const [offset, color] of stops) {
      grad.addColorStop(offset, color);
    }
    octx.fillStyle = grad;
    octx.fillRect(0, 0, size, size);
    stampCache.set(key, off);
    return off;
  } catch {
    return null;
  }
}

function drawArchetype(
  ctx: CanvasRenderingContext2D,
  inst: ActiveEffectInstance,
  timeSec: number,
  doc: Document | null = null,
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
      const rgb = dark ? '16, 18, 22' : '212, 218, 226';
      const stamp = getRadialStamp(doc, dark ? 'smoke:dark' : 'smoke:light', 128, [
        [0, `rgba(${rgb}, ${dark ? 0.34 : 0.2})`],
        [1, `rgba(${rgb}, 0)`],
      ]);
      const count = 14;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * STAGE_W;
        const by = STAGE_H * (0.28 + rng() * 0.68);
        const rad = 110 + rng() * 150;
        const x = ((bx + timeSec * (18 + rng() * 24)) % (STAGE_W + rad * 2)) - rad;
        if (stamp !== null) {
          ctx.drawImage(stamp, x - rad, by - rad, rad * 2, rad * 2);
        } else {
          const grad = ctx.createRadialGradient(x, by, 8, x, by, rad);
          grad.addColorStop(0, `rgba(${rgb}, ${dark ? 0.34 : 0.2})`);
          grad.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, by, rad, 0, Math.PI * 2);
          ctx.fill();
        }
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
      // 贴近方舟演出感的离散跳帧信号故障：无匀速下落，按 14Hz 离散帧切换撕裂切片、短促 RGB 色差与微弱静态扫描线。
      const frameTick = Math.floor(timeSec * 14);
      const frameRng = mulberry32((inst.seed ^ Math.imul(frameTick + 1, 2654435761)) >>> 0);
      const burst = inst.oneshot || frameTick % 5 === 0 || frameTick % 7 === 2 || frameRng() > 0.55;

      // 1. 极微弱的静态水平扫描线（固定不动，不违和滚屏）
      ctx.fillStyle = 'rgba(255, 255, 255, 0.032)';
      for (let y = 0; y < STAGE_H; y += 4) {
        ctx.fillRect(0, y, STAGE_W, 1);
      }

      // 2. 离散水平切片错位 + 短促 RGB 色差分离
      const sliceCount = burst ? 7 + Math.floor(frameRng() * 5) : 2 + Math.floor(frameRng() * 2);
      for (let i = 0; i < sliceCount; i += 1) {
        const y = Math.floor(frameRng() * (STAGE_H - 18));
        const h = burst ? 2 + Math.floor(frameRng() * 14) : 1 + Math.floor(frameRng() * 4);
        const w = burst ? 240 + frameRng() * 980 : 120 + frameRng() * 380;
        const x = Math.max(0, Math.min(STAGE_W - w, frameRng() * STAGE_W - w * 0.25));
        const shift = (frameRng() > 0.5 ? 1 : -1) * (6 + frameRng() * 24);

        // 暗色信号断层基底
        ctx.fillStyle = `rgba(8, 12, 18, ${(burst ? 0.42 : 0.22).toFixed(2)})`;
        ctx.fillRect(x, y, w, h);

        // 水平偏移的青/绯红极细 RGB 色差边缘
        const chromaH = Math.max(1.5, h * 0.45);
        ctx.fillStyle = `rgba(0, 238, 255, ${(burst ? 0.34 : 0.16).toFixed(2)})`;
        ctx.fillRect(x + shift, y, w * 0.88, chromaH);

        ctx.fillStyle = `rgba(255, 42, 102, ${(burst ? 0.3 : 0.14).toFixed(2)})`;
        ctx.fillRect(x - shift * 0.85, y + h - chromaH, w * 0.82, chromaH);

        // 偶发冷白信号尖峰细线
        if (frameRng() > 0.52) {
          ctx.fillStyle = `rgba(235, 245, 255, ${(0.22 + frameRng() * 0.28).toFixed(2)})`;
          ctx.fillRect(x + shift * 0.3, y + Math.floor(h * 0.5), w * 0.65, 1.5);
        }
      }

      // 3. 偶发离散雪花噪点闪烁块
      const speckCount = burst ? 36 : 12;
      for (let i = 0; i < speckCount; i += 1) {
        const sx = Math.floor(frameRng() * STAGE_W);
        const sy = Math.floor(frameRng() * STAGE_H);
        const sw = 2 + Math.floor(frameRng() * 14);
        const sh = 1 + Math.floor(frameRng() * 3);
        ctx.fillStyle =
          frameRng() > 0.5
            ? `rgba(240, 248, 255, ${(0.18 + frameRng() * 0.32).toFixed(2)})`
            : `rgba(10, 14, 20, ${(0.25 + frameRng() * 0.35).toFixed(2)})`;
        ctx.fillRect(sx, sy, sw, sh);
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
      const isLeft = inst.variant === 'left';
      const isRight = inst.variant === 'right';
      const originX = isLeft ? 160 : isRight ? STAGE_W - 160 : STAGE_W / 2;
      const rgb = gold ? '255, 224, 132' : '255, 250, 232';

      // 柔和顶光源晕染
      const grad = ctx.createRadialGradient(originX, 20, 24, originX, 320, 620);
      grad.addColorStop(0, `rgba(${rgb}, ${gold ? '0.42' : '0.34'})`);
      grad.addColorStop(0.55, `rgba(${rgb}, 0.12)`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);

      // 3 道斜射体积光柱（sunlight_l 向右下、sunlight_r 向左下、gold/spot 扇形垂落）
      const shafts = isLeft
        ? [
            { x0: -40, w0: 130, x1: 360, w1: 240, a: 0.2 },
            { x0: 130, w0: 150, x1: 610, w1: 270, a: 0.24 },
            { x0: 320, w0: 110, x1: 820, w1: 210, a: 0.14 },
          ]
        : isRight
          ? [
              { x0: STAGE_W + 40, w0: 130, x1: STAGE_W - 360, w1: 240, a: 0.2 },
              { x0: STAGE_W - 130, w0: 150, x1: STAGE_W - 610, w1: 270, a: 0.24 },
              { x0: STAGE_W - 320, w0: 110, x1: STAGE_W - 820, w1: 210, a: 0.14 },
            ]
          : [
              { x0: STAGE_W / 2 - 140, w0: 120, x1: STAGE_W / 2 - 280, w1: 220, a: 0.18 },
              { x0: STAGE_W / 2, w0: 170, x1: STAGE_W / 2, w1: 310, a: 0.26 },
              { x0: STAGE_W / 2 + 140, w0: 120, x1: STAGE_W / 2 + 280, w1: 220, a: 0.18 },
            ];
      const shimmer = 0.88 + 0.12 * Math.sin(timeSec * 1.4);
      for (const s of shafts) {
        const beamGrad = ctx.createLinearGradient(s.x0, 0, s.x1, STAGE_H * 0.92);
        beamGrad.addColorStop(0, `rgba(${rgb}, ${(s.a * shimmer).toFixed(3)})`);
        beamGrad.addColorStop(0.65, `rgba(${rgb}, ${(s.a * 0.42 * shimmer).toFixed(3)})`);
        beamGrad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(s.x0 - s.w0 / 2, 0);
        ctx.lineTo(s.x0 + s.w0 / 2, 0);
        ctx.lineTo(s.x1 + s.w1 / 2, STAGE_H * 0.95);
        ctx.lineTo(s.x1 - s.w1 / 2, STAGE_H * 0.95);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'mask': {
      const white = inst.variant === 'white';
      ctx.fillStyle = white ? 'rgba(255, 255, 255, 0.24)' : 'rgba(0, 0, 0, 0.34)';
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      break;
    }
    case 'slash': {
      const life = lifetimeForArchetype('slash');
      const progress = Math.min(1, timeSec / life);
      // 爆发式前段划开（前 24% 极速满幅劈出）+ 凌厉指数衰减收束
      const sweep = easeOutExpo(Math.min(1, progress / 0.24));
      const fade = progress < 0.18 ? 1 : Math.max(0, (1 - (progress - 0.18) / 0.82) ** 2.1);
      const bladeHalfLen = 380 * sweep;
      const thickness = Math.max(2, (24 - progress * 19) * (progress < 0.22 ? 1.15 : 1));
      const rgb =
        inst.variant === 'red'
          ? '255, 52, 58'
          : inst.variant === 'gold'
            ? '255, 214, 68'
            : inst.variant === 'blue'
              ? '84, 202, 255'
              : '238, 248, 255';
      ctx.translate(cx, cy);
      ctx.rotate((-inst.roz * Math.PI) / 180);
      const drawBlade = (rotDeg: number): void => {
        ctx.save();
        ctx.rotate((rotDeg * Math.PI) / 180);
        const startX = -380;
        const endX = -380 + bladeHalfLen * 2;
        const grad = ctx.createLinearGradient(startX, 0, endX, 0);
        grad.addColorStop(0, `rgba(${rgb}, 0)`);
        grad.addColorStop(0.45, `rgba(${rgb}, ${(fade * 0.96).toFixed(2)})`);
        grad.addColorStop(0.75, `rgba(255, 255, 255, ${(fade * 0.98).toFixed(2)})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(startX, 0);
        ctx.quadraticCurveTo((startX + endX) * 0.5, -thickness, endX, 0);
        ctx.quadraticCurveTo((startX + endX) * 0.5, thickness, startX, 0);
        ctx.fill();

        ctx.strokeStyle = `rgba(255, 255, 255, ${fade.toFixed(2)})`;
        ctx.lineWidth = Math.max(1.2, 4.2 * fade);
        ctx.beginPath();
        ctx.moveTo(startX + 40, 0);
        ctx.lineTo(endX - 18, 0);
        ctx.stroke();
        ctx.restore();
      };
      drawBlade(-22);
      if (inst.variant === 'cross') {
        drawBlade(28);
      }
      break;
    }
    case 'sparkle': {
      // 柔和缓慢漂浮并周期闪烁的星光光点与十字星芒（适用于 bgeffect: sparkles）
      const isGold = inst.variant === 'gold';
      const goldStamp = getRadialStamp(doc, 'sparkle:gold', 48, [
        [0, 'rgba(255, 255, 255, 0.85)'],
        [0.45, 'rgba(255, 228, 152, 0.45)'],
        [1, 'rgba(255, 228, 152, 0)'],
      ]);
      const warmStamp = isGold
        ? goldStamp
        : getRadialStamp(doc, 'sparkle:warm', 48, [
            [0, 'rgba(255, 255, 255, 0.85)'],
            [0.45, 'rgba(255, 240, 196, 0.45)'],
            [1, 'rgba(255, 240, 196, 0)'],
          ]);
      const coolStamp = isGold
        ? goldStamp
        : getRadialStamp(doc, 'sparkle:cool', 48, [
            [0, 'rgba(255, 255, 255, 0.85)'],
            [0.45, 'rgba(214, 240, 255, 0.45)'],
            [1, 'rgba(214, 240, 255, 0)'],
          ]);
      const count = 52;
      for (let i = 0; i < count; i += 1) {
        const bx = rng() * STAGE_W;
        const by = rng() * STAGE_H;
        const driftY = 14 + rng() * 24;
        const swayAmp = 10 + rng() * 18;
        const phase = rng() * Math.PI * 2;
        const freq = 1.6 + rng() * 2.4;
        const twinkle = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(timeSec * freq + phase));
        const x = (bx + Math.sin(timeSec * 0.9 + phase) * swayAmp + STAGE_W) % STAGE_W;
        const y = (by - timeSec * driftY + STAGE_H * 4) % STAGE_H;
        const baseR = 1.8 + rng() * 3.2;
        const rgb = isGold ? '255, 228, 152' : i % 3 === 0 ? '255, 240, 196' : '214, 240, 255';
        const stamp = isGold ? goldStamp : i % 3 === 0 ? warmStamp : coolStamp;

        // 柔光光晕（优先复用预烘焙离线贴图，避免每帧 52 次 createRadialGradient 分配）
        const haloR = baseR * 3.4;
        if (stamp !== null) {
          ctx.globalAlpha = twinkle;
          ctx.drawImage(stamp, x - haloR, y - haloR, haloR * 2, haloR * 2);
          ctx.globalAlpha = 1;
        } else {
          const grad = ctx.createRadialGradient(x, y, 0.5, x, y, haloR);
          grad.addColorStop(0, `rgba(255, 255, 255, ${(twinkle * 0.85).toFixed(2)})`);
          grad.addColorStop(0.45, `rgba(${rgb}, ${(twinkle * 0.45).toFixed(2)})`);
          grad.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, haloR, 0, Math.PI * 2);
          ctx.fill();
        }

        // 大颗粒附加细锐四角星芒
        if (i % 4 === 0 && twinkle > 0.5) {
          const ray = baseR * (2.6 + twinkle * 1.6);
          ctx.strokeStyle = `rgba(255, 255, 255, ${(twinkle * 0.72).toFixed(2)})`;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(x - ray, y);
          ctx.lineTo(x + ray, y);
          ctx.moveTo(x, y - ray);
          ctx.lineTo(x, y + ray);
          ctx.stroke();
        }
      }
      break;
    }
    case 'spark': {
      const life = lifetimeForArchetype('spark');
      const progress = Math.min(1, timeSec / life);
      const burst = easeOutExpo(progress);
      const fade = Math.max(0, (1 - progress) ** 1.9);
      const scale = inst.variant === 'large' ? 1.55 : 1.08;
      ctx.translate(cx, cy);

      // 瞬时高能冲击核心 + 锐利星芒闪光
      const coreR = (28 + burst * 64) * scale;
      const core = ctx.createRadialGradient(0, 0, 2, 0, 0, coreR);
      core.addColorStop(0, `rgba(255, 255, 245, ${fade.toFixed(2)})`);
      core.addColorStop(0.35, `rgba(255, 206, 78, ${(fade * 0.82).toFixed(2)})`);
      core.addColorStop(1, 'rgba(255, 110, 20, 0)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, coreR, 0, Math.PI * 2);
      ctx.fill();

      // 冲击波细环（爆发扩散）
      ctx.strokeStyle = `rgba(255, 242, 196, ${(fade * 0.72).toFixed(2)})`;
      ctx.lineWidth = Math.max(1, 3.6 * fade);
      ctx.beginPath();
      ctx.arc(0, 0, (18 + burst * 108) * scale, 0, Math.PI * 2);
      ctx.stroke();

      // 凌厉高速飞溅火花射线
      ctx.strokeStyle = `rgba(255, 238, 170, ${fade.toFixed(2)})`;
      ctx.lineWidth = Math.max(1.2, 2.8 * fade);
      for (let i = 0; i < 18; i += 1) {
        const angle = (i / 18) * Math.PI * 2 + rng() * 0.25;
        const inner = (12 + burst * (34 + rng() * 28)) * scale;
        const outer = inner + (32 + rng() * 76) * scale * (1 - progress * 0.45);
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
        ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
        ctx.stroke();
      }
      break;
    }
    case 'magic': {
      const life = lifetimeForArchetype('magic');
      const progress = Math.min(1, timeSec / life);
      const burst = easeOutExpo(progress);
      const alpha = Math.max(0, (1 - progress) ** 1.6);
      ctx.translate(cx, cy);
      if (inst.variant === 'lightning') {
        const flicker = Math.floor(timeSec * 28) % 2 === 0 ? 1 : 0.65;
        ctx.strokeStyle = `rgba(176, 236, 255, ${(alpha * flicker).toFixed(2)})`;
        ctx.lineWidth = 4.5 * alpha + 1;
        ctx.beginPath();
        let lx = 0;
        let ly = -320;
        ctx.moveTo(lx, ly);
        for (let seg = 1; seg <= 10; seg += 1) {
          lx += (rng() - 0.5) * 96;
          ly = -320 + seg * 64;
          ctx.lineTo(lx, ly);
        }
        ctx.stroke();
      } else {
        const radius = 40 + burst * 175;
        ctx.strokeStyle =
          inst.variant === 'arts'
            ? `rgba(72, 212, 255, ${alpha.toFixed(2)})`
            : `rgba(255, 165, 72, ${alpha.toFixed(2)})`;
        ctx.lineWidth = Math.max(1.5, 5.5 * alpha);
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.8).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.72, 0, Math.PI * 2);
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
  const isTouchMobile = (() => {
    try {
      return view?.matchMedia?.('(pointer: coarse)')?.matches === true;
    } catch {
      return false;
    }
  })();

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
        drawArchetype(ctx, inst, inst.elapsedSec, doc);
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
      const life = lifetimeForArchetype(inst.archetype);
      inst.elapsedSec = deterministic ? DETERMINISTIC_ONESHOT_PHASE_SEC : inst.elapsedSec + dtSec;
      if (!deterministic && inst.elapsedSec >= life) {
        oneshotEffects.splice(i, 1);
        continue;
      }
      const ctx = inst.target === 'bg' ? bgCtx : fgCtx;
      if (ctx !== null) {
        drawArchetype(ctx, inst, inst.elapsedSec, doc);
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
      // 移动端触屏且仅有持续环境粒子（无瞬时战斗爆发）时节流至 ~30fps，砍半 GPU 填充负载；战斗刀光/火花仍保持满帧
      if (
        isTouchMobile &&
        oneshotEffects.length === 0 &&
        lastTimestamp !== 0 &&
        ts - lastTimestamp < 32
      ) {
        if (bgEffects.size > 0) {
          rafHandle = raf(step);
        }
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
        return `[warn] bgeffect 未命中程序化原型，已跳过：${input.name}`;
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
        return `[warn] effect 未命中程序化原型，已跳过：${input.name}`;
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
        elapsedSec: instant || reduced ? DETERMINISTIC_ONESHOT_PHASE_SEC : 0,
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
