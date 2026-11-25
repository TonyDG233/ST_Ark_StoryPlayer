/**
 * 叙事覆盖文本层（`Subtitle` 居中字幕 + `Sticker` 多槽屏幕贴字 + `PopupDialog` 弹窗通讯）：
 * - 位于 `.ark-sp-camera` 外层，不受震屏与相机滤镜影响；
 * - 富文本（`<color=#hex>...</color>`、`<i>`、`<b>`）走安全 DOM 节点构建，绝不使用 `innerHTML`。
 */

export interface OverlayTextRenderOptions {
  readonly text: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly size?: number;
  readonly alignment?: 'left' | 'center' | 'right';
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
}

export interface OverlayTextLayer {
  readonly element: HTMLElement;
  setSubtitle(options: OverlayTextRenderOptions | null): void;
  setSticker(id: string, options: StickerRenderOptions | null): void;
  clearStickers(): void;
  setPopup(options: PopupRenderOptions | null): void;
  clearAll(): void;
  getSubtitleText(): string;
  getStickerIds(): string[];
  dispose(): void;
}

/** 将常见 Unity 富文本标签（`<color=#hex>`/`<i>`/`<b>`）安全解析为 DOM 片段，绝不使用 innerHTML。 */
export function renderSafeRichText(doc: Document, container: HTMLElement, raw: string): void {
  container.replaceChildren();
  const tokenRe = /<(\/?)(color(?:=([^>\s]+))?|i|b)>/giu;
  const stack: Array<{ tag: string; color?: string }> = [];
  let lastIndex = 0;

  const appendSegment = (segment: string): void => {
    if (segment.length === 0) {
      return;
    }
    if (stack.length === 0) {
      container.appendChild(doc.createTextNode(segment));
      return;
    }
    const span = doc.createElement('span');
    for (const frame of stack) {
      if (frame.tag === 'i') {
        span.style.fontStyle = 'italic';
      } else if (frame.tag === 'b') {
        span.style.fontWeight = '700';
      } else if (frame.tag === 'color' && frame.color !== undefined) {
        if (/^#[0-9a-fA-F]{3,8}$/u.test(frame.color)) {
          span.style.color = frame.color;
        }
      }
    }
    span.textContent = segment;
    container.appendChild(span);
  };

  let match = tokenRe.exec(raw);
  while (match !== null) {
    appendSegment(raw.slice(lastIndex, match.index));
    const isClose = match[1] === '/';
    const tagRaw = (match[2] ?? '').toLowerCase();
    const tag = tagRaw.startsWith('color') ? 'color' : tagRaw;
    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]?.tag === tag) {
          stack.splice(i, 1);
          break;
        }
      }
    } else {
      const color = match[3]?.trim().replace(/^["']|["']$/gu, '');
      stack.push(color === undefined ? { tag } : { tag, color });
    }
    lastIndex = match.index + match[0].length;
    match = tokenRe.exec(raw);
  }
  appendSegment(raw.slice(lastIndex));
}

function applyOverlayBox(el: HTMLElement, options: OverlayTextRenderOptions): void {
  const x = options.x ?? 300;
  const y = options.y ?? 350;
  const width = options.width ?? 680;
  const size = options.size ?? 24;
  const alignment = options.alignment ?? 'center';
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${width}px`;
  el.style.fontSize = `${size}px`;
  el.style.textAlign = alignment;
}

export function createOverlayTextLayer(doc: Document): OverlayTextLayer {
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

  const stickers = new Map<string, HTMLElement>();
  let subtitleText = '';

  function clearStickers(): void {
    for (const node of stickers.values()) {
      node.remove();
    }
    stickers.clear();
  }

  return {
    element,
    setSubtitle(options) {
      if (options === null || options.text.length === 0) {
        subtitleText = '';
        subtitleEl.hidden = true;
        subtitleEl.replaceChildren();
        return;
      }
      subtitleText = options.text;
      applyOverlayBox(subtitleEl, options);
      renderSafeRichText(doc, subtitleEl, options.text);
      subtitleEl.hidden = false;
    },
    setSticker(id, options) {
      if (options === null || options.text.length === 0) {
        const existing = stickers.get(id);
        if (existing !== undefined) {
          existing.remove();
          stickers.delete(id);
        }
        return;
      }
      if (options.multi === false) {
        clearStickers();
      }
      let node = stickers.get(id);
      if (node === undefined) {
        node = doc.createElement('div');
        node.className = 'ark-sp-sticker';
        node.dataset.stickerId = id;
        stickersEl.appendChild(node);
        stickers.set(id, node);
      }
      applyOverlayBox(node, options);
      renderSafeRichText(doc, node, options.text);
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
      renderSafeRichText(doc, popupBody, options.text);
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
      subtitleText = '';
      subtitleEl.hidden = true;
      subtitleEl.replaceChildren();
      clearStickers();
      popupEl.hidden = true;
      popupAvatar.replaceChildren();
      popupBody.replaceChildren();
    },
    getSubtitleText() {
      return subtitleText;
    },
    getStickerIds() {
      return Array.from(stickers.keys());
    },
    dispose() {
      clearStickers();
      element.remove();
    },
  };
}
