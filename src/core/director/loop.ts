/**
 * 导演层工具循环状态机：不调用模型、不发请求、不抛异常。
 * 语义约定：
 * - `idle` 收到线索后进入 `planning`（turn 计数的是模型响应轮次，从 0 起）。
 * - `planning` 收到响应：有 tool_calls 且未到上限 → `tool_calls`，否则 `final`。
 * - `tool_calls` 执行结束 → `observe`；`observe` 未到上限回到 `planning`。
 * - 第 `MAX_TOOL_TURNS` 轮起不再允许工具调用。
 */

import { MAX_TOOL_TURNS } from './types';

export { MAX_TOOL_TURNS };

export type DirectorPhase = 'idle' | 'planning' | 'tool_calls' | 'observe' | 'final';

export interface DirectorLoopState {
  phase: DirectorPhase;
  turn: number;
  toolCalls: number;
  failures: number;
  repairAttempts: number;
}

export const INITIAL_DIRECTOR_STATE: DirectorLoopState = {
  phase: 'idle',
  turn: 0,
  toolCalls: 0,
  failures: 0,
  repairAttempts: 0,
};

export function nextAfterModel(state: DirectorLoopState, hasToolCalls: boolean): DirectorLoopState {
  switch (state.phase) {
    case 'final':
      return state;
    case 'idle':
      return { ...state, phase: 'planning' };
    case 'observe': {
      const repairAttempts = shouldRequestRepair(state)
        ? state.repairAttempts + 1
        : state.repairAttempts;
      const phase: DirectorPhase = state.turn >= MAX_TOOL_TURNS ? 'final' : 'planning';
      return { ...state, phase, repairAttempts };
    }
    case 'planning': {
      const turn = state.turn + 1;
      const phase: DirectorPhase = hasToolCalls && turn < MAX_TOOL_TURNS ? 'tool_calls' : 'final';
      return { ...state, phase, turn };
    }
    default:
      return state;
  }
}

export function nextAfterTools(
  state: DirectorLoopState,
  okCount: number,
  failCount: number,
): DirectorLoopState {
  if (state.phase !== 'tool_calls') {
    return state;
  }
  const ok = Number.isFinite(okCount) ? Math.max(0, Math.trunc(okCount)) : 0;
  const failed = Number.isFinite(failCount) ? Math.max(0, Math.trunc(failCount)) : 0;
  return {
    ...state,
    phase: 'observe',
    toolCalls: state.toolCalls + ok + failed,
    failures: state.failures + failed,
  };
}

export function shouldRequestRepair(state: DirectorLoopState): boolean {
  return state.phase === 'observe' && state.failures > 0 && state.repairAttempts < 1;
}

export function isExhausted(state: DirectorLoopState): boolean {
  return state.phase === 'final' || (state.phase === 'observe' && state.turn >= MAX_TOOL_TURNS);
}
