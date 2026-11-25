/**
 * 纯 Node（node:zlib）8-bit PNG RGB + [alpha] 灰度蒙版实时合成器。
 * 仅用于本地预览服务的只读资产代理层，不落盘、不污染 src/ui 生产代码。
 *
 * 支持非交错 8-bit PNG：
 * - colorType 0（灰度，1 通道）
 * - colorType 2（RGB，3 通道）
 * - colorType 4（灰度 + Alpha，2 通道）
 * - colorType 6（RGBA，4 通道）
 * 不支持的格式（如 colorType=3 调色板、非 8-bit、交错 PNG）直接抛明确错误。
 */

import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function bytesPerPixel(colorType) {
  switch (colorType) {
    case 0:
      return 1;
    case 2:
      return 3;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      throw new Error(`不支持的 PNG colorType=${colorType}（仅支持 0/2/4/6，拒绝调色板等格式）`);
  }
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  if (pb <= pc) {
    return b;
  }
  return c;
}

function unfilterScanlines(raw, width, height, bpp) {
  const stride = width * bpp;
  const expected = (stride + 1) * height;
  if (raw.length < expected) {
    throw new Error(`PNG IDAT 解压长度不足：实际 ${raw.length}，期望至少 ${expected}`);
  }
  const output = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    if (filter === 0) {
      output.set(raw.subarray(srcRow, srcRow + stride), dstRow);
    } else if (filter === 1) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? output[dstRow + i - bpp] : 0;
        output[dstRow + i] = (raw[srcRow + i] + left) & 0xff;
      }
    } else if (filter === 2) {
      for (let i = 0; i < stride; i += 1) {
        const up = y > 0 ? output[prevRow + i] : 0;
        output[dstRow + i] = (raw[srcRow + i] + up) & 0xff;
      }
    } else if (filter === 3) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? output[dstRow + i - bpp] : 0;
        const up = y > 0 ? output[prevRow + i] : 0;
        output[dstRow + i] = (raw[srcRow + i] + ((left + up) >>> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? output[dstRow + i - bpp] : 0;
        const up = y > 0 ? output[prevRow + i] : 0;
        const upLeft = y > 0 && i >= bpp ? output[prevRow + i - bpp] : 0;
        output[dstRow + i] = (raw[srcRow + i] + paethPredictor(left, up, upLeft)) & 0xff;
      }
    } else {
      throw new Error(`非法 PNG 行滤波类型：${filter}`);
    }
  }
  return output;
}

/**
 * 解码 8-bit 非交错 PNG，返回 `{ width, height, colorType, bpp, data }`。
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) {
    throw new Error('PNG 数据长度非法');
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG 文件头签名不匹配');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  const idatChunks = [];

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`PNG chunk ${type} 越界截断`);
    }

    if (type === 'IHDR') {
      if (length !== 13) {
        throw new Error(`PNG IHDR 长度非法：${length}`);
      }
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      const compression = buffer[dataStart + 10];
      const filterMethod = buffer[dataStart + 11];
      interlace = buffer[dataStart + 12];
      if (compression !== 0 || filterMethod !== 0) {
        throw new Error(`不支持的 PNG 压缩/滤波方法：${compression}/${filterMethod}`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG 缺少有效 IHDR 尺寸');
  }
  if (bitDepth !== 8) {
    throw new Error(`不支持的 PNG bitDepth=${bitDepth}（仅支持 8-bit）`);
  }
  if (interlace !== 0) {
    throw new Error(`不支持交错 PNG（interlace=${interlace}）`);
  }
  const bpp = bytesPerPixel(colorType);
  if (idatChunks.length === 0) {
    throw new Error('PNG 缺少 IDAT 数据块');
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const data = unfilterScanlines(inflated, width, height, bpp);
  return { width, height, colorType, bpp, data };
}

function makeChunk(type, payload) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  const crcInput = Buffer.concat([typeBuf, payload]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
}

/**
 * 编码 8-bit PNG（支持 colorType 0/2/4/6，供合成输出与测试夹具共用）。
 */
export function encodePng(width, height, pixels, colorType = 6) {
  const bpp = bytesPerPixel(colorType);
  const stride = width * bpp;
  if (pixels.length !== stride * height) {
    throw new Error(`编码 PNG 像素长度不匹配：实际 ${pixels.length}，期望 ${stride * height}`);
  }
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // Filter: None
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw, { level: 1 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function encodeRgbaPng(width, height, rgbaPixels) {
  return encodePng(width, height, rgbaPixels, 6);
}

function readLuminance(decoded, x, y) {
  const idx = (y * decoded.width + x) * decoded.bpp;
  // colorType 0/4 通道 0 即灰度亮度；colorType 2/6 通道 0 为 R（灰度图 R=G=B）
  return decoded.data[idx];
}

/**
 * 将 RGB/RGBA 底图 PNG 与灰度 `[alpha]` 蒙版 PNG 实时合成为透明 RGBA PNG Buffer。
 */
export function compositeRgbAndAlphaPng(rgbPngBuffer, alphaPngBuffer) {
  const base = decodePng(rgbPngBuffer);
  const mask = decodePng(alphaPngBuffer);
  const { width, height } = base;
  const rgba = new Uint8Array(width * height * 4);
  const sameSize = base.width === mask.width && base.height === mask.height;

  for (let y = 0; y < height; y += 1) {
    const maskY = sameSize ? y : Math.min(mask.height - 1, Math.floor((y * mask.height) / height));
    for (let x = 0; x < width; x += 1) {
      const srcIdx = (y * width + x) * base.bpp;
      const dstIdx = (y * width + x) * 4;
      let r;
      let g;
      let b;
      if (base.colorType === 0 || base.colorType === 4) {
        r = base.data[srcIdx];
        g = r;
        b = r;
      } else {
        r = base.data[srcIdx];
        g = base.data[srcIdx + 1];
        b = base.data[srcIdx + 2];
      }
      const maskX = sameSize ? x : Math.min(mask.width - 1, Math.floor((x * mask.width) / width));
      const a = readLuminance(mask, maskX, maskY);
      rgba[dstIdx] = r;
      rgba[dstIdx + 1] = g;
      rgba[dstIdx + 2] = b;
      rgba[dstIdx + 3] = a;
    }
  }

  return encodeRgbaPng(width, height, rgba);
}
