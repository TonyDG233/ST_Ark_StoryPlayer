/**
 * 对话分页与打字机：分页只消费 M1 `paginate` 的偏移，显示其切片，从不改写原文。
 * 计时器可注入，测试用假时钟推进，不依赖真实时间等待。
 */

import type { Page } from '../core/text/paginate';
import { paginateRichText, type RichTextPage } from '../core/text/rich-text';
import { createTimerClock, type TimerClock } from './internal/clock';
import { renderRichCharsPrefix } from './rich-text-dom';

export interface DialoguePagerOptions {
  doc?: Document;
  container: HTMLElement;
  onAdvance?: (page: Page) => void;
  cps?: number;
  instant?: boolean;
  maxChars?: number;
  maxLines?: number;
  clock?: TimerClock;
}

export interface DialoguePagerState {
  readonly pageIndex: number;
  readonly pages: number;
  readonly revealed: number;
  readonly total: number;
  readonly done: boolean;
  readonly plain: boolean;
}

export interface DialoguePager {
  readonly element: HTMLElement;
  setText(text: string, speaker?: string): void;
  setPlainText(text: string): void;
  next(): void;
  prev(): void;
  autoPlay(ms: number): void;
  stop(): void;
  skip(): void;
  getState(): DialoguePagerState;
  dispose(): void;
}

const DEFAULT_CPS = 30;
const DEFAULT_MAX_CHARS = 120;

export function createDialoguePager(options: DialoguePagerOptions): DialoguePager {
  const { container } = options;
  const doc = options.doc ?? container.ownerDocument;
  const clock = options.clock ?? createTimerClock(doc);
  const cps = Math.max(1, options.cps ?? DEFAULT_CPS);
  const intervalMs = Math.max(1, Math.round(1000 / cps));
  const maxChars = Math.max(1, options.maxChars ?? DEFAULT_MAX_CHARS);
  const instant = options.instant ?? false;

  const element = doc.createElement('div');
  element.className = 'ark-sp-pager';
  const nameElement = doc.createElement('div');
  nameElement.className = 'ark-sp-pager-name';
  const textElement = doc.createElement('div');
  textElement.className = 'ark-sp-pager-text';
  element.append(nameElement, textElement);
  container.appendChild(element);

  let rawText = '';
  let pages: RichTextPage[] = [];
  let pageIndex = 0;
  let revealed = 0;
  let typing = false;
  let plain = false;
  let disposed = false;
  let typeTimer: unknown = null;
  let autoTimer: unknown = null;

  const currentPage = (): RichTextPage | undefined => pages[pageIndex];
  const toPlainPage = (page: RichTextPage): Page => ({
    index: page.index,
    start: page.start,
    end: page.end,
    text: page.text,
  });

  function clearTypeTimer(): void {
    if (typeTimer !== null) {
      clock.clearTimeout(typeTimer);
      typeTimer = null;
    }
  }

  function clearAutoTimer(): void {
    if (autoTimer !== null) {
      clock.clearTimeout(autoTimer);
      autoTimer = null;
    }
  }

  function render(): void {
    if (plain) {
      textElement.textContent = rawText;
      return;
    }
    const page = currentPage();
    if (page === undefined) {
      textElement.replaceChildren();
      return;
    }
    renderRichCharsPrefix(doc, textElement, page.chars, revealed);
  }

  function completeCurrent(): void {
    const page = currentPage();
    if (page === undefined) {
      return;
    }
    clearTypeTimer();
    revealed = page.chars.length;
    typing = false;
    render();
  }

  function scheduleTick(): void {
    typeTimer = clock.setTimeout(() => {
      typeTimer = null;
      tick();
    }, intervalMs);
  }

  function tick(): void {
    if (disposed || plain || !typing) {
      return;
    }
    const page = currentPage();
    if (page === undefined) {
      typing = false;
      return;
    }
    revealed = Math.min(page.chars.length, revealed + 1);
    render();
    if (revealed >= page.chars.length) {
      typing = false;
      return;
    }
    scheduleTick();
  }

  function startPage(): void {
    clearTypeTimer();
    const page = currentPage();
    if (page === undefined) {
      revealed = 0;
      typing = false;
      render();
      return;
    }
    revealed = instant ? page.chars.length : 0;
    typing = !instant && page.chars.length > 0;
    render();
    if (typing) {
      scheduleTick();
    }
  }

  function advanceToNextPage(): void {
    const page = currentPage();
    if (page === undefined) {
      return;
    }
    if (revealed < page.chars.length) {
      completeCurrent();
      return;
    }
    if (pageIndex < pages.length - 1) {
      pageIndex += 1;
      startPage();
      const nextPage = currentPage();
      if (nextPage !== undefined) {
        options.onAdvance?.(toPlainPage(nextPage));
      }
      return;
    }
    options.onAdvance?.(toPlainPage(page));
  }

  function onClick(): void {
    if (disposed || plain) {
      return;
    }
    advanceToNextPage();
  }

  element.addEventListener('click', onClick);

  const pager: DialoguePager = {
    element,
    setText(text, speaker) {
      if (disposed) {
        return;
      }
      clearTypeTimer();
      clearAutoTimer();
      rawText = text;
      plain = false;
      pages =
        text.length === 0 ? [] : paginateRichText(text, { maxChars, maxLines: options.maxLines });
      pageIndex = 0;
      nameElement.textContent = speaker ?? '';
      startPage();
    },
    setPlainText(text) {
      if (disposed) {
        return;
      }
      clearTypeTimer();
      clearAutoTimer();
      rawText = text;
      plain = true;
      pages = [];
      pageIndex = 0;
      revealed = text.length;
      typing = false;
      render();
    },
    next() {
      advanceToNextPage();
    },
    prev() {
      if (disposed || plain || pageIndex === 0) {
        return;
      }
      clearTypeTimer();
      pageIndex -= 1;
      const page = currentPage();
      if (page === undefined) {
        return;
      }
      revealed = page.chars.length;
      typing = false;
      render();
      options.onAdvance?.(toPlainPage(page));
    },
    autoPlay(ms) {
      if (disposed || plain) {
        return;
      }
      clearAutoTimer();
      const delay = Math.max(1, Math.round(ms));
      const step = (): void => {
        if (disposed || plain) {
          return;
        }
        const page = currentPage();
        if (page === undefined) {
          pager.stop();
          return;
        }
        if (revealed < page.chars.length) {
          completeCurrent();
        } else if (pageIndex < pages.length - 1) {
          pageIndex += 1;
          startPage();
          const nextPage = currentPage();
          if (nextPage !== undefined) {
            options.onAdvance?.(toPlainPage(nextPage));
          }
        } else {
          clearAutoTimer();
          return;
        }
        autoTimer = clock.setTimeout(step, delay);
      };
      autoTimer = clock.setTimeout(step, delay);
    },
    stop() {
      clearTypeTimer();
      clearAutoTimer();
      typing = false;
    },
    skip() {
      if (disposed || plain) {
        return;
      }
      clearTypeTimer();
      clearAutoTimer();
      typing = false;
      if (pages.length === 0) {
        return;
      }
      pageIndex = pages.length - 1;
      const page = currentPage();
      if (page === undefined) {
        return;
      }
      revealed = page.chars.length;
      render();
      options.onAdvance?.(toPlainPage(page));
    },
    getState() {
      const page = currentPage();
      const total = page === undefined ? 0 : page.chars.length;
      const done =
        plain || (pages.length > 0 && pageIndex === pages.length - 1 && revealed >= total);
      return {
        pageIndex,
        pages: pages.length,
        revealed,
        total,
        done,
        plain,
      };
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      clearTypeTimer();
      clearAutoTimer();
      element.removeEventListener('click', onClick);
      element.remove();
    },
  };

  return pager;
}
