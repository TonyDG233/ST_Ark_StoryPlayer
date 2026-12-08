/**
 * SillyTavern / 酒馆助手零侵入只读宿主适配层（Spec v2 · Batch 1）：
 * - feature-detect 探测 `SillyTavern.getContext()`、`getCurrentChatId()`、`eventOn`、`tavern_events`、`toastr` 与 `#chat .mes`；
 * - 默认零改写角色卡、开场白、世界书、预设与消息原文，绝不劫持 Generate；
 * - 轻量扩展配置（< 8 KB）写入 `extension_settings['st_ark_story_player']`（无酒馆时降级 localStorage）；
 * - 彻底放弃全楼 `.mes_buttons` 批量塞入：仅在最新 AI 楼层 `.mes_text` 外部底栏挂载高隔离快捷按钮，
 *   绝不进入 `.mes_text` 内部（与 `ST_Ark_StatusBar` / 状态栏 / 正则 UI 100% 和平共处），并配合酒馆助手原生 `Ark播放器` 按钮。
 */

import {
  type CompactIndexMode,
  clampMaxAgentTurns,
  clampMaxContextTokens,
  clampMaxOutputTokens,
  DEFAULT_MAX_AGENT_TURNS,
  DEFAULT_MAX_CONTEXT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
} from '../core/director/compact-index';
import {
  clampStage2BatchMaxChars,
  clampStage2BatchMaxLines,
  clampTwoStageThresholdChars,
  DEFAULT_TWO_STAGE_THRESHOLD_CHARS,
  STAGE2_BATCH_MAX_CHARS,
  STAGE2_BATCH_MAX_LINES,
} from '../core/director/director-engine';
import { normalizeReasoningEffort, type ReasoningEffort } from '../core/director/draft-store';
import {
  normalizeWorldbookPortraitMode,
  type WorldbookHostEntryMeta,
  type WorldbookPortraitMode,
} from '../core/director/worldbook-matcher';
import type { StChatMessageLite, StContext, StEventOnReturn, StToastrLite } from '../types/st-host';
import { hashFloorText } from './director-cache';
import type { RuntimeLogger } from './runtime-logger';

export const ST_EXTENSION_SETTINGS_KEY = 'st_ark_story_player';
export const ST_LOCAL_SETTINGS_STORAGE_KEY = 'ark-sp:extension-settings:v1';
export const ST_LOCAL_FILE_POINTERS_STORAGE_KEY = 'ark-sp:file-pointers:v1';
export const MAX_EXTENSION_SETTINGS_BYTES = 8 * 1024;
export const SETTINGS_SCHEMA_VERSION = 2;
export const TAVERN_HELPER_MAIN_BUTTON_NAME = 'Ark播放器';
export const API_KEY_OBFUSCATION_PREFIX = 'obf:v1:';

const API_KEY_OBF_SALT = 'ark-sp:st-key-guard:v1:rhodes';

function encodeUtf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const out = new Uint8Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    out[i] = input.charCodeAt(i) & 0xff;
  }
  return out;
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function xorWithSalt(bytes: Uint8Array): Uint8Array {
  const saltBytes = encodeUtf8Bytes(API_KEY_OBF_SALT);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    const s = saltBytes[i % saltBytes.length] ?? 0x5a;
    out[i] = (bytes[i] ?? 0) ^ s ^ ((i * 31) & 0xff);
  }
  return out;
}

/** 写入存储前对 API Key 做可逆混淆（带 `obf:v1:` 前缀），防止其他插件遍历 extension_settings 直接扫到明文。 */
export function obfuscateApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith(API_KEY_OBFUSCATION_PREFIX)) {
    return trimmed;
  }
  try {
    const xored = xorWithSalt(encodeUtf8Bytes(trimmed));
    return `${API_KEY_OBFUSCATION_PREFIX}${bytesToBase64(xored)}`;
  } catch {
    return trimmed;
  }
}

/** 还原混淆后的 API Key；兼容读取历史明文密钥。 */
export function deobfuscateApiKey(storedKey: string): string {
  const trimmed = storedKey.trim();
  if (trimmed.length === 0) return '';
  if (!trimmed.startsWith(API_KEY_OBFUSCATION_PREFIX)) {
    return trimmed;
  }
  try {
    const payload = trimmed.slice(API_KEY_OBFUSCATION_PREFIX.length);
    return decodeUtf8Bytes(xorWithSalt(base64ToBytes(payload))).trim();
  } catch {
    return '';
  }
}

export type DirectorTriggerMode = 'manual' | 'auto_prefetch' | 'auto_play';

export interface ArkExtensionSettings {
  readonly apiBase: string;
  readonly model: string;
  readonly apiKey: string;
  readonly indexMode: CompactIndexMode;
  readonly maxToolTurns: 1 | 2 | 3;
  readonly maxAgentTurns: number;
  readonly maxContextTokens: number;
  readonly maxOutputTokens: number;
  /** 全局统一思考深度（作用于全会话所有阶段与轮次；默认 `""` 不传）。 */
  readonly reasoningEffort: ReasoningEffort;
  /** 双阶段起切字数阈值（0 = 始终双阶段；正数如 3500 表示 ≤ 该字数走单阶段）。 */
  readonly twoStageThresholdChars: number;
  /** 阶段二单批最大字符数（默认 3200，可调 800..20000）。 */
  readonly stage2BatchMaxChars: number;
  /** 阶段二单批最大自然段行数（默认 48，可调 10..200）。 */
  readonly stage2BatchMaxLines: number;
  readonly enablePrtsWikiSearch: boolean;
  readonly prtsOnlineAssets: boolean;
  readonly bindUserMacro: boolean;
  readonly triggerMode: DirectorTriggerMode;
  readonly worldbookPortraitMode: WorldbookPortraitMode;
  /** 流式边写边播开关（默认 true：阶段二首批出稿即开播；关闭则等整楼写完后再开播）。 */
  readonly streamingPlayback: boolean;
  /** 实验性功能（默认 false 关闭）：批级演出 Warning 审查与流式前 1 轮返工门禁。 */
  readonly experimentalStagingLint: boolean;
  readonly showBootToast: boolean;
  readonly autoCheckUpdates: boolean;
  readonly debugLogs: boolean;
}

export const DEFAULT_ARK_EXTENSION_SETTINGS: ArkExtensionSettings = {
  apiBase: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKey: '',
  indexMode: 'd0',
  maxToolTurns: 3,
  maxAgentTurns: DEFAULT_MAX_AGENT_TURNS,
  maxContextTokens: DEFAULT_MAX_CONTEXT_TOKENS,
  maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  reasoningEffort: '',
  twoStageThresholdChars: DEFAULT_TWO_STAGE_THRESHOLD_CHARS,
  stage2BatchMaxChars: STAGE2_BATCH_MAX_CHARS,
  stage2BatchMaxLines: STAGE2_BATCH_MAX_LINES,
  enablePrtsWikiSearch: true,
  prtsOnlineAssets: true,
  bindUserMacro: true,
  triggerMode: 'manual',
  worldbookPortraitMode: 'annotate',
  streamingPlayback: true,
  experimentalStagingLint: false,
  showBootToast: true,
  autoCheckUpdates: true,
  debugLogs: false,
};

export interface FloorMessageSnapshot {
  readonly chatIdentity: string;
  readonly mesId: number;
  readonly swipeId: number;
  readonly isUser: boolean;
  readonly isSystem: boolean;
  readonly speakerName: string;
  readonly text: string;
  readonly contentHash: string;
  /** 只读 MVU / 酒馆当前 Swipe 变量快照（供非破坏场景线索提取，绝不回写）。 */
  readonly variables?: unknown;
}

export type LatestFloorButtonVisualState = 'idle' | 'cached' | 'directing';

export interface StLatestFloorButtonHandle {
  refresh(): number | null;
  setFloorState(mesId: number, state: LatestFloorButtonVisualState): void;
  getAttachedMesId(): number | null;
  detach(): void;
}

export interface HostEnvironment {
  readonly scriptWindow: Window;
  readonly scriptDocument: Document;
  readonly hostWindow: Window;
  readonly hostDocument: Document;
  readonly inIframe: boolean;
}

export interface StHostEventHandlers {
  readonly onChatChanged?: (chatId?: unknown) => void;
  readonly onGenerationStarted?: () => void;
  readonly onGenerationEnded?: (mesId?: unknown) => void;
  readonly onGenerationStopped?: () => void;
  readonly onCharacterMessageRendered?: (mesId?: unknown) => void;
  readonly onMessageReceived?: (mesId?: unknown) => void;
  readonly onMoreMessagesLoaded?: () => void;
  readonly onMessageSwiped?: (mesId?: unknown) => void;
  readonly onMessageEdited?: (mesId?: unknown) => void;
  readonly onMessageUpdated?: (mesId?: unknown) => void;
  readonly onMessageDeleted?: (mesId?: unknown) => void;
}

export interface StHostEventSubscription {
  readonly mode: 'tavern-helper-eventOn' | 'st-eventSource' | 'none';
  readonly subscribedEvents: readonly string[];
  detach(): void;
}

export interface TavernHelperButtonRegistration {
  readonly registered: boolean;
  detach(): void;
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

function getCandidateWindows(win?: Window | null): Window[] {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  if (target === null) return [];
  const candidates: Window[] = [target];
  try {
    if (target.parent && target.parent !== target) {
      candidates.push(target.parent);
    }
  } catch {
    // 忽略跨域访问异常
  }
  return candidates;
}

export function getStContext(win?: Window | null): StContext | null {
  for (const candidate of getCandidateWindows(win)) {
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
  const apiKey = typeof obj.apiKey === 'string' ? deobfuscateApiKey(obj.apiKey) : '';
  const indexMode: CompactIndexMode =
    obj.indexMode === 'full' ? 'full' : obj.indexMode === 'tiered' ? 'tiered' : 'd0';
  const rawTurns = typeof obj.maxToolTurns === 'number' ? Math.trunc(obj.maxToolTurns) : 3;
  const maxToolTurns: 1 | 2 | 3 = rawTurns <= 1 ? 1 : rawTurns === 2 ? 2 : 3;
  const maxAgentTurns = clampMaxAgentTurns(
    typeof obj.maxAgentTurns === 'number'
      ? obj.maxAgentTurns
      : indexMode === 'full'
        ? 1
        : undefined,
  );
  const maxContextTokens = clampMaxContextTokens(
    typeof obj.maxContextTokens === 'number' ? obj.maxContextTokens : undefined,
  );
  const maxOutputTokens = clampMaxOutputTokens(
    typeof obj.maxOutputTokens === 'number' ? obj.maxOutputTokens : undefined,
  );
  const reasoningEffort = normalizeReasoningEffort(obj.reasoningEffort);
  const twoStageThresholdChars = clampTwoStageThresholdChars(
    typeof obj.twoStageThresholdChars === 'number' ? obj.twoStageThresholdChars : undefined,
  );
  const stage2BatchMaxChars = clampStage2BatchMaxChars(
    typeof obj.stage2BatchMaxChars === 'number' ? obj.stage2BatchMaxChars : undefined,
  );
  const stage2BatchMaxLines = clampStage2BatchMaxLines(
    typeof obj.stage2BatchMaxLines === 'number' ? obj.stage2BatchMaxLines : undefined,
  );
  const enablePrtsWikiSearch =
    typeof obj.enablePrtsWikiSearch === 'boolean'
      ? obj.enablePrtsWikiSearch
      : DEFAULT_ARK_EXTENSION_SETTINGS.enablePrtsWikiSearch;
  const prtsOnlineAssets =
    typeof obj.prtsOnlineAssets === 'boolean'
      ? obj.prtsOnlineAssets
      : DEFAULT_ARK_EXTENSION_SETTINGS.prtsOnlineAssets;
  const bindUserMacro =
    typeof obj.bindUserMacro === 'boolean'
      ? obj.bindUserMacro
      : DEFAULT_ARK_EXTENSION_SETTINGS.bindUserMacro;
  const triggerMode: DirectorTriggerMode =
    obj.triggerMode === 'auto_prefetch' || obj.triggerMode === 'auto_play'
      ? obj.triggerMode
      : 'manual';
  const worldbookPortraitMode = normalizeWorldbookPortraitMode(obj.worldbookPortraitMode);
  const streamingPlayback =
    typeof obj.streamingPlayback === 'boolean'
      ? obj.streamingPlayback
      : DEFAULT_ARK_EXTENSION_SETTINGS.streamingPlayback;
  const experimentalStagingLint =
    typeof obj.experimentalStagingLint === 'boolean'
      ? obj.experimentalStagingLint
      : DEFAULT_ARK_EXTENSION_SETTINGS.experimentalStagingLint;
  const showBootToast =
    typeof obj.showBootToast === 'boolean'
      ? obj.showBootToast
      : DEFAULT_ARK_EXTENSION_SETTINGS.showBootToast;
  const autoCheckUpdates =
    typeof obj.autoCheckUpdates === 'boolean'
      ? obj.autoCheckUpdates
      : DEFAULT_ARK_EXTENSION_SETTINGS.autoCheckUpdates;
  const debugLogs =
    typeof obj.debugLogs === 'boolean' ? obj.debugLogs : DEFAULT_ARK_EXTENSION_SETTINGS.debugLogs;

  return {
    apiBase,
    model,
    apiKey,
    indexMode,
    maxToolTurns,
    maxAgentTurns,
    maxContextTokens,
    maxOutputTokens,
    reasoningEffort,
    twoStageThresholdChars,
    stage2BatchMaxChars,
    stage2BatchMaxLines,
    enablePrtsWikiSearch,
    prtsOnlineAssets,
    bindUserMacro,
    triggerMode,
    worldbookPortraitMode,
    streamingPlayback,
    experimentalStagingLint,
    showBootToast,
    autoCheckUpdates,
    debugLogs,
  };
}

function toPersistedSettingsPayload(
  settings: ArkExtensionSettings,
): ArkExtensionSettings & { readonly settingsVersion: number } {
  return {
    ...settings,
    settingsVersion: SETTINGS_SCHEMA_VERSION,
    apiKey: obfuscateApiKey(settings.apiKey),
  };
}

function migrateLegacyPersistedSettings(raw: unknown): {
  readonly settings: ArkExtensionSettings;
  readonly needsPersist: boolean;
} {
  let normalized = normalizeExtensionSettings(raw);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { settings: normalized, needsPersist: false };
  }
  const rawObj = raw as Record<string, unknown>;
  const rawVersion =
    typeof rawObj.settingsVersion === 'number' && Number.isFinite(rawObj.settingsVersion)
      ? Math.trunc(rawObj.settingsVersion)
      : 1;
  let needsPersist = false;

  if (rawVersion < SETTINGS_SCHEMA_VERSION) {
    needsPersist = true;
    const migratedIndexMode: CompactIndexMode =
      normalized.indexMode === 'tiered' ? 'd0' : normalized.indexMode;
    const migratedMaxAgentTurns =
      migratedIndexMode !== 'full' && normalized.maxAgentTurns === 15
        ? DEFAULT_MAX_AGENT_TURNS
        : normalized.maxAgentTurns;
    const migratedTwoStageThreshold =
      normalized.twoStageThresholdChars === 0
        ? DEFAULT_TWO_STAGE_THRESHOLD_CHARS
        : normalized.twoStageThresholdChars;
    normalized = {
      ...normalized,
      indexMode: migratedIndexMode,
      maxAgentTurns: migratedMaxAgentTurns,
      twoStageThresholdChars: migratedTwoStageThreshold,
    };
  }

  // 若检测到旧版明文 apiKey，静默原地迁移为 obf:v1:... 混淆存储
  if (
    typeof rawObj.apiKey === 'string' &&
    rawObj.apiKey.trim().length > 0 &&
    !rawObj.apiKey.trim().startsWith(API_KEY_OBFUSCATION_PREFIX)
  ) {
    needsPersist = true;
  }

  return { settings: normalized, needsPersist };
}

export function readStExtensionSettings(win?: Window | null): ArkExtensionSettings {
  const ctx = getStContext(win);
  if (ctx?.extensionSettings && typeof ctx.extensionSettings === 'object') {
    const raw = ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY];
    if (raw !== undefined) {
      const { settings: normalized, needsPersist } = migrateLegacyPersistedSettings(raw);
      if (needsPersist) {
        const rawObj = raw as Record<string, unknown>;
        const preservedPointers = sanitizeFilePointers(rawObj.filePointers);
        ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY] =
          Object.keys(preservedPointers).length > 0
            ? { ...toPersistedSettingsPayload(normalized), filePointers: preservedPointers }
            : toPersistedSettingsPayload(normalized);
        try {
          ctx.saveSettingsDebounced?.();
        } catch {
          // 忽略迁移保存异常
        }
      }
      return normalized;
    }
  }
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    const stored = target?.localStorage?.getItem(ST_LOCAL_SETTINGS_STORAGE_KEY);
    if (stored) {
      const parsed: unknown = JSON.parse(stored);
      const { settings: normalized, needsPersist } = migrateLegacyPersistedSettings(parsed);
      if (needsPersist) {
        try {
          target?.localStorage?.setItem(
            ST_LOCAL_SETTINGS_STORAGE_KEY,
            JSON.stringify(toPersistedSettingsPayload(normalized)),
          );
        } catch {
          // 忽略受限存储异常
        }
      }
      return normalized;
    }
  } catch {
    // 忽略受限存储异常
  }
  return { ...DEFAULT_ARK_EXTENSION_SETTINGS };
}

function sanitizeFilePointers(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (
      k.trim().length > 0 &&
      typeof v === 'string' &&
      v.trim().length > 0 &&
      /^ark_stage_[a-zA-Z0-9_-]+\.json$/u.test(v.trim())
    ) {
      out[k.trim()] = v.trim();
    }
  }
  return out;
}

/**
 * 纯只读探测宿主当前激活的世界书条目元数据（严格只提取 uid / comment / disable / enabled，
 * 绝不读取或透传任何世界书正文 content 或触发词 key/keysecondary）。
 */
export async function readStActiveWorldbookMeta(
  win?: Window | null,
): Promise<readonly WorldbookHostEntryMeta[]> {
  const out: WorldbookHostEntryMeta[] = [];
  const pushRawEntry = (raw: unknown): void => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return;
    }
    const obj = raw as Record<string, unknown>;
    const disable =
      typeof obj.disable === 'boolean'
        ? obj.disable
        : typeof obj.disabled === 'boolean'
          ? obj.disabled
          : undefined;
    const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : undefined;
    if (disable === true || enabled === false) {
      return;
    }
    const uid =
      typeof obj.uid === 'number' || typeof obj.uid === 'string'
        ? obj.uid
        : typeof obj.id === 'number' || typeof obj.id === 'string'
          ? obj.id
          : null;
    const comment =
      typeof obj.comment === 'string' ? obj.comment : typeof obj.name === 'string' ? obj.name : '';
    if (comment.trim().length === 0 && uid === null) {
      return;
    }
    out.push({
      uid,
      comment,
      disable: false,
      enabled: true,
    });
  };

  for (const candidate of getCandidateWindows(win)) {
    try {
      const rec = candidate as unknown as Record<string, unknown>;
      const helper = rec.TavernHelper as Record<string, unknown> | undefined;
      const getCharBooks =
        (typeof helper?.getCharWorldbookNames === 'function'
          ? (helper.getCharWorldbookNames as (target?: string) => unknown)
          : null) ??
        (typeof rec.getCharWorldbookNames === 'function'
          ? (rec.getCharWorldbookNames as (target?: string) => unknown)
          : null);
      const getWorldbook =
        (typeof helper?.getWorldbook === 'function'
          ? (helper.getWorldbook as (name: string) => Promise<unknown>)
          : null) ??
        (typeof rec.getWorldbook === 'function'
          ? (rec.getWorldbook as (name: string) => Promise<unknown>)
          : null) ??
        (typeof helper?.getLorebookEntries === 'function'
          ? (helper.getLorebookEntries as (name: string) => Promise<unknown>)
          : null) ??
        (typeof rec.getLorebookEntries === 'function'
          ? (rec.getLorebookEntries as (name: string) => Promise<unknown>)
          : null);

      if (getCharBooks !== null && getWorldbook !== null) {
        const books = await Promise.resolve(getCharBooks('current'));
        const bookNames: string[] = [];
        if (typeof books === 'string' && books.trim().length > 0) {
          bookNames.push(books.trim());
        } else if (books && typeof books === 'object') {
          const b = books as { primary?: unknown; additional?: unknown };
          if (typeof b.primary === 'string' && b.primary.trim().length > 0) {
            bookNames.push(b.primary.trim());
          }
          if (Array.isArray(b.additional)) {
            for (const extra of b.additional) {
              if (typeof extra === 'string' && extra.trim().length > 0) {
                bookNames.push(extra.trim());
              }
            }
          }
        }
        for (const bookName of bookNames) {
          const entries = await Promise.resolve(getWorldbook(bookName));
          if (Array.isArray(entries)) {
            for (const entry of entries) {
              pushRawEntry(entry);
            }
          } else if (entries && typeof entries === 'object') {
            for (const entry of Object.values(entries as Record<string, unknown>)) {
              pushRawEntry(entry);
            }
          }
        }
        if (out.length > 0) {
          return out;
        }
      }
    } catch {
      // 宿主世界书 API 缺失或受限时静默回退
    }
  }

  return out;
}

/** 读取 SillyTavern 请求头（含 CSRF Token），宿主缺失时返回空对象。 */
export function readStRequestHeaders(win?: Window | null): Record<string, string> {
  const ctx = getStContext(win);
  if (ctx !== null && typeof ctx.getRequestHeaders === 'function') {
    try {
      const headers = ctx.getRequestHeaders();
      if (headers !== null && typeof headers === 'object' && !Array.isArray(headers)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(headers)) {
          if (typeof v === 'string') {
            out[k] = v;
          }
        }
        return out;
      }
    } catch {
      // 忽略宿主请求头读取异常
    }
  }
  return {};
}

/** 读取 `extension_settings['st_ark_story_player'].filePointers`（`chatHash -> filename` 轻量指针）。 */
export function readStFilePointers(win?: Window | null): Record<string, string> {
  const ctx = getStContext(win);
  if (ctx?.extensionSettings && typeof ctx.extensionSettings === 'object') {
    const raw = ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY];
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      const pointers = sanitizeFilePointers((raw as Record<string, unknown>).filePointers);
      if (Object.keys(pointers).length > 0) {
        return pointers;
      }
    }
  }
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    const stored = target?.localStorage?.getItem(ST_LOCAL_FILE_POINTERS_STORAGE_KEY);
    if (stored) {
      return sanitizeFilePointers(JSON.parse(stored));
    }
  } catch {
    // 忽略受限存储异常
  }
  return {};
}

/** 原子更新单个 `chatHash -> filename` 轻量指针并触发宿主防抖保存（不设人为条数硬上限，绝不静默丢弃旧聊天）。 */
export function writeStFilePointer(
  chatHash: string,
  filename: string | null,
  win?: Window | null,
): Record<string, string> {
  const key = chatHash.trim();
  const next = { ...readStFilePointers(win) };
  if (key.length > 0) {
    if (filename === null || filename.trim().length === 0) {
      delete next[key];
    } else {
      delete next[key];
      next[key] = filename.trim();
    }
  }
  const sanitized = sanitizeFilePointers(next);

  const ctx = getStContext(win);
  if (ctx?.extensionSettings && typeof ctx.extensionSettings === 'object') {
    const existing = ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY];
    const baseObj =
      existing !== null && typeof existing === 'object' && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : { ...toPersistedSettingsPayload(readStExtensionSettings(win)) };
    ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY] = { ...baseObj, filePointers: sanitized };
    try {
      ctx.saveSettingsDebounced?.();
    } catch {
      // 宿主保存回调异常时静默忽略
    }
  }

  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    target?.localStorage?.setItem(ST_LOCAL_FILE_POINTERS_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // 忽略受限存储异常
  }
  return sanitized;
}

export function writeStExtensionSettings(
  next: Partial<ArkExtensionSettings>,
  win?: Window | null,
): ArkExtensionSettings {
  const merged = normalizeExtensionSettings({
    ...readStExtensionSettings(win),
    ...next,
  });
  const persisted = toPersistedSettingsPayload(merged);
  const coreSerialized = JSON.stringify(persisted);
  if (coreSerialized.length > MAX_EXTENSION_SETTINGS_BYTES) {
    throw new Error(`扩展设置超过 ${MAX_EXTENSION_SETTINGS_BYTES} 字节轻量红线`);
  }
  const existingPointers = readStFilePointers(win);
  const persistedWithPointers =
    Object.keys(existingPointers).length > 0
      ? { ...persisted, filePointers: existingPointers }
      : persisted;

  const ctx = getStContext(win);
  if (ctx?.extensionSettings && typeof ctx.extensionSettings === 'object') {
    ctx.extensionSettings[ST_EXTENSION_SETTINGS_KEY] = { ...persistedWithPointers };
    try {
      ctx.saveSettingsDebounced?.();
    } catch {
      // 宿主保存回调异常时静默忽略
    }
  }

  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    target?.localStorage?.setItem(ST_LOCAL_SETTINGS_STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // 忽略受限存储异常
  }
  return merged;
}

/** 读取权威 chatId（优先调用 `SillyTavern.getCurrentChatId()`，再回退 `ctx.chatId`）。 */
export function readRawStChatId(win?: Window | null): string | null {
  for (const candidate of getCandidateWindows(win)) {
    try {
      const api = candidate.SillyTavern;
      if (api !== undefined && typeof api.getCurrentChatId === 'function') {
        const id = api.getCurrentChatId();
        if (typeof id === 'string' && id.trim().length > 0) {
          return id.trim();
        }
      }
    } catch {
      // 回退继续探测
    }
  }
  const ctx = getStContext(win);
  if (ctx !== null && typeof ctx.getCurrentChatId === 'function') {
    try {
      const id = ctx.getCurrentChatId();
      if (typeof id === 'string' && id.trim().length > 0) {
        return id.trim();
      }
    } catch {
      // 回退 ctx.chatId
    }
  }
  if (ctx !== null && typeof ctx.chatId === 'string' && ctx.chatId.trim().length > 0) {
    return ctx.chatId.trim();
  }
  return null;
}

/** 派生稳定且不含正文的聊天身份标识。 */
export function readStChatIdentity(win?: Window | null): string {
  const ctx = getStContext(win);
  if (ctx === null) {
    return 'standalone:default';
  }
  const rawChatId = readRawStChatId(win);
  const charId =
    ctx.characterId !== undefined && String(ctx.characterId).trim().length > 0
      ? String(ctx.characterId).trim()
      : 'char-unknown';
  if (rawChatId !== null) {
    return `st:${charId}:${hashFloorText(rawChatId)}`;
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

/**
 * 只读安全读取 SillyTavern 当前激活的 Persona（小笑脸）描述文本（零截断，由 VFS `vfs_read` 分页读取）：
 * - 优先读 `ctx.powerUserSettings.persona_description`，回退探测宿主窗口 `power_user.persona_description`；
 * - 任何缺失、空白或跨域异常一律返回空字符串 `""`，绝不抛错也不写入宿主。
 */
export function readStUserPersona(win?: Window | null): string {
  try {
    const ctx = getStContext(win);
    const fromCtx = ctx?.powerUserSettings?.persona_description;
    if (typeof fromCtx === 'string' && fromCtx.trim().length > 0) {
      return fromCtx.trim();
    }
  } catch {
    // 忽略上下文读取异常
  }
  for (const candidate of getCandidateWindows(win)) {
    try {
      const fromWin = candidate.power_user?.persona_description;
      if (typeof fromWin === 'string' && fromWin.trim().length > 0) {
        return fromWin.trim();
      }
    } catch {
      // 忽略跨域窗口读取异常
    }
  }
  return '';
}

function buildSnapshotFromChatItem(
  chatIdentity: string,
  mesId: number,
  rawItem: StChatMessageLite,
): FloorMessageSnapshot | null {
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
  if (text.length === 0) {
    return null;
  }
  const variables = Array.isArray(rawItem.variables) ? rawItem.variables[swipeId] : undefined;
  return {
    chatIdentity,
    mesId,
    swipeId,
    isUser: Boolean(rawItem.is_user),
    isSystem: Boolean(rawItem.is_system),
    speakerName: typeof rawItem.name === 'string' ? rawItem.name : '',
    text,
    contentHash: hashFloorText(text),
    ...(variables === undefined ? {} : { variables }),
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
    const snap = buildSnapshotFromChatItem(chatIdentity, mesId, rawItem);
    if (snap !== null) {
      return snap;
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
  const isSystem = mesEl.getAttribute('is_system') === 'true';
  const speakerName = (mesEl.querySelector('.name_text')?.textContent ?? '').trim();
  return {
    chatIdentity,
    mesId,
    swipeId: 0,
    isUser,
    isSystem,
    speakerName,
    text,
    contentHash: hashFloorText(text),
  };
}

/** 只读枚举当前聊天的全部消息楼层（供双模式聊天记录与最新 AI 楼定位复用）。 */
export function readStChatFloors(options?: {
  readonly win?: Window | null;
  readonly doc?: Document | null;
}): readonly FloorMessageSnapshot[] {
  const win = options?.win ?? (typeof window !== 'undefined' ? window : null);
  const doc = options?.doc ?? (typeof document !== 'undefined' ? document : null);
  const ctx = getStContext(win);
  const chatIdentity = readStChatIdentity(win);

  if (ctx !== null && Array.isArray(ctx.chat) && ctx.chat.length > 0) {
    const out: FloorMessageSnapshot[] = [];
    for (let i = 0; i < ctx.chat.length; i += 1) {
      const raw = ctx.chat[i] as StChatMessageLite | undefined;
      if (raw !== undefined && typeof raw === 'object' && raw !== null) {
        const snap = buildSnapshotFromChatItem(chatIdentity, i, raw);
        if (snap !== null) {
          out.push(snap);
        }
      }
    }
    return out;
  }

  const chatRoot = doc?.getElementById('chat');
  if (chatRoot === null || chatRoot === undefined) {
    return [];
  }
  const out: FloorMessageSnapshot[] = [];
  for (const mesEl of Array.from(chatRoot.querySelectorAll<HTMLElement>('.mes[mesid]'))) {
    const rawId = mesEl.getAttribute('mesid');
    if (rawId === null || !/^\d+$/u.test(rawId.trim())) continue;
    const mesId = Number.parseInt(rawId.trim(), 10);
    const snap = readStFloorMessage(mesId, { win, doc });
    if (snap !== null) {
      out.push(snap);
    }
  }
  return out.sort((a, b) => a.mesId - b.mesId);
}

/** 定位当前聊天最新一条非用户、非系统 AI 楼层号。 */
export function findLatestAiFloorId(options?: {
  readonly win?: Window | null;
  readonly doc?: Document | null;
}): number | null {
  const floors = readStChatFloors(options);
  for (let i = floors.length - 1; i >= 0; i -= 1) {
    const floor = floors[i];
    if (floor !== undefined && !floor.isUser && !floor.isSystem) {
      return floor.mesId;
    }
  }
  return null;
}

/**
 * 经由 SillyTavern 原生输入框（`#send_textarea` + `#send_but`）提交用户显式发送的回复：
 * - 严格仅在用户主动点击发送或按 Ctrl/Cmd+Enter 时调用，绝不自动发送；
 * - 完整派发冒泡 `input` / `change` 事件并点击原生 `#send_but`，确保 `ST_Ark_StatusBar` 的
 *   `SendInterceptor` 及酒馆全部原生发送/预设钩子 100% 正常触发。
 */
export function sendStHostChatMessage(
  rawText: string,
  options?: {
    readonly doc?: Document | null;
    readonly win?: Window | null;
    readonly logger?: RuntimeLogger;
  },
): { readonly ok: boolean; readonly reason?: string } {
  const text = rawText.trim();
  if (text.length === 0) {
    return { ok: false, reason: '输入内容为空' };
  }
  const doc = options?.doc ?? (typeof document !== 'undefined' ? document : null);
  const win = options?.win ?? doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  if (doc === null) {
    return { ok: false, reason: '当前环境不可访问宿主文档' };
  }
  const textarea = doc.querySelector<HTMLTextAreaElement>('#send_textarea');
  const sendBtn = doc.querySelector<HTMLElement>('#send_but');
  if (textarea === null || sendBtn === null) {
    return { ok: false, reason: '未找到酒馆原生输入框（#send_textarea / #send_but）' };
  }
  const sendBtnDisabled = 'disabled' in sendBtn && Boolean((sendBtn as HTMLButtonElement).disabled);
  const sendBtnHidden =
    sendBtn.hidden ||
    sendBtn.style.display === 'none' ||
    (win !== null &&
      typeof win.getComputedStyle === 'function' &&
      win.getComputedStyle(sendBtn).display === 'none');
  if (sendBtnDisabled || sendBtnHidden) {
    return { ok: false, reason: '酒馆当前正在生成中，请稍后再发送' };
  }
  const EventCtor = (win as (Window & { Event?: typeof Event }) | null)?.Event ?? Event;
  textarea.value = text;
  textarea.dispatchEvent(new EventCtor('input', { bubbles: true }));
  textarea.dispatchEvent(new EventCtor('change', { bubbles: true }));
  sendBtn.click();
  options?.logger?.info('host', '已通过酒馆原生发送链路提交指令', { chars: text.length });
  return { ok: true };
}

/** Feature-detect 调用宿主 `toastr` 轻量提示，缺失时安全静默。 */
export function showHostToast(
  level: 'info' | 'success' | 'warning' | 'error',
  message: string,
  options?: {
    readonly title?: string;
    readonly timeOut?: number;
    readonly scriptWin?: Window | null;
    readonly hostWin?: Window | null;
  },
): boolean {
  const candidates: Array<Window | null | undefined> = [options?.scriptWin, options?.hostWin];
  if (typeof window !== 'undefined') {
    candidates.push(window);
  }
  for (const win of candidates) {
    try {
      const toastr: StToastrLite | undefined = win?.toastr;
      const fn = toastr?.[level];
      if (typeof fn === 'function') {
        fn.call(toastr, message, options?.title ?? '方舟剧情播放器', {
          timeOut: options?.timeOut ?? 3000,
          extendedTimeOut: 1000,
        });
        return true;
      }
    } catch {
      // 忽略宿主 toastr 差异
    }
  }
  return false;
}

/** 注册酒馆助手输入框上方原生脚本按钮（如 `Ark播放器`），兼容 `.tavernhelper.json` 预设与手动粘贴。 */
export function registerTavernHelperScriptButton(options: {
  readonly name?: string;
  readonly scriptWin?: Window | null;
  readonly hostWin?: Window | null;
  readonly onClick: () => void;
  readonly logger?: RuntimeLogger;
}): TavernHelperButtonRegistration {
  const name = options.name ?? TAVERN_HELPER_MAIN_BUTTON_NAME;
  const sWin = options.scriptWin ?? (typeof window !== 'undefined' ? window : null);
  const hWin = options.hostWin ?? sWin;

  const appendFn =
    (typeof sWin?.appendInexistentScriptButtons === 'function'
      ? sWin.appendInexistentScriptButtons
      : undefined) ??
    (typeof sWin?.TavernHelper?.appendInexistentScriptButtons === 'function'
      ? sWin.TavernHelper.appendInexistentScriptButtons
      : undefined) ??
    (typeof hWin?.appendInexistentScriptButtons === 'function'
      ? hWin.appendInexistentScriptButtons
      : undefined);

  const getBtnEventFn =
    (typeof sWin?.getButtonEvent === 'function' ? sWin.getButtonEvent : undefined) ??
    (typeof sWin?.TavernHelper?.getButtonEvent === 'function'
      ? sWin.TavernHelper.getButtonEvent
      : undefined) ??
    (typeof hWin?.getButtonEvent === 'function' ? hWin.getButtonEvent : undefined);

  const eventOnFn =
    (typeof sWin?.eventOn === 'function' ? sWin.eventOn : undefined) ??
    (typeof sWin?.TavernHelper?.eventOn === 'function' ? sWin.TavernHelper.eventOn : undefined) ??
    (typeof hWin?.eventOn === 'function' ? hWin.eventOn : undefined);

  if (typeof getBtnEventFn !== 'function' || typeof eventOnFn !== 'function') {
    return { registered: false, detach() {} };
  }

  let stopHandle: StEventOnReturn | undefined;
  try {
    if (typeof appendFn === 'function') {
      appendFn([{ name, visible: true }]);
    }
    const eventName = getBtnEventFn(name);
    if (typeof eventName === 'string' && eventName.length > 0) {
      stopHandle = eventOnFn(eventName, () => {
        options.onClick();
      });
      options.logger?.info('ui', '已绑定酒馆助手输入栏按钮', { button: name, event: eventName });
      return {
        registered: true,
        detach() {
          try {
            stopHandle?.stop?.();
          } catch {
            // 忽略解绑异常
          }
          stopHandle = undefined;
        },
      };
    }
  } catch (error) {
    options.logger?.warn('ui', '绑定酒馆助手脚本按钮失败，已降级', {
      button: name,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { registered: false, detach() {} };
}

/** 统一订阅 SillyTavern / 酒馆助手真实生命周期事件（修复 `removeListener ?? off` 与动态事件名）。 */
export function subscribeStHostEvents(options: {
  readonly win?: Window | null;
  readonly scriptWin?: Window | null;
  readonly handlers: StHostEventHandlers;
  readonly logger?: RuntimeLogger;
}): StHostEventSubscription {
  const hWin = options.win ?? (typeof window !== 'undefined' ? window : null);
  const sWin = options.scriptWin ?? hWin;
  const ctx = getStContext(hWin);

  const eventMap: Readonly<Record<string, string>> =
    sWin?.tavern_events ?? hWin?.tavern_events ?? ctx?.eventTypes ?? {};

  const entries: ReadonlyArray<readonly [string, ((...args: unknown[]) => void) | undefined]> = [
    ['CHAT_CHANGED', options.handlers.onChatChanged],
    ['GENERATION_STARTED', options.handlers.onGenerationStarted],
    ['GENERATION_ENDED', options.handlers.onGenerationEnded],
    ['GENERATION_STOPPED', options.handlers.onGenerationStopped],
    ['CHARACTER_MESSAGE_RENDERED', options.handlers.onCharacterMessageRendered],
    ['MESSAGE_RECEIVED', options.handlers.onMessageReceived],
    ['MORE_MESSAGES_LOADED', options.handlers.onMoreMessagesLoaded],
    ['MESSAGE_SWIPED', options.handlers.onMessageSwiped],
    ['MESSAGE_EDITED', options.handlers.onMessageEdited],
    ['MESSAGE_UPDATED', options.handlers.onMessageUpdated],
    ['MESSAGE_DELETED', options.handlers.onMessageDeleted],
  ];

  // 优先酒馆助手全局 eventOn（自带 pagehide 兜底清理）
  const eventOnFn =
    typeof sWin?.eventOn === 'function' && sWin?.tavern_events !== undefined
      ? sWin.eventOn
      : undefined;

  if (eventOnFn !== undefined) {
    const stops: StEventOnReturn[] = [];
    const subscribedEvents: string[] = [];
    for (const [key, handler] of entries) {
      if (handler === undefined) continue;
      const ev = eventMap[key];
      if (typeof ev !== 'string' || ev.length === 0) continue;
      try {
        const ret = eventOnFn(ev, handler);
        if (ret !== undefined) {
          stops.push(ret);
        }
        subscribedEvents.push(ev);
      } catch (error) {
        options.logger?.warn('event', 'eventOn 订阅宿主事件失败', {
          key,
          event: ev,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      mode: 'tavern-helper-eventOn',
      subscribedEvents,
      detach() {
        for (const handle of stops) {
          try {
            handle.stop?.();
          } catch {
            // 忽略解绑异常
          }
        }
        stops.length = 0;
      },
    };
  }

  // 原生 ST 扩展回退 ctx.eventSource.on + removeListener ?? off
  const eventSource = ctx?.eventSource ?? null;
  if (eventSource !== null && typeof eventSource.on === 'function') {
    const bound: Array<{ event: string; handler: (...args: unknown[]) => void }> = [];
    for (const [key, handler] of entries) {
      if (handler === undefined) continue;
      const ev = eventMap[key];
      if (typeof ev !== 'string' || ev.length === 0) continue;
      try {
        eventSource.on(ev, handler);
        bound.push({ event: ev, handler });
      } catch (error) {
        options.logger?.warn('event', 'eventSource.on 订阅失败', {
          key,
          event: ev,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      mode: 'st-eventSource',
      subscribedEvents: bound.map((b) => b.event),
      detach() {
        const unbind =
          typeof eventSource.removeListener === 'function'
            ? eventSource.removeListener.bind(eventSource)
            : typeof eventSource.off === 'function'
              ? eventSource.off.bind(eventSource)
              : null;
        if (unbind !== null) {
          for (const item of bound) {
            try {
              unbind(item.event, item.handler);
            } catch {
              // 忽略解绑异常
            }
          }
        }
        bound.length = 0;
      },
    };
  }

  return { mode: 'none', subscribedEvents: [], detach() {} };
}

/**
 * 仅在当前最新一条 AI 楼层的 `.mes_text` 外部底栏挂载高隔离快捷按钮：
 * - 绝不向全楼 `.mes_buttons` / `.extraMesButtons` 批量塞入；
 * - 绝不进入 `.mes_text` 内部（避免与 `ST_Ark_StatusBar` 的 `innerHTML = ''` 开局 UI 及正则状态栏打架）；
 * - 支持异步 `#chat` 出现后自动切换观察器，`detach()` 100% 清理复原。
 */
export function attachStLatestFloorButton(options: {
  readonly doc?: Document;
  readonly win?: Window | null;
  readonly getFloorState?: (mesId: number) => LatestFloorButtonVisualState;
  readonly onPlayFloor: (mesId: number) => void;
  readonly onRedirectFloor?: (mesId: number) => void;
  readonly logger?: RuntimeLogger;
}): StLatestFloorButtonHandle {
  const doc = options.doc ?? document;
  const win = options.win ?? doc.defaultView ?? null;
  const DOCK_CLASS = 'ark-sp-latest-floor-dock';
  const PLAY_BTN_CLASS = 'ark-sp-latest-floor-btn';
  const REDIRECT_BTN_CLASS = 'ark-sp-latest-floor-redirect';

  const stateByMesId = new Map<number, LatestFloorButtonVisualState>();
  let attachedMesId: number | null = null;
  let detached = false;
  let chatObserver: MutationObserver | null = null;
  let bodyObserver: MutationObserver | null = null;
  let observedChatRoot: HTMLElement | null = null;

  function resolveState(mesId: number): LatestFloorButtonVisualState {
    return stateByMesId.get(mesId) ?? options.getFloorState?.(mesId) ?? 'idle';
  }

  function applyVisualState(dock: HTMLElement, mesId: number): void {
    const state = resolveState(mesId);
    dock.dataset.arkFloorState = state;
    const playBtn = dock.querySelector<HTMLButtonElement>(`.${PLAY_BTN_CLASS}`);
    const redirectBtn = dock.querySelector<HTMLButtonElement>(`.${REDIRECT_BTN_CLASS}`);
    if (playBtn !== null) {
      playBtn.disabled = state === 'directing';
      playBtn.textContent =
        state === 'directing'
          ? '⏳ 正在导演本楼…'
          : state === 'cached'
            ? '▶ 方舟剧场 · 已缓存'
            : '▶ 方舟剧场 · 导演并播放';
    }
    if (redirectBtn !== null) {
      redirectBtn.hidden = state !== 'cached';
      redirectBtn.disabled = state === 'directing';
    }
  }

  function findLatestAiMesEl(chatRoot: HTMLElement): { el: HTMLElement; mesId: number } | null {
    const nodes = Array.from(chatRoot.querySelectorAll<HTMLElement>('.mes[mesid]'));
    let best: { el: HTMLElement; mesId: number } | null = null;
    for (const el of nodes) {
      if (el.getAttribute('is_user') === 'true' || el.getAttribute('is_system') === 'true') {
        continue;
      }
      const rawId = el.getAttribute('mesid');
      if (rawId === null || !/^\d+$/u.test(rawId.trim())) {
        continue;
      }
      const mesId = Number.parseInt(rawId.trim(), 10);
      if (best === null || mesId >= best.mesId) {
        best = { el, mesId };
      }
    }
    return best;
  }

  function buildDock(mesId: number): HTMLElement {
    const dock = doc.createElement('div');
    dock.className = DOCK_CLASS;
    dock.dataset.arkMesid = String(mesId);
    dock.setAttribute('role', 'region');
    dock.setAttribute('aria-label', '方舟剧情播放器快捷入口');

    const playBtn = doc.createElement('button');
    playBtn.type = 'button';
    playBtn.className = PLAY_BTN_CLASS;
    playBtn.dataset.arkMesid = String(mesId);
    playBtn.title = '用方舟剧情播放器全屏演绎本楼（只读旁路）';
    playBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onPlayFloor(mesId);
    });

    dock.appendChild(playBtn);

    if (options.onRedirectFloor !== undefined) {
      const redirectBtn = doc.createElement('button');
      redirectBtn.type = 'button';
      redirectBtn.className = REDIRECT_BTN_CLASS;
      redirectBtn.dataset.arkMesid = String(mesId);
      redirectBtn.title = '跳过缓存，重新调用 AI 导演生成本楼演出';
      redirectBtn.textContent = '↻ 重演';
      redirectBtn.hidden = true;
      redirectBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.onRedirectFloor?.(mesId);
      });
      dock.appendChild(redirectBtn);
    }

    applyVisualState(dock, mesId);
    return dock;
  }

  function mountDockOnMes(mesEl: HTMLElement, mesId: number): void {
    // 铁律：绝不挂载到 .mes_text 内部（防止被 ST_Ark_StatusBar 开局 UI 的 innerHTML='' 清空或与正则状态栏重叠）
    const mesBlock = mesEl.querySelector<HTMLElement>('.mes_block');
    const mountParent = mesBlock ?? mesEl;

    const existing = mountParent.querySelector<HTMLElement>(
      `:scope > .${DOCK_CLASS}[data-ark-mesid="${mesId}"]`,
    );
    if (existing !== null) {
      applyVisualState(existing, mesId);
      return;
    }

    const dock = buildDock(mesId);
    mountParent.appendChild(dock);
  }

  let pendingRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleRefresh(): void {
    if (detached || pendingRefreshTimer !== null) {
      return;
    }
    pendingRefreshTimer = setTimeout(() => {
      pendingRefreshTimer = null;
      refresh();
    }, 120);
  }

  function ensureChatObserver(): HTMLElement | null {
    const chatRoot = doc.getElementById('chat');
    const ObserverCtor =
      (win as (Window & { MutationObserver?: typeof MutationObserver }) | null)?.MutationObserver ??
      (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);

    if (chatRoot !== null) {
      if (bodyObserver !== null) {
        bodyObserver.disconnect();
        bodyObserver = null;
      }
      if (observedChatRoot !== chatRoot && ObserverCtor !== undefined) {
        chatObserver?.disconnect();
        observedChatRoot = chatRoot;
        chatObserver = new ObserverCtor((records) => {
          // 忽略我们自己插入/更新 dock 引发的 mutation，避免递归震荡
          const relevant = records.some((rec) => {
            const target = rec.target as HTMLElement | null;
            if (
              target?.closest?.(`.${DOCK_CLASS}`) !== null &&
              target?.closest?.(`.${DOCK_CLASS}`) !== undefined
            ) {
              return false;
            }
            for (const node of [...Array.from(rec.addedNodes), ...Array.from(rec.removedNodes)]) {
              if (node.nodeType === 1) {
                const el = node as HTMLElement;
                if (!el.classList.contains(DOCK_CLASS)) {
                  return true;
                }
              }
            }
            return false;
          });
          if (relevant) {
            scheduleRefresh();
          }
        });
        chatObserver.observe(chatRoot, { childList: true, subtree: true });
      }
      return chatRoot;
    }

    // 异步 #chat 尚未挂载时观察 body，待出现后自动切换
    if (bodyObserver === null && doc.body !== null && ObserverCtor !== undefined) {
      bodyObserver = new ObserverCtor(() => {
        if (doc.getElementById('chat') !== null) {
          scheduleRefresh();
        }
      });
      bodyObserver.observe(doc.body, { childList: true, subtree: true });
    }
    return null;
  }

  function refresh(): number | null {
    if (detached) return null;
    const chatRoot = ensureChatObserver();
    if (chatRoot === null) {
      attachedMesId = null;
      return null;
    }

    const latest = findLatestAiMesEl(chatRoot);
    // 清理所有不属于当前最新 AI 楼的旧 dock
    for (const stale of Array.from(doc.querySelectorAll<HTMLElement>(`.${DOCK_CLASS}`))) {
      const idAttr = stale.dataset.arkMesid;
      if (latest === null || idAttr !== String(latest.mesId) || !latest.el.contains(stale)) {
        stale.remove();
      }
    }

    if (latest === null) {
      attachedMesId = null;
      return null;
    }

    mountDockOnMes(latest.el, latest.mesId);
    if (attachedMesId !== latest.mesId) {
      attachedMesId = latest.mesId;
      options.logger?.debug('ui', '最新 AI 楼层底栏快捷按钮已挂载', { mesId: latest.mesId });
    }
    return latest.mesId;
  }

  function setFloorState(mesId: number, state: LatestFloorButtonVisualState): void {
    stateByMesId.set(mesId, state);
    const dock = doc.querySelector<HTMLElement>(`.${DOCK_CLASS}[data-ark-mesid="${mesId}"]`);
    if (dock !== null) {
      applyVisualState(dock, mesId);
    }
  }

  function detach(): void {
    detached = true;
    if (pendingRefreshTimer !== null) {
      clearTimeout(pendingRefreshTimer);
      pendingRefreshTimer = null;
    }
    chatObserver?.disconnect();
    chatObserver = null;
    bodyObserver?.disconnect();
    bodyObserver = null;
    observedChatRoot = null;
    attachedMesId = null;
    stateByMesId.clear();
    for (const dock of Array.from(doc.querySelectorAll(`.${DOCK_CLASS}`))) {
      dock.remove();
    }
  }

  refresh();

  return {
    refresh,
    setFloorState,
    getAttachedMesId: () => attachedMesId,
    detach,
  };
}
