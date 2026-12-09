import { describe, expect, it } from 'vitest';
import {
  analyzePortraitAutoFrame,
  inferFallbackCustomFrameByAspect,
  removeSolidBackgroundRgba,
} from '../../src/core/compile/portrait-auto-frame';

function makeRgba(width: number, height: number, fill?: readonly [number, number, number, number]) {
  const buf = new Uint8ClampedArray(width * height * 4);
  if (fill) {
    for (let i = 0; i < width * height; i += 1) {
      const off = i * 4;
      buf[off] = fill[0];
      buf[off + 1] = fill[1];
      buf[off + 2] = fill[2];
      buf[off + 3] = fill[3];
    }
  }
  return buf;
}

function fillRect(
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  color: readonly [number, number, number, number],
): void {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const off = (y * width + x) * 4;
      rgba[off] = color[0];
      rgba[off + 1] = color[1];
      rgba[off + 2] = color[2];
      rgba[off + 3] = color[3];
    }
  }
}

describe('portrait-auto-frame pure algorithms', () => {
  it('A1 全身大留白图自动去透明边并按全身构图对齐半身比例', () => {
    const W = 400;
    const H = 600;
    const rgba = makeRgba(W, H);
    // 主体高 400（y=100..499），肩胸宽 100（x=150..249），底部双脚收窄（各 12px 宽，不平切）
    fillRect(rgba, W, 175, 100, 50, 60, [220, 190, 170, 255]); // 头部
    fillRect(rgba, W, 150, 160, 100, 180, [60, 80, 120, 255]); // 躯干
    fillRect(rgba, W, 165, 340, 20, 160, [40, 40, 55, 255]); // 左腿
    fillRect(rgba, W, 215, 340, 20, 160, [40, 40, 55, 255]); // 右腿

    const { cropRect, autoFrame } = analyzePortraitAutoFrame(rgba, W, H);
    expect(cropRect.x).toBeGreaterThanOrEqual(140);
    expect(cropRect.y).toBeGreaterThanOrEqual(85);
    expect(cropRect.w).toBeLessThan(120);
    expect(cropRect.h).toBeLessThan(430);

    expect(autoFrame.framing).toBe('full-body');
    expect(autoFrame.top).toBe(85);
    expect(autoFrame.height).toBeGreaterThanOrEqual(960);
    expect(autoFrame.height).toBeLessThanOrEqual(1220);
    expect(autoFrame.left).toBeLessThan(0);
    expect(autoFrame.cropRatio).toBeDefined();
  });

  it('A2 底部平切半身图识别为 half-body 并落在 740~940 区间', () => {
    const W = 300;
    const H = 400;
    const rgba = makeRgba(W, H);
    // 主体高 320（y=40..359），肩胸宽 160（ratio ≈ 2.0），底 2 行宽 150（>= 0.35 * 160）
    fillRect(rgba, W, 110, 40, 80, 65, [230, 200, 180, 255]);
    fillRect(rgba, W, 70, 105, 160, 255, [70, 90, 140, 255]);

    const { autoFrame } = analyzePortraitAutoFrame(rgba, W, H);
    expect(autoFrame.framing).toBe('half-body');
    expect(autoFrame.top).toBe(90);
    expect(autoFrame.height).toBeGreaterThanOrEqual(740);
    expect(autoFrame.height).toBeLessThanOrEqual(940);
  });

  it('A3 胸像防爆头：识别为 bust 且贴底（top = 720 - height）', () => {
    const W = 320;
    const H = 260;
    const rgba = makeRgba(W, H);
    // 主体宽 220、高 200（ratio ≈ 0.91 < 1.55），底边平切宽 220
    fillRect(rgba, W, 50, 30, 220, 200, [100, 120, 160, 255]);

    const { autoFrame } = analyzePortraitAutoFrame(rgba, W, H);
    expect(autoFrame.framing).toBe('bust');
    expect(autoFrame.height).toBeGreaterThanOrEqual(540);
    expect(autoFrame.height).toBeLessThanOrEqual(670);
    expect(autoFrame.top).toBe(720 - autoFrame.height);
  });

  it('removeSolidBackgroundRgba 仅去除外围纯绿幕并保留角色内部同色绿色像素', () => {
    const W = 64;
    const H = 64;
    const rgba = makeRgba(W, H, [0, 255, 0, 255]);
    // 居中深色角色主体（x=16..47, y=12..55）
    fillRect(rgba, W, 16, 12, 32, 44, [40, 50, 70, 255]);
    // 角色内部绿色瞳孔/饰品（与背景完全同色 #00FF00，不与外缘连通）
    fillRect(rgba, W, 28, 24, 6, 6, [0, 255, 0, 255]);

    const res = removeSolidBackgroundRgba(rgba, W, H, 36);
    expect(res.removedPixels).toBeGreaterThan(2000);
    expect(res.backgroundRgb).toEqual([0, 255, 0]);

    // 四角外围绿幕已透明
    expect(rgba[3]).toBe(0);
    // 角色内部绿色瞳孔必须 100% 保留不透明
    const eyeOff = (26 * W + 30) * 4;
    expect(rgba[eyeOff + 3]).toBe(255);
    expect(rgba[eyeOff + 1]).toBe(255);
  });

  it('removeSolidBackgroundRgba 遇到非纯色四角时安全跳过', () => {
    const W = 32;
    const H = 32;
    const rgba = makeRgba(W, H, [20, 20, 20, 255]);
    // 右下角改为亮色，打破四角一致性
    fillRect(rgba, W, 24, 24, 8, 8, [240, 240, 240, 255]);

    const res = removeSolidBackgroundRgba(rgba, W, H);
    expect(res.removedPixels).toBe(0);
    expect(res.backgroundRgb).toBeNull();
  });

  it('inferFallbackCustomFrameByAspect 按纵横比合理兜底', () => {
    const tall = inferFallbackCustomFrameByAspect(600, 1200);
    expect(tall.framing).toBe('full-body');
    expect(tall.height).toBe(960);
    expect(tall.top).toBe(75);

    const mid = inferFallbackCustomFrameByAspect(800, 1000);
    expect(mid.framing).toBe('half-body');
    expect(mid.height).toBe(820);
    expect(mid.top).toBe(85);

    const square = inferFallbackCustomFrameByAspect(1024, 1024);
    expect(square.framing).toBe('full-body');
    expect(square.height).toBe(900);
    expect(square.top).toBe(75);
  });
});
