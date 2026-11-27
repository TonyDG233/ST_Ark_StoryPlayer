/**
 * 过长叙述 / 对话防滚动条确定性裁切器（纯函数、零 DOM 依赖）：
 * - 当单条演出节拍的可见字符超过安全阈值时，按句读标点（。！？…” → ；，、 → 安全字数边界）
 *   自动拆分为多条连续节拍；
 * - 完整追踪富文本标签栈（`<color=...>`、`<b>`、`<i>` 等），在切点处逆序闭合、在下段开头正序重开，
 *   绝不撕裂富文本标签或暴露原始标签源码。
 */

export const DEFAULT_MAX_BEAT_VISIBLE_CHARS = 100;

interface TextToken {
  readonly kind: 'open' | 'close' | 'self' | 'char';
  readonly raw: string;
  readonly tagName?: string;
}

const RICH_TAG_RE = /^<(\/)?([a-zA-Z][a-zA-Z0-9_-]*)(?:\s*=[^<>]*|\s+[^<>]*)?(\/)?>/u;
const SENTENCE_END_CHARS = new Set(['。', '！', '？', '…', '!', '?', '\n']);
const TRAILING_CLOSERS = new Set(['”', '’', '」', '』', '）', '》', '】', '"', "'", ')']);
const CLAUSE_BREAK_CHARS = new Set(['；', '，', '、', '—', '：', ';', ',', ':']);

function tokenizeRichString(input: string): TextToken[] {
  const tokens: TextToken[] = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] === '<') {
      const slice = input.slice(i);
      const match = RICH_TAG_RE.exec(slice);
      if (match !== null) {
        const raw = match[0];
        const isClosing = match[1] === '/';
        const tagName = (match[2] ?? '').toLowerCase();
        const isSelfClosing = match[3] === '/' || tagName === 'br';
        tokens.push({
          kind: isSelfClosing ? 'self' : isClosing ? 'close' : 'open',
          raw,
          tagName,
        });
        i += raw.length;
        continue;
      }
    }
    const cp = input.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    tokens.push({ kind: 'char', raw: ch });
    i += ch.length;
  }
  return tokens;
}

function countVisibleChars(tokens: readonly TextToken[]): number {
  let count = 0;
  for (const t of tokens) {
    if (t.kind === 'char') count += 1;
  }
  return count;
}

/**
 * 将单条可能超长的对白/旁白文本安全拆分为多条连续节拍。
 * - 若可见长度不超过 `maxVisibleChars`（默认 100 字），原样返回 `[text]`；
 * - 若 `maxVisibleChars <= 0`，禁用拆分并原样返回 `[text]`。
 */
export function splitOverflowBeatText(
  text: string,
  maxVisibleChars: number = DEFAULT_MAX_BEAT_VISIBLE_CHARS,
): readonly string[] {
  if (maxVisibleChars <= 0 || text.trim().length === 0) {
    return [text];
  }
  const tokens = tokenizeRichString(text);
  const totalVisible = countVisibleChars(tokens);
  if (totalVisible <= maxVisibleChars) {
    return [text];
  }

  const minBreakVisible = Math.max(12, Math.floor(maxVisibleChars * 0.45));
  const chunks: string[] = [];
  const openStack: Array<{ readonly tagName: string; readonly openRaw: string }> = [];

  let cursor = 0;
  while (cursor < tokens.length) {
    // 跳过段首纯空白字符（保留标签状态更新）
    while (cursor < tokens.length) {
      const tok = tokens[cursor];
      if (tok === undefined) break;
      if (tok.kind === 'char' && /\s/u.test(tok.raw)) {
        cursor += 1;
        continue;
      }
      break;
    }
    if (cursor >= tokens.length) {
      break;
    }

    // 检查剩余可见字符是否已经可以整段收尾
    let remainingVisible = 0;
    for (let k = cursor; k < tokens.length; k += 1) {
      if (tokens[k]?.kind === 'char') remainingVisible += 1;
    }

    let splitAt = tokens.length;
    if (remainingVisible > maxVisibleChars) {
      let vis = 0;
      let bestSentenceIdx = -1;
      let bestClauseIdx = -1;
      let hardIdx = cursor;

      for (let k = cursor; k < tokens.length; k += 1) {
        const tok = tokens[k];
        if (tok === undefined) break;
        if (tok.kind !== 'char') {
          if (vis <= maxVisibleChars) {
            hardIdx = k + 1;
          }
          continue;
        }
        vis += 1;
        if (vis > maxVisibleChars) {
          break;
        }
        hardIdx = k + 1;
        if (vis >= minBreakVisible) {
          if (SENTENCE_END_CHARS.has(tok.raw)) {
            let endIdx = k + 1;
            // 吸收紧随句末标点的右引号/右括号，避免下段以孤立右引号开头
            while (endIdx < tokens.length) {
              const nextTok = tokens[endIdx];
              if (nextTok?.kind === 'char' && TRAILING_CLOSERS.has(nextTok.raw)) {
                endIdx += 1;
              } else {
                break;
              }
            }
            bestSentenceIdx = endIdx;
          } else if (CLAUSE_BREAK_CHARS.has(tok.raw)) {
            bestClauseIdx = k + 1;
          }
        }
      }

      if (bestSentenceIdx > cursor) {
        splitAt = bestSentenceIdx;
      } else if (bestClauseIdx > cursor) {
        splitAt = bestClauseIdx;
      } else {
        splitAt = Math.max(cursor + 1, hardIdx);
      }
    }

    // 段首重开跨段延续的富文本标签
    let segment = openStack.map((item) => item.openRaw).join('');
    let segmentHasVisible = false;

    for (let k = cursor; k < splitAt; k += 1) {
      const tok = tokens[k];
      if (tok === undefined) continue;
      segment += tok.raw;
      if (tok.kind === 'char') {
        if (!/\s/u.test(tok.raw)) {
          segmentHasVisible = true;
        }
      } else if (tok.kind === 'open' && tok.tagName !== undefined) {
        openStack.push({ tagName: tok.tagName, openRaw: tok.raw });
      } else if (tok.kind === 'close' && tok.tagName !== undefined) {
        for (let s = openStack.length - 1; s >= 0; s -= 1) {
          if (openStack[s]?.tagName === tok.tagName) {
            openStack.splice(s, 1);
            break;
          }
        }
      }
    }

    // 若尚未到全文末尾，在段尾逆序闭合当前未关闭的富文本标签
    if (splitAt < tokens.length && openStack.length > 0) {
      for (let s = openStack.length - 1; s >= 0; s -= 1) {
        const openTag = openStack[s];
        if (openTag !== undefined) {
          segment += `</${openTag.tagName}>`;
        }
      }
    }

    const cleaned = segment.trim();
    if (cleaned.length > 0 && segmentHasVisible) {
      chunks.push(cleaned);
    }
    cursor = splitAt;
  }

  return chunks.length > 0 ? chunks : [text];
}
