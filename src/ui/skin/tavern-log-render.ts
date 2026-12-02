/**
 * 酒馆原消息 LOG 富文本纯 DOM 渲染器（零 `innerHTML`、严格防 XSS）：
 * - 围栏代码块（```lang ... ```）默认收起为 `<details>` 抽屉条，展开显示纯文本 `<pre><code>`；
 * - 顶层成对 XML 区块（`<think>` / `<konatan_planning~>` / `<content>` / `<status>` / `<UpdateVariable>` 等）
 *   复用 `block-pretagger.ts` 分类：`probable_prose` / `<content>` 默认展开，非正文块（思考/状态/变量/选项）默认收起；
 * - 普通正文与展开的正文 XML 抽屉内提供轻量 SillyTavern 风格排版：对话引号高亮、粗体、斜体、引用块、标题与分隔线；
 * - 严禁使用 `innerHTML`，全部节点经由 `createElement` + `textContent` / `createTextNode` 构造，天然免疫 XSS。
 */

import { type PretagBlockHint, pretagFloorMessage } from '../../core/director/block-pretagger';

export type TavernLogSegment =
  | {
      readonly kind: 'prose';
      readonly text: string;
    }
  | {
      readonly kind: 'code';
      readonly lang: string;
      readonly code: string;
      readonly lineCount: number;
    }
  | {
      readonly kind: 'xml';
      readonly tagName: string;
      readonly content: string;
      readonly hint: PretagBlockHint;
      readonly defaultOpen: boolean;
      readonly selfClosing: boolean;
    };

const EXPLICIT_PROSE_TAGS = new Set([
  'content',
  'story',
  'prose',
  'narrative',
  'response',
  'text',
  '正文',
  '剧情',
  '故事',
  '回复',
  '本轮用户输入',
  '用户输入',
]);

const INLINE_HTML_SKIP_TAGS = new Set([
  'b',
  'i',
  'u',
  'em',
  'strong',
  'span',
  'a',
  'br',
  'hr',
  'img',
  'font',
  'sup',
  'sub',
  'small',
  'mark',
]);

const HINT_LABELS: Readonly<Record<PretagBlockHint, string>> = {
  probable_prose: '正文内容',
  probable_cot: '思考与规划',
  probable_status: '状态与变量',
  probable_choices: '剧情选项',
};

function classifyXmlBlockForLog(
  tagName: string,
  innerText: string,
): { hint: PretagBlockHint; defaultOpen: boolean } {
  const lower = tagName.toLowerCase();
  if (EXPLICIT_PROSE_TAGS.has(lower)) {
    return { hint: 'probable_prose', defaultOpen: true };
  }
  if (lower === 'script' || lower === 'style') {
    return { hint: 'probable_status', defaultOpen: false };
  }
  const sample = innerText.length > 2000 ? innerText.slice(0, 2000) : innerText;
  const res = pretagFloorMessage(`<${tagName}>${sample}</${tagName}>`);
  const matched =
    res.blocks.find((b) => b.tagName?.toLowerCase() === lower) ?? res.blocks[0] ?? null;
  const hint: PretagBlockHint = matched?.hint ?? 'probable_status';
  return {
    hint,
    defaultOpen: hint === 'probable_prose',
  };
}

function findNextFenceAtOrAfter(
  text: string,
  fromIndex: number,
): {
  start: number;
  end: number;
  lang: string;
  code: string;
} | null {
  const re = /(^|\n)[ \t]*```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)(?:\n[ \t]*```[ \t]*(?=\n|$)|$)/gu;
  re.lastIndex = fromIndex;
  const match = re.exec(text);
  if (match === null) {
    return null;
  }
  const leadLen = match[1]?.length ?? 0;
  const start = match.index + leadLen;
  const end = match.index + match[0].length;
  const lang = (match[2] ?? '').trim();
  const code = (match[3] ?? '').replace(/\n+$/u, '');
  return { start, end, lang, code };
}

function findLeadingOrphanCloseXml(text: string): {
  end: number;
  tagName: string;
  content: string;
} | null {
  const closeRe = /<\/([a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff.:~-]{0,31})\s*>/u;
  const anyTagRe =
    /<\/?[a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff.:~-]{0,31}(?:\s[^<>]*)?\/?>/u;
  const match = closeRe.exec(text);
  if (match === null) {
    return null;
  }
  const tagName = match[1] ?? '';
  if (tagName.length === 0 || INLINE_HTML_SKIP_TAGS.has(tagName.toLowerCase())) {
    return null;
  }
  const prefix = text.slice(0, match.index);
  // 严格限定：确认置顶（文本起始到闭合标签之间非空）且该区间内无任何其他 XML 标签
  if (prefix.trim().length === 0 || anyTagRe.test(prefix)) {
    return null;
  }
  return {
    end: match.index + match[0].length,
    tagName,
    content: prefix,
  };
}

function findNextXmlBlockAtOrAfter(
  text: string,
  fromIndex: number,
): {
  start: number;
  end: number;
  tagName: string;
  content: string;
  selfClosing: boolean;
} | null {
  const openRe = /<([a-zA-Z_\u4e00-\u9fff][a-zA-Z0-9_\u4e00-\u9fff.:~-]{0,31})(\s[^<>]*)?(\/?)>/gu;
  openRe.lastIndex = fromIndex;
  let match = openRe.exec(text);
  while (match !== null) {
    const tagName = match[1] ?? '';
    const lower = tagName.toLowerCase();
    const isSelfClosing = match[3] === '/';
    if (INLINE_HTML_SKIP_TAGS.has(lower)) {
      match = openRe.exec(text);
      continue;
    }
    if (isSelfClosing) {
      return {
        start: match.index,
        end: match.index + match[0].length,
        tagName,
        content: '',
        selfClosing: true,
      };
    }
    const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const closeRe = new RegExp(`</${escapedTag}\\s*>`, 'iu');
    const afterOpen = match.index + match[0].length;
    const closeMatch = closeRe.exec(text.slice(afterOpen));
    if (closeMatch !== null) {
      const content = text.slice(afterOpen, afterOpen + closeMatch.index);
      const end = afterOpen + closeMatch.index + closeMatch[0].length;
      return {
        start: match.index,
        end,
        tagName,
        content,
        selfClosing: false,
      };
    }
    match = openRe.exec(text);
  }
  return null;
}

/** 将酒馆原始楼层文本无损拆分为有序分段（围栏代码块 / 顶层 XML 区块 / 普通正文）。 */
export function parseTavernLogSegments(raw: string): TavernLogSegment[] {
  const text = raw.replace(/\r\n?/gu, '\n');
  const out: TavernLogSegment[] = [];
  let cursor = 0;

  // 置顶仅含闭合标签的 XML 兜底（如开标签在预设 prefill 中）：确认置顶且区间内无其他 XML 时折叠渲染
  const leadingOrphan = findLeadingOrphanCloseXml(text);
  if (leadingOrphan !== null) {
    const { hint, defaultOpen } = classifyXmlBlockForLog(
      leadingOrphan.tagName,
      leadingOrphan.content,
    );
    out.push({
      kind: 'xml',
      tagName: leadingOrphan.tagName,
      content: leadingOrphan.content,
      hint,
      defaultOpen,
      selfClosing: false,
    });
    cursor = leadingOrphan.end;
  }

  while (cursor < text.length) {
    const nextFence = findNextFenceAtOrAfter(text, cursor);
    const nextXml = findNextXmlBlockAtOrAfter(text, cursor);

    if (nextFence === null && nextXml === null) {
      const tail = text.slice(cursor);
      if (tail.trim().length > 0) {
        out.push({ kind: 'prose', text: tail });
      }
      break;
    }

    const pickFence = nextFence !== null && (nextXml === null || nextFence.start <= nextXml.start);

    if (pickFence && nextFence !== null) {
      if (nextFence.start > cursor) {
        const before = text.slice(cursor, nextFence.start);
        if (before.trim().length > 0) {
          out.push({ kind: 'prose', text: before });
        }
      }
      const lineCount = nextFence.code.length === 0 ? 0 : nextFence.code.split('\n').length;
      out.push({
        kind: 'code',
        lang: nextFence.lang || 'text',
        code: nextFence.code,
        lineCount,
      });
      cursor = nextFence.end;
      continue;
    }

    if (nextXml !== null) {
      if (nextXml.start > cursor) {
        const before = text.slice(cursor, nextXml.start);
        if (before.trim().length > 0) {
          out.push({ kind: 'prose', text: before });
        }
      }
      const { hint, defaultOpen } = nextXml.selfClosing
        ? { hint: 'probable_status' as const, defaultOpen: false }
        : classifyXmlBlockForLog(nextXml.tagName, nextXml.content);
      out.push({
        kind: 'xml',
        tagName: nextXml.tagName,
        content: nextXml.content,
        hint,
        defaultOpen,
        selfClosing: nextXml.selfClosing,
      });
      cursor = nextXml.end;
    }
  }

  return out;
}

/** 仅解析行内轻量排版（粗体 / 斜体 / 行内代码 / 对话引号），全部通过 DOM API 安全构造。 */
function appendInlineFormatted(
  doc: Document,
  parent: Node,
  text: string,
  allowQuotes = true,
): void {
  const tokenRe = allowQuotes
    ? /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*|“[^”\n]+”|「[^」\n]+」|『[^』\n]+』|"[^"\n]{2,}")/gu
    : /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*)/gu;

  let last = 0;
  let match = tokenRe.exec(text);
  while (match !== null) {
    if (match.index > last) {
      parent.appendChild(doc.createTextNode(text.slice(last, match.index)));
    }
    const tok = match[0];
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
      const codeEl = doc.createElement('code');
      codeEl.className = 'ark-sp-log-inline-code';
      codeEl.textContent = tok.slice(1, -1);
      parent.appendChild(codeEl);
    } else if (tok.startsWith('**') && tok.endsWith('**') && tok.length >= 4) {
      const strong = doc.createElement('strong');
      strong.className = 'ark-sp-log-bold';
      appendInlineFormatted(doc, strong, tok.slice(2, -2), allowQuotes);
      parent.appendChild(strong);
    } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length >= 2) {
      const em = doc.createElement('em');
      em.className = 'ark-sp-log-italic';
      appendInlineFormatted(doc, em, tok.slice(1, -1), allowQuotes);
      parent.appendChild(em);
    } else if (
      (tok.startsWith('“') && tok.endsWith('”')) ||
      (tok.startsWith('「') && tok.endsWith('」')) ||
      (tok.startsWith('『') && tok.endsWith('』')) ||
      (tok.startsWith('"') && tok.endsWith('"'))
    ) {
      const quote = doc.createElement('span');
      quote.className = 'ark-sp-log-quote';
      appendInlineFormatted(doc, quote, tok, false);
      parent.appendChild(quote);
    } else {
      parent.appendChild(doc.createTextNode(tok));
    }
    last = match.index + tok.length;
    match = tokenRe.exec(text);
  }
  if (last < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(last)));
  }
}

function appendProseMarkdown(doc: Document, container: HTMLElement, rawProse: string): void {
  const lines = rawProse.replace(/\r\n?/gu, '\n').split('\n');
  let paragraphLines: string[] = [];
  let quoteLines: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) return;
    const p = doc.createElement('p');
    p.className = 'ark-sp-log-p';
    for (let i = 0; i < paragraphLines.length; i += 1) {
      if (i > 0) p.appendChild(doc.createElement('br'));
      appendInlineFormatted(doc, p, paragraphLines[i] ?? '');
    }
    container.appendChild(p);
    paragraphLines = [];
  };

  const flushQuote = (): void => {
    if (quoteLines.length === 0) return;
    const bq = doc.createElement('blockquote');
    bq.className = 'ark-sp-log-blockquote';
    for (let i = 0; i < quoteLines.length; i += 1) {
      if (i > 0) bq.appendChild(doc.createElement('br'));
      appendInlineFormatted(doc, bq, quoteLines[i] ?? '');
    }
    container.appendChild(bq);
    quoteLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      flushParagraph();
      flushQuote();
      continue;
    }
    if (/^(?:---+|\*\*\*+|___+)$/u.test(trimmed)) {
      flushParagraph();
      flushQuote();
      const hr = doc.createElement('hr');
      hr.className = 'ark-sp-log-hr';
      container.appendChild(hr);
      continue;
    }
    const headingMatch = /^(#{1,3})\s+(.+)$/u.exec(trimmed);
    if (headingMatch !== null) {
      flushParagraph();
      flushQuote();
      const level = headingMatch[1]?.length ?? 1;
      const heading = doc.createElement('div');
      heading.className = `ark-sp-log-heading ark-sp-log-h${level}`;
      appendInlineFormatted(doc, heading, headingMatch[2] ?? '');
      container.appendChild(heading);
      continue;
    }
    const quoteMatch = /^>\s?(.*)$/u.exec(trimmed);
    if (quoteMatch !== null) {
      flushParagraph();
      quoteLines.push(quoteMatch[1] ?? '');
      continue;
    }
    flushQuote();
    paragraphLines.push(rawLine);
  }

  flushParagraph();
  flushQuote();
}

function buildCodeDrawer(
  doc: Document,
  seg: Extract<TavernLogSegment, { kind: 'code' }>,
): HTMLDetailsElement {
  const details = doc.createElement('details');
  details.className = 'ark-sp-log-drawer ark-sp-log-code-drawer';
  details.open = false;

  const summary = doc.createElement('summary');
  summary.className = 'ark-sp-log-drawer-summary';
  const badge = doc.createElement('span');
  badge.className = 'ark-sp-log-drawer-badge';
  badge.textContent = '代码块';
  const meta = doc.createElement('span');
  meta.className = 'ark-sp-log-drawer-meta';
  meta.textContent = `${seg.lang} · ${seg.lineCount} 行`;
  summary.append(badge, meta);

  const pre = doc.createElement('pre');
  pre.className = 'ark-sp-log-code-pre';
  const code = doc.createElement('code');
  code.textContent = seg.code;
  pre.appendChild(code);

  details.append(summary, pre);
  return details;
}

function buildXmlDrawer(
  doc: Document,
  seg: Extract<TavernLogSegment, { kind: 'xml' }>,
  depth: number,
): HTMLElement {
  if (seg.selfClosing) {
    const chip = doc.createElement('div');
    chip.className = 'ark-sp-log-selfclosing-chip';
    chip.textContent = `<${seg.tagName}/> · 占位标签`;
    return chip;
  }

  const details = doc.createElement('details');
  details.className = `ark-sp-log-drawer ark-sp-log-xml-drawer ark-sp-log-xml-${seg.hint}`;
  details.dataset.arkXmlTag = seg.tagName;
  details.dataset.arkXmlHint = seg.hint;
  details.open = seg.defaultOpen;

  const summary = doc.createElement('summary');
  summary.className = 'ark-sp-log-drawer-summary';
  const tagBadge = doc.createElement('span');
  tagBadge.className = 'ark-sp-log-drawer-badge';
  tagBadge.textContent = `<${seg.tagName}>`;
  const kindMeta = doc.createElement('span');
  kindMeta.className = 'ark-sp-log-drawer-meta';
  const charCount = seg.content.trim().length;
  kindMeta.textContent = `${HINT_LABELS[seg.hint]} · ${charCount} 字`;
  summary.append(tagBadge, kindMeta);

  const body = doc.createElement('div');
  body.className = 'ark-sp-log-drawer-body';

  if (seg.defaultOpen && depth < 2) {
    renderSegmentsInto(doc, body, parseTavernLogSegments(seg.content), depth + 1);
  } else if (seg.hint === 'probable_choices') {
    appendProseMarkdown(doc, body, seg.content);
  } else {
    const pre = doc.createElement('pre');
    pre.className = 'ark-sp-log-raw-pre';
    pre.textContent = seg.content.trim();
    body.appendChild(pre);
  }

  details.append(summary, body);
  return details;
}

function renderSegmentsInto(
  doc: Document,
  container: HTMLElement,
  segments: readonly TavernLogSegment[],
  depth: number,
): void {
  for (const seg of segments) {
    if (seg.kind === 'code') {
      container.appendChild(buildCodeDrawer(doc, seg));
    } else if (seg.kind === 'xml') {
      container.appendChild(buildXmlDrawer(doc, seg, depth));
    } else {
      appendProseMarkdown(doc, container, seg.text);
    }
  }
}

/** 将酒馆原始消息安全渲染进指定容器（纯 DOM，零 `innerHTML`）。 */
export function renderTavernMessageBody(
  doc: Document,
  container: HTMLElement,
  rawText: string,
): void {
  container.replaceChildren();
  const segments = parseTavernLogSegments(rawText);
  if (segments.length === 0) {
    const trimmed = rawText.trim();
    if (trimmed.length > 0) {
      appendProseMarkdown(doc, container, trimmed);
    }
    return;
  }
  renderSegmentsInto(doc, container, segments, 0);
}
