/**
 * 本项目自写的最小宿主类型声明（GPL-3.0-only）。
 * 仅覆盖 Phase 3 计划使用的 SillyTavern / 酒馆助手接口，全部用 `unknown` 兜底；
 * 故意不追求字段级精度：宿主版本差异较大，过度精确反而制造假安全感。
 * 本文件不复制任何第三方类型文本，与上游模板的类型声明无逐字关联。
 * 需要查上游细节时，请到本地只读镜像 `reference/tavern_helper_template/`（不入库）。
 * 注意：`iframe` 专属 API 不在本声明范围，扩展必须在运行时 feature-detect，
 * 缺失即降级，不能假设存在。
 */

export interface StEventSource {
  on(event: string, handler: (...args: unknown[]) => void): void;
  off(event: string, handler: (...args: unknown[]) => void): void;
  emit?(event: string, ...args: unknown[]): void;
}

export interface StChatMessageLite {
  readonly name?: string;
  readonly is_user?: boolean;
  readonly is_system?: boolean;
  readonly mes?: string;
  readonly swipe_id?: number;
  readonly swipes?: readonly string[];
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
  saveSettingsDebounced?: () => void;
  getRequestHeaders?: () => Record<string, string>;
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
  eventOn?: (event: unknown, handler: (...args: unknown[]) => void) => unknown;
  triggerSlash?: (command: unknown) => Promise<unknown>;
  stopGenerationById?: (id: unknown) => Promise<unknown>;
}

declare global {
  interface Window {
    SillyTavern?: { getContext(): StContext };
    TavernHelper?: TavernHelperLite;
  }
}
