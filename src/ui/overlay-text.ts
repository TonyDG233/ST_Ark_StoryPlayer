/**
 * 叙事覆盖文本层（`Subtitle` 居中字幕 + `Sticker` 多槽屏幕贴字 + `PopupDialog` 弹窗通讯）：
 * - 位于 `.ark-sp-camera` 外层，不受震屏与相机滤镜影响；
 * - 富文本（`<color>`、`<i>`、`<b>`、`<size>`）走统一零 `innerHTML` 安全 DOM 渲染；
 * - 对齐 PC 2.7.91 `AVGStickerTextView` / PRTS `StickerView.ts` 语义：
 *   1. 同 `id` + `multi !== false` 保留首次坐标/字号/宽度/对齐/颜色并追加文本，仅对新增片段逐字打字；
 *   2. 同 `id` 无 `text` 或 `clearStickers()` 清除贴纸；
 *   3. 暴露 `isTyping()` / `finishTyping()` 供点击立即补全打字。
 */

import { parseRichText, type RichChar } from '../core/text/rich-text';
import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';
import { renderRichCharsPrefix, renderRichText } from './rich-text-dom';

export interface OverlayTextRenderOptions {
  readonly text: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly size?: number;
  readonly alignment?: 'left' | 'center' | 'right';
  readonly color?: string;
  readonly delayMs?: number;
  readonly markdownEmphasis?: boolean;
  readonly onTypingComplete?: () => void;
}

export interface StickerRenderOptions extends OverlayTextRenderOptions {
  readonly id: string;
  readonly multi?: boolean;
  readonly durationMs?: number;
}

export interface PopupRenderOptions {
  readonly head?: string;
  readonly avatarUrl?: string | null;
  readonly text: string;
  readonly x?: number;
  readonly y?: number;
  readonly style?: string;
  readonly markdownEmphasis?: boolean;
}

export interface OverlayTextLayerOptions {
  readonly clock?: TimerClock;
  readonly reducedMotion?: boolean;
  readonly onTypingComplete?: () => void;
}

export interface OverlayTextLayer {
  readonly element: HTMLElement;
  setSubtitle(options: OverlayTextRenderOptions | null, instant?: boolean): void;
  setSticker(id: string, options: StickerRenderOptions | null, instant?: boolean): void;
  clearStickers(): void;
  setPopup(options: PopupRenderOptions | null): void;
  clearAll(): void;
  isTyping(): boolean;
  finishTyping(): boolean;
  getSubtitleText(): string;
  getStickerIds(): string[];
  getStickerText(id: string): string;
  dispose(): void;
}

const DEFAULT_OVERLAY_TYPE_DELAY_MS = 40;

interface OverlayBoxStyle {
  x: number;
  y: number;
  width: number;
  size: number;
  alignment: 'left' | 'center' | 'right';
  color?: string;
}

interface StickerRecord {
  readonly node: HTMLElement;
  style: OverlayBoxStyle;
  delayMs: number;
  chars: RichChar[];
  revealed: number;
  typing: boolean;
  timer: unknown;
  onComplete?: () => void;
}

/** 将常见 Unity 富文本标签（`<color>`/`<i>`/`<b>`/`<size>`）安全解析为 DOM 片段，绝不使用 innerHTML。 */
export function renderSafeRichText(doc: Document, container: HTMLElement, raw: string): void {
  renderRichText(doc, container, raw);
}

function applyOverlayBox(el: HTMLElement, style: OverlayBoxStyle): void {
  el.style.left = `${style.x}px`;
  el.style.top = `${style.y}px`;
  el.style.width = `${style.width}px`;
  el.style.fontSize = `${style.size}px`;
  el.style.textAlign = style.alignment;
  if (style.color !== undefined) {
    el.style.color = style.color;
  } else {
    el.style.removeProperty('color');
  }
}

export function createOverlayTextLayer(
  doc: Document,
  layerOptions: OverlayTextLayerOptions = {},
): OverlayTextLayer {
  const clock = layerOptions.clock ?? createTimerClock(doc);
  const reduced = layerOptions.reducedMotion ?? prefersReducedMotion(doc);

  const element = doc.createElement('div');
  element.className = 'ark-sp-overlay-text';

  const subtitleEl = doc.createElement('div');
  subtitleEl.className = 'ark-sp-subtitle';
  subtitleEl.hidden = true;

  const stickersEl = doc.createElement('div');
  stickersEl.className = 'ark-sp-stickers';

  const popupEl = doc.createElement('aside');
  popupEl.className = 'ark-sp-popup';
  popupEl.hidden = true;

  const popupAvatar = doc.createElement('div');
  popupAvatar.className = 'ark-sp-popup-avatar';
  const popupBody = doc.createElement('div');
  popupBody.className = 'ark-sp-popup-body';
  popupEl.append(popupAvatar, popupBody);

  element.append(subtitleEl, stickersEl, popupEl);

  const stickers = new Map<string, StickerRecord>();
  let subtitleText = '';
  let subtitleChars: RichChar[] = [];
  let subtitleRevealed = 0;
  let subtitleTyping = false;
  let subtitleTimer: unknown = null;
  let subtitleOnComplete: (() => void) | undefined;
  let disposed = false;

  function clearSubtitleTimer(): void {
    if (subtitleTimer !== null) {
      clock.clearTimeout(subtitleTimer);
      subtitleTimer = null;
    }
  }

  function clearStickerTimer(rec: StickerRecord): void {
    if (rec.timer !== null) {
      clock.clearTimeout(rec.timer);
      rec.timer = null;
    }
  }

  function finishSubtitleTypingInternal(notifyLayer: boolean): boolean {
    if (!subtitleTyping) {
      return false;
    }
    clearSubtitleTimer();
    subtitleTyping = false;
    subtitleRevealed = subtitleChars.length;
    renderRichCharsPrefix(doc, subtitleEl, subtitleChars, subtitleRevealed);
    const cb = subtitleOnComplete;
    subtitleOnComplete = undefined;
    cb?.();
    if (notifyLayer) {
      layerOptions.onTypingComplete?.();
    }
    return true;
  }

  function finishStickerRecord(rec: StickerRecord, notifyLayer: boolean): boolean {
    if (!rec.typing) {
      return false;
    }
    clearStickerTimer(rec);
    rec.typing = false;
    rec.revealed = rec.chars.length;
    renderRichCharsPrefix(doc, rec.node, rec.chars, rec.revealed);
    const cb = rec.onComplete;
    rec.onComplete = undefined;
    cb?.();
    if (notifyLayer) {
      layerOptions.onTypingComplete?.();
    }
    return true;
  }

  function clearStickers(): void {
    for (const rec of stickers.values()) {
      clearStickerTimer(rec);
      rec.node.remove();
    }
    stickers.clear();
  }

  return {
    element,
    setSubtitle(options, instant = false) {
      clearSubtitleTimer();
      subtitleTyping = false;
      subtitleOnComplete = undefined;
      if (options === null || options.text.length === 0) {
        subtitleText = '';
        subtitleChars = [];
        subtitleRevealed = 0;
        subtitleEl.hidden = true;
        subtitleEl.replaceChildren();
        return;
      }
      const parsed = parseRichText(options.text, {
        markdownEmphasis: options.markdownEmphasis === true,
      });
      subtitleText = parsed.plainText;
      subtitleChars = [...parsed.chars];
      applyOverlayBox(subtitleEl, {
        x: options.x ?? 300,
        y: options.y ?? 350,
        width: options.width ?? 680,
        size: options.size ?? 24,
        alignment: options.alignment ?? 'center',
        ...(options.color === undefined ? {} : { color: options.color }),
      });
      subtitleEl.hidden = false;

      const delayMs = instant || reduced ? 0 : (options.delayMs ?? DEFAULT_OVERLAY_TYPE_DELAY_MS);
      if (delayMs <= 0 || subtitleChars.length === 0) {
        subtitleRevealed = subtitleChars.length;
        renderRichCharsPrefix(doc, subtitleEl, subtitleChars, subtitleRevealed);
        options.onTypingComplete?.();
        return;
      }

      subtitleRevealed = 0;
      subtitleTyping = true;
      subtitleOnComplete = options.onTypingComplete;
      renderRichCharsPrefix(doc, subtitleEl, subtitleChars, 0);

      const tick = (): void => {
        if (disposed || !subtitleTyping) {
          return;
        }
        subtitleRevealed = Math.min(subtitleChars.length, subtitleRevealed + 1);
        renderRichCharsPrefix(doc, subtitleEl, subtitleChars, subtitleRevealed);
        if (subtitleRevealed >= subtitleChars.length) {
          finishSubtitleTypingInternal(true);
          return;
        }
        subtitleTimer = clock.setTimeout(tick, delayMs);
      };
      subtitleTimer = clock.setTimeout(tick, delayMs);
    },
    setSticker(id, options, instant = false) {
      if (options === null || options.text.length === 0) {
        const existing = stickers.get(id);
        if (existing !== undefined) {
          clearStickerTimer(existing);
          existing.node.remove();
          stickers.delete(id);
        }
        return;
      }
      if (options.multi === false) {
        clearStickers();
      }
      const existing = stickers.get(id);
      const parsedNew = parseRichText(options.text, {
        markdownEmphasis: options.markdownEmphasis === true,
      });

      let rec: StickerRecord;
      let startRevealed = 0;

      if (existing !== undefined && options.multi !== false) {
        // 原版 AVGStickerTextView.AppendText：继承既有坐标/样式与打字间隔，仅对新追加片段逐字打字。
        clearStickerTimer(existing);
        const prevCount = existing.chars.length;
        existing.style = {
          x: options.x ?? existing.style.x,
          y: options.y ?? existing.style.y,
          width: options.width ?? existing.style.width,
          size: options.size ?? existing.style.size,
          alignment: options.alignment ?? existing.style.alignment,
          ...((options.color ?? existing.style.color) === undefined
            ? {}
            : { color: options.color ?? existing.style.color }),
        };
        if (options.delayMs !== undefined) {
          existing.delayMs = options.delayMs;
        }
        existing.chars = [...existing.chars, ...parsedNew.chars];
        startRevealed = prevCount;
        rec = existing;
      } else {
        if (existing !== undefined) {
          clearStickerTimer(existing);
          existing.node.remove();
          stickers.delete(id);
        }
        const node = doc.createElement('div');
        node.className = 'ark-sp-sticker';
        node.dataset.stickerId = id;
        stickersEl.appendChild(node);
        rec = {
          node,
          style: {
            x: options.x ?? 300,
            y: options.y ?? 350,
            width: options.width ?? 680,
            size: options.size ?? 24,
            alignment: options.alignment ?? 'center',
            ...(options.color === undefined ? {} : { color: options.color }),
          },
          delayMs: options.delayMs ?? DEFAULT_OVERLAY_TYPE_DELAY_MS,
          chars: [...parsedNew.chars],
          revealed: 0,
          typing: false,
          timer: null,
        };
        stickers.set(id, rec);
      }

      applyOverlayBox(rec.node, rec.style);

      const delayMs = instant || reduced ? 0 : rec.delayMs;
      if (delayMs <= 0 || startRevealed >= rec.chars.length) {
        rec.typing = false;
        rec.revealed = rec.chars.length;
        rec.onComplete = undefined;
        renderRichCharsPrefix(doc, rec.node, rec.chars, rec.revealed);
        options.onTypingComplete?.();
        return;
      }

      rec.revealed = startRevealed;
      rec.typing = true;
      rec.onComplete = options.onTypingComplete;
      renderRichCharsPrefix(doc, rec.node, rec.chars, rec.revealed);

      const tick = (): void => {
        if (disposed || !rec.typing) {
          return;
        }
        rec.revealed = Math.min(rec.chars.length, rec.revealed + 1);
        renderRichCharsPrefix(doc, rec.node, rec.chars, rec.revealed);
        if (rec.revealed >= rec.chars.length) {
          finishStickerRecord(rec, true);
          return;
        }
        rec.timer = clock.setTimeout(tick, delayMs);
      };
      rec.timer = clock.setTimeout(tick, delayMs);
    },
    clearStickers,
    setPopup(options) {
      if (options === null || options.text.length === 0) {
        popupEl.hidden = true;
        popupAvatar.replaceChildren();
        popupBody.replaceChildren();
        return;
      }
      popupAvatar.replaceChildren();
      if (options.avatarUrl !== undefined && options.avatarUrl !== null) {
        const img = doc.createElement('img');
        img.src = options.avatarUrl;
        img.alt = options.head ?? '';
        img.className = 'ark-sp-popup-avatar-img';
        popupAvatar.appendChild(img);
      } else {
        const badge = doc.createElement('span');
        badge.className = 'ark-sp-popup-avatar-badge';
        const label = (options.head ?? 'COMM').replace(/^\$?avatar_/iu, '').slice(0, 6);
        badge.textContent = label.toUpperCase();
        popupAvatar.appendChild(badge);
      }
      renderRichText(doc, popupBody, options.text, undefined, {
        markdownEmphasis: options.markdownEmphasis === true,
      });
      if (options.x !== undefined || options.y !== undefined) {
        popupEl.style.left = `${Math.max(40, Math.min(820, 640 + (options.x ?? 0) - 210))}px`;
        popupEl.style.top = `${Math.max(72, Math.min(460, 260 - (options.y ?? 0)))}px`;
        popupEl.style.removeProperty('right');
      } else {
        popupEl.style.removeProperty('left');
        popupEl.style.top = '92px';
        popupEl.style.right = '48px';
      }
      popupEl.hidden = false;
    },
    clearAll() {
      clearSubtitleTimer();
      subtitleText = '';
      subtitleChars = [];
      subtitleRevealed = 0;
      subtitleTyping = false;
      subtitleOnComplete = undefined;
      subtitleEl.hidden = true;
      subtitleEl.replaceChildren();
      clearStickers();
      popupEl.hidden = true;
      popupAvatar.replaceChildren();
      popupBody.replaceChildren();
    },
    isTyping() {
      if (subtitleTyping) {
        return true;
      }
      for (const rec of stickers.values()) {
        if (rec.typing) {
          return true;
        }
      }
      return false;
    },
    finishTyping() {
      let finished = finishSubtitleTypingInternal(false);
      for (const rec of stickers.values()) {
        if (finishStickerRecord(rec, false)) {
          finished = true;
        }
      }
      return finished;
    },
    getSubtitleText() {
      return subtitleText;
    },
    getStickerIds() {
      return Array.from(stickers.keys());
    },
    getStickerText(id) {
      const rec = stickers.get(id);
      if (rec === undefined) {
        return '';
      }
      return rec.chars.map((c) => c.char).join('');
    },
    dispose() {
      disposed = true;
      clearSubtitleTimer();
      clearStickers();
      element.remove();
    },
  };
}
