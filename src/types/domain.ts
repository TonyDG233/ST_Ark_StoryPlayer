/**
 * 本项目 Phase 1 领域类型占位。
 * 仅类型与常量，不包含任何业务实现；后续阶段（剧情播放器）在此扩展。
 */

/** 分级回退等级：完整 → 部分 → 静态 → 无。 */
export type FallbackLevel = 'full' | 'partial' | 'static' | 'none';

/** 舞台运行时状态：由旁路标注确定性推导，不直接写入酒馆消息。 */
export interface StoryStageState {
  readonly slice: number;
  readonly sceneId: string | null;
  readonly speakerId: string | null;
  readonly text: string;
  readonly assets: Readonly<Record<string, string>>;
}

/** 标注操作白名单（包含舞台控制与 Batch 2 导演记事板控制帧）。 */
export const SLICE_OPS = [
  'stage.set',
  'stage.patch',
  'stage.clear',
  'meta.set',
  'director.scratchpad',
] as const;

/** 标注操作白名单（由 SLICE_OPS 派生，便于运行时校验）。 */
export type SliceOp = (typeof SLICE_OPS)[number];

/** 单条切片标注：由消息文本中的旁路标注行解析得到。 */
export interface SliceAnnotation {
  /** JSONL 协议版本；当前仅 1，缺省视为兼容旧行。 */
  readonly v?: 1;
  readonly slice: number;
  readonly op: SliceOp;
  readonly target?: string;
  readonly payload: Record<string, unknown>;
}

/** 播放器根容器 id：UI 与测试共用的唯一约定。 */
export const ARK_PLAYER_ROOT_ID = 'ark-story-player-root';
