/**
 * 双锁连续性：同一目标消息同时计算「原文哈希」与「正文哈希」，
 * 并用上游血统链把任一前序变化传导到全部后代。
 * 纯函数、同步、确定性；不依赖 DOM / ST / Node API。
 */

/** 可注入哈希：默认 FNV-1a 64，将来可替换为 SHA-256。 */
export type HashFn = (text: string) => string;

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const UINT64_MASK = 0xffffffffffffffffn;

/** 64 位 FNV-1a，按 UTF-16 code unit 迭代，输出 16 位小写十六进制。 */
export const fnv1a64Hex: HashFn = (text) => {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * FNV_PRIME) & UINT64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
};

export interface MessageLike {
  readonly role: string;
  readonly text: string;
  readonly swipeId?: number;
}

export interface LineageInput {
  prev: { lineageHash: string; fullHash: string; proseHash: string } | null;
  message: MessageLike;
  packId: string;
  revision: number;
  playerId: string;
  correctionsDigest: string;
}

export interface LineageSnapshot {
  readonly lineageHash: string;
  readonly fullHash: string;
  readonly proseHash: string;
  readonly storyLineageHash: string;
}

export interface LineageResult extends LineageSnapshot {
  readonly parentMatched: boolean;
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const THINKING_BLOCK = /<(thinking|thought)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const WHITESPACE_RUN = /\s+/gu;

/**
 * 用于 proseHash 的最小剥离：去掉 HTML 注释与思维链块，再把连续空白折叠为单空格。
 * 刻意不依赖 story 解析器，避免连续性判断被解析策略变化牵连。
 */
function proseOf(text: string): string {
  return text
    .replace(HTML_COMMENT, '')
    .replace(THINKING_BLOCK, '')
    .replace(WHITESPACE_RUN, ' ')
    .trim();
}

function joinHashParts(parts: readonly (string | number)[]): string {
  return parts.map((part) => String(part)).join('\u0000');
}

/** 计算一条消息的双哈希与链式血统。 */
export function computeLineage(input: LineageInput, hash: HashFn = fnv1a64Hex): LineageResult {
  const fullHash = hash(input.message.text);
  const proseHash = hash(proseOf(input.message.text));
  const prev = input.prev;
  const lineageHash = hash(
    joinHashParts([
      prev?.lineageHash ?? '',
      fullHash,
      proseHash,
      input.packId,
      input.revision,
      input.playerId,
      input.correctionsDigest,
    ]),
  );
  const storyLineageHash = hash(joinHashParts([proseHash, input.packId, input.revision]));
  const parentMatched =
    prev === null ? true : prev.fullHash === fullHash && prev.proseHash === proseHash;

  return { lineageHash, fullHash, proseHash, storyLineageHash, parentMatched };
}

/** 上游与当前四值全等才视为同一条血统。 */
export function isAncestorCompatible(
  prev: LineageSnapshot | null,
  next: LineageSnapshot | null,
): boolean {
  if (prev === null || next === null) {
    return false;
  }
  return (
    prev.lineageHash === next.lineageHash &&
    prev.fullHash === next.fullHash &&
    prev.proseHash === next.proseHash &&
    prev.storyLineageHash === next.storyLineageHash
  );
}
