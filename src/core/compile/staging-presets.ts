/**
 * 旁路导演「语义化演出预设与默认时序层」（Phase 1 独立骨架）：
 * - 将所有默认动画时长、别名映射、切场清场边界与语义预设展开集中在此显性管理，
 *   不再散落在 `from-annotations.ts` 的校验与 IR 发射代码里；
 * - 严格仅作用于 AI 导演旁路编译路径（`annotations`），对官方解包 DSL（`from-dsl.ts`）零干预；
 * - Phase 2 将在此注册表上装填经演练台肉眼校准的完整语义预设族（切场/进退场/冲击/独白等）。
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
 * - 修复旧版遗漏：同步重置上一场景残留的相机滤镜（`camera.effect`）、镜头缩放（`camera.zoom`）与景深失焦（`camera.focusout`）。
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
      direction: 0,
      fillFrom: 0,
      fillTo: 0,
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

/** 显式化的 `stage.clear` 全清场指令生成（修复旧版漏发 curtain 撤回 op 与残留滤镜问题）。 */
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
      direction: 0,
      fillFrom: 0,
      fillTo: 0,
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

/** 语义化演出预设注册项契约（Phase 2 将在此集中挂载经演练台校准的全部语义预设）。 */
export interface StagingPresetExpansion {
  /** 在本拍主场景变更（切背景/入场）之前执行的 op（如藏框、黑幕渐入）。 */
  readonly preOps?: readonly StageOp[];
  /** 在本拍主场景变更之后、台词之前执行的 op（如黑幕渐出、震屏、闪白、停顿）。 */
  readonly postOps?: readonly StageOp[];
}

export interface StagingPresetEntry {
  readonly id: string;
  readonly category:
    | 'transition'
    | 'actor'
    | 'impact'
    | 'monologue'
    | 'camera'
    | 'atmosphere'
    | 'audio';
  readonly summary: string;
  readonly expand: (params: Readonly<Record<string, unknown>>) => StagingPresetExpansion;
}

/**
 * 语义化预设注册表（Phase 1 骨架，Phase 2 逐项经视觉校准后填充完整词表）。
 * 保持纯函数与确定性，任何预设均可透明审计其展开出的标准 `StageOp[]`。
 */
export const STAGING_PRESET_REGISTRY: ReadonlyMap<string, StagingPresetEntry> = new Map<
  string,
  StagingPresetEntry
>();

export function resolveStagingPreset(raw: unknown): {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly entry: StagingPresetEntry | null;
} | null {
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
