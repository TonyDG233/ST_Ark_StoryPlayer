/**
 * 合成舞台夹具：仅用于测试，全部为占位 id / 占位文本，不含任何官方剧情或素材。
 * 纯函数、无 IO、无随机，保证每次生成逐字段一致。
 */

import type { StageOp } from '../../../src/core/ir/schema';
import type {
  ActorState,
  StageCorrectionPatch,
  StageState,
} from '../../../src/core/stage/stage-at';

/** 单个角色的合成状态。 */
export function makeActorState(overrides: Partial<ActorState> = {}): ActorState {
  return {
    slot: 0,
    portraitId: 'char-a',
    expr: 'normal',
    x: 512,
    y: 768,
    scale: 1,
    focused: false,
    dimmed: false,
    ...overrides,
  };
}

/** 含背景、两个角色、镜头、屏幕、音频与台词的合成状态。 */
export function makeStageState(): StageState {
  return {
    background: 'bg-a',
    image: null,
    actors: [
      makeActorState({ slot: 0 }),
      null,
      makeActorState({ slot: 2, portraitId: 'char-c', focused: true }),
      null,
    ],
    camera: { zoom: 1.25, shake: { amplitude: 10, durationMs: 100 } },
    screen: { fade: 'out', flash: 0, blocker: null },
    audio: { bgm: 'bgm-a', sfx: ['sfx-a'] },
    lastText: { kind: 'say', speaker: '角色A', text: '占位对白。' },
    dialogVisible: true,
  };
}

/**
 * 固定顺序的舞台 op 序列：数组下标即 slice。
 * 覆盖背景、进出场、focus/dim、镜头、屏幕、音频、文本与二次背景切换。
 */
export function makeStageOps(): StageOp[] {
  return [
    { op: 'stage.background', id: 'bg-a', fadeMs: 200 },
    { op: 'actor.enter', slot: 0, portraitId: 'char-a', expr: 'normal', x: 512, y: 768, scale: 1 },
    { op: 'actor.enter', slot: 1, portraitId: 'char-b', expr: 'smile' },
    { op: 'text.say', speaker: '角色A', text: '占位对白。', expr: 'normal' },
    { op: 'actor.focus', slots: [0], dimOthers: true },
    { op: 'screen.fade', direction: 'out', color: '#000000', durationMs: 250 },
    { op: 'camera.zoom', scale: 1.5, durationMs: 400 },
    { op: 'camera.shake', amplitude: 20, durationMs: 200 },
    { op: 'audio.bgm', key: 'bgm-a', fadeMs: 500 },
    { op: 'audio.sfx', key: 'sfx-1' },
    { op: 'actor.exit', slot: 1, fadeMs: 200 },
    { op: 'text.narrate', text: '占位旁白。' },
    { op: 'screen.flash', color: '#ffffff', durationMs: 120 },
    { op: 'actor.pose', slot: 0, expr: 'smile' },
    { op: 'audio.stopBgm', fadeMs: 300 },
    { op: 'actor.focus', slots: [1] },
    { op: 'stage.background', id: 'bg-b', fadeMs: 200 },
  ];
}

/** 修正补丁：故意乱序 + 同 slice 重复，用于验证排序与后者覆盖。 */
export function makeStageCorrections(): StageCorrectionPatch[] {
  return [
    {
      slice: 12,
      patch: {
        background: 'bg-corrected-early',
        bgm: 'bgm-corrected',
        actors: { '0': { expr: 'angry', dimmed: true } },
      },
    },
    { slice: 4, patch: { background: 'bg-earliest' } },
    { slice: 12, patch: { background: 'bg-corrected-late' } },
  ];
}
