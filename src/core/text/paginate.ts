/**
 * 显示层分页：只产出偏移，不切原文；调用方用 slice 还原每一页。
 * 断点优先级为句末标点 → 子句标点 → 空白 → 硬切，并保护代理对与闭引号边界。
 */

export interface Page {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface PaginateOptions {
  maxChars: number;
  maxLines?: number;
}

const SENTENCE_ENDS = new Set(['。', '！', '？', '!', '?', '…']);
const CLAUSE_ENDS = new Set(['，', ',', '；', ';', '：', ':']);
const CLOSING_CHARS = new Set(['”', '」', '』', '）', ')', '"', "'"]);
const WHITESPACE = /\s/u;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function splitsPair(text: string, end: number): boolean {
  return (
    end > 0 &&
    end < text.length &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  );
}

/** 页内最多允许 maxLines 个换行；返回不应被超越的排他上界。 */
function lineCapEnd(text: string, start: number, maxLines: number | undefined): number {
  if (maxLines === undefined || maxLines <= 0) {
    return text.length;
  }
  let newlines = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) {
      newlines += 1;
      if (newlines > maxLines) {
        return index;
      }
    }
  }
  return text.length;
}

/** 在 (start, limit] 内按优先级挑选断点。 */
function pickBreak(text: string, start: number, limit: number): number {
  let sentence = -1;
  let clause = -1;
  let whitespace = -1;

  for (let index = start; index < limit; index += 1) {
    const char = text.charAt(index);
    if (SENTENCE_ENDS.has(char)) {
      sentence = index;
    } else if (CLAUSE_ENDS.has(char)) {
      clause = index;
    }
    if (WHITESPACE.test(char)) {
      whitespace = index;
    }
  }

  if (sentence >= 0) {
    return sentence + 1;
  }
  if (clause >= 0) {
    return clause + 1;
  }
  if (whitespace >= 0) {
    return whitespace + 1;
  }
  return limit;
}

/**
 * 调整页尾边界：
 * 1) 优先左移，使下一页不以闭引号开头，同时保证当前页至少保留一个字符；
 * 2) 左移不可行（会令当前页长度归零）时，改为右吞紧随断点的闭引号串，避免闭引号漂到页首。
 * 右吞上限为 floor(maxChars)+2，与代理对容差同口径。若闭引号串极长、超出上限仍会以闭引号
 * 开头，此时直接返回以优先保证不死循环、不丢字符（仅纯闭引号串等退化输入会命中）。
 */
function adjustEnd(text: string, start: number, end: number, maxChars: number): number {
  if (end >= text.length) {
    return text.length;
  }

  const minEnd = start + 1;
  const isClosingAt = (position: number): boolean => CLOSING_CHARS.has(text.charAt(position));

  for (let candidate = end; candidate >= minEnd; candidate -= 1) {
    if (splitsPair(text, candidate)) {
      continue;
    }
    if (!isClosingAt(candidate)) {
      return candidate;
    }
  }

  const maxPageLen = Math.floor(maxChars) + 2;
  let cursor = end;
  while (cursor < text.length && isClosingAt(cursor) && cursor + 1 - start <= maxPageLen) {
    cursor += 1;
  }
  if (cursor < text.length && splitsPair(text, cursor)) {
    cursor += 1;
  }
  return cursor;
}

export function paginate(text: string, options: PaginateOptions): Page[] {
  const { maxChars, maxLines } = options;
  if (Number.isNaN(maxChars) || maxChars <= 0) {
    throw new RangeError('maxChars 必须为正数');
  }
  if (text.length === 0) {
    return [];
  }

  const budget = Math.max(1, Math.floor(maxChars));
  const pages: Page[] = [];
  let start = 0;
  let index = 0;

  while (start < text.length) {
    const lineCap = lineCapEnd(text, start, maxLines);
    const hardEnd = Math.min(start + budget, lineCap, text.length);

    let end: number;
    if (hardEnd >= text.length) {
      end = text.length;
    } else if (hardEnd <= start) {
      end = Math.min(start + budget, text.length);
    } else {
      end = pickBreak(text, start, hardEnd);
    }

    if (end < text.length) {
      end = adjustEnd(text, start, end, maxChars);
    }
    if (end <= start) {
      end = splitsPair(text, start + 1) ? start + 2 : start + 1;
      end = Math.min(end, text.length);
    }

    pages.push({ index, start, end, text: text.slice(start, end) });
    start = end;
    index += 1;
  }

  return pages;
}
