/**
 * 旁路 JSONL 标注 → 演出 IR 的确定性编译器。
 * 动态白名单拦幻觉资源；13 核心情绪本地查表 + 确定性回退；单行非法隔离；绝不抛异常。
 */

import type { SliceAnnotation } from '../../types/domain';
import { parseAnnotationJsonl } from '../annotation/jsonl';
import { CORE_EMOTION_NAMES, type CoreEmotion } from '../data/catalogs';
import { DEFAULT_DIRECTOR_PROMPTS, renderPromptTemplate } from '../director/default-prompts';
import { parseStageScript, type StageOp, StageOpSchema, type StageScript } from '../ir/schema';
import { DEFAULT_MAX_BEAT_VISIBLE_CHARS, splitOverflowBeatText } from '../text/beat-splitter';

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
  /** 单条台词/旁白防滚动条最大可见字数（默认 100；传 0 禁用自动兜底裁切）。 */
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
  'sfx',
  'location',
  'speaker',
  'text',
  'ref',
  'refs',
  'actors',
  'focus',
  'cameraShake',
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
  resolvePortraitEntity: ((portraitId: string) => string | null) | undefined;
  isGenericNpcPortrait: ((portraitId: string) => boolean) | undefined;
  playerNamesNormalized: ReadonlySet<string>;
  playerRawNames: readonly string[];
  boundPlayerPortraitLower: string | null;
  isUserDoctor: boolean;
  characterLocks: ReadonlyArray<{
    readonly key: string;
    readonly keyLower: string;
    readonly rule: CharacterLockRule;
  }>;
  customAllowedPortraitUrls: ReadonlySet<string>;
  playerPortraitBlocked: number;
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
    degrade(context, `slice ${slice}：情绪 "${emotion}" 不在 13 核心情绪白名单，未设置 expr`);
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
          degrade(context, msg);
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
  degrade(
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
    degrade(context, `slice ${slice}：情绪值非法（应为 13 核心情绪之一），未设置 expr`);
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

function processBgm(context: CompileContext, slice: number, raw: unknown): void {
  const key = asNonEmptyString(raw);
  if (key === undefined) {
    degrade(context, `slice ${slice}：bgm 值非法，已丢弃`);
    return;
  }
  if (!context.bgms.has(key)) {
    degrade(context, `slice ${slice}：BGM id "${key}" 不在白名单，已丢弃`);
    return;
  }
  pushOp(context, slice, { op: 'audio.bgm', key });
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
  if (speaker === undefined && payload.speaker !== undefined) {
    degrade(context, `slice ${slice}：speaker 非法，已按旁白处理`);
  }
  const text = speaker === undefined ? rawText : stripMatchingOuterQuotes(rawText);
  const chunks = splitOverflowBeatText(text, context.maxBeatChars);
  if (chunks.length > 1) {
    context.infos.push(
      `slice ${slice}：单拍正文超长已确定性兜底拆分为 ${chunks.length} 条连续节拍`,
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

/** 同屏同角色防分身：导演模式提供 resolvePortraitEntity 时，若目标立绘（或同 entityId 的其他形态）已在另一槽位在场，自动先清退旧槽。 */
function evictDuplicateActorSlots(
  context: CompileContext,
  slice: number,
  targetSlot: 0 | 1 | 2 | 3,
  portraitId: string,
): void {
  if (context.resolvePortraitEntity === undefined) {
    return;
  }
  const targetLower = portraitId.toLowerCase();
  const targetEntity = context.resolvePortraitEntity(portraitId);
  for (const [otherSlot, otherPortraitId] of [...context.activeActors.entries()]) {
    if (otherSlot === targetSlot) {
      continue;
    }
    const samePack = otherPortraitId.toLowerCase() === targetLower;
    const sameEntity =
      !samePack &&
      targetEntity !== null &&
      context.resolvePortraitEntity?.(otherPortraitId) === targetEntity;
    if (samePack || sameEntity) {
      pushOp(context, slice, { op: 'actor.exit', slot: otherSlot });
      context.activeActors.delete(otherSlot);
      if (samePack && context.isGenericNpcPortrait?.(portraitId) === true) {
        const msg = `slice ${slice}：同场多路人撞脸告警——泛化 NPC "${portraitId}" 已在 slot ${otherSlot} 在场，已自动清退旧槽；请为同场不同无名路人分别挑选不同的 packId`;
        context.warnings.push(msg);
        context.structuralErrors.push(msg);
      } else {
        context.infos.push(
          `slice ${slice}：同角色 "${portraitId}" 已在 slot ${otherSlot}（${otherPortraitId}）在场，已自动清退旧槽防分身`,
        );
      }
    }
  }
}

function normalizePlayerNameToken(raw: string): string {
  return raw.trim().replace(/#.*$/u, '').trim().toLowerCase();
}

function isPlayerNameRef(context: CompileContext, rawRef: string): boolean {
  if (context.playerNamesNormalized.size === 0) {
    return false;
  }
  const normalized = normalizePlayerNameToken(rawRef);
  return normalized.length > 0 && context.playerNamesNormalized.has(normalized);
}

function isBlockedPlayerPortrait(
  context: CompileContext,
  rawPortraitId: string,
  resolvedPortraitId: string | null,
  currentBeatIsPlayerSpeaker: boolean,
): boolean {
  if (context.playerNamesNormalized.size === 0 && !context.isUserDoctor) {
    return false;
  }
  const rawLower = rawPortraitId.trim().toLowerCase();
  const resolvedLower = resolvedPortraitId?.toLowerCase() ?? null;

  // Tier 1: 用户显式配置专属玩家立绘 → 严格放行该立绘包
  if (
    context.boundPlayerPortraitLower !== null &&
    (rawLower === context.boundPlayerPortraitLower ||
      resolvedLower === context.boundPlayerPortraitLower)
  ) {
    return false;
  }

  // Tier 2: 未配置专属立绘且玩家身份为官方「博士」 → 仅放行官方博士立绘白名单
  if (
    context.boundPlayerPortraitLower === null &&
    context.isUserDoctor &&
    resolvedLower !== null &&
    OFFICIAL_DOCTOR_PORTRAIT_IDS.has(resolvedLower)
  ) {
    return false;
  }

  // Tier 3（及其他非白名单情况）：命中玩家名 / 玩家实体匹配 / 非博士玩家发言时套用博士立绘 → 确定性拦截
  if (isPlayerNameRef(context, rawPortraitId)) {
    return true;
  }
  if (resolvedPortraitId !== null && context.matchSpeakerToPortrait !== undefined) {
    for (const playerName of context.playerRawNames) {
      if (context.matchSpeakerToPortrait(playerName, resolvedPortraitId)) {
        return true;
      }
    }
  }
  if (
    currentBeatIsPlayerSpeaker &&
    context.boundPlayerPortraitLower === null &&
    !context.isUserDoctor &&
    resolvedLower !== null &&
    OFFICIAL_DOCTOR_PORTRAIT_IDS.has(resolvedLower)
  ) {
    return true;
  }
  return false;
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
  const rawNorm = normalizePlayerNameToken(rawPortraitId);
  const resolvedLower = resolvedPortraitId?.toLowerCase() ?? null;
  const speakerNorm = currentSpeaker !== undefined ? normalizePlayerNameToken(currentSpeaker) : '';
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

function processEnterActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  blockedPlayerSlots: Set<0 | 1 | 2 | 3>,
  currentBeatIsPlayerSpeaker: boolean,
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
      blockedPlayerSlots.add(slot);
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
  if (isBlockedPlayerPortrait(context, rawPortraitId, portraitId, currentBeatIsPlayerSpeaker)) {
    context.playerPortraitBlocked += 1;
    blockedPlayerSlots.add(slot);
    const label = portraitId ?? rawPortraitId;
    const msg = `slice ${slice}：检测到试图为主角/玩家 "${label}" 绑定入场立绘，已确定性拦截（保留对白与旁白）`;
    context.warnings.push(msg);
    context.structuralErrors.push(msg);
    return;
  }
  if (portraitId === null) {
    degrade(context, `slice ${slice}：立绘 id "${rawPortraitId}" 不在白名单，已丢弃该元素`);
    return;
  }
  const expr = resolveActorEmotion(context, slice, portraitId, item);
  const op: StageOp =
    expr === undefined
      ? { op: 'actor.enter', slot, portraitId }
      : { op: 'actor.enter', slot, portraitId, expr };
  evictDuplicateActorSlots(context, slice, slot, portraitId);
  pushOp(context, slice, op);
  context.activeActors.set(slot, portraitId);
}

function processPoseActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  blockedPlayerSlots: Set<0 | 1 | 2 | 3>,
  currentBeatIsPlayerSpeaker: boolean,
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
          blockedPlayerSlots.add(slot);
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
      if (isBlockedPlayerPortrait(context, parsed, resolved, currentBeatIsPlayerSpeaker)) {
        context.playerPortraitBlocked += 1;
        blockedPlayerSlots.add(slot);
        const label = resolved ?? parsed;
        const msg = `slice ${slice}：检测到试图为主角/玩家 "${label}" 绑定换姿立绘，已确定性拦截（保留对白与旁白）`;
        context.warnings.push(msg);
        context.structuralErrors.push(msg);
        return;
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
      degrade(context, `slice ${slice}：pose 缺少 portraitId，无法解析情绪，未设置 expr`);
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
  if (portraitId !== undefined) {
    evictDuplicateActorSlots(context, slice, slot, portraitId);
  }
  pushOp(context, slice, op);
  if (portraitId !== undefined) {
    context.activeActors.set(slot, portraitId);
  }
}

function processExitActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
): void {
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
  blockedPlayerSlots: Set<0 | 1 | 2 | 3>,
  currentBeatIsPlayerSpeaker: boolean,
  currentSpeaker?: string,
): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：actors[${index}] 不是对象，已丢弃`);
    return;
  }
  const action = raw.action;
  if (action !== 'enter' && action !== 'pose' && action !== 'exit') {
    degrade(context, `slice ${slice}：actors[${index}].action 非法，已丢弃`);
    return;
  }
  const slot = toSlot(asFiniteNumber(raw.slot));
  if (slot === undefined) {
    degrade(context, `slice ${slice}：actors[${index}].slot 缺失或越界，已丢弃`);
    return;
  }
  if (action === 'enter') {
    processEnterActor(
      context,
      slice,
      raw,
      slot,
      blockedPlayerSlots,
      currentBeatIsPlayerSpeaker,
      currentSpeaker,
    );
    return;
  }
  if (action === 'pose') {
    processPoseActor(
      context,
      slice,
      raw,
      slot,
      blockedPlayerSlots,
      currentBeatIsPlayerSpeaker,
      currentSpeaker,
    );
    return;
  }
  processExitActor(context, slice, raw, slot);
}

function processActors(
  context: CompileContext,
  slice: number,
  raw: unknown,
  blockedPlayerSlots: Set<0 | 1 | 2 | 3>,
  currentBeatIsPlayerSpeaker: boolean,
  currentSpeaker?: string,
): void {
  if (!Array.isArray(raw)) {
    degrade(context, `slice ${slice}：actors 不是数组，已丢弃`);
    return;
  }
  for (let index = 0; index < raw.length; index += 1) {
    processActor(
      context,
      slice,
      index,
      raw[index],
      blockedPlayerSlots,
      currentBeatIsPlayerSpeaker,
      currentSpeaker,
    );
  }
}

function processCameraShake(context: CompileContext, slice: number, raw: unknown): void {
  if (!isRecord(raw)) {
    degrade(context, `slice ${slice}：cameraShake 不是对象，已丢弃`);
    return;
  }
  const amplitude = asFiniteNumber(raw.amplitude);
  if (amplitude === undefined || amplitude < 0 || amplitude > 100) {
    degrade(context, `slice ${slice}：cameraShake.amplitude 非法（应为 0..100）`);
    return;
  }
  const durationMs = asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：cameraShake.durationMs 非法（必须为非负数）`);
    return;
  }
  pushOp(context, slice, { op: 'camera.shake', amplitude, durationMs });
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
): { opIndex: number; slots: readonly (0 | 1 | 2 | 3)[] } | null {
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
    degrade(context, `slice ${slice}：focus 值非法，已丢弃`);
    return null;
  }
  const opIndex = context.ops.length;
  pushOp(context, slice, { op: 'actor.focus', slots, dimOthers: true });
  context.lastFocusedSlots = slots;
  return { opIndex, slots };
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
    pushOp(context, slice, { op: 'stage.bgEffect', name: null });
    context.activeBgEffect = false;
    return;
  }
  const mapped = BG_EFFECT_NAME_MAP[lower] ?? rawName.trim();
  pushOp(context, slice, { op: 'stage.bgEffect', name: mapped });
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
  pushOp(context, slice, {
    op: 'stage.effect',
    name: mapped,
    layer: 1,
  });
}

function processCurtain(context: CompileContext, slice: number, raw: unknown): void {
  const alpha =
    typeof raw === 'number' ? raw : isRecord(raw) ? asFiniteNumber(raw.alpha) : undefined;
  if (alpha === undefined || alpha < 0 || alpha > 1) {
    degrade(context, `slice ${slice}：curtain.alpha 非法（应为 0..1），已丢弃`);
    return;
  }
  const fillFrom = alpha > 0 ? 1 : 0;
  pushOp(context, slice, {
    op: 'screen.curtain',
    direction: 0,
    fillFrom,
    fillTo: fillFrom,
    alpha,
    fadeMs: 250,
  });
  context.activeCurtain = alpha > 0;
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

/** 识别旧版用作地点/时间切换报幕的 `subtitle`（含 `·` / `\n` / `|` 分隔且短于 44 字）。 */
function tryParseLegacyLocationSubtitle(raw: string): { title: string; subtitle?: string } | null {
  const cleaned = raw.trim();
  if (cleaned.length === 0 || cleaned.length > 44) {
    return null;
  }
  if (!/(?:\n|·|•|\||｜|——)/u.test(cleaned)) {
    return null;
  }
  return splitLocationTitleAndSubtitle(cleaned);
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
  const legacyLoc = tryParseLegacyLocationSubtitle(text);
  if (legacyLoc !== null) {
    pushOp(context, slice, {
      op: 'ui.location',
      title: legacyLoc.title,
      ...(legacyLoc.subtitle === undefined ? {} : { subtitle: legacyLoc.subtitle }),
    });
    context.activeLocation = true;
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
    .slice(0, 6);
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
    const key = asNonEmptyString(payload.bgm);
    if (key !== undefined && context.bgms.has(key)) return true;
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
      if (item.action === 'exit') return true;
      if (item.action === 'pose') return true;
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
    if (item.action !== 'enter' && item.action !== 'pose' && item.action !== 'exit') continue;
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

  // stage.set 硬切场语义：自动清退上一场景遗留的未声明旧立绘、暗幕与环境粒子。
  if (isHardSceneReset && hasResettableStageSetPayload(context, payload)) {
    const declaredSlots = collectDeclaredActorSlots(payload);
    for (const slot of [0, 1, 2, 3] as const) {
      if (context.activeActors.has(slot) && !declaredSlots.has(slot)) {
        pushOp(context, slice, { op: 'actor.exit', slot });
        context.activeActors.delete(slot);
        context.infos.push(`slice ${slice}：stage.set 切场自动清退未声明旧立绘 slot ${slot}`);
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
    if (context.activeBgEffect && payload.bgeffect === undefined) {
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
  if (payload.bgm !== undefined) {
    processBgm(context, slice, payload.bgm);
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
  const blockedPlayerSlots = new Set<0 | 1 | 2 | 3>();
  const rawSpeaker = asNonEmptyString(payload.speaker);
  const currentBeatIsPlayerSpeaker =
    rawSpeaker !== undefined && isPlayerNameRef(context, rawSpeaker);
  if (payload.actors !== undefined) {
    processActors(
      context,
      slice,
      payload.actors,
      blockedPlayerSlots,
      currentBeatIsPlayerSpeaker,
      rawSpeaker,
    );
  }
  syncThreeActorHorizontalSpread(
    context,
    slice,
    actorsStartOpIdx,
    prevSlot0Active,
    prevSlot2Active,
  );
  const explicitFocus =
    payload.focus !== undefined ? processFocus(context, slice, payload.focus) : null;
  if (blockedPlayerSlots.size > 0 && explicitFocus !== null) {
    const remainingSlots = explicitFocus.slots.filter((s) => !blockedPlayerSlots.has(s));
    if (remainingSlots.length !== explicitFocus.slots.length) {
      context.ops[explicitFocus.opIndex] = {
        op: 'actor.focus',
        slots: remainingSlots,
        dimOthers: true,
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
  if (payload.flash !== undefined) {
    processFlash(context, slice, payload.flash);
  }
  if (payload.fade !== undefined) {
    processFade(context, slice, payload.fade);
  }
  if (payload.location !== undefined) {
    processLocation(context, slice, payload.location);
  }
  const emittedSubtitle =
    payload.subtitle !== undefined ? processSubtitle(context, slice, payload.subtitle) : false;
  if (payload.sticker !== undefined) {
    processSticker(context, slice, payload.sticker);
  }

  // 防“在场发言人变黑”确定性纠偏：若发言人对应立绘仍在场，严禁被 focus="none" 或漏设焦点压暗。
  if (payload.text !== undefined && asNonEmptyString(payload.text) !== undefined) {
    const speaker = asNonEmptyString(payload.speaker);
    if (speaker !== undefined) {
      const matchedSlot = findMatchingActiveSlot(context, speaker);
      if (matchedSlot !== undefined) {
        if (explicitFocus !== null && explicitFocus.slots.length === 0) {
          context.ops[explicitFocus.opIndex] = {
            op: 'actor.focus',
            slots: [matchedSlot],
            dimOthers: true,
          };
          context.lastFocusedSlots = [matchedSlot];
          context.infos.push(
            `slice ${slice}：发言人 "${speaker}" 立绘仍在 slot ${matchedSlot} 在场，已自动纠正 focus="none" 为 slot ${matchedSlot}`,
          );
        } else if (
          payload.focus === undefined &&
          context.lastFocusedSlots !== null &&
          !context.lastFocusedSlots.includes(matchedSlot)
        ) {
          pushOp(context, slice, { op: 'actor.focus', slots: [matchedSlot], dimOthers: true });
          context.lastFocusedSlots = [matchedSlot];
          context.infos.push(
            `slice ${slice}：发言人 "${speaker}" 立绘在 slot ${matchedSlot} 在场，已自动补全焦点防止变暗`,
          );
        }
      }
    }
    // 若同一拍同时包含 subtitle 报幕与正文 text，先停靠展示报幕，推进正文前自动清掉报幕防常驻遮挡。
    if (emittedSubtitle && context.activeSubtitle) {
      pushOp(context, slice, { op: 'text.subtitle', text: null });
      context.activeSubtitle = false;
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
  context.scratchpadNote = note.trim().slice(0, 400);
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
  const playerNamesNormalized = new Set<string>();
  const playerRawNames: string[] = [];
  if (input.playerNames !== undefined && input.playerNames.length > 0) {
    playerNamesNormalized.add('{{user}}');
    for (const rawName of input.playerNames) {
      const trimmed = rawName.trim();
      const norm = normalizePlayerNameToken(trimmed);
      if (norm.length > 0 && !playerNamesNormalized.has(norm)) {
        playerNamesNormalized.add(norm);
      }
      if (trimmed.length > 0 && trimmed.toLowerCase() !== '{{user}}') {
        playerRawNames.push(trimmed);
      }
    }
  }
  const customPortraitRaw = input.userCustomPortraitId ?? input.boundPlayerPortrait;
  const customPortraitTrimmed =
    typeof customPortraitRaw === 'string' && customPortraitRaw.trim().length > 0
      ? customPortraitRaw.trim()
      : null;
  const boundPlayerPortraitLower =
    customPortraitTrimmed !== null ? customPortraitTrimmed.toLowerCase() : null;
  const isUserDoctor = isDoctorPlayerIdentity(input.playerNames, input.isUserDoctor);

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
      const keyLower = normalizePlayerNameToken(cleanKey);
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
    resolvePortraitEntity: input.resolvePortraitEntity,
    isGenericNpcPortrait: input.isGenericNpcPortrait,
    playerNamesNormalized,
    playerRawNames,
    boundPlayerPortraitLower,
    isUserDoctor,
    characterLocks,
    customAllowedPortraitUrls,
    playerPortraitBlocked: 0,
    silentMissingEmotionMap: input.silentMissingEmotionMap ?? false,
    maxBeatChars: input.maxBeatChars ?? DEFAULT_MAX_BEAT_VISIBLE_CHARS,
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
    playerPortraitBlockedCount: context.playerPortraitBlocked,
    referencedAnchors: context.referencedAnchors,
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
      ...(context.playerPortraitBlocked > 0
        ? { playerPortraitBlocked: context.playerPortraitBlocked }
        : {}),
    },
  };
}
