/**
 * 自定义立绘全自动半身对齐与纯色一键去底纯算法模块：
 * - 零 DOM、零外部依赖，可在浏览器离屏 Canvas 与 Node/Vitest 单测中直接运行；
 * - 实现四角校验 + 边缘 BFS 泛洪纯色去底（含 1px 羽化，绝不误伤人物内部同色像素）；
 * - 实现抗光晕 Alpha Trim + 上部 40% 质心 + 40 水平带中心 60% 躯干宽估算 + 三型分档几何。
 */

export type CustomPortraitFraming = 'full-body' | 'half-body' | 'bust';

export interface CustomPortraitCropRatio {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CustomPortraitAutoFrame {
  readonly framing: CustomPortraitFraming;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly cropRatio?: CustomPortraitCropRatio;
}

export interface PortraitTransformOverride {
  readonly scale?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

export interface SolidBackgroundRemovalResult {
  readonly removedPixels: number;
  readonly backgroundRgb: readonly [number, number, number] | null;
}

export interface PortraitAutoFrameAnalysis {
  readonly cropRect: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  readonly autoFrame: CustomPortraitAutoFrame;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function sampleCornerMean(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  blockW: number,
  blockH: number,
): readonly [number, number, number, number] {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumA = 0;
  let count = 0;
  const xEnd = Math.min(width, x0 + blockW);
  const yEnd = Math.min(height, y0 + blockH);
  for (let y = y0; y < yEnd; y += 1) {
    for (let x = x0; x < xEnd; x += 1) {
      const idx = (y * width + x) * 4;
      sumR += rgba[idx] ?? 0;
      sumG += rgba[idx + 1] ?? 0;
      sumB += rgba[idx + 2] ?? 0;
      sumA += rgba[idx + 3] ?? 0;
      count += 1;
    }
  }
  if (count === 0) {
    return [0, 0, 0, 0];
  }
  return [sumR / count, sumG / count, sumB / count, sumA / count];
}

/**
 * 纯色背景一键去底（原位修改 RGBA）：
 * - 采样四角 4×4 均值并校验四角不透明且最大通道差 ≤ 42，否则安全跳过；
 * - 仅从四条外边缘执行四连通 BFS 泛洪，避免误伤人物内部同色眼睛/饰品；
 * - 前景外圈 1px 执行柔和羽化过渡。
 */
export function removeSolidBackgroundRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 36,
): SolidBackgroundRemovalResult {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { removedPixels: 0, backgroundRgb: null };
  }
  const blockW = Math.min(4, width);
  const blockH = Math.min(4, height);
  const corners = [
    sampleCornerMean(rgba, width, height, 0, 0, blockW, blockH),
    sampleCornerMean(rgba, width, height, width - blockW, 0, blockW, blockH),
    sampleCornerMean(rgba, width, height, 0, height - blockH, blockW, blockH),
    sampleCornerMean(rgba, width, height, width - blockW, height - blockH, blockW, blockH),
  ] as const;

  for (const c of corners) {
    if (c[3] < 220) {
      return { removedPixels: 0, backgroundRgb: null };
    }
  }

  for (let i = 0; i < corners.length; i += 1) {
    const ci = corners[i];
    if (ci === undefined) continue;
    for (let j = i + 1; j < corners.length; j += 1) {
      const cj = corners[j];
      if (cj === undefined) continue;
      const maxDiff = Math.max(
        Math.abs(ci[0] - cj[0]),
        Math.abs(ci[1] - cj[1]),
        Math.abs(ci[2] - cj[2]),
      );
      if (maxDiff > 42) {
        return { removedPixels: 0, backgroundRgb: null };
      }
    }
  }

  const bgR = Math.round((corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4);
  const bgG = Math.round((corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4);
  const bgB = Math.round((corners[0][2] + corners[1][2] + corners[2][2] + corners[3][2]) / 4);

  const total = width * height;
  const visited = new Uint8Array(total);
  const removed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tol = Math.max(1, tolerance);
  const matchesBg = (pixelIdx: number): boolean => {
    const off = pixelIdx * 4;
    const a = rgba[off + 3] ?? 0;
    if (a < 16) {
      return true;
    }
    const dr = Math.abs((rgba[off] ?? 0) - bgR);
    const dg = Math.abs((rgba[off + 1] ?? 0) - bgG);
    const db = Math.abs((rgba[off + 2] ?? 0) - bgB);
    return Math.max(dr, dg, db) <= tol;
  };

  const tryEnqueue = (x: number, y: number): void => {
    const idx = y * width + x;
    if (visited[idx] === 1) return;
    visited[idx] = 1;
    if (!matchesBg(idx)) return;
    queue[tail] = idx;
    tail += 1;
  };

  for (let x = 0; x < width; x += 1) {
    tryEnqueue(x, 0);
    if (height > 1) {
      tryEnqueue(x, height - 1);
    }
  }
  for (let y = 1; y < height - 1; y += 1) {
    tryEnqueue(0, y);
    if (width > 1) {
      tryEnqueue(width - 1, y);
    }
  }

  let removedPixels = 0;
  while (head < tail) {
    const idx = queue[head] ?? 0;
    head += 1;
    const off = idx * 4;
    if ((rgba[off + 3] ?? 0) > 0) {
      rgba[off + 3] = 0;
      removedPixels += 1;
    }
    removed[idx] = 1;
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) tryEnqueue(x - 1, y);
    if (x + 1 < width) tryEnqueue(x + 1, y);
    if (y > 0) tryEnqueue(x, y - 1);
    if (y + 1 < height) tryEnqueue(x, y + 1);
  }

  // 前景外圈 1px 柔和羽化：仅处理紧邻被移除背景像素的边缘像素
  if (removedPixels > 0) {
    const featherRange = tol * 2;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        if (removed[idx] === 1) continue;
        const off = idx * 4;
        const a = rgba[off + 3] ?? 0;
        if (a === 0) continue;
        const touchesRemoved =
          (x > 0 && removed[idx - 1] === 1) ||
          (x + 1 < width && removed[idx + 1] === 1) ||
          (y > 0 && removed[idx - width] === 1) ||
          (y + 1 < height && removed[idx + width] === 1);
        if (!touchesRemoved) continue;
        const dist = Math.max(
          Math.abs((rgba[off] ?? 0) - bgR),
          Math.abs((rgba[off + 1] ?? 0) - bgG),
          Math.abs((rgba[off + 2] ?? 0) - bgB),
        );
        if (dist <= featherRange) {
          const factor = clamp((dist - tol * 0.5) / (tol * 1.5), 0.2, 0.88);
          rgba[off + 3] = Math.round(a * factor);
        }
      }
    }
  }

  return {
    removedPixels,
    backgroundRgb: [bgR, bgG, bgB],
  };
}

function findAlphaBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold: number,
): { minX: number; maxX: number; minY: number; maxY: number } | null {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if ((rgba[rowOff + x * 4 + 3] ?? 0) > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return null;
  }
  return { minX, maxX, minY, maxY };
}

function longestCentralContiguousRun(
  rgba: Uint8ClampedArray,
  width: number,
  y: number,
  x0: number,
  x1: number,
  centerX0: number,
  centerX1: number,
  alphaThreshold: number,
): number {
  const rowOff = y * width * 4;
  let best = 0;
  let runStart = -1;
  for (let x = x0; x <= x1 + 1; x += 1) {
    const opaque = x <= x1 && (rgba[rowOff + x * 4 + 3] ?? 0) > alphaThreshold;
    if (opaque) {
      if (runStart < 0) runStart = x;
    } else if (runStart >= 0) {
      const runEnd = x - 1;
      if (runEnd >= centerX0 && runStart <= centerX1) {
        const len = runEnd - runStart + 1;
        if (len > best) best = len;
      }
      runStart = -1;
    }
  }
  return best;
}

/**
 * 外链 URL 因 CORS 无法读取像素时，在 `img.onload` 阶段按自然纵横比兜底推算舞台几何。
 */
export function inferFallbackCustomFrameByAspect(
  naturalWidth: number,
  naturalHeight: number,
): CustomPortraitAutoFrame {
  const safeW = Math.max(1, Number.isFinite(naturalWidth) ? naturalWidth : 1024);
  const safeH = Math.max(1, Number.isFinite(naturalHeight) ? naturalHeight : 1024);
  const ar = safeH / safeW;
  let framing: CustomPortraitFraming;
  let height: number;
  let top: number;
  if (ar >= 1.55) {
    framing = 'full-body';
    height = 960;
    top = 75;
  } else if (ar >= 1.15) {
    framing = 'half-body';
    height = 820;
    top = 85;
  } else {
    framing = 'full-body';
    height = 900;
    top = 75;
  }
  const width = Math.max(240, Math.round(height / Math.max(0.35, ar)));
  const left = -Math.round(width / 2);
  return { framing, width, height, left, top };
}

/**
 * 分析 RGBA 立绘像素，输出去透明边裁切框与 1280×720 舞台半身对齐几何。
 */
export function analyzePortraitAutoFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): PortraitAutoFrameAnalysis {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    return {
      cropRect: { x: 0, y: 0, w: safeW, h: safeH },
      autoFrame: inferFallbackCustomFrameByAspect(safeW, safeH),
    };
  }

  // Step 1: 抗光晕紧致 Alpha Trim（alpha > 96 → 回退 alpha > 16 → 整图），四周留 2% 安全边
  let alphaThreshold = 96;
  let bounds = findAlphaBounds(rgba, width, height, alphaThreshold);
  if (bounds === null) {
    alphaThreshold = 16;
    bounds = findAlphaBounds(rgba, width, height, alphaThreshold);
  }
  if (bounds === null) {
    bounds = { minX: 0, maxX: width - 1, minY: 0, maxY: height - 1 };
  }

  const rawW = bounds.maxX - bounds.minX + 1;
  const rawH = bounds.maxY - bounds.minY + 1;
  const padX = Math.round(rawW * 0.02);
  const padY = Math.round(rawH * 0.02);
  const cropX0 = Math.max(0, bounds.minX - padX);
  const cropY0 = Math.max(0, bounds.minY - padY);
  const cropX1 = Math.min(width - 1, bounds.maxX + padX);
  const cropY1 = Math.min(height - 1, bounds.maxY + padY);
  const cropW = Math.max(1, cropX1 - cropX0 + 1);
  const cropH = Math.max(1, cropY1 - cropY0 + 1);
  const cropRect = { x: cropX0, y: cropY0, w: cropW, h: cropH };

  // Step 2: 上部 40% 行的水平质心（抗单侧披风/武器拉偏）
  const upperRows = Math.max(1, Math.round(cropH * 0.4));
  let sumX = 0;
  let upperCount = 0;
  for (let y = cropY0; y < cropY0 + upperRows && y <= cropY1; y += 1) {
    const rowOff = y * width * 4;
    for (let x = cropX0; x <= cropX1; x += 1) {
      if ((rgba[rowOff + x * 4 + 3] ?? 0) > alphaThreshold) {
        sumX += x - cropX0 + 0.5;
        upperCount += 1;
      }
    }
  }
  const cxNorm = upperCount > 0 ? clamp(sumX / upperCount / cropW, 0.25, 0.75) : 0.5;

  // Step 3: 40 条水平带（全行扫描、仅保留与中心 60% 区域相交的最长连续不透明段，既不截断宽肩也过滤外围分离悬浮道具）
  const centerX0 = cropX0 + Math.floor(cropW * 0.2);
  const centerX1 = Math.max(centerX0, cropX0 + Math.ceil(cropW * 0.8) - 1);
  const torsoSamples: number[] = [];
  for (let b = 0; b < 40; b += 1) {
    const t = (b + 0.5) / 40;
    if (t < 0.18 || t > 0.36) continue;
    const y = Math.min(cropY1, cropY0 + Math.floor(t * cropH));
    const run = longestCentralContiguousRun(
      rgba,
      width,
      y,
      cropX0,
      cropX1,
      centerX0,
      centerX1,
      alphaThreshold,
    );
    torsoSamples.push(run);
  }
  torsoSamples.sort((a, b) => a - b);
  const p75Idx = Math.min(
    torsoSamples.length - 1,
    Math.max(0, Math.floor((torsoSamples.length - 1) * 0.75)),
  );
  const rawTorso = torsoSamples[p75Idx] ?? 0;
  const wTorso = rawTorso > 0 ? rawTorso : Math.max(1, cropW * 0.35);
  const ratio = cropH / Math.max(1, wTorso);

  // 查实际主体底 2 行最长连续不透明实体宽，判是否底部平切
  const bottomY1 = bounds.maxY;
  const bottomY2 = Math.max(bounds.minY, bounds.maxY - 1);
  const bottomSolidWidth = Math.max(
    longestCentralContiguousRun(
      rgba,
      width,
      bottomY1,
      cropX0,
      cropX1,
      cropX0,
      cropX1,
      alphaThreshold,
    ),
    longestCentralContiguousRun(
      rgba,
      width,
      bottomY2,
      cropX0,
      cropX1,
      cropX0,
      cropX1,
      alphaThreshold,
    ),
  );
  const bottomClipped = bottomSolidWidth >= 0.35 * wTorso;

  // Step 4: 三型分档输出 1280×720 舞台逻辑几何
  let framing: CustomPortraitFraming;
  let stageH: number;
  let stageTop: number;
  if (!bottomClipped || ratio >= 2.65) {
    framing = 'full-body';
    stageH = clamp(Math.round(250 * ratio), 960, 1220);
    stageTop = 85;
  } else if (ratio >= 1.55) {
    framing = 'half-body';
    stageH = clamp(Math.round(740 + (ratio - 1.55) * 180), 740, 940);
    stageTop = 90;
  } else {
    framing = 'bust';
    stageH = clamp(Math.round(520 + ratio * 100), 540, 670);
    stageTop = 720 - stageH;
  }

  const stageW = Math.max(240, Math.round(stageH * (cropW / Math.max(1, cropH))));
  const stageLeft = -Math.round(stageW * cxNorm);

  return {
    cropRect,
    autoFrame: {
      framing,
      width: stageW,
      height: stageH,
      left: stageLeft,
      top: stageTop,
      cropRatio: {
        x: round4(cropRect.x / width),
        y: round4(cropRect.y / height),
        w: round4(cropRect.w / width),
        h: round4(cropRect.h / height),
      },
    },
  };
}
