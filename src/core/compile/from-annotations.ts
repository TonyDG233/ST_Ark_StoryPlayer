/**
 * 旁路 JSONL 标注 → 演出 IR 的确定性编译器（编排与 IR 发射层）。
 * - 输入校验、白名单、情绪查表与立绘锁收口于 `./annotation-normalize`；
 * - 默认时序表、硬切场/清场策略与语义预设注册表收口于 `./staging-presets`；
 * - 本文件仅负责按确定性顺序把校验后的旁路节拍发射为标准 `StageOp[]`，绝不抛异常。
 */

import type { SliceAnnotation } from '../../types/domain';
import { parseAnnotationJsonl } from '../annotation/jsonl';
import { DEFAULT_DIRECTOR_PROMPTS, renderPromptTemplate } from '../director/default-prompts';
import { parseStageScript, type StageOp, StageOpSchema, type StageScript } from '../ir/schema';
import { splitOverflowBeatText } from '../text/beat-splitter';
import {
  type AllowedAssets,
  type AnchorTextEntry,
  asFiniteNumber,
  asNonEmptyString,
  buildNormalizedCharacterLocks,
  type CharacterLockRule,
  clampNonNegativeWithSoftWarning,
  clampRangeWithSoftWarning,
  type EmotionMap,
  findMatchingCharacterLock,
  type InitialStageActor,
  isCustomPortraitUrl,
  isRecord,
  isUserCustomPortraitToken,
  isUserNoPortraitPlaceholder,
  type NormalizedCharacterLock,
  type NormalizeReporter,
  normalizeCustomPortraitUrl,
  normalizeRgbChannelToUnit,
  parseActorPos,
  parseOptionalFadeMs,
  recordSourceLinesIntoSet,
  resolveEmotionFromTable,
  resolvePortraitAgainstWhitelist,
  splitLocationTitleAndSubtitle,
  stripMatchingOuterQuotes,
  toSlot,
} from './annotation-normalize';
import {
  type ActorEnterModifier,
  type ActorExitModifier,
  BG_EFFECT_NAME_MAP,
  buildHardSceneResetOps,
  buildStageClearOps,
  CAMERA_EFFECT_ALIASES,
  CURTAIN_DIRECTION_ALIASES,
  DIRECTOR_THREE_ACTOR_SPREAD_X,
  FOCUSOUT_TARGET_ALIASES,
  mergePresetExpansions,
  type OverlayTextDefaults,
  parseExplicitTransitionMode,
  resolveStagingPreset,
  SCREEN_EFFECT_NAME_MAP,
  STAGING_DEFAULT_TIMINGS,
  STAGING_PRESET_REGISTRY,
  type StagingPresetExpansion,
} from './staging-presets';

export type {
  AllowedAssets,
  AnchorTextEntry,
  CharacterLockRule,
  EmotionMap,
  InitialStageActor,
} from './annotation-normalize';
export {
  EMOTION_FALLBACK_CHAINS,
  EMOTION_NAMES,
  isCustomPortraitUrl,
  isDoctorPlayerIdentity,
  isUserCustomPortraitToken,
  isUserNoPortraitPlaceholder,
  normalizeCustomPortraitUrl,
  OFFICIAL_DOCTOR_PORTRAIT_IDS,
  stripMatchingOuterQuotes,
  USER_CUSTOM_PORTRAIT_TOKEN,
  USER_NO_PORTRAIT_PLACEHOLDER,
} from './annotation-normalize';
export type { StagingPresetEntry, StagingPresetExpansion } from './staging-presets';
export {
  DEFAULT_PRESET_SFX_MAP,
  DIRECTOR_THREE_ACTOR_SPREAD_X,
  STAGING_DEFAULT_TIMINGS,
  STAGING_PRESET_REGISTRY,
} from './staging-presets';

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
  /** 可选立绘所属实体解析器（保留接口兼容）。 */
  resolvePortraitEntity?: (portraitId: string) => string | null;
  /** 可选泛化路人 NPC 判定器（保留接口兼容）。 */
  isGenericNpcPortrait?: (portraitId: string) => boolean;
  /** 可选主角/玩家名称列表（保留接口兼容）。 */
  playerNames?: readonly string[];
  /** 若用户显式为玩家绑定了专属立绘 packId/URL，严格优先放行该立绘。 */
  userCustomPortraitId?: string | null;
  /** `userCustomPortraitId` 的兼容别名。 */
  boundPlayerPortrait?: string | null;
  /** 显式声明当前玩家身份是否为官方「博士」（保留接口兼容）。 */
  isUserDoctor?: boolean;
  /** 本聊级角色立绘锁定表（键为角色名/代称/packId，值可强制绑定指定 packId/URL 或强制无立绘）。 */
  characterLocks?: Readonly<Record<string, CharacterLockRule>>;
  /** 上一楼遗留的在场立绘（用于跨楼 stage.set 硬切场清退与同场发言焦点纠偏）。 */
  initialActors?: readonly InitialStageActor[];
  /** 上一楼遗留的当前背景 ID（用于跨楼 `stage.set` 换背景时识别场景切换并自动套用默认黑幕转场）。 */
  initialBackground?: string | null;
  /** 为 true 时，某角色包尚未完成表情打标仅记 info 并静默回退标准基准立绘，不计入 degraded。 */
  silentMissingEmotionMap?: boolean;
  /** 可选单拍最大字数拆拍上限（默认 `0` 禁用编译期逗号劈拍）。 */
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
  /** 本次编译触发主角/玩家立绘确定性硬护栏拦截的次数（历史字段，保留为 0 兼容）。 */
  playerPortraitBlockedCount: number;
  /** 本次通过 `ref`/`refs` 成功引用的唯一锚点 ID 列表（按引用顺序）。 */
  referencedAnchors: string[];
  /** 本次通过 `sourceLines` 声明覆盖的 1-based 原文自然段行号列表（升序去重）。 */
  coveredLines: number[];
  /** 结构化可纠偏错误（顶层误写 emotion、未知锚点、幻觉资源、非法 JSONL 等）。 */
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

/** 与 `src/core/annotation/slice-annotation.ts` 的 `FLAT_BEAT_KNOWN_KEYS` 保持严格同步。 */
const STAGE_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'background',
  'backgroundFadeMs',
  'bgm',
  'bgmFadeMs',
  'bgmVolume',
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
  'keepSfx',
  'cameraShake',
  'cameraZoom',
  'cameraEffect',
  'focusout',
  'bgTween',
  'flash',
  'fade',
  'blocker',
  'bgeffect',
  'effect',
  'curtain',
  'subtitle',
  'sticker',
  'hideDialog',
  'delayMs',
  'delay',
  'preset',
  'presets',
  'transition',
  'transitionSpeed',
  'decision',
]);

const ACTOR_ACTION_DIRECTIONS: ReadonlySet<string> = new Set(['left', 'right', 'up', 'down']);
const TEXT_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right']);
const DIALOG_VARIANTS: ReadonlySet<string> = new Set(['normal', 'comm', 'banner']);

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
  loopableSfxLower: ReadonlySet<string>;
  anchors: Readonly<Record<string, AnchorTextEntry>> | undefined;
  emotionMap: EmotionMap | undefined;
  resolvePortrait: ((rawRef: string) => string | null) | undefined;
  resolvePortraitEntity: ((portraitId: string) => string | null) | undefined;
  isGenericNpcPortrait: ((portraitId: string) => boolean) | undefined;
  matchSpeakerToPortrait: ((speaker: string, portraitId: string) => boolean) | undefined;
  characterLocks: readonly NormalizedCharacterLock[];
  customAllowedPortraitUrls: ReadonlySet<string>;
  userCustomPortraitId: string | null;
  playerNameSet: ReadonlySet<string>;
  silentMissingEmotionMap: boolean;
  maxBeatChars: number;
  scratchpadNote: string | null;
  activeBackground: string | null;
  activeBgm: string | null;
  activeActors: Map<0 | 1 | 2 | 3, string>;
  /** 仅挂有玩家无立绘占位符的虚拟槽位（后端静默忽略其入场/换姿/动作/退场/聚焦，不占实际舞台槽位）。 */
  placeholderSlots: Set<0 | 1 | 2 | 3>;
  /** 各槽位立绘放大（actor.lean_in / scale > 1）安全倒计时（拍数），防止放大态永久锁死成巨人。 */
  activeActorZoomBeatsLeft: Map<0 | 1 | 2 | 3, number>;
  threeActorSpreadActive: boolean;
  /** 双人误挤相邻槽位（0+1 / 1+2）时的中槽自动对称位移（0 / -200 / +200），不改原 slot 编号。 */
  adjacentTwoActorSpreadSlot1X: number;
  lastFocusedSlots: readonly (0 | 1 | 2 | 3)[] | null;
  activeSubtitle: boolean;
  keepSubtitle: boolean;
  activeLocation: boolean;
  activeSticker: boolean;
  activeStickerId: string | null;
  keepSticker: boolean;
  explicitKeepSticker: boolean;
  activeCurtain: boolean;
  activeBgEffect: boolean;
  /** camera.speedline 剩余安全拍数倒计时（防止导演漏关导致全屏速度线锁死整楼）。 */
  activeSpeedlineBeatsLeft: number | null;
  activeCameraEffect: boolean;
  activeCameraZoom: boolean;
  activeFocusout: boolean;
  activeInterlude: boolean;
  activeCutin: boolean;
  activeTint: boolean;
  activeRumble: boolean;
  activeLoopSfx: boolean;
  /** 活跃循环 SFX 声道及其可选拍数倒计时（null 表示无固定拍数上限，需显式关闭或切场淡出）。 */
  activeLoopSfxDeadlines: Map<string, number | null>;
  reporter: NormalizeReporter;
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
  return resolveEmotionFromTable(
    context.reporter,
    slice,
    portraitId,
    emotion,
    context.emotionMap,
    context.silentMissingEmotionMap,
  );
}

function peekValidBackgroundTarget(
  context: CompileContext,
  raw: unknown,
): { readonly valid: boolean; readonly id: string | null } {
  if (raw === null) return { valid: true, id: null };
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const lowered = trimmed.toLowerCase();
    if (lowered === 'none' || lowered === 'clear' || lowered === 'off') {
      return { valid: true, id: null };
    }
    if (trimmed.length === 0 || !context.backgrounds.has(raw)) {
      return { valid: false, id: null };
    }
    return { valid: true, id: raw };
  }
  if (isRecord(raw)) {
    const rawId = raw.id;
    if (rawId === null) return { valid: true, id: null };
    const parsedId = asNonEmptyString(rawId);
    if (parsedId === undefined) return { valid: false, id: null };
    const lowered = parsedId.trim().toLowerCase();
    if (lowered === 'none' || lowered === 'clear' || lowered === 'off') {
      return { valid: true, id: null };
    }
    if (!context.backgrounds.has(parsedId)) return { valid: false, id: null };
    return { valid: true, id: parsedId };
  }
  return { valid: false, id: null };
}

function processBackground(
  context: CompileContext,
  slice: number,
  raw: unknown,
  topFadeMsRaw?: unknown,
  defaultFadeMs?: number,
  defaultBlock?: boolean,
): void {
  const explicitTopFadeMs = parseOptionalFadeMs(
    context.reporter,
    slice,
    'backgroundFadeMs',
    topFadeMsRaw,
  );
  const topFadeMs = explicitTopFadeMs ?? defaultFadeMs;
  const blockOpt = defaultBlock === undefined ? {} : { block: defaultBlock };

  if (raw === null) {
    pushOp(context, slice, {
      op: 'stage.background',
      id: null,
      ...(topFadeMs === undefined ? {} : { fadeMs: topFadeMs }),
      ...blockOpt,
    });
    context.activeBackground = null;
    return;
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const lowered = trimmed.toLowerCase();
    if (lowered === 'none' || lowered === 'clear' || lowered === 'off') {
      pushOp(context, slice, {
        op: 'stage.background',
        id: null,
        ...(topFadeMs === undefined ? {} : { fadeMs: topFadeMs }),
        ...blockOpt,
      });
      context.activeBackground = null;
      return;
    }
    if (trimmed.length === 0) {
      degrade(context, `slice ${slice}：background 值非法，已丢弃`);
      return;
    }
    if (!context.backgrounds.has(raw)) {
      degrade(context, `slice ${slice}：背景 id "${raw}" 不在白名单，已丢弃`);
      return;
    }
    pushOp(context, slice, {
      op: 'stage.background',
      id: raw,
      ...(topFadeMs === undefined ? {} : { fadeMs: topFadeMs }),
      ...blockOpt,
    });
    context.activeBackground = raw;
    return;
  }

  if (isRecord(raw)) {
    const objFadeMs =
      parseOptionalFadeMs(
        context.reporter,
        slice,
        'background.fadeMs',
        raw.fadeMs ?? raw.durationMs,
      ) ?? topFadeMs;
    const rawId = raw.id;
    let id: string | null;
    if (rawId === null) {
      id = null;
    } else {
      const parsedId = asNonEmptyString(rawId);
      if (parsedId === undefined) {
        degrade(context, `slice ${slice}：background.id 非法，已丢弃`);
        return;
      }
      const lowered = parsedId.trim().toLowerCase();
      if (lowered === 'none' || lowered === 'clear' || lowered === 'off') {
        id = null;
      } else {
        if (!context.backgrounds.has(parsedId)) {
          degrade(context, `slice ${slice}：背景 id "${parsedId}" 不在白名单，已丢弃`);
          return;
        }
        id = parsedId;
      }
    }
    const x = asFiniteNumber(raw.x);
    const y = asFiniteNumber(raw.y);
    const rawXScale = asFiniteNumber(raw.xScale ?? raw.scale);
    const xScale =
      rawXScale !== undefined
        ? clampRangeWithSoftWarning(
            context.reporter,
            slice,
            'background.xScale',
            rawXScale,
            0.01,
            10,
          )
        : undefined;
    const rawYScale = asFiniteNumber(raw.yScale ?? raw.scale);
    const yScale =
      rawYScale !== undefined
        ? clampRangeWithSoftWarning(
            context.reporter,
            slice,
            'background.yScale',
            rawYScale,
            0.01,
            10,
          )
        : undefined;
    const block = typeof raw.block === 'boolean' ? raw.block : defaultBlock;

    pushOp(context, slice, {
      op: 'stage.background',
      id,
      ...(objFadeMs === undefined ? {} : { fadeMs: objFadeMs }),
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(xScale === undefined ? {} : { xScale }),
      ...(yScale === undefined ? {} : { yScale }),
      ...(block === undefined ? {} : { block }),
    });
    context.activeBackground = id;
    return;
  }

  degrade(context, `slice ${slice}：background 值非法，已丢弃`);
}

function isNonClearingLocation(raw: unknown): boolean {
  if (raw === null || raw === undefined) {
    return false;
  }
  const checkText = (value: unknown): boolean => {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    const lowered = trimmed.toLowerCase();
    return trimmed.length > 0 && lowered !== 'none' && lowered !== 'clear' && lowered !== 'off';
  };
  if (typeof raw === 'string') {
    return checkText(raw);
  }
  if (isRecord(raw)) {
    return checkText(raw.title ?? raw.text);
  }
  return false;
}

function peekBgmTarget(
  context: CompileContext,
  raw: unknown,
  topFadeMsRaw?: unknown,
):
  | { readonly kind: 'stop' }
  | { readonly kind: 'play'; readonly key: string; readonly explicitFadeMs?: number }
  | null {
  const isStopWord = (s: string): boolean => {
    const l = s.trim().toLowerCase();
    return l.length === 0 || l === 'none' || l === 'stop' || l === 'clear' || l === 'off';
  };
  const topFade = asFiniteNumber(topFadeMsRaw);
  if (raw === null) {
    return { kind: 'stop' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (isStopWord(trimmed)) {
      return { kind: 'stop' };
    }
    if (!context.bgms.has(trimmed)) {
      return null;
    }
    return {
      kind: 'play',
      key: trimmed,
      ...(topFade === undefined ? {} : { explicitFadeMs: topFade }),
    };
  }
  if (isRecord(raw)) {
    const objFade = asFiniteNumber(raw.fadeMs ?? raw.durationMs) ?? topFade;
    const rawKey = raw.key;
    if (rawKey === null || rawKey === undefined) {
      return { kind: 'stop' };
    }
    const key = asNonEmptyString(rawKey)?.trim();
    if (key === undefined || isStopWord(key)) {
      return { kind: 'stop' };
    }
    if (!context.bgms.has(key)) {
      return null;
    }
    return { kind: 'play', key, ...(objFade === undefined ? {} : { explicitFadeMs: objFade }) };
  }
  return null;
}

function processBgm(
  context: CompileContext,
  slice: number,
  raw: unknown,
  topFadeMsRaw?: unknown,
): void {
  const topFadeMs = parseOptionalFadeMs(context.reporter, slice, 'bgmFadeMs', topFadeMsRaw);
  const stopBgm = (fadeMs?: number): void => {
    const effectiveFadeMs = fadeMs ?? STAGING_DEFAULT_TIMINGS.bgmStopFadeMs;
    pushOp(context, slice, {
      op: 'audio.stopBgm',
      fadeMs: effectiveFadeMs,
    });
    context.activeBgm = null;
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
    const effectiveFadeMs = topFadeMs ?? STAGING_DEFAULT_TIMINGS.bgmFadeMs;
    pushOp(context, slice, {
      op: 'audio.bgm',
      key: trimmed,
      fadeMs: effectiveFadeMs,
    });
    context.activeBgm = trimmed;
    return;
  }
  if (isRecord(raw)) {
    const objFadeMs =
      parseOptionalFadeMs(context.reporter, slice, 'bgm.fadeMs', raw.fadeMs ?? raw.durationMs) ??
      topFadeMs;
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
        volume = clampRangeWithSoftWarning(context.reporter, slice, 'bgm.volume', v, 0, 1);
      }
    }
    const effectiveFadeMs = objFadeMs ?? STAGING_DEFAULT_TIMINGS.bgmFadeMs;
    pushOp(context, slice, {
      op: 'audio.bgm',
      key,
      fadeMs: effectiveFadeMs,
      ...(volume === undefined ? {} : { volume }),
    });
    context.activeBgm = key;
    return;
  }
  degrade(context, `slice ${slice}：bgm 值非法，已丢弃`);
}

function processBgmVolume(context: CompileContext, slice: number, raw: unknown): void {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const volume = clampRangeWithSoftWarning(context.reporter, slice, 'bgmVolume', raw, 0, 1);
    pushOp(context, slice, {
      op: 'audio.bgmVolume',
      volume,
      fadeMs: STAGING_DEFAULT_TIMINGS.bgmVolumeFadeMs,
    });
    return;
  }
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：bgmVolume 应为数字或对象，已丢弃`);
    return;
  }
  const rawVol = asFiniteNumber(raw.volume);
  if (rawVol === undefined) {
    degradeSoft(context, `slice ${slice}：bgmVolume.volume 缺失或非数字，已丢弃`);
    return;
  }
  const volume = clampRangeWithSoftWarning(
    context.reporter,
    slice,
    'bgmVolume.volume',
    rawVol,
    0,
    1,
  );
  const fadeMs =
    parseOptionalFadeMs(
      context.reporter,
      slice,
      'bgmVolume.fadeMs',
      raw.fadeMs ?? raw.durationMs,
    ) ?? STAGING_DEFAULT_TIMINGS.bgmVolumeFadeMs;
  pushOp(context, slice, { op: 'audio.bgmVolume', volume, fadeMs });
}

function clearActiveLoopSfx(context: CompileContext, channel?: string): void {
  if (channel === undefined) {
    context.activeLoopSfxDeadlines.clear();
    context.activeLoopSfx = false;
    return;
  }
  context.activeLoopSfxDeadlines.delete(channel);
  context.activeLoopSfx = context.activeLoopSfxDeadlines.size > 0;
}

function processSfx(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null) {
    pushOp(context, slice, { op: 'audio.stopSfx' });
    clearActiveLoopSfx(context);
    return;
  }
  if (typeof raw === 'string') {
    const key = asNonEmptyString(raw);
    if (key === undefined) {
      degrade(context, `slice ${slice}：sfx 值非法，已丢弃`);
      return;
    }
    const lowered = key.trim().toLowerCase();
    if (lowered === 'none' || lowered === 'stop' || lowered === 'clear' || lowered === 'off') {
      pushOp(context, slice, { op: 'audio.stopSfx' });
      clearActiveLoopSfx(context);
      return;
    }
    if (context.sfxByLower.size > 0) {
      const canonical = context.sfxByLower.get(lowered);
      if (canonical === undefined) {
        degrade(context, `slice ${slice}：SFX id "${key}" 不在白名单，已丢弃`);
        return;
      }
      pushOp(context, slice, { op: 'audio.sfx', key: canonical });
      return;
    }
    pushOp(context, slice, { op: 'audio.sfx', key });
    return;
  }
  if (isRecord(raw)) {
    const channel = asNonEmptyString(raw.channel)?.trim();
    if (raw.stop === true || raw.key === null) {
      const fadeMs = parseOptionalFadeMs(
        context.reporter,
        slice,
        'sfx.fadeMs',
        raw.fadeMs ?? raw.durationMs,
      );
      pushOp(context, slice, {
        op: 'audio.stopSfx',
        ...(channel === undefined ? {} : { channel }),
        ...(fadeMs === undefined ? {} : { fadeMs }),
      });
      clearActiveLoopSfx(context, channel);
      return;
    }
    const rawKey = asNonEmptyString(raw.key);
    if (rawKey === undefined) {
      degrade(context, `slice ${slice}：sfx.key 缺失或非法，已丢弃`);
      return;
    }
    let key = rawKey;
    if (context.sfxByLower.size > 0) {
      const canonical = context.sfxByLower.get(rawKey.trim().toLowerCase());
      if (canonical === undefined) {
        degrade(context, `slice ${slice}：SFX id "${rawKey}" 不在白名单，已丢弃`);
        return;
      }
      key = canonical;
    }
    let volume: number | undefined;
    if (raw.volume !== undefined) {
      const v = asFiniteNumber(raw.volume);
      if (v !== undefined) {
        volume = clampRangeWithSoftWarning(context.reporter, slice, 'sfx.volume', v, 0, 1);
      }
    }
    let loop = typeof raw.loop === 'boolean' ? raw.loop : undefined;
    if (
      loop === true &&
      context.loopableSfxLower.size > 0 &&
      !context.loopableSfxLower.has(key.trim().toLowerCase())
    ) {
      loop = false;
      degradeSoft(
        context,
        `slice ${slice}：SFX "${key}" 为一次性/非循环音效（once），已自动关闭 loop 防循环断档`,
      );
    }
    const delayMs = parseOptionalFadeMs(context.reporter, slice, 'sfx.delayMs', raw.delayMs);
    const rawDurMs =
      raw.durationMs !== undefined
        ? raw.durationMs
        : typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec)
          ? raw.durationSec * 1000
          : undefined;
    const durationMs =
      rawDurMs !== undefined
        ? parseOptionalFadeMs(context.reporter, slice, 'sfx.durationMs', rawDurMs)
        : undefined;
    const rawBeats = raw.beats ?? raw.loopBeats;
    let loopBeats: number | null = null;
    if (loop === true && rawBeats !== undefined) {
      const parsedBeats = asFiniteNumber(rawBeats);
      if (parsedBeats !== undefined && parsedBeats > 0) {
        loopBeats = Math.max(1, Math.min(50, Math.round(parsedBeats)));
      }
    }
    // 循环 SFX 未显式指定 channel 时统一归入默认循环声道 "env"，防止多个循环音叠加且确保与 audio.sfx_fade_out 对齐；
    // 单次 SFX（loop !== true）保持 channel 省略，允许与背景循环环境音自然叠播。
    const effectiveChannel = loop === true ? (channel ?? 'env') : channel;
    pushOp(context, slice, {
      op: 'audio.sfx',
      key,
      ...(effectiveChannel === undefined ? {} : { channel: effectiveChannel }),
      ...(volume === undefined ? {} : { volume }),
      ...(loop === undefined ? {} : { loop }),
      ...(delayMs === undefined ? {} : { delayMs }),
      ...(durationMs === undefined || durationMs <= 0 ? {} : { durationMs }),
    });
    if (loop === true && effectiveChannel !== undefined) {
      // 若循环音附带了显式 durationMs，仍记录活跃态供切场提前淡出，但拍数倒计时仅由显式 beats 驱动
      context.activeLoopSfxDeadlines.set(effectiveChannel, loopBeats);
      context.activeLoopSfx = true;
    }
    return;
  }
  degrade(context, `slice ${slice}：sfx 值非法，已丢弃`);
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

function findMatchingEnterModifier(
  modifiers: readonly ActorEnterModifier[] | undefined,
  slot: 0 | 1 | 2 | 3,
): ActorEnterModifier | undefined {
  if (modifiers === undefined || modifiers.length === 0) return undefined;
  return modifiers.find((m) => m.slot === slot) ?? modifiers.find((m) => m.slot === undefined);
}

function findMatchingExitModifier(
  modifiers: readonly ActorExitModifier[] | undefined,
  slot: 0 | 1 | 2 | 3,
): ActorExitModifier | undefined {
  if (modifiers === undefined || modifiers.length === 0) return undefined;
  return modifiers.find((m) => m.slot === slot) ?? modifiers.find((m) => m.slot === undefined);
}

function portraitBaseIdentity(portraitId: string): string {
  const hash = portraitId.indexOf('#');
  const packId = hash >= 0 ? portraitId.slice(0, hash) : portraitId;
  const at = packId.indexOf('@');
  const withoutGroup = at >= 0 ? packId.slice(0, at) : packId;
  const dollar = withoutGroup.indexOf('$');
  return (dollar >= 0 ? withoutGroup.slice(0, dollar) : withoutGroup).trim().toLowerCase();
}

function isSameNamedCharacter(
  context: CompileContext,
  portraitA: string,
  portraitB: string,
): boolean {
  if (
    context.isGenericNpcPortrait?.(portraitA) === true ||
    context.isGenericNpcPortrait?.(portraitB) === true
  ) {
    return false;
  }
  if (portraitBaseIdentity(portraitA) === portraitBaseIdentity(portraitB)) {
    return true;
  }
  if (context.resolvePortraitEntity !== undefined) {
    const entityA = context.resolvePortraitEntity(portraitA);
    const entityB = context.resolvePortraitEntity(portraitB);
    if (entityA !== null && entityB !== null && entityA === entityB) {
      return true;
    }
  }
  return false;
}

function exitDuplicateCharacterSlots(
  context: CompileContext,
  slice: number,
  targetSlot: 0 | 1 | 2 | 3,
  portraitId: string,
  explicitlyExitedSlots: ReadonlySet<0 | 1 | 2 | 3>,
  enteredInBeat: ReadonlySet<0 | 1 | 2 | 3>,
): void {
  for (const [otherSlot, activePid] of [...context.activeActors.entries()]) {
    if (
      otherSlot === targetSlot ||
      explicitlyExitedSlots.has(otherSlot) ||
      enteredInBeat.has(otherSlot)
    ) {
      continue;
    }
    if (isSameNamedCharacter(context, activePid, portraitId)) {
      pushOp(context, slice, { op: 'actor.exit', slot: otherSlot, fadeMs: 0 });
      context.activeActors.delete(otherSlot);
      context.activeActorZoomBeatsLeft.delete(otherSlot);
      context.infos.push(
        `slice ${slice}：角色 "${portraitId}" 从槽位 ${otherSlot} 迁至槽位 ${targetSlot}，已自动清理原槽位防分身`,
      );
    }
  }
}

function recordActorScaleZoomState(
  context: CompileContext,
  slot: 0 | 1 | 2 | 3,
  scale: number | undefined,
  zoomedInBeat: Set<0 | 1 | 2 | 3>,
  resetZoomInBeat: Set<0 | 1 | 2 | 3>,
): void {
  if (scale === undefined) {
    return;
  }
  if (scale > 1.01) {
    context.activeActorZoomBeatsLeft.set(slot, 3);
    zoomedInBeat.add(slot);
    resetZoomInBeat.delete(slot);
  } else {
    context.activeActorZoomBeatsLeft.delete(slot);
    resetZoomInBeat.add(slot);
  }
}

function isPlayerSpeaker(context: CompileContext, speaker: string | undefined): boolean {
  if (speaker === undefined) {
    return false;
  }
  const normalized = speaker.trim().toLowerCase();
  return normalized.length > 0 && context.playerNameSet.has(normalized);
}

function resolveBoundUserPortrait(context: CompileContext, raw: unknown): string | null {
  if (
    context.userCustomPortraitId !== null &&
    (isUserCustomPortraitToken(raw) || isUserNoPortraitPlaceholder(raw))
  ) {
    return context.userCustomPortraitId;
  }
  return null;
}

function pickAutoEnterSlotForUser(
  activeActors: ReadonlyMap<0 | 1 | 2 | 3, string>,
): 0 | 1 | 2 | null {
  if (activeActors.size === 0) {
    return 1;
  }
  for (const candidate of [0, 2, 1] as const) {
    if (!activeActors.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function processEnterActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  explicitlyExitedSlots: ReadonlySet<0 | 1 | 2 | 3>,
  enteredInBeat: Set<0 | 1 | 2 | 3>,
  zoomedInBeat: Set<0 | 1 | 2 | 3>,
  resetZoomInBeat: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
  enterModifiers?: readonly ActorEnterModifier[],
): void {
  const rawPortraitId = asNonEmptyString(item.portraitId);
  if (rawPortraitId === undefined) {
    degrade(context, `slice ${slice}：enter 缺少合法 portraitId，已丢弃该元素`);
    return;
  }
  const boundUserPortrait = resolveBoundUserPortrait(context, rawPortraitId);
  if (boundUserPortrait === null && isUserNoPortraitPlaceholder(rawPortraitId)) {
    blockedLockedSlots.add(slot);
    if (!context.activeActors.has(slot)) {
      context.placeholderSlots.add(slot);
    }
    context.infos.push(
      `slice ${slice}：检测到玩家无立绘占位符 "${rawPortraitId}"，已静默忽略立绘入场并仅保留对白文本`,
    );
    return;
  }
  const effectiveRawPortraitId = boundUserPortrait ?? rawPortraitId;
  let portraitId = resolvePortraitAgainstWhitelist(
    context.reporter,
    slice,
    effectiveRawPortraitId,
    context.portraits,
    context.customAllowedPortraitUrls,
    context.resolvePortrait,
  );
  const matchedLock = findMatchingCharacterLock(
    context.characterLocks,
    context.matchSpeakerToPortrait,
    effectiveRawPortraitId,
    portraitId,
    currentSpeaker,
  );
  if (matchedLock !== null) {
    if (matchedLock.rule.mode === 'none') {
      blockedLockedSlots.add(slot);
      context.infos.push(
        `slice ${slice}：命中本聊立绘锁定 "${matchedLock.key}=无立绘"，已拦截入场`,
      );
      return;
    }
    const lockedTarget = resolvePortraitAgainstWhitelist(
      context.reporter,
      slice,
      matchedLock.rule.packId,
      context.portraits,
      context.customAllowedPortraitUrls,
      context.resolvePortrait,
    );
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
  const pos = parseActorPos(context.reporter, slice, item);
  const modifier = findMatchingEnterModifier(enterModifiers, slot);
  const rawScale = asFiniteNumber(item.scale);
  const scale =
    rawScale !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].scale', rawScale, 0.01, 10)
      : undefined;
  const rawAlphaFrom = asFiniteNumber(item.alphaFrom);
  const alphaFrom =
    rawAlphaFrom !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].alphaFrom', rawAlphaFrom, 0, 1)
      : modifier?.alphaFrom;
  const rawAlpha = asFiniteNumber(item.alpha);
  const alpha =
    rawAlpha !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].alpha', rawAlpha, 0, 1)
      : modifier?.alpha;
  const silhouette = typeof item.silhouette === 'boolean' ? item.silhouette : modifier?.silhouette;
  const explicitFadeMs =
    parseOptionalFadeMs(context.reporter, slice, 'actors[].fadeMs', item.fadeMs) ?? pos.durationMs;
  const fadeMs = explicitFadeMs ?? modifier?.fadeMs ?? STAGING_DEFAULT_TIMINGS.actorEnterFadeMs;
  const fromX = pos.fromX ?? modifier?.fromX;
  const block = typeof item.block === 'boolean' ? item.block : undefined;

  exitDuplicateCharacterSlots(
    context,
    slice,
    slot,
    portraitId,
    explicitlyExitedSlots,
    enteredInBeat,
  );
  const prevPortraitInSlot = context.activeActors.get(slot);
  pushOp(context, slice, {
    op: 'actor.enter',
    slot,
    portraitId,
    ...(expr === undefined ? {} : { expr }),
    ...(pos.x === undefined ? {} : { x: pos.x }),
    ...(pos.y === undefined ? {} : { y: pos.y }),
    ...(fromX === undefined ? {} : { fromX }),
    ...(pos.fromY === undefined ? {} : { fromY: pos.fromY }),
    ...(scale === undefined ? {} : { scale }),
    ...(alphaFrom === undefined ? {} : { alphaFrom }),
    ...(alpha === undefined ? {} : { alpha }),
    ...(silhouette === undefined ? {} : { silhouette }),
    fadeMs,
    ...(block === undefined ? {} : { block }),
  });
  context.activeActors.set(slot, portraitId);
  context.placeholderSlots.delete(slot);
  enteredInBeat.add(slot);
  if (scale !== undefined) {
    recordActorScaleZoomState(context, slot, scale, zoomedInBeat, resetZoomInBeat);
  } else if (
    prevPortraitInSlot === undefined ||
    !isSameNamedCharacter(context, prevPortraitInSlot, portraitId)
  ) {
    context.activeActorZoomBeatsLeft.delete(slot);
    resetZoomInBeat.add(slot);
  }
}

function processPoseActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  explicitlyExitedSlots: ReadonlySet<0 | 1 | 2 | 3>,
  enteredInBeat: ReadonlySet<0 | 1 | 2 | 3>,
  zoomedInBeat: Set<0 | 1 | 2 | 3>,
  resetZoomInBeat: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
): void {
  const boundUserPortrait = resolveBoundUserPortrait(context, item.portraitId);
  if (
    boundUserPortrait === null &&
    (isUserNoPortraitPlaceholder(item.portraitId) ||
      (item.portraitId === undefined &&
        context.placeholderSlots.has(slot) &&
        !context.activeActors.has(slot)))
  ) {
    blockedLockedSlots.add(slot);
    if (!context.activeActors.has(slot)) {
      context.placeholderSlots.add(slot);
    }
    return;
  }
  let portraitId: string | undefined;
  let portraitDropped = false;
  if (item.portraitId !== undefined) {
    const parsed = boundUserPortrait ?? asNonEmptyString(item.portraitId);
    if (parsed === undefined) {
      degrade(context, `slice ${slice}：pose 的 portraitId 非法，已丢弃该值`);
      portraitDropped = true;
    } else {
      let resolved = resolvePortraitAgainstWhitelist(
        context.reporter,
        slice,
        parsed,
        context.portraits,
        context.customAllowedPortraitUrls,
        context.resolvePortrait,
      );
      const matchedLock = findMatchingCharacterLock(
        context.characterLocks,
        context.matchSpeakerToPortrait,
        parsed,
        resolved,
        currentSpeaker,
      );
      if (matchedLock !== null) {
        if (matchedLock.rule.mode === 'none') {
          blockedLockedSlots.add(slot);
          if (context.activeActors.has(slot)) {
            pushOp(context, slice, { op: 'actor.exit', slot });
            context.activeActors.delete(slot);
            context.activeActorZoomBeatsLeft.delete(slot);
          }
          context.infos.push(
            `slice ${slice}：命中本聊立绘锁定 "${matchedLock.key}=无立绘"，已拦截换姿`,
          );
          return;
        }
        const lockedTarget = resolvePortraitAgainstWhitelist(
          context.reporter,
          slice,
          matchedLock.rule.packId,
          context.portraits,
          context.customAllowedPortraitUrls,
          context.resolvePortrait,
        );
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
  if (item.emotion !== undefined && !portraitDropped) {
    const effectivePortraitId = portraitId ?? context.activeActors.get(slot);
    if (effectivePortraitId === undefined) {
      degradeSoft(context, `slice ${slice}：pose 缺少 portraitId，无法解析情绪，未设置 expr`);
    } else {
      expr = resolveActorEmotion(context, slice, effectivePortraitId, item);
    }
  }

  if (portraitId !== undefined) {
    exitDuplicateCharacterSlots(
      context,
      slice,
      slot,
      portraitId,
      explicitlyExitedSlots,
      enteredInBeat,
    );
  }
  pushOp(context, slice, {
    op: 'actor.pose',
    slot,
    ...(portraitId === undefined ? {} : { portraitId }),
    ...(expr === undefined ? {} : { expr }),
  });
  if (portraitId !== undefined) {
    context.activeActors.set(slot, portraitId);
  }
  const pos = parseActorPos(context.reporter, slice, item);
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
        ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].scale', rawScale, 0.01, 10)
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
      durationMs: pos.durationMs ?? STAGING_DEFAULT_TIMINGS.actorPoseMoveMs,
    });
    recordActorScaleZoomState(context, slot, scale, zoomedInBeat, resetZoomInBeat);
  }
}

function processActorMotionAction(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  action: 'move' | 'jump' | 'shake' | 'zoom' | 'exit',
  zoomedInBeat?: Set<0 | 1 | 2 | 3>,
  resetZoomInBeat?: Set<0 | 1 | 2 | 3>,
): void {
  const pos = parseActorPos(context.reporter, slice, item);
  const rawScale = asFiniteNumber(item.scale);
  const scale =
    rawScale !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].scale', rawScale, 0.01, 10)
      : undefined;
  const rawAlphaFrom = asFiniteNumber(item.alphaFrom);
  const alphaFrom =
    rawAlphaFrom !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].alphaFrom', rawAlphaFrom, 0, 1)
      : undefined;
  const rawAlphaTo = asFiniteNumber(item.alphaTo ?? item.alpha);
  const alphaTo =
    rawAlphaTo !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].alphaTo', rawAlphaTo, 0, 1)
      : undefined;
  const rawTimes = asFiniteNumber(item.times);
  const times =
    rawTimes !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].times', rawTimes, 0, 30)
      : undefined;
  const rawPower = asFiniteNumber(item.power);
  const power =
    rawPower !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'actors[].power', rawPower, 0, 300)
      : undefined;
  const rawRandom = asFiniteNumber(item.random);
  const random =
    rawRandom !== undefined
      ? clampNonNegativeWithSoftWarning(context.reporter, slice, 'actors[].random', rawRandom)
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
    pos.durationMs ??
    parseOptionalFadeMs(context.reporter, slice, 'actors[].fadeMs', item.fadeMs) ??
    STAGING_DEFAULT_TIMINGS.actorActionMs;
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
  if (action === 'exit') {
    context.activeActorZoomBeatsLeft.delete(slot);
  } else if (zoomedInBeat !== undefined && resetZoomInBeat !== undefined) {
    recordActorScaleZoomState(context, slot, scale, zoomedInBeat, resetZoomInBeat);
  }
}

function processExitActor(
  context: CompileContext,
  slice: number,
  item: Record<string, unknown>,
  slot: 0 | 1 | 2 | 3,
  exitModifiers?: readonly ActorExitModifier[],
): void {
  const modifier = findMatchingExitModifier(exitModifiers, slot);
  const hasExplicitMotion =
    item.direction !== undefined ||
    item.pos !== undefined ||
    item.x !== undefined ||
    item.y !== undefined;
  if (hasExplicitMotion) {
    processActorMotionAction(context, slice, item, slot, 'exit');
    context.activeActors.delete(slot);
    context.activeActorZoomBeatsLeft.delete(slot);
    return;
  }
  let explicitFadeMs: number | undefined;
  if (item.fadeMs !== undefined) {
    const parsed = asFiniteNumber(item.fadeMs);
    if (parsed === undefined || parsed < 0) {
      degrade(context, `slice ${slice}：exit.fadeMs 非法，已丢弃该值`);
    } else {
      explicitFadeMs = parsed;
    }
  }
  if (
    explicitFadeMs === undefined &&
    modifier !== undefined &&
    (modifier.direction !== undefined || modifier.x !== undefined)
  ) {
    pushOp(context, slice, {
      op: 'actor.action',
      slot,
      action: 'exit',
      ...(modifier.direction === undefined ? {} : { direction: modifier.direction }),
      ...(modifier.x === undefined ? {} : { x: modifier.x }),
      durationMs: modifier.fadeMs ?? STAGING_DEFAULT_TIMINGS.actorExitFadeMs,
    });
    context.activeActors.delete(slot);
    context.activeActorZoomBeatsLeft.delete(slot);
    return;
  }
  const fadeMs = explicitFadeMs ?? modifier?.fadeMs ?? STAGING_DEFAULT_TIMINGS.actorExitFadeMs;
  pushOp(context, slice, { op: 'actor.exit', slot, fadeMs });
  context.activeActors.delete(slot);
  context.activeActorZoomBeatsLeft.delete(slot);
}

function processActors(
  context: CompileContext,
  slice: number,
  raw: unknown,
  blockedLockedSlots: Set<0 | 1 | 2 | 3>,
  zoomedInBeat: Set<0 | 1 | 2 | 3>,
  resetZoomInBeat: Set<0 | 1 | 2 | 3>,
  currentSpeaker?: string,
  enterModifiers?: readonly ActorEnterModifier[],
  exitModifiers?: readonly ActorExitModifier[],
): void {
  if (!Array.isArray(raw)) {
    degrade(context, `slice ${slice}：actors 不是数组，已丢弃`);
    return;
  }
  const explicitlyExitedSlots = new Set<0 | 1 | 2 | 3>();
  for (const item of raw) {
    if (!isRecord(item) || item.action !== 'exit') continue;
    if (context.userCustomPortraitId === null && isUserNoPortraitPlaceholder(item.portraitId)) {
      continue;
    }
    const slot = toSlot(asFiniteNumber(item.slot));
    if (slot !== undefined) {
      explicitlyExitedSlots.add(slot);
    }
  }
  const enteredInBeat = new Set<0 | 1 | 2 | 3>();
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (!isRecord(item)) {
      degrade(context, `slice ${slice}：actors[${index}] 不是对象，已丢弃`);
      continue;
    }
    const action = item.action;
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
      continue;
    }
    const slot = toSlot(asFiniteNumber(item.slot));
    if (slot === undefined) {
      degrade(context, `slice ${slice}：actors[${index}].slot 缺失或越界，已丢弃`);
      continue;
    }
    if (action === 'enter') {
      processEnterActor(
        context,
        slice,
        item,
        slot,
        blockedLockedSlots,
        explicitlyExitedSlots,
        enteredInBeat,
        zoomedInBeat,
        resetZoomInBeat,
        currentSpeaker,
        enterModifiers,
      );
    } else if (action === 'pose') {
      processPoseActor(
        context,
        slice,
        item,
        slot,
        blockedLockedSlots,
        explicitlyExitedSlots,
        enteredInBeat,
        zoomedInBeat,
        resetZoomInBeat,
        currentSpeaker,
      );
    } else if (action === 'exit') {
      if (context.placeholderSlots.has(slot) && !context.activeActors.has(slot)) {
        context.placeholderSlots.delete(slot);
        continue;
      }
      processExitActor(context, slice, item, slot, exitModifiers);
    } else {
      if (context.placeholderSlots.has(slot) && !context.activeActors.has(slot)) {
        continue;
      }
      processActorMotionAction(context, slice, item, slot, action, zoomedInBeat, resetZoomInBeat);
    }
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
    context.reporter,
    slice,
    'cameraShake.amplitude',
    rawAmplitude,
    0,
    100,
  );
  const durationMs = clampNonNegativeWithSoftWarning(
    context.reporter,
    slice,
    'cameraShake.durationMs',
    rawDurationMs,
  );
  const rawXStrength = asFiniteNumber(raw.xStrength);
  const xStrength =
    rawXStrength !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'cameraShake.xStrength',
          rawXStrength,
          0,
          200,
        )
      : undefined;
  const rawYStrength = asFiniteNumber(raw.yStrength);
  const yStrength =
    rawYStrength !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'cameraShake.yStrength',
          rawYStrength,
          0,
          200,
        )
      : undefined;
  const rawVibrato = asFiniteNumber(raw.vibrato);
  const vibrato =
    rawVibrato !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'cameraShake.vibrato',
          rawVibrato,
          1,
          100,
        )
      : undefined;
  const rawRandomness = asFiniteNumber(raw.randomness);
  const randomness =
    rawRandomness !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'cameraShake.randomness',
          rawRandomness,
          0,
          180,
        )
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
    const scale = clampRangeWithSoftWarning(
      context.reporter,
      slice,
      'cameraZoom.scale',
      raw,
      0.01,
      10,
    );
    pushOp(context, slice, {
      op: 'camera.zoom',
      scale,
      durationMs: STAGING_DEFAULT_TIMINGS.cameraZoomMs,
    });
    context.activeCameraZoom = Math.abs(scale - 1) > 0.001;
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
  const scale = clampRangeWithSoftWarning(
    context.reporter,
    slice,
    'cameraZoom.scale',
    rawScale,
    0.01,
    10,
  );
  const rawDur =
    raw.durationMs === undefined
      ? STAGING_DEFAULT_TIMINGS.cameraZoomMs
      : asFiniteNumber(raw.durationMs);
  const durationMs =
    rawDur === undefined
      ? STAGING_DEFAULT_TIMINGS.cameraZoomMs
      : clampNonNegativeWithSoftWarning(context.reporter, slice, 'cameraZoom.durationMs', rawDur);
  pushOp(context, slice, { op: 'camera.zoom', scale, durationMs });
  context.activeCameraZoom = Math.abs(scale - 1) > 0.001;
}

function processCameraEffect(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null || raw === 'none' || raw === 'clear' || raw === 'off') {
    for (const effect of ['grayscale', 'colorinverse', 'chaos'] as const) {
      pushOp(context, slice, {
        op: 'camera.effect',
        effect,
        amount: 0,
        durationMs: STAGING_DEFAULT_TIMINGS.cameraEffectClearMs,
      });
    }
    context.activeCameraEffect = false;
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
  const amount = clampRangeWithSoftWarning(
    context.reporter,
    slice,
    'cameraEffect.amount',
    rawAmount,
    0,
    1,
  );
  const rawInitAmount = asFiniteNumber(raw.initAmount);
  const initAmount =
    rawInitAmount !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'cameraEffect.initAmount',
          rawInitAmount,
          0,
          1,
        )
      : undefined;
  const rawDur =
    raw.durationMs === undefined
      ? STAGING_DEFAULT_TIMINGS.cameraEffectMs
      : asFiniteNumber(raw.durationMs);
  const durationMs =
    rawDur === undefined
      ? STAGING_DEFAULT_TIMINGS.cameraEffectMs
      : clampNonNegativeWithSoftWarning(context.reporter, slice, 'cameraEffect.durationMs', rawDur);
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
  context.activeCameraEffect = amount > 0;
}

function processFocusout(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null || raw === 'none' || raw === 'clear' || raw === 'off') {
    pushOp(context, slice, {
      op: 'camera.focusout',
      target: 'bg',
      to: 0,
      durationMs: STAGING_DEFAULT_TIMINGS.focusoutMs,
    });
    context.activeFocusout = false;
    return;
  }
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：focusout 不是对象，已丢弃`);
    return;
  }
  const rawTarget = asNonEmptyString(raw.target) ?? 'bg';
  const target = FOCUSOUT_TARGET_ALIASES[rawTarget.trim().toLowerCase()];
  if (target === undefined) {
    degradeSoft(context, `slice ${slice}：focusout.target "${rawTarget}" 非法，已丢弃`);
    return;
  }
  const rawTo = raw.to === undefined ? 1 : asFiniteNumber(raw.to);
  if (rawTo === undefined) {
    degradeSoft(context, `slice ${slice}：focusout.to 非数字，已丢弃`);
    return;
  }
  const to = clampRangeWithSoftWarning(context.reporter, slice, 'focusout.to', rawTo, 0, 1);
  const rawFrom = asFiniteNumber(raw.from);
  const from =
    rawFrom !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'focusout.from', rawFrom, 0, 1)
      : undefined;
  const durationMs =
    parseOptionalFadeMs(
      context.reporter,
      slice,
      'focusout.durationMs',
      raw.durationMs ?? raw.fadeMs,
    ) ?? STAGING_DEFAULT_TIMINGS.focusoutMs;
  const id = asNonEmptyString(raw.id)?.trim();
  const block = typeof raw.block === 'boolean' ? raw.block : undefined;

  pushOp(context, slice, {
    op: 'camera.focusout',
    target,
    ...(id === undefined ? {} : { id }),
    ...(from === undefined ? {} : { from }),
    to,
    durationMs,
    ...(block === undefined ? {} : { block }),
  });
  context.activeFocusout = to > 0;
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
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'bgTween.xScaleFrom',
          rawXScaleFrom,
          0.01,
          10,
        )
      : undefined;
  const rawXScaleTo = asFiniteNumber(raw.xScaleTo ?? raw.xScale ?? raw.scale);
  const xScaleTo =
    rawXScaleTo !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'bgTween.xScaleTo',
          rawXScaleTo,
          0.01,
          10,
        )
      : undefined;
  const rawYScaleFrom = asFiniteNumber(raw.yScaleFrom ?? raw.scaleFrom);
  const yScaleFrom =
    rawYScaleFrom !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'bgTween.yScaleFrom',
          rawYScaleFrom,
          0.01,
          10,
        )
      : undefined;
  const rawYScaleTo = asFiniteNumber(raw.yScaleTo ?? raw.yScale ?? raw.scale);
  const yScaleTo =
    rawYScaleTo !== undefined
      ? clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'bgTween.yScaleTo',
          rawYScaleTo,
          0.01,
          10,
        )
      : undefined;
  const rawDur =
    raw.durationMs === undefined
      ? STAGING_DEFAULT_TIMINGS.bgTweenMs
      : asFiniteNumber(raw.durationMs);
  const durationMs =
    rawDur === undefined
      ? STAGING_DEFAULT_TIMINGS.bgTweenMs
      : clampNonNegativeWithSoftWarning(context.reporter, slice, 'bgTween.durationMs', rawDur);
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
  const durationMs =
    raw.durationMs === undefined ? STAGING_DEFAULT_TIMINGS.flashMs : asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：flash.durationMs 非法（必须为非负数）`);
    return;
  }
  pushOp(context, slice, { op: 'screen.flash', color, durationMs });
}

function resolveFadeDirection(raw: unknown): 'in' | 'out' | null {
  if (!isRecord(raw)) return null;
  if (raw.direction === undefined) return 'out';
  if (raw.direction === 'in' || raw.direction === 'out') return raw.direction;
  return null;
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
  const durationMs =
    raw.durationMs === undefined ? STAGING_DEFAULT_TIMINGS.fadeMs : asFiniteNumber(raw.durationMs);
  if (durationMs === undefined || durationMs < 0) {
    degrade(context, `slice ${slice}：fade.durationMs 非法（必须为非负数）`);
    return;
  }
  pushOp(
    context,
    slice,
    color === undefined
      ? { op: 'screen.fade', direction, durationMs }
      : { op: 'screen.fade', direction, color, durationMs },
  );
}

function processBlocker(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null || raw === 'none' || raw === 'clear' || raw === 'off') {
    pushOp(context, slice, {
      op: 'screen.blocker',
      r: 0,
      g: 0,
      b: 0,
      a: 0,
      durationMs: STAGING_DEFAULT_TIMINGS.blockerMs,
    });
    return;
  }
  if (!isRecord(raw)) {
    degradeSoft(context, `slice ${slice}：blocker 不是对象，已丢弃`);
    return;
  }
  const r = normalizeRgbChannelToUnit(
    context.reporter,
    slice,
    'blocker.r',
    asFiniteNumber(raw.r) ?? 0,
  );
  const g = normalizeRgbChannelToUnit(
    context.reporter,
    slice,
    'blocker.g',
    asFiniteNumber(raw.g) ?? 0,
  );
  const b = normalizeRgbChannelToUnit(
    context.reporter,
    slice,
    'blocker.b',
    asFiniteNumber(raw.b) ?? 0,
  );
  const rawA = raw.a === undefined ? 1 : asFiniteNumber(raw.a);
  if (rawA === undefined) {
    degradeSoft(context, `slice ${slice}：blocker.a 非数字，已丢弃`);
    return;
  }
  const a = clampRangeWithSoftWarning(context.reporter, slice, 'blocker.a', rawA, 0, 1);

  const rawRFrom = asFiniteNumber(raw.rFrom);
  const rFrom =
    rawRFrom !== undefined
      ? normalizeRgbChannelToUnit(context.reporter, slice, 'blocker.rFrom', rawRFrom)
      : undefined;
  const rawGFrom = asFiniteNumber(raw.gFrom);
  const gFrom =
    rawGFrom !== undefined
      ? normalizeRgbChannelToUnit(context.reporter, slice, 'blocker.gFrom', rawGFrom)
      : undefined;
  const rawBFrom = asFiniteNumber(raw.bFrom);
  const bFrom =
    rawBFrom !== undefined
      ? normalizeRgbChannelToUnit(context.reporter, slice, 'blocker.bFrom', rawBFrom)
      : undefined;
  const rawAFrom = asFiniteNumber(raw.aFrom);
  const aFrom =
    rawAFrom !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'blocker.aFrom', rawAFrom, 0, 1)
      : undefined;
  const durationMs =
    parseOptionalFadeMs(
      context.reporter,
      slice,
      'blocker.durationMs',
      raw.durationMs ?? raw.fadeMs,
    ) ?? STAGING_DEFAULT_TIMINGS.blockerMs;
  const block = typeof raw.block === 'boolean' ? raw.block : undefined;

  pushOp(context, slice, {
    op: 'screen.blocker',
    r,
    g,
    b,
    a,
    ...(rFrom === undefined ? {} : { rFrom }),
    ...(gFrom === undefined ? {} : { gFrom }),
    ...(bFrom === undefined ? {} : { bFrom }),
    ...(aFrom === undefined ? {} : { aFrom }),
    durationMs,
    ...(block === undefined ? {} : { block }),
  });
}

function processHideDialog(context: CompileContext, slice: number, raw: unknown): void {
  if (typeof raw === 'boolean') {
    pushOp(context, slice, { op: 'ui.dialog', variant: 'normal', visible: !raw });
    return;
  }
  if (isRecord(raw)) {
    const rawVariant =
      typeof raw.variant === 'string' ? raw.variant.trim().toLowerCase() : 'normal';
    const variant = (DIALOG_VARIANTS.has(rawVariant) ? rawVariant : 'normal') as
      | 'normal'
      | 'comm'
      | 'banner';
    const visible = typeof raw.visible === 'boolean' ? raw.visible : false;
    const head = asNonEmptyString(raw.head)?.trim();
    const style = asNonEmptyString(raw.style)?.trim();
    pushOp(context, slice, {
      op: 'ui.dialog',
      variant,
      visible,
      ...(head === undefined ? {} : { head }),
      ...(style === undefined ? {} : { style }),
    });
    return;
  }
  degradeSoft(context, `slice ${slice}：hideDialog 格式非法，已忽略`);
}

function processDelay(context: CompileContext, slice: number, raw: unknown): void {
  const n = asFiniteNumber(raw);
  if (n === undefined) {
    degradeSoft(context, `slice ${slice}：delayMs 非数字，已忽略`);
    return;
  }
  const ms = clampNonNegativeWithSoftWarning(context.reporter, slice, 'delayMs', n);
  pushOp(context, slice, { op: 'ctrl.delay', ms });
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
    if (layer === undefined || Math.trunc(layer) === 2) {
      context.activeSpeedlineBeatsLeft = null;
    }
    return;
  }
  const mapped = BG_EFFECT_NAME_MAP[lower] ?? rawName.trim();
  const extra = isRecord(raw) ? raw : {};
  const x = asFiniteNumber(extra.x);
  const y = asFiniteNumber(extra.y);
  const rawLayer = asFiniteNumber(extra.layer);
  const layer =
    rawLayer !== undefined
      ? Math.trunc(
          clampRangeWithSoftWarning(context.reporter, slice, 'bgeffect.layer', rawLayer, 0, 5),
        )
      : undefined;
  const fadeMs = parseOptionalFadeMs(context.reporter, slice, 'bgeffect.fadeMs', extra.fadeMs);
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
  if (mapped === 'avg_speedline') {
    context.activeSpeedlineBeatsLeft = 3;
  }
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
      ? Math.trunc(
          clampRangeWithSoftWarning(context.reporter, slice, 'effect.layer', rawLayer, 0, 5),
        )
      : 1;
  const delayMs = parseOptionalFadeMs(context.reporter, slice, 'effect.delayMs', extra.delayMs);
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

function processCurtain(context: CompileContext, slice: number, raw: unknown): void {
  if (raw === null || raw === 'none' || raw === 'clear' || raw === 'off') {
    pushOp(context, slice, {
      op: 'screen.curtain',
      direction: -1,
      fadeMs: STAGING_DEFAULT_TIMINGS.curtainFadeMs,
    });
    context.activeCurtain = false;
    return;
  }

  let direction = 0;
  let alpha: number | undefined;
  let alphaFrom: number | undefined;
  let fillFrom: number | undefined;
  let fillTo: number | undefined;
  let fadeMs: number = STAGING_DEFAULT_TIMINGS.curtainFadeMs;
  let grad: boolean | undefined;
  let delayMs: number | undefined;
  let block: boolean | undefined;

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    alpha = clampRangeWithSoftWarning(context.reporter, slice, 'curtain.alpha', raw, 0, 1);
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
          clampRangeWithSoftWarning(context.reporter, slice, 'curtain.direction', n, -1, 7),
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
      alpha = clampRangeWithSoftWarning(context.reporter, slice, 'curtain.alpha', a, 0, 1);
    } else if (direction >= 0) {
      alpha = 1;
    }
    if (raw.alphaFrom !== undefined) {
      const af = asFiniteNumber(raw.alphaFrom);
      if (af !== undefined) {
        alphaFrom = clampRangeWithSoftWarning(
          context.reporter,
          slice,
          'curtain.alphaFrom',
          af,
          0,
          1,
        );
      }
    }
    if (raw.fillFrom !== undefined) {
      const ff = asFiniteNumber(raw.fillFrom);
      if (ff !== undefined) {
        fillFrom = clampRangeWithSoftWarning(context.reporter, slice, 'curtain.fillFrom', ff, 0, 1);
      }
    }
    if (raw.fillTo !== undefined) {
      const ft = asFiniteNumber(raw.fillTo);
      if (ft !== undefined) {
        fillTo = clampRangeWithSoftWarning(context.reporter, slice, 'curtain.fillTo', ft, 0, 1);
      }
    }
    const parsedFade = parseOptionalFadeMs(
      context.reporter,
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
    delayMs = parseOptionalFadeMs(context.reporter, slice, 'curtain.delayMs', raw.delayMs);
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

function parseOptionalAlignment(raw: unknown): 'left' | 'center' | 'right' {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (TEXT_ALIGNMENTS.has(lower)) {
      return lower as 'left' | 'center' | 'right';
    }
  }
  return 'center';
}

function processSubtitle(
  context: CompileContext,
  slice: number,
  raw: unknown,
  defaults?: OverlayTextDefaults,
): boolean {
  const text =
    typeof raw === 'string'
      ? asNonEmptyString(raw)
      : isRecord(raw)
        ? asNonEmptyString(raw.text)
        : undefined;
  if (text === undefined) {
    pushOp(context, slice, { op: 'text.subtitle', text: null });
    context.activeSubtitle = false;
    context.keepSubtitle = false;
    return false;
  }
  const extra = isRecord(raw) ? raw : {};
  const x = asFiniteNumber(extra.x) ?? defaults?.x;
  const y = asFiniteNumber(extra.y) ?? defaults?.y;
  const rawWidth = asFiniteNumber(extra.width);
  const width = rawWidth !== undefined && rawWidth > 0 ? rawWidth : defaults?.width;
  const rawSize = asFiniteNumber(extra.size);
  const size = rawSize !== undefined && rawSize > 0 ? rawSize : defaults?.size;
  const alignment =
    extra.alignment !== undefined
      ? parseOptionalAlignment(extra.alignment)
      : (defaults?.alignment ?? 'center');
  const delayMs =
    parseOptionalFadeMs(context.reporter, slice, 'subtitle.delayMs', extra.delayMs) ??
    defaults?.delayMs ??
    STAGING_DEFAULT_TIMINGS.overlayTextDelayMs;

  pushOp(context, slice, {
    op: 'text.subtitle',
    text,
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(width === undefined ? {} : { width }),
    ...(size === undefined ? {} : { size }),
    alignment,
    delayMs,
  });
  context.activeSubtitle = true;
  context.keepSubtitle = extra.keep === true;
  return true;
}

function processSticker(
  context: CompileContext,
  slice: number,
  raw: unknown,
  defaults?: OverlayTextDefaults,
): boolean {
  const text =
    typeof raw === 'string'
      ? asNonEmptyString(raw)
      : isRecord(raw)
        ? asNonEmptyString(raw.text)
        : undefined;
  if (text === undefined) {
    pushOp(context, slice, { op: 'text.stickerClear' });
    context.activeSticker = false;
    context.activeStickerId = null;
    context.keepSticker = false;
    context.explicitKeepSticker = false;
    return false;
  }
  const extra = isRecord(raw) ? raw : {};
  const id = asNonEmptyString(extra.id) ?? 'director_sticker';
  const x = asFiniteNumber(extra.x) ?? defaults?.x;
  const y = asFiniteNumber(extra.y) ?? defaults?.y;
  const rawWidth = asFiniteNumber(extra.width);
  const width = rawWidth !== undefined && rawWidth > 0 ? rawWidth : defaults?.width;
  const rawSize = asFiniteNumber(extra.size);
  const size = rawSize !== undefined && rawSize > 0 ? rawSize : defaults?.size;
  const alignment =
    extra.alignment !== undefined
      ? parseOptionalAlignment(extra.alignment)
      : (defaults?.alignment ?? 'center');
  const color = asNonEmptyString(extra.color)?.trim();
  const rawAlphaFrom = asFiniteNumber(extra.alphaFrom);
  const alphaFrom =
    rawAlphaFrom !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'sticker.alphaFrom', rawAlphaFrom, 0, 1)
      : undefined;
  const rawAlphaTo = asFiniteNumber(extra.alphaTo);
  const alphaTo =
    rawAlphaTo !== undefined
      ? clampRangeWithSoftWarning(context.reporter, slice, 'sticker.alphaTo', rawAlphaTo, 0, 1)
      : undefined;
  const delayMs =
    parseOptionalFadeMs(context.reporter, slice, 'sticker.delayMs', extra.delayMs) ??
    defaults?.delayMs ??
    STAGING_DEFAULT_TIMINGS.overlayTextDelayMs;
  const durationMs = parseOptionalFadeMs(
    context.reporter,
    slice,
    'sticker.durationMs',
    extra.durationMs,
  );
  const multi = typeof extra.multi === 'boolean' ? extra.multi : defaults?.multi;
  const hideLog = typeof extra.hideLog === 'boolean' ? extra.hideLog : undefined;
  // Bug #4 修复：Sticker 显示正文时默认 block: true 等待点击/播完，避免瞬间掠过失效（显式 false 除外）。
  const block = typeof extra.block === 'boolean' ? extra.block : true;

  // 多行独白续拍保护（仅 AI 标注路径）：向同 id 在场贴字续写（multi !== false）时，
  // 若模型未在句首显式补 `\n` / `\n\n`，自动补 `\n\n` 分段，防止多句独白粘连成一行或相邻 `*` 撞成 `**`。
  const shouldAutoBreak =
    context.activeSticker &&
    context.activeStickerId === id &&
    multi !== false &&
    !/^(?:[\r\n]|\\n)/u.test(text);
  const effectiveText = shouldAutoBreak ? `\n\n${text}` : text;

  pushOp(context, slice, {
    op: 'text.sticker',
    id,
    text: effectiveText,
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(width === undefined ? {} : { width }),
    ...(size === undefined ? {} : { size }),
    alignment,
    ...(color === undefined ? {} : { color }),
    ...(alphaFrom === undefined ? {} : { alphaFrom }),
    ...(alphaTo === undefined ? {} : { alphaTo }),
    delayMs,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(multi === undefined ? {} : { multi }),
    ...(hideLog === undefined ? {} : { hideLog }),
    block,
  });
  context.activeSticker = true;
  context.activeStickerId = id;
  context.explicitKeepSticker = extra.keep === true;
  context.keepSticker = extra.keep === true || defaults?.keep === true || multi === true;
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
    if (payload.background === null) return true;
    const rawId =
      typeof payload.background === 'string'
        ? payload.background
        : isRecord(payload.background)
          ? asNonEmptyString(payload.background.id)
          : undefined;
    if (rawId !== undefined) {
      const lower = rawId.trim().toLowerCase();
      if (lower === 'none' || lower === 'clear' || lower === 'off') return true;
      if (context.backgrounds.has(rawId)) return true;
    }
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
  if (payload.sfx !== undefined || payload.bgmVolume !== undefined) return true;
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
    payload.focusout !== undefined ||
    payload.bgTween !== undefined ||
    payload.flash !== undefined ||
    payload.fade !== undefined ||
    payload.blocker !== undefined ||
    payload.hideDialog !== undefined ||
    payload.delayMs !== undefined ||
    payload.delay !== undefined ||
    payload.preset !== undefined ||
    payload.presets !== undefined ||
    payload.transition !== undefined ||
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

function collectDeclaredActorSlots(
  context: CompileContext,
  payload: Record<string, unknown>,
): Set<0 | 1 | 2 | 3> {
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
    if (context.userCustomPortraitId === null && isUserNoPortraitPlaceholder(item.portraitId)) {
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
  if (context.userCustomPortraitId !== null && isPlayerSpeaker(context, speaker)) {
    for (const [slot, portraitId] of context.activeActors.entries()) {
      if (portraitId === context.userCustomPortraitId) {
        return slot;
      }
    }
  }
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

  recordSourceLinesIntoSet(context.coveredLineSet, rawPayload.sourceLines);
  const payload = resolveAnchorRefsIntoPayload(context, slice, rawPayload);

  // 单拍过场报幕（subtitle / sticker）在下一拍自动回收；
  // multi / monologue.sticker_line 仅在纯镜头/音效中间拍或续写 sticker 拍保留；一旦切回底部对白/旁白（text）且非显式 sticker.keep=true，立即自动退场。
  const hasDialogText = asNonEmptyString(payload.text) !== undefined;
  if (context.activeSubtitle && !context.keepSubtitle && payload.subtitle === undefined) {
    pushOp(context, slice, { op: 'text.subtitle', text: null });
    context.activeSubtitle = false;
  }
  if (
    context.activeSticker &&
    payload.sticker === undefined &&
    (!context.keepSticker || (hasDialogText && !context.explicitKeepSticker))
  ) {
    pushOp(context, slice, { op: 'text.stickerClear' });
    context.activeSticker = false;
    context.activeStickerId = null;
    context.keepSticker = false;
    context.explicitKeepSticker = false;
  }

  // 解析语义预设（支持 preset 单项/数组 与 presets 数组）+ 顶层显式 transition / 温和切场默认。
  const presetExpansions: StagingPresetExpansion[] = [];
  let hasTransitionPreset = false;
  let hasProximityPreset = false;
  let hasExplicitSpeedlinePreset = false;
  const rawPresetItems: unknown[] = [];
  if (payload.preset !== undefined) {
    if (Array.isArray(payload.preset)) {
      rawPresetItems.push(...payload.preset);
    } else {
      rawPresetItems.push(payload.preset);
    }
  }
  if (payload.presets !== undefined) {
    if (Array.isArray(payload.presets)) {
      rawPresetItems.push(...payload.presets);
    } else {
      degradeSoft(context, `slice ${slice}：presets 应为数组，已忽略`);
    }
  }
  for (const rawItem of rawPresetItems) {
    const resolvedPreset = resolveStagingPreset(rawItem);
    if (resolvedPreset === null) {
      degradeSoft(context, `slice ${slice}：preset 格式非法，已忽略`);
    } else if (resolvedPreset.entry === null) {
      degradeSoft(context, `slice ${slice}：未知演出预设 "${resolvedPreset.id}"，已忽略`);
    } else {
      if (resolvedPreset.entry.category === 'transition') {
        hasTransitionPreset = true;
      }
      if (
        resolvedPreset.entry.id === 'actor.step_closer' ||
        resolvedPreset.entry.id === 'actor.lean_in'
      ) {
        hasProximityPreset = true;
      }
      if (resolvedPreset.entry.id === 'camera.speedline') {
        hasExplicitSpeedlinePreset = true;
      }
      let effectiveParams: Readonly<Record<string, unknown>> = resolvedPreset.params;
      if (typeof resolvedPreset.params.portraitId === 'string') {
        const rawPid = resolvedPreset.params.portraitId.trim();
        const boundUserPortrait = resolveBoundUserPortrait(context, rawPid);
        if (boundUserPortrait === null && isUserNoPortraitPlaceholder(rawPid)) {
          context.infos.push(
            `slice ${slice}：预设 "${resolvedPreset.id}" 命中玩家无立绘占位符 "${rawPid}"，已静默忽略`,
          );
          continue;
        }
        const effectivePresetPid = boundUserPortrait ?? rawPid;
        const checkedPid = resolvePortraitAgainstWhitelist(
          context.reporter,
          slice,
          effectivePresetPid,
          context.portraits,
          context.customAllowedPortraitUrls,
          context.resolvePortrait,
        );
        if (checkedPid === null) {
          degrade(
            context,
            `slice ${slice}：预设 "${resolvedPreset.id}" 立绘 id "${rawPid}" 不在白名单，已丢弃`,
          );
          effectiveParams = { ...resolvedPreset.params, portraitId: undefined };
        } else {
          let cutinExpr: string | undefined;
          if (
            resolvedPreset.entry.id === 'state.cutin_show' &&
            typeof resolvedPreset.params.emotion === 'string'
          ) {
            cutinExpr = resolveEmotionFromTable(
              context.reporter,
              slice,
              checkedPid,
              resolvedPreset.params.emotion,
              context.emotionMap,
              context.silentMissingEmotionMap,
            );
          }
          effectiveParams = {
            ...resolvedPreset.params,
            portraitId: checkedPid,
            ...(cutinExpr === undefined ? {} : { expr: cutinExpr }),
          };
        }
      }
      presetExpansions.push(resolvedPreset.entry.expand(effectiveParams));
    }
  }

  let explicitHardCut = false;
  if (payload.transition !== undefined) {
    const mode = parseExplicitTransitionMode(payload.transition);
    if (mode === null) {
      degradeSoft(
        context,
        `slice ${slice}：未知 transition "${String(payload.transition)}"，已忽略`,
      );
    } else if (mode === 'cut' || mode === 'none') {
      explicitHardCut = true;
      hasTransitionPreset = true;
    } else if (!hasTransitionPreset) {
      const presetId =
        mode === 'white'
          ? 'scene.white_cut'
          : mode === 'crossfade'
            ? 'scene.crossfade'
            : 'scene.black_cut';
      const entry = STAGING_PRESET_REGISTRY.get(presetId);
      if (entry !== undefined) {
        presetExpansions.unshift(
          entry.expand(
            payload.transitionSpeed !== undefined ? { speed: payload.transitionSpeed } : {},
          ),
        );
        hasTransitionPreset = true;
      }
    }
  }

  const hasExplicitBgFade =
    payload.backgroundFadeMs !== undefined ||
    (isRecord(payload.background) &&
      (payload.background.fadeMs !== undefined || payload.background.durationMs !== undefined));

  const targetBgPeek =
    payload.background !== undefined
      ? peekValidBackgroundTarget(context, payload.background)
      : null;
  const isBgChangedToNew =
    targetBgPeek?.valid === true &&
    context.activeBackground !== null &&
    targetBgPeek.id !== context.activeBackground;

  // 温和缺省切场：当 `stage.set` 换新背景，或 `stage.patch` 同时更换新背景并亮出新地点横幅（`location`），
  // 且 AI 未显式指定转场/黑幕/叠化时，自动走官剧标准 `scene.black_cut` 四步链给观众留出时空与情绪切换的呼吸时间；
  // 显式 `transition: "cut" | "none"` / `scene.crossfade` / `backgroundFadeMs` 可 100% 覆写。
  const isMajorSceneChange =
    isHardSceneReset ||
    (payload.background !== undefined && isNonClearingLocation(payload.location));
  if (
    isMajorSceneChange &&
    isBgChangedToNew &&
    !hasTransitionPreset &&
    payload.fade === undefined &&
    payload.blocker === undefined &&
    !hasExplicitBgFade
  ) {
    const blackCutEntry = STAGING_PRESET_REGISTRY.get('scene.black_cut');
    if (blackCutEntry !== undefined) {
      presetExpansions.unshift(blackCutEntry.expand({}));
    }
  }

  const presetExpansion =
    presetExpansions.length > 0 ? mergePresetExpansions(presetExpansions) : null;

  // 1) 前置对话隐藏（如黑幕转场前先藏起底部对话框）
  if (payload.hideDialog !== undefined) {
    processHideDialog(context, slice, payload.hideDialog);
  }

  // 1.2) 带有显式 `beats` 拍数上限的循环 SFX 倒计时：到期后自动平滑淡出该声道（与显式 audio.sfx_fade_out 互补）。
  if (context.activeLoopSfxDeadlines.size > 0) {
    const expiredChannels: string[] = [];
    for (const [ch, remaining] of context.activeLoopSfxDeadlines.entries()) {
      if (remaining === null) continue;
      const nextRemaining = remaining - 1;
      if (nextRemaining <= 0) {
        expiredChannels.push(ch);
      } else {
        context.activeLoopSfxDeadlines.set(ch, nextRemaining);
      }
    }
    if (expiredChannels.length > 0) {
      const hasExplicitStopAll =
        payload.sfx === null ||
        (typeof payload.sfx === 'string' &&
          /^(?:none|stop|clear|off)$/iu.test(payload.sfx.trim())) ||
        (isRecord(payload.sfx) &&
          (payload.sfx.stop === true || payload.sfx.key === null) &&
          asNonEmptyString(payload.sfx.channel) === undefined) ||
        presetExpansion?.postOps?.some(
          (op) => op.op === 'audio.stopSfx' && op.channel === undefined,
        ) === true;
      for (const ch of expiredChannels) {
        clearActiveLoopSfx(context, ch);
        if (!hasExplicitStopAll) {
          pushOp(context, slice, { op: 'audio.stopSfx', channel: ch, fadeMs: 800 });
        }
      }
    }
  }

  // 1.3) camera.speedline 持久态安全熔断：开启后最多持续 3 拍，若导演未显式关闭则自动收尾，杜绝速度线锁死全楼。
  if (
    context.activeSpeedlineBeatsLeft !== null &&
    !hasExplicitSpeedlinePreset &&
    !isHardSceneReset
  ) {
    context.activeSpeedlineBeatsLeft -= 1;
    if (context.activeSpeedlineBeatsLeft <= 0) {
      pushOp(context, slice, { op: 'stage.bgEffect', name: null, layer: 2 });
      context.activeSpeedlineBeatsLeft = null;
      context.infos.push(`slice ${slice}：camera.speedline 达到安全拍数上限，已自动收尾关闭`);
    }
  }

  // 1.5) 黑/白幕转场与 BGM / 循环 SFX 联动：若同拍有幕布淡出且正在停曲/换新曲，或正有遗留循环 SFX，
  // 提前在幕布渐入前启动平滑淡出，避免旧旋律或引擎/雨声在黑幕后继续僵响。
  const preFadeOutOp = presetExpansion?.preOps?.find(
    (op): op is Extract<StageOp, { op: 'screen.fade' }> =>
      op.op === 'screen.fade' && op.direction === 'out',
  );
  let bgmHandledBeforePreOps = false;
  if (preFadeOutOp !== undefined && payload.bgm !== undefined && context.activeBgm !== null) {
    const bgmPeek = peekBgmTarget(context, payload.bgm, payload.bgmFadeMs);
    if (bgmPeek?.kind === 'stop') {
      processBgm(context, slice, payload.bgm, payload.bgmFadeMs);
      bgmHandledBeforePreOps = true;
    } else if (
      bgmPeek?.kind === 'play' &&
      bgmPeek.key !== context.activeBgm &&
      bgmPeek.explicitFadeMs !== 0
    ) {
      const outFadeMs = Math.max(
        300,
        Math.min(preFadeOutOp.durationMs, STAGING_DEFAULT_TIMINGS.bgmStopFadeMs),
      );
      pushOp(context, slice, { op: 'audio.stopBgm', fadeMs: outFadeMs });
      context.activeBgm = null;
    }
  }
  const shouldGentleFadeLoopSfx =
    context.activeLoopSfx &&
    payload.sfx === undefined &&
    payload.keepSfx !== true &&
    (isHardSceneReset || preFadeOutOp !== undefined || isBgChangedToNew);
  if (shouldGentleFadeLoopSfx && preFadeOutOp !== undefined) {
    pushOp(context, slice, { op: 'audio.stopSfx', fadeMs: 800 });
    clearActiveLoopSfx(context);
  }

  // 2) 预设前置 op
  if (presetExpansion?.preOps !== undefined) {
    for (const op of presetExpansion.preOps) {
      pushOp(context, slice, op);
    }
  }

  // 3) Bug #3 修复：同拍 `fade: out` 且伴随场景切换（stage.set / 换背景 / 人物变动 / 换粒子）时，
  // 必须先执行 `screen.fade (out)` 盖幕，再在幕后切背景与换立绘，避免顺序倒置。
  const hasSceneSwap =
    isHardSceneReset ||
    payload.background !== undefined ||
    payload.actors !== undefined ||
    payload.bgeffect !== undefined;
  const emitFadeBeforeScene =
    payload.fade !== undefined && resolveFadeDirection(payload.fade) === 'out' && hasSceneSwap;
  if (emitFadeBeforeScene) {
    processFade(context, slice, payload.fade);
  }

  // 3.5) 温和循环 SFX 兜底：若 `stage.patch` 换至不同背景且未显式 `keepSfx: true` 或传新 `sfx`，平滑淡出遗留循环环境音。
  if (
    context.activeLoopSfx &&
    payload.sfx === undefined &&
    payload.keepSfx !== true &&
    isBgChangedToNew &&
    !isHardSceneReset
  ) {
    pushOp(context, slice, { op: 'audio.stopSfx', fadeMs: 800 });
    clearActiveLoopSfx(context);
  }

  const prevZoomedSlots = new Set<0 | 1 | 2 | 3>(context.activeActorZoomBeatsLeft.keys());
  const zoomedInBeat = new Set<0 | 1 | 2 | 3>();
  const resetZoomInBeat = new Set<0 | 1 | 2 | 3>();

  // 4) stage.set 硬切场语义：委托 staging-presets 统一清理上一场景残留状态（含 cameraEffect/zoom/focusout）。
  if (isHardSceneReset && hasResettableStageSetPayload(context, payload)) {
    if (context.activeSubtitle && payload.subtitle === undefined) {
      pushOp(context, slice, { op: 'text.subtitle', text: null });
      context.activeSubtitle = false;
      context.keepSubtitle = false;
    }
    if (context.activeSticker && payload.sticker === undefined) {
      pushOp(context, slice, { op: 'text.stickerClear' });
      context.activeSticker = false;
      context.activeStickerId = null;
      context.keepSticker = false;
      context.explicitKeepSticker = false;
    }
    if (context.activeLoopSfx && payload.sfx === undefined && payload.keepSfx !== true) {
      pushOp(context, slice, { op: 'audio.stopSfx', fadeMs: 800 });
      clearActiveLoopSfx(context);
    }
    const resetResult = buildHardSceneResetOps(
      {
        activeActors: context.activeActors,
        activeCurtain: context.activeCurtain,
        activeBgEffect: context.activeBgEffect,
        activeLocation: context.activeLocation,
        activeCameraEffect: context.activeCameraEffect,
        activeCameraZoom: context.activeCameraZoom,
        activeFocusout: context.activeFocusout,
        activeInterlude: context.activeInterlude,
        activeCutin: context.activeCutin,
        activeTint: context.activeTint,
        activeRumble: context.activeRumble,
      },
      {
        keepActors: payload.keepActors === true,
        keepBgEffect: payload.keepBgEffect === true,
        declaredActorSlots: collectDeclaredActorSlots(context, payload),
        hasExplicitCurtain: payload.curtain !== undefined,
        hasExplicitBgEffect: payload.bgeffect !== undefined,
        hasExplicitLocation: payload.location !== undefined,
        hasExplicitCameraEffect: payload.cameraEffect !== undefined,
        hasExplicitCameraZoom: payload.cameraZoom !== undefined,
        hasExplicitFocusout: payload.focusout !== undefined,
        hasExplicitTransitionOrBlocker:
          payload.fade !== undefined ||
          payload.blocker !== undefined ||
          (presetExpansion?.preOps?.some(
            (op) => op.op === 'screen.fade' || op.op === 'screen.blocker',
          ) ??
            false) ||
          (presetExpansion?.postOps?.some(
            (op) => op.op === 'screen.fade' || op.op === 'screen.blocker',
          ) ??
            false),
      },
    );
    for (const op of resetResult.ops) {
      pushOp(context, slice, op);
    }
    for (const slot of resetResult.exitedSlots) {
      context.activeActors.delete(slot);
      context.activeActorZoomBeatsLeft.delete(slot);
      context.infos.push(`slice ${slice}：stage.set 切场自动清退未声明旧立绘 slot ${slot}`);
    }
    if (resetResult.clearedCurtain) context.activeCurtain = false;
    if (resetResult.clearedBgEffect) {
      context.activeBgEffect = false;
      context.activeSpeedlineBeatsLeft = null;
    }
    if (resetResult.exitedSlots.length > 0 && !context.activeActors.has(1)) {
      context.adjacentTwoActorSpreadSlot1X = 0;
    }
    if (resetResult.clearedLocation) context.activeLocation = false;
    if (resetResult.clearedCameraEffect) context.activeCameraEffect = false;
    if (resetResult.clearedCameraZoom) context.activeCameraZoom = false;
    if (resetResult.clearedFocusout) context.activeFocusout = false;
    if (resetResult.clearedInterlude) context.activeInterlude = false;
    if (resetResult.clearedCutin) context.activeCutin = false;
    if (resetResult.clearedTint) context.activeTint = false;
    if (resetResult.clearedRumble) context.activeRumble = false;
    context.placeholderSlots.clear();
    context.lastFocusedSlots = null;
  }

  // 5) 背景、音频、环境粒子、人物、焦点
  if (payload.background !== undefined) {
    const defaultBgFadeMs = explicitHardCut
      ? 0
      : presetExpansion?.backgroundFadeMs !== undefined
        ? presetExpansion.backgroundFadeMs
        : !isHardSceneReset
          ? STAGING_DEFAULT_TIMINGS.patchBackgroundFadeMs
          : undefined;
    // 同场 stage.patch 无黑幕柔和叠化背景时非阻塞出字，避免白等 600ms 才响应点击
    const nonBlockingSmoothPatchBg =
      !isHardSceneReset && preFadeOutOp === undefined && !explicitHardCut;
    processBackground(
      context,
      slice,
      payload.background,
      payload.backgroundFadeMs,
      defaultBgFadeMs,
      nonBlockingSmoothPatchBg ? false : undefined,
    );
  }
  if (payload.bgTween !== undefined) {
    processBgTween(context, slice, payload.bgTween);
  }
  if (payload.bgm !== undefined && !bgmHandledBeforePreOps) {
    processBgm(context, slice, payload.bgm, payload.bgmFadeMs);
  }
  if (payload.bgmVolume !== undefined) {
    processBgmVolume(context, slice, payload.bgmVolume);
  }
  if (payload.sfx !== undefined) {
    processSfx(context, slice, payload.sfx);
  } else if (presetExpansion?.defaultSfx !== undefined) {
    // 强绑定预设兜底音效（见 staging-presets.ts DEFAULT_PRESET_SFX_MAP）：
    // 仅当 AI 同拍未显式传 `sfx`（含 null/"none"）且命中当前白名单（或无白名单限制）时触发；
    // 若体验出现音效违和，除排查导演提示词与 Harness 外，请同步复查 DEFAULT_PRESET_SFX_MAP。
    const rawKey = presetExpansion.defaultSfx;
    if (context.sfxByLower.size === 0) {
      pushOp(context, slice, { op: 'audio.sfx', key: rawKey });
    } else {
      const canonical = context.sfxByLower.get(rawKey.trim().toLowerCase());
      if (canonical !== undefined) {
        pushOp(context, slice, { op: 'audio.sfx', key: canonical });
      }
    }
  }
  if (payload.bgeffect !== undefined) {
    processBgEffect(context, slice, payload.bgeffect);
  }

  const prevSlot0Active = context.activeActors.has(0);
  const prevSlot1Active = context.activeActors.has(1);
  const prevSlot2Active = context.activeActors.has(2);
  const actorsStartOpIdx = context.ops.length;
  const blockedLockedSlots = new Set<0 | 1 | 2 | 3>();
  const rawSpeaker = asNonEmptyString(payload.speaker);
  if (payload.actors !== undefined) {
    processActors(
      context,
      slice,
      payload.actors,
      blockedLockedSlots,
      zoomedInBeat,
      resetZoomInBeat,
      rawSpeaker,
      presetExpansion?.enterModifiers,
      presetExpansion?.exitModifiers,
    );
  }
  // 已绑定玩家专属立绘时：若本拍主角开口发言但尚未在场（如旧缓存楼层重播），自动选空槽注入入场（不挤占已有角色）。
  if (
    context.userCustomPortraitId !== null &&
    payload.text !== undefined &&
    asNonEmptyString(payload.text) !== undefined &&
    isPlayerSpeaker(context, rawSpeaker)
  ) {
    let userAlreadyActive = false;
    for (const activePid of context.activeActors.values()) {
      if (activePid === context.userCustomPortraitId) {
        userAlreadyActive = true;
        break;
      }
    }
    if (!userAlreadyActive) {
      const autoSlot = pickAutoEnterSlotForUser(context.activeActors);
      if (autoSlot !== null) {
        pushOp(context, slice, {
          op: 'actor.enter',
          slot: autoSlot,
          portraitId: context.userCustomPortraitId,
          fadeMs: STAGING_DEFAULT_TIMINGS.actorEnterFadeMs,
        });
        context.activeActors.set(autoSlot, context.userCustomPortraitId);
        context.placeholderSlots.delete(autoSlot);
        context.infos.push(
          `slice ${slice}：已绑定玩家专属立绘，自动为主角发言在槽位 ${autoSlot} 注入入场`,
        );
      }
    }
  }
  syncThreeActorHorizontalSpread(
    context,
    slice,
    actorsStartOpIdx,
    prevSlot0Active,
    prevSlot1Active,
    prevSlot2Active,
    hasProximityPreset,
  );
  const explicitFocus =
    payload.focus !== undefined
      ? processFocus(context, slice, payload.focus, payload.dimOthers)
      : null;
  if (
    explicitFocus !== null &&
    (blockedLockedSlots.size > 0 || context.placeholderSlots.size > 0)
  ) {
    const remainingSlots = explicitFocus.slots.filter(
      (s) =>
        !blockedLockedSlots.has(s) &&
        !(context.placeholderSlots.has(s) && !context.activeActors.has(s)),
    );
    if (remainingSlots.length !== explicitFocus.slots.length) {
      context.ops[explicitFocus.opIndex] = {
        op: 'actor.focus',
        slots: remainingSlots,
        dimOthers: explicitFocus.dimOthers,
      };
      context.lastFocusedSlots = remainingSlots;
    }
  }

  // 6) 镜头特效、全屏特效、幕布、遮罩、闪屏与渐显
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
  if (payload.focusout !== undefined) {
    processFocusout(context, slice, payload.focusout);
  }
  if (payload.blocker !== undefined) {
    processBlocker(context, slice, payload.blocker);
  }
  if (payload.flash !== undefined) {
    processFlash(context, slice, payload.flash);
  }
  if (payload.fade !== undefined && !emitFadeBeforeScene) {
    processFade(context, slice, payload.fade);
  }

  // 7) 预设后置 op、状态提示同步与显式停顿
  const enteredSlotsInBeat = new Set<0 | 1 | 2 | 3>();
  for (let i = actorsStartOpIdx; i < context.ops.length; i += 1) {
    const existingOp = context.ops[i];
    if (existingOp?.op === 'actor.enter') {
      enteredSlotsInBeat.add(existingOp.slot);
    }
  }
  let cutinIntercepted = false;
  if (presetExpansion?.postOps !== undefined) {
    for (const rawOp of presetExpansion.postOps) {
      let op = rawOp;
      // 玩家无立绘占位符虚拟槽位：静默忽略所有针对该槽位的预设立绘动作/换姿/退场
      if (
        (op.op === 'actor.enter' ||
          op.op === 'actor.pose' ||
          op.op === 'actor.action' ||
          op.op === 'actor.exit') &&
        context.placeholderSlots.has(op.slot) &&
        !context.activeActors.has(op.slot)
      ) {
        continue;
      }
      // 同人分身防呆：若 `state.cutin_show` 指向的立绘（或同实体角色）当前已在主舞台槽位上，
      // 严禁在旁边再弹一条重复人物竖条，改为对该在场槽位进行聚焦与可选表情切换。
      if (op.op === 'stage.cutin' && op.portraitId !== null) {
        const targetLower = op.portraitId.trim().toLowerCase();
        const targetEntity = context.resolvePortraitEntity?.(op.portraitId) ?? null;
        let matchedActiveSlot: 0 | 1 | 2 | 3 | null = null;
        for (const [slot, activePid] of context.activeActors.entries()) {
          if (activePid.trim().toLowerCase() === targetLower) {
            matchedActiveSlot = slot;
            break;
          }
          if (targetEntity !== null) {
            const activeEntity = context.resolvePortraitEntity?.(activePid) ?? null;
            if (activeEntity !== null && activeEntity === targetEntity) {
              matchedActiveSlot = slot;
              break;
            }
          }
        }
        if (matchedActiveSlot !== null) {
          cutinIntercepted = true;
          degradeSoft(
            context,
            `slice ${slice}：角色 "${op.portraitId}" 已在主舞台 slot ${matchedActiveSlot} 在场，已拦截重复 state.cutin_show 分身并转为在场焦点强调`,
          );
          if (op.expr !== undefined) {
            pushOp(context, slice, {
              op: 'actor.pose',
              slot: matchedActiveSlot,
              expr: op.expr,
            });
          }
          pushOp(context, slice, {
            op: 'actor.focus',
            slots: [matchedActiveSlot],
            dimOthers: true,
          });
          context.lastFocusedSlots = [matchedActiveSlot];
          continue;
        }
      }
      // 同拍刚通过 enterModifier 注入 silhouette/alpha 的槽位跳过重复 pose/action 补丁
      if (
        (op.op === 'actor.pose' &&
          op.silhouette !== undefined &&
          enteredSlotsInBeat.has(op.slot)) ||
        (op.op === 'actor.action' &&
          op.action === 'move' &&
          op.alphaTo !== undefined &&
          op.x === undefined &&
          op.y === undefined &&
          op.scale === undefined &&
          enteredSlotsInBeat.has(op.slot))
      ) {
        continue;
      }
      // 三人同屏（slot 0/1/2 均在场）保护：actor.reset_pos 归位到外扩基准，actor.step_closer/step_back 相对外扩基准偏移且不侵入中槽安全区
      if (
        context.threeActorSpreadActive &&
        op.op === 'actor.action' &&
        op.action === 'move' &&
        (op.slot === 0 || op.slot === 2) &&
        typeof op.x === 'number'
      ) {
        const base = op.slot === 0 ? -DIRECTOR_THREE_ACTOR_SPREAD_X : DIRECTOR_THREE_ACTOR_SPREAD_X;
        const shiftedX = op.x === 0 ? base : base + op.x;
        const safeX = op.slot === 0 ? Math.min(shiftedX, -100) : Math.max(shiftedX, 100);
        op = { ...op, x: safeX };
      }
      // 双人相邻槽位（0+1 / 1+2）自动对称外扩保护：actor.reset_pos 归位到对称基准
      if (
        context.adjacentTwoActorSpreadSlot1X !== 0 &&
        op.op === 'actor.action' &&
        op.action === 'move' &&
        op.slot === 1 &&
        typeof op.x === 'number'
      ) {
        const base = context.adjacentTwoActorSpreadSlot1X;
        const shiftedX = op.x === 0 ? base : base + op.x;
        op = { ...op, x: shiftedX };
      }
      pushOp(context, slice, op);
      if (op.op === 'actor.focus') {
        context.lastFocusedSlots = op.slots;
      } else if (op.op === 'actor.action') {
        if (op.action === 'exit') {
          context.activeActorZoomBeatsLeft.delete(op.slot);
        } else {
          recordActorScaleZoomState(context, op.slot, op.scale, zoomedInBeat, resetZoomInBeat);
        }
      } else if (op.op === 'audio.stopSfx') {
        clearActiveLoopSfx(context, op.channel);
      } else if (op.op === 'stage.bgEffect') {
        if (op.name === 'avg_speedline') {
          context.activeSpeedlineBeatsLeft = 3;
        } else if (op.name === null && (op.layer === undefined || op.layer === 2)) {
          context.activeSpeedlineBeatsLeft = null;
        }
      }
    }
  }
  if (presetExpansion?.stateHints !== undefined) {
    const hints = presetExpansion.stateHints;
    if (hints.cameraEffect !== undefined) context.activeCameraEffect = hints.cameraEffect;
    if (hints.curtain !== undefined) context.activeCurtain = hints.curtain;
    if (hints.cameraZoom !== undefined) context.activeCameraZoom = hints.cameraZoom;
    if (hints.focusout !== undefined) context.activeFocusout = hints.focusout;
    if (hints.bgEffect !== undefined) context.activeBgEffect = hints.bgEffect;
    if (hints.interlude !== undefined) context.activeInterlude = hints.interlude;
    if (hints.cutin !== undefined && !cutinIntercepted) context.activeCutin = hints.cutin;
    if (hints.tint !== undefined) context.activeTint = hints.tint;
    if (hints.rumble !== undefined) context.activeRumble = hints.rumble;
    if (hints.stickerCleared) {
      context.activeSticker = false;
      context.activeStickerId = null;
      context.keepSticker = false;
      context.explicitKeepSticker = false;
    }
    if (hints.subtitleCleared) {
      context.activeSubtitle = false;
      context.keepSubtitle = false;
    }
  }
  const rawDelay = payload.delayMs ?? payload.delay;
  if (rawDelay !== undefined) {
    processDelay(context, slice, rawDelay);
  }

  // 8) 地点卡、字幕、贴字、台词与分支
  if (payload.location !== undefined) {
    processLocation(context, slice, payload.location);
  }
  if (payload.subtitle !== undefined) {
    processSubtitle(context, slice, payload.subtitle, presetExpansion?.subtitleDefaults);
  }
  if (payload.sticker !== undefined) {
    processSticker(context, slice, payload.sticker, presetExpansion?.stickerDefaults);
  }

  // 显式指定 focus 时 100% 忠实执行；仅当 AI 省略 focus 时应用对称默认聚焦规则。
  const hasNonEmptyText =
    payload.text !== undefined && asNonEmptyString(payload.text) !== undefined;
  if (hasNonEmptyText && payload.focus === undefined && context.activeActors.size > 0) {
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

  // 立绘放大态（actor.lean_in / scale > 1）安全回收护栏：
  // 焦点移至其他说话人、舞台扩至三人同屏、或持续满 3 拍未再显式放大时自动平滑回正至 scale=1，避免巨人化锁死全楼。
  syncActorZoomAutoRecovery(context, slice, prevZoomedSlots, zoomedInBeat, resetZoomInBeat);

  if (hasNonEmptyText) {
    processText(context, slice, payload);
  } else if (payload.speaker !== undefined) {
    context.warnings.push(`slice ${slice}：speaker 缺少 text，已忽略`);
  }
  if (payload.decision !== undefined) {
    processDecision(context, slice, payload.decision);
  }
  return payload;
}

function syncActorZoomAutoRecovery(
  context: CompileContext,
  slice: number,
  prevZoomedSlots: ReadonlySet<0 | 1 | 2 | 3>,
  zoomedInBeat: ReadonlySet<0 | 1 | 2 | 3>,
  resetZoomInBeat: ReadonlySet<0 | 1 | 2 | 3>,
): void {
  if (prevZoomedSlots.size === 0) {
    return;
  }
  for (const slot of prevZoomedSlots) {
    if (
      !context.activeActors.has(slot) ||
      zoomedInBeat.has(slot) ||
      resetZoomInBeat.has(slot) ||
      !context.activeActorZoomBeatsLeft.has(slot)
    ) {
      continue;
    }
    const remaining = (context.activeActorZoomBeatsLeft.get(slot) ?? 1) - 1;
    const focusShiftedAway =
      context.lastFocusedSlots !== null &&
      context.lastFocusedSlots.length > 0 &&
      !context.lastFocusedSlots.includes(slot);
    const expandedToThree = context.threeActorSpreadActive;
    if (focusShiftedAway || expandedToThree || remaining <= 0) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot,
        action: 'zoom',
        scale: 1,
        durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
      });
      context.activeActorZoomBeatsLeft.delete(slot);
      context.infos.push(
        `slice ${slice}：槽位 ${slot} 立绘放大态已自动回正至 scale=1（防持续巨人化残留）`,
      );
    } else {
      context.activeActorZoomBeatsLeft.set(slot, remaining);
    }
  }
}

function syncThreeActorHorizontalSpread(
  context: CompileContext,
  slice: number,
  actorsStartOpIdx: number,
  prevSlot0Active: boolean,
  prevSlot1Active: boolean,
  prevSlot2Active: boolean,
  hasProximityPreset: boolean,
): void {
  const has0 = context.activeActors.has(0);
  const has1 = context.activeActors.has(1);
  const has2 = context.activeActors.has(2);
  const isThreeActorNow = has0 && has1 && has2;
  const isAdjacentTwoNow = !isThreeActorNow && has1 && has0 !== has2;

  let enteredSlot0InSlice = false;
  let enteredSlot1InSlice = false;
  let enteredSlot2InSlice = false;
  let slot1HasExplicitEnterX = false;
  for (let i = actorsStartOpIdx; i < context.ops.length; i += 1) {
    const op = context.ops[i];
    if (op?.op !== 'actor.enter') continue;
    if (op.slot === 0) enteredSlot0InSlice = true;
    if (op.slot === 1) {
      enteredSlot1InSlice = true;
      if (op.x !== undefined) slot1HasExplicitEnterX = true;
    }
    if (op.slot === 2) enteredSlot2InSlice = true;
  }

  // 双人误挤相邻槽位自动对称保护：当原单人已占中槽 slot 1、后续拍新增左/右槽角色且未挪走中槽（也无显式贴近预设）时，
  // 自动将既有中槽平滑移至对称位（-200 或 +200，间距扩至标准 400px），保留原 slot 编号不变以免后续换表情/退场错槽；
  // 同拍刻意同时入场 0+1 / 1+2 的显式亲近镜头则忠实保留。
  if (isAdjacentTwoNow && !hasProximityPreset && !slot1HasExplicitEnterX) {
    const targetSlot1X = has2 ? -200 : 200;
    const wasSoloCenter = prevSlot1Active && !prevSlot0Active && !prevSlot2Active;
    if (
      wasSoloCenter &&
      !enteredSlot1InSlice &&
      context.adjacentTwoActorSpreadSlot1X !== targetSlot1X
    ) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot: 1,
        action: 'move',
        x: targetSlot1X,
        durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
      });
      context.adjacentTwoActorSpreadSlot1X = targetSlot1X;
    } else if (enteredSlot1InSlice) {
      context.adjacentTwoActorSpreadSlot1X = 0;
    }
  } else if (context.adjacentTwoActorSpreadSlot1X !== 0) {
    if (has1 && !enteredSlot1InSlice) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot: 1,
        action: 'move',
        x: 0,
        durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
      });
    }
    context.adjacentTwoActorSpreadSlot1X = 0;
  }

  if (isThreeActorNow) {
    for (let i = actorsStartOpIdx; i < context.ops.length; i += 1) {
      const op = context.ops[i];
      if (op?.op !== 'actor.enter' || op.x !== undefined) continue;
      if (op.slot === 0) {
        context.ops[i] = {
          ...op,
          x: -DIRECTOR_THREE_ACTOR_SPREAD_X,
          ...(op.fromX === undefined ? {} : { fromX: op.fromX - DIRECTOR_THREE_ACTOR_SPREAD_X }),
        };
      } else if (op.slot === 2) {
        context.ops[i] = {
          ...op,
          x: DIRECTOR_THREE_ACTOR_SPREAD_X,
          ...(op.fromX === undefined ? {} : { fromX: op.fromX + DIRECTOR_THREE_ACTOR_SPREAD_X }),
        };
      }
    }
    if (!context.threeActorSpreadActive) {
      if (prevSlot0Active && !enteredSlot0InSlice) {
        pushOp(context, slice, {
          op: 'actor.action',
          slot: 0,
          action: 'move',
          x: -DIRECTOR_THREE_ACTOR_SPREAD_X,
          durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
        });
      }
      if (prevSlot2Active && !enteredSlot2InSlice) {
        pushOp(context, slice, {
          op: 'actor.action',
          slot: 2,
          action: 'move',
          x: DIRECTOR_THREE_ACTOR_SPREAD_X,
          durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
        });
      }
    }
    context.threeActorSpreadActive = true;
    return;
  }

  if (context.threeActorSpreadActive) {
    if (context.activeActors.has(0) && !enteredSlot0InSlice) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot: 0,
        action: 'move',
        x: 0,
        durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
      });
    }
    if (context.activeActors.has(2) && !enteredSlot2InSlice) {
      pushOp(context, slice, {
        op: 'actor.action',
        slot: 2,
        action: 'move',
        x: 0,
        durationMs: STAGING_DEFAULT_TIMINGS.threeActorSpreadMs,
      });
    }
    context.threeActorSpreadActive = false;
  }
}

function processClear(context: CompileContext, slice: number): void {
  const clearOps = buildStageClearOps({
    activeSubtitle: context.activeSubtitle,
    activeSticker: context.activeSticker,
    activeBgEffect: context.activeBgEffect,
    activeLocation: context.activeLocation,
    activeCurtain: context.activeCurtain,
    activeCameraEffect: context.activeCameraEffect,
    activeCameraZoom: context.activeCameraZoom,
    activeFocusout: context.activeFocusout,
    activeInterlude: context.activeInterlude,
    activeCutin: context.activeCutin,
    activeRumble: context.activeRumble,
  });
  for (const op of clearOps) {
    pushOp(context, slice, op);
  }
  context.activeBackground = null;
  context.activeActors.clear();
  context.placeholderSlots.clear();
  context.activeActorZoomBeatsLeft.clear();
  context.threeActorSpreadActive = false;
  context.adjacentTwoActorSpreadSlot1X = 0;
  context.lastFocusedSlots = null;
  context.activeSubtitle = false;
  context.keepSubtitle = false;
  context.activeSticker = false;
  context.activeStickerId = null;
  context.keepSticker = false;
  context.explicitKeepSticker = false;
  context.activeBgEffect = false;
  context.activeSpeedlineBeatsLeft = null;
  context.activeLocation = false;
  context.activeCurtain = false;
  context.activeCameraEffect = false;
  context.activeCameraZoom = false;
  context.activeFocusout = false;
  context.activeInterlude = false;
  context.activeCutin = false;
  context.activeTint = false;
  context.activeRumble = false;
  clearActiveLoopSfx(context);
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
  const loopableSfxLower = new Set<string>();
  for (const sfxKey of input.allowedAssets.loopableSfx ?? []) {
    const trimmed = sfxKey.trim();
    if (trimmed.length > 0) {
      loopableSfxLower.add(trimmed.toLowerCase());
    }
  }
  const customPortraitRaw = input.userCustomPortraitId ?? input.boundPlayerPortrait;
  const customPortraitTrimmed =
    typeof customPortraitRaw === 'string' && customPortraitRaw.trim().length > 0
      ? isCustomPortraitUrl(customPortraitRaw)
        ? normalizeCustomPortraitUrl(customPortraitRaw)
        : customPortraitRaw.trim()
      : null;
  const { locks: characterLocks, customAllowedPortraitUrls } = buildNormalizedCharacterLocks(
    input.characterLocks,
    customPortraitTrimmed,
  );
  const resolvedUserCustomPortraitId =
    customPortraitTrimmed === null
      ? null
      : isCustomPortraitUrl(customPortraitTrimmed)
        ? customPortraitTrimmed
        : (input.resolvePortrait?.(customPortraitTrimmed) ?? customPortraitTrimmed);
  const playerNameSet = new Set<string>(['{{user}}', 'user']);
  if (input.playerNames !== undefined) {
    for (const rawName of input.playerNames) {
      const clean = rawName.trim().toLowerCase();
      if (clean.length > 0) {
        playerNameSet.add(clean);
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
    loopableSfxLower,
    anchors: input.anchors,
    emotionMap: input.emotionMap,
    resolvePortrait: input.resolvePortrait,
    resolvePortraitEntity: input.resolvePortraitEntity,
    isGenericNpcPortrait: input.isGenericNpcPortrait,
    matchSpeakerToPortrait: input.matchSpeakerToPortrait,
    characterLocks,
    customAllowedPortraitUrls,
    userCustomPortraitId: resolvedUserCustomPortraitId,
    playerNameSet,
    silentMissingEmotionMap: input.silentMissingEmotionMap ?? false,
    maxBeatChars: input.maxBeatChars ?? 0,
    scratchpadNote: null,
    activeBackground: input.initialBackground ?? null,
    activeBgm: null,
    activeActors: initialActors,
    placeholderSlots: new Set(),
    activeActorZoomBeatsLeft: new Map(),
    threeActorSpreadActive: initialActors.has(0) && initialActors.has(1) && initialActors.has(2),
    adjacentTwoActorSpreadSlot1X: 0,
    lastFocusedSlots: null,
    activeSubtitle: false,
    keepSubtitle: false,
    activeLocation: false,
    activeSticker: false,
    activeStickerId: null,
    keepSticker: false,
    explicitKeepSticker: false,
    activeCurtain: false,
    activeBgEffect: false,
    activeSpeedlineBeatsLeft: null,
    activeCameraEffect: false,
    activeCameraZoom: false,
    activeFocusout: false,
    activeInterlude: false,
    activeCutin: false,
    activeTint: false,
    activeRumble: false,
    activeLoopSfx: false,
    activeLoopSfxDeadlines: new Map(),
    reporter: {
      degrade: (msg) => degrade(context, msg),
      degradeSoft: (msg) => degradeSoft(context, msg),
      info: (msg) => context.infos.push(msg),
    },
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
