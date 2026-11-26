#!/usr/bin/env node
/**
 * 零依赖 Node 22 多包立绘视觉相似度比对器（RGB + [alpha] 去背紧裁 → 64x64 区域均采样）。
 *
 * 协议：从 stdin 读取 JSON 任务：
 *   { entities: [{ entityId, canonicalName, packs: [{ packId, rgbPath, alphaPath }] }] }
 * 输出 stdout JSON：每个实体内两两 pack 的 { packA, packB, rgbNcc, rgbaNcc, rgbMae, alphaIoU, aspectDiff }。
 */

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('invalid PNG signature');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let palette = null;
  let trns = null;
  const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const ds = off + 8;
    const de = ds + len;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(ds);
      height = buf.readUInt32BE(ds + 4);
      bitDepth = buf[ds + 8];
      colorType = buf[ds + 9];
    } else if (type === 'PLTE') {
      palette = buf.subarray(ds, de);
    } else if (type === 'tRNS') {
      trns = buf.subarray(ds, de);
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(ds, de));
    } else if (type === 'IEND') {
      break;
    }
    off = de + 4;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bitDepth=${bitDepth}`);
  const bppMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppMap[colorType];
  if (!bpp) throw new Error(`unsupported colorType=${colorType}`);
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const f = inflated[y * (stride + 1)];
    const sr = y * (stride + 1) + 1;
    const dr = y * stride;
    const pr = (y - 1) * stride;
    if (f === 0) {
      raw.set(inflated.subarray(sr, sr + stride), dr);
    } else if (f === 1) {
      for (let i = 0; i < stride; i += 1) {
        raw[dr + i] = (inflated[sr + i] + (i >= bpp ? raw[dr + i - bpp] : 0)) & 0xff;
      }
    } else if (f === 2) {
      for (let i = 0; i < stride; i += 1) {
        raw[dr + i] = (inflated[sr + i] + (y > 0 ? raw[pr + i] : 0)) & 0xff;
      }
    } else if (f === 3) {
      for (let i = 0; i < stride; i += 1) {
        const l = i >= bpp ? raw[dr + i - bpp] : 0;
        const u = y > 0 ? raw[pr + i] : 0;
        raw[dr + i] = (inflated[sr + i] + ((l + u) >>> 1)) & 0xff;
      }
    } else if (f === 4) {
      for (let i = 0; i < stride; i += 1) {
        const l = i >= bpp ? raw[dr + i - bpp] : 0;
        const u = y > 0 ? raw[pr + i] : 0;
        const ul = y > 0 && i >= bpp ? raw[pr + i - bpp] : 0;
        raw[dr + i] = (inflated[sr + i] + paeth(l, u, ul)) & 0xff;
      }
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(raw);
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < raw.length; i += 3, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i + 1];
      rgba[j + 2] = raw[i + 2];
      rgba[j + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < raw.length; i += 1, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i];
      rgba[j + 2] = raw[i];
      rgba[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < raw.length; i += 2, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i];
      rgba[j + 2] = raw[i];
      rgba[j + 3] = raw[i + 1];
    }
  } else if (colorType === 3 && palette) {
    for (let i = 0, j = 0; i < raw.length; i += 1, j += 4) {
      const idx = raw[i];
      rgba[j] = palette[idx * 3] ?? 0;
      rgba[j + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[j + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[j + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

function loadRgba(rgbPath, alphaPath) {
  const base = decodePng(readFileSync(rgbPath));
  if (alphaPath) {
    try {
      const mask = decodePng(readFileSync(alphaPath));
      const same = base.width === mask.width && base.height === mask.height;
      for (let y = 0; y < base.height; y += 1) {
        const my = same ? y : Math.min(mask.height - 1, Math.floor((y * mask.height) / base.height));
        for (let x = 0; x < base.width; x += 1) {
          const mx = same ? x : Math.min(mask.width - 1, Math.floor((x * mask.width) / base.width));
          base.rgba[(y * base.width + x) * 4 + 3] = mask.rgba[(my * mask.width + mx) * 4];
        }
      }
    } catch {
      // 忽略异常 alpha
    }
  }
  return base;
}

const GRID = 64;

/**
 * 裁剪到非透明主体 bbox，并在 64x64 网格内做区域均采样（预乘 RGB + Alpha），
 * 屏蔽画布边距与分辨率差异。
 */
function buildFeature(rgbPath, alphaPath) {
  const img = loadRgba(rgbPath, alphaPath);
  const { width, height, rgba } = img;
  // 先用 alpha > 96 取实体主体紧致 bbox（抗外围半透明光晕/拖影导致的裁切偏移），
  // 若全图半透明则回退到 alpha > 20。
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (rgba[rowOff + x * 4 + 3] > 96) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < x0 || y1 < y0) {
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        if (rgba[rowOff + x * 4 + 3] > 20) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
  }
  if (x1 < x0 || y1 < y0) {
    x0 = 0;
    y0 = 0;
    x1 = width - 1;
    y1 = height - 1;
  }
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const aspect = cw / Math.max(1, ch);

  // 区域平均降采样到 GRID x GRID（保存预乘 R, G, B 与 A，范围 0..1）
  const feat = new Float32Array(GRID * GRID * 4);
  for (let gy = 0; gy < GRID; gy += 1) {
    const sy0 = y0 + Math.floor((gy * ch) / GRID);
    const sy1 = Math.max(sy0 + 1, y0 + Math.floor(((gy + 1) * ch) / GRID));
    for (let gx = 0; gx < GRID; gx += 1) {
      const sx0 = x0 + Math.floor((gx * cw) / GRID);
      const sx1 = Math.max(sx0 + 1, x0 + Math.floor(((gx + 1) * cw) / GRID));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let cnt = 0;
      const stepY = Math.max(1, Math.floor((sy1 - sy0) / 4));
      const stepX = Math.max(1, Math.floor((sx1 - sx0) / 4));
      for (let sy = sy0; sy < sy1; sy += stepY) {
        const ro = sy * width * 4;
        for (let sx = sx0; sx < sx1; sx += stepX) {
          const i = ro + sx * 4;
          const a = rgba[i + 3] / 255;
          sr += (rgba[i] / 255) * a;
          sg += (rgba[i + 1] / 255) * a;
          sb += (rgba[i + 2] / 255) * a;
          sa += a;
          cnt += 1;
        }
      }
      const o = (gy * GRID + gx) * 4;
      const inv = 1 / Math.max(1, cnt);
      feat[o] = sr * inv;
      feat[o + 1] = sg * inv;
      feat[o + 2] = sb * inv;
      feat[o + 3] = sa * inv;
    }
  }
  return { feat, aspect, cropW: cw, cropH: ch, origW: width, origH: height };
}

function compareFeatures(a, b) {
  const fa = a.feat;
  const fb = b.feat;
  const nPix = GRID * GRID;

  let inter = 0;
  let uni = 0;
  let maeSum = 0;
  let maeCnt = 0;

  // 预乘 RGB+A 整体 NCC（全 64x64x4）
  const nAll = nPix * 4;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < nAll; i += 1) {
    meanA += fa[i];
    meanB += fb[i];
  }
  meanA /= nAll;
  meanB /= nAll;
  let numAll = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < nAll; i += 1) {
    const da = fa[i] - meanA;
    const db = fb[i] - meanB;
    numAll += da * db;
    denA += da * da;
    denB += db * db;
  }
  const rgbaNcc = denA > 1e-12 && denB > 1e-12 ? numAll / Math.sqrt(denA * denB) : 0;

  // 前景并集内 RGB NCC、原始 MAE 与去全局亮度增益后的 normRgbMae
  const fgA = [];
  const fgB = [];
  for (let p = 0; p < nPix; p += 1) {
    const o = p * 4;
    const aa = fa[o + 3];
    const ab = fb[o + 3];
    const ha = aa > 0.25;
    const hb = ab > 0.25;
    if (ha && hb) inter += 1;
    if (ha || hb) {
      uni += 1;
      for (let c = 0; c < 3; c += 1) {
        fgA.push(fa[o + c]);
        fgB.push(fb[o + c]);
        maeSum += Math.abs(fa[o + c] - fb[o + c]);
      }
      maeCnt += 3;
    }
  }

  let rgbNcc = 0;
  let normRgbMae = 1;
  if (fgA.length > 0) {
    let mA = 0;
    let mB = 0;
    for (let i = 0; i < fgA.length; i += 1) {
      mA += fgA[i];
      mB += fgB[i];
    }
    mA /= fgA.length;
    mB /= fgB.length;
    let num = 0;
    let dA = 0;
    let dB = 0;
    for (let i = 0; i < fgA.length; i += 1) {
      const da = fgA[i] - mA;
      const db = fgB[i] - mB;
      num += da * db;
      dA += da * da;
      dB += db * db;
    }
    rgbNcc = dA > 1e-12 && dB > 1e-12 ? num / Math.sqrt(dA * dB) : 0;
    // 消除整体曝光/gamma 偏移后的线性拟合 MAE（抗 avg vs avg_npc 整体明暗差）
    const scale = dA > 1e-12 ? num / dA : 1;
    const bias = mB - scale * mA;
    let nMae = 0;
    for (let i = 0; i < fgA.length; i += 1) {
      nMae += Math.abs(fgA[i] * scale + bias - fgB[i]);
    }
    normRgbMae = nMae / fgA.length;
  }

  const alphaIoU = uni > 0 ? inter / uni : 0;
  const rgbMae = maeCnt > 0 ? maeSum / maeCnt : 1;
  const aspectDiff = Math.abs(a.aspect - b.aspect) / Math.max(a.aspect, b.aspect, 1e-6);

  return {
    rgbaNcc: Number(rgbaNcc.toFixed(5)),
    rgbNcc: Number(rgbNcc.toFixed(5)),
    rgbMae: Number(rgbMae.toFixed(5)),
    normRgbMae: Number(normRgbMae.toFixed(5)),
    alphaIoU: Number(alphaIoU.toFixed(5)),
    aspectDiff: Number(aspectDiff.toFixed(5)),
  };
}

const payload = JSON.parse(readFileSync(0, 'utf8'));
const results = [];
const featureCache = new Map();

for (const ent of payload.entities || []) {
  const feats = new Map();
  for (const p of ent.packs || []) {
    if (!p.rgbPath) continue;
    const key = `${p.rgbPath}|${p.alphaPath || ''}`;
    let f = featureCache.get(key);
    if (!f) {
      try {
        f = buildFeature(p.rgbPath, p.alphaPath);
      } catch {
        f = null;
      }
      featureCache.set(key, f);
    }
    if (f) feats.set(p.packId, f);
  }

  const ids = [...feats.keys()];
  const pairs = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const idA = ids[i];
      const idB = ids[j];
      const metrics = compareFeatures(feats.get(idA), feats.get(idB));
      pairs.push({ packA: idA, packB: idB, ...metrics });
    }
  }
  results.push({
    entityId: ent.entityId,
    canonicalName: ent.canonicalName,
    comparedPacks: ids,
    pairs,
  });
}

process.stdout.write(JSON.stringify({ ok: true, entities: results }) + '\n');
