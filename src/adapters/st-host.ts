/**
 * SillyTavern 零侵入只读宿主适配层：
 * - feature-detect 探测 `SillyTavern.getContext()`、`eventSource`、`chat` 与 `#chat .mes`；
 * - 默认零改写角色卡、开场白、世界书、预设与消息原文，绝不劫持 Generate；
 * - 轻量扩展配置（< 8 KB）写入 `extension_settings['st_ark_story_player']`（无酒馆时降级 localStorage）；
 * - 仅在角色回复楼层附加幂等的「▶ 剧场播放」按钮，由用户显式点击按需触发，卸载即 100% 复原 DOM。
 */

import type { CompactIndexMode } from '../core/director/compact-index';
import type { StChatMessageLite, StContext } from '../types/st-host';
import { hashFloorText } from './director-cache';

export const ST_EXTENSION_SETTINGS_KEY = 'st_ark_story_player';
export const ST_LOCAL_SETTINGS_STORAGE_KEY = 'ark-sp:extension-settings:v1';
export const MAX_EXTENSION_SETTINGS_BYTES = 8 * 1024;

export interface ArkExtensionSettings {
  readonly apiBase: string;
  readonly model: string;
  readonly apiKey: string;
  readonly indexMode: CompactIndexMode;
  readonly maxToolTurns: 1 | 2 | 3;
  readonly prtsOnlineAssets: boolean;
  readonly bindUserMacro: boolean;
}

export const DEFAULT_ARK_EXTENSION_SETTINGS: ArkExtensionSettings = {
  apiBase: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  indexMode: 'tiered',
  maxToolTurns: 3,
  prtsOnlineAssets: true,
  bindUserMacro: true,
};

export interface FloorMessageSnapshot {
  readonly chatIdentity: string;
  readonly mesId: number;
  readonly swipeId: number;
  readonly isUser: boolean;
  readonly speakerName: string;
  readonly text: string;
  readonly contentHash: string;
}

export interface StFloorButtonsHandle {
  refresh(): number;
  detach(): void;
}

export interface HostEnvironment {
  readonly scriptWindow: Window;
  readonly scriptDocument: Document;
  readonly hostWindow: Window;
  readonly hostDocument: Document;
  readonly inIframe: boolean;
}

/**
 * 自动探测运行环境：
 * - 作为 SillyTavern 原生扩展运行时绑定自身 `window` / `document`；
 * - 作为酒馆助手（JS-Slash-Runner）无沙盒同源 `<iframe>` 脚本运行时，自动穿透绑定 `window.parent` / `window.parent.document`；
 * - 遇到跨域沙盒 iframe 时安全降级为当前窗口，绝不抛 SecurityError。
 */
export function resolveHostEnvironment(
  scriptWin?: Window | null,
  scriptDoc?: Document | null,
): HostEnvironment {
  const sWin = scriptWin ?? (typeof window !== 'undefined' ? window : null);
  const sDoc = scriptDoc ?? sWin?.document ?? (typeof document !== 'undefined' ? document : null);
  if (sWin === null || sDoc === null) {
    throw new Error('当前环境缺少 window 或 document');
  }
  try {
    const parentWin = sWin.parent;
    if (parentWin && parentWin !== sWin && parentWin.document?.body) {
      return {
        scriptWindow: sWin,
        scriptDocument: sDoc,
        hostWindow: parentWin,
        hostDocument: parentWin.document,
        inIframe: true,
      };
    }
  } catch {
    // 跨域受限 iframe 回退当前上下文
  }
  return {
    scriptWindow: sWin,
    scriptDocument: sDoc,
    hostWindow: sWin,
    hostDocument: sDoc,
    inIframe: false,
  };
}

export function getStContext(win?: Window | null): StContext | null {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  if (target === null) return null;
  const candidates: Window[] = [target];
  try {
    if (target.parent && target.parent !== target) {
      candidates.push(target.parent);
    }
  } catch {
    // 忽略跨域访问异常
  }
  for (const candidate of candidates) {
    try {
      const st = candidate.SillyTavern;
      if (st !== undefined && typeof st.getContext === 'function') {
        const ctx = st.getContext();
        if (ctx && typeof ctx === 'object') {
          return ctx;
        }
      }
    } catch {
      // 继续尝试下一个候选窗口
    }
  }
  return null;
}

export function normalizeExtensionSettings(raw: unknown): ArkExtensionSettings {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_ARK_EXTENSION_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const apiBase =
    typeof obj.apiBase === 'string' && obj.apiBase.trim().length > 0
      ? obj.apiBase.trim()
      : DEFAULT_ARK_EXTENSION_SETTINGS.apiBase;
  const model =
    typeof obj.model === 'string' && obj.model.trim().length > 0
      ? obj.model.trim()
      : DEFAULT_ARK_EXTENSION_SETTINGS.model;
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';
  const indexMode: CompactIndexMode = obj.indexMode === 'full' ? 'full' : 'tiered';
  const rawTurns = typeof obj.maxToolTurns === 'number' ? Math.trunc(obj.maxToolTurns) : 3;
  const maxToolTurns: 1 | 2 | 3 = rawTurns <= 1 ? 1 : rawTurns === 2 ? 2 : 3;
  const prtsOnlineAssets =
    typeof obj.prtsOnlineAssets === 'boolean'
      ? obj.prtsOnlineAssets
      : DEFAULT_ARK_EXTENSION_SETTINGS.prtsOnlineAssets;
  const bindUserMacro =
    typeof obj.bindUserMacro === 'boolean'
      ? obj.bindUserMacro
      : DEFAULT_ARK_EXTENSION_SETTINGS.bindUserMacro;

  return {
    apiBase,
    model,
    apiKey,
    indexMode,
    maxToolTurns,
    prtsOnlineAssets,
    bindUserMacro,
  };
}

export function readStExtensionSettings(win?: Window | null): ArkExtensionSettings {
  const ctx = getStContext(win);
  if (ctx?.extensionSettings && typeof ctx.extensionSettings === 'object') {
    const raw = ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY];
    if (raw !== undefined) {
      return normalizeExtensionSettings(raw);
    }
  }
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    const stored = target?.localStorage?.getItem(ST_LOCAL_SETTINGS_STORAGE_KEY);
    if (stored) {
      return normalizeExtensionSettings(JSON.parse(stored));
    }
  } catch {
    // 忽略受限存储异常
  }
  return { ...DEFAULT_ARK_EXTENSION_SETTINGS };
}

export function writeStExtensionSettings(
  next: Partial<ArkExtensionSettings>,
  win?: Window | null,
): ArkExtensionSettings {
  const merged = normalizeExtensionSettings({
    ...readStExtensionSettings(win),
    ...next,
  });
  const serialized = JSON.stringify(merged);
  if (serialized.length > MAX_EXTENSION_SETTINGS_BYTES) {
    throw new Error(`扩展设置超过 ${MAX_EXTENSION_SETTINGS_BYTES} 字节轻量红线`);
  }

  const ctx = getStContext(win);
  if (ctx?.extensionSettings && typeof ctx.extensionSettings === 'object') {
    ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY] = { ...merged };
    try {
      ctx.saveSettingsDebounced?.();
    } catch {
      // 宿主保存回调异常时静默忽略
    }
  }

  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    target?.localStorage?.setItem(ST_LOCAL_SETTINGS_STORAGE_KEY, serialized);
  } catch {
    // 忽略受限存储异常
  }
  return merged;
}

/** 派生稳定且不含正文的聊天身份标识。 */
export function readStChatIdentity(win?: Window | null): string {
  const ctx = getStContext(win);
  if (ctx === null) {
    return 'standalone:default';
  }
  const chatId =
    typeof ctx.chatId === 'string' && ctx.chatId.trim().length > 0 ? ctx.chatId.trim() : null;
  const charId =
    ctx.characterId !== undefined && String(ctx.characterId).trim().length > 0
      ? String(ctx.characterId).trim()
      : 'char-unknown';
  if (chatId !== null) {
    return `st:${charId}:${hashFloorText(chatId)}`;
  }
  return `st:${charId}:active`;
}

/** 只读提取宿主用户名与当前角色名，供 `{{user}}` / `{{char}}` / `{@nickname}` 宏自动绑定。 */
export function readStHostNames(win?: Window | null): {
  readonly userName?: string;
  readonly charName?: string;
} {
  const ctx = getStContext(win);
  if (ctx === null) {
    return {};
  }
  const userName =
    typeof ctx.name1 === 'string' && ctx.name1.trim().length > 0 ? ctx.name1.trim() : undefined;
  const charName =
    typeof ctx.name2 === 'string' && ctx.name2.trim().length > 0 ? ctx.name2.trim() : undefined;
  return {
    ...(userName === undefined ? {} : { userName }),
    ...(charName === undefined ? {} : { charName }),
  };
}

/** 只读提取指定楼层的消息正文与 swipe 标识（优先读 `ctx.chat[mesId]`，回退 `.mes_text`）。 */
export function readStFloorMessage(
  mesId: number,
  options?: { readonly win?: Window | null; readonly doc?: Document | null },
): FloorMessageSnapshot | null {
  if (!Number.isInteger(mesId) || mesId < 0) {
    return null;
  }
  const win = options?.win ?? (typeof window !== 'undefined' ? window : null);
  const doc = options?.doc ?? (typeof document !== 'undefined' ? document : null);
  const ctx = getStContext(win);
  const chatIdentity = readStChatIdentity(win);

  const rawItem =
    ctx !== null && Array.isArray(ctx.chat)
      ? (ctx.chat[mesId] as StChatMessageLite | undefined)
      : undefined;
  if (rawItem !== undefined && typeof rawItem === 'object' && rawItem !== null) {
    const swipeId =
      typeof rawItem.swipe_id === 'number' &&
      Number.isInteger(rawItem.swipe_id) &&
      rawItem.swipe_id >= 0
        ? rawItem.swipe_id
        : 0;
    const swipeText =
      Array.isArray(rawItem.swipes) && typeof rawItem.swipes[swipeId] === 'string'
        ? rawItem.swipes[swipeId]
        : undefined;
    const text = (swipeText ?? (typeof rawItem.mes === 'string' ? rawItem.mes : '')).trim();
    if (text.length > 0) {
      return {
        chatIdentity,
        mesId,
        swipeId,
        isUser: Boolean(rawItem.is_user),
        speakerName: typeof rawItem.name === 'string' ? rawItem.name : '',
        text,
        contentHash: hashFloorText(text),
      };
    }
  }

  // 回退只读 DOM（绝不修改原节点）
  const mesEl = doc?.querySelector<HTMLElement>(`#chat .mes[mesid="${mesId}"]`);
  if (mesEl === null || mesEl === undefined) {
    return null;
  }
  const textEl = mesEl.querySelector<HTMLElement>('.mes_text');
  const text = (textEl?.textContent ?? '').trim();
  if (text.length === 0) {
    return null;
  }
  const isUser = mesEl.getAttribute('is_user') === 'true';
  const speakerName = (mesEl.querySelector('.name_text')?.textContent ?? '').trim();
  return {
    chatIdentity,
    mesId,
    swipeId: 0,
    isUser,
    speakerName,
    text,
    contentHash: hashFloorText(text),
  };
}

/**
 * 在 SillyTavern `#chat` 角色回复楼层幂等挂载轻量「▶ 剧场播放」按钮。
 * 严守零侵入原则：绝不修改 `.mes_text`；`detach()` 后 100% 清理注入节点恢复原状。
 */
export function attachStFloorButtons(options: {
  readonly doc?: Document;
  readonly win?: Window | null;
  readonly onPlayFloor: (mesId: number) => void;
}): StFloorButtonsHandle {
  const doc = options.doc ?? document;
  const win = options.win ?? doc.defaultView ?? null;
  const BTN_CLASS = 'ark-sp-mes-play-btn';

  function injectOne(mesEl: HTMLElement): boolean {
    if (mesEl.getAttribute('is_user') === 'true' || mesEl.getAttribute('is_system') === 'true') {
      return false;
    }
    const rawId = mesEl.getAttribute('mesid');
    if (rawId === null || !/^\d+$/u.test(rawId.trim())) {
      return false;
    }
    const mesId = Number.parseInt(rawId.trim(), 10);
    if (mesEl.querySelector(`.${BTN_CLASS}`) !== null) {
      return false;
    }

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.dataset.arkMesid = String(mesId);
    btn.title = '用方舟剧场播放器播放本楼剧情（只读旁路）';
    btn.textContent = '▶ 剧场播放';
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onPlayFloor(mesId);
    });

    const hostSlot =
      mesEl.querySelector<HTMLElement>('.extraMesButtons') ??
      mesEl.querySelector<HTMLElement>('.mes_buttons') ??
      mesEl.querySelector<HTMLElement>('.ch_name');
    if (hostSlot !== null) {
      hostSlot.appendChild(btn);
    } else {
      mesEl.appendChild(btn);
    }
    return true;
  }

  function refresh(): number {
    const chatRoot = doc.getElementById('chat');
    if (chatRoot === null) return 0;
    let added = 0;
    for (const node of Array.from(chatRoot.querySelectorAll<HTMLElement>('.mes[mesid]'))) {
      if (injectOne(node)) {
        added += 1;
      }
    }
    return added;
  }

  refresh();

  let observer: MutationObserver | null = null;
  const chatRoot = doc.getElementById('chat');
  const ObserverCtor =
    (win as (Window & { MutationObserver?: typeof MutationObserver }) | null)?.MutationObserver ??
    (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);
  if (chatRoot !== null && ObserverCtor !== undefined) {
    observer = new ObserverCtor(() => {
      refresh();
    });
    observer.observe(chatRoot, { childList: true, subtree: true });
  }

  const ctx = getStContext(win);
  const eventNames: string[] = [];
  const onHostEvent = (): void => {
    refresh();
  };
  if (ctx?.eventSource && typeof ctx.eventSource.on === 'function') {
    const types = ctx.eventTypes ?? {};
    for (const key of [
      'CHARACTER_MESSAGE_RENDERED',
      'CHAT_CHANGED',
      'MESSAGE_SWIPED',
      'MESSAGE_EDITED',
    ]) {
      const ev = types[key];
      if (typeof ev === 'string' && ev.length > 0) {
        eventNames.push(ev);
        try {
          ctx.eventSource.on(ev, onHostEvent);
        } catch {
          // 忽略宿主事件注册差异
        }
      }
    }
  }

  function detach(): void {
    if (observer !== null) {
      observer.disconnect();
      observer = null;
    }
    if (ctx?.eventSource && typeof ctx.eventSource.off === 'function') {
      for (const ev of eventNames) {
        try {
          ctx.eventSource.off(ev, onHostEvent);
        } catch {
          // 忽略解绑异常
        }
      }
    }
    for (const btn of Array.from(doc.querySelectorAll(`.${BTN_CLASS}`))) {
      btn.remove();
    }
  }

  return { refresh, detach };
}
