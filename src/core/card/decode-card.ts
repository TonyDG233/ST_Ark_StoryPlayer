/**
 * 从 PNG 的 `tEXt` chunk 中解码角色卡 JSON。
 * 优先级：`ccv3` → `chara`（大小写不敏感）；两者内容不同时采用 ccv3 并给出 warning。
 * 注意：模板生成的 `chara` 实际上也可能是 V3，不能假设其为 V2。
 */

import type { DecodedCard, PngTextChunk } from './types';

export type CardDecodeErrorCode = 'NO_CARD_CHUNK' | 'INVALID_BASE64' | 'INVALID_JSON';

/** 角色卡解码失败（携带稳定的错误码 + 中文可读信息）。 */
export class CardDecodeError extends Error {
  readonly code: CardDecodeErrorCode;

  constructor(code: CardDecodeErrorCode, message: string) {
    super(message);
    this.name = 'CardDecodeError';
    this.code = code;
  }
}

/** 候选 keyword 优先级：ccv3 优先，缺失/失败时回退 chara。 */
const CARD_KEYWORDS = ['ccv3', 'chara'] as const;

type CardKeyword = (typeof CARD_KEYWORDS)[number];

function isCardKeyword(keyword: string): keyword is CardKeyword {
  return (CARD_KEYWORDS as readonly string[]).includes(keyword);
}

function decodeBase64Utf8(base64: string): string {
  let binary: string;
  try {
    binary = atob(base64.trim());
  } catch {
    throw new CardDecodeError('INVALID_BASE64', '角色卡字段不是合法的 base64 文本。');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

type ParseOutcome =
  | { ok: true; raw: unknown }
  | { ok: false; reason: 'INVALID_BASE64' | 'INVALID_JSON' };

function tryParseCardValue(chunk: PngTextChunk): ParseOutcome {
  let text: string;
  try {
    text = decodeBase64Utf8(chunk.text);
  } catch {
    return { ok: false, reason: 'INVALID_BASE64' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'INVALID_JSON' };
  }

  if (parsed === null || typeof parsed !== 'object') {
    return { ok: false, reason: 'INVALID_JSON' };
  }
  return { ok: true, raw: parsed };
}

/** 从若干 tEXt chunk 中按优先级解码角色卡；全部失败时抛 CardDecodeError。 */
export function decodeCardFromTextChunks(chunks: readonly PngTextChunk[]): DecodedCard {
  const valid: { keyword: string; raw: unknown }[] = [];
  const failures: ('INVALID_BASE64' | 'INVALID_JSON')[] = [];

  for (const wanted of CARD_KEYWORDS) {
    const chunk = chunks.find((item) => item.keyword.toLowerCase() === wanted);
    if (chunk === undefined) {
      continue;
    }
    const outcome = tryParseCardValue(chunk);
    if (outcome.ok) {
      valid.push({ keyword: chunk.keyword, raw: outcome.raw });
    } else {
      failures.push(outcome.reason);
    }
  }

  if (valid.length === 0) {
    const hasCandidate = chunks.some((chunk) => isCardKeyword(chunk.keyword.toLowerCase()));
    if (!hasCandidate) {
      throw new CardDecodeError(
        'NO_CARD_CHUNK',
        '未找到角色卡数据：PNG 中没有 ccv3 或 chara 文本块。',
      );
    }
    if (failures.includes('INVALID_BASE64')) {
      throw new CardDecodeError(
        'INVALID_BASE64',
        '角色卡数据损坏：ccv3 / chara 至少一个不是合法的 base64 文本。',
      );
    }
    throw new CardDecodeError(
      'INVALID_JSON',
      '角色卡数据损坏：ccv3 / chara 均不是合法的 base64 JSON。',
    );
  }

  const warnings: string[] = [];
  const [preferred, fallback] = valid;

  if (
    fallback !== undefined &&
    preferred !== undefined &&
    JSON.stringify(preferred.raw) !== JSON.stringify(fallback.raw)
  ) {
    warnings.push(`ccv3 与 chara 内容不一致，已采用 ${preferred.keyword}`);
  }

  return {
    raw: preferred!.raw,
    chunks,
    keyword: preferred!.keyword,
    warnings,
  };
}
