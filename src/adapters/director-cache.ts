/**
 * 导演楼层标注 IndexedDB 热缓存（严格遵循 ADR-004 存储分层）：
 * - 按 `chatIdentity + mesId + swipeId + contentHash` 缓存导演 JSONL 与下一楼压缩舞台快照；
 * - IndexedDB 不可用或受限时优雅降级为内存 Map，绝不回退写入 `extension_settings`。
 */

import type { CompactIndexMode, CompressedStageSnapshot } from '../core/director/compact-index';

export interface FloorDirectorCacheEntry {
  readonly key: string;
  readonly chatIdentity: string;
  readonly mesId: number;
  readonly swipeId: number;
  readonly contentHash: string;
  readonly mode: CompactIndexMode;
  readonly jsonl: string;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly updatedAt: string;
}

export interface FloorDirectorCache {
  readonly backend: 'indexeddb' | 'memory';
  get(key: string): Promise<FloorDirectorCacheEntry | null>;
  put(entry: FloorDirectorCacheEntry): Promise<void>;
  findPreviousSnapshot(
    chatIdentity: string,
    beforeMesId: number,
  ): Promise<CompressedStageSnapshot | null>;
  count(): Promise<number>;
  clearAll(): Promise<number>;
}

const DB_NAME = 'ark-story-player-director-cache';
const DB_VERSION = 1;
const STORE_NAME = 'floor_scripts';

export function buildFloorCacheKey(parts: {
  readonly chatIdentity: string;
  readonly mesId: number;
  readonly swipeId: number;
  readonly contentHash: string;
}): string {
  return `${parts.chatIdentity}::${parts.mesId}::${parts.swipeId}::${parts.contentHash}`;
}

export function hashFloorText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function createMemoryFloorCache(): FloorDirectorCache {
  const store = new Map<string, FloorDirectorCacheEntry>();
  return {
    backend: 'memory',
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(entry) {
      store.set(entry.key, entry);
    },
    async findPreviousSnapshot(chatIdentity, beforeMesId) {
      let best: FloorDirectorCacheEntry | null = null;
      for (const entry of store.values()) {
        if (entry.chatIdentity !== chatIdentity || entry.mesId >= beforeMesId) {
          continue;
        }
        if (
          best === null ||
          entry.mesId > best.mesId ||
          (entry.mesId === best.mesId && entry.updatedAt > best.updatedAt)
        ) {
          best = entry;
        }
      }
      return best?.nextStageSnapshot ?? null;
    },
    async count() {
      return store.size;
    },
    async clearAll() {
      const n = store.size;
      store.clear();
      return n;
    },
  };
}

function openIndexedDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const os = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        os.createIndex('chatIdentity', 'chatIdentity', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 操作失败'));
  });
}

export function createFloorDirectorCache(options?: {
  readonly indexedDB?: IDBFactory | null;
}): FloorDirectorCache {
  const idb =
    options?.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis.indexedDB !== 'undefined'
        ? globalThis.indexedDB
        : null;

  const fallback = createMemoryFloorCache();
  if (idb === null) {
    return fallback;
  }

  let dbPromise: Promise<IDBDatabase> | null = null;
  let broken = false;

  async function getDb(): Promise<IDBDatabase | null> {
    if (broken || idb === null) {
      return null;
    }
    try {
      if (dbPromise === null) {
        dbPromise = openIndexedDb(idb);
      }
      return await dbPromise;
    } catch {
      broken = true;
      return null;
    }
  }

  return {
    backend: 'indexeddb',
    async get(key) {
      const db = await getDb();
      if (db === null) return fallback.get(key);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const result = await txRequest<FloorDirectorCacheEntry | undefined>(
          tx.objectStore(STORE_NAME).get(key),
        );
        return result ?? null;
      } catch {
        return fallback.get(key);
      }
    },
    async put(entry) {
      await fallback.put(entry);
      const db = await getDb();
      if (db === null) return;
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        await txRequest(tx.objectStore(STORE_NAME).put(entry));
      } catch {
        // 降级保留在内存缓存，绝不写 settings
      }
    },
    async findPreviousSnapshot(chatIdentity, beforeMesId) {
      const db = await getDb();
      if (db === null) return fallback.findPreviousSnapshot(chatIdentity, beforeMesId);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const index = tx.objectStore(STORE_NAME).index('chatIdentity');
        const all = await txRequest<FloorDirectorCacheEntry[]>(index.getAll(chatIdentity));
        let best: FloorDirectorCacheEntry | null = null;
        for (const entry of all) {
          if (entry.mesId >= beforeMesId) continue;
          if (
            best === null ||
            entry.mesId > best.mesId ||
            (entry.mesId === best.mesId && entry.updatedAt > best.updatedAt)
          ) {
            best = entry;
          }
        }
        return best?.nextStageSnapshot ?? null;
      } catch {
        return fallback.findPreviousSnapshot(chatIdentity, beforeMesId);
      }
    },
    async count() {
      const db = await getDb();
      if (db === null) return fallback.count();
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        return await txRequest<number>(tx.objectStore(STORE_NAME).count());
      } catch {
        return fallback.count();
      }
    },
    async clearAll() {
      const memCount = await fallback.clearAll();
      const db = await getDb();
      if (db === null) return memCount;
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const before = await txRequest<number>(store.count());
        await txRequest(store.clear());
        return Math.max(before, memCount);
      } catch {
        return memCount;
      }
    },
  };
}
