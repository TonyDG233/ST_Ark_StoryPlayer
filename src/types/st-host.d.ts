/**
 * 本项目自写的最小宿主类型声明（GPL-3.0-only）。
 * 仅覆盖 SillyTavern / 酒馆助手只读旁路接口，全部用 `unknown` 与可选字段兜底；
 * 本文件不复制任何第三方类型文本，与上游模板的类型声明无逐字关联。
 * 扩展必须在运行时 feature-detect，缺失即降级，不能假设接口必然存在。
 */

export interface StEventSource {
  on(event: string, handler: (...args: unknown[]) => void): void;
  once?(event: string, handler: (...args: unknown[]) => void): void;
  makeLast?(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
  off?(event: string, handler: (...args: unknown[]) => void): void;
  emit?(event: string, ...args: unknown[]): void;
}

export interface StChatMessageLite {
  readonly name?: string;
  readonly is_user?: boolean;
  readonly is_system?: boolean;
  readonly mes?: string;
  readonly swipe_id?: number;
  readonly swipes?: readonly string[];
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly variables?: readonly unknown[];
}

export interface StContext {
  characters: unknown[];
  characterId?: string | number;
  name1?: string;
  name2?: string;
  chat: unknown[];
  chatId?: string;
  eventSource: StEventSource | null;
  eventTypes: Record<string, string>;
  extensionSettings: Record<string, unknown>;
  powerUserSettings?: Readonly<Record<string, unknown>>;
  saveSettings?: () => unknown;
  saveSettingsDebounced?: () => void;
  getRequestHeaders?: () => Record<string, string>;
  getCurrentChatId?: () => string | undefined;
}

export interface StToastrLite {
  info?: (message: string, title?: string, options?: Record<string, unknown>) => unknown;
  success?: (message: string, title?: string, options?: Record<string, unknown>) => unknown;
  warning?: (message: string, title?: string, options?: Record<string, unknown>) => unknown;
  error?: (message: string, title?: string, options?: Record<string, unknown>) => unknown;
}

export interface StScriptButtonItem {
  readonly name: string;
  readonly visible: boolean;
}

export interface StEventOnReturn {
  stop?: () => void;
}

export interface SillyTavernHostApi {
  getContext(): StContext;
  getCurrentChatId?(): string | undefined;
}

export interface TavernHelperLite {
  generate?: (options: unknown) => Promise<unknown>;
  generateRaw?: (options: unknown) => Promise<unknown>;
  getChatMessages?: (range?: unknown) => Promise<unknown>;
  getWorldbookNames?: () => Promise<unknown>;
  getWorldbook?: (name: unknown) => Promise<unknown>;
  getVariables?: (options?: unknown) => Promise<unknown>;
  replaceVariables?: (text: unknown, options?: unknown) => Promise<unknown>;
  getLastMessageId?: () => Promise<unknown>;
  playAudio?: (options: unknown) => Promise<unknown>;
  injectPrompts?: (prompts: unknown) => Promise<unknown>;
  eventOn?: (event: unknown, handler: (...args: unknown[]) => void) => StEventOnReturn | undefined;
  triggerSlash?: (command: unknown) => Promise<unknown>;
  stopGenerationById?: (id: unknown) => Promise<unknown>;
  getButtonEvent?: (name: string) => string;
  appendInexistentScriptButtons?: (buttons: readonly StScriptButtonItem[]) => void;
  getScriptTrees?: (option: unknown) => unknown;
  replaceScriptTrees?: (trees: unknown, option: unknown) => unknown;
  updateScriptTreesWith?: (
    updater: (trees: unknown) => unknown,
    option: unknown,
  ) => Promise<unknown> | unknown;
  updateExtension?: (extensionId: string) => Promise<Response>;
}

declare global {
  interface Window {
    SillyTavern?: SillyTavernHostApi;
    TavernHelper?: TavernHelperLite;
    power_user?: Readonly<Record<string, unknown>>;
    toastr?: StToastrLite;
    tavern_events?: Readonly<Record<string, string>>;
    eventOn?: (event: string, handler: (...args: unknown[]) => void) => StEventOnReturn | undefined;
    getButtonEvent?: (name: string) => string;
    appendInexistentScriptButtons?: (buttons: readonly StScriptButtonItem[]) => void;
    getScriptId?: () => string;
    getScriptTrees?: (option: unknown) => unknown;
    replaceScriptTrees?: (trees: unknown, option: unknown) => unknown;
    updateScriptTreesWith?: (
      updater: (trees: unknown) => unknown,
      option: unknown,
    ) => Promise<unknown> | unknown;
    triggerSlash?: (command: unknown) => Promise<unknown>;
  }
}
