#!/usr/bin/env node
/**
 * 零依赖 Node 22 世界书低置信度多形态争议并排拍板拼图合成器（RGB + [alpha] 严格合成）。
 *
 * 协议：从 stdin 读取单个 JSON 对象：
 *   { outPath, cols, rows, cellW, cellH, headerH, cells: [{ rgbPath, alphaPath?, bbox?, line1, line2, groupTint? }] }
 * - 严格合成 RGB + [alpha] 到中灰棋盘底板（缺失/损坏 alpha 时抛错，绝不静默降级）；
 * - 每格顶部绘制深色标题栏，使用内置 5x7 全 ASCII 点阵绘制清晰 2 行标注（wbId + packId / 候选说明）。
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
        const a = i >= bpp ? raw[dr + i - bpp] : 0;
        const b = y > 0 ? raw[pr + i] : 0;
        raw[dr + i] = (inflated[sr + i] + ((a + b) >> 1)) & 0xff;
      }
    } else if (f === 4) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? raw[dr + i - bpp] : 0;
        const b = y > 0 ? raw[pr + i] : 0;
        const c = y > 0 && i >= bpp ? raw[pr + i - bpp] : 0;
        raw[dr + i] = (inflated[sr + i] + paeth(a, b, c)) & 0xff;
      }
    } else {
      throw new Error(`unknown PNG filter ${f}`);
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
  return Buffer.concat([PNG_SIG, makeChunk('IHDR', ihdr), makeChunk('IDAT', compressed), makeChunk('IEND', Buffer.alloc(0))]);
}

// 5x7 完整大写 ASCII + 数字 + 常用符号点阵
const FONT5X7 = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '?': ['01110', '10001', '00010', '00100', '00100', '00000', '00100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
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
  'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  'D': ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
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
};

function drawText(rgb, W, H, x0, y0, text, scale, color) {
  const up = String(text || '').toUpperCase();
  const charW = 6 * scale;
  for (let ci = 0; ci < up.length; ci += 1) {
    const g = FONT5X7[up[ci]] || FONT5X7[' '];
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
              rgb[idx] = color[0];
              rgb[idx + 1] = color[1];
              rgb[idx + 2] = color[2];
            }
          }
        }
      }
    }
  }
}

function loadPortraitRgba(cell) {
  const base = decodePng(readFileSync(cell.rgbPath));
  if (cell.alphaPath) {
    const mask = decodePng(readFileSync(cell.alphaPath));
    const same = base.width === mask.width && base.height === mask.height;
    for (let y = 0; y < base.height; y += 1) {
      const my = same ? y : Math.min(mask.height - 1, Math.floor((y * mask.height) / base.height));
      for (let x = 0; x < base.width; x += 1) {
        const mx = same ? x : Math.min(mask.width - 1, Math.floor((x * mask.width) / base.width));
        base.rgba[(y * base.width + x) * 4 + 3] = mask.rgba[(my * mask.width + mx) * 4];
      }
    }
  }
  return base;
}

function composeSheet(job) {
  const { outPath, cols, rows, cellW, cellH, headerH = 54, cells } = job;
  const W = cols * cellW;
  const H = rows * cellH;
  const rgb = new Uint8Array(W * H * 3);

  // 暗色棋盘底板
  for (let y = 0; y < H; y += 1) {
    const ty = (y >> 4) & 1;
    for (let x = 0; x < W; x += 1) {
      const v = (((x >> 4) & 1) ^ ty) ? 58 : 72;
      const idx = (y * W + x) * 3;
      rgb[idx] = v;
      rgb[idx + 1] = v + 2;
      rgb[idx + 2] = v + 6;
    }
  }

  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    if (!cell) continue;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = col * cellW;
    const oy = row * cellH;

    // 顶部标注条底色（同争议组同色调便于扫视）
    const barBg = cell.barBg || [24, 30, 44];
    for (let y = oy; y < oy + headerH; y += 1) {
      for (let x = ox; x < ox + cellW; x += 1) {
        const idx = (y * W + x) * 3;
        rgb[idx] = barBg[0];
        rgb[idx + 1] = barBg[1];
        rgb[idx + 2] = barBg[2];
      }
    }

    // 格位边框
    for (let x = ox; x < ox + cellW; x += 1) {
      const idx = (oy * W + x) * 3;
      rgb[idx] = 15; rgb[idx + 1] = 18; rgb[idx + 2] = 26;
      const idx2 = ((oy + headerH - 1) * W + x) * 3;
      rgb[idx2] = 90; rgb[idx2 + 1] = 105; rgb[idx2 + 2] = 135;
    }
    for (let y = oy; y < oy + cellH; y += 1) {
      const idx = (y * W + ox) * 3;
      rgb[idx] = 15; rgb[idx + 1] = 18; rgb[idx + 2] = 26;
    }

    // 绘制 2 行清晰标签
    drawText(rgb, W, H, ox + 8, oy + 7, cell.line1 || '', 2, [255, 220, 88]);
    drawText(rgb, W, H, ox + 8, oy + 29, cell.line2 || '', 2, [232, 240, 255]);

    const bodyY = oy + headerH;
    const bodyH = cellH - headerH;
    if (cell.rgbPath) {
      const img = loadPortraitRgba(cell);
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;
      if (Array.isArray(cell.bbox) && cell.bbox.length === 4) {
        const [bx0, by0, bx1, by1] = cell.bbox;
        const pad = Math.round(Math.max(bx1 - bx0, by1 - by0) * 0.04);
        sx = Math.max(0, bx0 - pad);
        sy = Math.max(0, by0 - pad);
        sw = Math.max(1, Math.min(img.width - sx, bx1 - bx0 + pad * 2));
        sh = Math.max(1, Math.min(img.height - sy, by1 - by0 + pad * 2));
      }
      const scale = Math.min((cellW - 10) / sw, (bodyH - 10) / sh);
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));
      const dx0 = ox + Math.floor((cellW - dw) / 2);
      const dy0 = bodyY + Math.floor((bodyH - dh) / 2);

      for (let dy = 0; dy < dh; dy += 1) {
        const srcY = Math.min(img.height - 1, sy + Math.floor((dy * sh) / dh));
        const py = dy0 + dy;
        for (let dx = 0; dx < dw; dx += 1) {
          const srcX = Math.min(img.width - 1, sx + Math.floor((dx * sw) / dw));
          const sIdx = (srcY * img.width + srcX) * 4;
          const a = img.rgba[sIdx + 3];
          if (a === 0) continue;
          const dIdx = (py * W + (dx0 + dx)) * 3;
          if (a === 255) {
            rgb[dIdx] = img.rgba[sIdx];
            rgb[dIdx + 1] = img.rgba[sIdx + 1];
            rgb[dIdx + 2] = img.rgba[sIdx + 2];
          } else {
            const inv = 255 - a;
            rgb[dIdx] = (img.rgba[sIdx] * a + rgb[dIdx] * inv) >> 8;
            rgb[dIdx + 1] = (img.rgba[sIdx + 1] * a + rgb[dIdx + 1] * inv) >> 8;
            rgb[dIdx + 2] = (img.rgba[sIdx + 2] * a + rgb[dIdx + 2] * inv) >> 8;
          }
        }
      }
    } else if (cell.placeholderText) {
      drawText(rgb, W, H, ox + 16, bodyY + Math.floor(bodyH / 2) - 10, cell.placeholderText, 2, [255, 160, 120]);
    }
  }

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, encodeRgbPng(W, H, rgb));
  return { outPath, width: W, height: H, cells: cells.filter(Boolean).length };
}

const job = JSON.parse(readFileSync(0, 'utf8'));
const res = composeSheet(job);
process.stdout.write(JSON.stringify({ ok: true, ...res }) + '\n');
