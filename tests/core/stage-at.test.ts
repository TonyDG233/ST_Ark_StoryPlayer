import { describe, expect, it } from 'vitest';
import type { StageOp } from '../../src/core/ir/schema';
import {
  applyCorrections,
  foldStage,
  INITIAL_STAGE_STATE,
  type StageState,
  stageAt,
} from '../../src/core/stage/stage-at';
import {
  makeActorState,
  makeStageCorrections,
  makeStageOps,
  makeStageState,
} from '../fixtures/synthetic/stage';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    const record = value as unknown as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      deepFreeze(record[key]);
    }
    Object.freeze(value);
  }
  return value;
}

describe('INITIAL_STAGE_STATE', () => {
  it('四个空槽位与零值初始态', () => {
    expect(INITIAL_STAGE_STATE).toEqual({
      background: null,
      image: null,
      actors: [null, null, null, null],
      camera: { zoom: 1, shake: null },
      screen: { fade: 'none', flash: 0, blocker: null },
      audio: { bgm: null, sfx: [] },
      lastText: null,
      dialogVisible: false,
    });
  });
});

describe('stageAt', () => {
  it('按 slice 折叠：0 只含第一条 op，NaN / 负数回到初始态', () => {
    const ops = makeStageOps();
    expect(stageAt(ops, 0).background).toBe('bg-a');
    expect(stageAt(ops, 0).actors).toEqual([null, null, null, null]);
    expect(stageAt(ops, -1)).toEqual(INITIAL_STAGE_STATE);
    expect(stageAt(ops, Number.NaN)).toEqual(INITIAL_STAGE_STATE);
  });

  it('逐 slice 折叠出预期角色 / 背景 / 台词', () => {
    const ops = makeStageOps();
    const afterEnter = stageAt(ops, 2);
    expect(afterEnter.actors[0]).toMatchObject({ slot: 0, portraitId: 'char-a', expr: 'normal' });
    expect(afterEnter.actors[1]).toMatchObject({ slot: 1, portraitId: 'char-b', expr: 'smile' });
    expect(afterEnter.actors[2]).toBeNull();

    expect(stageAt(ops, 3).lastText).toEqual({
      kind: 'say',
      speaker: '角色A',
      text: '占位对白。',
    });
  });

  it('actor.focus 设置 focused / dimmed，二次 focus 清空旧状态', () => {
    const ops = makeStageOps();
    const focused = stageAt(ops, 4);
    expect(focused.actors[0]).toMatchObject({ focused: true, dimmed: false });
    expect(focused.actors[1]).toMatchObject({ focused: false, dimmed: true });

    const refocused = stageAt(ops, 15);
    expect(refocused.actors[0]).toMatchObject({ focused: false, dimmed: false });
  });

  it('actor.exit 置空槽位；actor.pose 更新已有角色而不新建', () => {
    const ops = makeStageOps();
    expect(stageAt(ops, 10).actors[1]).toBeNull();
    expect(stageAt(ops, 13).actors[0]).toMatchObject({ portraitId: 'char-a', expr: 'smile' });

    const poseWithoutActor: StageOp = { op: 'actor.pose', slot: 3, expr: 'angry' };
    expect(stageAt([poseWithoutActor], 0).actors[3]).toBeNull();
  });

  it('镜头 / 屏幕 / 音频 / 旁白状态按语义写入', () => {
    const ops = makeStageOps();
    const state = stageAt(ops, 14);
    expect(state.camera.zoom).toBe(1.5);
    expect(state.camera.shake).toEqual({ amplitude: 20, durationMs: 200 });
    expect(state.screen.fade).toBe('out');
    expect(state.screen.flash).toBe(120);
    expect(state.audio.bgm).toBeNull();
    expect(state.audio.sfx).toEqual(['sfx-1']);
    expect(stageAt(ops, 11).lastText).toEqual({ kind: 'narrate', text: '占位旁白。' });
  });

  it('replay 全量与逐 slice 前缀一致', () => {
    const ops = makeStageOps();
    for (let slice = 0; slice < ops.length; slice += 1) {
      const incremental = stageAt(ops, slice);
      const prefixReplay = stageAt(ops.slice(0, slice + 1), Number.POSITIVE_INFINITY);
      expect(incremental).toEqual(prefixReplay);
    }
  });

  it('foldStage 等价 stageAt(ops, Infinity)', () => {
    const ops = makeStageOps();
    expect(foldStage(ops)).toEqual(stageAt(ops, Number.POSITIVE_INFINITY));
  });

  it('未知与非法 op 被忽略且保持状态', () => {
    const ops = makeStageOps();
    const base = stageAt(ops, 3);
    const polluted = stageAt(
      [
        ...ops.slice(0, 4),
        { op: 'actor.teleport', slot: 0 } as unknown as StageOp,
        { op: 'actor.enter', slot: 9, portraitId: 'char-x' } as unknown as StageOp,
      ],
      5,
    );
    expect(polluted).toEqual(base);
  });

  it('每次返回全新状态，修改结果不污染初始态或下一次调用', () => {
    const first = stageAt(makeStageOps(), 2);
    const actor = first.actors[0];
    expect(actor).toBeDefined();
    if (actor !== null && actor !== undefined) {
      actor.expr = 'mutated';
    }
    first.audio.sfx.push('leak');

    expect(INITIAL_STAGE_STATE.actors).toEqual([null, null, null, null]);
    expect(INITIAL_STAGE_STATE.audio.sfx).toEqual([]);
    expect(stageAt(makeStageOps(), 2).actors[0]).toMatchObject({ expr: 'normal' });
    expect(stageAt(makeStageOps(), 14).audio.sfx).toEqual(['sfx-1']);
  });
});

describe('applyCorrections', () => {
  it('按 slice 升序应用，同 slice 后者覆盖前者', () => {
    const base = makeStageState();
    const corrected = applyCorrections(base, makeStageCorrections());

    expect(corrected.background).toBe('bg-corrected-late');
    expect(corrected.audio.bgm).toBe('bgm-corrected');
    expect(corrected.actors[0]).toMatchObject({ expr: 'angry', dimmed: true, slot: 0 });
  });

  it('返回新对象且不修改入参（深冻结仍可运行）', () => {
    const base = deepFreeze(makeStageState());
    const corrections = deepFreeze(makeStageCorrections());
    const before = JSON.parse(JSON.stringify(base)) as StageState;

    const corrected = applyCorrections(base, corrections);

    expect(corrected).not.toBe(base);
    expect(corrected.actors).not.toBe(base.actors);
    expect(corrected.actors[0]).not.toBe(base.actors[0]);
    expect(corrected.camera).not.toBe(base.camera);
    expect(corrected.audio.sfx).not.toBe(base.audio.sfx);
    expect(base).toEqual(before);
  });

  it('actors 补丁支持置空、忽略非法槽位、不凭空创建角色', () => {
    const base = makeStageState();
    const corrected = applyCorrections(base, [
      {
        slice: 1,
        patch: {
          actors: {
            '2': null,
            '3': { expr: 'ghost' },
            '9': { expr: 'out-of-range' },
            bad: { expr: 'nan-key' },
          },
        },
      },
    ]);

    expect(corrected.actors[2]).toBeNull();
    expect(corrected.actors[3]).toBeNull();
    expect(corrected.actors[0]).toEqual(base.actors[0]);
  });

  it('空修正返回等价但非同一对象', () => {
    const base = makeStageState();
    const corrected = applyCorrections(base, []);
    expect(corrected).toEqual(base);
    expect(corrected).not.toBe(base);
  });

  it('背景与 BGM 均可修正为 null', () => {
    const corrected = applyCorrections(makeStageState(), [
      { slice: 0, patch: { background: null, bgm: null } },
    ]);
    expect(corrected.background).toBeNull();
    expect(corrected.audio.bgm).toBeNull();
    expect(corrected.actors[0]).toEqual(makeActorState({ slot: 0 }));
  });
});
