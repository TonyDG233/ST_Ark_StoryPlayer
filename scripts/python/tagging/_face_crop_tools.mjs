#!/usr/bin/env node
/**
 * 零依赖 Node 22 人脸紧裁合成、像素三分区物理指纹与验收拼图工具（供立绘体检、盲审备料与差异验收复用）。
 *
 * 协议（从 stdin 读取 JSON）：
 *   1) { mode: "compare_groups", packs: [{ packId, pairs: [{ diffIndex, gA, gB, a: Spec, b: Spec }] }] }
 *   2) { mode: "compose_faces", sheets: [{ outPath, cols, rows, cellSize, cells: [Spec & { label, border? }] }] }
 *   3) { mode: "compose_diff_compare", pages: [{ outPath, cols, cellSize, headerH, gap, title, cards: [...] }] }
 *   4) { mode: "fingerprint_faces", items: [{ id, base: Spec, diff: Spec }] }
 *      输出 stdout JSON：{ results: [{ id, rgbNcc, rgbMae, isNearZeroDiff, upperEnergy, midEnergy, lowerEnergy,
 *                          upperRatio, midRatio, lowerRatio, eyeEnergy, mouthEnergy, deltaBlush, dominantZone, physicalFlags }] }
 *   5) { mode: "compose_cluster_wall", pages: [{ outPath, title, cols, tileSize, captionH, gap, sections: [{ header, accentColor, tiles: [...] }] }] }
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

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

function makeChunk(type, payload) {
  const tb = Buffer.from(type, 'ascii');
  const lb = Buffer.alloc(4);
  lb.writeUInt32BE(payload.length, 0);
  const cb = Buffer.alloc(4);
  cb.writeUInt32BE(crc32(Buffer.concat([tb, payload])), 0);
  return Buffer.concat([lb, tb, payload, cb]);
}

function encodeRgbPng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = deflateSync(raw, { level: 1 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

const IMG_CACHE = new Map();
function loadRgbaCached(rgbPath, alphaPath) {
  const key = `${rgbPath}||${alphaPath || ''}`;
  const hit = IMG_CACHE.get(key);
  if (hit) return hit;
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
      // ignore missing/corrupt alpha
    }
  }
  if (IMG_CACHE.size > 40) {
    const firstKey = IMG_CACHE.keys().next().value;
    IMG_CACHE.delete(firstKey);
  }
  IMG_CACHE.set(key, base);
  return base;
}

function sampleBilinear(img, sx, sy, out) {
  const { width, height, rgba } = img;
  const cx = Math.max(0, Math.min(width - 1, sx));
  const cy = Math.max(0, Math.min(height - 1, sy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  for (let c = 0; c < 4; c += 1) {
    out[c] = rgba[i00 + c] * w00 + rgba[i10 + c] * w10 + rgba[i01 + c] * w01 + rgba[i11 + c] * w11;
  }
}

function computeFallbackHeadBox(baseImg) {
  const { width, height, rgba } = baseImg;
  // 若本身已是独立小尺寸脸部贴片（<= 320px），直接覆盖主体非透明区域而非再次过裁
  let sx0 = width;
  let sy0 = height;
  let sx1 = -1;
  let sy1 = -1;
  const step = Math.min(width, height) <= 320 ? 1 : 2;
  for (let y = 0; y < height; y += step) {
    const ro = y * width * 4;
    for (let x = 0; x < width; x += step) {
      if (rgba[ro + x * 4 + 3] > 64) {
        if (x < sx0) sx0 = x;
        if (x > sx1) sx1 = x;
        if (y < sy0) sy0 = y;
        if (y > sy1) sy1 = y;
      }
    }
  }
  if (sx1 <= sx0 || sy1 <= sy0) return [0, 0, width, height];
  if (Math.max(width, height) <= 320) {
    const sw = sx1 - sx0 + 1;
    const sh = sy1 - sy0 + 1;
    const side = Math.min(Math.min(width, height), Math.max(sw, sh));
    const cx = (sx0 + sx1) / 2;
    const cy = (sy0 + sy1) / 2;
    const x0 = Math.max(0, Math.min(width - side, Math.round(cx - side / 2)));
    const y0 = Math.max(0, Math.min(height - side, Math.round(cy - side / 2)));
    return [x0, y0, x0 + side, y0 + side];
  }
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;
  const side = Math.min(Math.min(width, height), Math.max(180, Math.round(Math.min(sw, sh) * 0.36)));
  const cx = (sx0 + sx1) / 2;
  const cy = sy0 + sh * 0.2;
  const x0 = Math.max(0, Math.min(width - side, Math.round(cx - side / 2)));
  const y0 = Math.max(0, Math.min(height - side, Math.round(cy - side / 2)));
  return [x0, y0, x0 + side, y0 + side];
}

function isBoxOutOfBounds(box, width, height) {
  if (!Array.isArray(box) || box.length !== 4) return false;
  const [x0, y0, x1, y1] = box;
  return x0 >= width || y0 >= height || x1 <= 0 || y1 <= 0 || x1 > width + 32 || y1 > height + 32;
}

function computeOpaqueRatio(rgba) {
  const total = rgba.length / 4;
  if (total === 0) return 0;
  let opaque = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= 32) opaque += 1;
  }
  return opaque / total;
}

function computeCropBox(baseImg, faceRect, cropScale = 1.65, explicitCropBox = null, cropBoxScale = 1.15, warnTag = '') {
  const { width, height } = baseImg;
  if (Array.isArray(explicitCropBox) && explicitCropBox.length === 4) {
    if (isBoxOutOfBounds(explicitCropBox, width, height)) {
      process.stderr.write(
        `[face-crop-warn] out-of-bounds cropBox=${JSON.stringify(explicitCropBox)} for ${width}x${height}${warnTag ? ` (${warnTag})` : ''}, fallback to own head bbox\n`,
      );
      return computeFallbackHeadBox(baseImg);
    }
    const [bx0, by0, bx1, by1] = explicitCropBox;
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);
    const side = Math.min(Math.min(width, height), Math.max(128, Math.round(Math.max(bw, bh) * cropBoxScale)));
    const cx = (bx0 + bx1) / 2;
    const cy = (by0 + by1) / 2;
    let x0 = Math.round(cx - side / 2);
    let y0 = Math.round(cy - side / 2);
    x0 = Math.max(0, Math.min(width - side, x0));
    y0 = Math.max(0, Math.min(height - side, y0));
    return [x0, y0, x0 + side, y0 + side];
  }
  if (Array.isArray(faceRect) && faceRect.length === 4) {
    if (isBoxOutOfBounds(faceRect, width, height)) {
      process.stderr.write(
        `[face-crop-warn] out-of-bounds faceRect=${JSON.stringify(faceRect)} for ${width}x${height}${warnTag ? ` (${warnTag})` : ''}, fallback to own head bbox\n`,
      );
      return computeFallbackHeadBox(baseImg);
    }
    const [fx0, fy0, fx1, fy1] = faceRect;
    const fw = Math.max(1, fx1 - fx0);
    const fh = Math.max(1, fy1 - fy0);
    const side = Math.min(Math.min(width, height), Math.max(128, Math.round(Math.max(fw, fh) * cropScale)));
    const cx = (fx0 + fx1) / 2;
    const cy = (fy0 + fy1) / 2;
    let x0 = Math.round(cx - side / 2);
    let y0 = Math.round(cy - side / 2);
    x0 = Math.max(0, Math.min(width - side, x0));
    y0 = Math.max(0, Math.min(height - side, y0));
    return [x0, y0, x0 + side, y0 + side];
  }
  return computeFallbackHeadBox(baseImg);
}

function sampleCompositeCropRgba(baseImg, patchImg, faceRect, cropBox, outW, outH) {
  const [cx0, cy0, cx1, cy1] = cropBox;
  const cw = Math.max(1, cx1 - cx0);
  const ch = Math.max(1, cy1 - cy0);

  let fx0 = 0;
  let fy0 = 0;
  let fw = 0;
  let fh = 0;
  const hasPatch = Boolean(patchImg && Array.isArray(faceRect) && faceRect.length === 4);
  if (hasPatch) {
    fx0 = Math.round(faceRect[0]);
    fy0 = Math.round(faceRect[1]);
    fw = Math.max(1, Math.round(faceRect[2]) - fx0);
    fh = Math.max(1, Math.round(faceRect[3]) - fy0);
  }

  const out = new Uint8Array(outW * outH * 4);
  const bPix = [0, 0, 0, 0];
  const pPix = [0, 0, 0, 0];

  for (let dy = 0; dy < outH; dy += 1) {
    const sy = cy0 + ((dy + 0.5) * ch) / outH - 0.5;
    for (let dx = 0; dx < outW; dx += 1) {
      const sx = cx0 + ((dx + 0.5) * cw) / outW - 0.5;
      sampleBilinear(baseImg, sx, sy, bPix);
      let r = bPix[0];
      let g = bPix[1];
      let b = bPix[2];
      let a = bPix[3];

      if (hasPatch && sx >= fx0 && sx < fx0 + fw && sy >= fy0 && sy < fy0 + fh) {
        const px = ((sx - fx0 + 0.5) * patchImg.width) / fw - 0.5;
        const py = ((sy - fy0 + 0.5) * patchImg.height) / fh - 0.5;
        sampleBilinear(patchImg, px, py, pPix);
        const pa = pPix[3] / 255;
        const ba = a / 255;
        const outA = pa + ba * (1 - pa);
        if (outA > 1e-6) {
          r = (pPix[0] * pa + r * ba * (1 - pa)) / outA;
          g = (pPix[1] * pa + g * ba * (1 - pa)) / outA;
          b = (pPix[2] * pa + b * ba * (1 - pa)) / outA;
          a = outA * 255;
        }
      }

      const idx = (dy * outW + dx) * 4;
      out[idx] = Math.max(0, Math.min(255, Math.round(r)));
      out[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      out[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      out[idx + 3] = Math.max(0, Math.min(255, Math.round(a)));
    }
  }
  return out;
}

/**
 * 合成基体+脸贴片并提取裁剪框内的 RGBA 图（目标大小 outW x outH）。
 */
function renderFaceCropRgba(spec, outW, outH, cropScale = 1.65) {
  const isWhole = Boolean(spec.isWholeBody) || !spec.patchRgb;
  const imgPath = isWhole && spec.patchRgb ? spec.patchRgb : spec.baseRgb;
  const baseImg = loadRgbaCached(imgPath, isWhole && spec.patchRgb ? spec.patchAlpha : spec.baseAlpha);
  const patchImg = !isWhole && spec.patchRgb ? loadRgbaCached(spec.patchRgb, spec.patchAlpha) : null;
  const faceRect = spec.faceRect;
  const warnTag = spec.label || path.basename(imgPath || '');
  const cropBox = computeCropBox(
    baseImg,
    faceRect,
    spec.cropScale ?? cropScale,
    spec.cropBox ?? null,
    spec.cropBoxScale ?? 1.15,
    warnTag,
  );
  let out = sampleCompositeCropRgba(baseImg, patchImg, faceRect, cropBox, outW, outH);
  const opaqueRatio = computeOpaqueRatio(out);
  if (opaqueRatio < 0.05) {
    const fbBox = computeFallbackHeadBox(baseImg);
    process.stderr.write(
      `[face-crop-warn] empty crop (opaque=${(opaqueRatio * 100).toFixed(2)}% < 5%) box=${JSON.stringify(cropBox)} on ${baseImg.width}x${baseImg.height} (${warnTag}), fallback=${JSON.stringify(fbBox)}\n`,
    );
    out = sampleCompositeCropRgba(baseImg, patchImg, faceRect, fbBox, outW, outH);
  }
  return out;
}

function compareFaceCrops(rgbaA, rgbaB) {
  let sumA = 0;
  let sumB = 0;
  let n = 0;
  let absDiff = 0;
  const totalPix = rgbaA.length / 4;
  for (let i = 0; i < totalPix; i += 1) {
    const o = i * 4;
    const aa = rgbaA[o + 3] / 255;
    const ab = rgbaB[o + 3] / 255;
    if (aa < 0.25 && ab < 0.25) continue;
    for (let c = 0; c < 3; c += 1) {
      const va = (rgbaA[o + c] / 255) * aa;
      const vb = (rgbaB[o + c] / 255) * ab;
      sumA += va;
      sumB += vb;
      absDiff += Math.abs(va - vb);
      n += 1;
    }
  }
  if (n === 0) return { rgbNcc: 0, rgbMae: 1 };
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < totalPix; i += 1) {
    const o = i * 4;
    const aa = rgbaA[o + 3] / 255;
    const ab = rgbaB[o + 3] / 255;
    if (aa < 0.25 && ab < 0.25) continue;
    for (let c = 0; c < 3; c += 1) {
      const da = (rgbaA[o + c] / 255) * aa - meanA;
      const db = (rgbaB[o + c] / 255) * ab - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
  }
  const denom = Math.sqrt(denA * denB);
  const rgbNcc = denom > 1e-9 ? num / denom : 0;
  const rgbMae = absDiff / n;
  return {
    rgbNcc: Number(rgbNcc.toFixed(5)),
    rgbMae: Number(rgbMae.toFixed(5)),
  };
}

const GLYPHS = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00100', '00100', '01000', '10000', '00000'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
  '>': ['10000', '01000', '00100', '00010', '00100', '01000', '10000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '$': ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
  '%': ['11001', '11010', '00100', '00100', '01011', '10011', '00000'],
  '?': ['01110', '10001', '00010', '00100', '00100', '00000', '00100'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  'D': ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'I': ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  'J': ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  'W': ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

function drawText(rgb, W, H, x0, y0, text, fgColor, scale = 1) {
  const upper = String(text || '').toUpperCase();
  const charW = 6 * scale;
  for (let ci = 0; ci < upper.length; ci += 1) {
    const g = GLYPHS[upper[ci]];
    if (!g) continue;
    const gx0 = x0 + ci * charW;
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (g[r][c] !== '1') continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = gx0 + c * scale + sx;
            const py = y0 + r * scale + sy;
            if (px >= 0 && px < W && py >= 0 && py < H) {
              const idx = (py * W + px) * 3;
              rgb[idx] = fgColor[0];
              rgb[idx + 1] = fgColor[1];
              rgb[idx + 2] = fgColor[2];
            }
          }
        }
      }
    }
  }
}

function drawBadge(rgb, W, H, x0, y0, text, fgColor = [255, 224, 96]) {
  const scale = 2;
  const charW = 6 * scale;
  const padX = 6;
  const padY = 4;
  const bw = text.length * charW + padX * 2;
  const bh = 7 * scale + padY * 2;
  for (let y = y0; y < Math.min(H, y0 + bh); y += 1) {
    for (let x = x0; x < Math.min(W, x0 + bw); x += 1) {
      const idx = (y * W + x) * 3;
      rgb[idx] = 18;
      rgb[idx + 1] = 22;
      rgb[idx + 2] = 32;
    }
  }
  for (let ci = 0; ci < text.length; ci += 1) {
    const g = GLYPHS[text[ci]];
    if (!g) continue;
    const gx0 = x0 + padX + ci * charW;
    const gy0 = y0 + padY;
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (g[r][c] !== '1') continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = gx0 + c * scale + sx;
            const py = gy0 + r * scale + sy;
            if (px >= 0 && px < W && py >= 0 && py < H) {
              const idx = (py * W + px) * 3;
              rgb[idx] = fgColor[0];
              rgb[idx + 1] = fgColor[1];
              rgb[idx + 2] = fgColor[2];
            }
          }
        }
      }
    }
  }
}

function runCompareGroups(packs) {
  const results = [];
  for (const pack of packs) {
    const pairMetrics = [];
    for (const pair of pack.pairs) {
      try {
        const a = renderFaceCropRgba(pair.a, 48, 48, 1.35);
        const b = renderFaceCropRgba(pair.b, 48, 48, 1.35);
        const m = compareFaceCrops(a, b);
        pairMetrics.push({
          diffIndex: pair.diffIndex,
          gA: pair.gA,
          gB: pair.gB,
          spriteA: pair.spriteA,
          spriteB: pair.spriteB,
          ...m,
        });
      } catch (err) {
        pairMetrics.push({
          diffIndex: pair.diffIndex,
          gA: pair.gA,
          gB: pair.gB,
          spriteA: pair.spriteA,
          spriteB: pair.spriteB,
          error: String(err.message || err),
        });
      }
    }
    const valid = pairMetrics.filter((p) => typeof p.rgbNcc === 'number');
    const nccs = valid.map((p) => p.rgbNcc);
    const maes = valid.map((p) => p.rgbMae);
    const exactCount = valid.filter((p) => p.rgbNcc >= 0.99 && p.rgbMae <= 0.015).length;
    const nearCount = valid.filter((p) => !(p.rgbNcc >= 0.99 && p.rgbMae <= 0.015) && p.rgbNcc >= 0.95).length;
    const divergentCount = valid.filter((p) => p.rgbNcc < 0.95).length;
    const worst = valid.length > 0 ? valid.reduce((acc, cur) => (cur.rgbNcc < acc.rgbNcc ? cur : acc)) : null;
    results.push({
      packId: pack.packId,
      canonicalName: pack.canonicalName,
      frequency: pack.frequency,
      groups: pack.groups,
      pairCount: valid.length,
      meanRgbNcc: valid.length ? Number((nccs.reduce((s, v) => s + v, 0) / valid.length).toFixed(5)) : null,
      minRgbNcc: valid.length ? Math.min(...nccs) : null,
      meanRgbMae: valid.length ? Number((maes.reduce((s, v) => s + v, 0) / valid.length).toFixed(5)) : null,
      maxRgbMae: valid.length ? Math.max(...maes) : null,
      exactCount,
      nearCount,
      divergentCount,
      worstPair: worst,
      pairs: pairMetrics,
    });
  }
  return { results };
}

function runComposeFaces(sheets) {
  const written = [];
  for (const sheet of sheets) {
    const { outPath, cols, rows, cellSize = 280, cells } = sheet;
    const W = cols * cellSize;
    const H = rows * cellSize;
    const rgb = new Uint8Array(W * H * 3);
    // dark checkerboard background
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const light = (((x >> 4) + (y >> 4)) & 1) === 0;
        const c = light ? 64 : 44;
        const idx = (y * W + x) * 3;
        rgb[idx] = c;
        rgb[idx + 1] = c + 4;
        rgb[idx + 2] = c + 10;
      }
    }

    for (let i = 0; i < cells.length; i += 1) {
      const cell = cells[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x0 = col * cellSize;
      const y0 = row * cellSize;
      const crop = renderFaceCropRgba(cell, cellSize, cellSize, cell.cropScale ?? 1.65);
      for (let dy = 0; dy < cellSize; dy += 1) {
        for (let dx = 0; dx < cellSize; dx += 1) {
          const co = (dy * cellSize + dx) * 4;
          const a = crop[co + 3] / 255;
          const doff = ((y0 + dy) * W + (x0 + dx)) * 3;
          rgb[doff] = Math.round(crop[co] * a + rgb[doff] * (1 - a));
          rgb[doff + 1] = Math.round(crop[co + 1] * a + rgb[doff + 1] * (1 - a));
          rgb[doff + 2] = Math.round(crop[co + 2] * a + rgb[doff + 2] * (1 - a));
        }
      }
      // cell border
      const bCol =
        cell.border === 'red'
          ? [238, 72, 72]
          : cell.border === 'cyan'
            ? [64, 214, 248]
            : [26, 30, 42];
      const bThick = cell.border === 'red' || cell.border === 'cyan' ? 4 : 1;
      for (let t = 0; t < bThick; t += 1) {
        for (let dx = 0; dx < cellSize; dx += 1) {
          const topOff = ((y0 + t) * W + (x0 + dx)) * 3;
          const botOff = ((y0 + cellSize - 1 - t) * W + (x0 + dx)) * 3;
          rgb[topOff] = bCol[0]; rgb[topOff + 1] = bCol[1]; rgb[topOff + 2] = bCol[2];
          rgb[botOff] = bCol[0]; rgb[botOff + 1] = bCol[1]; rgb[botOff + 2] = bCol[2];
        }
        for (let dy = 0; dy < cellSize; dy += 1) {
          const leftOff = ((y0 + dy) * W + (x0 + t)) * 3;
          const rightOff = ((y0 + dy) * W + (x0 + cellSize - 1 - t)) * 3;
          rgb[leftOff] = bCol[0]; rgb[leftOff + 1] = bCol[1]; rgb[leftOff + 2] = bCol[2];
          rgb[rightOff] = bCol[0]; rgb[rightOff + 1] = bCol[1]; rgb[rightOff + 2] = bCol[2];
        }
      }
      const badgeText = cell.label || `#${i + 1}`;
      const badgeFg =
        cell.border === 'red'
          ? [255, 110, 110]
          : cell.border === 'cyan'
            ? [102, 236, 255]
            : [255, 224, 96];
      drawBadge(rgb, W, H, x0 + 4, y0 + 4, badgeText, badgeFg);
    }
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, encodeRgbPng(W, H, rgb));
    written.push({ outPath, width: W, height: H, count: cells.length });
  }
  return { written };
}

function fillRect(rgb, W, H, x0, y0, rw, rh, col) {
  const x1 = Math.min(W, x0 + rw);
  const y1 = Math.min(H, y0 + rh);
  for (let y = Math.max(0, y0); y < y1; y += 1) {
    for (let x = Math.max(0, x0); x < x1; x += 1) {
      const idx = (y * W + x) * 3;
      rgb[idx] = col[0];
      rgb[idx + 1] = col[1];
      rgb[idx + 2] = col[2];
    }
  }
}

function blitFaceCrop(rgb, W, H, x0, y0, size, crop, borderCol, borderThick) {
  for (let dy = 0; dy < size; dy += 1) {
    for (let dx = 0; dx < size; dx += 1) {
      const px = x0 + dx;
      const py = y0 + dy;
      const light = (((px >> 4) + (py >> 4)) & 1) === 0;
      const bg = light ? 64 : 44;
      const co = (dy * size + dx) * 4;
      const a = crop[co + 3] / 255;
      const doff = (py * W + px) * 3;
      rgb[doff] = Math.round(crop[co] * a + bg * (1 - a));
      rgb[doff + 1] = Math.round(crop[co + 1] * a + (bg + 4) * (1 - a));
      rgb[doff + 2] = Math.round(crop[co + 2] * a + (bg + 10) * (1 - a));
    }
  }
  for (let t = 0; t < borderThick; t += 1) {
    for (let dx = 0; dx < size; dx += 1) {
      const topOff = ((y0 + t) * W + (x0 + dx)) * 3;
      const botOff = ((y0 + size - 1 - t) * W + (x0 + dx)) * 3;
      rgb[topOff] = borderCol[0]; rgb[topOff + 1] = borderCol[1]; rgb[topOff + 2] = borderCol[2];
      rgb[botOff] = borderCol[0]; rgb[botOff + 1] = borderCol[1]; rgb[botOff + 2] = borderCol[2];
    }
    for (let dy = 0; dy < size; dy += 1) {
      const leftOff = ((y0 + dy) * W + (x0 + t)) * 3;
      const rightOff = ((y0 + dy) * W + (x0 + size - 1 - t)) * 3;
      rgb[leftOff] = borderCol[0]; rgb[leftOff + 1] = borderCol[1]; rgb[leftOff + 2] = borderCol[2];
      rgb[rightOff] = borderCol[0]; rgb[rightOff + 1] = borderCol[1]; rgb[rightOff + 2] = borderCol[2];
    }
  }
}

function runComposeDiffCompare(pages) {
  const written = [];
  for (const page of pages) {
    const {
      outPath,
      cols = 3,
      cellSize = 220,
      headerH = 54,
      gap = 10,
      title = '',
      cards = [],
    } = page;
    const rows = Math.max(1, Math.ceil(cards.length / cols));
    const cardW = cellSize * 2;
    const cardH = headerH + cellSize;
    const titleH = title ? 36 : 0;
    const W = cols * cardW + (cols + 1) * gap;
    const H = titleH + rows * cardH + (rows + 1) * gap;
    const rgb = new Uint8Array(W * H * 3);
    fillRect(rgb, W, H, 0, 0, W, H, [16, 20, 30]);
    if (title) {
      fillRect(rgb, W, H, 0, 0, W, titleH, [24, 30, 44]);
      drawText(rgb, W, H, 14, 11, title, [130, 226, 255], 2);
    }

    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = gap + col * (cardW + gap);
      const cy = titleH + gap + row * (cardH + gap);

      // Header bar
      fillRect(rgb, W, H, cx, cy, cardW, headerH, card.severe ? [54, 22, 30] : [26, 32, 46]);
      drawText(rgb, W, H, cx + 8, cy + 8, card.line1 || '', [235, 242, 255], 1);
      // Line 2 split into DS old (red/coral) -> Neon new (mint green)
      const oldTxt = card.oldText || '';
      const sepTxt = ' -> ';
      const newTxt = card.newText || '';
      const scale2 = 1;
      const charW2 = 6 * scale2;
      drawText(rgb, W, H, cx + 8, cy + 23, oldTxt, [255, 130, 130], scale2);
      const xSep = cx + 8 + oldTxt.length * charW2;
      drawText(rgb, W, H, xSep, cy + 23, sepTxt, [220, 225, 240], scale2);
      const xNew = xSep + sepTxt.length * charW2;
      drawText(rgb, W, H, xNew, cy + 23, newTxt, [120, 245, 165], scale2);
      if (card.line3) {
        drawText(rgb, W, H, cx + 8, cy + 38, card.line3, [185, 198, 220], 1);
      }

      // Left: BASE face
      const baseCrop = renderFaceCropRgba(card.base, cellSize, cellSize, card.base.cropScale ?? 1.7);
      blitFaceCrop(rgb, W, H, cx, cy + headerH, cellSize, baseCrop, [64, 214, 248], 3);
      drawBadge(rgb, W, H, cx + 4, cy + headerH + 4, 'BASE', [102, 236, 255]);

      // Right: DIFF face
      const diffCrop = renderFaceCropRgba(card.diff, cellSize, cellSize, card.diff.cropScale ?? 1.7);
      const diffBorder = card.severe ? [242, 68, 82] : [245, 168, 66];
      blitFaceCrop(rgb, W, H, cx + cellSize, cy + headerH, cellSize, diffCrop, diffBorder, 3);
      drawBadge(rgb, W, H, cx + cellSize + 4, cy + headerH + 4, card.diffLabel || 'DIFF', diffBorder);
    }

    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, encodeRgbPng(W, H, rgb));
    written.push({ outPath, width: W, height: H, count: cards.length });
  }
  return { written };
}

/**
 * 提取紧贴 faceRect（无 faceRect 时取 cropBox 内缩 76% 人脸核心框）的 RGBA 图，用于三分区像素指纹。
 */
function computeFingerprintBox(baseImg, faceRect, explicitCropBox = null, warnTag = '') {
  const { width, height } = baseImg;
  if (Array.isArray(faceRect) && faceRect.length === 4) {
    if (isBoxOutOfBounds(faceRect, width, height)) {
      process.stderr.write(
        `[face-crop-warn] out-of-bounds fp faceRect=${JSON.stringify(faceRect)} for ${width}x${height}${warnTag ? ` (${warnTag})` : ''}, fallback to own head bbox\n`,
      );
      return computeFallbackHeadBox(baseImg);
    }
    const x0 = Math.max(0, Math.min(width - 1, Math.round(faceRect[0])));
    const y0 = Math.max(0, Math.min(height - 1, Math.round(faceRect[1])));
    const x1 = Math.max(x0 + 1, Math.min(width, Math.round(faceRect[2])));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.round(faceRect[3])));
    return [x0, y0, x1, y1];
  }
  if (Array.isArray(explicitCropBox) && explicitCropBox.length === 4) {
    if (isBoxOutOfBounds(explicitCropBox, width, height)) {
      process.stderr.write(
        `[face-crop-warn] out-of-bounds fp cropBox=${JSON.stringify(explicitCropBox)} for ${width}x${height}${warnTag ? ` (${warnTag})` : ''}, fallback to own head bbox\n`,
      );
      return computeFallbackHeadBox(baseImg);
    }
    const [bx0, by0, bx1, by1] = explicitCropBox;
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);
    const padX = Math.round(bw * 0.12);
    const padY = Math.round(bh * 0.12);
    const x0 = Math.max(0, Math.min(width - 1, Math.round(bx0 + padX)));
    const y0 = Math.max(0, Math.min(height - 1, Math.round(by0 + padY)));
    const x1 = Math.max(x0 + 1, Math.min(width, Math.round(bx1 - padX)));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.round(by1 - padY)));
    return [x0, y0, x1, y1];
  }
  return computeFallbackHeadBox(baseImg);
}

function renderTightFaceRgba(spec, outW = 96, outH = 96) {
  const isWhole = Boolean(spec.isWholeBody) || !spec.patchRgb;
  const imgPath = isWhole && spec.patchRgb ? spec.patchRgb : spec.baseRgb;
  const baseImg = loadRgbaCached(
    imgPath,
    isWhole && spec.patchRgb ? spec.patchAlpha : spec.baseAlpha,
  );
  const patchImg = !isWhole && spec.patchRgb ? loadRgbaCached(spec.patchRgb, spec.patchAlpha) : null;
  const faceRect = spec.faceRect;
  const warnTag = spec.label || path.basename(imgPath || '');
  const fpBox = computeFingerprintBox(baseImg, faceRect, spec.cropBox ?? null, warnTag);
  let out = sampleCompositeCropRgba(baseImg, patchImg, faceRect, fpBox, outW, outH);
  const opaqueRatio = computeOpaqueRatio(out);
  if (opaqueRatio < 0.05) {
    const fbBox = computeFallbackHeadBox(baseImg);
    process.stderr.write(
      `[face-crop-warn] empty tight crop (opaque=${(opaqueRatio * 100).toFixed(2)}% < 5%) box=${JSON.stringify(fpBox)} on ${baseImg.width}x${baseImg.height} (${warnTag}), fallback=${JSON.stringify(fbBox)}\n`,
    );
    out = sampleCompositeCropRgba(baseImg, patchImg, faceRect, fbBox, outW, outH);
  }
  return out;
}

function computeFaceFingerprint(baseRgba, diffRgba, W = 96, H = 96) {
  const { rgbNcc, rgbMae } = compareFaceCrops(baseRgba, diffRgba);
  const yUpperEnd = Math.round(H * 0.42);
  const yMidEnd = Math.round(H * 0.68);
  const yEyeStart = Math.round(H * 0.14);
  const yEyeEnd = Math.round(H * 0.44);
  const xEyeStart = Math.round(W * 0.12);
  const xEyeEnd = Math.round(W * 0.88);
  const yMouthStart = Math.round(H * 0.64);
  const yMouthEnd = Math.round(H * 0.94);
  const xMouthStart = Math.round(W * 0.22);
  const xMouthEnd = Math.round(W * 0.78);
  const yCheekStart = Math.round(H * 0.38);
  const yCheekEnd = Math.round(H * 0.68);
  const xLCheekStart = Math.round(W * 0.10);
  const xLCheekEnd = Math.round(W * 0.38);
  const xRCheekStart = Math.round(W * 0.62);
  const xRCheekEnd = Math.round(W * 0.90);

  let upperSum = 0;
  let upperN = 0;
  let midSum = 0;
  let midN = 0;
  let lowerSum = 0;
  let lowerN = 0;
  let eyeSum = 0;
  let eyeN = 0;
  let mouthSum = 0;
  let mouthN = 0;
  let blushSum = 0;
  let blushN = 0;

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const o = (y * W + x) * 4;
      const ba = baseRgba[o + 3] / 255;
      const da = diffRgba[o + 3] / 255;
      if (ba < 0.25 && da < 0.25) continue;
      const br = baseRgba[o] * ba;
      const bg = baseRgba[o + 1] * ba;
      const bb = baseRgba[o + 2] * ba;
      const dr = diffRgba[o] * da;
      const dg = diffRgba[o + 1] * da;
      const db = diffRgba[o + 2] * da;
      const diffL1 = (Math.abs(dr - br) + Math.abs(dg - bg) + Math.abs(db - bb)) / (3 * 255);

      if (y < yUpperEnd) {
        upperSum += diffL1;
        upperN += 1;
      } else if (y < yMidEnd) {
        midSum += diffL1;
        midN += 1;
      } else {
        lowerSum += diffL1;
        lowerN += 1;
      }

      if (y >= yEyeStart && y < yEyeEnd && x >= xEyeStart && x < xEyeEnd) {
        eyeSum += diffL1;
        eyeN += 1;
      }
      if (y >= yMouthStart && y < yMouthEnd && x >= xMouthStart && x < xMouthEnd) {
        mouthSum += diffL1;
        mouthN += 1;
      }
      if (
        y >= yCheekStart &&
        y < yCheekEnd &&
        ((x >= xLCheekStart && x < xLCheekEnd) || (x >= xRCheekStart && x < xRCheekEnd)) &&
        ba >= 0.5 &&
        da >= 0.5
      ) {
        // 脸颊红度增量 Δ(R - G)，单位 0..255 像素差，正值代表泛红/红晕增强
        const dRG = (diffRgba[o] - baseRgba[o]) - (diffRgba[o + 1] - baseRgba[o + 1]);
        blushSum += dRG;
        blushN += 1;
      }
    }
  }

  const upperEnergy = upperN > 0 ? upperSum / upperN : 0;
  const midEnergy = midN > 0 ? midSum / midN : 0;
  const lowerEnergy = lowerN > 0 ? lowerSum / lowerN : 0;
  const totalZone = upperEnergy + midEnergy + lowerEnergy;
  const upperRatio = totalZone > 1e-6 ? upperEnergy / totalZone : 0;
  const midRatio = totalZone > 1e-6 ? midEnergy / totalZone : 0;
  const lowerRatio = totalZone > 1e-6 ? lowerEnergy / totalZone : 0;
  const eyeEnergy = eyeN > 0 ? eyeSum / eyeN : 0;
  const mouthEnergy = mouthN > 0 ? mouthSum / mouthN : 0;
  const deltaBlush = blushN > 0 ? blushSum / blushN : 0;
  const isNearZeroDiff = rgbNcc > 0.999;

  let dominantZone = 'mixed';
  if (isNearZeroDiff || totalZone < 0.004) {
    dominantZone = 'none';
  } else if (upperRatio >= 0.45 && upperRatio >= midRatio && upperRatio >= lowerRatio) {
    dominantZone = 'upper';
  } else if (midRatio >= 0.45 && midRatio >= upperRatio && midRatio >= lowerRatio) {
    dominantZone = 'mid';
  } else if (lowerRatio >= 0.45 && lowerRatio >= upperRatio && lowerRatio >= midRatio) {
    dominantZone = 'lower';
  }

  const physicalFlags = [];
  if (isNearZeroDiff) physicalFlags.push('near_zero_diff');
  if (!isNearZeroDiff && lowerRatio >= 0.48 && eyeEnergy < 0.012 && mouthEnergy >= 0.01) {
    physicalFlags.push('mouth_only_change');
  }
  if (!isNearZeroDiff && eyeEnergy >= 0.03) {
    physicalFlags.push('strong_eye_change');
  }
  if (deltaBlush >= 3.0) {
    physicalFlags.push('cheek_blush_increase');
  } else if (deltaBlush <= -3.0) {
    physicalFlags.push('cheek_blush_decrease');
  }

  return {
    rgbNcc,
    rgbMae,
    isNearZeroDiff,
    upperEnergy: Number(upperEnergy.toFixed(5)),
    midEnergy: Number(midEnergy.toFixed(5)),
    lowerEnergy: Number(lowerEnergy.toFixed(5)),
    upperRatio: Number(upperRatio.toFixed(3)),
    midRatio: Number(midRatio.toFixed(3)),
    lowerRatio: Number(lowerRatio.toFixed(3)),
    eyeEnergy: Number(eyeEnergy.toFixed(5)),
    mouthEnergy: Number(mouthEnergy.toFixed(5)),
    deltaBlush: Number(deltaBlush.toFixed(2)),
    dominantZone,
    physicalFlags,
  };
}

function runFingerprintFaces(items) {
  const results = [];
  for (const item of items) {
    try {
      const baseRgba = renderTightFaceRgba(item.base, 96, 96);
      const diffRgba = renderTightFaceRgba(item.diff, 96, 96);
      const fp = computeFaceFingerprint(baseRgba, diffRgba, 96, 96);
      results.push({ id: item.id, ...fp });
    } catch (err) {
      results.push({ id: item.id, error: String(err.message || err) });
    }
  }
  return { results };
}

function runComposeClusterWall(pages) {
  const written = [];
  for (const page of pages) {
    const {
      outPath,
      title = '',
      cols = 8,
      tileSize = 156,
      captionH = 30,
      gap = 8,
      secHeaderH = 26,
      sections = [],
    } = page;
    const titleH = title ? 36 : 0;
    const W = cols * tileSize + (cols + 1) * gap;
    let H = titleH + gap;
    for (const sec of sections) {
      const tiles = sec.tiles || [];
      const rows = Math.max(1, Math.ceil(tiles.length / cols));
      H += secHeaderH + gap + rows * (tileSize + captionH + gap) + gap;
    }
    H = Math.max(H, titleH + 64);

    const rgb = new Uint8Array(W * H * 3);
    fillRect(rgb, W, H, 0, 0, W, H, [15, 19, 28]);
    if (title) {
      fillRect(rgb, W, H, 0, 0, W, titleH, [24, 30, 44]);
      drawText(rgb, W, H, 12, 11, title, [130, 226, 255], 2);
    }

    let curY = titleH + gap;
    let totalTiles = 0;
    for (const sec of sections) {
      const accent = Array.isArray(sec.accentColor) ? sec.accentColor : [110, 210, 255];
      fillRect(rgb, W, H, gap, curY, W - gap * 2, secHeaderH, [26, 33, 48]);
      fillRect(rgb, W, H, gap, curY, 6, secHeaderH, accent);
      drawText(rgb, W, H, gap + 14, curY + 6, sec.header || '', accent, 2);
      curY += secHeaderH + gap;

      const tiles = sec.tiles || [];
      const rows = Math.max(1, Math.ceil(tiles.length / cols));
      for (let i = 0; i < tiles.length; i += 1) {
        const tile = tiles[i];
        const col = i % cols;
        const row = Math.floor(i / cols);
        const tx = gap + col * (tileSize + gap);
        const ty = curY + row * (tileSize + captionH + gap);
        const crop = renderFaceCropRgba(tile.spec, tileSize, tileSize, tile.spec.cropScale ?? 1.7);
        const borderCol = Array.isArray(tile.borderColor) ? tile.borderColor : [44, 52, 70];
        const borderThick = tile.highlight ? 3 : 1;
        blitFaceCrop(rgb, W, H, tx, ty, tileSize, crop, borderCol, borderThick);
        fillRect(rgb, W, H, tx, ty + tileSize, tileSize, captionH, tile.highlight ? [52, 24, 30] : [22, 27, 39]);
        if (tile.line1) {
          drawText(rgb, W, H, tx + 4, ty + tileSize + 5, tile.line1, [230, 238, 252], 1);
        }
        if (tile.line2) {
          drawText(
            rgb,
            W,
            H,
            tx + 4,
            ty + tileSize + 17,
            tile.line2,
            tile.highlight ? [255, 145, 130] : [162, 184, 214],
            1,
          );
        }
        totalTiles += 1;
      }
      curY += rows * (tileSize + captionH + gap) + gap;
    }

    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, encodeRgbPng(W, H, rgb));
    written.push({ outPath, width: W, height: H, count: totalTiles });
  }
  return { written };
}

function runDetectDiffCropBoxes(groups) {
  const results = [];
  for (const g of groups) {
    try {
      const base = loadRgbaCached(g.baseRgb, g.baseAlpha || null);
      const { width, height, rgba } = base;
      // 1) 主体非透明 bbox
      let sx0 = width;
      let sy0 = height;
      let sx1 = -1;
      let sy1 = -1;
      for (let y = 0; y < height; y += 2) {
        const ro = y * width * 4;
        for (let x = 0; x < width; x += 2) {
          if (rgba[ro + x * 4 + 3] > 64) {
            if (x < sx0) sx0 = x;
            if (x > sx1) sx1 = x;
            if (y < sy0) sy0 = y;
            if (y > sy1) sy1 = y;
          }
        }
      }
      if (sx1 <= sx0 || sy1 <= sy0) {
        results.push({ key: g.key, box: [0, 0, width, height], source: 'fullImage', changedPixels: 0 });
        continue;
      }
      const sw = sx1 - sx0;
      const sh = sy1 - sy0;
      const roiX0 = Math.max(0, sx0);
      const roiX1 = Math.min(width, sx1 + 1);
      const roiY0 = Math.max(0, sy0);
      const roiY1 = Math.min(height, Math.round(sy0 + sh * 0.48));
      const roiW = Math.max(1, roiX1 - roiX0);
      const roiH = Math.max(1, roiY1 - roiY0);

      // 2) 累积所有同尺寸整图差分在头部 ROI 内的最大像素差
      const maxDiff = new Uint8Array(roiW * roiH);
      for (const d of g.diffs || []) {
        const img = loadRgbaCached(d.rgb, d.alpha || null);
        if (img.width !== width || img.height !== height) continue;
        const dr = img.rgba;
        for (let y = roiY0; y < roiY1; y += 1) {
          const rowOff = y * width * 4;
          const mOff = (y - roiY0) * roiW;
          for (let x = roiX0; x < roiX1; x += 1) {
            const p = rowOff + x * 4;
            const ba = rgba[p + 3];
            const da = dr[p + 3];
            if (ba < 32 && da < 32) continue;
            const dMax = Math.max(
              Math.abs(rgba[p] - dr[p]),
              Math.abs(rgba[p + 1] - dr[p + 1]),
              Math.abs(rgba[p + 2] - dr[p + 2]),
              Math.abs(ba - da),
            );
            const idx = mOff + (x - roiX0);
            if (dMax > maxDiff[idx]) maxDiff[idx] = dMax;
          }
        }
      }

      // 3) 分层阈值 + 3x3 孤立噪点过滤求稳健 diffUnion bbox
      let chosenBox = null;
      let chosenSource = 'headFallback';
      let chosenChanged = 0;
      for (const thr of [28, 14]) {
        let bx0 = roiW;
        let by0 = roiH;
        let bx1 = -1;
        let by1 = -1;
        let count = 0;
        for (let y = 1; y < roiH - 1; y += 1) {
          const r0 = (y - 1) * roiW;
          const r1 = y * roiW;
          const r2 = (y + 1) * roiW;
          for (let x = 1; x < roiW - 1; x += 1) {
            if (maxDiff[r1 + x] < thr) continue;
            let nbr = 0;
            if (maxDiff[r0 + x] >= thr) nbr += 1;
            if (maxDiff[r2 + x] >= thr) nbr += 1;
            if (maxDiff[r1 + x - 1] >= thr) nbr += 1;
            if (maxDiff[r1 + x + 1] >= thr) nbr += 1;
            if (nbr < 2) continue;
            count += 1;
            if (x < bx0) bx0 = x;
            if (x > bx1) bx1 = x;
            if (y < by0) by0 = y;
            if (y > by1) by1 = y;
          }
        }
        if (count >= 24 && bx1 > bx0 && by1 > by0) {
          const dw = bx1 - bx0 + 1;
          const dh = by1 - by0 + 1;
          if (dw <= Math.min(width, height) * 0.48 && dh <= Math.min(width, height) * 0.48) {
            const side = Math.min(
              Math.min(width, height),
              Math.max(160, Math.min(360, Math.round(Math.max(dw, dh) * 1.65))),
            );
            const cx = roiX0 + (bx0 + bx1) / 2;
            const cy = roiY0 + (by0 + by1) / 2;
            const x0 = Math.max(0, Math.min(width - side, Math.round(cx - side / 2)));
            const y0 = Math.max(0, Math.min(height - side, Math.round(cy - side / 2)));
            chosenBox = [x0, y0, x0 + side, y0 + side];
            chosenSource = 'diffUnion';
            chosenChanged = count;
            break;
          }
        }
      }

      if (!chosenBox) {
        const side = Math.min(Math.min(width, height), Math.max(180, Math.min(360, Math.round(Math.min(sw, sh) * 0.36))));
        const cx = (sx0 + sx1) / 2;
        const cy = sy0 + sh * 0.2;
        const x0 = Math.max(0, Math.min(width - side, Math.round(cx - side / 2)));
        const y0 = Math.max(0, Math.min(height - side, Math.round(cy - side / 2)));
        chosenBox = [x0, y0, x0 + side, y0 + side];
      }
      results.push({ key: g.key, box: chosenBox, source: chosenSource, changedPixels: chosenChanged });
    } catch (err) {
      results.push({ key: g.key, error: String(err.message || err) });
    }
  }
  return { results };
}

const input = JSON.parse(readFileSync(0, 'utf8'));
let output;
if (input.mode === 'compare_groups') {
  output = runCompareGroups(input.packs || []);
} else if (input.mode === 'compose_faces') {
  output = runComposeFaces(input.sheets || []);
} else if (input.mode === 'compose_diff_compare') {
  output = runComposeDiffCompare(input.pages || []);
} else if (input.mode === 'fingerprint_faces') {
  output = runFingerprintFaces(input.items || []);
} else if (input.mode === 'compose_cluster_wall') {
  output = runComposeClusterWall(input.pages || []);
} else if (input.mode === 'detect_diff_crop_boxes') {
  output = runDetectDiffCropBoxes(input.groups || []);
} else {
  throw new Error(`unknown mode: ${input.mode}`);
}
process.stdout.write(JSON.stringify(output));
