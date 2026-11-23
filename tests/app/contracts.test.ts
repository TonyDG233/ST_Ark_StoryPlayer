import { describe, expect, it, vi } from 'vitest';
import type { PlayerSession, PlayerSessionState, SessionDeps } from '../../src/app/contracts';
import type { AnnotationStore } from '../../src/core/persist/contracts';

const PLAYER_STATES: readonly PlayerSessionState[] = [
  'idle',
  'loading',
  'playing',
  'paused',
  'ended',
  'error',
];

const fakeStore: AnnotationStore = {
  getRecord: async () => null,
  putRecord: async () => undefined,
  deleteRecord: async () => undefined,
  listKeys: async () => [],
  getDraft: async () => null,
  putDraft: async () => undefined,
  deleteDraft: async () => undefined,
  listCorrections: async () => [],
  putCorrection: async () => undefined,
  deleteCorrection: async () => undefined,
  exportAll: async () => ({
    schemaVersion: 1,
    exportedAt: '2026-11-23T00:00:00Z',
    records: [],
    drafts: [],
    corrections: [],
  }),
  importAll: async () => undefined,
  clearChat: async () => undefined,
  clearAll: async () => undefined,
};

/** 最小会话假实现：`start` 必须真实使用注入的 `readMessages` 与 `clock`。 */
function makeSession(deps: SessionDeps): PlayerSession {
  let state: PlayerSessionState = 'idle';
  return {
    start: async () => {
      state = 'loading';
      const messages = await deps.readMessages();
      const now = deps.clock.now();
      state = messages.length > 0 && now >= 0 ? 'playing' : 'ended';
    },
    stop: async () => {
      state = 'ended';
    },
    pause: () => {
      state = 'paused';
    },
    resume: () => {
      state = 'playing';
    },
    jumpTo: async () => {
      state = 'playing';
    },
    dispose: async () => {
      state = 'idle';
    },
    getState: () => state,
  };
}

describe('SessionDeps 组合根契约', () => {
  it('fake deps 可构造且全部依赖为函数/接口', async () => {
    const deps: SessionDeps = {
      readMessages: async () => [{ messageId: 0, text: '占位消息' }],
      readWorldbookSnapshot: async () => ({ name: '占位世界书', entries: [] }),
      annotationStore: fakeStore,
      assetResolver: { resolve: async () => null },
      clock: { now: () => 0 },
    };

    const messages = await deps.readMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe('占位消息');
    expect(typeof deps.assetResolver.resolve).toBe('function');
    expect(deps.clock.now()).toBe(0);
  });

  it('session 启动真实调用注入的 readMessages 与 clock 各一次', async () => {
    const readMessages = vi.fn(async () => [{ messageId: 0, text: '占位消息' }]);
    const now = vi.fn(() => 0);
    const deps: SessionDeps = {
      readMessages,
      readWorldbookSnapshot: vi.fn(async () => null),
      annotationStore: fakeStore,
      assetResolver: { resolve: vi.fn(async () => null) },
      clock: { now },
    };

    const session = makeSession(deps);
    expect(PLAYER_STATES).toContain(session.getState());

    await session.start();

    expect(readMessages).toHaveBeenCalledTimes(1);
    expect(now).toHaveBeenCalledTimes(1);
    expect(PLAYER_STATES).toContain(session.getState());
    expect(session.getState()).toBe('playing');
  });
});

describe('PlayerSessionState', () => {
  it('状态枚举值集合稳定', () => {
    const states: Record<PlayerSessionState, true> = {
      idle: true,
      loading: true,
      playing: true,
      paused: true,
      ended: true,
      error: true,
    };

    expect(Object.keys(states).sort()).toEqual([...PLAYER_STATES].sort());
  });
});
