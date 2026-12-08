/**
 * 导演楼层标注 IndexedDB v2 热缓存（严格遵循 ADR-004 存储分层）：
 * - 按 `chatIdentity + mesId + swipeId + contentHash` 缓存导演 JSONL、`startSnapshot`、`endSnapshot`、
 *   `usedAssetsSummary` 与预留给 Batch 2 的 `directorScratchpad`；
 * - 无损兼容 v1 历史记录升级（`DB_VERSION = 2` 新增 `by_chat_mes` 与 `by_last_accessed` 索引）；
 * - 内置 LRU 容量守护（≤ 500 条或 ≤ 20 MB，优先保护当前活跃聊天的最近 50 楼）；
 * - IndexedDB 不可用或受限时优雅降级为内存 Map，绝不回退写入 `extension_settings`。
 */

import type { CompactIndexMode, CompressedStageSnapshot } from '../core/director/compact-index';
import type { StageScript } from '../core/ir/schema';

export interface UsedAssetsSummary {
  readonly backgrounds: readonly string[];
  readonly bgms: readonly string[];
  readonly portraitPacks: readonly string[];
  readonly lastSpeaker?: string;
  readonly lastLineExcerpt?: string;
}

export interface FloorDirectorCacheEntry {
  readonly schemaVersion?: 1 | 2;
  readonly key: string;
  readonly chatIdentity: string;
  readonly mesId: number;
  readonly swipeId: number;
  readonly contentHash: string;
  /** 剔除非正文插件标签（thinking/UpdateVariable/tableEdit/status/details 等）与空白后的稳定正文指纹。 */
  readonly proseHash?: string;
  readonly mode: CompactIndexMode;
  readonly jsonl: string;
  /** 进入本楼时的开场舞台快照（用于跨楼回跳独立还原舞台）。 */
  readonly startSnapshot?: CompressedStageSnapshot | null;
  /** 本楼结束时的舞台快照。 */
  readonly endSnapshot?: CompressedStageSnapshot;
  /** v1 兼容字段，与 `endSnapshot` 保持一致。 */
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly usedAssetsSummary?: UsedAssetsSummary;
  /** 预留给 Batch 2 导演专属可编辑记事板（按楼层演进）。 */
  readonly directorScratchpad?: string | null;
  /** 本楼上次停靠的逻辑节拍索引（0-based；终拍自动归 0，供跨刷新断点续播）。 */
  readonly lastBeatIndex?: number;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly createdAt?: string;
  readonly updatedAt: string;
  readonly lastAccessedAt?: string;
  readonly approxBytes?: number;
}

export interface FloorDirectorCachePutOptions {
  /** 仅更新轻量字段（如 lastBeatIndex）时跳过全表 LRU 裁剪扫描，避免高频点击卡顿。 */
  readonly skipPrune?: boolean;
}

export interface FloorDirectorCache {
  readonly backend: 'indexeddb' | 'memory';
  get(key: string): Promise<FloorDirectorCacheEntry | null>;
  put(
    entry: FloorDirectorCacheEntry,
    activeChatIdentity?: string,
    putOptions?: FloorDirectorCachePutOptions,
  ): Promise<void>;
  findPreviousSnapshot(
    chatIdentity: string,
    beforeMesId: number,
  ): Promise<CompressedStageSnapshot | null>;
  listByChat(chatIdentity: string): Promise<readonly FloorDirectorCacheEntry[]>;
  deleteFromMesId(chatIdentity: string, fromMesId: number): Promise<number>;
  clearChat(chatIdentity: string): Promise<number>;
  pruneIfNeeded(activeChatIdentity?: string): Promise<number>;
  count(): Promise<number>;
  clearAll(): Promise<number>;
}

const DB_NAME = 'ark-story-player-director-cache';
const DB_VERSION = 2;
const STORE_NAME = 'floor_scripts';
const INDEX_CHAT = 'chatIdentity';
const INDEX_CHAT_MES = 'by_chat_mes';
const INDEX_LAST_ACCESSED = 'by_last_accessed';

export const DEFAULT_MAX_CACHE_ENTRIES = 500;
export const DEFAULT_MAX_CACHE_BYTES = 20 * 1024 * 1024;
const PROTECTED_ACTIVE_CHAT_FLOORS = 50;
const ACCESS_TOUCH_INTERVAL_MS = 60_000;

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

const NON_PROSE_CACHE_BLOCK_RE =
  /<(thinking|thought|think_nya|report_nya|cot|reasoning|updatevariable|tableedit|table_edit|status|statusbar|status_bar|summary|details|style|script|memory|memory_summary|options|comment|silu|weizhi|background|os|meta|mvu)\b[^>]*>[\s\S]*?<\/\1~?>/giu;

/** 剔除酒馆插件/正则会在后续楼层动态改写的非正文元数据块，生成稳定正文文本供缓存命中兜底。 */
export function extractStableProseForCache(text: string): string {
  let cleaned = text.replace(/<!--[\s\S]*?-->/gu, '').replace(/<tag_fixed\s*\/?>/giu, '');
  let prev = '';
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned.replace(NON_PROSE_CACHE_BLOCK_RE, '');
  }
  // 剥离包裹正文的 <game>...</game> 外壳，避免正文外壳标签增删导致指纹漂移
  cleaned = cleaned.replace(/<\/?game\b[^>]*>/giu, '');
  // 剔除开头残留的孤立闭合思维链标签块（如 `... </konatan_planning~>`）
  cleaned = cleaned.replace(/^\s*[\s\S]*?<\/[a-zA-Z0-9_\u4e00-\u9fff~-]{2,64}>\s*/u, (match) =>
    match.length < cleaned.length * 0.75 ? '' : match,
  );
  return cleaned.replace(/\s+/gu, ' ').trim();
}

/** 从缓存 JSONL 中提取若干代表性台词/旁白片段（用于外部插件改写楼层标签后的内容锚点比对）。 */
export function extractAnchorSnippetsFromJsonl(jsonl: string): readonly string[] {
  const candidates: string[] = [];
  for (const rawLine of jsonl.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as { text?: unknown };
      if (typeof obj.text !== 'string') continue;
      if (obj.text.includes('{{') || obj.text.includes('}}')) continue;
      const clean = obj.text
        .replace(/[*_`~]/gu, '')
        .replace(/^[「『“"'‘]+|[」』”"'’]+$/gu, '')
        .replace(/\s+/gu, ' ')
        .trim();
      if (clean.length >= 8) {
        candidates.push(clean.slice(0, 20));
      }
    } catch {
      // 忽略单行解析异常
    }
  }
  if (candidates.length <= 5) return candidates;
  const indices = [
    0,
    Math.floor(candidates.length * 0.25),
    Math.floor(candidates.length * 0.5),
    Math.floor(candidates.length * 0.75),
    candidates.length - 1,
  ];
  return [...new Set(indices.map((idx) => candidates[idx] ?? ''))].filter((s) => s.length >= 8);
}

export function hashFloorProse(text: string): string {
  return hashFloorText(extractStableProseForCache(text));
}

export function estimateCacheEntryBytes(entry: FloorDirectorCacheEntry): number {
  try {
    return JSON.stringify(entry).length * 2;
  } catch {
    return (entry.jsonl.length + 512) * 2;
  }
}

/** 从编译后的 `StageScript` 提取本楼实际使用的资产摘要与末句锚点。 */
export function extractUsedAssetsSummary(
  script: StageScript,
  fallbackEnd?: CompressedStageSnapshot | null,
): UsedAssetsSummary {
  const bgs: string[] = [];
  const bgms: string[] = [];
  const packs: string[] = [];
  const bgSet = new Set<string>();
  const bgmSet = new Set<string>();
  const packSet = new Set<string>();
  let lastSpeaker: string | undefined;
  let lastLineExcerpt: string | undefined;

  for (const op of script.ops) {
    if (op.op === 'stage.background' && op.id && !bgSet.has(op.id)) {
      bgSet.add(op.id);
      bgs.push(op.id);
    } else if (op.op === 'audio.bgm' && op.key && !bgmSet.has(op.key)) {
      bgmSet.add(op.key);
      bgms.push(op.key);
    } else if (
      (op.op === 'actor.enter' || op.op === 'actor.pose') &&
      op.portraitId &&
      !packSet.has(op.portraitId)
    ) {
      packSet.add(op.portraitId);
      packs.push(op.portraitId);
    } else if (op.op === 'text.say') {
      if (op.speaker.trim().length > 0) {
        lastSpeaker = op.speaker.trim();
      }
      const trimmed = op.text.trim();
      if (trimmed.length > 0) {
        lastLineExcerpt = trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
      }
    } else if (op.op === 'text.narrate') {
      const trimmed = op.text.trim();
      if (trimmed.length > 0) {
        lastLineExcerpt = trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
      }
    }
  }

  if (bgs.length === 0 && fallbackEnd?.backgroundId) {
    bgs.push(fallbackEnd.backgroundId);
  }
  if (bgms.length === 0 && fallbackEnd?.bgmKey) {
    bgms.push(fallbackEnd.bgmKey);
  }
  if (packs.length === 0 && fallbackEnd) {
    for (const actor of fallbackEnd.actors) {
      if (!packSet.has(actor.portraitId)) {
        packSet.add(actor.portraitId);
        packs.push(actor.portraitId);
      }
    }
  }

  return {
    backgrounds: bgs,
    bgms,
    portraitPacks: packs,
    ...(lastSpeaker === undefined ? {} : { lastSpeaker }),
    ...(lastLineExcerpt === undefined ? {} : { lastLineExcerpt }),
  };
}

/** 将 v1 或缺省字段记录无损归一化为 v2 完整结构。 */
export function normalizeFloorCacheEntry(
  raw: FloorDirectorCacheEntry,
  nowIso = new Date().toISOString(),
): FloorDirectorCacheEntry {
  const endSnapshot = raw.endSnapshot ?? raw.nextStageSnapshot;
  const createdAt = raw.createdAt ?? raw.updatedAt ?? nowIso;
  const updatedAt = raw.updatedAt ?? nowIso;
  const lastAccessedAt = raw.lastAccessedAt ?? updatedAt;
  const base: FloorDirectorCacheEntry = {
    schemaVersion: 2,
    key: raw.key,
    chatIdentity: raw.chatIdentity,
    mesId: raw.mesId,
    swipeId: raw.swipeId,
    contentHash: raw.contentHash,
    ...(typeof raw.proseHash === 'string' && raw.proseHash.length > 0
      ? { proseHash: raw.proseHash }
      : {}),
    mode: raw.mode,
    jsonl: raw.jsonl,
    startSnapshot: raw.startSnapshot ?? null,
    endSnapshot,
    nextStageSnapshot: endSnapshot,
    usedAssetsSummary: raw.usedAssetsSummary ?? {
      backgrounds: endSnapshot.backgroundId ? [endSnapshot.backgroundId] : [],
      bgms: endSnapshot.bgmKey ? [endSnapshot.bgmKey] : [],
      portraitPacks: endSnapshot.actors.map((a) => a.portraitId),
    },
    ...(raw.directorScratchpad === undefined ? {} : { directorScratchpad: raw.directorScratchpad }),
    ...(typeof raw.lastBeatIndex === 'number' &&
    Number.isFinite(raw.lastBeatIndex) &&
    raw.lastBeatIndex >= 0
      ? { lastBeatIndex: Math.trunc(raw.lastBeatIndex) }
      : {}),
    warnings: [...raw.warnings],
    infos: [...raw.infos],
    createdAt,
    updatedAt,
    lastAccessedAt,
  };
  return {
    ...base,
    approxBytes: raw.approxBytes ?? estimateCacheEntryBytes(base),
  };
}

function selectKeysToPrune(
  all: readonly FloorDirectorCacheEntry[],
  maxEntries: number,
  maxBytes: number,
  activeChatIdentity?: string,
): string[] {
  let totalBytes = 0;
  for (const entry of all) {
    totalBytes += entry.approxBytes ?? estimateCacheEntryBytes(entry);
  }
  if (all.length <= maxEntries && totalBytes <= maxBytes) {
    return [];
  }

  const protectedKeys = new Set<string>();
  if (activeChatIdentity !== undefined && activeChatIdentity.length > 0) {
    const activeEntries = all
      .filter((e) => e.chatIdentity === activeChatIdentity)
      .sort((a, b) =>
        b.mesId !== a.mesId ? b.mesId - a.mesId : b.updatedAt.localeCompare(a.updatedAt),
      )
      .slice(0, PROTECTED_ACTIVE_CHAT_FLOORS);
    for (const item of activeEntries) {
      protectedKeys.add(item.key);
    }
  }

  const candidates = [...all].sort((a, b) => {
    const aProt = protectedKeys.has(a.key) ? 1 : 0;
    const bProt = protectedKeys.has(b.key) ? 1 : 0;
    if (aProt !== bProt) return aProt - bProt;
    const aAccess = a.lastAccessedAt ?? a.updatedAt;
    const bAccess = b.lastAccessedAt ?? b.updatedAt;
    return aAccess.localeCompare(bAccess);
  });

  const toDelete: string[] = [];
  let remainingCount = all.length;
  let remainingBytes = totalBytes;
  for (const item of candidates) {
    if (remainingCount <= maxEntries && remainingBytes <= maxBytes) {
      break;
    }
    toDelete.push(item.key);
    remainingCount -= 1;
    remainingBytes -= item.approxBytes ?? estimateCacheEntryBytes(item);
  }
  return toDelete;
}

function sortChatEntries(entries: readonly FloorDirectorCacheEntry[]): FloorDirectorCacheEntry[] {
  return [...entries].sort((a, b) =>
    a.mesId !== b.mesId ? a.mesId - b.mesId : b.updatedAt.localeCompare(a.updatedAt),
  );
}

function createMemoryFloorCache(limits: {
  readonly maxEntries: number;
  readonly maxBytes: number;
}): FloorDirectorCache {
  const store = new Map<string, FloorDirectorCacheEntry>();

  async function pruneIfNeeded(activeChatIdentity?: string): Promise<number> {
    const keys = selectKeysToPrune(
      Array.from(store.values()),
      limits.maxEntries,
      limits.maxBytes,
      activeChatIdentity,
    );
    for (const k of keys) {
      store.delete(k);
    }
    return keys.length;
  }

  return {
    backend: 'memory',
    async get(key) {
      const hit = store.get(key);
      if (hit === undefined) return null;
      const normalized = normalizeFloorCacheEntry({
        ...hit,
        lastAccessedAt: new Date().toISOString(),
      });
      store.set(key, normalized);
      return normalized;
    },
    async put(entry, activeChatIdentity, putOptions) {
      const normalized = normalizeFloorCacheEntry(entry);
      store.set(normalized.key, normalized);
      if (putOptions?.skipPrune !== true) {
        await pruneIfNeeded(activeChatIdentity ?? normalized.chatIdentity);
      }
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
      return best ? (best.endSnapshot ?? best.nextStageSnapshot) : null;
    },
    async listByChat(chatIdentity) {
      const list: FloorDirectorCacheEntry[] = [];
      for (const entry of store.values()) {
        if (entry.chatIdentity === chatIdentity) {
          list.push(normalizeFloorCacheEntry(entry));
        }
      }
      return sortChatEntries(list);
    },
    async deleteFromMesId(chatIdentity, fromMesId) {
      let removed = 0;
      for (const [k, entry] of store.entries()) {
        if (entry.chatIdentity === chatIdentity && entry.mesId >= fromMesId) {
          store.delete(k);
          removed += 1;
        }
      }
      return removed;
    },
    async clearChat(chatIdentity) {
      let removed = 0;
      for (const [k, entry] of store.entries()) {
        if (entry.chatIdentity === chatIdentity) {
          store.delete(k);
          removed += 1;
        }
      }
      return removed;
    },
    pruneIfNeeded,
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
      const tx = req.transaction;
      const os = db.objectStoreNames.contains(STORE_NAME)
        ? tx?.objectStore(STORE_NAME)
        : db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      if (os !== undefined && os !== null) {
        if (!os.indexNames.contains(INDEX_CHAT)) {
          os.createIndex(INDEX_CHAT, 'chatIdentity', { unique: false });
        }
        if (!os.indexNames.contains(INDEX_CHAT_MES)) {
          os.createIndex(INDEX_CHAT_MES, ['chatIdentity', 'mesId'], { unique: false });
        }
        if (!os.indexNames.contains(INDEX_LAST_ACCESSED)) {
          os.createIndex(INDEX_LAST_ACCESSED, 'lastAccessedAt', { unique: false });
        }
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
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}): FloorDirectorCache {
  const limits = {
    maxEntries: Math.max(10, options?.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES),
    maxBytes: Math.max(64 * 1024, options?.maxBytes ?? DEFAULT_MAX_CACHE_BYTES),
  };

  const idb =
    options?.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis.indexedDB !== 'undefined'
        ? globalThis.indexedDB
        : null;

  const fallback = createMemoryFloorCache(limits);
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

  async function pruneIfNeeded(activeChatIdentity?: string): Promise<number> {
    await fallback.pruneIfNeeded(activeChatIdentity);
    const db = await getDb();
    if (db === null) return 0;
    try {
      const readTx = db.transaction(STORE_NAME, 'readonly');
      const all = await txRequest<FloorDirectorCacheEntry[]>(
        readTx.objectStore(STORE_NAME).getAll(),
      );
      const keys = selectKeysToPrune(all, limits.maxEntries, limits.maxBytes, activeChatIdentity);
      if (keys.length === 0) return 0;
      const writeTx = db.transaction(STORE_NAME, 'readwrite');
      const store = writeTx.objectStore(STORE_NAME);
      for (const k of keys) {
        store.delete(k);
      }
      await new Promise<void>((resolve, reject) => {
        writeTx.oncomplete = () => resolve();
        writeTx.onerror = () => reject(writeTx.error ?? new Error('IndexedDB 裁剪失败'));
      });
      return keys.length;
    } catch {
      return 0;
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
        if (result === undefined) return null;
        const nowMs = Date.now();
        const prevAccessedMs =
          typeof result.lastAccessedAt === 'string'
            ? Date.parse(result.lastAccessedAt)
            : Number.NaN;
        const needsTouch =
          !Number.isFinite(prevAccessedMs) || nowMs - prevAccessedMs >= ACCESS_TOUCH_INTERVAL_MS;
        const normalized = normalizeFloorCacheEntry(
          needsTouch
            ? {
                ...result,
                lastAccessedAt: new Date(nowMs).toISOString(),
              }
            : result,
        );
        // 仅距上次访问超过 60s 时才异步刷新 lastAccessedAt，避免频繁读缓存触发冗余读写事务
        if (needsTouch) {
          try {
            const touchTx = db.transaction(STORE_NAME, 'readwrite');
            touchTx.objectStore(STORE_NAME).put(normalized);
          } catch {
            // 忽略访问时间刷新失败
          }
        }
        return normalized;
      } catch {
        return fallback.get(key);
      }
    },
    async put(entry, activeChatIdentity, putOptions) {
      const normalized = normalizeFloorCacheEntry(entry);
      await fallback.put(normalized, activeChatIdentity, putOptions);
      const db = await getDb();
      if (db === null) return;
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        await txRequest(tx.objectStore(STORE_NAME).put(normalized));
        if (putOptions?.skipPrune !== true) {
          await pruneIfNeeded(activeChatIdentity ?? normalized.chatIdentity);
        }
      } catch {
        // 降级保留在内存缓存，绝不写 settings
      }
    },
    async findPreviousSnapshot(chatIdentity, beforeMesId) {
      const db = await getDb();
      if (db === null) return fallback.findPreviousSnapshot(chatIdentity, beforeMesId);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const index = tx.objectStore(STORE_NAME).index(INDEX_CHAT);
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
        return best ? (best.endSnapshot ?? best.nextStageSnapshot) : null;
      } catch {
        return fallback.findPreviousSnapshot(chatIdentity, beforeMesId);
      }
    },
    async listByChat(chatIdentity) {
      const db = await getDb();
      if (db === null) return fallback.listByChat(chatIdentity);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const index = tx.objectStore(STORE_NAME).index(INDEX_CHAT);
        const all = await txRequest<FloorDirectorCacheEntry[]>(index.getAll(chatIdentity));
        return sortChatEntries(all.map((entry) => normalizeFloorCacheEntry(entry)));
      } catch {
        return fallback.listByChat(chatIdentity);
      }
    },
    async deleteFromMesId(chatIdentity, fromMesId) {
      const memRemoved = await fallback.deleteFromMesId(chatIdentity, fromMesId);
      const db = await getDb();
      if (db === null) return memRemoved;
      try {
        const readTx = db.transaction(STORE_NAME, 'readonly');
        const index = readTx.objectStore(STORE_NAME).index(INDEX_CHAT);
        const all = await txRequest<FloorDirectorCacheEntry[]>(index.getAll(chatIdentity));
        const keys = all.filter((e) => e.mesId >= fromMesId).map((e) => e.key);
        if (keys.length === 0) return memRemoved;
        const writeTx = db.transaction(STORE_NAME, 'readwrite');
        const store = writeTx.objectStore(STORE_NAME);
        for (const k of keys) {
          store.delete(k);
        }
        await new Promise<void>((resolve, reject) => {
          writeTx.oncomplete = () => resolve();
          writeTx.onerror = () => reject(writeTx.error ?? new Error('IndexedDB 删除失败'));
        });
        return Math.max(keys.length, memRemoved);
      } catch {
        return memRemoved;
      }
    },
    async clearChat(chatIdentity) {
      return this.deleteFromMesId(chatIdentity, 0);
    },
    pruneIfNeeded,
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
