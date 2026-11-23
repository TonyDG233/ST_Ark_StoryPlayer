/**
 * 自造最小 PNG 编码器（仅用于测试，不使用、不读取 reference/ 下任何文件）。
 * 生成合法的 1×1 RGBA PNG，可附加任意 `tEXt` chunk（值为 UTF-8 JSON 的 base64）。
 * 不依赖 png-chunk-text，便于独立验证 CLI 的解码链路。
 */

import { deflateSync } from 'node:zlib';
import { encodeBase64Utf8 } from './build-synthetic-card';

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE: Uint32Array = (() => {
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

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = ((CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const body = concat([typeBytes, data]);
  const out = new Uint8Array(4 + body.length + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(body, 4);
  view.setUint32(4 + body.length, crc32(body), false);
  return out;
}

function ihdrData(): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, 1, false);
  view.setUint32(4, 1, false);
  data[8] = 8;
  data[9] = 6;
  data[10] = 0;
  data[11] = 0;
  data[12] = 0;
  return data;
}

function idatData(): Uint8Array {
  const raw = new Uint8Array([0, 0x11, 0x22, 0x33, 0xff]);
  return new Uint8Array(deflateSync(raw));
}

function textChunk(keyword: string, latin1Text: string): Uint8Array {
  const keywordBytes = new TextEncoder().encode(keyword);
  const data = new Uint8Array(keywordBytes.length + 1 + latin1Text.length);
  data.set(keywordBytes, 0);
  data[keywordBytes.length] = 0;
  for (let index = 0; index < latin1Text.length; index += 1) {
    data[keywordBytes.length + 1 + index] = latin1Text.charCodeAt(index) & 0xff;
  }
  return chunk('tEXt', data);
}

export interface TextChunkInput {
  keyword: string;
  json: string;
}

/** 生成带任意 tEXt chunk 的 1×1 PNG；`json` 会以 UTF-8 编码后再 base64。 */
export function buildPngWithTextChunks(entries: readonly TextChunkInput[]): Uint8Array {
  const parts: Uint8Array[] = [PNG_SIGNATURE, chunk('IHDR', ihdrData())];
  for (const entry of entries) {
    parts.push(textChunk(entry.keyword, encodeBase64Utf8(entry.json)));
  }
  parts.push(chunk('IDAT', idatData()), chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

/** 生成单 chunk 的角色卡 PNG；`cardJson` 为 null 时不写入任何 tEXt。 */
export function buildCardPng(cardJson: string | null, keyword = 'ccv3'): Uint8Array {
  return buildPngWithTextChunks(cardJson === null ? [] : [{ keyword, json: cardJson }]);
}

/** 生成损坏 PNG（仅签名 + IEND，缺少 IHDR）。 */
export function buildBrokenPng(): Uint8Array {
  return concat([PNG_SIGNATURE, chunk('IEND', new Uint8Array(0))]);
}
