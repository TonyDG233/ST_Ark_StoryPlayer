/**
 * 旁路 JSONL 标注 → 演出 IR 的确定性编译器。
 * 动态白名单拦幻觉资源；13 核心情绪本地查表 + 确定性回退；单行非法隔离；绝不抛异常。
 */

import type { SliceAnnotation } from '../../types/domain';
import { parseAnnotationJsonl } from '../annotation/jsonl';
import { CORE_EMOTION_NAMES, type CoreEmotion } from '../data/catalogs';
import { DEFAULT_DIRECTOR_PROMPTS, renderPromptTemplate } from '../director/default-prompts';
import { parseStageScript, type StageOp, StageOpSchema, type StageScript } from '../ir/schema';
import { splitOverflowBeatText } from '../text/beat-splitter';

export interface AllowedAssets {
  backgrounds: readonly string[];
  portraits: readonly string[];
  bgms: readonly string[];
  /** 可选音效白名单（提供且非空时校验并规范化 sfx key，拦截幻觉 ID；留空则保持兼容透传）。 */
  sfx?: readonly string[];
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

/** 官方默认「博士」立绘白名单（仅在未指定玩家自定义立绘且玩家身份确认为博士时放行）。 */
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

export interface CompileAnnotationsInput {
  jsonl: string;
  allowedAssets: AllowedAssets;
  emotionMap?: EmotionMap;
  /** 可选原文锚点表（S001..Snnn）：当标注使用 `ref` / `refs` 时由编译器确定性回填原文。 */
  anchors?: Readonly<Record<string, AnchorTextEntry>>;
  /** 可选角色引用解析器：把「角色名」「角色名#状态」或大小写不敏感 packId 解析为规范 portraitId。 */
  resolvePortrait?: (rawRef: string) => string | null;
  /** 可选说话人与在场立绘匹配器：防止角色立绘在场发言时被误设为 focus="none" 压暗。 */
  matchSpeakerToPortrait?: (speaker: string, portraitId: string) => boolean;
  /** 可选立绘所属实体解析器：用于同屏同角色防分身去重（不同形态包同属一 entityId 时自动清退旧槽）。 */
  resolvePortraitEntity?: (portraitId: string) => string | null;
  /** 可选泛化路人 NPC 判定器：同场同一路人包占用两槽时发出防撞脸结构化告警。 */
  isGenericNpcPortrait?: (portraitId: string) => boolean;
  /** 可选主角/玩家名称列表（含 `{{user}}`、运行时用户名等）：确定性禁止 AI 给玩家绑定立绘。 */
  playerNames?: readonly string[];
  /** 若用户显式为玩家绑定了专属立绘 packId，严格优先放行该立绘（Tier 1）。 */
  userCustomPortraitId?: string | null;
  /** `userCustomPortraitId` 的兼容别名。 */
  boundPlayerPortrait?: string | null;
  /** 显式声明当前玩家身份是否为官方「博士」（用于 Tier 2 官方博士立绘白名单放行）。 */
  isUserDoctor?: boolean;
  /** 本聊级角色立绘锁定表（键为角色名/代称/packId，值可强制绑定指定 packId/URL 或强制无立绘）。 */
  characterLocks?: Readonly<Record<string, CharacterLockRule>>;
  /** 上一楼遗留的在场立绘（用于跨楼 stage.set 硬切场清退与同场发言焦点纠偏）。 */
  initialActors?: readonly InitialStageActor[];
  /**
   * 为 true 时（导演管线解耦模式）：某角色包尚未完成 face_emotions 打标，
   * 仅记结构化 info 并静默回退标准基准立绘，不计入 degraded 也不产生污染性 warning。
   */
  silentMissingEmotionMap?: boolean;
  /** 可选单拍最大字数拆拍上限（默认 `0` 禁用编译期逗号劈拍，由 AI 控制节拍、播放器 120 字分页接管）。 */
  maxBeatChars?: number;
  startSlice?: number;
}

export interface SliceOpRange {
  start: number;
  end: number;
}

export interface CompileAnnotationsResult {
  script: StageScript;
  sliceToOpRange: Record<number, SliceOpRange>;
  /** 导演通过 `director.scratchpad` 控制帧产出的最新记事板摘要（不进入 StageScript）。 */
  scratchpadNote: string | null;
  /** 本次编译触发主角/玩家立绘确定性硬护栏拦截的次数。 */
  playerPortraitBlockedCount: number;
  /** 本次通过 `ref`/`refs` 成功引用的唯一锚点 ID 列表（按引用顺序）。 */
  referencedAnchors: string[];
  /** 本次通过 `sourceLines` 声明覆盖的 1-based 原文自然段行号列表（升序去重）。 */
  coveredLines: number[];
  /** 结构化可纠偏错误（顶层误写 emotion、未知锚点、玩家立绘违禁、幻觉资源、非法 JSONL 等）。 */
  structuralErrors: string[];
  /** 将所有 `ref`/`refs` 展开回填为完整 `text` 的自包含 JSONL（用于无损落盘与导出重放）。 */
  expandedJsonl: string;
  warnings: string[];
  infos: string[];
  repairHint: string | null;
  stats: {
    lines: number;
    accepted: number;
    rejected: number;
    degraded: number;
    playerPortraitBlocked?: number;
  };
}

export const EMOTION_NAMES = CORE_EMOTION_NAMES;

/**
 * 导演侧三人同屏（slot 0/1/2 全部在场）时左右外扩偏移量（px，1280×720 基准）。
 * 对齐原版客户端与 Playground `multi` 预设 `posto="±100,0"`：
 * - 双人（slot 0 + slot 2）保持原版 440 / 840（间距 400px）；
 * - 三人（slot 0 + slot 1 + slot 2）自动外扩至 340 / 640 / 940（相邻间距 300px，L–R 600px），杜绝居中严重遮挡。
 */
export const DIRECTOR_THREE_ACTOR_SPREAD_X = 100;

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

const STAGE_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'background',
  'bgm',
  'bgmFadeMs',
  'sfx',
  'location',
  'speaker',
  'text',
  'ref',
  'refs',
  'sourceLines',
  'actors',
  'focus',
  'dimOthers',
  'keepActors',
  'keepBgEffect',
  'cameraShake',
  'cameraZoom',
  'cameraEffect',
  'bgTween',
  'flash',
  'fade',
  'bgeffect',
  'effect',
  'curtain',
  'subtitle',
  'sticker',
  'decision',
]);

const BG_EFFECT_NAME_MAP: Readonly<Record<string, string>> = {
  rain: 'avg_rain',
  snow: 'avg_snow',
  embers: 'avg_embers',
  dust: 'avg_dust',
  fog: 'avg_fog',
  sparkles: 'avg_sparkles',
};

const SCREEN_EFFECT_NAME_MAP: Readonly<Record<string, string>> = {
  slash: 'avg_slash',
  spark: 'avg_spark',
  glitch: 'avg_glitch',
};

interface CompileContext {
  ops: StageOp[];
  warnings: string[];
  infos: string[];
  structuralErrors: string[];
  referencedAnchors: string[];
  referencedAnchorSet: Set<string>;
  coveredLineSet: Set<number>;
  expandedLines: string[];
  degraded: number;
  backgrounds: ReadonlySet<string>;
  portraits: ReadonlySet<string>;
  bgms: ReadonlySet<string>;
  sfxByLower: ReadonlyMap<string, string>;
  anchors: Readonly<Record<string, AnchorTextEntry>> | undefined;
  emotionMap: EmotionMap | undefined;
  resolvePortrait: ((rawRef: string) => string | null) | undefined;
  matchSpeakerToPortrait: ((speaker: string, portraitId: string) => boolean) | undefined;
  characterLocks: ReadonlyArray<{
    readonly key: string;
    readonly keyLower: string;
    readonly rule: CharacterLockRule;
  }>;
  customAllowedPortraitUrls: ReadonlySet<string>;
  silentMissingEmotionMap: boolean;
  maxBeatChars: number;
  scratchpadNote: string | null;
  activeActors: Map<0 | 1 | 2 | 3, string>;
  threeActorSpreadActive: boolean;
  lastFocusedSlots: readonly (0 | 1 | 2 | 3)[] | null;
  activeSubtitle: boolean;
  activeLocation: boolean;
  activeSticker: boolean;
  activeCurtain: boolean;
  activeBgEffect: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return value.trim().length > 0 ? value : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toSlot(value: number | undefined): 0 | 1 | 2 | 3 | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return undefined;
}

function degrade(context: CompileContext, message: string): void {
  context.degraded += 1;
  context.warnings.push(message);
  context.structuralErrors.push(message);
}

/** 软降级：仅记录 degraded 与 warning，不写入阻断性的 structuralErrors。 */
function degradeSoft(context: CompileContext, message: string): void {
  context.degraded += 1;
  context.warnings.push(message);
}

function pushOp(context: CompileContext, slice: number, op: StageOp): void {
  const result = StageOpSchema.safeParse(op);
  if (result.success) {
    context.ops.push(op);
    return;
  }
  const message = result.error.issues[0]?.message ?? '未知错误';
  degrade(context, `slice ${slice}：生成的 op 未通过 IR 校验（${message}）`);
}

function resolveEmotion(
  context: CompileContext,
  slice: number,
  portraitId: string,
  emotion: string,
): string | undefined {
  if (!EMOTIONS.has(emotion)) {
    degradeSoft(
      context,
      `slice ${slice}：情绪 "${emotion}" 不在 13 核心情绪白名单，已回退默认表情`,
    );
    return undefined;
  }
  const core = emotion as CoreEmotion;
  const table = context.emotionMap?.[portraitId];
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
        if (context.silentMissingEmotionMap) {
          context.infos.push(msg);
        } else {
          degradeSoft(context, msg);
        }
        return candidate;
      }
    }
  }
  if (context.silentMissingEmotionMap) {
    context.infos.push(
      `slice ${slice}：portraitId "${portraitId}" 尚未完成表情打标，已静默回退标准基准立绘（请求情绪：${core}）`,
    );
    return undefined;
  }
  degradeSoft(
    context,
    `slice ${slice}：portraitId "${portraitId}" 的情绪 "${core}" 未命中情绪表，未设置 expr`,
  );
  return undefined;
}

function isCustomPortraitUrl(raw: string): boolean {
  return /^(?:https?:\/\/|data:image\/|\/)/iu.test(raw.trim());
}

function resolvePortraitId(context: CompileContext, slice: number, rawId: string): string | null {
  const trimmed = rawId.trim();
  if (context.customAllowedPortraitUrls.has(trimmed)) {
    return trimmed;
  }
  if (context.portraits.has(rawId)) {
    return rawId;
  }
  if (context.resolvePortrait !== undefined) {
    const resolved = context.resolvePortrait(rawId);
    if (resolved !== null && context.portraits.has(resolved)) {
      if (resolved !== rawId) {
        context.infos.push(`slice ${slice}：立绘引用 "${rawId}" 已解析为 "${resolved}"`);
      }
      return resolved;
    }
  }
  return null;
}

function resolveActorEmotion(
  context: CompileContext,
  slice: number,
  portraitId: string,
  item: Record<string, unknown>,
): string | undefined {
  const emotion = item.emotion;
  if (emotion === undefined) {
    return undefined;
  }
  if (typeof emotion !== 'string') {
    degradeSoft(context, `slice ${slice}：情绪值非法（应为 13 核心情绪之一），未设置 expr`);
    return undefined;
  }
  return resolveEmotion(context, slice, portraitId, emotion);
}

function processBackground(context: CompileContext, slice: number, raw: unknown): void {
  const id = asNonEmptyString(raw);
  if (id === undefined) {
    degrade(context, `slice ${slice}：background 值非法，已丢弃`);
    return;
  }
  if (!context.backgrounds.has(id)) {
    degrade(context, `slice ${slice}：背景 id "${id}" 不在白名单，已丢弃`);
    return;
  }
  pushOp(context, slice, { op: 'stage.background', id });
}

function clampRangeWithSoftWarning(
  context: CompileContext,
  slice: number,
  fieldLabel: string,
  value: number,
  min: number,
  max: number,
): number {
  if (value < min || value > max) {
    const clamped = Math.min(max, Math.max(min, value));
    degradeSoft(
      context,
      `slice ${slice}：${fieldLabel} (${value}) 超出 ${min}..${max}，已钳位为 ${clamped}`,
    );
    return clamped;
  }
  return value;
}

function clampNonNegativeWithSoftWarning(
  context: CompileContext,
  slice: number,
  fieldLabel: string,
  value: number,
): number {
  if (value < 0) {
    degradeSoft(context, `slice ${slice}：${fieldLabel} (${value}) 为负数，已钳位为 0`);
    return 0;
  }
  return value;
}

function parseOptionalFadeMs(
  context: CompileContext,
  slice: number,
  fieldLabel: string,
  raw: unknown,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = asFiniteNumber(raw);
  if (n === undefined) {
    degradeSoft(context, `slice ${slice}：${fieldLabel} 非数字，已忽略`);
    return undefined;
  }
  return clampNonNegativeWithSoftWarning(context, slice, fieldLabel, n);
}

function processBgm(
  context: CompileContext,
  slice: number,
  raw: unknown,
  topFadeMsRaw?: unknown,
): void {
  const topFadeMs = parseOptionalFadeMs(context, slice, 'bgmFadeMs', topFadeMsRaw);
  const stopBgm = (fadeMs?: number): void => {
    pushOp(context, slice, {
      op: 'audio.stopBgm',
      ...(fadeMs === undefined ? {} : { fadeMs }),
    });
  };

  if (raw === null) {
    stopBgm(topFadeMs);
    return;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const lowered = trimmed.toLowerCase();
    if (
      trimmed.length === 0 ||
      lowered === 'none' ||
      lowered === 'stop' ||
      lowered === 'clear' ||
      lowered === 'off'
    ) {
      stopBgm(topFadeMs);
      return;
    }
    if (!context.bgms.has(trimmed)) {
      degrade(context, `slice ${slice}：BGM id "${trimmed}" 不在白名单，已丢弃`);
      return;
    }
    pushOp(context, slice, {
      op: 'audio.bgm',
      key: trimmed,
      ...(topFadeMs === undefined ? {} : { fadeMs: topFadeMs }),
    });
    return;
  }
  if (isRecord(raw)) {
    const objFadeMs =
      parseOptionalFadeMs(context, slice, 'bgm.fadeMs', raw.fadeMs ?? raw.durationMs) ?? topFadeMs;
    const rawKey = raw.key;
    if (rawKey === null || rawKey === undefined) {
      stopBgm(objFadeMs);
      return;
    }
    const key = asNonEmptyString(rawKey)?.trim();
    if (
      key === undefined ||
      key.toLowerCase() === 'none' ||
      key.toLowerCase() === 'stop' ||
      key.toLowerCase() === 'clear' ||
      key.toLowerCase() === 'off'
    ) {
      stopBgm(objFadeMs);
      return;
    }
    if (!context.bgms.has(key)) {
      degrade(context, `slice ${slice}：BGM id "${key}" 不在白名单，已丢弃`);
      return;
    }
    let volume: number | undefined;
    if (raw.volume !== undefined) {
      const v = asFiniteNumber(raw.volume);
      if (v !== undefined) {
        volume = clampRangeWithSoftWarning(context, slice, 'bgm.volume', v, 0, 1);
      }
    }
    pushOp(context, slice, {
      op: 'audio.bgm',
      key,
      ...(objFadeMs === undefined ? {} : { fadeMs: objFadeMs }),
      ...(volume === undefined ? {} : { volume }),
    });
    return;
  }
  degrade(context, `slice ${slice}：bgm 值非法，已丢弃`);
}

function processSfx(context: CompileContext, slice: number, raw: unknown): void {
  const key = asNonEmptyString(raw);
  if (key === undefined) {
    degrade(context, `slice ${slice}：sfx 值非法，已丢弃`);
    return;
  }
  if (context.sfxByLower.size > 0) {
    const canonical = context.sfxByLower.get(key.trim().toLowerCase());
    if (canonical === undefined) {
      degrade(context, `slice ${slice}：SFX id "${key}" 不在白名单，已丢弃`);
      return;
    }
    pushOp(context, slice, { op: 'audio.sfx', key: canonical });
    return;
  }
  pushOp(context, slice, { op: 'audio.sfx', key });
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
    // 相同引号（如英文双引号 "..."）：中间只要再出现同类引号即视作多段引用，绝不剥离
    for (let i = 1; i < text.length - 1; i += 1) {
      if (text[i] === close) {
        return text;
      }
    }
    const inner = text.slice(1, -1).trim();
    return inner.length > 0 ? inner : text;
  }
  // 成对异形引号（如 “...” / 「...」）：按深度计数确保直到末字符才归零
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

function processText(
  context: CompileContext,
  slice: number,
  payload: Record<string, unknown>,
): void {
  const rawText = asNonEmptyString(payload.text);
  if (rawText === undefined) {
    degrade(context, `slice ${slice}：text 非法（应为非空字符串），已丢弃`);
    return;
  }
  const speaker = asNonEmptyString(payload.speaker);
  if (
    speaker === undefined &&
    payload.speaker !== undefined &&
    payload.speaker !== null &&
    payload.speaker !== ''
  ) {
    degrade(context, `slice ${slice}：speaker 非法，已按旁白处理`);
  }
  const text = speaker === undefined ? rawText : stripMatchingOuterQuotes(rawText);
  const chunks =
    context.maxBeatChars > 0 ? splitOverflowBeatText(text, context.maxBeatChars) : [text];
  if (chunks.length > 1) {
    context.infos.push(
      `slice ${slice}：单拍正文超长已按显式 maxBeatChars 拆分为 ${chunks.length} 条连续节拍`,
    );
  }
  for (const chunk of chunks) {
    if (speaker === undefined) {
      pushOp(context, slice, { op: 'text.narrate', text: chunk });
    } else {
      pushOp(context, slice, { op: 'text.say', speaker, text: chunk });
    }
  }
}

function normalizeLockToken(raw: string): string {
  return raw.trim().replace(/#.*$/u, '').trim().toLowerCase();
}

function findMatchingCharacterLock(
  context: CompileContext,
  rawPortraitId: string,
  resolvedPortraitId: string | null,
  currentSpeaker?: string,
): { readonly key: string; readonly rule: CharacterLockRule } | null {
  if (context.characterLocks.length === 0) {
    return null;
  }
  const rawNorm = normalizeLockToken(rawPortraitId);
  const resolvedLower = resolvedPortraitId?.toLowerCase() ?? null;
  const speakerNorm = currentSpeaker !== undefined ? normalizeLockToken(currentSpeaker) : '';
  for (const item of context.characterLocks) {
    if (item.keyLower === rawNorm || (resolvedLower !== null && item.keyLower === resolvedLower)) {
      return { key: item.key, rule: item.rule };
    }
    if (
      resolvedPortraitId !== null &&
      context.matchSpeakerToPortrait?.(item.key, resolvedPortraitId) === true
    ) {
      return { key: item.key, rule: item.rule };
    }
    if (
      speakerNorm.length > 0 &&
      item.keyLower === speakerNorm &&
      (resolvedPortraitId === null ||
        context.matchSpeakerToPortrait === undefined ||
        context.matchSpeakerToPortrait(currentSpeaker ?? '', resolvedPortraitId))
    ) {
      return { key: item.key, rule: item.rule };
    }
  }
  return null;
}

interface ParsedActorPos {
  readonly x?: number;
  readonly y?: number;
  readonly fromX?: number;
  readonly fromY?: number;
  readonly durationMs?: number;
}

function parsePointTuple(raw: unknown): readonly [number, number] | undefined {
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

function parseActorPos(
  context: CompileContext,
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
          context,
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
          context,
          slice,
          'actors[].pos.durationMs',
          posDur,
        );
      }
    } else {
      degradeSoft(context, `slice ${slice}：actors[].pos 格式非法，已忽略`);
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

function processEnterActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
): void {
  const rawPortraitId = asNonEmptyString(item.portraitId);
  if (rawPortraitId === undefined) {
    degrade(context, `slice ${slice}：enter 缺少合法 portraitId，已丢弃该元素`);
    return;
  }
  let portraitId = resolvePortraitId(context, slice, rawPortraitId);
  const matchedLock = findMatchingCharacterLock(context, rawPortraitId, portraitId, currentSpeaker);
  if (matchedLock !== null) {
    if (matchedLock.rule.mode === 'none') {
      blockedLockedSlots.add(slot);
      context.infos.push(
        `slice ${slice}：命中本聊立绘锁定 "${matchedLock.key}=无立绘"，已拦截入场`,
      );
      return;
    }
    const lockedTarget = resolvePortraitId(context, slice, matchedLock.rule.packId);
    if (lockedTarget !== null) {
      if (lockedTarget !== portraitId) {
        context.infos.push(
          `slice ${slice}：命中本聊立绘锁定 "${matchedLock.key}→${lockedTarget}"，已确定性覆写`,
        );
      }
      portraitId = lockedTarget;
    }
  }
  if (portraitId === null) {
    degrade(context, `slice ${slice}：立绘 id "${rawPortraitId}" 不在白名单，已丢弃该元素`);
    return;
  }
  const expr = resolveActorEmotion(context, slice, portraitId, item);
  const pos = parseActorPos(context, slice, item);
  const rawScale = asFiniteNumber(item.scale);
  const scale =
    rawScale !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].scale', rawScale, 0.01, 10)
      : undefined;
  const rawAlphaFrom = asFiniteNumber(item.alphaFrom);
  const alphaFrom =
    rawAlphaFrom !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].alphaFrom', rawAlphaFrom, 0, 1)
      : undefined;
  const rawAlpha = asFiniteNumber(item.alpha);
  const alpha =
    rawAlpha !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].alpha', rawAlpha, 0, 1)
      : undefined;
  const fadeMs =
    parseOptionalFadeMs(context, slice, 'actors[].fadeMs', item.fadeMs) ?? pos.durationMs;
  const block = typeof item.block === 'boolean' ? item.block : undefined;

  const op: StageOp = {
    op: 'actor.enter',
    slot,
    portraitId,
    ...(expr === undefined ? {} : { expr }),
    ...(pos.x === undefined ? {} : { x: pos.x }),
    ...(pos.y === undefined ? {} : { y: pos.y }),
    ...(pos.fromX === undefined ? {} : { fromX: pos.fromX }),
    ...(pos.fromY === undefined ? {} : { fromY: pos.fromY }),
    ...(scale === undefined ? {} : { scale }),
    ...(alphaFrom === undefined ? {} : { alphaFrom }),
    ...(alpha === undefined ? {} : { alpha }),
    ...(fadeMs === undefined ? {} : { fadeMs }),
    ...(block === undefined ? {} : { block }),
  };
  pushOp(context, slice, op);
  context.activeActors.set(slot, portraitId);
}

function processPoseActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
): void {
  let portraitId: string | undefined;
  let portraitDropped = false;
  if (item.portraitId !== undefined) {
    const parsed = asNonEmptyString(item.portraitId);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：pose 的 portraitId 非法，已丢弃该值`);
      portraitDropped = true;
    } else {
      let resolved = resolvePortraitId(context, slice, parsed);
      const matchedLock = findMatchingCharacterLock(context, parsed, resolved, currentSpeaker);
      if (matchedLock !== null) {
        if (matchedLock.rule.mode === 'none') {
          blockedLockedSlots.add(slot);
          if (context.activeActors.has(slot)) {
            pushOp(context, slice, { op: 'actor.exit', slot });
            context.activeActors.delete(slot);
          }
          context.infos.push(
            `slice ${slice}：命中本聊立绘锁定 "${matchedLock.key}=无立绘"，已拦截换姿`,
          );
          return;
        }
        const lockedTarget = resolvePortraitId(context, slice, matchedLock.rule.packId);
        if (lockedTarget !== null) {
          resolved = lockedTarget;
        }
      }
      if (resolved === null) {
        degrade(context, `slice ${slice}：立绘 id "${parsed}" 不在白名单，已丢弃该值`);
        portraitDropped = true;
      } else {
        portraitId = resolved;
      }
    }
  }

  let expr: string | undefined;
  // 立绘已降级时情绪必然无法查表；不重复计数。若省略 portraitId，优先复用当前槽位在场立绘。
  if (item.emotion !== undefined && !portraitDropped) {
    const effectivePortraitId = portraitId ?? context.activeActors.get(slot);
    if (effectivePortraitId === undefined) {
      degradeSoft(context, `slice ${slice}：pose 缺少 portraitId，无法解析情绪，未设置 expr`);
    } else {
      expr = resolveActorEmotion(context, slice, effectivePortraitId, item);
    }
  }

  const op: StageOp = {
    op: 'actor.pose',
    slot,
    ...(portraitId === undefined ? {} : { portraitId }),
    ...(expr === undefined ? {} : { expr }),
  };
  pushOp(context, slice, op);
  if (portraitId !== undefined) {
    context.activeActors.set(slot, portraitId);
  }
  const pos = parseActorPos(context, slice, item);
  const rawScale = asFiniteNumber(item.scale);
  if (
    pos.x !== undefined ||
    pos.y !== undefined ||
    pos.fromX !== undefined ||
    pos.fromY !== undefined ||
    rawScale !== undefined
  ) {
    const scale =
      rawScale !== undefined
        ? clampRangeWithSoftWarning(context, slice, 'actors[].scale', rawScale, 0.01, 10)
        : undefined;
    pushOp(context, slice, {
      op: 'actor.action',
      slot,
      action:
        rawScale !== undefined && pos.x === undefined && pos.y === undefined ? 'zoom' : 'move',
      ...(pos.x === undefined ? {} : { x: pos.x }),
      ...(pos.y === undefined ? {} : { y: pos.y }),
      ...(pos.fromX === undefined ? {} : { fromX: pos.fromX }),
      ...(pos.fromY === undefined ? {} : { fromY: pos.fromY }),
      ...(scale === undefined ? {} : { scale }),
      durationMs: pos.durationMs ?? 300,
    });
  }
}

const ACTOR_ACTION_DIRECTIONS: ReadonlySet<string> = new Set(['left', 'right', 'up', 'down']);

function processActorMotionAction(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  action: 'move' | 'jump' | 'shake' | 'zoom' | 'exit',
): void {
  const pos = parseActorPos(context, slice, item);
  const rawScale = asFiniteNumber(item.scale);
  const scale =
    rawScale !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].scale', rawScale, 0.01, 10)
      : undefined;
  const rawAlphaFrom = asFiniteNumber(item.alphaFrom);
  const alphaFrom =
    rawAlphaFrom !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].alphaFrom', rawAlphaFrom, 0, 1)
      : undefined;
  const rawAlphaTo = asFiniteNumber(item.alphaTo ?? item.alpha);
  const alphaTo =
    rawAlphaTo !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].alphaTo', rawAlphaTo, 0, 1)
      : undefined;
  const rawTimes = asFiniteNumber(item.times);
  const times =
    rawTimes !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].times', rawTimes, 0, 30)
      : undefined;
  const rawPower = asFiniteNumber(item.power);
  const power =
    rawPower !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'actors[].power', rawPower, 0, 300)
      : undefined;
  const rawRandom = asFiniteNumber(item.random);
  const random =
    rawRandom !== undefined
      ? clampNonNegativeWithSoftWarning(context, slice, 'actors[].random', rawRandom)
      : undefined;
  let direction: 'left' | 'right' | 'up' | 'down' | undefined;
  if (typeof item.direction === 'string') {
    const lower = item.direction.trim().toLowerCase();
    if (ACTOR_ACTION_DIRECTIONS.has(lower)) {
      direction = lower as 'left' | 'right' | 'up' | 'down';
    } else {
      degradeSoft(context, `slice ${slice}：actors[].direction "${item.direction}" 非法，已忽略`);
    }
  }
  const durationMs =
    pos.durationMs ?? parseOptionalFadeMs(context, slice, 'actors[].fadeMs', item.fadeMs) ?? 350;
  const block = typeof item.block === 'boolean' ? item.block : undefined;

  pushOp(context, slice, {
    op: 'actor.action',
    slot,
    action,
    ...(pos.x === undefined ? {} : { x: pos.x }),
    ...(pos.y === undefined ? {} : { y: pos.y }),
    ...(pos.fromX === undefined ? {} : { fromX: pos.fromX }),
    ...(pos.fromY === undefined ? {} : { fromY: pos.fromY }),
    ...(alphaFrom === undefined ? {} : { alphaFrom }),
    ...(alphaTo === undefined ? {} : { alphaTo }),
    ...(scale === undefined ? {} : { scale }),
    ...(times === undefined ? {} : { times }),
    ...(power === undefined ? {} : { power }),
    ...(random === undefined ? {} : { random }),
    ...(direction === undefined ? {} : { direction }),
    durationMs,
    ...(block === undefined ? {} : { block }),
  });
}

function processExitActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
): void {
  const hasMotionExit =
    item.direction !== undefined ||
    item.pos !== undefined ||
    item.x !== undefined ||
    item.y !== undefined;
  if (hasMotionExit) {
    processActorMotionAction(context, slice, item, slot, 'exit');
    context.activeActors.delete(slot);
    return;
  }
  let fadeMs: number | undefined;
  if (item.fadeMs !== undefined) {
    const parsed = asFiniteNumber(item.fadeMs);
    if (parsed === undefined || parsed < 0) {
      degrade(context, `slice ${slice}：exit.fadeMs 非法，已丢弃该值`);
    } else {
      fadeMs = parsed;
    }
  }
  const op: StageOp =
    fadeMs === undefined ? { op: 'actor.exit', slot } : { op: 'actor.exit', slot, fadeMs };
  pushOp(context, slice, op);
  context.activeActors.delete(slot);
}

function processActor(
  context: CompileContext,
  slice: number,
  index: number,
  raw: unknown,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：actors[${index}] 不是对象，已丢弃`);
    return;
  }
  const action = raw.action;
  if (
    action !== 'enter' &&
    action !== 'pose' &&
    action !== 'exit' &&
    action !== 'move' &&
    action !== 'jump' &&
    action !== 'shake' &&
    action !== 'zoom'
  ) {
    degrade(context, `slice ${slice}：actors[${index}].action 非法，已丢弃`);
    return;
  }
  const slot = toSlot(asFiniteNumber(raw.slot));
  if (slot === undefined) {
    degrade(context, `slice ${slice}：actors[${index}].slot 缺失或越界，已丢弃`);
    return;
  }
  if (action === 'enter') {
    processEnterActor(context, slice, raw, slot, blockedLockedSlots, currentSpeaker);
    return;
  }
  if (action === 'pose') {
    processPoseActor(context, slice, raw, slot, blockedLockedSlots, currentSpeaker);
    return;
  }
  if (action === 'exit') {
    processExitActor(context, slice, raw, slot);
    return;
  }
  processActorMotionAction(context, slice, raw, slot, action);
}

function processActors(
  context: CompileContext,
  slice: number,
  raw: unknown,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
): void {
  if (!Array.isArray(raw)) {
    degrade(context, `slice ${slice}：actors 不是数组，已丢弃`);
    return;
  }
  for (let index = 0; index < raw.length; index += 1) {
    processActor(context, slice, index, raw[index], blockedLockedSlots, currentSpeaker);
  }
}

function processCameraShake(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：cameraShake 不是对象，已丢弃`);
    return;
  }
  const stop = typeof raw.stop === 'boolean' ? raw.stop : undefined;
  const rawAmplitude =
    raw.amplitude !== undefined ? asFiniteNumber(raw.amplitude) : stop === true ? 0 : undefined;
  if (rawAmplitude === undefined) {
    degradeSoft(context, `slice ${slice}：cameraShake.amplitude 缺失或非数字，已丢弃`);
    return;
  }
  const rawDurationMs =
    raw.durationMs !== undefined ? asFiniteNumber(raw.durationMs) : stop === true ? 0 : undefined;
  if (rawDurationMs === undefined) {
    degradeSoft(context, `slice ${slice}：cameraShake.durationMs 缺失或非数字，已丢弃`);
    return;
  }
  const amplitude = clampRangeWithSoftWarning(
    context,
    slice,
    'cameraShake.amplitude',
    rawAmplitude,
    0,
    100,
  );
  const durationMs = clampNonNegativeWithSoftWarning(
    context,
    slice,
    'cameraShake.durationMs',
    rawDurationMs,
  );
  const rawXStrength = asFiniteNumber(raw.xStrength);
  const xStrength =
    rawXStrength !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'cameraShake.xStrength', rawXStrength, 0, 200)
      : undefined;
  const rawYStrength = asFiniteNumber(raw.yStrength);
  const yStrength =
    rawYStrength !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'cameraShake.yStrength', rawYStrength, 0, 200)
      : undefined;
  const rawVibrato = asFiniteNumber(raw.vibrato);
  const vibrato =
    rawVibrato !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'cameraShake.vibrato', rawVibrato, 1, 100)
      : undefined;
  const rawRandomness = asFiniteNumber(raw.randomness);
  const randomness =
    rawRandomness !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'cameraShake.randomness', rawRandomness, 0, 180)
      : undefined;
  const fadeOut = typeof raw.fadeOut === 'boolean' ? raw.fadeOut : undefined;
  const block = typeof raw.block === 'boolean' ? raw.block : undefined;

  pushOp(context, slice, {
    op: 'camera.shake',
    amplitude,
    durationMs,
    ...(xStrength === undefined ? {} : { xStrength }),
    ...(yStrength === undefined ? {} : { yStrength }),
    ...(vibrato === undefined ? {} : { vibrato }),
    ...(randomness === undefined ? {} : { randomness }),
    ...(fadeOut === undefined ? {} : { fadeOut }),
    ...(block === undefined ? {} : { block }),
    ...(stop === undefined ? {} : { stop }),
  });
}

function processCameraZoom(context: CompileContext, slice: number, raw: unknown): void {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const scale = clampRangeWithSoftWarning(context, slice, 'cameraZoom.scale', raw, 0.01, 10);
    pushOp(context, slice, { op: 'camera.zoom', scale, durationMs: 400 });
    return;
  }
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：cameraZoom 应为数字或对象，已丢弃`);
    return;
  }
  const rawScale = asFiniteNumber(raw.scale);
  if (rawScale === undefined) {
    degradeSoft(context, `slice ${slice}：cameraZoom.scale 缺失或非数字，已丢弃`);
    return;
  }
  const scale = clampRangeWithSoftWarning(context, slice, 'cameraZoom.scale', rawScale, 0.01, 10);
  const rawDur = raw.durationMs === undefined ? 400 : asFiniteNumber(raw.durationMs);
  const durationMs =
    rawDur === undefined
      ? 400
      : clampNonNegativeWithSoftWarning(context, slice, 'cameraZoom.durationMs', rawDur);
  pushOp(context, slice, { op: 'camera.zoom', scale, durationMs });
}

const CAMERA_EFFECT_ALIASES: Readonly<Record<string, 'grayscale' | 'colorinverse' | 'chaos'>> = {
  grayscale: 'grayscale',
  gray: 'grayscale',
  grey: 'grayscale',
  colorinverse: 'colorinverse',
  inverse: 'colorinverse',
  invert: 'colorinverse',
  chaos: 'chaos',
};

function processCameraEffect(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null || raw === 'none' || raw === 'clear' || raw === 'off') {
    for (const effect of ['grayscale', 'colorinverse', 'chaos'] as const) {
      pushOp(context, slice, { op: 'camera.effect', effect, amount: 0, durationMs: 250 });
    }
    return;
  }
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：cameraEffect 不是对象，已丢弃`);
    return;
  }
  const rawKind = asNonEmptyString(raw.effect ?? raw.kind);
  const effect = rawKind ? CAMERA_EFFECT_ALIASES[rawKind.trim().toLowerCase()] : undefined;
  if (effect === undefined) {
    degradeSoft(
      context,
      `slice ${slice}：cameraEffect.effect 非法（应为 grayscale / colorinverse / chaos），已丢弃`,
    );
    return;
  }
  const rawAmount = raw.amount === undefined ? 1 : asFiniteNumber(raw.amount);
  if (rawAmount === undefined) {
    degradeSoft(context, `slice ${slice}：cameraEffect.amount 非数字，已丢弃`);
    return;
  }
  const amount = clampRangeWithSoftWarning(context, slice, 'cameraEffect.amount', rawAmount, 0, 1);
  const rawInitAmount = asFiniteNumber(raw.initAmount);
  const initAmount =
    rawInitAmount !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'cameraEffect.initAmount', rawInitAmount, 0, 1)
      : undefined;
  const rawDur = raw.durationMs === undefined ? 300 : asFiniteNumber(raw.durationMs);
  const durationMs =
    rawDur === undefined
      ? 300
      : clampNonNegativeWithSoftWarning(context, slice, 'cameraEffect.durationMs', rawDur);
  const keep = typeof raw.keep === 'boolean' ? raw.keep : undefined;
  const block = typeof raw.block === 'boolean' ? raw.block : undefined;

  pushOp(context, slice, {
    op: 'camera.effect',
    effect,
    amount,
    ...(initAmount === undefined ? {} : { initAmount }),
    durationMs,
    ...(keep === undefined ? {} : { keep }),
    ...(block === undefined ? {} : { block }),
  });
}

function processBgTween(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：bgTween 不是对象，已丢弃`);
    return;
  }
  const xFrom = asFiniteNumber(raw.xFrom);
  const xTo = asFiniteNumber(raw.xTo ?? raw.x);
  const yFrom = asFiniteNumber(raw.yFrom);
  const yTo = asFiniteNumber(raw.yTo ?? raw.y);
  const rawXScaleFrom = asFiniteNumber(raw.xScaleFrom ?? raw.scaleFrom);
  const xScaleFrom =
    rawXScaleFrom !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'bgTween.xScaleFrom', rawXScaleFrom, 0.01, 10)
      : undefined;
  const rawXScaleTo = asFiniteNumber(raw.xScaleTo ?? raw.xScale ?? raw.scale);
  const xScaleTo =
    rawXScaleTo !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'bgTween.xScaleTo', rawXScaleTo, 0.01, 10)
      : undefined;
  const rawYScaleFrom = asFiniteNumber(raw.yScaleFrom ?? raw.scaleFrom);
  const yScaleFrom =
    rawYScaleFrom !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'bgTween.yScaleFrom', rawYScaleFrom, 0.01, 10)
      : undefined;
  const rawYScaleTo = asFiniteNumber(raw.yScaleTo ?? raw.yScale ?? raw.scale);
  const yScaleTo =
    rawYScaleTo !== undefined
      ? clampRangeWithSoftWarning(context, slice, 'bgTween.yScaleTo', rawYScaleTo, 0.01, 10)
      : undefined;
  const rawDur = raw.durationMs === undefined ? 600 : asFiniteNumber(raw.durationMs);
  const durationMs =
    rawDur === undefined
      ? 600
      : clampNonNegativeWithSoftWarning(context, slice, 'bgTween.durationMs', rawDur);
  const ease = asNonEmptyString(raw.ease)?.trim();
  const block = typeof raw.block === 'boolean' ? raw.block : undefined;

  pushOp(context, slice, {
    op: 'stage.backgroundTween',
    ...(xFrom === undefined ? {} : { xFrom }),
    ...(xTo === undefined ? {} : { xTo }),
    ...(yFrom === undefined ? {} : { yFrom }),
    ...(yTo === undefined ? {} : { yTo }),
    ...(xScaleFrom === undefined ? {} : { xScaleFrom }),
    ...(xScaleTo === undefined ? {} : { xScaleTo }),
    ...(yScaleFrom === undefined ? {} : { yScaleFrom }),
    ...(yScaleTo === undefined ? {} : { yScaleTo }),
    durationMs,
    ...(ease === undefined ? {} : { ease }),
    ...(block === undefined ? {} : { block }),
  });
}

function processFlash(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：flash 不是对象，已丢弃`);
    return;
  }
  let color = '#ffffff';
  if (raw.color !== undefined) {
    const parsed = asNonEmptyString(raw.color);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：flash.color 非法，已丢弃`);
      return;
    }
    color = parsed;
  }
  const durationMs = raw.durationMs === undefined ? 0 : asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：flash.durationMs 非法（必须为非负数）`);
    return;
  }
  pushOp(context, slice, { op: 'screen.flash', color, durationMs });
}

function processFade(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：fade 不是对象，已丢弃`);
    return;
  }
  let direction: 'in' | 'out' = 'out';
  if (raw.direction !== undefined) {
    if (raw.direction === 'in' || raw.direction === 'out') {
      direction = raw.direction;
    } else {
      degrade(context, `slice ${slice}：fade.direction 非法（应为 in/out）`);
      return;
    }
  }
  let color: string | undefined;
  if (raw.color !== undefined) {
    const parsed = asNonEmptyString(raw.color);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：fade.color 非法，已丢弃`);
      return;
    }
    color = parsed;
  }
  const durationMs = raw.durationMs === undefined ? 0 : asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：fade.durationMs 非法（必须为非负数）`);
    return;
  }
  const op: StageOp =
    color === undefined
      ? { op: 'screen.fade', direction, durationMs }
      : { op: 'screen.fade', direction, color, durationMs };
  pushOp(context, slice, op);
}

function processFocus(
  context: CompileContext,
  slice: number,
  raw: unknown,
  dimOthersRaw?: unknown,
): { opIndex: number; slots: readonly (0 | 1 | 2 | 3)[]; dimOthers: boolean } | null {
  let slots: (0 | 1 | 2 | 3)[] | null = null;
  if (raw === null) {
    slots = [];
  } else if (typeof raw === 'number') {
    const single = toSlot(asFiniteNumber(raw));
    slots = single === undefined ? null : [single];
  } else if (typeof raw === 'string') {
    const lowered = raw.trim().toLowerCase();
    if (lowered === 'l' || lowered === 'left' || lowered === '0') {
      slots = [0];
    } else if (lowered === 'm' || lowered === 'mid' || lowered === 'center' || lowered === '1') {
      slots = [1];
    } else if (lowered === 'r' || lowered === 'right' || lowered === '2') {
      slots = [2];
    } else if (lowered === '3') {
      slots = [3];
    } else if (lowered === 'all') {
      slots = [0, 1, 2];
    } else if (lowered === 'none' || lowered === 'null') {
      slots = [];
    }
  } else if (Array.isArray(raw)) {
    const picked: (0 | 1 | 2 | 3)[] = [];
    for (const item of raw) {
      const slot = toSlot(asFiniteNumber(item));
      if (slot !== undefined && !picked.includes(slot)) {
        picked.push(slot);
      }
    }
    slots = picked;
  }
  if (slots === null) {
    degradeSoft(context, `slice ${slice}：focus 值非法，已丢弃`);
    return null;
  }
  const dimOthers = typeof dimOthersRaw === 'boolean' ? dimOthersRaw : true;
  const opIndex = context.ops.length;
  pushOp(context, slice, { op: 'actor.focus', slots, dimOthers });
  context.lastFocusedSlots = slots;
  return { opIndex, slots, dimOthers };
}

function processBgEffect(context: CompileContext, slice: number, raw: unknown): void {
  const rawName =
    typeof raw === 'string' ? raw : isRecord(raw) ? asNonEmptyString(raw.name) : undefined;
  if (rawName === undefined) {
    degrade(context, `slice ${slice}：bgeffect 缺少 name，已丢弃`);
    return;
  }
  const lower = rawName.trim().toLowerCase();
  if (lower === 'none' || lower === 'clear' || lower === 'off') {
    const layer = isRecord(raw) ? asFiniteNumber(raw.layer) : undefined;
    pushOp(context, slice, {
      op: 'stage.bgEffect',
      name: null,
      ...(layer !== undefined ? { layer: Math.trunc(layer) } : {}),
    });
    context.activeBgEffect = false;
    return;
  }
  const mapped = BG_EFFECT_NAME_MAP[lower] ?? rawName.trim();
  const extra = isRecord(raw) ? raw : {};
  const x = asFiniteNumber(extra.x);
  const y = asFiniteNumber(extra.y);
  const rawLayer = asFiniteNumber(extra.layer);
  const layer =
    rawLayer !== undefined
      ? Math.trunc(clampRangeWithSoftWarning(context, slice, 'bgeffect.layer', rawLayer, 0, 5))
      : undefined;
  const fadeMs = parseOptionalFadeMs(context, slice, 'bgeffect.fadeMs', extra.fadeMs);
  const flip = typeof extra.flip === 'boolean' ? extra.flip : undefined;
  pushOp(context, slice, {
    op: 'stage.bgEffect',
    name: mapped,
    ...(layer === undefined ? {} : { layer }),
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(fadeMs === undefined ? {} : { fadeMs }),
    ...(flip === undefined ? {} : { flip }),
  });
  context.activeBgEffect = true;
}

function processScreenEffect(context: CompileContext, slice: number, raw: unknown): void {
  const rawName =
    typeof raw === 'string' ? raw : isRecord(raw) ? asNonEmptyString(raw.name) : undefined;
  if (rawName === undefined) {
    degrade(context, `slice ${slice}：effect 缺少 name，已丢弃`);
    return;
  }
  const lower = rawName.trim().toLowerCase();
  const mapped = SCREEN_EFFECT_NAME_MAP[lower] ?? rawName.trim();
  const extra = isRecord(raw) ? raw : {};
  const x = asFiniteNumber(extra.x);
  const y = asFiniteNumber(extra.y);
  const roz = asFiniteNumber(extra.roz);
  const rawLayer = asFiniteNumber(extra.layer);
  const layer =
    rawLayer !== undefined
      ? Math.trunc(clampRangeWithSoftWarning(context, slice, 'effect.layer', rawLayer, 0, 5))
      : 1;
  const delayMs = parseOptionalFadeMs(context, slice, 'effect.delayMs', extra.delayMs);
  pushOp(context, slice, {
    op: 'stage.effect',
    name: mapped,
    layer,
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(roz === undefined ? {} : { roz }),
    ...(delayMs === undefined ? {} : { delayMs }),
  });
}

const CURTAIN_DIRECTION_ALIASES: Readonly<Record<string, number>> = {
  clear: -1,
  none: -1,
  off: -1,
  top: 0,
  up: 0,
  topright: 1,
  right: 2,
  bottomright: 3,
  bottom: 4,
  down: 4,
  bottomleft: 5,
  left: 6,
  topleft: 7,
};

function processCurtain(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null || raw === 'none' || raw === 'clear' || raw === 'off') {
    pushOp(context, slice, {
      op: 'screen.curtain',
      direction: -1,
      fadeMs: 250,
    });
    context.activeCurtain = false;
    return;
  }

  let direction = 0;
  let alpha: number | undefined;
  let alphaFrom: number | undefined;
  let fillFrom: number | undefined;
  let fillTo: number | undefined;
  let fadeMs = 250;
  let grad: boolean | undefined;
  let delayMs: number | undefined;
  let block: boolean | undefined;

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    alpha = clampRangeWithSoftWarning(context, slice, 'curtain.alpha', raw, 0, 1);
  } else if (isRecord(raw)) {
    if (typeof raw.direction === 'string') {
      const mapped = CURTAIN_DIRECTION_ALIASES[raw.direction.trim().toLowerCase()];
      if (mapped !== undefined) {
        direction = mapped;
      } else {
        degradeSoft(context, `slice ${slice}：curtain.direction "${raw.direction}" 非法，已回退 0`);
      }
    } else if (raw.direction !== undefined) {
      const n = asFiniteNumber(raw.direction);
      if (n !== undefined) {
        direction = Math.trunc(
          clampRangeWithSoftWarning(context, slice, 'curtain.direction', n, -1, 7),
        );
      } else {
        degradeSoft(context, `slice ${slice}：curtain.direction 非数字，已回退 0`);
      }
    }
    if (raw.alpha !== undefined) {
      const a = asFiniteNumber(raw.alpha);
      if (a === undefined) {
        degradeSoft(context, `slice ${slice}：curtain.alpha 非数字，已丢弃`);
        return;
      }
      alpha = clampRangeWithSoftWarning(context, slice, 'curtain.alpha', a, 0, 1);
    } else if (direction >= 0) {
      alpha = 1;
    }
    if (raw.alphaFrom !== undefined) {
      const af = asFiniteNumber(raw.alphaFrom);
      if (af !== undefined) {
        alphaFrom = clampRangeWithSoftWarning(context, slice, 'curtain.alphaFrom', af, 0, 1);
      }
    }
    if (raw.fillFrom !== undefined) {
      const ff = asFiniteNumber(raw.fillFrom);
      if (ff !== undefined) {
        fillFrom = clampRangeWithSoftWarning(context, slice, 'curtain.fillFrom', ff, 0, 1);
      }
    }
    if (raw.fillTo !== undefined) {
      const ft = asFiniteNumber(raw.fillTo);
      if (ft !== undefined) {
        fillTo = clampRangeWithSoftWarning(context, slice, 'curtain.fillTo', ft, 0, 1);
      }
    }
    const parsedFade = parseOptionalFadeMs(
      context,
      slice,
      'curtain.fadeMs',
      raw.fadeMs ?? raw.durationMs,
    );
    if (parsedFade !== undefined) {
      fadeMs = parsedFade;
    }
    if (typeof raw.grad === 'boolean') {
      grad = raw.grad;
    }
    delayMs = parseOptionalFadeMs(context, slice, 'curtain.delayMs', raw.delayMs);
    if (typeof raw.block === 'boolean') {
      block = raw.block;
    }
  } else {
    degradeSoft(context, `slice ${slice}：curtain 格式非法，已丢弃`);
    return;
  }

  if (direction >= 0 && fillFrom === undefined && fillTo === undefined) {
    const defaultFill = (alpha ?? 1) > 0 ? 1 : 0;
    fillFrom = defaultFill;
    fillTo = defaultFill;
  }

  pushOp(context, slice, {
    op: 'screen.curtain',
    direction,
    ...(fillFrom === undefined ? {} : { fillFrom }),
    ...(fillTo === undefined ? {} : { fillTo }),
    ...(alpha === undefined ? {} : { alpha }),
    ...(alphaFrom === undefined ? {} : { alphaFrom }),
    fadeMs,
    ...(grad === undefined ? {} : { grad }),
    ...(delayMs === undefined ? {} : { delayMs }),
    ...(block === undefined ? {} : { block }),
  });
  context.activeCurtain = direction >= 0 && (alpha ?? 1) > 0;
}

/** 将地点字符串按 `\n`、`·`、`|`、`｜` 拆为主/副双行，供 `location` 字段与旧版地点 `subtitle` 复用。 */
function splitLocationTitleAndSubtitle(raw: string): { title: string; subtitle?: string } | null {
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

function processLocation(context: CompileContext, slice: number, raw: unknown): boolean {
  if (raw === null) {
    pushOp(context, slice, { op: 'ui.location', title: null });
    context.activeLocation = false;
    return false;
  }
  if (typeof raw === 'string') {
    const split = splitLocationTitleAndSubtitle(raw);
    if (split === null) {
      pushOp(context, slice, { op: 'ui.location', title: null });
      context.activeLocation = false;
      return false;
    }
    pushOp(context, slice, {
      op: 'ui.location',
      title: split.title,
      ...(split.subtitle === undefined ? {} : { subtitle: split.subtitle }),
    });
    context.activeLocation = true;
    return true;
  }
  if (isRecord(raw)) {
    const title = asNonEmptyString(raw.title);
    if (title === undefined) {
      if (raw.title === null) {
        pushOp(context, slice, { op: 'ui.location', title: null });
        context.activeLocation = false;
        return false;
      }
      degrade(context, `slice ${slice}：location 缺少有效 title，已丢弃`);
      return false;
    }
    const subtitle = asNonEmptyString(raw.subtitle);
    const durationMs = asFiniteNumber(raw.durationMs);
    pushOp(context, slice, {
      op: 'ui.location',
      title: title.trim(),
      ...(subtitle === undefined ? {} : { subtitle: subtitle.trim() }),
      ...(durationMs !== undefined && durationMs > 0 ? { durationMs } : {}),
    });
    context.activeLocation = true;
    return true;
  }
  degrade(context, `slice ${slice}：location 值非法，已丢弃`);
  return false;
}

function processSubtitle(context: CompileContext, slice: number, raw: unknown): boolean {
  const text =
    typeof raw === 'string'
      ? asNonEmptyString(raw)
      : isRecord(raw)
        ? asNonEmptyString(raw.text)
        : undefined;
  if (text === undefined) {
    pushOp(context, slice, { op: 'text.subtitle', text: null });
    context.activeSubtitle = false;
    return false;
  }
  pushOp(context, slice, { op: 'text.subtitle', text, alignment: 'center', delayMs: 24 });
  context.activeSubtitle = true;
  return true;
}

function processSticker(context: CompileContext, slice: number, raw: unknown): boolean {
  const text =
    typeof raw === 'string'
      ? asNonEmptyString(raw)
      : isRecord(raw)
        ? asNonEmptyString(raw.text)
        : undefined;
  if (text === undefined) {
    pushOp(context, slice, { op: 'text.stickerClear' });
    context.activeSticker = false;
    return false;
  }
  const id = (isRecord(raw) ? asNonEmptyString(raw.id) : undefined) ?? 'director_sticker';
  pushOp(context, slice, {
    op: 'text.sticker',
    id,
    text,
    alignment: 'center',
    delayMs: 24,
  });
  context.activeSticker = true;
  return true;
}

function processDecision(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw) || !Array.isArray(raw.options)) {
    degrade(context, `slice ${slice}：decision 缺少 options 数组，已丢弃`);
    return;
  }
  const options = raw.options
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, 12);
  if (options.length === 0) {
    degrade(context, `slice ${slice}：decision.options 为空，已丢弃`);
    return;
  }
  const rawValues = Array.isArray(raw.values) ? raw.values : [];
  const values = options.map((_opt, i) => {
    const v = rawValues[i];
    return typeof v === 'string' && v.trim().length > 0 ? v.trim() : String(i + 1);
  });
  pushOp(context, slice, { op: 'flow.decision', options, values });
}

function hasResettableStageSetPayload(
  context: CompileContext,
  payload: Record<string, unknown>,
): boolean {
  if (payload.background !== undefined) {
    const id = asNonEmptyString(payload.background);
    if (id !== undefined && context.backgrounds.has(id)) return true;
  }
  if (payload.bgm !== undefined) {
    if (payload.bgm === null) return true;
    const key = asNonEmptyString(payload.bgm);
    if (key !== undefined) {
      const lowered = key.trim().toLowerCase();
      if (lowered === 'none' || lowered === 'stop' || lowered === 'clear' || lowered === 'off') {
        return true;
      }
      if (context.bgms.has(key.trim())) return true;
    } else if (isRecord(payload.bgm)) {
      return true;
    }
  }
  if (asNonEmptyString(payload.sfx) !== undefined) return true;
  if (asNonEmptyString(payload.text) !== undefined) return true;
  if (
    payload.subtitle !== undefined ||
    payload.sticker !== undefined ||
    payload.location !== undefined
  ) {
    return true;
  }
  if (
    payload.bgeffect !== undefined ||
    payload.effect !== undefined ||
    payload.curtain !== undefined ||
    payload.cameraShake !== undefined ||
    payload.cameraZoom !== undefined ||
    payload.cameraEffect !== undefined ||
    payload.bgTween !== undefined ||
    payload.flash !== undefined ||
    payload.fade !== undefined ||
    payload.decision !== undefined
  ) {
    return true;
  }
  if (Array.isArray(payload.actors)) {
    for (const item of payload.actors) {
      if (!isRecord(item)) continue;
      const slot = toSlot(asFiniteNumber(item.slot));
      if (slot === undefined) continue;
      if (
        item.action === 'exit' ||
        item.action === 'pose' ||
        item.action === 'move' ||
        item.action === 'jump' ||
        item.action === 'shake' ||
        item.action === 'zoom'
      ) {
        return true;
      }
      if (item.action === 'enter') {
        const rawId = asNonEmptyString(item.portraitId);
        if (rawId !== undefined) {
          if (context.portraits.has(rawId)) return true;
          const resolved = context.resolvePortrait?.(rawId) ?? null;
          if (resolved !== null && context.portraits.has(resolved)) return true;
        }
      }
    }
  }
  return false;
}

function collectDeclaredActorSlots(payload: Record<string, unknown>): Set<0 | 1 | 2 | 3> {
  const slots = new Set<0 | 1 | 2 | 3>();
  if (!Array.isArray(payload.actors)) {
    return slots;
  }
  for (const item of payload.actors) {
    if (!isRecord(item)) continue;
    if (
      item.action !== 'enter' &&
      item.action !== 'pose' &&
      item.action !== 'exit' &&
      item.action !== 'move' &&
      item.action !== 'jump' &&
      item.action !== 'shake' &&
      item.action !== 'zoom'
    ) {
      continue;
    }
    const slot = toSlot(asFiniteNumber(item.slot));
    if (slot !== undefined) {
      slots.add(slot);
    }
  }
  return slots;
}

function findMatchingActiveSlot(
  context: CompileContext,
  speaker: string,
): 0 | 1 | 2 | 3 | undefined {
  for (const [slot, portraitId] of context.activeActors.entries()) {
    if (context.matchSpeakerToPortrait?.(speaker, portraitId)) {
      return slot;
    }
    const resolved = context.resolvePortrait?.(speaker);
    if (resolved !== null && resolved !== undefined && resolved === portraitId) {
      return slot;
    }
  }
  return undefined;
}

function resolveAnchorRefsIntoPayload(
  context: CompileContext,
  slice: number,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const hasRef = payload.ref !== undefined;
  const hasRefs = payload.refs !== undefined;
  if (!hasRef && !hasRefs) {
    return payload;
  }

  const requestedIds: string[] = [];
  if (hasRef) {
    const single = asNonEmptyString(payload.ref);
    if (single === undefined) {
      degrade(context, `slice ${slice}：ref 非法（应为非空锚点 ID 如 "S001"），已忽略`);
    } else {
      requestedIds.push(single.trim());
    }
  }
  if (hasRefs) {
    if (!Array.isArray(payload.refs) || payload.refs.length === 0) {
      degrade(context, `slice ${slice}：refs 非法（应为非空锚点 ID 数组），已忽略`);
    } else {
      for (const item of payload.refs) {
        const id = asNonEmptyString(item);
        if (id === undefined) {
          degrade(context, `slice ${slice}：refs 中包含非法锚点 ID，已忽略`);
        } else {
          requestedIds.push(id.trim());
        }
      }
    }
  }

  const resolvedEntries: AnchorTextEntry[] = [];
  for (const id of requestedIds) {
    const entry = context.anchors?.[id];
    if (entry === undefined) {
      degrade(context, `slice ${slice}：未知锚点引用 "${id}"，已丢弃`);
      continue;
    }
    if (!context.referencedAnchorSet.has(id)) {
      context.referencedAnchorSet.add(id);
      context.referencedAnchors.push(id);
    }
    resolvedEntries.push(entry);
  }

  if (resolvedEntries.length === 0) {
    return payload;
  }

  let joined = resolvedEntries[0]?.text ?? '';
  for (let i = 1; i < resolvedEntries.length; i += 1) {
    const prev = resolvedEntries[i - 1];
    const curr = resolvedEntries[i];
    if (curr === undefined) continue;
    const sameParagraph =
      prev !== undefined &&
      prev.paragraphIndex !== undefined &&
      curr.paragraphIndex !== undefined &&
      prev.paragraphIndex === curr.paragraphIndex;
    joined += sameParagraph ? curr.text : `\n${curr.text}`;
  }

  const nextPayload: Record<string, unknown> = { ...payload, text: joined };
  delete nextPayload.ref;
  delete nextPayload.refs;
  return nextPayload;
}

function parseSourceLineNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  if (typeof raw === 'string') {
    const m = /^L?(\d+)$/iu.exec(raw.trim());
    if (m?.[1] !== undefined) {
      const n = Number.parseInt(m[1], 10);
      return Number.isInteger(n) && n >= 1 ? n : null;
    }
  }
  return null;
}

function recordSourceLines(context: CompileContext, raw: unknown): void {
  if (raw === undefined || raw === null) return;
  if (typeof raw === 'number') {
    const n = parseSourceLineNumber(raw);
    if (n !== null) context.coveredLineSet.add(n);
    return;
  }
  if (typeof raw === 'string') {
    const rangeMatch = /^L?(\d+)\s*(?:-|\.\.|~)\s*L?(\d+)$/iu.exec(raw.trim());
    if (rangeMatch?.[1] !== undefined && rangeMatch[2] !== undefined) {
      const lo = Number.parseInt(rangeMatch[1], 10);
      const hi = Number.parseInt(rangeMatch[2], 10);
      if (lo >= 1 && hi >= lo && hi - lo <= 500) {
        for (let line = lo; line <= hi; line += 1) {
          context.coveredLineSet.add(line);
        }
      }
      return;
    }
    const single = parseSourceLineNumber(raw);
    if (single !== null) context.coveredLineSet.add(single);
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
            context.coveredLineSet.add(line);
          }
          return;
        }
      }
    }
    for (const n of nums) {
      context.coveredLineSet.add(n);
    }
  }
}

function processStagePayload(
  context: CompileContext,
  slice: number,
  rawPayload: Record<string, unknown>,
  isHardSceneReset: boolean,
): Record<string, unknown> {
  for (const key of Object.keys(rawPayload)) {
    if (!STAGE_PAYLOAD_KEYS.has(key)) {
      const msg =
        key === 'emotion'
          ? `slice ${slice}：顶层禁止写 "emotion" 字段，请将 emotion 放进 actors[{ action:"pose"|"enter", slot, portraitId?, emotion }] 内`
          : `slice ${slice}：未知 payload 键 "${key}" 已忽略`;
      context.warnings.push(msg);
      context.structuralErrors.push(msg);
    }
  }

  recordSourceLines(context, rawPayload.sourceLines);
  const payload = resolveAnchorRefsIntoPayload(context, slice, rawPayload);

  // 单拍过场报幕（subtitle / sticker）在推进到下一节拍或硬切场时自动淡出回收，绝不常驻卡死屏幕。
  if (context.activeSubtitle && payload.subtitle === undefined) {
    pushOp(context, slice, { op: 'text.subtitle', text: null });
    context.activeSubtitle = false;
  }
  if (context.activeSticker && payload.sticker === undefined) {
    pushOp(context, slice, { op: 'text.stickerClear' });
    context.activeSticker = false;
  }

  // stage.set 硬切场语义：自动清退上一场景遗留的未声明旧立绘、暗幕与环境粒子（支持 keepActors / keepBgEffect 显式保留）。
  if (isHardSceneReset && hasResettableStageSetPayload(context, payload)) {
    const keepActors = payload.keepActors === true;
    const keepBgEffect = payload.keepBgEffect === true;
    if (!keepActors) {
      const declaredSlots = collectDeclaredActorSlots(payload);
      for (const slot of [0, 1, 2, 3] as const) {
        if (context.activeActors.has(slot) && !declaredSlots.has(slot)) {
          pushOp(context, slice, { op: 'actor.exit', slot });
          context.activeActors.delete(slot);
          context.infos.push(`slice ${slice}：stage.set 切场自动清退未声明旧立绘 slot ${slot}`);
        }
      }
    }
    if (context.activeCurtain && payload.curtain === undefined) {
      pushOp(context, slice, {
        op: 'screen.curtain',
        direction: 0,
        fillFrom: 0,
        fillTo: 0,
        alpha: 0,
        fadeMs: 250,
      });
      context.activeCurtain = false;
    }
    if (!keepBgEffect && context.activeBgEffect && payload.bgeffect === undefined) {
      pushOp(context, slice, { op: 'stage.bgEffect', name: null });
      context.activeBgEffect = false;
    }
    if (context.activeLocation && payload.location === undefined) {
      pushOp(context, slice, { op: 'ui.location', title: null });
      context.activeLocation = false;
    }
    context.lastFocusedSlots = null;
  }

  if (payload.background !== undefined) {
    processBackground(context, slice, payload.background);
  }
  if (payload.bgTween !== undefined) {
    processBgTween(context, slice, payload.bgTween);
  }
  if (payload.bgm !== undefined) {
    processBgm(context, slice, payload.bgm, payload.bgmFadeMs);
  }
  if (payload.sfx !== undefined) {
    processSfx(context, slice, payload.sfx);
  }
  if (payload.bgeffect !== undefined) {
    processBgEffect(context, slice, payload.bgeffect);
  }
  const prevSlot0Active = context.activeActors.has(0);
  const prevSlot2Active = context.activeActors.has(2);
  const actorsStartOpIdx = context.ops.length;
  const blockedLockedSlots = new Set<0 | 1 | 2 | 3>();
  const rawSpeaker = asNonEmptyString(payload.speaker);
  if (payload.actors !== undefined) {
    processActors(context, slice, payload.actors, blockedLockedSlots, rawSpeaker);
  }
  syncThreeActorHorizontalSpread(
    context,
    slice,
    actorsStartOpIdx,
    prevSlot0Active,
    prevSlot2Active,
  );
  const explicitFocus =
    payload.focus !== undefined
      ? processFocus(context, slice, payload.focus, payload.dimOthers)
      : null;
  if (blockedLockedSlots.size > 0 && explicitFocus !== null) {
    const remainingSlots = explicitFocus.slots.filter((s) => !blockedLockedSlots.has(s));
    if (remainingSlots.length !== explicitFocus.slots.length) {
      context.ops[explicitFocus.opIndex] = {
        op: 'actor.focus',
        slots: remainingSlots,
        dimOthers: explicitFocus.dimOthers,
      };
      context.lastFocusedSlots = remainingSlots;
    }
  }
  if (payload.effect !== undefined) {
    processScreenEffect(context, slice, payload.effect);
  }
  if (payload.curtain !== undefined) {
    processCurtain(context, slice, payload.curtain);
  }
  if (payload.cameraShake !== undefined) {
    processCameraShake(context, slice, payload.cameraShake);
  }
  if (payload.cameraZoom !== undefined) {
    processCameraZoom(context, slice, payload.cameraZoom);
  }
  if (payload.cameraEffect !== undefined) {
    processCameraEffect(context, slice, payload.cameraEffect);
  }
  if (payload.flash !== undefined) {
    processFlash(context, slice, payload.flash);
  }
  if (payload.fade !== undefined) {
    processFade(context, slice, payload.fade);
  }
  if (payload.location !== undefined) {
    processLocation(context, slice, payload.location);
  }
  if (payload.subtitle !== undefined) {
    processSubtitle(context, slice, payload.subtitle);
  }
  if (payload.sticker !== undefined) {
    processSticker(context, slice, payload.sticker);
  }

  // 显式指定 focus 时 100% 忠实执行；仅当 AI 省略 focus 时应用对称默认聚焦规则：
  // 在场发言人聚焦该槽位；无立绘发言人/画外音全员变暗；纯旁白维持上一拍明暗。
  if (payload.text !== undefined && asNonEmptyString(payload.text) !== undefined) {
    if (payload.focus === undefined && context.activeActors.size > 0) {
      const speaker = asNonEmptyString(payload.speaker);
      const dimOthers = typeof payload.dimOthers === 'boolean' ? payload.dimOthers : true;
      if (speaker !== undefined) {
        const matchedSlot = findMatchingActiveSlot(context, speaker);
        if (matchedSlot !== undefined) {
          const alreadyFocused =
            context.lastFocusedSlots !== null &&
            context.lastFocusedSlots.length === 1 &&
            context.lastFocusedSlots[0] === matchedSlot;
          if (!alreadyFocused) {
            pushOp(context, slice, { op: 'actor.focus', slots: [matchedSlot], dimOthers });
            context.lastFocusedSlots = [matchedSlot];
          }
        } else if (
          context.matchSpeakerToPortrait !== undefined ||
          context.resolvePortrait !== undefined
        ) {
          const alreadyDimmed =
            context.lastFocusedSlots !== null && context.lastFocusedSlots.length === 0;
          if (!alreadyDimmed) {
            pushOp(context, slice, { op: 'actor.focus', slots: [], dimOthers });
            context.lastFocusedSlots = [];
          }
        }
      }
    }
    processText(context, slice, payload);
  } else if (payload.speaker !== undefined) {
    context.warnings.push(`slice ${slice}：speaker 缺少 text，已忽略`);
  }
  if (payload.decision !== undefined) {
    processDecision(context, slice, payload.decision);
  }
  return payload;
}

function syncThreeActorHorizontalSpread(
  context: CompileContext,
  slice: number,
  actorsStartOpIdx: number,
  prevSlot0Active: boolean,
  prevSlot2Active: boolean,
): void {
  const isThreeActorNow =
    context.activeActors.has(0) && context.activeActors.has(1) && context.activeActors.has(2);

  let enteredSlot0InSlice = false;
  let enteredSlot2InSlice = false;
  for (let i = actorsStartOpIdx; i < context.ops.length; i += 1) {
    const op = context.ops[i];
    if (op?.op !== 'actor.enter') continue;
    if (op.slot === 0) enteredSlot0InSlice = true;
    if (op.slot === 2) enteredSlot2InSlice = true;
  }

  if (isThreeActorNow) {
    // 同拍新登场的左/右槽直接带 ±100px 终态坐标，避免先落 440/840 再跳动。
    for (let i = actorsStartOpIdx; i < context.ops.length; i += 1) {
      const op = context.ops[i];
      if (op?.op !== 'actor.enter' || op.x !== undefined) continue;
      if (op.slot === 0) {
        context.ops[i] = { ...op, x: -DIRECTOR_THREE_ACTOR_SPREAD_X };
      } else if (op.slot === 2) {
        context.ops[i] = { ...op, x: DIRECTOR_THREE_ACTOR_SPREAD_X };
      }
    }
    // 若左/右槽在更早楼层/节拍已以双人位（x=0）在场，则平滑外移至 ±100px 给中间角色腾位。
    if (!context.threeActorSpreadActive) {
      if (prevSlot0Active && !enteredSlot0InSlice) {
        pushOp(context, slice, {
          op: 'actor.action',
          slot: 0,
          action: 'move',
          x: -DIRECTOR_THREE_ACTOR_SPREAD_X,
          durationMs: 240,
        });
      }
      if (prevSlot2Active && !enteredSlot2InSlice) {
        pushOp(context, slice, {
          op: 'actor.action',
          slot: 2,
          action: 'move',
          x: DIRECTOR_THREE_ACTOR_SPREAD_X,
          durationMs: 240,
        });
      }
    }
    context.threeActorSpreadActive = true;
    return;
  }

  if (context.threeActorSpreadActive) {
    // 退出三人态（如中槽离场恢复双人对话）时，保留在场的左/右槽平滑收回 440/840 标准双人位。
    if (context.activeActors.has(0) && !enteredSlot0InSlice) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot: 0,
        action: 'move',
        x: 0,
        durationMs: 240,
      });
    }
    if (context.activeActors.has(2) && !enteredSlot2InSlice) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot: 2,
        action: 'move',
        x: 0,
        durationMs: 240,
      });
    }
    context.threeActorSpreadActive = false;
  }
}

function processClear(context: CompileContext, slice: number): void {
  for (const slot of [0, 1, 2, 3] as const) {
    pushOp(context, slice, { op: 'actor.exit', slot });
  }
  context.activeActors.clear();
  context.threeActorSpreadActive = false;
  context.lastFocusedSlots = null;
  if (context.activeSubtitle) {
    pushOp(context, slice, { op: 'text.subtitle', text: null });
    context.activeSubtitle = false;
  }
  if (context.activeSticker) {
    pushOp(context, slice, { op: 'text.stickerClear' });
    context.activeSticker = false;
  }
  if (context.activeBgEffect) {
    pushOp(context, slice, { op: 'stage.bgEffect', name: null });
    context.activeBgEffect = false;
  }
  if (context.activeLocation) {
    pushOp(context, slice, { op: 'ui.location', title: null });
    context.activeLocation = false;
  }
  context.activeCurtain = false;
  pushOp(context, slice, { op: 'screen.fade', direction: 'out', durationMs: 0 });
}

function processScratchpad(
  context: CompileContext,
  slice: number,
  payload: Record<string, unknown>,
): void {
  const note = asNonEmptyString(payload.note);
  if (note === undefined) {
    context.infos.push(`slice ${slice}：director.scratchpad 缺少有效 note，已忽略`);
    return;
  }
  context.scratchpadNote = note.trim().slice(0, 600);
}

function processAnnotation(annotation: SliceAnnotation, context: CompileContext): void {
  switch (annotation.op) {
    case 'stage.set': {
      const effectivePayload = processStagePayload(
        context,
        annotation.slice,
        annotation.payload,
        true,
      );
      context.expandedLines.push(
        JSON.stringify({ op: annotation.op, slice: annotation.slice, payload: effectivePayload }),
      );
      return;
    }
    case 'stage.patch': {
      const effectivePayload = processStagePayload(
        context,
        annotation.slice,
        annotation.payload,
        false,
      );
      context.expandedLines.push(
        JSON.stringify({ op: annotation.op, slice: annotation.slice, payload: effectivePayload }),
      );
      return;
    }
    case 'stage.clear':
      processClear(context, annotation.slice);
      context.expandedLines.push(
        JSON.stringify({ op: annotation.op, slice: annotation.slice, payload: annotation.payload }),
      );
      return;
    case 'director.scratchpad':
      processScratchpad(context, annotation.slice, annotation.payload);
      context.expandedLines.push(
        JSON.stringify({ op: annotation.op, slice: annotation.slice, payload: annotation.payload }),
      );
      return;
    case 'meta.set':
      degrade(context, `slice ${annotation.slice}：meta.set 不产生 IR，已降级`);
      context.expandedLines.push(
        JSON.stringify({ op: annotation.op, slice: annotation.slice, payload: annotation.payload }),
      );
      return;
  }
}

function sampleList(items: readonly string[]): string {
  const samples = items.slice(0, 3);
  return samples.length === 0 ? '（无可用项）' : samples.join('、');
}

function buildRepairHint(rejected: number, allowed: AllowedAssets): string {
  return renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.compiler.noValidLinesRepairHintTemplate, {
    rejected,
    backgrounds: sampleList(allowed.backgrounds),
    portraits: sampleList(allowed.portraits),
  });
}

/** 把旁路 JSONL 编译为 IR；同输入的序列化结果逐字节稳定。 */
export function compileFromAnnotations(input: CompileAnnotationsInput): CompileAnnotationsResult {
  const parsed = parseAnnotationJsonl(input.jsonl);
  const initialActors = new Map<0 | 1 | 2 | 3, string>();
  if (input.initialActors !== undefined) {
    for (const actor of input.initialActors) {
      if (actor.portraitId.trim().length > 0) {
        initialActors.set(actor.slot, actor.portraitId);
      }
    }
  }
  const sfxByLower = new Map<string, string>();
  for (const sfxKey of input.allowedAssets.sfx ?? []) {
    const trimmed = sfxKey.trim();
    if (trimmed.length > 0 && !sfxByLower.has(trimmed.toLowerCase())) {
      sfxByLower.set(trimmed.toLowerCase(), trimmed);
    }
  }
  const customPortraitRaw = input.userCustomPortraitId ?? input.boundPlayerPortrait;
  const customPortraitTrimmed =
    typeof customPortraitRaw === 'string' && customPortraitRaw.trim().length > 0
      ? customPortraitRaw.trim()
      : null;

  const customAllowedPortraitUrls = new Set<string>();
  if (customPortraitTrimmed !== null && isCustomPortraitUrl(customPortraitTrimmed)) {
    customAllowedPortraitUrls.add(customPortraitTrimmed);
  }
  const characterLocks: Array<{
    readonly key: string;
    readonly keyLower: string;
    readonly rule: CharacterLockRule;
  }> = [];
  if (input.characterLocks !== undefined) {
    for (const [rawKey, rule] of Object.entries(input.characterLocks)) {
      const cleanKey = rawKey.trim();
      const keyLower = normalizeLockToken(cleanKey);
      if (cleanKey.length === 0 || keyLower.length === 0) continue;
      if (rule.mode === 'bind') {
        const cleanPack = rule.packId.trim();
        if (cleanPack.length === 0) continue;
        if (isCustomPortraitUrl(cleanPack)) {
          customAllowedPortraitUrls.add(cleanPack);
        }
        characterLocks.push({
          key: cleanKey,
          keyLower,
          rule: { mode: 'bind', packId: cleanPack },
        });
      } else {
        characterLocks.push({ key: cleanKey, keyLower, rule: { mode: 'none' } });
      }
    }
  }

  const context: CompileContext = {
    ops: [],
    warnings: [...parsed.warnings],
    infos: [],
    structuralErrors: parsed.rejected.length > 0 ? [...parsed.warnings] : [],
    referencedAnchors: [],
    referencedAnchorSet: new Set<string>(),
    coveredLineSet: new Set<number>(),
    expandedLines: [],
    degraded: 0,
    backgrounds: new Set(input.allowedAssets.backgrounds),
    portraits: new Set(input.allowedAssets.portraits),
    bgms: new Set(input.allowedAssets.bgms),
    sfxByLower,
    anchors: input.anchors,
    emotionMap: input.emotionMap,
    resolvePortrait: input.resolvePortrait,
    matchSpeakerToPortrait: input.matchSpeakerToPortrait,
    characterLocks,
    customAllowedPortraitUrls,
    silentMissingEmotionMap: input.silentMissingEmotionMap ?? false,
    maxBeatChars: input.maxBeatChars ?? 0,
    scratchpadNote: null,
    activeActors: initialActors,
    threeActorSpreadActive: initialActors.has(0) && initialActors.has(1) && initialActors.has(2),
    lastFocusedSlots: null,
    activeSubtitle: false,
    activeLocation: false,
    activeSticker: false,
    activeCurtain: false,
    activeBgEffect: false,
  };
  const sliceToOpRange: Record<number, SliceOpRange> = {};
  const offset = input.startSlice ?? 0;

  for (const annotation of parsed.accepted) {
    const start = context.ops.length;
    processAnnotation(annotation, context);
    const end = context.ops.length;
    if (end > start) {
      sliceToOpRange[annotation.slice + offset] = { start, end };
    }
  }

  const script = parseStageScript({
    irVersion: 1,
    source: 'annotations',
    ops: context.ops,
  });
  const repairHint =
    parsed.accepted.length === 0 && parsed.rejected.length > 0
      ? buildRepairHint(parsed.rejected.length, input.allowedAssets)
      : null;

  return {
    script,
    sliceToOpRange,
    scratchpadNote: context.scratchpadNote,
    playerPortraitBlockedCount: 0,
    referencedAnchors: context.referencedAnchors,
    coveredLines: [...context.coveredLineSet].sort((a, b) => a - b),
    structuralErrors: context.structuralErrors,
    expandedJsonl: context.expandedLines.join('\n'),
    warnings: context.warnings,
    infos: context.infos,
    repairHint,
    stats: {
      lines: parsed.accepted.length + parsed.rejected.length,
      accepted: parsed.accepted.length,
      rejected: parsed.rejected.length,
      degraded: context.degraded,
    },
  };
}
