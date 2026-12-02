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
    if (run.color === null && !run.bold && !run.italic && run.size === null) {
      container.appendChild(doc.createTextNode(run.text));
      continue;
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
    container.appendChild(span);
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
