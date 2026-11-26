/**
 * 双源解析：
 * 1. `parseTavernText` —— 酒馆消息正文的旁路正文/标注切分（零改写、全覆盖）。
 * 2. `parseAvgDsl` —— 原版《明日方舟》方括号 DSL 的逐行词法解析。
 *
 * 两者都是纯函数、确定性、绝不抛异常；本文件不依赖 DOM / SillyTavern / Node API。
 */

import { unescapeStoryText } from '../text/rich-text';

export type TextSpanKind = 'prose' | 'thinking' | 'annotation' | 'code' | 'control';

export interface TextSpan {
  kind: TextSpanKind;
  start: number;
  end: number;
  raw: string;
  tag?: string;
}

export interface ProseFragment {
  start: number;
  end: number;
  text: string;
}

export interface TextTrack {
  kind: 'narrative' | 'state' | 'extra';
  tag?: string;
  spans: TextSpan[];
}

export interface TavernParseResult {
  spans: TextSpan[];
  fragments: ProseFragment[];
  proseText: string;
  tracks: TextTrack[];
  warnings: string[];
}

export interface DslCommand {
  line: number;
  name: string;
  rawName: string;
  args: Record<string, string | number | boolean>;
  positional: string[];
  known: boolean;
}

export interface DslDialogue {
  line: number;
  speaker: string | null;
  text: string;
}

export interface DslParseResult {
  commands: DslCommand[];
  dialogue: DslDialogue[];
  warnings: string[];
}

interface ControlSpec {
  readonly tag: string;
  readonly trackKind: TextTrack['kind'];
}

const THINKING_TAGS: readonly string[] = ['thinking', 'thought'];

const CONTROL_SPECS: readonly ControlSpec[] = [
  { tag: 'story', trackKind: 'narrative' },
  { tag: 'xuan', trackKind: 'state' },
  // 长标签必须排在短标签前，否则 `<状态栏>` 会被 `<状态>` 前缀抢匹配。
  { tag: '状态栏', trackKind: 'state' },
  { tag: '状态', trackKind: 'state' },
];

const MAX_SCAN_DEPTH = 64;

function isWhitespace(ch: string): boolean {
  return ch.length > 0 && /\s/u.test(ch);
}

function isTagBoundaryChar(ch: string): boolean {
  return ch === '' || ch === '>' || ch === '/' || isWhitespace(ch);
}

/** 仅对 ASCII 做大小写折叠；中文等非 ASCII 字符按原样比较，避免改变长度。 */
function asciiLowerEquals(input: string, start: number, token: string): boolean {
  if (start < 0 || start + token.length > input.length) {
    return false;
  }
  for (let index = 0; index < token.length; index += 1) {
    const left = input.charCodeAt(start + index);
    const right = token.charCodeAt(index);
    if (left === right) {
      continue;
    }
    const leftLower = left >= 65 && left <= 90 ? left + 32 : left;
    const rightLower = right >= 65 && right <= 90 ? right + 32 : right;
    if (leftLower !== rightLower) {
      return false;
    }
  }
  return true;
}

function matchOpenTag(input: string, index: number, tag: string): boolean {
  if (input.charAt(index) !== '<' || input.charAt(index + 1) === '/') {
    return false;
  }
  return (
    asciiLowerEquals(input, index + 1, tag) &&
    isTagBoundaryChar(input.charAt(index + 1 + tag.length))
  );
}

/** 解析 `</tag ...>`；成功时返回闭合标签之后的索引。 */
function parseCloseTagAt(input: string, index: number, tag: string): number | null {
  if (!input.startsWith('</', index) || !asciiLowerEquals(input, index + 2, tag)) {
    return null;
  }
  let cursor = index + 2 + tag.length;
  if (!isTagBoundaryChar(input.charAt(cursor))) {
    return null;
  }
  while (cursor < input.length && isWhitespace(input.charAt(cursor))) {
    cursor += 1;
  }
  return input.charAt(cursor) === '>' ? cursor + 1 : null;
}

function findNextOpenTag(input: string, tag: string, from: number, limit: number): number {
  let cursor = input.indexOf('<', from);
  while (cursor >= 0 && cursor < limit) {
    if (matchOpenTag(input, cursor, tag)) {
      return cursor;
    }
    cursor = input.indexOf('<', cursor + 1);
  }
  return -1;
}

function findNextCloseTag(input: string, tag: string, from: number, limit: number): number {
  let cursor = input.indexOf('</', from);
  while (cursor >= 0 && cursor < limit) {
    if (parseCloseTagAt(input, cursor, tag) !== null) {
      return cursor;
    }
    cursor = input.indexOf('</', cursor + 2);
  }
  return -1;
}

/** 深度感知地寻找同名闭合标签，避免嵌套同名块提前截断。 */
function findMatchingClose(
  input: string,
  tag: string,
  from: number,
  limit: number,
): { start: number; end: number } | null {
  let depth = 1;
  let cursor = from;
  while (cursor < limit) {
    const open = findNextOpenTag(input, tag, cursor, limit);
    const close = findNextCloseTag(input, tag, cursor, limit);
    if (close < 0) {
      return null;
    }
    if (open >= 0 && open < close) {
      depth += 1;
      cursor = open + 1;
      continue;
    }
    depth -= 1;
    const end = parseCloseTagAt(input, close, tag);
    if (depth === 0) {
      return end === null ? null : { start: close, end };
    }
    cursor = close + 2;
  }
  return null;
}

function findTagOpenEnd(
  input: string,
  from: number,
  limit: number,
): { end: number; selfClosing: boolean } {
  const gt = input.indexOf('>', from);
  if (gt < 0 || gt >= limit) {
    return { end: -1, selfClosing: false };
  }
  return { end: gt + 1, selfClosing: input.charAt(gt - 1) === '/' };
}

/** 围栏只在行首（允许缩进）生效，避免正文中的行内反引号被误判。 */
function isFenceStart(input: string, index: number, limit: number): boolean {
  if (index + 3 > limit || !input.startsWith('```', index)) {
    return false;
  }
  let back = index - 1;
  while (back >= 0 && (input.charAt(back) === ' ' || input.charAt(back) === '\t')) {
    back -= 1;
  }
  return back < 0 || input.charAt(back) === '\n' || input.charAt(back) === '\r';
}

function makeSpan(
  input: string,
  kind: TextSpanKind,
  start: number,
  end: number,
  tag?: string,
): TextSpan {
  return { kind, start, end, raw: input.slice(start, end), tag };
}

/** 合并相邻同 kind 且同 tag 的 span；保证输出无冗余切分。 */
function foldSpans(spans: readonly TextSpan[]): TextSpan[] {
  const folded: TextSpan[] = [];
  for (const span of spans) {
    const last = folded.length > 0 ? folded[folded.length - 1] : undefined;
    if (last !== undefined && last.kind === span.kind && last.tag === span.tag) {
      folded[folded.length - 1] = {
        kind: last.kind,
        start: last.start,
        end: span.end,
        raw: last.raw + span.raw,
        tag: last.tag,
      };
    } else {
      folded.push(span);
    }
  }
  return folded;
}

function scanRange(
  input: string,
  start: number,
  end: number,
  tracks: TextTrack[],
  warnings: string[],
  depth: number,
): TextSpan[] {
  const spans: TextSpan[] = [];
  let proseStart = start;
  let cursor = start;

  const flushProse = (stop: number): void => {
    if (stop > proseStart) {
      spans.push(makeSpan(input, 'prose', proseStart, stop));
    }
    proseStart = stop;
  };

  const emit = (kind: TextSpanKind, constructEnd: number, tag?: string): void => {
    flushProse(cursor);
    spans.push(makeSpan(input, kind, cursor, constructEnd, tag));
    cursor = constructEnd;
    proseStart = constructEnd;
  };

  while (cursor < end) {
    if (input.charAt(cursor) === '<') {
      if (input.startsWith('<!--', cursor)) {
        const close = input.indexOf('-->', cursor + 4);
        const closed = close >= 0 && close + 3 <= end;
        if (!closed) {
          warnings.push(`未闭合的 HTML 注释（位置 ${cursor}）已延伸到范围末尾`);
        }
        emit('thinking', closed && close >= 0 ? close + 3 : end);
        continue;
      }

      let handled = false;
      for (const tag of THINKING_TAGS) {
        if (!matchOpenTag(input, cursor, tag)) {
          continue;
        }
        handled = true;
        const open = findTagOpenEnd(input, cursor + 1 + tag.length, end);
        if (open.end < 0) {
          warnings.push(`未闭合的 <${tag}> 标签（位置 ${cursor}）已延伸到范围末尾`);
          emit('thinking', end);
          break;
        }
        if (open.selfClosing) {
          emit('thinking', open.end);
          break;
        }
        const close = findMatchingClose(input, tag, open.end, end);
        if (close === null) {
          warnings.push(`未闭合的 <${tag}> 标签（位置 ${cursor}）已延伸到范围末尾`);
          emit('thinking', end);
        } else {
          emit('thinking', close.end);
        }
        break;
      }
      if (handled) {
        continue;
      }

      for (const spec of CONTROL_SPECS) {
        if (!matchOpenTag(input, cursor, spec.tag)) {
          continue;
        }
        handled = true;
        const open = findTagOpenEnd(input, cursor + 1 + spec.tag.length, end);
        if (open.end < 0) {
          warnings.push(`未闭合的 <${spec.tag}> 标签（位置 ${cursor}）已延伸到范围末尾`);
          emit('control', end, spec.tag);
          break;
        }
        if (open.selfClosing) {
          tracks.push({ kind: spec.trackKind, tag: spec.tag, spans: [] });
          emit('control', open.end, spec.tag);
          break;
        }
        const close = findMatchingClose(input, spec.tag, open.end, end);
        if (close === null) {
          warnings.push(`未闭合的 <${spec.tag}> 标签（位置 ${cursor}）已延伸到范围末尾`);
        }
        const innerEnd = close === null ? end : close.start;
        let trackSpans: TextSpan[] = [];
        if (depth >= MAX_SCAN_DEPTH) {
          warnings.push(`控制标签嵌套过深（位置 ${cursor}），已跳过轨道内部切分`);
        } else {
          trackSpans = scanRange(input, open.end, innerEnd, tracks, warnings, depth + 1);
        }
        tracks.push({ kind: spec.trackKind, tag: spec.tag, spans: trackSpans });
        emit('control', close === null ? end : close.end, spec.tag);
        break;
      }
      if (handled) {
        continue;
      }

      if (asciiLowerEquals(input, cursor + 1, 'ark:')) {
        let nameEnd = cursor + 1;
        while (nameEnd < end && !isTagBoundaryChar(input.charAt(nameEnd))) {
          nameEnd += 1;
        }
        const rawName = input.slice(cursor + 1, nameEnd);
        if (rawName.length > 4) {
          const tag = rawName.toLowerCase();
          const open = findTagOpenEnd(input, nameEnd, end);
          if (open.end < 0) {
            warnings.push(`未闭合的 <${rawName}> 标签（位置 ${cursor}）已延伸到范围末尾`);
            emit('annotation', end, tag);
            continue;
          }
          if (open.selfClosing) {
            emit('annotation', open.end, tag);
            continue;
          }
          const close = findMatchingClose(input, rawName, open.end, end);
          if (close === null) {
            warnings.push(`未闭合的 <${rawName}> 标签（位置 ${cursor}）已延伸到范围末尾`);
            emit('annotation', end, tag);
          } else {
            emit('annotation', close.end, tag);
          }
          continue;
        }
      }

      cursor += 1;
      continue;
    }

    if (isFenceStart(input, cursor, end)) {
      const newline = input.indexOf('\n', cursor);
      const lineEnd = newline < 0 || newline > end ? end : newline;
      const language = input
        .slice(cursor + 3, lineEnd)
        .trim()
        .toLowerCase();
      const contentStart = lineEnd < end ? lineEnd + 1 : end;
      const close = input.indexOf('```', contentStart);
      const closed = close >= 0 && close + 3 <= end;
      if (!closed) {
        warnings.push(`未闭合的 \`\`\` 围栏（位置 ${cursor}）已延伸到范围末尾`);
      }
      emit(language === 'jsonl' ? 'annotation' : 'code', closed && close >= 0 ? close + 3 : end);
      continue;
    }

    cursor += 1;
  }

  flushProse(end);
  return foldSpans(spans);
}

/** 解析酒馆消息正文：spans 连续覆盖全文，逐字符可还原。 */
export function parseTavernText(input: string): TavernParseResult {
  const warnings: string[] = [];
  const tracks: TextTrack[] = [];
  const spans = scanRange(input, 0, input.length, tracks, warnings, 0);
  const fragments: ProseFragment[] = [];
  for (const span of spans) {
    if (span.kind === 'prose') {
      fragments.push({ start: span.start, end: span.end, text: span.raw });
    }
  }
  const proseText = fragments.map((fragment) => fragment.text).join('');
  return { spans, fragments, proseText, tracks, warnings };
}

const KNOWN_COMMANDS: ReadonlySet<string> = new Set([
  'background',
  'backgroundtween',
  'character',
  'charslot',
  'characteraction',
  'charactercutin',
  'actorfocus',
  'camerashake',
  'camerazoom',
  'screenfade',
  'screenflash',
  'playmusic',
  'stopmusic',
  'musicvolume',
  'playsound',
  'stopsound',
  'soundvolume',
  'delay',
  'block',
  'blocker',
  'name',
  'text',
  'header',
  'uidialog',
  'predicate',
  'label',
  'warp',
  'skipnode',
  'skiptothis',
  'skiptoend',
  'decision',
  'image',
  'imagetween',
  'imagerotate',
  'largebg',
  'largebgtween',
  'gridbg',
  'verticalbg',
  'dialog',
  'aside',
  'endtip',
  'popupdialog',
  'curtain',
  'cameraeffect',
  'focusout',
  'focusparam',
  'subtitle',
  'sticker',
  'stickerclear',
  'stickertween',
  'timersticker',
  'timerclear',
  'spellsticker',
  'spellstickerclear',
  'multiline',
  'theater',
  'video',
  'cgitem',
  'hidecgitem',
  'cgitemshake',
  'showitem',
  'hideitem',
  'interlude',
  'animtext',
  'animtextclean',
  'avgdisplay',
  'bgeffect',
  'effect',
  'cutin',
]);

/** 官方剧本中的两处已知笔误：折叠为小写后再修正。 */
const NAME_FIXES: Readonly<Record<string, string>> = {
  blok: 'block',
  nameage: 'name',
};

interface ArgSplit {
  tokens: string[];
  unclosedQuote: boolean;
}

function splitArgs(text: string): ArgSplit {
  const tokens: string[] = [];
  let current = '';
  let inQuote = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text.charAt(index);
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (inQuote && ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      current += ch;
      continue;
    }
    if (ch === ',' && !inQuote) {
      tokens.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  tokens.push(current);
  return { tokens, unclosedQuote: inQuote };
}

function findUnquotedEquals(text: string): number {
  let inQuote = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text.charAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuote && ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (ch === '=' && !inQuote) {
      return index;
    }
  }
  return -1;
}

function findUnquotedParen(text: string): number {
  let inQuote = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text.charAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuote && ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (ch === '(' && !inQuote) {
      return index;
    }
  }
  return -1;
}

function findClosingParen(text: string, open: number): number {
  let inQuote = false;
  let escaped = false;
  for (let index = open + 1; index < text.length; index += 1) {
    const ch = text.charAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuote && ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (ch === ')' && !inQuote) {
      return index;
    }
  }
  return -1;
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return unescapeStoryText(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith('"')) {
    return unescapeStoryText(trimmed.slice(1));
  }
  return trimmed;
}

/**
 * 自动剥离从 PRTS Wiki 页面直接复制的 `{{剧情模拟器|...|文本数据=...}}` Wikitext 模板外壳，
 * 让用户粘贴 PRTS 源码即可直接解析播放；非模板文本原样返回。
 */
export function stripPrtsWikitextWrapper(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{{')) {
    return raw;
  }
  const dataKeyMatch = /\|\s*(?:文本数据|剧情文本|text|story)\s*=/iu.exec(trimmed);
  if (dataKeyMatch === null) {
    return raw;
  }
  let body = trimmed.slice(dataKeyMatch.index + dataKeyMatch[0].length);
  // 去掉模板尾部配对的 `}}`（允许末尾夹带少量空白或后续模板参数）
  const endMatch = /\}\}\s*$/u.exec(body);
  if (endMatch !== null) {
    body = body.slice(0, endMatch.index);
  }
  return body.replace(/^\r?\n/u, '');
}

function coerceValue(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    return stripQuotes(trimmed);
  }
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(trimmed)) {
    return Number(trimmed);
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'true') {
    return true;
  }
  if (lower === 'false') {
    return false;
  }
  return trimmed;
}

function applyTokens(
  tokens: readonly string[],
  args: Record<string, string | number | boolean>,
  positional: string[],
  lineNo: number,
  warnings: string[],
): void {
  for (const token of tokens) {
    const piece = token.trim();
    if (piece.length === 0) {
      continue;
    }
    const equals = findUnquotedEquals(piece);
    if (equals < 0) {
      positional.push(stripQuotes(piece));
      continue;
    }
    const key = piece.slice(0, equals).trim();
    if (key.length === 0) {
      warnings.push(`第${lineNo}行：参数缺少键名`);
      continue;
    }
    args[key] = coerceValue(piece.slice(equals + 1).trim());
  }
}

function buildCommand(content: string, lineNo: number, warnings: string[]): DslCommand | null {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    warnings.push(`第${lineNo}行：空指令`);
    return null;
  }

  let rawName: string;
  const args: Record<string, string | number | boolean> = {};
  const positional: string[] = [];
  const paren = findUnquotedParen(trimmed);

  if (paren >= 0) {
    rawName = trimmed.slice(0, paren).trim();
    const close = findClosingParen(trimmed, paren);
    if (close < 0) {
      warnings.push(`第${lineNo}行：指令缺少闭合 )`);
    }
    const argsText = close < 0 ? trimmed.slice(paren + 1) : trimmed.slice(paren + 1, close);
    const split = splitArgs(argsText);
    if (split.unclosedQuote) {
      warnings.push(`第${lineNo}行：指令参数存在未闭合引号`);
    }
    applyTokens(split.tokens, args, positional, lineNo, warnings);
  } else {
    const split = splitArgs(trimmed);
    if (split.unclosedQuote) {
      warnings.push(`第${lineNo}行：指令参数存在未闭合引号`);
    }
    const first = split.tokens[0] ?? '';
    const equals = findUnquotedEquals(first);
    if (equals >= 0) {
      rawName = first.slice(0, equals).trim();
      applyTokens(split.tokens, args, positional, lineNo, warnings);
    } else {
      rawName = first.trim();
      applyTokens(split.tokens.slice(1), args, positional, lineNo, warnings);
    }
  }

  if (rawName.length === 0) {
    warnings.push(`第${lineNo}行：无法识别指令名`);
    return null;
  }

  const lower = rawName.toLowerCase();
  const name = NAME_FIXES[lower] ?? lower;
  return { line: lineNo, name, rawName, args, positional, known: KNOWN_COMMANDS.has(name) };
}

function extractSpeaker(commands: readonly DslCommand[]): string | null {
  let speaker: string | null = null;
  for (const command of commands) {
    for (const [key, value] of Object.entries(command.args)) {
      const lower = key.toLowerCase();
      if (lower === 'name' || lower === 'nameage') {
        speaker = String(value);
      }
    }
  }
  return speaker;
}

/** 解析原版方括号 DSL；支持 CRLF、行首 BOM、多指令同行与畸形行尽力提取。 */
export function parseAvgDsl(input: string): DslParseResult {
  const commands: DslCommand[] = [];
  const dialogue: DslDialogue[] = [];
  const warnings: string[] = [];

  const stripped = stripPrtsWikitextWrapper(input);
  const text = stripped.charCodeAt(0) === 0xfeff ? stripped.slice(1) : stripped;
  const rawLines = text.split('\n');

  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index] ?? '';
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const lineNo = index + 1;
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0 || trimmedLine.startsWith('//')) {
      continue;
    }

    const lineCommands: DslCommand[] = [];
    const outsideParts: string[] = [];
    let cursor = 0;

    while (cursor < line.length) {
      const open = line.indexOf('[', cursor);
      if (open < 0) {
        outsideParts.push(line.slice(cursor));
        break;
      }
      outsideParts.push(line.slice(cursor, open));

      let bracketEnd = -1;
      let inQuote = false;
      let escaped = false;
      for (let position = open + 1; position < line.length; position += 1) {
        const ch = line.charAt(position);
        if (escaped) {
          escaped = false;
          continue;
        }
        if (inQuote && ch === '\\') {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inQuote = !inQuote;
          continue;
        }
        if (ch === ']' && !inQuote) {
          bracketEnd = position;
          break;
        }
      }

      const content = bracketEnd < 0 ? line.slice(open + 1) : line.slice(open + 1, bracketEnd);
      if (bracketEnd < 0) {
        warnings.push(inQuote ? `第${lineNo}行：未闭合的引号` : `第${lineNo}行：未闭合的 [ 指令`);
      }
      const command = buildCommand(content, lineNo, warnings);
      if (command !== null) {
        lineCommands.push(command);
      }
      if (bracketEnd < 0) {
        cursor = line.length;
        break;
      }
      cursor = bracketEnd + 1;
    }

    if (lineCommands.length > 0) {
      commands.push(...lineCommands);
    }

    const textPart = outsideParts.join('').trim();
    if (textPart.length > 0) {
      dialogue.push({
        line: lineNo,
        speaker: lineCommands.length > 0 ? extractSpeaker(lineCommands) : null,
        text: textPart,
      });
    }
  }

  return { commands, dialogue, warnings };
}
