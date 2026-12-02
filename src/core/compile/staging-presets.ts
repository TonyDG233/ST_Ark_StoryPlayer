/**
 * 旁路导演「语义化演出预设与默认时序层」（Phase 2-B 完整双层剥离版：10 大语义族 / 52 项预设）：
 * - 基于全量 5,614 份官剧脚本的两轮迭代残差聚类（VN 可复用演出指令覆盖率 98.56%）：
 *   - 第一层（7 族 35 项）：transition / actor / react / impact / monologue / camera / audio；
 *   - 第二层残差（7 聚类 17 项）：comm 远程通讯、state 切入条/苏醒闭眼/精神冲击、env 氛围染色/光束、
 *     actor 全息虚影/神秘剪影/情绪气泡、impact.arts 源石技艺、camera 持续地震/侧幕/斜切幕/速度线、audio 环境循环音效包络；
 * - 全部 `normal` 档默认节奏严格对齐官剧实证中位数（`actor` 淡入淡出/走位 0.7s–1.0s、`black_cut` 2.0s/1.5s、`focusout`/`bgmVolume` 1.0s、`stopSfx` 2.0s），
 *   并保留 `fast`/`slow` 两翼语义档位；
 * - 严格仅作用于 AI 导演旁路编译路径（`annotations`），对官方解包 DSL（`from-dsl.ts`）零干预。
 */

import type { StageOp } from '../ir/schema';

/** 导演三人同屏（slot 0/1/2 全部在场）时左右外扩偏移量（px，1280×720 基准：280 / 640 / 1000，间距 360px 避免宽立绘与武器遮挡中位角色）。 */
export const DIRECTOR_THREE_ACTOR_SPREAD_X = 160;

/**
 * 显式集中管理的编译器默认时序表（毫秒）：
 * 仅当 AI 显式调用对应原语但省略时长时作为兜底；AI 显式传 0 或具体毫秒数时 100% 尊重 AI。
 */
export const STAGING_DEFAULT_TIMINGS = {
  /** 缺省 fade（黑/白幕）时长。 */
  fadeMs: 600,
  /** 缺省 flash（闪白/闪红）时长。 */
  flashMs: 180,
  /** 缺省 blocker 遮罩渐变时长。 */
  blockerMs: 650,
  /** 缺省 curtain 黑边渐变时长。 */
  curtainFadeMs: 400,
  /** 缺省 cameraZoom 缩放时长。 */
  cameraZoomMs: 650,
  /** 缺省 cameraEffect 开启时长。 */
  cameraEffectMs: 500,
  /** 缺省 cameraEffect 清除时长。 */
  cameraEffectClearMs: 350,
  /** 缺省 camera.focusout 景深过渡时长。 */
  focusoutMs: 800,
  /** 缺省 bgTween 平移/缩放时长。 */
  bgTweenMs: 1000,
  /** 缺省 bgmVolume 音量包络淡变时长。 */
  bgmVolumeFadeMs: 1000,
  /** 缺省 BGM 切曲淡入/交叉淡变时长（显式传 0 可瞬切）。 */
  bgmFadeMs: 1200,
  /** 缺省 BGM 停止淡出时长（显式传 0 可瞬停）。 */
  bgmStopFadeMs: 1600,
  /** 缺省 actor.enter 淡入时长（对齐官剧 P25=700ms 温和渐变，显式传 0 可瞬现）。 */
  actorEnterFadeMs: 700,
  /** 缺省 actor.exit 淡出时长（对齐官剧 P25=700ms 温和渐隐，显式传 0 可瞬退）。 */
  actorExitFadeMs: 700,
  /** `stage.patch` 同地点背景微变（昼夜/机位）缺省叠化时长。 */
  patchBackgroundFadeMs: 600,
  /** 缺省 actor.action（move/jump/shake/zoom/动画 exit）时长。 */
  actorActionMs: 500,
  /** 缺省 pose 附带位移/缩放补间时长。 */
  actorPoseMoveMs: 450,
  /** 三人同屏自动左右外扩/收回的平滑位移时长。 */
  threeActorSpreadMs: 320,
  /** 缺省 Subtitle / Sticker 逐字打字间隔（ms/字）。 */
  overlayTextDelayMs: 24,
} as const;

export const BG_EFFECT_NAME_MAP: Readonly<Record<string, string>> = {
  rain: 'avg_rain',
  snow: 'avg_snow',
  snowstorm: 'avg_snowstorm',
  embers: 'avg_embers',
  fire: 'avg_embers',
  ash: 'avg_ash',
  dust: 'avg_dust',
  sand: 'avg_sandstorm',
  fog: 'avg_fog',
  mist: 'avg_fog',
  smoke: 'avg_smoke',
  sparkles: 'avg_sparkles',
  sparkle: 'avg_sparkles',
  light: 'avg_light_beam',
  sunlight_l: 'avg_sunlight_l',
  sunlight_r: 'avg_sunlight_r',
  golden_ray: 'avg_golden_ray',
  spotlight: 'avg_spotlight',
  speedline: 'avg_speedline',
};

export const SCREEN_EFFECT_NAME_MAP: Readonly<Record<string, string>> = {
  slash: 'avg_slash',
  cut: 'avg_slash',
  spark: 'avg_spark',
  hit: 'avg_spark',
  impact: 'avg_spark',
  explosion: 'avg_explosion',
  glitch: 'avg_glitch',
  noise: 'avg_glitch',
  signal: 'avg_signal',
  tvnoise: 'avg_tvnoise',
  thunder: 'avg_lightning',
  lightning: 'avg_lightning',
  arts: 'avg_originium_arts',
  magic: 'avg_originium_arts',
  speedline: 'avg_speedline',
};

export const CAMERA_EFFECT_ALIASES: Readonly<
  Record<string, 'grayscale' | 'colorinverse' | 'chaos'>
> = {
  grayscale: 'grayscale',
  gray: 'grayscale',
  grey: 'grayscale',
  colorinverse: 'colorinverse',
  inverse: 'colorinverse',
  invert: 'colorinverse',
  chaos: 'chaos',
};

export const FOCUSOUT_TARGET_ALIASES: Readonly<Record<string, 'bg' | 'char' | 'cg' | 'cgitem'>> = {
  bg: 'bg',
  background: 'bg',
  char: 'char',
  actor: 'char',
  character: 'char',
  cg: 'cg',
  image: 'cg',
  cgitem: 'cgitem',
};

export const CURTAIN_DIRECTION_ALIASES: Readonly<Record<string, number>> = {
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

export interface SceneResetState {
  readonly activeActors: ReadonlyMap<0 | 1 | 2 | 3, string>;
  readonly activeCurtain: boolean;
  readonly activeBgEffect: boolean;
  readonly activeLocation: boolean;
  readonly activeCameraEffect: boolean;
  readonly activeCameraZoom: boolean;
  readonly activeFocusout: boolean;
  readonly activeInterlude?: boolean;
  readonly activeCutin?: boolean;
  readonly activeTint?: boolean;
  readonly activeRumble?: boolean;
}

export interface HardSceneResetOptions {
  readonly keepActors: boolean;
  readonly keepBgEffect: boolean;
  readonly declaredActorSlots: ReadonlySet<0 | 1 | 2 | 3>;
  readonly hasExplicitCurtain: boolean;
  readonly hasExplicitBgEffect: boolean;
  readonly hasExplicitLocation: boolean;
  readonly hasExplicitCameraEffect: boolean;
  readonly hasExplicitCameraZoom: boolean;
  readonly hasExplicitFocusout: boolean;
  readonly hasExplicitTransitionOrBlocker?: boolean;
}

export interface HardSceneResetResult {
  readonly ops: StageOp[];
  readonly exitedSlots: Array<0 | 1 | 2 | 3>;
  readonly clearedCurtain: boolean;
  readonly clearedBgEffect: boolean;
  readonly clearedLocation: boolean;
  readonly clearedCameraEffect: boolean;
  readonly clearedCameraZoom: boolean;
  readonly clearedFocusout: boolean;
  readonly clearedInterlude: boolean;
  readonly clearedCutin: boolean;
  readonly clearedTint: boolean;
  readonly clearedRumble: boolean;
}

/**
 * 显式化的 `stage.set` 硬切场清场策略：
 * 自动清退上一场景残留的旧立绘、幕布、环境粒子、地点卡、相机滤镜/缩放/景深、画中画通讯窗、特写条、氛围染色幕与持续地震。
 */
export function buildHardSceneResetOps(
  state: SceneResetState,
  options: HardSceneResetOptions,
): HardSceneResetResult {
  const ops: StageOp[] = [];
  const exitedSlots: Array<0 | 1 | 2 | 3> = [];
  let clearedCurtain = false;
  let clearedBgEffect = false;
  let clearedLocation = false;
  let clearedCameraEffect = false;
  let clearedCameraZoom = false;
  let clearedFocusout = false;
  let clearedInterlude = false;
  let clearedCutin = false;
  let clearedTint = false;
  let clearedRumble = false;

  if (!options.keepActors) {
    for (const slot of [0, 1, 2, 3] as const) {
      if (state.activeActors.has(slot) && !options.declaredActorSlots.has(slot)) {
        ops.push({ op: 'actor.exit', slot });
        exitedSlots.push(slot);
      }
    }
  }
  if (state.activeCurtain && !options.hasExplicitCurtain) {
    ops.push({
      op: 'screen.curtain',
      direction: -1,
      alpha: 0,
      fadeMs: STAGING_DEFAULT_TIMINGS.curtainFadeMs,
    });
    clearedCurtain = true;
  }
  if (!options.keepBgEffect && state.activeBgEffect && !options.hasExplicitBgEffect) {
    ops.push({ op: 'stage.bgEffect', name: null });
    clearedBgEffect = true;
  }
  if (state.activeLocation && !options.hasExplicitLocation) {
    ops.push({ op: 'ui.location', title: null });
    clearedLocation = true;
  }
  if (state.activeCameraEffect && !options.hasExplicitCameraEffect) {
    for (const effect of ['grayscale', 'colorinverse', 'chaos'] as const) {
      ops.push({
        op: 'camera.effect',
        effect,
        amount: 0,
        durationMs: STAGING_DEFAULT_TIMINGS.cameraEffectClearMs,
      });
    }
    clearedCameraEffect = true;
  }
  if (state.activeCameraZoom && !options.hasExplicitCameraZoom) {
    ops.push({
      op: 'camera.zoom',
      scale: 1,
      durationMs: STAGING_DEFAULT_TIMINGS.cameraZoomMs,
    });
    clearedCameraZoom = true;
  }
  if (state.activeFocusout && !options.hasExplicitFocusout) {
    ops.push({
      op: 'camera.focusout',
      target: 'bg',
      to: 0,
      durationMs: STAGING_DEFAULT_TIMINGS.focusoutMs,
    });
    clearedFocusout = true;
  }
  if (state.activeInterlude) {
    ops.push({ op: 'stage.interlude', channel: 1, clear: true, fadeMs: 200 });
    clearedInterlude = true;
  }
  if (state.activeCutin) {
    ops.push({ op: 'stage.cutin', widgetId: 'director_cutin', portraitId: null, fadeMs: 200 });
    clearedCutin = true;
  }
  if (state.activeTint && !options.hasExplicitTransitionOrBlocker) {
    ops.push({ op: 'screen.blocker', r: 0, g: 0, b: 0, a: 0, durationMs: 300, block: false });
    clearedTint = true;
  }
  if (state.activeRumble) {
    ops.push({ op: 'camera.shake', amplitude: 0, durationMs: 0, stop: true });
    clearedRumble = true;
  }

  return {
    ops,
    exitedSlots,
    clearedCurtain,
    clearedBgEffect,
    clearedLocation,
    clearedCameraEffect,
    clearedCameraZoom,
    clearedFocusout,
    clearedInterlude,
    clearedCutin,
    clearedTint,
    clearedRumble,
  };
}

/** 显式化的 `stage.clear` 全清场指令生成。 */
export function buildStageClearOps(state: {
  readonly activeSubtitle: boolean;
  readonly activeSticker: boolean;
  readonly activeBgEffect: boolean;
  readonly activeLocation: boolean;
  readonly activeCurtain: boolean;
  readonly activeCameraEffect: boolean;
  readonly activeCameraZoom: boolean;
  readonly activeFocusout: boolean;
  readonly activeInterlude?: boolean;
  readonly activeCutin?: boolean;
  readonly activeRumble?: boolean;
}): StageOp[] {
  const ops: StageOp[] = [];
  for (const slot of [0, 1, 2, 3] as const) {
    ops.push({ op: 'actor.exit', slot });
  }
  if (state.activeSubtitle) {
    ops.push({ op: 'text.subtitle', text: null });
  }
  if (state.activeSticker) {
    ops.push({ op: 'text.stickerClear' });
  }
  if (state.activeBgEffect) {
    ops.push({ op: 'stage.bgEffect', name: null });
  }
  if (state.activeLocation) {
    ops.push({ op: 'ui.location', title: null });
  }
  if (state.activeCurtain) {
    ops.push({
      op: 'screen.curtain',
      direction: -1,
      alpha: 0,
      fadeMs: STAGING_DEFAULT_TIMINGS.curtainFadeMs,
    });
  }
  if (state.activeCameraEffect) {
    for (const effect of ['grayscale', 'colorinverse', 'chaos'] as const) {
      ops.push({
        op: 'camera.effect',
        effect,
        amount: 0,
        durationMs: 0,
      });
    }
  }
  if (state.activeCameraZoom) {
    ops.push({ op: 'camera.zoom', scale: 1, durationMs: 0 });
  }
  if (state.activeFocusout) {
    ops.push({ op: 'camera.focusout', target: 'bg', to: 0, durationMs: 0 });
  }
  if (state.activeInterlude) {
    ops.push({ op: 'stage.interlude', channel: 1, clear: true, fadeMs: 0 });
  }
  if (state.activeCutin) {
    ops.push({ op: 'stage.cutin', widgetId: 'director_cutin', portraitId: null, fadeMs: 0 });
  }
  if (state.activeRumble) {
    ops.push({ op: 'camera.shake', amplitude: 0, durationMs: 0, stop: true });
  }
  ops.push({ op: 'screen.fade', direction: 'out', durationMs: 0 });
  return ops;
}

export type SemanticSpeed = 'fast' | 'normal' | 'slow';
export type SemanticIntensity = 'light' | 'mid' | 'heavy';
export type SemanticDistance = 'small' | 'mid' | 'far';
export type SemanticDim = 'light' | 'mid' | 'black';
export type SemanticAlign = 'center' | 'left';
export type SemanticLevel = 'subtle' | 'strong';
export type SemanticAudioLevel = 'low' | 'mid' | 'full';
export type ExplicitTransitionMode = 'black' | 'white' | 'crossfade' | 'cut' | 'none';

export interface ActorEnterModifier {
  readonly slot?: 0 | 1 | 2 | 3;
  readonly fadeMs?: number;
  readonly fromX?: number;
  readonly alphaFrom?: number;
  readonly alpha?: number;
  readonly silhouette?: boolean;
}

export interface ActorExitModifier {
  readonly slot?: 0 | 1 | 2 | 3;
  readonly fadeMs?: number;
  readonly direction?: 'left' | 'right';
  readonly x?: number;
}

export interface OverlayTextDefaults {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly size: number;
  readonly alignment: 'left' | 'center' | 'right';
  readonly delayMs: number;
  readonly multi?: boolean;
  readonly keep?: boolean;
}

export interface PresetStateHints {
  readonly cameraEffect?: boolean;
  readonly curtain?: boolean;
  readonly cameraZoom?: boolean;
  readonly focusout?: boolean;
  readonly bgEffect?: boolean;
  readonly interlude?: boolean;
  readonly cutin?: boolean;
  readonly tint?: boolean;
  readonly rumble?: boolean;
  readonly stickerCleared?: boolean;
  readonly subtitleCleared?: boolean;
}

/**
 * 强绑定预设默认兜底音效映射表（全部经 sfx_catalog.json 核验为 local+online 官剧高频真源）。
 *
 * 维护与调音警示（重要）：
 * - 仅收口「物理/机制与音效 1:1 强绑定」的 8 类预设（`comm.*` 3 项 + `impact.*` 5 项），
 *   走位/进退场/转场/独白/镜头/视觉气泡（`actor.emoji` 官剧 86% 无声）等强场景依赖预设严禁在此强绑；
 * - 优先级铁律：若 AI 同拍已显式传入 `sfx`（含 `sfx: null` / `"none"` 显式静音）或预设参数 `silent: true`，
 *   编译器 100% 以 AI 输入为准覆写，绝不叠加此处兜底音效；且自动受 `allowedAssets.sfx` 白名单约束；
 * - 若实际演出体验中出现「音效违和 / 出戏」，除排查导演提示词与 Agent Harness 检索链路外，
 *   请务必优先核查本表中的兜底默认映射是否与该场景冲突。
 */
export const DEFAULT_PRESET_SFX_MAP = Object.freeze({
  'comm.call_open': 'd_gen_transmissionget',
  'comm.call_close': 'd_gen_transmission',
  'comm.signal_glitch': 'd_avg_signlntrfrnc',
  'impact.slash': 'e_skill_skulsrsword',
  'impact.hit': 'fightgeneral',
  'impact.explosion': 'd_gen_explo_n',
  'impact.thunder': 'd_gen_thunders_amb',
  'impact.arts': 'e_atk_magic_n',
} as const);

function pickDefaultSfx(
  params: Readonly<Record<string, unknown>>,
  fallbackKey: string,
): string | undefined {
  if (params.silent === true || params.withSfx === false) {
    return undefined;
  }
  return fallbackKey;
}

/** 语义化演出预设展开契约：纯数据，100% 可审计展开出的标准 `StageOp[]`。 */
export interface StagingPresetExpansion {
  /** 在本拍主场景变更（切背景/入场）之前执行的 op。 */
  readonly preOps?: readonly StageOp[];
  /** 在本拍主场景变更之后、台词之前执行的 op。 */
  readonly postOps?: readonly StageOp[];
  /** 覆盖本拍背景渐显时长（如 `scene.crossfade` 或幕后 0ms 切图）。 */
  readonly backgroundFadeMs?: number;
  /** 本拍入场立绘的语义修饰（淡入/滑入/全息半透明/剪影）。 */
  readonly enterModifiers?: readonly ActorEnterModifier[];
  /** 本拍退场立绘的语义修饰（淡出/滑出）。 */
  readonly exitModifiers?: readonly ActorExitModifier[];
  /** 为本拍 `sticker` 注入语义排版默认参数（仅当 AI 未显式手写坐标时生效）。 */
  readonly stickerDefaults?: OverlayTextDefaults;
  /** 为本拍 `subtitle` 注入语义排版默认参数（仅当 AI 未显式手写坐标时生效）。 */
  readonly subtitleDefaults?: OverlayTextDefaults;
  /**
   * 强绑定默认兜底 SFX 键（仅当 AI 同拍未显式传入 `sfx` 且在白名单内时生效；
   * 若体验出现音效违和请同步排查 `DEFAULT_PRESET_SFX_MAP`）。
   */
  readonly defaultSfx?: string;
  /** 同步告知编译上下文的激活态变更，便于后续 `stage.set` 硬切场自动回收。 */
  readonly stateHints?: PresetStateHints;
}

export type StagingPresetCategory =
  | 'transition'
  | 'actor'
  | 'react'
  | 'impact'
  | 'monologue'
  | 'camera'
  | 'audio'
  | 'comm'
  | 'state'
  | 'env';

export interface StagingPresetEntry {
  readonly id: string;
  readonly category: StagingPresetCategory;
  readonly summary: string;
  readonly expand: (params: Readonly<Record<string, unknown>>) => StagingPresetExpansion;
}

function pickSpeed(raw: unknown, fallback: SemanticSpeed = 'normal'): SemanticSpeed {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'fast' || v === 'quick') return 'fast';
  if (v === 'slow') return 'slow';
  if (v === 'normal' || v === 'mid' || v === 'medium') return 'normal';
  return fallback;
}

function pickIntensity(raw: unknown, fallback: SemanticIntensity = 'mid'): SemanticIntensity {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'light' || v === 'soft' || v === 'subtle' || v === 'low') return 'light';
  if (v === 'heavy' || v === 'strong' || v === 'high' || v === 'hard') return 'heavy';
  if (v === 'mid' || v === 'medium' || v === 'normal') return 'mid';
  return fallback;
}

function pickDistance(raw: unknown, fallback: SemanticDistance = 'mid'): SemanticDistance {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'small' || v === 'short' || v === 'near') return 'small';
  if (v === 'far' || v === 'long' || v === 'wide') return 'far';
  if (v === 'mid' || v === 'medium' || v === 'normal') return 'mid';
  return fallback;
}

function pickDim(raw: unknown, fallback: SemanticDim = 'mid'): SemanticDim {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'light' || v === 'soft') return 'light';
  if (v === 'black' || v === 'full' || v === 'dark') return 'black';
  if (v === 'mid' || v === 'medium' || v === 'normal') return 'mid';
  return fallback;
}

function pickAlign(raw: unknown, fallback: SemanticAlign = 'center'): SemanticAlign {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'left') return 'left';
  if (v === 'center' || v === 'middle') return 'center';
  return fallback;
}

function pickLevel(raw: unknown, fallback: SemanticLevel = 'subtle'): SemanticLevel {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'strong' || v === 'heavy' || v === 'high') return 'strong';
  if (v === 'subtle' || v === 'light' || v === 'soft' || v === 'low') return 'subtle';
  return fallback;
}

function pickAudioLevel(raw: unknown, fallback: SemanticAudioLevel = 'mid'): SemanticAudioLevel {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'low' || v === 'deep' || v === 'quiet') return 'low';
  if (v === 'full' || v === 'high' || v === 'restore') return 'full';
  if (v === 'mid' || v === 'medium' || v === 'normal') return 'mid';
  return fallback;
}

function pickSlot(raw: unknown): 0 | 1 | 2 | 3 | undefined {
  if (raw === 0 || raw === 1 || raw === 2 || raw === 3) return raw;
  if (typeof raw === 'string') {
    const t = raw.trim().toLowerCase();
    if (t === '0' || t === 'l' || t === 'left') return 0;
    if (t === '1' || t === 'm' || t === 'middle' || t === 'center') return 1;
    if (t === '2' || t === 'r' || t === 'right') return 2;
    if (t === '3' || t === 'c') return 3;
  }
  return undefined;
}

function pickHorizontalDir(raw: unknown): 'left' | 'right' | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'left' || v === 'l') return 'left';
  if (v === 'right' || v === 'r') return 'right';
  return undefined;
}

function pickPanDir(raw: unknown, fallback: 'left' | 'right' | 'up' | 'down' = 'right') {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'left' || v === 'right' || v === 'up' || v === 'down') return v;
  return fallback;
}

function pickBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === 'true' || v === 'on' || v === '1') return true;
    if (v === 'false' || v === 'off' || v === '0') return false;
  }
  return fallback;
}

const DIM_ALPHA: Readonly<Record<SemanticDim, number>> = {
  light: 0.48,
  mid: 0.66,
  black: 1.0,
};

/** 解析顶层显式 `transition` 字段（`"black" | "white" | "crossfade" | "cut" | "none"`）。 */
export function parseExplicitTransitionMode(raw: unknown): ExplicitTransitionMode | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (v === 'black' || v === 'black_cut' || v === 'fade') return 'black';
  if (v === 'white' || v === 'white_cut') return 'white';
  if (v === 'crossfade' || v === 'dissolve') return 'crossfade';
  if (v === 'cut') return 'cut';
  if (v === 'none' || v === 'instant' || v === 'off') return 'none';
  return null;
}

const PRESET_ENTRIES: readonly StagingPresetEntry[] = [
  // =========================================================================
  // 1. 转场切场族（transition，5 项）— 对齐官剧实证中位数（normal: 2.0s out / 1.5s in）
  // =========================================================================
  {
    id: 'scene.black_cut',
    category: 'transition',
    summary: '官剧标准黑幕切场（藏框→黑幕渐入→幕后换场→黑幕渐出）；normal 采用官剧中位数 2.0s/1.5s',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const [fadeOut, fadeIn] =
        speed === 'fast' ? [500, 500] : speed === 'slow' ? [2500, 2000] : [2000, 1500];
      return {
        preOps: [
          { op: 'ui.dialog', visible: false, variant: 'normal' },
          { op: 'screen.fade', direction: 'out', color: '#000000', durationMs: fadeOut },
        ],
        postOps: [{ op: 'screen.fade', direction: 'in', color: '#000000', durationMs: fadeIn }],
        backgroundFadeMs: 0,
      };
    },
  },
  {
    id: 'scene.white_cut',
    category: 'transition',
    summary: '白幕强光切场（强闪/清醒/梦境切分）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const [fadeOut, fadeIn] =
        speed === 'fast' ? [450, 450] : speed === 'slow' ? [2200, 1800] : [1500, 1200];
      return {
        preOps: [
          { op: 'ui.dialog', visible: false, variant: 'normal' },
          { op: 'screen.fade', direction: 'out', color: '#ffffff', durationMs: fadeOut },
        ],
        postOps: [{ op: 'screen.fade', direction: 'in', color: '#ffffff', durationMs: fadeIn }],
        backgroundFadeMs: 0,
      };
    },
  },
  {
    id: 'scene.crossfade',
    category: 'transition',
    summary: '无黑幕平滑叠化背景（同地点昼夜推移、视角微变或缓慢回忆渗入）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 450 : speed === 'slow' ? 1800 : 1000;
      return {
        backgroundFadeMs: fadeMs,
      };
    },
  },
  {
    id: 'scene.flashback_in',
    category: 'transition',
    summary: '白幕进入回忆（白幕遮蔽→幕后开启灰度滤镜与回忆场景→白幕散开）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const [fadeOut, fadeIn] =
        speed === 'fast' ? [500, 500] : speed === 'slow' ? [2200, 1800] : [1500, 1200];
      return {
        preOps: [
          { op: 'ui.dialog', visible: false, variant: 'normal' },
          { op: 'screen.fade', direction: 'out', color: '#ffffff', durationMs: fadeOut },
        ],
        postOps: [
          {
            op: 'camera.effect',
            effect: 'grayscale',
            amount: 0.9,
            durationMs: 0,
            keep: true,
          },
          { op: 'screen.fade', direction: 'in', color: '#ffffff', durationMs: fadeIn },
        ],
        backgroundFadeMs: 0,
        stateHints: { cameraEffect: true },
      };
    },
  },
  {
    id: 'scene.flashback_out',
    category: 'transition',
    summary: '白幕退出回忆回到现实（白幕遮蔽→幕后关闭灰度滤镜→白幕散开）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const [fadeOut, fadeIn] =
        speed === 'fast' ? [450, 450] : speed === 'slow' ? [2000, 1600] : [1200, 1200];
      return {
        preOps: [
          { op: 'ui.dialog', visible: false, variant: 'normal' },
          { op: 'screen.fade', direction: 'out', color: '#ffffff', durationMs: fadeOut },
        ],
        postOps: [
          {
            op: 'camera.effect',
            effect: 'grayscale',
            amount: 0,
            durationMs: 0,
            keep: false,
          },
          { op: 'screen.fade', direction: 'in', color: '#ffffff', durationMs: fadeIn },
        ],
        backgroundFadeMs: 0,
        stateHints: { cameraEffect: false },
      };
    },
  },

  // =========================================================================
  // 2. 人物进退、走位与状态族（actor，11 项）— 对齐官剧中位数 1.0s
  // =========================================================================
  {
    id: 'actor.fade_enter',
    category: 'actor',
    summary: '人物原地渐显入场（对齐官剧 P50=1.0s；fast 350ms / normal 1000ms / slow 1500ms）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1500 : 1000;
      return {
        enterModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, alphaFrom: 0 }],
      };
    },
  },
  {
    id: 'actor.fade_exit',
    category: 'actor',
    summary: '人物原地渐隐退场（对齐官剧 P50=1.0s；fast 350ms / normal 1000ms / slow 1500ms）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1500 : 1000;
      return {
        exitModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs }],
      };
    },
  },
  {
    id: 'actor.slide_enter',
    category: 'actor',
    summary: '人物侧向走入/冲入舞台（带水平位移与淡入，normal 对齐官剧中位数 1.0s）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 90 : dist === 'far' ? 240 : 160;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 2 ? 'right' : 'left');
      const fadeMs = speed === 'fast' ? 500 : speed === 'slow' ? 1500 : 1000;
      const fromX = dir === 'left' ? -px : px;
      return {
        enterModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, fromX, alphaFrom: 0 }],
      };
    },
  },
  {
    id: 'actor.slide_exit',
    category: 'actor',
    summary: '人物转身离开/侧向滑出舞台（normal 对齐官剧中位数 1.0s）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 100 : dist === 'far' ? 250 : 175;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 0 ? 'left' : 'right');
      const fadeMs = speed === 'fast' ? 500 : speed === 'slow' ? 1500 : 1000;
      const x = dir === 'left' ? -px : px;
      return {
        exitModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, direction: dir, x }],
      };
    },
  },
  {
    id: 'actor.step_closer',
    category: 'actor',
    summary: '人物持续逼近/走近（保持位移，normal 1.0s，后续可用 actor.reset_pos 归位）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 50 : dist === 'far' ? 180 : 100;
      const durationMs = speed === 'fast' ? 500 : speed === 'slow' ? 1500 : 1000;
      const rawDir =
        typeof params.direction === 'string' ? params.direction.trim().toLowerCase() : '';
      let x = 0;
      let scale: number | undefined;
      if (rawDir === 'left') {
        x = -px;
      } else if (rawDir === 'right') {
        x = px;
      } else if (slot === 0) {
        x = px;
      } else if (slot === 2) {
        x = -px;
      } else {
        scale = dist === 'small' ? 1.05 : dist === 'far' ? 1.12 : 1.08;
      }
      return {
        postOps: [
          {
            op: 'actor.action',
            slot,
            action: scale !== undefined && x === 0 ? 'zoom' : 'move',
            ...(x !== 0 ? { x } : {}),
            ...(scale !== undefined ? { scale } : {}),
            durationMs,
          },
        ],
      };
    },
  },
  {
    id: 'actor.step_back',
    category: 'actor',
    summary: '人物后撤拉开距离（保持位移，normal 1.0s，后续可用 actor.reset_pos 归位）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 50 : dist === 'far' ? 180 : 100;
      const durationMs = speed === 'fast' ? 500 : speed === 'slow' ? 1500 : 1000;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 2 ? 'right' : 'left');
      const x = dir === 'left' ? -px : px;
      return {
        postOps: [{ op: 'actor.action', slot, action: 'move', x, durationMs }],
      };
    },
  },
  {
    id: 'actor.lean_in',
    category: 'actor',
    summary: '单人立绘放大压迫/贴近（保持缩放，normal 850ms，后续可用 actor.reset_pos 归位）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const scale = level === 'strong' ? 1.12 : 1.06;
      const durationMs = speed === 'fast' ? 450 : speed === 'slow' ? 1300 : 850;
      return {
        postOps: [{ op: 'actor.action', slot, action: 'zoom', scale, durationMs }],
      };
    },
  },
  {
    id: 'actor.reset_pos',
    category: 'actor',
    summary: '将指定槽位人物平滑归位至默认坐标与 1.0 倍率（normal 800ms）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 400 : speed === 'slow' ? 1200 : 800;
      return {
        postOps: [{ op: 'actor.action', slot, action: 'move', x: 0, y: 0, scale: 1, durationMs }],
      };
    },
  },
  {
    id: 'actor.hologram_ghost',
    category: 'actor',
    summary: '人物半透明全息/亡灵/回忆残影态（对齐官剧 P50 alpha=0.7；on: false 恢复实体）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const on = pickBool(params.on, true);
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 400 : speed === 'slow' ? 1400 : 900;
      const alpha = on ? (level === 'strong' ? 0.52 : 0.7) : 1;
      return {
        enterModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, alphaFrom: 0, alpha }],
        ...(slot !== undefined
          ? {
              postOps: [
                {
                  op: 'actor.action',
                  slot,
                  action: 'move',
                  alphaTo: alpha,
                  durationMs: fadeMs,
                },
              ],
            }
          : {}),
      };
    },
  },
  {
    id: 'actor.silhouette',
    category: 'actor',
    summary: '神秘黑影剪影态（未露面人物剪影；on: false 平滑显露真容）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1400 : 900;
      return {
        enterModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, silhouette: on }],
        ...(slot !== undefined ? { postOps: [{ op: 'actor.pose', slot, silhouette: on }] } : {}),
      };
    },
  },
  {
    id: 'actor.emoji',
    category: 'actor',
    summary:
      '头顶轻喜剧/情绪气泡符号（question 问号 / gloom 黑线无语 / sparkle 闪亮；与官剧一致默认安静弹出，需要滑稽音效时自行配 sfx）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const rawKind =
        typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : 'question';
      const isGloom = rawKind === 'gloom' || rawKind === 'blackline' || rawKind === 'sweat';
      const isSparkle = rawKind === 'sparkle' || rawKind === 'kira' || rawKind === 'happy';
      const name = isGloom
        ? 'avg_emoji_blackline'
        : isSparkle
          ? 'avg_emoji_kira'
          : 'avg_emoji_question';
      const x = slot === 0 ? -110 : slot === 2 ? 295 : 95;
      return {
        postOps: [{ op: 'stage.effect', name, x, y: 165, layer: 2 }],
      };
    },
  },

  // =========================================================================
  // 3. 瞬时弹性反应族（react，4 项）— 100% 播完自动回正，对齐官剧利落弹跳节奏
  // =========================================================================
  {
    id: 'actor.nod',
    category: 'react',
    summary: '轻顿/点头/小幅上弹（瞬时利落动作，260–420ms 自动回正）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const intensity = pickIntensity(params.intensity, 'mid');
      const [power, durationMs] =
        intensity === 'light' ? [10, 260] : intensity === 'heavy' ? [22, 420] : [14, 340];
      return {
        postOps: [{ op: 'actor.action', slot, action: 'jump', power, times: 1, durationMs }],
      };
    },
  },
  {
    id: 'actor.startle',
    category: 'react',
    summary: '惊跳/被吓到猛然一震（对齐官剧单跳 0.2–0.25s 利落感，自动回正）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const intensity = pickIntensity(params.intensity, 'mid');
      const [power, durationMs] =
        intensity === 'light' ? [20, 200] : intensity === 'heavy' ? [38, 280] : [28, 240];
      return {
        postOps: [{ op: 'actor.action', slot, action: 'jump', power, times: 1, durationMs }],
      };
    },
  },
  {
    id: 'actor.shiver',
    category: 'react',
    summary: '受击/恐惧/气愤高频抖动（瞬时动作，自动回正）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const intensity = pickIntensity(params.intensity, 'mid');
      const [power, times, durationMs] =
        intensity === 'light' ? [5, 25, 340] : intensity === 'heavy' ? [13, 55, 600] : [8, 40, 460];
      return {
        postOps: [{ op: 'actor.action', slot, action: 'shake', power, times, durationMs }],
      };
    },
  },
  {
    id: 'actor.lunge',
    category: 'react',
    summary: '瞬间前冲碰撞/挥击并自动弹回原位（适合近身交锋/扑击）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const intensity = pickIntensity(params.intensity, 'mid');
      const dist = intensity === 'light' ? 65 : intensity === 'heavy' ? 165 : 115;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 2 ? 'left' : 'right');
      const signedX = dir === 'left' ? -dist : dist;
      return {
        postOps: [
          { op: 'actor.action', slot, action: 'move', x: signedX, durationMs: 160, block: true },
          { op: 'actor.action', slot, action: 'move', x: 0, durationMs: 320, block: false },
        ],
      };
    },
  },

  // =========================================================================
  // 4. 冲击与战斗族（impact，6 项）— 含 L2-5 源石技艺施法爆发
  // =========================================================================
  {
    id: 'impact.hit',
    category: 'impact',
    summary: '钝击/格挡/碰撞（白闪衰减 + 相机震屏 + 火花特效，建议同拍配打击 SFX）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs, vib] =
        intensity === 'light'
          ? [0.45, 240, 12, 360, 25]
          : intensity === 'heavy'
            ? [0.9, 380, 32, 680, 35]
            : [0.72, 300, 20, 500, 30];
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['impact.hit']);
      return {
        postOps: [
          {
            op: 'screen.blocker',
            r: 1,
            g: 1,
            b: 1,
            aFrom,
            a: 0,
            durationMs: flashMs,
            block: false,
          },
          { op: 'stage.effect', name: 'avg_spark', layer: 2 },
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: Math.round(amp * 0.8),
            vibrato: vib,
            randomness: 90,
            fadeOut: true,
            durationMs: shakeMs,
            block: false,
          },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
      };
    },
  },
  {
    id: 'impact.slash',
    category: 'impact',
    summary: '利刃斩击/刀光撕裂（白闪 + 猩红斩击特效 + 震屏；自带强绑斩击音，可用 sfx 覆盖）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.5, 240, 14, 360]
          : intensity === 'heavy'
            ? [0.92, 380, 32, 650]
            : [0.76, 300, 22, 500];
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['impact.slash']);
      return {
        postOps: [
          {
            op: 'screen.blocker',
            r: 1,
            g: 1,
            b: 1,
            aFrom,
            a: 0,
            durationMs: flashMs,
            block: false,
          },
          { op: 'stage.effect', name: 'avg_slash', layer: 2 },
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: Math.round(amp * 0.75),
            vibrato: 30,
            randomness: 90,
            fadeOut: true,
            durationMs: shakeMs,
            block: false,
          },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
      };
    },
  },
  {
    id: 'impact.explosion',
    category: 'impact',
    summary: '爆炸/轰塌/重炮冲击（强白光爆闪 + 爆炸粒子 + 重震屏；自带强绑爆炸音，可用 sfx 覆盖）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [peakA, decayMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.85, 520, 22, 620]
          : intensity === 'heavy'
            ? [1.0, 900, 44, 1200]
            : [0.95, 680, 32, 880];
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['impact.explosion']);
      return {
        postOps: [
          { op: 'screen.blocker', r: 1, g: 1, b: 1, a: peakA, durationMs: 80, block: true },
          { op: 'stage.effect', name: 'avg_explosion', layer: 2 },
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: amp,
            vibrato: 35,
            randomness: 90,
            fadeOut: true,
            durationMs: shakeMs,
            block: false,
          },
          {
            op: 'screen.blocker',
            r: 1,
            g: 1,
            b: 1,
            aFrom: peakA,
            a: 0,
            durationMs: decayMs,
            block: false,
          },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
      };
    },
  },
  {
    id: 'impact.thunder',
    category: 'impact',
    summary: '雷鸣电击/高压能量骤闪（冷白闪光 + 闪电特效 + 震屏；自带强绑雷鸣音，可用 sfx 覆盖）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.65, 240, 14, 400]
          : intensity === 'heavy'
            ? [0.95, 400, 30, 720]
            : [0.85, 320, 22, 540];
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['impact.thunder']);
      return {
        postOps: [
          {
            op: 'screen.blocker',
            r: 0.92,
            g: 0.96,
            b: 1,
            aFrom,
            a: 0,
            durationMs: flashMs,
            block: false,
          },
          { op: 'stage.effect', name: 'avg_lightning', layer: 2 },
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: Math.round(amp * 0.7),
            vibrato: 30,
            randomness: 90,
            fadeOut: true,
            durationMs: shakeMs,
            block: false,
          },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
      };
    },
  },
  {
    id: 'impact.arts',
    category: 'impact',
    summary:
      '源石技艺施法爆发（青白法术强闪 + 源石魔导光环粒子 + 震屏；自带强绑法术音，可用 sfx 覆盖）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.55, 340, 12, 400]
          : intensity === 'heavy'
            ? [0.92, 560, 28, 760]
            : [0.75, 440, 18, 550];
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['impact.arts']);
      return {
        postOps: [
          {
            op: 'screen.blocker',
            r: 0.86,
            g: 0.94,
            b: 1,
            aFrom,
            a: 0,
            durationMs: flashMs,
            block: false,
          },
          { op: 'stage.effect', name: 'avg_originium_arts', layer: 2 },
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: Math.round(amp * 0.75),
            vibrato: 28,
            randomness: 90,
            fadeOut: true,
            durationMs: shakeMs,
            block: false,
          },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
      };
    },
  },
  {
    id: 'impact.damage_red',
    category: 'impact',
    summary: '主角受创/危险警报红闪（血红遮罩衰减 + 震屏）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.48, 380, 12, 360]
          : intensity === 'heavy'
            ? [0.84, 680, 28, 660]
            : [0.68, 500, 20, 500];
      return {
        postOps: [
          {
            op: 'screen.blocker',
            r: 0.85,
            g: 0.08,
            b: 0.08,
            aFrom,
            a: 0,
            durationMs: flashMs,
            block: false,
          },
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: Math.round(amp * 0.75),
            vibrato: 28,
            randomness: 90,
            fadeOut: true,
            durationMs: shakeMs,
            block: false,
          },
        ],
      };
    },
  },

  // =========================================================================
  // 5. 独白与浮字族（monologue，5 项）— 对齐官剧中位数 0.8s 暗幕
  // =========================================================================
  {
    id: 'monologue.dim_open',
    category: 'monologue',
    summary: '藏起对话框并压暗画面（为多行独白/书信/内心戏铺底，normal 800ms）',
    expand(params) {
      const dim = pickDim(params.dim, 'mid');
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 400 : speed === 'slow' ? 1400 : 800;
      return {
        preOps: [
          { op: 'ui.dialog', visible: false, variant: 'normal' },
          { op: 'screen.blocker', r: 0, g: 0, b: 0, a: DIM_ALPHA[dim], durationMs, block: true },
        ],
        stateHints: { tint: true },
      };
    },
  },
  {
    id: 'monologue.dim_close',
    category: 'monologue',
    summary: '清空浮字并撤去独白暗幕，平滑回归正常对话（normal 800ms）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 400 : speed === 'slow' ? 1400 : 800;
      return {
        postOps: [
          { op: 'text.stickerClear' },
          { op: 'text.subtitle', text: null },
          { op: 'screen.blocker', r: 0, g: 0, b: 0, a: 0, durationMs, block: true },
        ],
        stateHints: { stickerCleared: true, subtitleCleared: true, tint: false },
      };
    },
  },
  {
    id: 'monologue.sticker_line',
    category: 'monologue',
    summary: '多行追打浮字（默认居中抒情/可选 left 做书信档案，自动藏框并保留前文换行叠加）',
    expand(params) {
      const align = pickAlign(params.align, 'center');
      const hasDim = params.dim !== undefined;
      const preOps: StageOp[] = [{ op: 'ui.dialog', visible: false, variant: 'normal' }];
      if (hasDim) {
        const dim = pickDim(params.dim, 'mid');
        preOps.push({
          op: 'screen.blocker',
          r: 0,
          g: 0,
          b: 0,
          a: DIM_ALPHA[dim],
          durationMs: 700,
          block: true,
        });
      }
      const stickerDefaults: OverlayTextDefaults =
        align === 'left'
          ? {
              x: 260,
              y: 220,
              width: 760,
              size: 24,
              alignment: 'left',
              delayMs: 40,
              multi: true,
              keep: true,
            }
          : {
              x: 290,
              y: 250,
              width: 700,
              size: 24,
              alignment: 'center',
              delayMs: 40,
              multi: true,
              keep: true,
            };
      return {
        preOps,
        stickerDefaults,
        ...(hasDim ? { stateHints: { tint: true } } : {}),
      };
    },
  },
  {
    id: 'monologue.subtitle_card',
    category: 'monologue',
    summary: '单屏居中字幕卡（章节标题/时间跳切/终幕寄语，自动藏框并在下一拍自动回收）',
    expand(params) {
      const align = pickAlign(params.align, 'center');
      const hasDim = params.dim !== undefined;
      const preOps: StageOp[] = [{ op: 'ui.dialog', visible: false, variant: 'normal' }];
      if (hasDim) {
        const dim = pickDim(params.dim, 'mid');
        preOps.push({
          op: 'screen.blocker',
          r: 0,
          g: 0,
          b: 0,
          a: DIM_ALPHA[dim],
          durationMs: 700,
          block: true,
        });
      }
      return {
        preOps,
        subtitleDefaults: {
          x: 290,
          y: 335,
          width: 700,
          size: 26,
          alignment: align,
          delayMs: 40,
        },
        ...(hasDim ? { stateHints: { tint: true } } : {}),
      };
    },
  },
  {
    id: 'monologue.clear_text',
    category: 'monologue',
    summary: '仅清空当前屏幕浮字（Sticker/Subtitle），保留暗幕以便续写下一屏',
    expand() {
      return {
        preOps: [{ op: 'text.stickerClear' }, { op: 'text.subtitle', text: null }],
        stateHints: { stickerCleared: true, subtitleCleared: true },
      };
    },
  },

  // =========================================================================
  // 6. 镜头与运镜族（camera，10 项）— 对齐官剧中位数 + L2-4 持续地震 + L2-7 侧幕/斜切幕/速度线
  // =========================================================================
  {
    id: 'camera.cinema_bars',
    category: 'camera',
    summary: '电影感上下遮幅黑条（on: true 开启 / on: false 收起，normal 800ms）',
    expand(params) {
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1400 : 800;
      if (!on) {
        return {
          postOps: [{ op: 'screen.curtain', direction: -1, alpha: 0, fadeMs }],
          stateHints: { curtain: false },
        };
      }
      const level = pickLevel(params.level, 'subtle');
      const fillTo = level === 'strong' ? 0.17 : 0.11;
      return {
        postOps: [
          { op: 'screen.curtain', direction: 0, fillFrom: 0, fillTo, alpha: 1, fadeMs, grad: true },
          { op: 'screen.curtain', direction: 4, fillFrom: 0, fillTo, alpha: 1, fadeMs, grad: true },
        ],
        stateHints: { curtain: true },
      };
    },
  },
  {
    id: 'camera.curtain_side',
    category: 'camera',
    summary: '左右收窄压迫遮幅幕（窄画幅聚焦/心理窒息感；on: false 撤回）',
    expand(params) {
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1400 : 800;
      if (!on) {
        return {
          postOps: [{ op: 'screen.curtain', direction: -1, alpha: 0, fadeMs }],
          stateHints: { curtain: false },
        };
      }
      const level = pickLevel(params.level, 'subtle');
      const fillTo = level === 'strong' ? 0.22 : 0.13;
      return {
        postOps: [
          { op: 'screen.curtain', direction: 6, fillFrom: 0, fillTo, alpha: 1, fadeMs, grad: true },
          { op: 'screen.curtain', direction: 2, fillFrom: 0, fillTo, alpha: 1, fadeMs, grad: true },
        ],
        stateHints: { curtain: true },
      };
    },
  },
  {
    id: 'camera.curtain_diagonal',
    category: 'camera',
    summary:
      '45° 对峙斜切幕（戏剧分镜/压迫构图；corner: top_right|bottom_right|bottom_left|top_left）',
    expand(params) {
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1400 : 800;
      if (!on) {
        return {
          postOps: [{ op: 'screen.curtain', direction: -1, alpha: 0, fadeMs }],
          stateHints: { curtain: false },
        };
      }
      const rawCorner =
        typeof params.corner === 'string' ? params.corner.trim().toLowerCase() : 'bottom_left';
      const direction =
        rawCorner === 'top_right'
          ? 1
          : rawCorner === 'bottom_right'
            ? 3
            : rawCorner === 'top_left'
              ? 7
              : 5;
      const level = pickLevel(params.level, 'subtle');
      const fillTo = level === 'strong' ? 0.28 : 0.18;
      return {
        postOps: [
          { op: 'screen.curtain', direction, fillFrom: 0, fillTo, alpha: 1, fadeMs, grad: true },
        ],
        stateHints: { curtain: true },
      };
    },
  },
  {
    id: 'camera.zoom_in',
    category: 'camera',
    summary: '镜头缓慢推近特写（normal 900ms，可用 camera.zoom_reset 还原）',
    expand(params) {
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const scale = level === 'strong' ? 1.18 : 1.08;
      const durationMs = speed === 'fast' ? 450 : speed === 'slow' ? 1600 : 900;
      return {
        postOps: [{ op: 'camera.zoom', scale, durationMs }],
        stateHints: { cameraZoom: true },
      };
    },
  },
  {
    id: 'camera.zoom_reset',
    category: 'camera',
    summary: '镜头平滑退回 1.0 基准焦距（normal 900ms）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 450 : speed === 'slow' ? 1600 : 900;
      return {
        postOps: [{ op: 'camera.zoom', scale: 1, durationMs }],
        stateHints: { cameraZoom: false },
      };
    },
  },
  {
    id: 'camera.bg_pan',
    category: 'camera',
    summary: '背景微幅横移/纵移运镜（自动预留缩放安全边，零黑边露馅，normal 2.2s）',
    expand(params) {
      const direction = pickPanDir(params.direction, 'right');
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const scale = level === 'strong' ? 1.2 : 1.12;
      const offset = level === 'strong' ? 60 : 32;
      const durationMs = speed === 'fast' ? 1000 : speed === 'slow' ? 3800 : 2200;
      const xFrom = direction === 'right' ? -offset : direction === 'left' ? offset : 0;
      const xTo = direction === 'right' ? offset : direction === 'left' ? -offset : 0;
      const yFrom = direction === 'up' ? -offset : direction === 'down' ? offset : 0;
      const yTo = direction === 'up' ? offset : direction === 'down' ? -offset : 0;
      return {
        postOps: [
          {
            op: 'stage.backgroundTween',
            xFrom,
            xTo,
            yFrom,
            yTo,
            xScaleFrom: scale,
            xScaleTo: scale,
            yScaleFrom: scale,
            yScaleTo: scale,
            durationMs,
            ease: 'OutQuad',
          },
        ],
      };
    },
  },
  {
    id: 'camera.blur_bg',
    category: 'camera',
    summary: '背景景深虚化（对齐官剧 P50=1.0s；突出前景人物或眩晕迷离感，on: false 恢复清晰）',
    expand(params) {
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 450 : speed === 'slow' ? 1800 : 1000;
      if (!on) {
        return {
          postOps: [{ op: 'camera.focusout', target: 'bg', to: 0, durationMs }],
          stateHints: { focusout: false },
        };
      }
      const level = pickLevel(params.level, 'subtle');
      const to = level === 'strong' ? 1.0 : 0.55;
      return {
        postOps: [{ op: 'camera.focusout', target: 'bg', to, durationMs }],
        stateHints: { focusout: true },
      };
    },
  },
  {
    id: 'camera.rumble_start',
    category: 'camera',
    summary: '持续地震/崩塌/载具颠簸晃动（对齐官剧 3–6s 不衰减震动，可用 camera.rumble_stop 停止）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [amp, durationMs] =
        intensity === 'light' ? [6, 4000] : intensity === 'heavy' ? [18, 6000] : [11, 4500];
      return {
        postOps: [
          {
            op: 'camera.shake',
            amplitude: amp,
            xStrength: amp,
            yStrength: Math.round(amp * 0.7),
            vibrato: 22,
            randomness: 90,
            fadeOut: false,
            durationMs,
            block: false,
          },
        ],
        stateHints: { rumble: true },
      };
    },
  },
  {
    id: 'camera.rumble_stop',
    category: 'camera',
    summary: '立即停止当前持续地震/载具晃动',
    expand() {
      return {
        postOps: [{ op: 'camera.shake', amplitude: 0, durationMs: 0, stop: true }],
        stateHints: { rumble: false },
      };
    },
  },
  {
    id: 'camera.speedline',
    category: 'camera',
    summary: '高速冲刺/突围径向速度线（on: true 开启 / on: false 关闭）',
    expand(params) {
      const on = pickBool(params.on, true);
      return {
        postOps: [{ op: 'stage.bgEffect', name: on ? 'avg_speedline' : null, layer: 2 }],
        stateHints: { bgEffect: on },
      };
    },
  },

  // =========================================================================
  // 7. 音频包络族（audio，5 项）— 对齐官剧 1.0s/2.0s + L2-3 环境循环音效包络
  // =========================================================================
  {
    id: 'audio.bgm_dip',
    category: 'audio',
    summary: '柔缓压低 BGM 音量（对齐官剧 P50=1.0s，为低语/独白/重大揭秘让出声场空间）',
    expand(params) {
      const level = pickAudioLevel(params.level, 'mid');
      const speed = pickSpeed(params.speed, 'normal');
      const volume = level === 'low' ? 0.2 : 0.45;
      const fadeMs = speed === 'fast' ? 500 : speed === 'slow' ? 1800 : 1000;
      return {
        postOps: [{ op: 'audio.bgmVolume', volume, fadeMs }],
      };
    },
  },
  {
    id: 'audio.bgm_restore',
    category: 'audio',
    summary: '将 BGM 音量平滑恢复至 1.0 正常电平（normal 1.0s）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 500 : speed === 'slow' ? 1800 : 1000;
      return {
        postOps: [{ op: 'audio.bgmVolume', volume: 1.0, fadeMs }],
      };
    },
  },
  {
    id: 'audio.bgm_stop_wait',
    category: 'audio',
    summary: '淡出停乐并留白片刻（对齐官剧 P50=2.0s 停曲 + 0.9s 留白）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const [stopMs, waitMs] =
        speed === 'fast' ? [800, 350] : speed === 'slow' ? [2800, 1200] : [2000, 900];
      return {
        preOps: [
          { op: 'audio.stopBgm', fadeMs: stopMs },
          { op: 'ctrl.delay', ms: waitMs },
        ],
      };
    },
  },
  {
    id: 'audio.sfx_fade_out',
    category: 'audio',
    summary:
      '循环环境音效柔和淡出停止（对齐官剧 StopSound P50=2.0s；未指定 channel 时淡出全部活跃 SFX）',
    expand(params) {
      const explicitChannel =
        typeof params.channel === 'string' && params.channel.trim().length > 0
          ? params.channel.trim()
          : undefined;
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 800 : speed === 'slow' ? 3000 : 2000;
      return {
        postOps: [
          {
            op: 'audio.stopSfx',
            ...(explicitChannel === undefined ? {} : { channel: explicitChannel }),
            fadeMs,
          },
        ],
      };
    },
  },
  {
    id: 'audio.sfx_volume',
    category: 'audio',
    summary:
      '调节循环环境音效声道音量（对齐官剧 SoundVolume P50=0.5 / 2.0s；未指定 channel 时调节全部活跃 SFX）',
    expand(params) {
      const explicitChannel =
        typeof params.channel === 'string' && params.channel.trim().length > 0
          ? params.channel.trim()
          : undefined;
      const level = pickAudioLevel(params.level, 'mid');
      const speed = pickSpeed(params.speed, 'normal');
      const volume = level === 'low' ? 0.2 : level === 'full' ? 1.0 : 0.5;
      const fadeMs = speed === 'fast' ? 800 : speed === 'slow' ? 3000 : 2000;
      return {
        postOps: [
          {
            op: 'audio.sfxVolume',
            ...(explicitChannel === undefined ? {} : { channel: explicitChannel }),
            volume,
            fadeMs,
          },
        ],
      };
    },
  },

  // =========================================================================
  // 8. 远程通讯族（comm，3 项，L2-1）— 画中画通讯窗 + 信号雪花干扰 + 现场压暗
  // =========================================================================
  {
    id: 'comm.call_open',
    category: 'comm',
    summary:
      '接通远程通讯画中画窗口（信号干扰闪 + 侧边远程视窗 + 压暗现场立绘；自带强绑通讯接通音，可用 sfx 覆盖）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1200 : 650;
      const side = pickHorizontalDir(params.side) ?? 'right';
      const offsetX = side === 'left' ? -390 : 390;
      const portraitId =
        typeof params.portraitId === 'string' && params.portraitId.trim().length > 0
          ? params.portraitId.trim()
          : undefined;
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['comm.call_open']);
      return {
        postOps: [
          { op: 'stage.effect', name: 'avg_signal', layer: 2 },
          {
            op: 'stage.interlude',
            channel: 1,
            sizeW: 260,
            sizeH: 440,
            offsetX,
            offsetY: 20,
            ...(portraitId === undefined ? {} : { portraitId }),
            alpha: 0.94,
            fadeMs,
          },
          { op: 'actor.focus', slots: [], dimOthers: true },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
        stateHints: { interlude: true },
      };
    },
  },
  {
    id: 'comm.call_close',
    category: 'comm',
    summary: '挂断远程通讯并关闭画中画窗口（附轻微信号杂音与强绑挂断提示音，可用 sfx 覆盖）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 220 : speed === 'slow' ? 750 : 420;
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['comm.call_close']);
      return {
        postOps: [
          { op: 'stage.effect', name: 'avg_signal', layer: 2 },
          { op: 'stage.interlude', channel: 1, clear: true, fadeMs },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
        stateHints: { interlude: false },
      };
    },
  },
  {
    id: 'comm.signal_glitch',
    category: 'comm',
    summary:
      '瞬时无线电/终端信号干扰雪花（subtle 轻干扰 / strong 强 CRT 雪花故障；自带强绑无线电杂音，可用 sfx 覆盖）',
    expand(params) {
      const level = pickLevel(params.level, 'subtle');
      const defaultSfx = pickDefaultSfx(params, DEFAULT_PRESET_SFX_MAP['comm.signal_glitch']);
      return {
        postOps: [
          {
            op: 'stage.effect',
            name: level === 'strong' ? 'avg_tvnoise' : 'avg_signal',
            layer: 2,
          },
        ],
        ...(defaultSfx === undefined ? {} : { defaultSfx }),
      };
    },
  },

  // =========================================================================
  // 9. 特殊视角与心理状态族（state，5 项，L2-1 & L2-6）— 窄条特写/苏醒闭眼/精神冲击
  // =========================================================================
  {
    id: 'state.cutin_show',
    category: 'state',
    summary:
      '场外人物/异地分屏/回忆掠影单侧竖条（对齐官剧 200px 窄条，仅用于未在主舞台出场的角色）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 250 : speed === 'slow' ? 950 : 550;
      const side = pickHorizontalDir(params.side) ?? 'right';
      const offsetX = side === 'left' ? -380 : 380;
      const portraitId =
        typeof params.portraitId === 'string' && params.portraitId.trim().length > 0
          ? params.portraitId.trim()
          : null;
      if (portraitId === null) return {};
      const expr =
        typeof params.expr === 'string' && params.expr.trim().length > 0
          ? params.expr.trim()
          : undefined;
      return {
        postOps: [
          {
            op: 'stage.cutin',
            widgetId: 'director_cutin',
            portraitId,
            ...(expr === undefined ? {} : { expr }),
            width: 200,
            offsetX,
            fadeMs,
          },
        ],
        stateHints: { cutin: true },
      };
    },
  },
  {
    id: 'state.cutin_hide',
    category: 'state',
    summary: '撤回当前单侧特写切入条',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 200 : speed === 'slow' ? 800 : 450;
      return {
        postOps: [{ op: 'stage.cutin', widgetId: 'director_cutin', portraitId: null, fadeMs }],
        stateHints: { cutin: false },
      };
    },
  },
  {
    id: 'state.eyelid_wake',
    category: 'state',
    summary: '昏迷苏醒睁眼（眼睑睁开 + 黑幕退散 + 背景由模糊渐清晰）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 600 : speed === 'slow' ? 2200 : 1300;
      return {
        preOps: [{ op: 'ui.dialog', visible: false, variant: 'normal' }],
        postOps: [
          { op: 'stage.bgEffect', name: 'avg_openeye', layer: 2 },
          { op: 'camera.focusout', target: 'bg', from: 1, to: 0, durationMs },
          {
            op: 'screen.blocker',
            r: 0,
            g: 0,
            b: 0,
            aFrom: 0.9,
            a: 0,
            durationMs,
            block: true,
          },
          { op: 'stage.bgEffect', name: null },
        ],
        stateHints: { focusout: false, tint: false, bgEffect: false },
      };
    },
  },
  {
    id: 'state.eyelid_close',
    category: 'state',
    summary: '力竭昏迷闭眼（眼睑合拢 + 背景虚化 + 视野渐沉入黑）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 600 : speed === 'slow' ? 2200 : 1300;
      return {
        preOps: [{ op: 'ui.dialog', visible: false, variant: 'normal' }],
        postOps: [
          { op: 'stage.bgEffect', name: 'avg_closeeye', layer: 2 },
          { op: 'camera.focusout', target: 'bg', to: 0.9, durationMs },
          { op: 'screen.blocker', r: 0, g: 0, b: 0, a: 0.94, durationMs, block: true },
        ],
        stateHints: { focusout: true, tint: true, bgEffect: true },
      };
    },
  },
  {
    id: 'state.mind_shock',
    category: 'state',
    summary: '精神冲击/梦魇扭曲滤镜（mode: inverse 反色 / chaos 混沌 / off 恢复正常）',
    expand(params) {
      const rawMode =
        typeof params.mode === 'string' ? params.mode.trim().toLowerCase() : 'inverse';
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 300 : speed === 'slow' ? 1200 : 650;
      if (rawMode === 'off' || rawMode === 'clear' || rawMode === 'none') {
        return {
          postOps: [
            { op: 'camera.effect', effect: 'colorinverse', amount: 0, durationMs, keep: false },
            { op: 'camera.effect', effect: 'chaos', amount: 0, durationMs, keep: false },
          ],
          stateHints: { cameraEffect: false },
        };
      }
      const level = pickLevel(params.level, 'subtle');
      const amount = level === 'strong' ? 0.92 : 0.6;
      const effect = rawMode === 'chaos' ? 'chaos' : 'colorinverse';
      return {
        postOps: [{ op: 'camera.effect', effect, amount, durationMs, keep: true }],
        stateHints: { cameraEffect: true },
      };
    },
  },

  // =========================================================================
  // 10. 环境氛围与光影族（env，2 项，L2-6 & L2-7）— 持续染色氛围幕 + 室内/圣光光束
  // =========================================================================
  {
    id: 'env.tint',
    category: 'env',
    summary:
      '持续环境氛围染色幕（tone: red_alert 战火警报红 / cold_blue 深海寒夜蓝 / warm_sepia 暖阳怀旧 / off 撤除）',
    expand(params) {
      const rawTone =
        typeof params.tone === 'string' ? params.tone.trim().toLowerCase() : 'red_alert';
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 400 : speed === 'slow' ? 1500 : 900;
      if (rawTone === 'off' || rawTone === 'none' || rawTone === 'clear') {
        // 放入 preOps（先清旧色再开启同拍后续暗幕/新染色，避免 postOps 清色把同拍 monologue.dim_open 弹亮）
        return {
          preOps: [{ op: 'screen.blocker', r: 0, g: 0, b: 0, a: 0, durationMs, block: false }],
          stateHints: { tint: false },
        };
      }
      const level = pickLevel(params.level, 'subtle');
      const a = level === 'strong' ? 0.34 : 0.22;
      const [r, g, b] =
        rawTone === 'cold_blue' || rawTone === 'blue'
          ? [0.1, 0.26, 0.56]
          : rawTone === 'warm_sepia' || rawTone === 'warm' || rawTone === 'sepia'
            ? [0.68, 0.46, 0.2]
            : [0.95, 0.16, 0.16];
      return {
        postOps: [{ op: 'screen.blocker', r, g, b, a, durationMs, block: false }],
        stateHints: { tint: true },
      };
    },
  },
  {
    id: 'env.light_ray',
    category: 'env',
    summary:
      '圣光/室内斜射日光/聚光灯氛围层（style: sunlight_l|sunlight_r|gold|spot；on: false 关闭）',
    expand(params) {
      const on = pickBool(params.on, true);
      if (!on) {
        return {
          postOps: [{ op: 'stage.bgEffect', name: null }],
          stateHints: { bgEffect: false },
        };
      }
      const rawStyle =
        typeof params.style === 'string' ? params.style.trim().toLowerCase() : 'sunlight_l';
      const name =
        rawStyle === 'sunlight_r' || rawStyle === 'right'
          ? 'avg_sunlight_r'
          : rawStyle === 'gold' || rawStyle === 'golden'
            ? 'avg_golden_ray'
            : rawStyle === 'spot' || rawStyle === 'spotlight'
              ? 'avg_spotlight'
              : 'avg_sunlight_l';
      return {
        postOps: [{ op: 'stage.bgEffect', name, layer: 1 }],
        stateHints: { bgEffect: true },
      };
    },
  },
];

/**
 * 语义化预设注册表（10 大语义族、52 个标准语义预设，覆盖全官剧 98.56% VN 演出指令）。
 * 保持纯函数与确定性，任何预设均可透明审计其展开出的标准 `StageOp[]`。
 */
export const STAGING_PRESET_REGISTRY: ReadonlyMap<string, StagingPresetEntry> = new Map(
  PRESET_ENTRIES.map((entry) => [entry.id, entry]),
);

export interface ResolvedPresetItem {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly entry: StagingPresetEntry | null;
}

export function resolveStagingPreset(raw: unknown): ResolvedPresetItem | null {
  if (typeof raw === 'string') {
    const id = raw.trim();
    if (id.length === 0) return null;
    return { id, params: {}, entry: STAGING_PRESET_REGISTRY.get(id) ?? null };
  }
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const rawId =
      typeof rec.name === 'string' ? rec.name : typeof rec.id === 'string' ? rec.id : '';
    const id = rawId.trim();
    if (id.length === 0) return null;
    return { id, params: rec, entry: STAGING_PRESET_REGISTRY.get(id) ?? null };
  }
  return null;
}

/** 合并多个预设（支持 `preset` 单项或数组、`presets` 数组）的统一展开结果。 */
export function mergePresetExpansions(
  expansions: readonly StagingPresetExpansion[],
): StagingPresetExpansion {
  const preOps: StageOp[] = [];
  const postOps: StageOp[] = [];
  const enterModifiers: ActorEnterModifier[] = [];
  const exitModifiers: ActorExitModifier[] = [];
  let backgroundFadeMs: number | undefined;
  let stickerDefaults: OverlayTextDefaults | undefined;
  let subtitleDefaults: OverlayTextDefaults | undefined;
  let defaultSfx: string | undefined;
  const stateHints: {
    cameraEffect?: boolean;
    curtain?: boolean;
    cameraZoom?: boolean;
    focusout?: boolean;
    bgEffect?: boolean;
    interlude?: boolean;
    cutin?: boolean;
    tint?: boolean;
    rumble?: boolean;
    stickerCleared?: boolean;
    subtitleCleared?: boolean;
  } = {};

  for (const exp of expansions) {
    if (exp.preOps) preOps.push(...exp.preOps);
    if (exp.postOps) postOps.push(...exp.postOps);
    if (exp.enterModifiers) enterModifiers.push(...exp.enterModifiers);
    if (exp.exitModifiers) exitModifiers.push(...exp.exitModifiers);
    if (exp.backgroundFadeMs !== undefined) backgroundFadeMs = exp.backgroundFadeMs;
    if (exp.stickerDefaults !== undefined) stickerDefaults = exp.stickerDefaults;
    if (exp.subtitleDefaults !== undefined) subtitleDefaults = exp.subtitleDefaults;
    if (exp.defaultSfx !== undefined) defaultSfx = exp.defaultSfx;
    if (exp.stateHints) {
      if (exp.stateHints.cameraEffect !== undefined) {
        stateHints.cameraEffect = exp.stateHints.cameraEffect;
      }
      if (exp.stateHints.curtain !== undefined) stateHints.curtain = exp.stateHints.curtain;
      if (exp.stateHints.cameraZoom !== undefined) {
        stateHints.cameraZoom = exp.stateHints.cameraZoom;
      }
      if (exp.stateHints.focusout !== undefined) stateHints.focusout = exp.stateHints.focusout;
      if (exp.stateHints.bgEffect !== undefined) stateHints.bgEffect = exp.stateHints.bgEffect;
      if (exp.stateHints.interlude !== undefined) stateHints.interlude = exp.stateHints.interlude;
      if (exp.stateHints.cutin !== undefined) stateHints.cutin = exp.stateHints.cutin;
      if (exp.stateHints.tint !== undefined) stateHints.tint = exp.stateHints.tint;
      if (exp.stateHints.rumble !== undefined) stateHints.rumble = exp.stateHints.rumble;
      if (exp.stateHints.stickerCleared !== undefined) {
        stateHints.stickerCleared = exp.stateHints.stickerCleared;
      }
      if (exp.stateHints.subtitleCleared !== undefined) {
        stateHints.subtitleCleared = exp.stateHints.subtitleCleared;
      }
    }
  }

  // 同拍单层 screen.blocker 碰撞消解：若本拍既清色（a=0）又开启了新的持久暗幕/染色（a>0，如 env.tint(off) + monologue.dim_open），
  // 丢弃冗余的清色 blocker(a=0)，避免非阻塞清色动画把刚拉开的暗幕回弹冲亮。
  const hasOpeningBlocker =
    preOps.some((op) => op.op === 'screen.blocker' && op.a > 0) ||
    postOps.some((op) => op.op === 'screen.blocker' && op.a > 0);
  const cleanedPreOps = hasOpeningBlocker
    ? preOps.filter((op) => !(op.op === 'screen.blocker' && op.a === 0 && op.aFrom === undefined))
    : preOps;

  return {
    ...(cleanedPreOps.length > 0 ? { preOps: cleanedPreOps } : {}),
    ...(postOps.length > 0 ? { postOps } : {}),
    ...(backgroundFadeMs !== undefined ? { backgroundFadeMs } : {}),
    ...(enterModifiers.length > 0 ? { enterModifiers } : {}),
    ...(exitModifiers.length > 0 ? { exitModifiers } : {}),
    ...(stickerDefaults !== undefined ? { stickerDefaults } : {}),
    ...(subtitleDefaults !== undefined ? { subtitleDefaults } : {}),
    ...(defaultSfx !== undefined ? { defaultSfx } : {}),
    ...(Object.keys(stateHints).length > 0 ? { stateHints } : {}),
  };
}
