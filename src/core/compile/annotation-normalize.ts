/**
 * 旁路标注「输入校验、资产/立绘锁规范化与文本纯函数层」：
 * - 仅处理字段类型收窄、数值钳位、资产白名单/情绪查表、本聊立绘锁、外层成对引号剥离与行号追踪；
 * - 零动画魔法数、零隐式演出加戏（演出策略统一收口在 `staging-presets.ts`）。
 */

import { CORE_EMOTION_NAMES, type CoreEmotion } from '../data/catalogs';

export interface AllowedAssets {
  backgrounds: readonly string[];
  portraits: readonly string[];
  bgms: readonly string[];
  /** 可选音效白名单（提供且非空时校验并规范化 sfx key，拦截幻觉 ID；留空则保持兼容透传）。 */
  sfx?: readonly string[];
  /** 可选允许循环播放的 SFX 键集合（来自目录 isLoopable；提供且非空时，对非循环型音效自动关闭 loop）。 */
  loopableSfx?: readonly string[];
}

export interface EmotionMap {
  readonly [portraitId: string]: Readonly<Record<string, string>>;
}

export interface InitialStageActor {
  readonly slot: 0 | 1 | 2 | 3;
  readonly portraitId: string;
}

export interface AnchorTextEntry {
  readonly text: string;
  readonly paragraphIndex?: number;
}

export type CharacterLockRule =
  | { readonly mode: 'bind'; readonly packId: string }
  | { readonly mode: 'none' };

export interface NormalizedCharacterLock {
  readonly key: string;
  readonly keyLower: string;
  readonly rule: CharacterLockRule;
}

/**
 * 未导入专属立绘时的 `{{user}}` 官方默认占位符：
 * - 引导导演 Agent 在需要填写 `{{user}}` 立绘位时直接填入此占位符，避免出于补全惯性错贴路人 NPC 立绘；
 * - 编译器检测到此占位符时静默忽略全部立绘侧指令（不入场、不换姿、不聚焦空槽、不报错、不降级），仅正常处理对话文本。
 */
export const USER_NO_PORTRAIT_PLACEHOLDER = '__USER_NO_PORTRAIT__';

const USER_NO_PORTRAIT_PLACEHOLDER_ALIASES: ReadonlySet<string> = new Set([
  '__user_no_portrait__',
  'user_no_portrait',
  '{{user_no_portrait}}',
  '[user_no_portrait]',
  '__user_placeholder__',
  'user_placeholder',
  '{{user_placeholder}}',
]);

/** 判断传入值是否为玩家无立绘占位符（容错常见大小写与括号写法）。 */
export function isUserNoPortraitPlaceholder(raw: unknown): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized.length > 0 && USER_NO_PORTRAIT_PLACEHOLDER_ALIASES.has(normalized);
}

/**
 * 已导入玩家专属立绘时的稳定短别名：
 * - 向 AI 导演注入该短别名而非原始长 URL / base64，彻底避免 token 膨胀或拼写截断；
 * - 编译器在绑定 `userCustomPortraitId` 时确定性将其映射为真实立绘 URL / packId。
 */
export const USER_CUSTOM_PORTRAIT_TOKEN = '__USER_CUSTOM_PORTRAIT__';

const USER_CUSTOM_PORTRAIT_TOKEN_ALIASES: ReadonlySet<string> = new Set([
  '__user_custom_portrait__',
  'user_custom_portrait',
  '{{user_custom_portrait}}',
  '[user_custom_portrait]',
]);

/** 判断传入值是否为玩家专属立绘稳定短别名。 */
export function isUserCustomPortraitToken(raw: unknown): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized.length > 0 && USER_CUSTOM_PORTRAIT_TOKEN_ALIASES.has(normalized);
}

/** 官方默认「博士」立绘白名单（保留导出以兼容既有配置与测试）。 */
export const OFFICIAL_DOCTOR_PORTRAIT_IDS: ReadonlySet<string> = new Set([
  'avg_npc_048',
  'avg_npc_2250_1',
]);

const DOCTOR_IDENTITY_TOKENS: ReadonlySet<string> = new Set(['博士', 'doctor', 'doc', 'dr.', 'dr']);

/** 判断当前玩家身份是否为官方默认「博士」。 */
export function isDoctorPlayerIdentity(
  playerNames?: readonly string[],
  explicitIsDoctor?: boolean,
): boolean {
  if (explicitIsDoctor === true) {
    return true;
  }
  if (playerNames === undefined) {
    return false;
  }
  for (const raw of playerNames) {
    const token = raw.trim().replace(/#.*$/u, '').trim().toLowerCase();
    if (DOCTOR_IDENTITY_TOKENS.has(token)) {
      return true;
    }
  }
  return false;
}

export const EMOTION_NAMES = CORE_EMOTION_NAMES;
const EMOTIONS: ReadonlySet<string> = new Set(EMOTION_NAMES);

/**
 * 13 核心情绪的确定性近邻回退链（命中即停，终态收口至「平静」）。
 * 用于立绘缺少某细分表情时给出稳定、可复现的近似差分。
 */
export const EMOTION_FALLBACK_CHAINS: Readonly<Record<CoreEmotion, readonly CoreEmotion[]>> = {
  微笑: ['平静'],
  开心: ['微笑', '平静'],
  害羞: ['微笑', '平静'],
  平静: [],
  沉思: ['严肃', '平静'],
  疑惑: ['沉思', '平静'],
  严肃: ['沉思', '平静'],
  生气: ['严肃', '平静'],
  惊讶: ['疑惑', '平静'],
  担忧: ['沉思', '严肃', '平静'],
  无奈: ['沉思', '担忧', '平静'],
  悲伤: ['担忧', '无奈', '平静'],
  痛苦: ['悲伤', '担忧', '严肃', '平静'],
};

export interface NormalizeReporter {
  degrade(message: string): void;
  degradeSoft(message: string): void;
  info(message: string): void;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return value.trim().length > 0 ? value : undefined;
}

export function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function toSlot(value: number | undefined): 0 | 1 | 2 | 3 | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return undefined;
}

export function clampRangeWithSoftWarning(
  reporter: NormalizeReporter,
  slice: number,
  fieldLabel: string,
  value: number,
  min: number,
  max: number,
): number {
  if (value < min || value > max) {
    const clamped = Math.min(max, Math.max(min, value));
    reporter.degradeSoft(
      `slice ${slice}：${fieldLabel} (${value}) 超出 ${min}..${max}，已钳位为 ${clamped}`,
    );
    return clamped;
  }
  return value;
}

export function clampNonNegativeWithSoftWarning(
  reporter: NormalizeReporter,
  slice: number,
  fieldLabel: string,
  value: number,
): number {
  if (value < 0) {
    reporter.degradeSoft(`slice ${slice}：${fieldLabel} (${value}) 为负数，已钳位为 0`);
    return 0;
  }
  return value;
}

export function parseOptionalFadeMs(
  reporter: NormalizeReporter,
  slice: number,
  fieldLabel: string,
  raw: unknown,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = asFiniteNumber(raw);
  if (n === undefined) {
    reporter.degradeSoft(`slice ${slice}：${fieldLabel} 非数字，已忽略`);
    return undefined;
  }
  return clampNonNegativeWithSoftWarning(reporter, slice, fieldLabel, n);
}

export function isCustomPortraitUrl(raw: string): boolean {
  return /^(?:https?:\/\/|data:image\/|blob:|\/user\/files\/|user\/files\/|\/)/iu.test(raw.trim());
}

export function normalizeCustomPortraitUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^user\/files\//iu.test(trimmed)) {
    return `/${trimmed}`;
  }
  return trimmed;
}

export function normalizeLockToken(raw: string): string {
  return raw.trim().replace(/#.*$/u, '').trim().toLowerCase();
}

export function buildNormalizedCharacterLocks(
  characterLocks: Readonly<Record<string, CharacterLockRule>> | undefined,
  customPortraitTrimmed: string | null,
): {
  readonly locks: readonly NormalizedCharacterLock[];
  readonly customAllowedPortraitUrls: ReadonlySet<string>;
} {
  const customAllowedPortraitUrls = new Set<string>();
  if (customPortraitTrimmed !== null && isCustomPortraitUrl(customPortraitTrimmed)) {
    customAllowedPortraitUrls.add(normalizeCustomPortraitUrl(customPortraitTrimmed));
  }
  const locks: NormalizedCharacterLock[] = [];
  if (characterLocks !== undefined) {
    for (const [rawKey, rule] of Object.entries(characterLocks)) {
      const cleanKey = rawKey.trim();
      const keyLower = normalizeLockToken(cleanKey);
      if (cleanKey.length === 0 || keyLower.length === 0) continue;
      if (rule.mode === 'bind') {
        const cleanPack = isCustomPortraitUrl(rule.packId)
          ? normalizeCustomPortraitUrl(rule.packId)
          : rule.packId.trim();
        if (cleanPack.length === 0) continue;
        if (isCustomPortraitUrl(cleanPack)) {
          customAllowedPortraitUrls.add(cleanPack);
        }
        locks.push({ key: cleanKey, keyLower, rule: { mode: 'bind', packId: cleanPack } });
      } else {
        locks.push({ key: cleanKey, keyLower, rule: { mode: 'none' } });
      }
    }
  }
  return { locks, customAllowedPortraitUrls };
}

export function findMatchingCharacterLock(
  locks: readonly NormalizedCharacterLock[],
  matchSpeakerToPortrait: ((speaker: string, portraitId: string) => boolean) | undefined,
  rawPortraitId: string,
  resolvedPortraitId: string | null,
  currentSpeaker?: string,
): { readonly key: string; readonly rule: CharacterLockRule } | null {
  if (locks.length === 0) {
    return null;
  }
  const rawNorm = normalizeLockToken(rawPortraitId);
  const resolvedLower = resolvedPortraitId?.toLowerCase() ?? null;
  const speakerNorm = currentSpeaker !== undefined ? normalizeLockToken(currentSpeaker) : '';
  for (const item of locks) {
    if (item.keyLower === rawNorm || (resolvedLower !== null && item.keyLower === resolvedLower)) {
      return { key: item.key, rule: item.rule };
    }
    if (
      resolvedPortraitId !== null &&
      matchSpeakerToPortrait?.(item.key, resolvedPortraitId) === true
    ) {
      return { key: item.key, rule: item.rule };
    }
    if (
      speakerNorm.length > 0 &&
      item.keyLower === speakerNorm &&
      (resolvedPortraitId === null ||
        matchSpeakerToPortrait === undefined ||
        matchSpeakerToPortrait(currentSpeaker ?? '', resolvedPortraitId))
    ) {
      return { key: item.key, rule: item.rule };
    }
  }
  return null;
}

export function resolveEmotionFromTable(
  reporter: NormalizeReporter,
  slice: number,
  portraitId: string,
  emotion: string,
  emotionMap: EmotionMap | undefined,
  silentMissingEmotionMap: boolean,
): string | undefined {
  // 容错剥离导演原样带回的体态括号注解（如「悲伤(焦黑血衣濒死)」→「悲伤」）
  const normalizedEmotion = emotion
    .trim()
    .replace(/[（(][^）)]*[）)]\s*$/u, '')
    .trim();
  if (!EMOTIONS.has(normalizedEmotion)) {
    reporter.degradeSoft(
      `slice ${slice}：情绪 "${emotion}" 不在 13 核心情绪白名单，已回退默认表情`,
    );
    return undefined;
  }
  const core = normalizedEmotion as CoreEmotion;
  const table = emotionMap?.[portraitId];
  const direct = table?.[core];
  if (direct !== undefined && direct.trim().length > 0) {
    return direct;
  }
  const hasTaggedEntries = table !== undefined && Object.keys(table).length > 0;
  if (hasTaggedEntries) {
    for (const fallback of EMOTION_FALLBACK_CHAINS[core]) {
      const candidate = table[fallback];
      if (candidate !== undefined && candidate.trim().length > 0) {
        const msg = `slice ${slice}：portraitId "${portraitId}" 的情绪 "${core}" 未命中，已确定性回退至 "${fallback}"`;
        if (silentMissingEmotionMap) {
          reporter.info(msg);
        } else {
          reporter.degradeSoft(msg);
        }
        return candidate;
      }
    }
  }
  if (silentMissingEmotionMap) {
    reporter.info(
      `slice ${slice}：portraitId "${portraitId}" 尚未完成表情打标，已静默回退标准基准立绘（请求情绪：${core}）`,
    );
    return undefined;
  }
  reporter.degradeSoft(
    `slice ${slice}：portraitId "${portraitId}" 的情绪 "${core}" 未命中情绪表，未设置 expr`,
  );
  return undefined;
}

export function resolvePortraitAgainstWhitelist(
  reporter: NormalizeReporter,
  slice: number,
  rawId: string,
  portraits: ReadonlySet<string>,
  customAllowedPortraitUrls: ReadonlySet<string>,
  resolvePortrait?: (rawRef: string) => string | null,
): string | null {
  const trimmed = rawId.trim();
  const normalizedUrl = isCustomPortraitUrl(trimmed)
    ? normalizeCustomPortraitUrl(trimmed)
    : trimmed;
  if (customAllowedPortraitUrls.has(normalizedUrl)) {
    return normalizedUrl;
  }
  if (portraits.has(rawId)) {
    return rawId;
  }
  if (resolvePortrait !== undefined) {
    const resolved = resolvePortrait(rawId);
    if (resolved !== null && portraits.has(resolved)) {
      if (resolved !== rawId) {
        reporter.info(`slice ${slice}：立绘引用 "${rawId}" 已解析为 "${resolved}"`);
      }
      return resolved;
    }
  }
  return null;
}

export interface ParsedActorPos {
  readonly x?: number;
  readonly y?: number;
  readonly fromX?: number;
  readonly fromY?: number;
  readonly durationMs?: number;
}

export function parsePointTuple(raw: unknown): readonly [number, number] | undefined {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = asFiniteNumber(raw[0]);
    const y = asFiniteNumber(raw[1]);
    if (x !== undefined && y !== undefined) {
      return [x, y];
    }
  }
  if (isRecord(raw)) {
    const x = asFiniteNumber(raw.x);
    const y = asFiniteNumber(raw.y);
    if (x !== undefined && y !== undefined) {
      return [x, y];
    }
  }
  return undefined;
}

export function parseActorPos(
  reporter: NormalizeReporter,
  slice: number,
  item: Record<string, unknown>,
): ParsedActorPos {
  let x = asFiniteNumber(item.x);
  let y = asFiniteNumber(item.y);
  let fromX = asFiniteNumber(item.fromX);
  let fromY = asFiniteNumber(item.fromY);
  let durationMs =
    item.durationMs !== undefined
      ? clampNonNegativeWithSoftWarning(
          reporter,
          slice,
          'actors[].durationMs',
          asFiniteNumber(item.durationMs) ?? 0,
        )
      : undefined;

  const rawPos = item.pos;
  if (rawPos !== undefined) {
    const tuple = parsePointTuple(rawPos);
    if (tuple !== undefined && !isRecord(rawPos)) {
      if (x === undefined) x = tuple[0];
      if (y === undefined) y = tuple[1];
    } else if (isRecord(rawPos)) {
      const pf = parsePointTuple(rawPos.posfrom ?? rawPos.from);
      if (pf !== undefined) {
        if (fromX === undefined) fromX = pf[0];
        if (fromY === undefined) fromY = pf[1];
      }
      const pt = parsePointTuple(rawPos.posto ?? rawPos.to);
      if (pt !== undefined) {
        if (x === undefined) x = pt[0];
        if (y === undefined) y = pt[1];
      }
      if (fromX === undefined) fromX = asFiniteNumber(rawPos.fromX);
      if (fromY === undefined) fromY = asFiniteNumber(rawPos.fromY);
      if (x === undefined) x = asFiniteNumber(rawPos.x);
      if (y === undefined) y = asFiniteNumber(rawPos.y);
      const posDur = asFiniteNumber(rawPos.durationMs);
      if (posDur !== undefined && durationMs === undefined) {
        durationMs = clampNonNegativeWithSoftWarning(
          reporter,
          slice,
          'actors[].pos.durationMs',
          posDur,
        );
      }
    } else {
      reporter.degradeSoft(`slice ${slice}：actors[].pos 格式非法，已忽略`);
    }
  }

  return {
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(fromX === undefined ? {} : { fromX }),
    ...(fromY === undefined ? {} : { fromY }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

const OUTER_QUOTE_PAIRS: readonly (readonly [string, string])[] = [
  ['“', '”'],
  ['"', '"'],
  ['「', '」'],
  ['『', '』'],
];

/**
 * 确定性剥离带 speaker 台词的最外层成对引号：
 * 严格校验首引号与末引号为同一对匹配引号（中间不可提前闭合），
 * 防止误剥形如 `“台词A”动作描写“台词B”` 的混合句。
 */
export function stripMatchingOuterQuotes(raw: string): string {
  const text = raw.trim();
  if (text.length < 2) {
    return text;
  }
  const first = text[0];
  const last = text[text.length - 1];
  const pair = OUTER_QUOTE_PAIRS.find(([open, close]) => open === first && close === last);
  if (pair === undefined) {
    return text;
  }
  const [open, close] = pair;
  if (open === close) {
    for (let i = 1; i < text.length - 1; i += 1) {
      if (text[i] === close) {
        return text;
      }
    }
    const inner = text.slice(1, -1).trim();
    return inner.length > 0 ? inner : text;
  }
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0 && i < text.length - 1) {
        return text;
      }
      if (depth < 0) {
        return text;
      }
    }
  }
  if (depth !== 0) {
    return text;
  }
  const inner = text.slice(1, -1).trim();
  return inner.length > 0 ? inner : text;
}

/** 将地点字符串按 `\n`、`·`、`|`、`｜` 拆为主/副双行。 */
export function splitLocationTitleAndSubtitle(
  raw: string,
): { title: string; subtitle?: string } | null {
  const cleaned = raw.trim();
  if (cleaned.length === 0) {
    return null;
  }
  const byNewline = cleaned
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (byNewline.length >= 2) {
    const title = byNewline[0] ?? '';
    const subtitle = byNewline.slice(1).join(' · ');
    return { title, ...(subtitle.length > 0 ? { subtitle } : {}) };
  }
  const bySep = cleaned
    .split(/\s*(?:·|•|\||｜|——|--)\s*/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (bySep.length >= 2) {
    const title = bySep[0] ?? '';
    const subtitle = bySep.slice(1).join(' · ');
    return { title, ...(subtitle.length > 0 ? { subtitle } : {}) };
  }
  return { title: cleaned };
}

export function parseSourceLineNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  if (typeof raw === 'string') {
    const m = /^L?0*(\d+)$/iu.exec(raw.trim());
    if (m?.[1] !== undefined) {
      const n = Number.parseInt(m[1], 10);
      return Number.isInteger(n) && n >= 1 ? n : null;
    }
  }
  return null;
}

export function recordSourceLinesIntoSet(target: Set<number>, raw: unknown): void {
  if (raw === undefined || raw === null) return;
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 1) target.add(raw);
    return;
  }
  if (typeof raw === 'string') {
    const rangeMatch = /^L?0*(\d+)\s*(?:-|\.\.|~|至)\s*L?0*(\d+)$/iu.exec(raw.trim());
    if (rangeMatch?.[1] !== undefined && rangeMatch[2] !== undefined) {
      const lo = Math.min(Number.parseInt(rangeMatch[1], 10), Number.parseInt(rangeMatch[2], 10));
      const hi = Math.max(Number.parseInt(rangeMatch[1], 10), Number.parseInt(rangeMatch[2], 10));
      if (lo >= 1 && hi - lo <= 500) {
        for (let line = lo; line <= hi; line += 1) {
          target.add(line);
        }
      }
      return;
    }
    const single = parseSourceLineNumber(raw);
    if (single !== null) target.add(single);
    return;
  }
  if (Array.isArray(raw)) {
    const nums = raw
      .map((item) => parseSourceLineNumber(item))
      .filter((n): n is number => n !== null);
    if (nums.length === 2) {
      const [first, second] = nums;
      if (first !== undefined && second !== undefined) {
        const lo = Math.min(first, second);
        const hi = Math.max(first, second);
        if (hi - lo <= 500) {
          for (let line = lo; line <= hi; line += 1) {
            target.add(line);
          }
          return;
        }
      }
    }
    for (const n of nums) {
      target.add(n);
    }
  }
}

/** 将 `0..255` 或 `0..1` RGB 通道值规范化到 IR 要求的 `0..1` 区间。 */
export function normalizeRgbChannelToUnit(
  reporter: NormalizeReporter,
  slice: number,
  fieldLabel: string,
  value: number,
): number {
  if (value < 0) {
    reporter.degradeSoft(`slice ${slice}：${fieldLabel} (${value}) 为负数，已钳位为 0`);
    return 0;
  }
  if (value <= 1) {
    return value;
  }
  if (value <= 255) {
    return Number((value / 255).toFixed(4));
  }
  reporter.degradeSoft(`slice ${slice}：${fieldLabel} (${value}) 超出 255，已钳位为 1`);
  return 1;
}
