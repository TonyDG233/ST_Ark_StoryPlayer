/**
 * 可扩展文本宏替换层（纯逻辑、零 DOM/宿主依赖）：
 * - 原生支持《明日方舟》剧本宏：`{@nickname}`（含大小写变体 `{@Nickname}`）、`{@nbs}`（不换行空格）；
 * - 兼容 SillyTavern 酒馆宏：`{{user}}`、`{{char}}` 及宿主注入的自定义宏映射表；
 * - 同一条替换链覆盖主对白、Subtitle、Sticker、Decision、PopupDialog、AnimText 与 LOG。
 */

export interface MacroContext {
  /** 博士/玩家称呼，供 `{@nickname}`（以及未显式指定 `user` 时的 `{{user}}`）使用。 */
  readonly nickname?: string;
  /** 酒馆 `{{user}}` 宏值；缺省回退 `nickname` → `'博士'`。 */
  readonly user?: string;
  /** 酒馆 `{{char}}` 宏值；缺省为 `'阿米娅'`。 */
  readonly char?: string;
  /** 额外自定义键值映射（同时可供 `{@key}` 与 `{{key}}` 查找，键名大小写不敏感）。 */
  readonly custom?: Readonly<Record<string, string>>;
}

export const DEFAULT_NICKNAME = '博士';
export const DEFAULT_CHAR_NAME = '阿米娅';

const ARK_MACRO_RE = /\{@([a-zA-Z0-9_.-]+)\}/gu;
const TAVERN_MACRO_RE = /\{\{([a-zA-Z0-9_.-]+)\}\}/gu;

function lookupCustom(
  custom: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  if (custom === undefined) {
    return undefined;
  }
  if (Object.hasOwn(custom, key)) {
    return custom[key];
  }
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(custom)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

export interface NormalizedMacroContext {
  readonly nickname: string;
  readonly user: string;
  readonly char: string;
  readonly custom?: Readonly<Record<string, string>>;
}

/** 规范化并合并默认宏上下文。 */
export function normalizeMacroContext(context?: MacroContext): NormalizedMacroContext {
  const nickname =
    context?.nickname !== undefined && context.nickname.length > 0
      ? context.nickname
      : context?.user !== undefined && context.user.length > 0
        ? context.user
        : DEFAULT_NICKNAME;
  const user = context?.user !== undefined && context.user.length > 0 ? context.user : nickname;
  const char =
    context?.char !== undefined && context.char.length > 0 ? context.char : DEFAULT_CHAR_NAME;
  return {
    nickname,
    user,
    char,
    ...(context?.custom === undefined ? {} : { custom: context.custom }),
  };
}

/**
 * 展开方舟原生宏 `{@...}` 与酒馆宏 `{{...}}`。
 * 未命中的未知宏保持原样输出，避免误删剧情或用户正文。
 */
export function expandStoryMacros(text: string, context?: MacroContext): string {
  if (text.length === 0 || (!text.includes('{@') && !text.includes('{{'))) {
    return text;
  }
  const resolved = normalizeMacroContext(context);

  const afterArk = text.replace(ARK_MACRO_RE, (full, rawKey: string) => {
    const key = rawKey.toLowerCase();
    if (key === 'nickname') {
      return resolved.nickname;
    }
    if (key === 'nbs') {
      return '\u00a0';
    }
    const customHit = lookupCustom(resolved.custom, rawKey);
    return customHit ?? full;
  });

  if (!afterArk.includes('{{')) {
    return afterArk;
  }

  return afterArk.replace(TAVERN_MACRO_RE, (full, rawKey: string) => {
    const key = rawKey.toLowerCase();
    if (key === 'user') {
      return resolved.user;
    }
    if (key === 'char') {
      return resolved.char;
    }
    const customHit = lookupCustom(resolved.custom, rawKey);
    return customHit ?? full;
  });
}
