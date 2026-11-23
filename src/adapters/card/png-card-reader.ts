/**
 * Node 侧 PNG 角色卡读取适配器（仅供 CLI / 测试使用，**不得**被 src/index.ts 引用）。
 */

import { readFile } from 'node:fs/promises';
import { decode as decodeTextChunk } from 'png-chunk-text';
import extractChunks from 'png-chunks-extract';
import { decodeCardFromTextChunks } from '../../core/card/decode-card';
import { normalizeCard } from '../../core/card/normalize-card';
import type { DecodedCard, NormalizedCard, PngTextChunk } from '../../core/card/types';

export interface ReadCardResult extends DecodedCard {
  readonly normalized: NormalizedCard;
}

function isTextChunk(chunk: { name: string }): boolean {
  return chunk.name === 'tEXt';
}

/** 读取 PNG 文件 → 提取 tEXt → 解码角色卡 → 归一化。 */
export async function readCardFromPngFile(path: string): Promise<ReadCardResult> {
  const buffer = await readFile(path);
  const bytes = new Uint8Array(buffer);
  const chunks = extractChunks(bytes);
  const textChunks: PngTextChunk[] = chunks.filter(isTextChunk).map((chunk) => {
    const decoded = decodeTextChunk(chunk.data);
    return { keyword: decoded.keyword, text: decoded.text };
  });

  const decoded = decodeCardFromTextChunks(textChunks);
  return { ...decoded, normalized: normalizeCard(decoded.raw) };
}
