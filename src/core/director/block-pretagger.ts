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
  readonly rawText: string;
  readonly originalChars: number;
  readonly truncated: boolean;
}

export interface ProseLine {
  readonly lineNumber: number;
  readonly id: string;
  readonly text: string;
  readonly blockId: string;
  readonly charCount: number;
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
  readonly lineNumber: number;
  readonly lineId: string;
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
  /** 纯自然段行号序列（L001..LNNN，零引号切碎、零改写原文）。 */
  readonly lines: readonly ProseLine[];
  /** O(1) 行号查找表（键为 `L001`..`LNNN`）。 */
  readonly lineMap: Readonly<Record<string, ProseLine>>;
  /** 兼容别名：1:1 对应自然段行号（L001..LNNN）。 */
  readonly anchors: readonly ProseAnchor[];
  /** 兼容别名：O(1) 查找表。 */
  readonly anchorMap: Readonly<Record<string, ProseAnchor>>;
  /** 按自然段聚合的轻量目录大纲（供长楼规划与分批阅读）。 */
  readonly outline: readonly ProseOutlineItem[];
  /** 所有 probable_prose 正文块的总字符数。 */
  readonly proseChars: number;
  /** 纯自然段行号视图（`L001 | ...`，用于直出与分段编剧，零改写原文）。 */
  readonly formattedLinesForDirector: string;
  /** 兼容别名：等同于 `formattedLinesForDirector`。 */
  readonly formattedAnchoredForDirector: string;
  /** 挂载至 `/current/floor.md` 的纯自然段行号全量楼层视图（`L001 | ...`）。 */
  readonly formattedCurrentFloorVfs: string;
  /** 挂载至 `/current/meta.md` 的完整未截断 CoT / 状态栏 / 变量原始文本（空字符串表示无辅助元信息）。 */
  readonly formattedCurrentMetaVfs: string;
  /** 是否存在非空 `/current/meta.md`。 */
  readonly hasMetaVfs: boolean;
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
  '思考',
  '思路',
  '规划',
  '推演',
  '草稿',
  '思维',
  '反思',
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
  'weizhi',
  'summary',
  'recap',
  'review',
  'comment',
  'comments',
  'eval',
  'evaluation',
  'feedback',
  'meta',
  'note',
  'notes',
  'guide',
  'hint',
  '状态',
  '状态栏',
  '变量',
  '位置',
  '摘要',
  '总结',
  '概括',
  '记忆',
  '存档',
  '属性',
  '面板',
  '系统提示',
  '设定',
  '吐槽',
  '点评',
  '评价',
  '感想',
  '前情提要',
  '前情回顾',
]);

const CHOICE_TAGS = new Set([
  'options',
  'choices',
  'choice',
  'actions',
  'branch',
  'branches',
  '选项',
  '分支',
  '行动选项',
  '可选行动',
]);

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

const OUTLINE_PREVIEW_CHARS = 36;

export function formatLineId(lineNumber: number): string {
  return `L${String(lineNumber).padStart(3, '0')}`;
}

function buildProseLinesAndOutline(blocks: readonly PretaggedBlock[]): {
  lines: ProseLine[];
  lineMap: Record<string, ProseLine>;
  anchors: ProseAnchor[];
  anchorMap: Record<string, ProseAnchor>;
  outline: ProseOutlineItem[];
  proseChars: number;
  blockLineText: Map<string, string>;
} {
  const lines: ProseLine[] = [];
  const lineMap: Record<string, ProseLine> = {};
  const anchors: ProseAnchor[] = [];
  const anchorMap: Record<string, ProseAnchor> = {};
  const outline: ProseOutlineItem[] = [];
  const blockLineText = new Map<string, string>();
  let lineSeq = 0;
  let proseChars = 0;

  for (const block of blocks) {
    if (block.hint !== 'probable_prose') {
      continue;
    }
    proseChars += block.rawText.length;
    const rawParagraphs = block.rawText
      .split(/\r?\n+/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const renderedParagraphs: string[] = [];

    for (const para of rawParagraphs) {
      const paragraphIndex = lineSeq;
      lineSeq += 1;
      const id = formatLineId(lineSeq);
      const proseLine: ProseLine = {
        lineNumber: lineSeq,
        id,
        text: para,
        blockId: block.id,
        charCount: para.length,
      };
      lines.push(proseLine);
      lineMap[id] = proseLine;

      const anchor: ProseAnchor = {
        id,
        text: para,
        blockId: block.id,
        paragraphIndex,
        isQuotedDialogue: false,
        charCount: para.length,
      };
      anchors.push(anchor);
      anchorMap[id] = anchor;

      const singleLine = para.replace(/\s+/gu, ' ');
      const preview =
        singleLine.length > OUTLINE_PREVIEW_CHARS
          ? `${singleLine.slice(0, OUTLINE_PREVIEW_CHARS)}…`
          : singleLine;
      outline.push({
        paragraphIndex,
        lineNumber: lineSeq,
        lineId: id,
        blockId: block.id,
        startAnchor: id,
        endAnchor: id,
        anchorCount: 1,
        charCount: para.length,
        preview,
      });
      renderedParagraphs.push(`${id} | ${para}`);
    }

    blockLineText.set(block.id, renderedParagraphs.join('\n'));
  }

  return { lines, lineMap, anchors, anchorMap, outline, proseChars, blockLineText };
}

function buildCurrentMetaVfsMarkdown(
  blocks: readonly PretaggedBlock[],
  variables?: unknown,
): string {
  const sections: string[] = [];
  for (const block of blocks) {
    if (block.hint !== 'probable_cot' && block.hint !== 'probable_status') {
      continue;
    }
    const label = block.hint === 'probable_cot' ? '思考链原文' : '状态栏/元信息原文';
    const tagPart = block.tagName !== null ? ` <${block.tagName}>` : '';
    sections.push(
      `## [${block.id}] ${label}${tagPart}（${block.originalChars} 字）\n${block.rawText}`,
    );
  }
  if (variables !== undefined && variables !== null) {
    try {
      const rawJson =
        typeof variables === 'string' ? variables.trim() : JSON.stringify(variables, null, 2);
      if (rawJson.length > 0 && rawJson !== '{}' && rawJson !== '[]') {
        sections.push(`## [variables] 宿主变量快照\n${rawJson}`);
      }
    } catch {
      // 忽略不可序列化的变量
    }
  }
  if (sections.length === 0) {
    return '';
  }
  return [
    '# 当前楼层辅助元信息（完整未截断 CoT / 状态栏 / 变量，严禁朗读，仅作场景/衣着/伤势/天气参考）',
    '',
    ...sections,
  ].join('\n\n');
}

/**
 * 扫描并预分类单楼原始消息（非破坏：纯自然段行号 `L001..LNNN` 零改写原文，
 * 完整保留 CoT / 状态栏原始文本挂载至 `/current/meta.md`，选项块仅作弱提示不拦截）。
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
      rawText: trimmed,
      originalChars: trimmed.length,
      truncated,
    });
  }

  // 0) 置顶无开合仅闭合 XML 兜底（如预设 prefill 开标签导致回复以 `...</konatan_planning~>` 开头）：
  // 严格限定：从文本开头至首个闭合标签 `</tag>` 之间非空且不含任何其他 XML 标签。
  let lastIndex = 0;
  const leadingCloseRe = /<\/([a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff~.-]{0,31})\s*>/u;
  const anyXmlTagRe =
    /<\/?[a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff~.-]{0,31}(?:\s[^<>]*)?\/?>/u;
  const leadingClose = leadingCloseRe.exec(cleaned);
  if (leadingClose !== null) {
    const orphanTag = leadingClose[1] ?? '';
    const orphanPrefix = cleaned.slice(0, leadingClose.index);
    if (orphanTag.length > 0 && orphanPrefix.trim().length > 0 && !anyXmlTagRe.test(orphanPrefix)) {
      const classified = classifyTaggedBlock(orphanTag, orphanPrefix, customFoldTagSet);
      if (classified.choices.length > 0) {
        detectedChoices.push(...classified.choices);
      }
      if (classified.hint === 'probable_prose') {
        const split = splitTrailingChoiceBlock(orphanPrefix);
        pushBlock(orphanTag, 'probable_prose', classified.reason, split.mainText);
        if (split.choiceBlock !== null) {
          detectedChoices.push(...split.choices);
          pushBlock(
            orphanTag,
            'probable_choices',
            '正文尾段编号选项列表，疑似玩家选项（弱提示）',
            split.choiceBlock,
          );
        }
      } else {
        pushBlock(orphanTag, classified.hint, classified.reason, orphanPrefix);
      }
      lastIndex = leadingClose.index + leadingClose[0].length;
    }
  }

  // 解析顶层成对 XML/HTML 块及自闭合占位标签（兼容中文标签名及含 ~ / . 等扩展字符的酒馆预设自定义标签），同时完整保留标签外的裸文本
  const topTagRe =
    /<([a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff~.-]{0,31})(?:\s[^<>]*)?\/>|<([a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff~.-]{0,31})(?:\s[^<>]*)?>([\s\S]*?)<\/\2\s*>/gu;

  topTagRe.lastIndex = lastIndex;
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
        pushBlock(
          null,
          'probable_choices',
          '尾段编号选项列表，疑似玩家选项（弱提示）',
          split.choiceBlock,
        );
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
            '正文尾段编号选项列表，疑似玩家选项（弱提示）',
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
      pushBlock(
        null,
        'probable_choices',
        '尾段编号选项列表，疑似玩家选项（弱提示）',
        split.choiceBlock,
      );
    }
  }

  // 消歧规则：排除显眼思维链/状态/选项后，若存在多个正文候选块且存在占主体篇幅（≥ 55%）的主正文块，
  // 其余较短的未知 XML 标签块（如未入表的位置锚定、总结、点评、引导块）不再标为正文候选，
  // 统一降级为非正文元信息（保留进 /current/meta.md 与状态线索提取，绝不编入 L001..LNNN 强迫朗读）。
  const proseCandidateIndices: number[] = [];
  let totalProseCandidateChars = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b?.hint === 'probable_prose') {
      proseCandidateIndices.push(i);
      totalProseCandidateChars += b.originalChars;
    }
  }
  if (proseCandidateIndices.length >= 2 && totalProseCandidateChars > 0) {
    let primaryIdx = proseCandidateIndices[0] ?? 0;
    for (const idx of proseCandidateIndices) {
      if ((blocks[idx]?.originalChars ?? 0) > (blocks[primaryIdx]?.originalChars ?? 0)) {
        primaryIdx = idx;
      }
    }
    const primaryBlock = blocks[primaryIdx];
    if (
      primaryBlock !== undefined &&
      primaryBlock.originalChars >= totalProseCandidateChars * 0.55
    ) {
      for (const idx of proseCandidateIndices) {
        if (idx === primaryIdx) continue;
        const other = blocks[idx];
        if (other === undefined || other.tagName === null) continue;
        if (other.originalChars < primaryBlock.originalChars * 0.45 || other.originalChars < 600) {
          statusTexts.push(other.rawText);
          const plain = stripHtmlTagsLight(other.rawText);
          let display = plain.length > 0 ? plain : other.rawText;
          let truncated = false;
          if (display.length > MAX_STATUS_PREVIEW_CHARS) {
            display =
              display.slice(0, MAX_STATUS_PREVIEW_CHARS) +
              renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.pretag.statusFoldSuffix, {
                chars: other.rawText.length,
              });
            truncated = true;
          }
          blocks[idx] = {
            ...other,
            hint: 'probable_status',
            reason: `非主正文未知 XML 标签 <${other.tagName}>（已存在主正文块），降级为元信息参考`,
            text: display,
            truncated,
          };
        }
      }
    }
  }

  // 安全兜底：若整条消息没有任何块被标为 probable_prose，把清洗后原文作为保底正文呈现给 AI 裁定
  if (blocks.length === 0 && cleaned.length > 0) {
    pushBlock(null, 'probable_prose', '兜底正文候选', cleaned);
  }

  const statusClues = extractStatusSceneClues(variables, statusTexts);
  const { lines, lineMap, anchors, anchorMap, outline, proseChars, blockLineText } =
    buildProseLinesAndOutline(blocks);
  const formattedCurrentMetaVfs = buildCurrentMetaVfsMarkdown(blocks, variables);
  const hasMetaVfs = formattedCurrentMetaVfs.length > 0;

  const hasMixedBlocks =
    blocks.length > 1 || blocks.some((b) => b.hint !== 'probable_prose' || b.tagName !== null);

  let formattedForDirector: string;
  if (!hasMixedBlocks) {
    formattedForDirector = blocks[0]?.text ?? cleaned;
  } else {
    const hintLabels: Readonly<Record<PretagBlockHint, string>> =
      DEFAULT_DIRECTOR_PROMPTS.pretag.hintLabels;
    formattedForDirector = blocks
      .map((b) => {
        const tagInfo = b.tagName !== null ? ` tag=<${b.tagName}>` : '';
        return `[BLOCK ${b.id} hint=${b.hint}(${hintLabels[b.hint]})${tagInfo}]\n${b.text}\n[/BLOCK ${b.id}]`;
      })
      .join('\n\n');
  }

  const lineParts: string[] = [];
  for (const b of blocks) {
    if (b.hint === 'probable_prose') {
      const body = blockLineText.get(b.id) ?? '';
      if (body.length > 0) {
        lineParts.push(body);
      }
    }
  }
  const choiceBlocks = blocks.filter((b) => b.hint === 'probable_choices');
  if (choiceBlocks.length > 0) {
    const choiceText = choiceBlocks.map((b) => b.rawText).join('\n');
    lineParts.push(
      `[可选：疑似玩家选项区块（仅供参考，若属剧情选项可转为终拍 decision）]\n${choiceText}`,
    );
  }
  const formattedLinesForDirector = lineParts.length > 0 ? lineParts.join('\n\n') : cleaned;
  const formattedAnchoredForDirector = formattedLinesForDirector;

  const vfsSections: string[] = [];
  const lastLineId = lines[lines.length - 1]?.id ?? 'L000';
  vfsSections.push(
    `# 当前楼层正文（共 ${lines.length} 段 L001..${lastLineId} / ${proseChars} 字）`,
  );
  for (const b of blocks) {
    if (b.hint === 'probable_prose') {
      const lineBody = blockLineText.get(b.id) ?? '';
      if (lineBody.length > 0) {
        vfsSections.push(lineBody);
      }
    }
  }
  if (choiceBlocks.length > 0) {
    vfsSections.push(
      `## 疑似玩家选项（弱提示，若属剧情选项可转为终拍 decision）\n${choiceBlocks.map((b) => b.rawText).join('\n\n')}`,
    );
  }
  const formattedCurrentFloorVfs = vfsSections.join('\n\n');

  return {
    blocks,
    statusClues,
    detectedChoices: [...new Set(detectedChoices)],
    formattedForDirector,
    originalChars: rawText.length,
    formattedChars: formattedForDirector.length,
    lines,
    lineMap,
    anchors,
    anchorMap,
    outline,
    proseChars,
    formattedLinesForDirector,
    formattedAnchoredForDirector,
    formattedCurrentFloorVfs,
    formattedCurrentMetaVfs,
    hasMetaVfs,
  };
}
