/**
 * Unity XML 富文本纯逻辑解析、打字机按可见字素切片与可见长度分页（零 DOM 依赖）：
 * - 对齐 PC 2.7.91 / PRTS Widget `richtext.ts`：支持 `<color=#hex|named>`、`<b>`、`<i>`、`<size=N>` 及嵌套；
 * - 容错未闭合开标签与孤立闭标签：不暴露 XML 标签源码，不吞正文；
 * - 分页严格基于可见纯文本长度，确保富文本标签不计入页长预算且绝不在标签中间折断。
 */

import { type PaginateOptions, paginate } from './paginate';

export interface RichChar {
  readonly char: string;
  readonly color: string | null;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly size: number | null;
}

export interface RichRun {
  readonly text: string;
  readonly color: string | null;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly size: number | null;
}

export interface ParsedRichText {
  readonly raw: string;
  readonly plainText: string;
  readonly chars: readonly RichChar[];
  readonly runs: readonly RichRun[];
}

export interface RichTextPage {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly chars: readonly RichChar[];
  readonly runs: readonly RichRun[];
}

export interface ParseRichTextOptions {
  /**
   * 仅对酒馆旁路标注（`source === 'annotations'`）开启基础 Markdown 强调（`**粗体**` / `*斜体*` / `***粗斜体***`）。
   * 默认 `false`，确保官剧原版 DSL（`from-dsl.ts`）文本渲染 100% 零干预。
   */
  readonly markdownEmphasis?: boolean;
}

type TagKind = 'color' | 'b' | 'i' | 'size';

interface StyleFrame {
  readonly kind: TagKind;
  readonly color?: string;
  readonly size?: number;
}

const UNITY_NAMED_COLORS: Readonly<Record<string, string>> = {
  aqua: '#00ffff',
  black: '#000000',
  blue: '#0000ff',
  brown: '#a52a2a',
  cyan: '#00ffff',
  darkblue: '#0000a0',
  fuchsia: '#ff00ff',
  gray: '#808080',
  green: '#008000',
  grey: '#808080',
  lightblue: '#add8e6',
  lime: '#00ff00',
  magenta: '#ff00ff',
  maroon: '#800000',
  navy: '#000080',
  olive: '#808000',
  orange: '#ffa500',
  purple: '#800080',
  red: '#ff0000',
  silver: '#c0c0c0',
  teal: '#008080',
  white: '#ffffff',
  yellow: '#ffff00',
};

const RICH_TOKEN_RE = /<(\/?)(color|size|i|b)(?:\s*=\s*([^<>]+?))?\s*>/giu;

/** 将 DSL 文本中的字面 `\n` / `\r\n` / `\t` 规范反转义为真实换行与制表符。 */
export function unescapeStoryText(raw: string): string {
  if (!raw.includes('\\') && !raw.includes('\r')) {
    return raw;
  }
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    if (ch === '\r') {
      if (raw.charAt(i + 1) === '\n') {
        i += 1;
      }
      out += '\n';
      continue;
    }
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw.charAt(i + 1);
      if (next === 'n') {
        out += '\n';
        i += 1;
        continue;
      }
      if (next === 'r') {
        if (raw.charAt(i + 2) === '\\' && raw.charAt(i + 3) === 'n') {
          i += 3;
        } else {
          i += 1;
        }
        out += '\n';
        continue;
      }
      if (next === 't') {
        out += '\t';
        i += 1;
        continue;
      }
      if (next === '\\') {
        out += '\\';
        i += 1;
        continue;
      }
      if (next === '"') {
        out += '"';
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function normalizeColorValue(rawValue: string | undefined): string | null {
  if (rawValue === undefined) {
    return null;
  }
  const cleaned = rawValue.trim().replace(/^["']|["']$/gu, '');
  if (/^#[0-9a-fA-F]{3,8}$/u.test(cleaned)) {
    return cleaned;
  }
  const named = UNITY_NAMED_COLORS[cleaned.toLowerCase()];
  return named ?? null;
}

function normalizeSizeValue(rawValue: string | undefined): number | null {
  if (rawValue === undefined) {
    return null;
  }
  const cleaned = rawValue
    .trim()
    .replace(/^["']|["']$/gu, '')
    .replace(/px$/iu, '');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.max(10, Math.min(96, Math.round(parsed)));
}

function splitGraphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
    return Array.from(seg.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

/** 将连续同样式字符折叠为紧凑 DOM 渲染片段。 */
export function collapseRichChars(chars: readonly RichChar[]): RichRun[] {
  const runs: RichRun[] = [];
  let text = '';
  let color: string | null = null;
  let bold = false;
  let italic = false;
  let size: number | null = null;

  const flush = (): void => {
    if (text.length > 0) {
      runs.push({ text, color, bold, italic, size });
      text = '';
    }
  };

  for (const item of chars) {
    if (
      text.length > 0 &&
      (item.color !== color || item.bold !== bold || item.italic !== italic || item.size !== size)
    ) {
      flush();
    }
    if (text.length === 0) {
      color = item.color;
      bold = item.bold;
      italic = item.italic;
      size = item.size;
    }
    text += item.char;
  }
  flush();
  return runs;
}

/** 截取 `[start, end)` 区间的可见字符并折叠为渲染片段（供打字机与分页切片复用）。 */
export function sliceRichRuns(
  chars: readonly RichChar[],
  start: number,
  end: number = chars.length,
): RichRun[] {
  const lo = Math.max(0, Math.min(chars.length, start));
  const hi = Math.max(lo, Math.min(chars.length, end));
  if (hi <= lo) {
    return [];
  }
  return collapseRichChars(chars.slice(lo, hi));
}

interface MarkdownSpan {
  readonly text: string;
  readonly bold: boolean;
  readonly italic: boolean;
}

/**
 * 解析 XML 标签外部的基础成对 Markdown 强调（`***粗斜***` / `**粗体**` / `*斜体*`）：
 * - 绝不跨行匹配；内部首尾为空白（如数学乘号 `2 * 3 * 4`）或未闭合孤立 `*` 原样保留。
 */
function parseMarkdownEmphasisSpans(
  segment: string,
  baseBold: boolean,
  baseItalic: boolean,
): MarkdownSpan[] {
  if (!segment.includes('*')) {
    return [{ text: segment, bold: baseBold, italic: baseItalic }];
  }
  const out: MarkdownSpan[] = [];
  let plainBuf = '';
  const flushPlain = (): void => {
    if (plainBuf.length > 0) {
      out.push({ text: plainBuf, bold: baseBold, italic: baseItalic });
      plainBuf = '';
    }
  };

  let i = 0;
  while (i < segment.length) {
    if (segment.charAt(i) !== '*') {
      plainBuf += segment.charAt(i);
      i += 1;
      continue;
    }

    const lineEnd = segment.indexOf('\n', i);
    const searchLimit = lineEnd === -1 ? segment.length : lineEnd;

    // 1. 成对 ***粗斜体***
    if (segment.startsWith('***', i) && segment.charAt(i + 3) !== '*') {
      const closeIdx = segment.indexOf('***', i + 3);
      if (closeIdx !== -1 && closeIdx + 3 <= searchLimit) {
        const inner = segment.slice(i + 3, closeIdx);
        if (
          inner.length > 0 &&
          !/^\s/u.test(inner) &&
          !/\s$/u.test(inner) &&
          !/^\*+$/u.test(inner)
        ) {
          flushPlain();
          out.push(...parseMarkdownEmphasisSpans(inner, true, true));
          i = closeIdx + 3;
          continue;
        }
      }
    }

    // 2. 成对 **粗体**
    if (segment.startsWith('**', i) && segment.charAt(i + 2) !== '*') {
      const closeIdx = segment.indexOf('**', i + 2);
      if (closeIdx !== -1 && closeIdx + 2 <= searchLimit) {
        const inner = segment.slice(i + 2, closeIdx);
        if (
          inner.length > 0 &&
          !/^\s/u.test(inner) &&
          !/\s$/u.test(inner) &&
          !/^\*+$/u.test(inner)
        ) {
          flushPlain();
          out.push(...parseMarkdownEmphasisSpans(inner, true, baseItalic));
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 3. 成对 *斜体*（排除 ** 与首尾带空格的乘号表达式）
    if (segment.charAt(i + 1) !== '*') {
      let closeIdx = -1;
      for (let j = i + 1; j < searchLimit; j += 1) {
        if (
          segment.charAt(j) === '*' &&
          segment.charAt(j - 1) !== '*' &&
          segment.charAt(j + 1) !== '*'
        ) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        const inner = segment.slice(i + 1, closeIdx);
        if (inner.length > 0 && !/^\s/u.test(inner) && !/\s$/u.test(inner)) {
          flushPlain();
          out.push(...parseMarkdownEmphasisSpans(inner, baseBold, true));
          i = closeIdx + 1;
          continue;
        }
      }
    }

    plainBuf += '*';
    i += 1;
  }

  flushPlain();
  return out;
}

/** 解析 Unity XML 富文本（`<color>`/`<b>`/`<i>`/`<size>`），可选开启旁路 Markdown 强调，零 DOM 依赖。 */
export function parseRichText(raw: string, options?: ParseRichTextOptions): ParsedRichText {
  const normalized = unescapeStoryText(raw);
  const enableMarkdown = options?.markdownEmphasis === true;
  if (!normalized.includes('<') && (!enableMarkdown || !normalized.includes('*'))) {
    const chars: RichChar[] = splitGraphemes(normalized).map((char) => ({
      char,
      color: null,
      bold: false,
      italic: false,
      size: null,
    }));
    const runs = collapseRichChars(chars);
    return { raw: normalized, plainText: normalized, chars, runs };
  }

  const stack: StyleFrame[] = [];
  const chars: RichChar[] = [];
  let plainText = '';
  let lastIndex = 0;

  const pushSegment = (segment: string): void => {
    if (segment.length === 0) {
      return;
    }
    let color: string | null = null;
    let bold = false;
    let italic = false;
    let size: number | null = null;
    for (const frame of stack) {
      if (frame.kind === 'color' && frame.color !== undefined) {
        color = frame.color;
      } else if (frame.kind === 'b') {
        bold = true;
      } else if (frame.kind === 'i') {
        italic = true;
      } else if (frame.kind === 'size' && frame.size !== undefined) {
        size = frame.size;
      }
    }
    const spans =
      enableMarkdown && segment.includes('*')
        ? parseMarkdownEmphasisSpans(segment, bold, italic)
        : [{ text: segment, bold, italic }];
    for (const span of spans) {
      if (span.text.length === 0) continue;
      plainText += span.text;
      for (const char of splitGraphemes(span.text)) {
        chars.push({ char, color, bold: span.bold, italic: span.italic, size });
      }
    }
  };

  RICH_TOKEN_RE.lastIndex = 0;
  let match = RICH_TOKEN_RE.exec(normalized);
  while (match !== null) {
    const isClose = match[1] === '/';
    const kind = (match[2] ?? '').toLowerCase() as TagKind;
    const rawAttr = match[3];

    if (isClose) {
      // 合法闭标签：从栈顶向下匹配最近的同类开标签；孤立闭标签安全忽略而不暴露源码。
      pushSegment(normalized.slice(lastIndex, match.index));
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]?.kind === kind) {
          stack.splice(i, 1);
          break;
        }
      }
      lastIndex = match.index + match[0].length;
      match = RICH_TOKEN_RE.exec(normalized);
      continue;
    }

    if (kind === 'color') {
      const color = normalizeColorValue(rawAttr);
      if (color === null) {
        // 非法 color 属性按普通文本保留，避免误吞。
        match = RICH_TOKEN_RE.exec(normalized);
        continue;
      }
      pushSegment(normalized.slice(lastIndex, match.index));
      stack.push({ kind: 'color', color });
      lastIndex = match.index + match[0].length;
      match = RICH_TOKEN_RE.exec(normalized);
      continue;
    }

    if (kind === 'size') {
      const size = normalizeSizeValue(rawAttr);
      if (size === null) {
        match = RICH_TOKEN_RE.exec(normalized);
        continue;
      }
      pushSegment(normalized.slice(lastIndex, match.index));
      stack.push({ kind: 'size', size });
      lastIndex = match.index + match[0].length;
      match = RICH_TOKEN_RE.exec(normalized);
      continue;
    }

    // `<b>` / `<i>` 不应携带属性值，带属性则视作普通文本。
    if (rawAttr !== undefined) {
      match = RICH_TOKEN_RE.exec(normalized);
      continue;
    }

    pushSegment(normalized.slice(lastIndex, match.index));
    stack.push({ kind });
    lastIndex = match.index + match[0].length;
    match = RICH_TOKEN_RE.exec(normalized);
  }

  pushSegment(normalized.slice(lastIndex));
  const runs = collapseRichChars(chars);
  return { raw: normalized, plainText, chars, runs };
}

/**
 * 按可见纯文本长度分页，并保留每页完整的富文本样式（绝不折断 XML 标签）。
 */
export function paginateRichText(
  raw: string,
  options: PaginateOptions & ParseRichTextOptions,
): RichTextPage[] {
  const parsed = parseRichText(raw, {
    ...(options.markdownEmphasis === undefined
      ? {}
      : { markdownEmphasis: options.markdownEmphasis }),
  });
  if (parsed.plainText.length === 0) {
    return [];
  }
  const plainPages = paginate(parsed.plainText, options);
  if (plainPages.length === 0) {
    return [];
  }

  // 构建 UTF-16 偏移 → RichChar 下标映射，精准支持代理对与组合字素。
  const charOffsets: number[] = [];
  let offset = 0;
  for (const item of parsed.chars) {
    charOffsets.push(offset);
    offset += item.char.length;
  }

  const indexAtOffset = (utf16Pos: number): number => {
    let lo = 0;
    let hi = charOffsets.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((charOffsets[mid] ?? 0) < utf16Pos) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  };

  return plainPages.map((page) => {
    const startIdx = indexAtOffset(page.start);
    const endIdx = indexAtOffset(page.end);
    const pageChars = parsed.chars.slice(startIdx, endIdx);
    return {
      index: page.index,
      start: page.start,
      end: page.end,
      text: page.text,
      chars: pageChars,
      runs: collapseRichChars(pageChars),
    };
  });
}
