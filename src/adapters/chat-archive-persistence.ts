/**
 * 聊天级文件存储与混编导入/导出契约（预留接口，当前仅落契约与 IndexedDB 默认实现，暂不做导入 UI）：
 * - 定义将「酒馆聊天快照 + 已渲染楼层 JSONL + 导演记事板 + Agent 上下文」混编为单一 `ArkChatBundle`；
 * - 提供可插拔 `ChatArchiveStorageBackend` 接口：
 *   - 默认实现挂载现有 IndexedDB v2 缓存；
 *   - 明确预留未来对接 SillyTavern `/api/files` 硬盘真源与从插件入口导入混编聊天文件的扩展点（ADR-004 R1）。
 */

import type { CompactIndexMode } from '../core/director/compact-index';
import type { FloorDirectorCache, FloorDirectorCacheEntry } from './director-cache';
import type { FloorMessageSnapshot } from './st-host';

export const ARK_CHAT_BUNDLE_SCHEMA_VERSION = 1;

export interface ArkChatBundleMeta {
  readonly chatIdentity: string;
  readonly characterName?: string;
  readonly userName?: string;
  readonly title?: string;
  readonly messageCount: number;
  readonly renderedFloorCount: number;
}

export interface ArkChatAgentContextSummary {
  readonly latestScratchpad: string | null;
  readonly indexMode?: CompactIndexMode;
  readonly lastModel?: string;
}

/** 单聊混编归档包：聊天消息快照 + 全部已渲染楼层 JSONL + 记事板 + Agent 上下文。 */
export interface ArkChatBundle {
  readonly schemaVersion: typeof ARK_CHAT_BUNDLE_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly meta: ArkChatBundleMeta;
  readonly messages: readonly FloorMessageSnapshot[];
  readonly renderedFloors: readonly FloorDirectorCacheEntry[];
  readonly agentContext: ArkChatAgentContextSummary;
}

export interface ChatArchiveSummary {
  readonly chatIdentity: string;
  readonly renderedFloorCount: number;
  readonly updatedAt: string;
}

/** 可插拔聊天混编归档存储后端（默认 IndexedDB；未来可挂载酒馆 `/api/files` COW 写入后端）。 */
export interface ChatArchiveStorageBackend {
  readonly kind: 'indexeddb' | 'tavern-files';
  saveBundle(bundle: ArkChatBundle): Promise<void>;
  loadBundle(
    chatIdentity: string,
    liveMessages?: readonly FloorMessageSnapshot[],
  ): Promise<ArkChatBundle | null>;
  listBundles(): Promise<readonly ChatArchiveSummary[]>;
  deleteBundle(chatIdentity: string): Promise<number>;
  exportBundleJson(bundle: ArkChatBundle): string;
  importBundleJson(rawJson: string): Promise<ArkChatBundle>;
}

/** 预留给未来对接 SillyTavern `/api/files` 文件写入接口与插件入口导入的配置钩子。 */
export interface TavernFileArchiveAdapterHooks {
  readonly uploadFile?: (filename: string, base64Content: string) => Promise<void>;
  readonly downloadFile?: (filename: string) => Promise<string | null>;
}

export function isValidArkChatBundle(raw: unknown): raw is ArkChatBundle {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  const meta = obj.meta as Record<string, unknown> | undefined;
  return (
    obj.schemaVersion === ARK_CHAT_BUNDLE_SCHEMA_VERSION &&
    typeof obj.exportedAt === 'string' &&
    meta !== undefined &&
    typeof meta === 'object' &&
    typeof meta.chatIdentity === 'string' &&
    Array.isArray(obj.messages) &&
    Array.isArray(obj.renderedFloors)
  );
}

export function buildArkChatBundle(options: {
  readonly chatIdentity: string;
  readonly messages: readonly FloorMessageSnapshot[];
  readonly renderedFloors: readonly FloorDirectorCacheEntry[];
  readonly characterName?: string;
  readonly userName?: string;
  readonly title?: string;
  readonly indexMode?: CompactIndexMode;
  readonly lastModel?: string;
}): ArkChatBundle {
  const sortedFloors = [...options.renderedFloors].sort((a, b) => a.mesId - b.mesId);
  let latestScratchpad: string | null = null;
  for (let i = sortedFloors.length - 1; i >= 0; i -= 1) {
    const note = sortedFloors[i]?.directorScratchpad;
    if (typeof note === 'string' && note.trim().length > 0) {
      latestScratchpad = note.trim();
      break;
    }
  }

  return {
    schemaVersion: ARK_CHAT_BUNDLE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    meta: {
      chatIdentity: options.chatIdentity,
      ...(options.characterName === undefined ? {} : { characterName: options.characterName }),
      ...(options.userName === undefined ? {} : { userName: options.userName }),
      ...(options.title === undefined ? {} : { title: options.title }),
      messageCount: options.messages.length,
      renderedFloorCount: sortedFloors.length,
    },
    messages: [...options.messages],
    renderedFloors: sortedFloors,
    agentContext: {
      latestScratchpad,
      ...(options.indexMode === undefined ? {} : { indexMode: options.indexMode }),
      ...(options.lastModel === undefined ? {} : { lastModel: options.lastModel }),
    },
  };
}

/** 基于现有 IndexedDB v2 导演缓存的默认聊天混编存储后端。 */
export function createIndexedDbChatArchiveBackend(
  cache: FloorDirectorCache,
): ChatArchiveStorageBackend {
  return {
    kind: 'indexeddb',
    async saveBundle(bundle) {
      for (const floor of bundle.renderedFloors) {
        await cache.put(floor, bundle.meta.chatIdentity);
      }
    },
    async loadBundle(chatIdentity, liveMessages = []) {
      const renderedFloors = await cache.listByChat(chatIdentity);
      if (renderedFloors.length === 0 && liveMessages.length === 0) {
        return null;
      }
      return buildArkChatBundle({
        chatIdentity,
        messages: liveMessages,
        renderedFloors,
      });
    },
    async listBundles() {
      // 轻量占位：具体全库索引枚举待接入独立归档表或酒馆文件列表时扩展
      return [];
    },
    async deleteBundle(chatIdentity) {
      return cache.clearChat(chatIdentity);
    },
    exportBundleJson(bundle) {
      return JSON.stringify(bundle, null, 2);
    },
    async importBundleJson(rawJson) {
      const parsed: unknown = JSON.parse(rawJson);
      if (!isValidArkChatBundle(parsed)) {
        throw new Error('非法的 ArkChatBundle 混编归档格式');
      }
      await this.saveBundle(parsed);
      return parsed;
    },
  };
}
