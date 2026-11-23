import { describe, expect, it } from 'vitest';
import {
  type DirectorLoopState,
  INITIAL_DIRECTOR_STATE,
  isExhausted,
  MAX_TOOL_TURNS,
  nextAfterModel,
  nextAfterTools,
  shouldRequestRepair,
} from '../../src/core/director/loop';

function state(overrides: Partial<DirectorLoopState>): DirectorLoopState {
  return { ...INITIAL_DIRECTOR_STATE, ...overrides };
}

describe('DirectorLoop 状态机', () => {
  it('idle → planning，turn 从 0 起算', () => {
    const next = nextAfterModel(INITIAL_DIRECTOR_STATE, false);
    expect(next).toEqual({
      phase: 'planning',
      turn: 0,
      toolCalls: 0,
      failures: 0,
      repairAttempts: 0,
    });
  });

  it('planning 有 tool_calls → tool_calls（turn+1），工具结束 → observe', () => {
    const planning = nextAfterModel(INITIAL_DIRECTOR_STATE, true);
    const called = nextAfterModel(planning, true);
    expect(called).toEqual({
      phase: 'tool_calls',
      turn: 1,
      toolCalls: 0,
      failures: 0,
      repairAttempts: 0,
    });

    const observed = nextAfterTools(called, 2, 1);
    expect(observed).toEqual({
      phase: 'observe',
      turn: 1,
      toolCalls: 3,
      failures: 1,
      repairAttempts: 0,
    });
  });

  it('observe 在未达上限时回到 planning，两轮后进入 final', () => {
    const observe = state({ phase: 'observe', turn: 1 });
    const planning = nextAfterModel(observe, false);
    expect(planning.phase).toBe('planning');
    expect(planning.turn).toBe(1);

    const final = nextAfterModel(planning, true);
    expect(final.phase).toBe('final');
    expect(final.turn).toBe(MAX_TOOL_TURNS);

    const exhausted = nextAfterModel(state({ phase: 'observe', turn: MAX_TOOL_TURNS }), true);
    expect(exhausted.phase).toBe('final');
  });

  it('第二轮响应不再允许 tool_calls，直接 final', () => {
    const secondRound = state({ phase: 'planning', turn: 1 });
    expect(nextAfterModel(secondRound, true).phase).toBe('final');
    expect(nextAfterModel(secondRound, false).phase).toBe('final');
  });

  it('final 粘滞：两个转移函数都保持 final', () => {
    const final = state({ phase: 'final', turn: 2, failures: 3 });
    expect(nextAfterModel(final, true)).toBe(final);
    expect(nextAfterTools(final, 1, 1)).toBe(final);
  });

  it('repair 提示仅在 observe 且有失败、且未用过时请求一次，最多 1 次', () => {
    const failed = state({ phase: 'observe', failures: 1, repairAttempts: 0 });
    expect(shouldRequestRepair(failed)).toBe(true);

    const repaired = nextAfterModel(failed, false);
    expect(repaired.phase).toBe('planning');
    expect(repaired.repairAttempts).toBe(1);
    expect(shouldRequestRepair(repaired)).toBe(false);

    const failedAgain = state({ phase: 'observe', failures: 2, repairAttempts: 1 });
    expect(shouldRequestRepair(failedAgain)).toBe(false);
    expect(nextAfterModel(failedAgain, false).repairAttempts).toBe(1);
  });

  it('无失败或非 observe 阶段不请求 repair', () => {
    expect(shouldRequestRepair(state({ phase: 'observe', failures: 0 }))).toBe(false);
    expect(shouldRequestRepair(state({ phase: 'planning', failures: 1 }))).toBe(false);
    expect(shouldRequestRepair(state({ phase: 'final', failures: 1 }))).toBe(false);
  });

  it('isExhausted：final 或 observe 达上限为真，其余为假', () => {
    expect(isExhausted(INITIAL_DIRECTOR_STATE)).toBe(false);
    expect(isExhausted(state({ phase: 'planning', turn: 1 }))).toBe(false);
    expect(isExhausted(state({ phase: 'observe', turn: MAX_TOOL_TURNS }))).toBe(true);
    expect(isExhausted(state({ phase: 'final' }))).toBe(true);
  });

  it('非 tool_calls 阶段调用 nextAfterTools 不抛错且状态不变', () => {
    const planning = state({ phase: 'planning', turn: 1 });
    expect(nextAfterTools(planning, -2, -1)).toBe(planning);
  });

  it('nextAfterTools 忽略负数计数，保持确定性', () => {
    const called = state({ phase: 'tool_calls', turn: 1 });
    const first = nextAfterTools(called, -3, -2);
    expect(first.toolCalls).toBe(0);
    expect(first.failures).toBe(0);
    expect(nextAfterTools(called, -3, -2)).toEqual(first);
  });
});
