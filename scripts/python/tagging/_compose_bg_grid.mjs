#!/usr/bin/env node
/**
 * 零依赖纯 Node.js（node:zlib）3×2 背景拼图合成器。
 * 输入 JSON 任务清单：[{ outPng, cells: [{ path, index }] }]（每页 1..6 格）。
 * 每格等比缩放到 512×288（总画布 1536×576），并在左上角绘制高对比度黑底黄字编号 #1..#6。
 * 纯只读素材、只写指定 outPng；不依赖任何第三方 npm 包。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePngToRgb(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('Invalid PNG signature');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette = null;
  const idats = [];

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8) throw new Error(`Unsupported bitDepth=${bitDepth}`);
  const bpp = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!bpp) throw new Error(`Unsupported colorType=${colorType}`);

  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * bpp;
  const unfiltered = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = (y - 1) * stride;
    if (filter === 0) {
      unfiltered.set(raw.subarray(src, src + stride), dst);
    } else if (filter === 1) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? unfiltered[dst + i - bpp] : 0;
        unfiltered[dst + i] = (raw[src + i] + left) & 0xff;
      }
    } else if (filter === 2) {
      for (let i = 0; i < stride; i += 1) {
        const up = y > 0 ? unfiltered[prev + i] : 0;
        unfiltered[dst + i] = (raw[src + i] + up) & 0xff;
      }
    } else if (filter === 3) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? unfiltered[dst + i - bpp] : 0;
        const up = y > 0 ? unfiltered[prev + i] : 0;
        unfiltered[dst + i] = (raw[src + i] + ((left + up) >>> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? unfiltered[dst + i - bpp] : 0;
        const up = y > 0 ? unfiltered[prev + i] : 0;
        const upLeft = y > 0 && i >= bpp ? unfiltered[prev + i - bpp] : 0;
        unfiltered[dst + i] = (raw[src + i] + paeth(left, up, upLeft)) & 0xff;
      }
    } else {
      throw new Error(`Invalid filter=${filter}`);
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  if (colorType === 2) {
    rgb.set(unfiltered);
  } else if (colorType === 6) {
    for (let p = 0, q = 0; p < unfiltered.length; p += 4, q += 3) {
      rgb[q] = unfiltered[p];
      rgb[q + 1] = unfiltered[p + 1];
      rgb[q + 2] = unfiltered[p + 2];
    }
  } else if (colorType === 0 || colorType === 4) {
    for (let p = 0, q = 0; p < unfiltered.length; p += bpp, q += 3) {
      const g = unfiltered[p];
      rgb[q] = g;
      rgb[q + 1] = g;
      rgb[q + 2] = g;
    }
  } else if (colorType === 3 && palette) {
    for (let p = 0, q = 0; p < unfiltered.length; p += 1, q += 3) {
      const idx = unfiltered[p] * 3;
      rgb[q] = palette[idx];
      rgb[q + 1] = palette[idx + 1];
      rgb[q + 2] = palette[idx + 2];
    }
  }
  return { width, height, rgb };
}

function makeChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crcBuf]);
}

function encodeRgbPng(width, height, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 2; // RGB
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// 极简 5x7 像素位图字模（用于绘制高对比角标 #1..#6）
const GLYPHS = {
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
};

function drawRect(rgb, W, x0, y0, w, h, r, g, b) {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const i = (y * W + x) * 3;
      rgb[i] = r;
      rgb[i + 1] = g;
      rgb[i + 2] = b;
    }
  }
}

function drawBadge(rgb, W, ox, oy, num) {
  const text = `#${num}`;
  const scale = 3;
  const bw = text.length * 6 * scale + 12;
  const bh = 7 * scale + 12;
  drawRect(rgb, W, ox + 6, oy + 6, bw, bh, 12, 16, 24);
  for (let ci = 0; ci < text.length; ci += 1) {
    const g = GLYPHS[text[ci]];
    if (!g) continue;
    const gx = ox + 12 + ci * 6 * scale;
    const gy = oy + 12;
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (g[r][c] === '1') {
          drawRect(rgb, W, gx + c * scale, gy + r * scale, scale, scale, 255, 207, 40);
        }
      }
    }
  }
}

function composeGrid(task) {
  const COLS = 3;
  const ROWS = 2;
  const CW = 512;
  const CH = 288;
  const W = COLS * CW;
  const H = ROWS * CH;
  const canvas = new Uint8Array(W * H * 3);
  canvas.fill(18);

  for (let i = 0; i < task.cells.length && i < 6; i += 1) {
    const cell = task.cells[i];
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const ox = col * CW;
    const oy = row * CH;
    const src = decodePngToRgb(readFileSync(cell.path));
    // 双线性/近邻高质量快速采样（等比铺满 cell）
    const rx = src.width / CW;
    const ry = src.height / CH;
    for (let y = 0; y < CH; y += 1) {
      const sy = Math.min(src.height - 1, Math.floor((y + 0.5) * ry));
      const syOff = sy * src.width;
      const dyOff = (oy + y) * W + ox;
      for (let x = 0; x < CW; x += 1) {
        const sx = Math.min(src.width - 1, Math.floor((x + 0.5) * rx));
        const si = (syOff + sx) * 3;
        const di = (dyOff + x) * 3;
        canvas[di] = src.rgb[si];
        canvas[di + 1] = src.rgb[si + 1];
        canvas[di + 2] = src.rgb[si + 2];
      }
    }
    // 2px 边框分隔
    drawRect(canvas, W, ox, oy, CW, 2, 46, 56, 72);
    drawRect(canvas, W, ox, oy, 2, CH, 46, 56, 72);
    drawBadge(canvas, W, ox, oy, cell.index ?? i + 1);
  }

  mkdirSync(path.dirname(task.outPng), { recursive: true });
  writeFileSync(task.outPng, encodeRgbPng(W, H, canvas));
}

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('Usage: node _compose_bg_grid.mjs <tasks.json>');
  process.exit(1);
}
const tasks = JSON.parse(readFileSync(manifestPath, 'utf8'));
for (const task of tasks) {
  composeGrid(task);
}
console.log(`[bg-grid] composed ${tasks.length} pages`);
