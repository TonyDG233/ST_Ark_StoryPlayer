/**
 * 两段式非破坏区块预分类器（Spec v2 §4.1，纯函数、零 DOM / Node 依赖）：
 * - 严禁强行限定从 `<content>` 抽取正文，适配多样酒馆预设与自定义标签；
 * - 仅剥离绝对非叙事的 `<style>` / `<script>` / HTML 注释；
 * - 对其余区块打上轻量辅助判断提示（`probable_cot` / `probable_status` / `probable_choices` / `probable_prose`），
 *   连同从 MVU 变量与状态块提炼的轻量场景线索一并交给导演 AI 做最终裁定。
 */

import { DEFAULT_DIRECTOR_PROMPTS, renderPromptTemplate } from './default-prompts';

export type PretagBlockHint =
  | 'probable_prose'
  | 'probable_cot'
  | 'probable_status'
  | 'probable_choices';

export interface PretaggedBlock {
  readonly id: string;
  readonly tagName: string | null;
  readonly hint: PretagBlockHint;
  readonly reason: string;
  readonly text: string;
  readonly originalChars: number;
  readonly truncated: boolean;
}

export interface ProseAnchor {
  readonly id: string;
  readonly text: string;
  readonly blockId: string;
  readonly paragraphIndex: number;
  readonly isQuotedDialogue: boolean;
  readonly charCount: number;
}

export interface ProseOutlineItem {
  readonly paragraphIndex: number;
  readonly blockId: string;
  readonly startAnchor: string;
  readonly endAnchor: string;
  readonly anchorCount: number;
  readonly charCount: number;
  readonly preview: string;
}

export interface PretaggedFloorResult {
  readonly blocks: readonly PretaggedBlock[];
  readonly statusClues: readonly string[];
  readonly detectedChoices: readonly string[];
  readonly formattedForDirector: string;
  readonly originalChars: number;
  readonly formattedChars: number;
  /** 正文区块按安全引号规则切分出的确定性锚点序列（S001..Snnn）。 */
  readonly anchors: readonly ProseAnchor[];
  /** O(1) 锚点查找表。 */
  readonly anchorMap: Readonly<Record<string, ProseAnchor>>;
  /** 按自然段聚合的轻量目录大纲（供增量模式 User Prompt 索引与分批阅读）。 */
  readonly outline: readonly ProseOutlineItem[];
  /** 所有 probable_prose 正文块的总字符数（决定快速通道 vs 增量模式分流）。 */
  readonly proseChars: number;
  /** 带 `[S001]` 锚点标记的导演视图（用于快速通道直接 `ref` 引用）。 */
  readonly formattedAnchoredForDirector: string;
  /** 供增量模式挂载至 `/current/floor.md` 的带锚点全量楼层视图。 */
  readonly formattedCurrentFloorVfs: string;
}

export interface PretagFloorOptions {
  /** 可选自定义需折叠标签名（如预设专属规划/元信息标签，大小写不敏感）。 */
  readonly customFoldTags?: readonly string[];
}

const COT_TAGS = new Set([
  'think',
  'thinking',
  'thought',
  'silu',
  'ban',
  'recall',
  'history',
  'reasoning',
  'cot',
  'planning',
  'plan',
  'scratch',
  'scratchpad',
  'draft',
]);

const COT_TAG_STEMS: readonly string[] = [
  'planning',
  'plan',
  'cot',
  'scratch',
  'reasoning',
  'draft',
  'think',
  'thought',
  'silu',
  'recall',
];

function isCotTagName(lowerTag: string): boolean {
  if (COT_TAGS.has(lowerTag)) {
    return true;
  }
  return COT_TAG_STEMS.some((stem) => lowerTag.includes(stem));
}

const STATUS_OR_META_TAGS = new Set([
  'statusplaceholderimpl',
  'updatevariable',
  'htmlcontent',
  'details',
  'plot_progression',
  'tucao',
  'identity_isolation',
  'admin',
  'character',
  'characterization_settings',
  'narrative_config',
  'system_note',
  'ooc',
  'statusbar',
  'status',
  'current_event',
  'progress',
  'variables',
]);

const CHOICE_TAGS = new Set(['options', 'choices', 'choice', 'actions', 'branch', 'branches']);

const MAX_COT_PREVIEW_CHARS = 320;
const MAX_STATUS_PREVIEW_CHARS = 480;
const MAX_STATUS_CLUES_CHARS = 180;

const CLUE_KEY_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    '地点',
    /(?:^|[._\s-])(?:location|place|scene|area|region|zone|地点|位置|当前场景|所在|区域)(?:$|[._\s-])/iu,
  ],
  [
    '时间',
    /(?:^|[._\s-])(?:time|date|weather|period|day|clock|时间|时段|天气|日期)(?:$|[._\s-])/iu,
  ],
  [
    '在场',
    /(?:^|[._\s-])(?:present|characters|companions|party|nearby|actors|在场|同行|人物|周边角色)(?:$|[._\s-])/iu,
  ],
  [
    '局势',
    /(?:^|[._\s-])(?:event|status|mood|atmosphere|progress|situation|current_event|事件|氛围|状态|局势)(?:$|[._\s-])/iu,
  ],
];

function stripAbsoluteNoise(raw: string): string {
  return raw
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, '')
    .replace(/<!--[\s\S]*?-->/gu, '')
    .trim();
}

function stripHtmlTagsLight(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/giu, '\n')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function estimateStructuralRatio(text: string): {
  htmlTags: number;
  kvLines: number;
  totalLines: number;
} {
  const htmlTags = (text.match(/<[a-zA-Z][^>]*>/gu) ?? []).length;
  const lines = text
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let kvLines = 0;
  for (const line of lines) {
    if (/^[【[\-*•]?\s*[\u4e00-\u9fffA-Za-z0-9_]{1,14}\s*[：:|]\s*\S+/u.test(line)) {
      kvLines += 1;
    }
  }
  return { htmlTags, kvLines, totalLines: lines.length };
}

/** 检测尾段或独立区块是否呈现玩家对话选项列表（2-6 项短句，兼容编号、列表符及 `>选项` 引用格式）。 */
function extractChoiceLines(text: string, inExplicitTag = false): string[] {
  const lines = text
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2 || lines.length > 8) {
    return [];
  }
  const maxLabelLen = inExplicitTag ? 140 : 72;
  const choices: string[] = [];
  for (const line of lines) {
    const match = /^(?:(?:\d+|[A-Da-d])[.、)）]|[-*•>])\s*(.+)$/u.exec(line);
    if (match === null) {
      // 允许首行标题如「你可以选择：」「可选行动：」
      if (choices.length === 0 && /(?:选择|选项|行动|回应|回复|option|choice)/iu.test(line)) {
        continue;
      }
      return [];
    }
    const label = (match[1] ?? '').trim();
    if (label.length === 0 || label.length > maxLabelLen) {
      return [];
    }
    choices.push(label);
  }
  return choices.length >= 2 && choices.length <= 6 ? choices : [];
}

function splitTrailingChoiceBlock(text: string): {
  mainText: string;
  choiceBlock: string | null;
  choices: string[];
} {
  const paragraphs = text.split(/\n{2,}/u);
  if (paragraphs.length < 2) {
    return { mainText: text, choiceBlock: null, choices: [] };
  }
  const last = paragraphs[paragraphs.length - 1]?.trim() ?? '';
  const choices = extractChoiceLines(last);
  if (choices.length >= 2) {
    return {
      mainText: paragraphs.slice(0, -1).join('\n\n').trim(),
      choiceBlock: last,
      choices,
    };
  }
  return { mainText: text, choiceBlock: null, choices: [] };
}

function classifyTaggedBlock(
  tagName: string,
  innerText: string,
  customFoldTagSet: ReadonlySet<string>,
): { hint: PretagBlockHint; reason: string; choices: string[] } {
  const lower = tagName.toLowerCase();
  if (customFoldTagSet.has(lower) || isCotTagName(lower)) {
    return { hint: 'probable_cot', reason: `标签 <${tagName}> 疑似思考链/推演`, choices: [] };
  }
  if (CHOICE_TAGS.has(lower)) {
    const choices = extractChoiceLines(stripHtmlTagsLight(innerText), true);
    return {
      hint: 'probable_choices',
      reason: `标签 <${tagName}> 疑似玩家对话选项`,
      choices,
    };
  }
  if (STATUS_OR_META_TAGS.has(lower)) {
    return {
      hint: 'probable_status',
      reason: `标签 <${tagName}> 疑似状态栏/变量/元信息`,
      choices: [],
    };
  }
  const { htmlTags, kvLines, totalLines } = estimateStructuralRatio(innerText);
  if (htmlTags >= 6 && stripHtmlTagsLight(innerText).length < innerText.length * 0.45) {
    return {
      hint: 'probable_status',
      reason: `高 HTML 标签密度（${htmlTags} 标签），疑似渲染状态卡片`,
      choices: [],
    };
  }
  if (totalLines >= 3 && kvLines / totalLines >= 0.7 && innerText.length < 600) {
    return {
      hint: 'probable_status',
      reason: '高键值对密度，疑似状态信息块',
      choices: [],
    };
  }
  const choices = extractChoiceLines(innerText);
  if (choices.length >= 2) {
    return {
      hint: 'probable_choices',
      reason: '编号选项列表结构，疑似玩家选项',
      choices,
    };
  }
  return {
    hint: 'probable_prose',
    reason: `自然语言正文候选（来源 <${tagName}>）`,
    choices: [],
  };
}

/** 从 MVU 变量对象（display_data / stat_data）与状态文本只读提炼 ≤ 80 tokens 通用场景线索。 */
export function extractStatusSceneClues(
  variables: unknown,
  statusBlockTexts: readonly string[] = [],
): readonly string[] {
  const found = new Map<string, string>();

  function visit(node: unknown, pathKey: string, depth: number): void {
    if (depth > 7 || node === null || node === undefined) return;
    if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
      const val = String(node).trim();
      if (val.length === 0 || val.length > 60) return;
      for (const [label, pattern] of CLUE_KEY_PATTERNS) {
        if (!found.has(label) && pattern.test(pathKey)) {
          found.set(label, val);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      const scalars = node
        .filter((x) => typeof x === 'string' || typeof x === 'number')
        .map((x) => String(x).trim())
        .filter((x) => x.length > 0 && x.length <= 24);
      if (scalars.length > 0) {
        const joined = scalars.slice(0, 6).join('、');
        for (const [label, pattern] of CLUE_KEY_PATTERNS) {
          if (!found.has(label) && pattern.test(pathKey)) {
            found.set(label, joined);
          }
        }
      }
      for (let i = 0; i < Math.min(node.length, 8); i += 1) {
        const elem = node[i];
        if (elem !== null && typeof elem === 'object') {
          visit(elem, pathKey, depth + 1);
        }
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k.startsWith('$') || k === 'schema') continue;
        visit(v, pathKey.length > 0 ? `${pathKey}.${k}` : k, depth + 1);
      }
    }
  }

  if (variables !== null && variables !== undefined && typeof variables === 'object') {
    const rec = variables as Record<string, unknown>;
    if (rec.display_data !== undefined) visit(rec.display_data, '', 0);
    if (rec.stat_data !== undefined) visit(rec.stat_data, '', 0);
    if (rec.display_data === undefined && rec.stat_data === undefined) {
      visit(rec, '', 0);
    }
  }

  for (const rawBlock of statusBlockTexts) {
    const plain = stripHtmlTagsLight(rawBlock);
    for (const line of plain.split(/\r?\n/u)) {
      const m = /^[【[\-*•]?\s*([\u4e00-\u9fffA-Za-z0-9_]{1,12})\s*[：:]\s*([^\n]{1,48})$/u.exec(
        line.trim(),
      );
      if (m === null) continue;
      const key = m[1] ?? '';
      const val = (m[2] ?? '').trim();
      for (const [label, pattern] of CLUE_KEY_PATTERNS) {
        if (!found.has(label) && pattern.test(key)) {
          found.set(label, val);
        }
      }
    }
  }

  const out: string[] = [];
  let totalLen = 0;
  for (const [label, val] of found.entries()) {
    const item = `${label}: ${val}`;
    if (totalLen + item.length > MAX_STATUS_CLUES_CHARS) break;
    out.push(item);
    totalLen += item.length + 3;
  }
  return out;
}

const SAFE_QUOTE_OPEN_TO_CLOSE: Readonly<Record<string, string>> = {
  '\u201c': '\u201d', // “...”
  '\u300c': '\u300d', // 「...」
  '\u300e': '\u300f', // 『...』
};
const SAFE_QUOTE_CLOSERS = new Set(Object.values(SAFE_QUOTE_OPEN_TO_CLOSE));
const QUOTE_INNER_PUNCT_RE = /[，。！？…,.!?]/u;
const PRECEDING_COLON_RE = /[：:]\s*$/u;
const PUNCT_ONLY_RE = /^[，。、；：！？…,.!?;:]+$/u;
const OUTLINE_PREVIEW_CHARS = 32;

/**
 * 单段安全引号切分：
 * - 仅在成对中文/直角引号（“...” / 「...」 / 『...』）完整闭合时识别外层引号；
 * - 仅当引号内部长度 >= 8、或含句中标点（，。！？…,.!?）、或紧跟冒号（：/:）时拆为独立对白段，
 *   避免把行内专名强调（如“天灾”、“源石”）切碎；
 * - 若段落内引号失衡/残缺，整段保底为单锚点，绝不跨段吞并下一段。
 */
export function splitParagraphIntoSafeSegments(
  paragraph: string,
): Array<{ text: string; isQuotedDialogue: boolean }> {
  const trimmed = paragraph.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const stack: string[] = [];
  const topLevelSpans: Array<{ start: number; end: number }> = [];
  let currentOuterStart = -1;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? '';
    const expectedClose = SAFE_QUOTE_OPEN_TO_CLOSE[ch];
    if (expectedClose !== undefined) {
      if (stack.length === 0) {
        currentOuterStart = i;
      }
      stack.push(expectedClose);
    } else if (SAFE_QUOTE_CLOSERS.has(ch)) {
      if (stack.length === 0 || stack[stack.length - 1] !== ch) {
        // 引号失衡：整段保底退化为单个完整锚点
        return [{ text: trimmed, isQuotedDialogue: false }];
      }
      stack.pop();
      if (stack.length === 0 && currentOuterStart >= 0) {
        topLevelSpans.push({ start: currentOuterStart, end: i + 1 });
        currentOuterStart = -1;
      }
    }
  }

  if (stack.length > 0) {
    return [{ text: trimmed, isQuotedDialogue: false }];
  }

  const splittableSpans = topLevelSpans.filter(({ start, end }) => {
    const inner = trimmed.slice(start + 1, end - 1).trim();
    if (inner.length === 0) return false;
    if (inner.length >= 8) return true;
    if (QUOTE_INNER_PUNCT_RE.test(inner)) return true;
    const preceding = trimmed.slice(0, start);
    return PRECEDING_COLON_RE.test(preceding);
  });

  if (splittableSpans.length === 0) {
    return [{ text: trimmed, isQuotedDialogue: false }];
  }

  const segments: Array<{ text: string; isQuotedDialogue: boolean }> = [];
  let cursor = 0;

  for (const span of splittableSpans) {
    const before = trimmed.slice(cursor, span.start).trim();
    if (before.length > 0) {
      if (PUNCT_ONLY_RE.test(before) && segments.length > 0) {
        const prev = segments[segments.length - 1];
        if (prev !== undefined) {
          prev.text += before;
        }
      } else {
        segments.push({ text: before, isQuotedDialogue: false });
      }
    }
    const quoteText = trimmed.slice(span.start, span.end).trim();
    if (quoteText.length > 0) {
      segments.push({ text: quoteText, isQuotedDialogue: true });
    }
    cursor = span.end;
  }

  const after = trimmed.slice(cursor).trim();
  if (after.length > 0) {
    if (PUNCT_ONLY_RE.test(after) && segments.length > 0) {
      const prev = segments[segments.length - 1];
      if (prev !== undefined) {
        prev.text += after;
      }
    } else {
      segments.push({ text: after, isQuotedDialogue: false });
    }
  }

  return segments.length > 0 ? segments : [{ text: trimmed, isQuotedDialogue: false }];
}

function formatAnchorId(seq: number): string {
  return `S${String(seq).padStart(3, '0')}`;
}

function buildProseAnchorsAndOutline(blocks: readonly PretaggedBlock[]): {
  anchors: ProseAnchor[];
  anchorMap: Record<string, ProseAnchor>;
  outline: ProseOutlineItem[];
  proseChars: number;
  blockAnchoredText: Map<string, string>;
} {
  const anchors: ProseAnchor[] = [];
  const anchorMap: Record<string, ProseAnchor> = {};
  const outline: ProseOutlineItem[] = [];
  const blockAnchoredText = new Map<string, string>();
  let anchorSeq = 0;
  let paragraphIndex = 0;
  let proseChars = 0;

  for (const block of blocks) {
    if (block.hint !== 'probable_prose') {
      continue;
    }
    proseChars += block.text.length;
    const rawParagraphs = block.text
      .split(/\r?\n+/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const renderedParagraphs: string[] = [];

    for (const para of rawParagraphs) {
      const segments = splitParagraphIntoSafeSegments(para);
      if (segments.length === 0) continue;

      const paraStartIndex = anchors.length;
      const renderedLines: string[] = [];
      for (const seg of segments) {
        anchorSeq += 1;
        const id = formatAnchorId(anchorSeq);
        const anchor: ProseAnchor = {
          id,
          text: seg.text,
          blockId: block.id,
          paragraphIndex,
          isQuotedDialogue: seg.isQuotedDialogue,
          charCount: seg.text.length,
        };
        anchors.push(anchor);
        anchorMap[id] = anchor;
        renderedLines.push(`[${id}] ${seg.text}`);
      }
      const firstAnchor = anchors[paraStartIndex];
      const lastAnchor = anchors[anchors.length - 1];
      if (firstAnchor !== undefined && lastAnchor !== undefined) {
        const singleLine = para.replace(/\s+/gu, ' ');
        const preview =
          singleLine.length > OUTLINE_PREVIEW_CHARS
            ? `${singleLine.slice(0, OUTLINE_PREVIEW_CHARS)}…`
            : singleLine;
        outline.push({
          paragraphIndex,
          blockId: block.id,
          startAnchor: firstAnchor.id,
          endAnchor: lastAnchor.id,
          anchorCount: anchors.length - paraStartIndex,
          charCount: para.length,
          preview,
        });
      }
      renderedParagraphs.push(renderedLines.join('\n'));
      paragraphIndex += 1;
    }

    blockAnchoredText.set(block.id, renderedParagraphs.join('\n\n'));
  }

  return { anchors, anchorMap, outline, proseChars, blockAnchoredText };
}

/**
 * 扫描并预分类单楼原始消息（非破坏：不强行限定 `<content>`，保留文本线索交给导演 AI 最终定音）。
 */
export function pretagFloorMessage(
  rawText: string,
  variables?: unknown,
  options?: PretagFloorOptions,
): PretaggedFloorResult {
  const cleaned = stripAbsoluteNoise(rawText);
  const customFoldTagSet = new Set(
    (options?.customFoldTags ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0),
  );
  const blocks: PretaggedBlock[] = [];
  const statusTexts: string[] = [];
  const detectedChoices: string[] = [];
  let seq = 0;

  function pushBlock(
    tagName: string | null,
    hint: PretagBlockHint,
    reason: string,
    rawContent: string,
  ): void {
    const trimmed = rawContent.trim();
    if (trimmed.length === 0) return;
    seq += 1;
    let display = trimmed;
    let truncated = false;
    if (hint === 'probable_cot' && display.length > MAX_COT_PREVIEW_CHARS) {
      display =
        display.slice(0, MAX_COT_PREVIEW_CHARS) +
        renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.pretag.cotFoldSuffix, {
          chars: trimmed.length,
        });
      truncated = true;
    } else if (hint === 'probable_status') {
      statusTexts.push(trimmed);
      const plain = stripHtmlTagsLight(trimmed);
      display = plain.length > 0 ? plain : trimmed;
      if (display.length > MAX_STATUS_PREVIEW_CHARS) {
        display =
          display.slice(0, MAX_STATUS_PREVIEW_CHARS) +
          renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.pretag.statusFoldSuffix, {
            chars: trimmed.length,
          });
        truncated = true;
      }
    }
    blocks.push({
      id: `b${seq}`,
      tagName,
      hint,
      reason,
      text: display,
      originalChars: trimmed.length,
      truncated,
    });
  }

  // 解析顶层成对 XML/HTML 块及自闭合占位标签（兼容含 ~ / . 等扩展字符的酒馆预设自定义标签），同时完整保留标签外的裸文本
  const topTagRe =
    /<([a-zA-Z][a-zA-Z0-9_~.-]*)(?:\s[^<>]*)?\/>|<([a-zA-Z][a-zA-Z0-9_~.-]*)(?:\s[^<>]*)?>([\s\S]*?)<\/\2\s*>/gu;

  let lastIndex = 0;
  let match: RegExpExecArray | null = topTagRe.exec(cleaned);
  while (match !== null) {
    const before = cleaned.slice(lastIndex, match.index).trim();
    if (before.length > 0) {
      const split = splitTrailingChoiceBlock(before);
      if (split.mainText.length > 0) {
        pushBlock(null, 'probable_prose', '裸文本自然叙事候选', split.mainText);
      }
      if (split.choiceBlock !== null) {
        detectedChoices.push(...split.choices);
        pushBlock(null, 'probable_choices', '尾段编号选项列表，疑似玩家选项', split.choiceBlock);
      }
    }

    const selfTag = match[1];
    const pairTag = match[2];
    const inner = match[3] ?? '';
    if (selfTag !== undefined) {
      const lower = selfTag.toLowerCase();
      if (STATUS_OR_META_TAGS.has(lower)) {
        pushBlock(selfTag, 'probable_status', `自闭合占位标签 <${selfTag}/>`, `<${selfTag}/>`);
      }
    } else if (pairTag !== undefined) {
      const classified = classifyTaggedBlock(pairTag, inner, customFoldTagSet);
      if (classified.choices.length > 0) {
        detectedChoices.push(...classified.choices);
      }
      if (classified.hint === 'probable_prose') {
        const split = splitTrailingChoiceBlock(inner);
        pushBlock(pairTag, 'probable_prose', classified.reason, split.mainText);
        if (split.choiceBlock !== null) {
          detectedChoices.push(...split.choices);
          pushBlock(
            pairTag,
            'probable_choices',
            '正文尾段编号选项列表，疑似玩家选项',
            split.choiceBlock,
          );
        }
      } else {
        pushBlock(pairTag, classified.hint, classified.reason, inner);
      }
    }

    lastIndex = topTagRe.lastIndex;
    match = topTagRe.exec(cleaned);
  }

  const tail = cleaned.slice(lastIndex).trim();
  if (tail.length > 0) {
    const split = splitTrailingChoiceBlock(tail);
    if (split.mainText.length > 0) {
      pushBlock(null, 'probable_prose', '裸文本自然叙事候选', split.mainText);
    }
    if (split.choiceBlock !== null) {
      detectedChoices.push(...split.choices);
      pushBlock(null, 'probable_choices', '尾段编号选项列表，疑似玩家选项', split.choiceBlock);
    }
  }

  // 安全兜底：若整条消息没有任何块被标为 probable_prose，把清洗后原文作为保底正文呈现给 AI 裁定
  if (blocks.length === 0 && cleaned.length > 0) {
    pushBlock(null, 'probable_prose', '兜底正文候选', cleaned);
  }

  const statusClues = extractStatusSceneClues(variables, statusTexts);
  const { anchors, anchorMap, outline, proseChars, blockAnchoredText } =
    buildProseAnchorsAndOutline(blocks);

  // 若整条消息只有单段纯正文（无任何 CoT/状态栏/选项噪声），保持最简洁直出，零冗余开销
  const hasMixedBlocks =
    blocks.length > 1 || blocks.some((b) => b.hint !== 'probable_prose' || b.tagName !== null);

  let formattedForDirector: string;
  let formattedAnchoredForDirector: string;
  if (!hasMixedBlocks) {
    formattedForDirector = blocks[0]?.text ?? cleaned;
    const onlyBlock = blocks[0];
    formattedAnchoredForDirector =
      onlyBlock !== undefined ? (blockAnchoredText.get(onlyBlock.id) ?? onlyBlock.text) : cleaned;
  } else {
    const hintLabels: Readonly<Record<PretagBlockHint, string>> =
      DEFAULT_DIRECTOR_PROMPTS.pretag.hintLabels;
    formattedForDirector = blocks
      .map((b) => {
        const tagInfo = b.tagName !== null ? ` tag=<${b.tagName}>` : '';
        return `[BLOCK ${b.id} hint=${b.hint}(${hintLabels[b.hint]})${tagInfo}]\n${b.text}\n[/BLOCK ${b.id}]`;
      })
      .join('\n\n');
    formattedAnchoredForDirector = blocks
      .map((b) => {
        const tagInfo = b.tagName !== null ? ` tag=<${b.tagName}>` : '';
        const body = b.hint === 'probable_prose' ? (blockAnchoredText.get(b.id) ?? b.text) : b.text;
        return `[BLOCK ${b.id} hint=${b.hint}(${hintLabels[b.hint]})${tagInfo}]\n${body}\n[/BLOCK ${b.id}]`;
      })
      .join('\n\n');
  }

  const vfsSections: string[] = [];
  vfsSections.push(
    `# 当前楼层锚点原文（共 ${anchors.length} 个锚点 / ${outline.length} 段 / ${proseChars} 字）`,
  );
  for (const b of blocks) {
    if (b.hint === 'probable_prose') {
      const anchoredBody = blockAnchoredText.get(b.id) ?? b.text;
      if (anchoredBody.length > 0) {
        vfsSections.push(anchoredBody);
      }
    }
  }
  const nonProseBlocks = blocks.filter((b) => b.hint !== 'probable_prose');
  if (nonProseBlocks.length > 0) {
    const hintLabels: Readonly<Record<PretagBlockHint, string>> =
      DEFAULT_DIRECTOR_PROMPTS.pretag.hintLabels;
    vfsSections.push('## 非正文辅助区块');
    for (const b of nonProseBlocks) {
      const tagInfo = b.tagName !== null ? ` tag=<${b.tagName}>` : '';
      vfsSections.push(
        `[BLOCK ${b.id} hint=${b.hint}(${hintLabels[b.hint]})${tagInfo}]\n${b.text}\n[/BLOCK ${b.id}]`,
      );
    }
  }
  const formattedCurrentFloorVfs = vfsSections.join('\n\n');

  return {
    blocks,
    statusClues,
    detectedChoices: [...new Set(detectedChoices)],
    formattedForDirector,
    originalChars: rawText.length,
    formattedChars: formattedForDirector.length,
    anchors,
    anchorMap,
    outline,
    proseChars,
    formattedAnchoredForDirector,
    formattedCurrentFloorVfs,
  };
}
