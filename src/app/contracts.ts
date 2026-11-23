/**
 * 组合根契约（ADR-001）。
 *
 * 本层只负责会话装配、状态机与生命周期编排：
 * - 不承载可测纯逻辑（纯逻辑放 `src/core/`）。
 * - 不直接读写宿主状态，所有宿主访问必须经由注入的依赖 / adapters。
 */

import type { AnnotationStore } from '../core/persist/contracts';

export type PlayerSessionState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

/** 只读消息快照：`messageId` 为宿主消息下标，不携带宿主对象引用。 */
export interface SessionMessage {
  readonly messageId: number;
  readonly text: string;
  readonly swipeId?: number;
}

export interface SessionWorldbookEntry {
  readonly uid: number | null;
  readonly keys: readonly string[];
  readonly content: string;
  readonly enabled: boolean;
}

export interface SessionWorldbookSnapshot {
  readonly name: string;
  readonly entries: readonly SessionWorldbookEntry[];
}

/** 逻辑资源 id → 可访问 URL；解析失败返回 null，由调用方走分级占位。 */
export interface SessionAssetResolver {
  resolve(logicalId: string): Promise<string | null>;
}

export interface SessionClock {
  now(): number;
}

/** 会话依赖注入：全部为函数/接口类型，不 import 任何 adapters 实现。 */
export interface SessionDeps {
  readonly readMessages: () => Promise<readonly SessionMessage[]>;
  readonly readWorldbookSnapshot: (name?: string) => Promise<SessionWorldbookSnapshot | null>;
  readonly annotationStore: AnnotationStore;
  readonly assetResolver: SessionAssetResolver;
  readonly clock: SessionClock;
}

export interface PlayerSession {
  start(): Promise<void>;
  stop(): Promise<void>;
  pause(): void;
  resume(): void;
  jumpTo(slice: number): Promise<void>;
  dispose(): Promise<void>;
  getState(): PlayerSessionState;
}
