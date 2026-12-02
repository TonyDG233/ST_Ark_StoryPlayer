/**
 * Unity 富文本安全 DOM 渲染层（ZERO `innerHTML`，100% XSS 安全）：
 * 统一服务于主对白、LOG 历史、Decision 选项、Subtitle、Sticker、PopupDialog、AnimText 与内部对白回退。
 */

import {
  type ParsedRichText,
  type ParseRichTextOptions,
  parseRichText,
  type RichChar,
  type RichRun,
  sliceRichRuns,
} from '../core/text/rich-text';

function isPlainRun(run: RichRun): boolean {
  return run.color === null && !run.bold && !run.italic && run.size === null;
}

function createRunNode(doc: Document, run: RichRun): Node {
  if (isPlainRun(run)) {
    return doc.createTextNode(run.text);
  }
  const span = doc.createElement('span');
  if (run.color !== null) {
    span.style.color = run.color;
  }
  if (run.bold) {
    span.style.fontWeight = '700';
  }
  if (run.italic) {
    span.style.fontStyle = 'italic';
    if (run.color === null) {
      span.className = 'ark-sp-rich-italic';
    }
  }
  if (run.size !== null) {
    span.style.fontSize = `${run.size}px`;
  }
  span.textContent = run.text;
  return span;
}

function nodeMatchesRunStyle(node: Node, run: RichRun): boolean {
  if (isPlainRun(run)) {
    return node.nodeType === 3;
  }
  if (node.nodeType !== 1) {
    return false;
  }
  const el = node as HTMLElement;
  if (el.tagName !== 'SPAN') {
    return false;
  }
  const wantColor = run.color ?? '';
  const wantWeight = run.bold ? '700' : '';
  const wantItalic = run.italic ? 'italic' : '';
  const wantSize = run.size !== null ? `${run.size}px` : '';
  const wantClass = run.italic && run.color === null ? 'ark-sp-rich-italic' : '';
  return (
    el.style.color === wantColor &&
    el.style.fontWeight === wantWeight &&
    el.style.fontStyle === wantItalic &&
    el.style.fontSize === wantSize &&
    el.className === wantClass
  );
}

/** 将折叠后的富文本样式片段安全渲染到目标容器。 */
export function renderRichRuns(
  doc: Document,
  container: HTMLElement,
  runs: readonly RichRun[],
): void {
  container.replaceChildren();
  for (const run of runs) {
    if (run.text.length === 0) {
      continue;
    }
    container.appendChild(createRunNode(doc, run));
  }
}

/**
 * 增量就地更新富文本 DOM（打字机热路径专用）：
 * 仅修改文本内容变化的尾部 TextNode 或追加新样式片段，彻底避免每字 `replaceChildren()` 触发移动端整层重排重绘。
 */
export function updateRichRunsIncremental(
  doc: Document,
  container: HTMLElement,
  runs: readonly RichRun[],
): void {
  const nonEmpty: RichRun[] = [];
  for (const run of runs) {
    if (run.text.length > 0) {
      nonEmpty.push(run);
    }
  }
  const children = container.childNodes;
  // 若节点数变少或前缀样式结构不匹配，回退全量重建
  if (children.length > nonEmpty.length) {
    renderRichRuns(doc, container, nonEmpty);
    return;
  }
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const run = nonEmpty[i];
    if (node === undefined || run === undefined || !nodeMatchesRunStyle(node, run)) {
      renderRichRuns(doc, container, nonEmpty);
      return;
    }
    if (node.nodeType === 3) {
      const textNode = node as Text;
      if (textNode.data !== run.text) {
        textNode.data = run.text;
      }
    } else {
      const first = node.firstChild;
      if (first !== null && first.nodeType === 3 && node.childNodes.length === 1) {
        const textNode = first as Text;
        if (textNode.data !== run.text) {
          textNode.data = run.text;
        }
      } else if (node.textContent !== run.text) {
        node.textContent = run.text;
      }
    }
  }
  for (let i = children.length; i < nonEmpty.length; i += 1) {
    const run = nonEmpty[i];
    if (run !== undefined) {
      container.appendChild(createRunNode(doc, run));
    }
  }
}

/** 渲染 `RichChar[]` 的前 `visibleCount` 个可见字符（打字机专用，绝不拆断 XML 标签）。 */
export function renderRichCharsPrefix(
  doc: Document,
  container: HTMLElement,
  chars: readonly RichChar[],
  visibleCount: number = chars.length,
): void {
  renderRichRuns(doc, container, sliceRichRuns(chars, 0, visibleCount));
}

/** 解析并安全渲染 Unity 富文本字符串；支持可选 `visibleCount` 做打字机截断与可选 Markdown 强调。 */
export function renderRichText(
  doc: Document,
  container: HTMLElement,
  raw: string,
  visibleCount?: number,
  options?: ParseRichTextOptions,
): ParsedRichText {
  const parsed = parseRichText(raw, options);
  if (visibleCount === undefined || visibleCount >= parsed.chars.length) {
    renderRichRuns(doc, container, parsed.runs);
  } else {
    renderRichCharsPrefix(doc, container, parsed.chars, visibleCount);
  }
  return parsed;
}
