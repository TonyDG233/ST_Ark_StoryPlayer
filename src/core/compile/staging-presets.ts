/**
 * 旁路导演「语义化演出预设与默认时序层」（Phase 2 完整 7 族词表）：
 * - 将所有默认动画时长、别名映射、切场清场边界与语义预设展开集中在此显性管理，
 *   不再散落在 `from-annotations.ts` 的校验与 IR 发射代码里；
 * - 严格仅作用于 AI 导演旁路编译路径（`annotations`），对官方解包 DSL（`from-dsl.ts`）零干预；
 * - 全部预设仅向 AI 暴露语义档位（`speed` / `intensity` / `distance` / `dim` / `align` / `direction` / `level`），
 *   默认节奏对齐官方解包剧本实证中位数（`reference/analysis/dsl_preset_induction_report.md`）。
 */

import type { StageOp } from '../ir/schema';

/** 导演三人同屏（slot 0/1/2 全部在场）时左右外扩偏移量（px，1280×720 基准）。 */
export const DIRECTOR_THREE_ACTOR_SPREAD_X = 100;

/**
 * 显式集中管理的编译器默认时序表（毫秒）：
 * 仅当 AI 显式调用对应原语但省略时长时作为兜底；AI 显式传 0 或具体毫秒数时 100% 尊重 AI。
 */
export const STAGING_DEFAULT_TIMINGS = {
  /** 缺省 fade（黑/白幕）时长（避免旧版 0ms 瞬黑）。 */
  fadeMs: 400,
  /** 缺省 flash（闪白/闪红）时长。 */
  flashMs: 180,
  /** 缺省 blocker 遮罩渐变时长。 */
  blockerMs: 450,
  /** 缺省 curtain 黑边渐变时长。 */
  curtainFadeMs: 250,
  /** 缺省 cameraZoom 缩放时长。 */
  cameraZoomMs: 400,
  /** 缺省 cameraEffect 开启时长。 */
  cameraEffectMs: 300,
  /** 缺省 cameraEffect 清除时长。 */
  cameraEffectClearMs: 250,
  /** 缺省 camera.focusout 景深过渡时长。 */
  focusoutMs: 400,
  /** 缺省 bgTween 平移/缩放时长。 */
  bgTweenMs: 600,
  /** 缺省 bgmVolume 音量包络淡变时长。 */
  bgmVolumeFadeMs: 600,
  /** 缺省 actor.enter 淡入时长（温和渐变，显式传 0 可瞬现）。 */
  actorEnterFadeMs: 350,
  /** 缺省 actor.exit 淡出时长（温和渐隐，显式传 0 可瞬退）。 */
  actorExitFadeMs: 350,
  /** `stage.patch` 同地点背景微变（昼夜/机位）缺省叠化时长。 */
  patchBackgroundFadeMs: 350,
  /** 缺省 actor.action（move/jump/shake/zoom/动画 exit）时长。 */
  actorActionMs: 350,
  /** 缺省 pose 附带位移/缩放补间时长。 */
  actorPoseMoveMs: 300,
  /** 三人同屏自动左右外扩/收回的平滑位移时长。 */
  threeActorSpreadMs: 240,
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
  thunder: 'avg_lightning',
  lightning: 'avg_lightning',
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
}

/**
 * 显式化的 `stage.set` 硬切场清场策略：
 * - 自动清退未声明旧立绘、旧幕布、旧环境粒子、旧地点卡；
 * - 同步重置上一场景残留的相机滤镜（`camera.effect`）、镜头缩放（`camera.zoom`）与景深失焦（`camera.focusout`）。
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

  return {
    ops,
    exitedSlots,
    clearedCurtain,
    clearedBgEffect,
    clearedLocation,
    clearedCameraEffect,
    clearedCameraZoom,
    clearedFocusout,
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
  ops.push({ op: 'screen.fade', direction: 'out', durationMs: 0 });
  return ops;
}

export type SemanticSpeed = 'fast' | 'normal' | 'slow';
export type SemanticIntensity = 'light' | 'mid' | 'heavy';
export type SemanticDistance = 'small' | 'mid' | 'far';
export type SemanticDim = 'light' | 'mid' | 'black';
export type SemanticAlign = 'center' | 'left';
export type SemanticLevel = 'subtle' | 'strong';
export type SemanticAudioLevel = 'low' | 'mid';
export type ExplicitTransitionMode = 'black' | 'white' | 'crossfade' | 'cut' | 'none';

export interface ActorEnterModifier {
  readonly slot?: 0 | 1 | 2 | 3;
  readonly fadeMs?: number;
  readonly fromX?: number;
  readonly alphaFrom?: number;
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
  readonly stickerCleared?: boolean;
  readonly subtitleCleared?: boolean;
}

/** 语义化演出预设展开契约：纯数据，100% 可审计展开出的标准 `StageOp[]`。 */
export interface StagingPresetExpansion {
  /** 在本拍主场景变更（切背景/入场）之前执行的 op（如藏框、黑/白幕渐入、停 BGM）。 */
  readonly preOps?: readonly StageOp[];
  /** 在本拍主场景变更之后、台词之前执行的 op（如黑/白幕渐出、冲击震屏、走位、镜头推拉）。 */
  readonly postOps?: readonly StageOp[];
  /** 覆盖本拍背景渐显时长（如 `scene.crossfade` 或幕后 0ms 切图）。 */
  readonly backgroundFadeMs?: number;
  /** 本拍入场立绘的语义修饰（淡入/滑入）。 */
  readonly enterModifiers?: readonly ActorEnterModifier[];
  /** 本拍退场立绘的语义修饰（淡出/滑出）。 */
  readonly exitModifiers?: readonly ActorExitModifier[];
  /** 为本拍 `sticker` 注入语义排版默认参数（仅当 AI 未显式手写坐标时生效）。 */
  readonly stickerDefaults?: OverlayTextDefaults;
  /** 为本拍 `subtitle` 注入语义排版默认参数（仅当 AI 未显式手写坐标时生效）。 */
  readonly subtitleDefaults?: OverlayTextDefaults;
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
  | 'audio';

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
  // 1. 转场切场族（transition）— 对齐官剧实证中位数（normal: 2.0s out / 1.5s in）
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
        speed === 'fast' ? [400, 400] : speed === 'slow' ? [2200, 1800] : [1500, 1200];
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
      const fadeMs = speed === 'fast' ? 350 : speed === 'slow' ? 1500 : 800;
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
        speed === 'fast' ? [450, 450] : speed === 'slow' ? [2000, 1600] : [1500, 1200];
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
        speed === 'fast' ? [400, 400] : speed === 'slow' ? [1800, 1500] : [1200, 1200];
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
  // 2. 人物进退与持续走位族（actor）— 走位/放大保持偏移，需 actor.reset_pos 或 exit 回收
  // =========================================================================
  {
    id: 'actor.fade_enter',
    category: 'actor',
    summary: '控制本拍人物入场渐变节奏（fast 急现 / normal 平稳 / slow 压迫缓显）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 200 : speed === 'slow' ? 900 : 450;
      return {
        enterModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, alphaFrom: 0 }],
      };
    },
  },
  {
    id: 'actor.fade_exit',
    category: 'actor',
    summary: '控制本拍人物退场渐隐节奏（fast 疾退 / normal 平稳 / slow 缓缓消隐）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 200 : speed === 'slow' ? 900 : 450;
      return {
        exitModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs }],
      };
    },
  },
  {
    id: 'actor.slide_enter',
    category: 'actor',
    summary: '人物侧向走入/冲入舞台（带水平位移与淡入）',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 90 : dist === 'far' ? 260 : 170;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 2 ? 'right' : 'left');
      const fadeMs = speed === 'fast' ? 260 : speed === 'slow' ? 850 : 480;
      const fromX = dir === 'left' ? -px : px;
      return {
        enterModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, fromX, alphaFrom: 0 }],
      };
    },
  },
  {
    id: 'actor.slide_exit',
    category: 'actor',
    summary: '人物转身离开/侧向滑出舞台',
    expand(params) {
      const slot = pickSlot(params.slot);
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 100 : dist === 'far' ? 260 : 180;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 0 ? 'left' : 'right');
      const fadeMs = speed === 'fast' ? 260 : speed === 'slow' ? 850 : 480;
      const x = dir === 'left' ? -px : px;
      return {
        exitModifiers: [{ ...(slot === undefined ? {} : { slot }), fadeMs, direction: dir, x }],
      };
    },
  },
  {
    id: 'actor.step_closer',
    category: 'actor',
    summary: '人物持续逼近/走近（保持位移，后续可用 actor.reset_pos 归位）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 50 : dist === 'far' ? 180 : 100;
      const durationMs = speed === 'fast' ? 300 : speed === 'slow' ? 1000 : 600;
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
        scale = dist === 'small' ? 1.05 : dist === 'far' ? 1.15 : 1.1;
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
    summary: '人物后撤拉开距离（保持位移，后续可用 actor.reset_pos 归位）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const speed = pickSpeed(params.speed, 'normal');
      const dist = pickDistance(params.distance, 'mid');
      const px = dist === 'small' ? 50 : dist === 'far' ? 180 : 100;
      const durationMs = speed === 'fast' ? 280 : speed === 'slow' ? 950 : 550;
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
    summary: '单人立绘放大压迫/贴近（保持缩放，后续可用 actor.reset_pos 归位）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const scale = level === 'strong' ? 1.12 : 1.06;
      const durationMs = speed === 'fast' ? 280 : speed === 'slow' ? 900 : 550;
      return {
        postOps: [{ op: 'actor.action', slot, action: 'zoom', scale, durationMs }],
      };
    },
  },
  {
    id: 'actor.reset_pos',
    category: 'actor',
    summary: '将指定槽位人物平滑归位至默认坐标与 1.0 倍率',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 220 : speed === 'slow' ? 700 : 400;
      return {
        postOps: [{ op: 'actor.action', slot, action: 'move', x: 0, y: 0, scale: 1, durationMs }],
      };
    },
  },

  // =========================================================================
  // 3. 瞬时弹性反应族（react）— 100% 播完自动回正，无需 reset_pos
  // =========================================================================
  {
    id: 'actor.nod',
    category: 'react',
    summary: '轻顿/点头/小幅上弹（瞬时动作，自动回正）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const intensity = pickIntensity(params.intensity, 'mid');
      const [power, durationMs] =
        intensity === 'light' ? [8, 360] : intensity === 'heavy' ? [20, 520] : [13, 450];
      return {
        postOps: [{ op: 'actor.action', slot, action: 'jump', power, times: 1, durationMs }],
      };
    },
  },
  {
    id: 'actor.startle',
    category: 'react',
    summary: '惊跳/被吓到猛然一震（瞬时动作，自动回正）',
    expand(params) {
      const slot = pickSlot(params.slot) ?? 1;
      const intensity = pickIntensity(params.intensity, 'mid');
      const [power, durationMs] =
        intensity === 'light' ? [18, 260] : intensity === 'heavy' ? [40, 340] : [28, 300];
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
        intensity === 'light' ? [5, 20, 300] : intensity === 'heavy' ? [13, 50, 560] : [8, 35, 420];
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
      const dist = intensity === 'light' ? 60 : intensity === 'heavy' ? 165 : 110;
      const dir = pickHorizontalDir(params.direction) ?? (slot === 2 ? 'left' : 'right');
      const signedX = dir === 'left' ? -dist : dist;
      return {
        postOps: [
          { op: 'actor.action', slot, action: 'move', x: signedX, durationMs: 130, block: true },
          { op: 'actor.action', slot, action: 'move', x: 0, durationMs: 240, block: false },
        ],
      };
    },
  },

  // =========================================================================
  // 4. 冲击与战斗族（impact）— 官剧高频三/四元打击链（闪幕 + 震屏 + 前景粒子）
  // =========================================================================
  {
    id: 'impact.hit',
    category: 'impact',
    summary: '钝击/格挡/碰撞（白闪衰减 + 相机震屏 + 火花特效，建议同拍配打击 SFX）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs, vib] =
        intensity === 'light'
          ? [0.45, 220, 12, 320, 25]
          : intensity === 'heavy'
            ? [0.9, 360, 32, 650, 35]
            : [0.72, 280, 20, 480, 30];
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
      };
    },
  },
  {
    id: 'impact.slash',
    category: 'impact',
    summary: '利刃斩击/源石技艺撕裂（白闪 + 猩红斩击特效 + 震屏，建议配刀剑 SFX）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.5, 220, 14, 340]
          : intensity === 'heavy'
            ? [0.92, 360, 32, 620]
            : [0.76, 280, 22, 480];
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
      };
    },
  },
  {
    id: 'impact.explosion',
    category: 'impact',
    summary: '爆炸/轰塌/重炮冲击（强白光爆闪 + 爆炸粒子 + 重震屏，建议配爆炸 SFX）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [peakA, decayMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.85, 520, 22, 600]
          : intensity === 'heavy'
            ? [1.0, 900, 44, 1150]
            : [0.95, 680, 32, 850];
      return {
        postOps: [
          {
            op: 'screen.blocker',
            r: 1,
            g: 1,
            b: 1,
            a: peakA,
            durationMs: 80,
            block: true,
          },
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
      };
    },
  },
  {
    id: 'impact.thunder',
    category: 'impact',
    summary: '雷鸣电击/高压能量骤闪（冷白闪光 + 闪电特效 + 震屏）',
    expand(params) {
      const intensity = pickIntensity(params.intensity, 'mid');
      const [aFrom, flashMs, amp, shakeMs] =
        intensity === 'light'
          ? [0.65, 220, 14, 380]
          : intensity === 'heavy'
            ? [0.95, 360, 30, 680]
            : [0.85, 280, 22, 520];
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
          ? [0.48, 360, 12, 340]
          : intensity === 'heavy'
            ? [0.84, 650, 28, 620]
            : [0.68, 480, 20, 480];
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
  // 5. 独白与浮字族（monologue）— 官剧暗幕+多行 Sticker / 居中 Subtitle 范式
  // =========================================================================
  {
    id: 'monologue.dim_open',
    category: 'monologue',
    summary: '藏起对话框并压暗画面（为多行独白/书信/内心戏铺底）',
    expand(params) {
      const dim = pickDim(params.dim, 'mid');
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 300 : speed === 'slow' ? 1200 : 650;
      return {
        preOps: [
          { op: 'ui.dialog', visible: false, variant: 'normal' },
          {
            op: 'screen.blocker',
            r: 0,
            g: 0,
            b: 0,
            a: DIM_ALPHA[dim],
            durationMs,
            block: true,
          },
        ],
      };
    },
  },
  {
    id: 'monologue.dim_close',
    category: 'monologue',
    summary: '清空浮字并撤去独白暗幕，平滑回归正常对话',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 250 : speed === 'slow' ? 1000 : 550;
      return {
        postOps: [
          { op: 'text.stickerClear' },
          { op: 'text.subtitle', text: null },
          { op: 'screen.blocker', r: 0, g: 0, b: 0, a: 0, durationMs, block: true },
        ],
        stateHints: { stickerCleared: true, subtitleCleared: true },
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
          durationMs: 450,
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
          durationMs: 450,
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
  // 6. 镜头与氛围族（camera）— 电影宽屏条 / 推拉镜头 / 背景缓移 / 景深虚化
  // =========================================================================
  {
    id: 'camera.cinema_bars',
    category: 'camera',
    summary: '电影感上下遮幅黑条（on: true 开启 / on: false 收起）',
    expand(params) {
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 250 : speed === 'slow' ? 900 : 450;
      if (!on) {
        return {
          postOps: [{ op: 'screen.curtain', direction: -1, fadeMs }],
          stateHints: { curtain: false },
        };
      }
      const level = pickLevel(params.level, 'subtle');
      const fillTo = level === 'strong' ? 0.17 : 0.11;
      return {
        postOps: [
          {
            op: 'screen.curtain',
            direction: 0,
            fillFrom: 0,
            fillTo,
            alpha: 1,
            fadeMs,
            grad: true,
          },
          {
            op: 'screen.curtain',
            direction: 4,
            fillFrom: 0,
            fillTo,
            alpha: 1,
            fadeMs,
            grad: true,
          },
        ],
        stateHints: { curtain: true },
      };
    },
  },
  {
    id: 'camera.zoom_in',
    category: 'camera',
    summary: '镜头缓慢推近特写（强化压迫感或关键瞬间，可用 camera.zoom_reset 还原）',
    expand(params) {
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const scale = level === 'strong' ? 1.18 : 1.08;
      const durationMs = speed === 'fast' ? 300 : speed === 'slow' ? 1200 : 650;
      return {
        postOps: [{ op: 'camera.zoom', scale, durationMs }],
        stateHints: { cameraZoom: true },
      };
    },
  },
  {
    id: 'camera.zoom_reset',
    category: 'camera',
    summary: '镜头平滑退回 1.0 基准焦距',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 250 : speed === 'slow' ? 1000 : 500;
      return {
        postOps: [{ op: 'camera.zoom', scale: 1, durationMs }],
        stateHints: { cameraZoom: false },
      };
    },
  },
  {
    id: 'camera.bg_pan',
    category: 'camera',
    summary: '背景微幅横移/纵移运镜（自动预留缩放安全边，零黑边露馅）',
    expand(params) {
      const direction = pickPanDir(params.direction, 'right');
      const level = pickLevel(params.level, 'subtle');
      const speed = pickSpeed(params.speed, 'normal');
      const scale = level === 'strong' ? 1.2 : 1.12;
      const offset = level === 'strong' ? 60 : 32;
      const durationMs = speed === 'fast' ? 800 : speed === 'slow' ? 3200 : 1800;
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
    summary: '背景景深虚化（突出前景人物或眩晕迷离感；on: false 恢复清晰）',
    expand(params) {
      const on = pickBool(params.on, true);
      const speed = pickSpeed(params.speed, 'normal');
      const durationMs = speed === 'fast' ? 300 : speed === 'slow' ? 1200 : 650;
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

  // =========================================================================
  // 7. 音频包络族（audio）— 压低垫乐 / 恢复音量 / 停乐留白
  // =========================================================================
  {
    id: 'audio.bgm_dip',
    category: 'audio',
    summary: '柔缓压低 BGM 音量（为低语、独白、重大揭秘让出声场空间）',
    expand(params) {
      const level = pickAudioLevel(params.level, 'mid');
      const speed = pickSpeed(params.speed, 'normal');
      const volume = level === 'low' ? 0.2 : 0.45;
      const fadeMs = speed === 'fast' ? 400 : speed === 'slow' ? 1600 : 900;
      return {
        postOps: [{ op: 'audio.bgmVolume', volume, fadeMs }],
      };
    },
  },
  {
    id: 'audio.bgm_restore',
    category: 'audio',
    summary: '将 BGM 音量平滑恢复至 1.0 正常电平',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const fadeMs = speed === 'fast' ? 400 : speed === 'slow' ? 1500 : 900;
      return {
        postOps: [{ op: 'audio.bgmVolume', volume: 1.0, fadeMs }],
      };
    },
  },
  {
    id: 'audio.bgm_stop_wait',
    category: 'audio',
    summary: '淡出停乐并留白片刻（用于气氛骤冷、反转沉默或切换新 BGM 前的呼吸停顿）',
    expand(params) {
      const speed = pickSpeed(params.speed, 'normal');
      const [stopMs, waitMs] =
        speed === 'fast' ? [600, 250] : speed === 'slow' ? [2200, 700] : [1500, 450];
      return {
        preOps: [
          { op: 'audio.stopBgm', fadeMs: stopMs },
          { op: 'ctrl.delay', ms: waitMs },
        ],
      };
    },
  },
];

/**
 * 语义化预设注册表（7 大语义族、35 个标准语义预设）。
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
  const stateHints: {
    cameraEffect?: boolean;
    curtain?: boolean;
    cameraZoom?: boolean;
    focusout?: boolean;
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
    if (exp.stateHints) {
      if (exp.stateHints.cameraEffect !== undefined) {
        stateHints.cameraEffect = exp.stateHints.cameraEffect;
      }
      if (exp.stateHints.curtain !== undefined) {
        stateHints.curtain = exp.stateHints.curtain;
      }
      if (exp.stateHints.cameraZoom !== undefined) {
        stateHints.cameraZoom = exp.stateHints.cameraZoom;
      }
      if (exp.stateHints.focusout !== undefined) {
        stateHints.focusout = exp.stateHints.focusout;
      }
      if (exp.stateHints.stickerCleared !== undefined) {
        stateHints.stickerCleared = exp.stateHints.stickerCleared;
      }
      if (exp.stateHints.subtitleCleared !== undefined) {
        stateHints.subtitleCleared = exp.stateHints.subtitleCleared;
      }
    }
  }

  return {
    ...(preOps.length > 0 ? { preOps } : {}),
    ...(postOps.length > 0 ? { postOps } : {}),
    ...(backgroundFadeMs !== undefined ? { backgroundFadeMs } : {}),
    ...(enterModifiers.length > 0 ? { enterModifiers } : {}),
    ...(exitModifiers.length > 0 ? { exitModifiers } : {}),
    ...(stickerDefaults !== undefined ? { stickerDefaults } : {}),
    ...(subtitleDefaults !== undefined ? { subtitleDefaults } : {}),
    ...(Object.keys(stateHints).length > 0 ? { stateHints } : {}),
  };
}
