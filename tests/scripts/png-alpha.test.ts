import { describe, expect, it } from 'vitest';
import {
  compositeRgbAndAlphaPng,
  decodePng,
  encodePng,
  encodeRgbaPng,
} from '../../scripts/playground/png-alpha.mjs';

describe('png-alpha 本地代理合成器', () => {
  it('合成 RGBA(ct=6) 底图 + 灰度(ct=0) 单通道蒙版', () => {
    // 2x1 底图：左红、右绿，原始 alpha 均为 255（白底烤条形态）
    const baseRgba = new Uint8Array([200, 10, 20, 255, 30, 220, 40, 255]);
    const basePng = encodeRgbaPng(2, 1, baseRgba);
    // 2x1 灰度蒙版(ct=0)：左完全透明(0)、右半透明(128)
    const grayMask = new Uint8Array([0, 128]);
    const maskPng = encodePng(2, 1, grayMask, 0);

    const out = compositeRgbAndAlphaPng(basePng, maskPng);
    const decoded = decodePng(out);

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect(decoded.colorType).toBe(6);
    expect(Array.from(decoded.data)).toEqual([200, 10, 20, 0, 30, 220, 40, 128]);
  });

  it('合成 RGB(ct=2) 底图 + RGBA(ct=6) 灰度蒙版', () => {
    const baseRgb = new Uint8Array([100, 150, 200, 50, 60, 70]);
    const basePng = encodePng(2, 1, baseRgb, 2);
    const maskRgba = new Uint8Array([255, 255, 255, 255, 16, 16, 16, 255]);
    const maskPng = encodeRgbaPng(2, 1, maskRgba);

    const decoded = decodePng(compositeRgbAndAlphaPng(basePng, maskPng));
    expect(Array.from(decoded.data)).toEqual([100, 150, 200, 255, 50, 60, 70, 16]);
  });

  it('蒙版尺寸与底图不一致时按最近邻缩放映射而不崩溃', () => {
    const basePng = encodeRgbaPng(
      2,
      2,
      new Uint8Array([10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255]),
    );
    const smallMask = encodePng(1, 1, new Uint8Array([64]), 0);
    const decoded = decodePng(compositeRgbAndAlphaPng(basePng, smallMask));
    expect(Array.from(decoded.data)).toEqual([
      10, 20, 30, 64, 10, 20, 30, 64, 10, 20, 30, 64, 10, 20, 30, 64,
    ]);
  });

  it('遇到不支持的 colorType=3（调色板）直接抛明确错误', () => {
    // 构造带合法签名但 IHDR colorType=3 的最小缓冲
    const fake = encodeRgbaPng(1, 1, new Uint8Array([0, 0, 0, 255]));
    fake[25] = 3;
    expect(() => decodePng(fake)).toThrow(/colorType=3/u);
  });
});
