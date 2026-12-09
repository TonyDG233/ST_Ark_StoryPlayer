/**
 * 聊天级独立旁挂持久化存储（Wave 6C-1A · ADR-004 R1）：
 * - 严格零写入酒馆主聊天 `.jsonl` 与 `message.extra`，彻底杜绝主聊天文件膨胀与串档污染；
 * - 硬盘真源：通过 SillyTavern 原生 `/api/files/upload` 与 `/api/files/delete` 采用 COW（写新版本 → 原子更新轻量指针 → 异步删旧版本）；
 * - `extension_settings['st_ark_story_player'].filePointers` 仅保存轻量 `chatHash -> filename` 指针；
 * - IndexedDB 退化为可随时清空重建的热缓存，清空后打开聊天自动从 `/user/files/<name>` 水合恢复；
 * - 支持三宿主自适应（原生 ST / 酒馆助手同源 iframe 直调 `hostWindow.fetch`；TauriTavern 或受限环境自动标记 `fileBackendUnavailable` 优雅降级为 IndexedDB + 手动 `.json` 导出/导入）。
 */

import {
  analyzePortraitAutoFrame,
  type CustomPortraitAutoFrame,
  type PortraitTransformOverride,
  removeSolidBackgroundRgba,
} from '../core/compile/portrait-auto-frame';
import type { CompactIndexMode, CompressedStageSnapshot } from '../core/director/compact-index';
import {
  buildFloorCacheKey,
  type FloorDirectorCache,
  type FloorDirectorCacheEntry,
  hashFloorText,
  type UsedAssetsSummary,
} from './director-cache';
import type { RuntimeLogger } from './runtime-logger';
import {
  getStContext,
  readStFilePointers,
  readStRequestHeaders,
  resolveHostEnvironment,
  writeStFilePointer,
} from './st-host';

export const CHAT_SIDECAR_SCHEMA_VERSION = 1;
export const DEFAULT_SIDECAR_DEBOUNCE_MS = 1200;

export type CharacterPortraitLock =
  | { readonly mode: 'bind'; readonly packId: string }
  | { readonly mode: 'none' };

export interface ChatPortraitOverrides {
  readonly userCustomPortraitId?: string;
  readonly characterLocks: Readonly<Record<string, CharacterPortraitLock>>;
  readonly portraitAutoFrames?: Readonly<Record<string, CustomPortraitAutoFrame>>;
  readonly portraitTransforms?: Readonly<Record<string, PortraitTransformOverride>>;
}

export interface ChatSidecarFloorRecord {
  readonly mesId: number;
  readonly swipeId: number;
  readonly contentHash: string;
  readonly proseHash?: string;
  readonly mode: CompactIndexMode;
  readonly expandedJsonl: string;
  readonly startSnapshot: CompressedStageSnapshot | null;
  readonly endSnapshot: CompressedStageSnapshot;
  readonly directorScratchpad: string | null;
  readonly usedAssetsSummary?: UsedAssetsSummary;
  readonly lastBeatIndex: number;
  readonly warnings?: readonly string[];
  readonly infos?: readonly string[];
  readonly updatedAt: string;
}

export interface ChatSidecarArchive {
  readonly schemaVersion: typeof CHAT_SIDECAR_SCHEMA_VERSION;
  readonly chatIdentity: string;
  readonly chatHash: string;
  readonly updatedAt: string;
  readonly floors: Readonly<Record<string, ChatSidecarFloorRecord>>;
  readonly portraitOverrides: ChatPortraitOverrides;
}

export interface SidecarBackendStatus {
  readonly backend: 'tavern-files' | 'indexeddb-only';
  readonly available: boolean;
  readonly pointerFilename: string | null;
  readonly lastError: string | null;
}

export interface ChatSidecarStorageOptions {
  readonly win?: Window | null;
  readonly fetchImpl?: typeof fetch;
  readonly getRequestHeaders?: () => Record<string, string>;
  readonly readPointers?: () => Record<string, string>;
  readonly writePointer?: (chatHash: string, filename: string | null) => void;
  readonly debounceMs?: number;
  readonly logger?: RuntimeLogger;
  readonly now?: () => number;
}

export interface ChatSidecarStorage {
  getBackendStatus(chatIdentity: string): SidecarBackendStatus;
  isFileBackendUnavailable(): boolean;
  getCachedArchive(chatIdentity: string): ChatSidecarArchive | null;
  loadArchive(chatIdentity: string): Promise<ChatSidecarArchive | null>;
  hydrateCache(
    chatIdentity: string,
    cache: FloorDirectorCache,
  ): Promise<{ readonly archive: ChatSidecarArchive | null; readonly hydratedCount: number }>;
  getPortraitOverrides(chatIdentity: string): ChatPortraitOverrides;
  upsertFloor(
    chatIdentity: string,
    floor: ChatSidecarFloorRecord,
    options?: { readonly immediate?: boolean },
  ): Promise<void>;
  updateFloorBeatIndex(
    chatIdentity: string,
    mesId: number,
    beatIndex: number,
    cache?: FloorDirectorCache,
    cacheKey?: string,
  ): void;
  updatePortraitOverrides(
    chatIdentity: string,
    overrides: ChatPortraitOverrides,
    options?: { readonly immediate?: boolean },
  ): Promise<ChatPortraitOverrides>;
  deleteFloorsFromMesId(chatIdentity: string, fromMesId: number): Promise<void>;
  flush(chatIdentity?: string): Promise<void>;
  exportArchiveJson(chatIdentity: string, cache?: FloorDirectorCache): Promise<string>;
  importArchiveJson(
    rawJson: string,
    cache: FloorDirectorCache,
    overrideChatIdentity?: string,
  ): Promise<{ readonly archive: ChatSidecarArchive; readonly hydratedCount: number }>;
  dispose(): void;
}

export function computeChatHash(chatIdentity: string): string {
  return hashFloorText(chatIdentity.trim() || 'standalone:default');
}

/** 将 UTF-8 字符串编码为纯 Base64（无 `data:` 前缀，分块避免大 JSON 栈溢出）。 */
export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    let binary = '';
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j] ?? 0);
    }
    parts.push(binary);
  }
  return btoa(parts.join(''));
}

export function normalizePortraitOverrides(raw?: unknown): ChatPortraitOverrides {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { characterLocks: {} };
  }
  const obj = raw as Record<string, unknown>;
  const userCustom =
    typeof obj.userCustomPortraitId === 'string' && obj.userCustomPortraitId.trim().length > 0
      ? obj.userCustomPortraitId.trim()
      : undefined;
  const locksOut: Record<string, CharacterPortraitLock> = {};
  if (
    obj.characterLocks !== null &&
    typeof obj.characterLocks === 'object' &&
    !Array.isArray(obj.characterLocks)
  ) {
    for (const [rawKey, val] of Object.entries(obj.characterLocks as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (key.length === 0 || val === null || typeof val !== 'object' || Array.isArray(val)) {
        continue;
      }
      const lockObj = val as Record<string, unknown>;
      if (lockObj.mode === 'none') {
        locksOut[key] = { mode: 'none' };
      } else if (
        lockObj.mode === 'bind' &&
        typeof lockObj.packId === 'string' &&
        lockObj.packId.trim().length > 0
      ) {
        locksOut[key] = { mode: 'bind', packId: lockObj.packId.trim() };
      }
    }
  }
  const autoFramesOut: Record<string, CustomPortraitAutoFrame> = {};
  if (
    obj.portraitAutoFrames !== null &&
    typeof obj.portraitAutoFrames === 'object' &&
    !Array.isArray(obj.portraitAutoFrames)
  ) {
    for (const [rawKey, val] of Object.entries(obj.portraitAutoFrames as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (key.length === 0 || val === null || typeof val !== 'object' || Array.isArray(val)) {
        continue;
      }
      const f = val as Record<string, unknown>;
      const framing =
        f.framing === 'full-body' || f.framing === 'half-body' || f.framing === 'bust'
          ? f.framing
          : null;
      if (
        framing === null ||
        typeof f.width !== 'number' ||
        !Number.isFinite(f.width) ||
        f.width <= 0 ||
        typeof f.height !== 'number' ||
        !Number.isFinite(f.height) ||
        f.height <= 0 ||
        typeof f.left !== 'number' ||
        !Number.isFinite(f.left) ||
        typeof f.top !== 'number' ||
        !Number.isFinite(f.top)
      ) {
        continue;
      }
      const cr = f.cropRatio;
      const validCropRatio =
        cr !== null &&
        typeof cr === 'object' &&
        !Array.isArray(cr) &&
        typeof (cr as Record<string, unknown>).x === 'number' &&
        typeof (cr as Record<string, unknown>).y === 'number' &&
        typeof (cr as Record<string, unknown>).w === 'number' &&
        typeof (cr as Record<string, unknown>).h === 'number'
          ? {
              x: (cr as Record<string, number>).x ?? 0,
              y: (cr as Record<string, number>).y ?? 0,
              w: (cr as Record<string, number>).w ?? 1,
              h: (cr as Record<string, number>).h ?? 1,
            }
          : undefined;
      autoFramesOut[key] = {
        framing,
        width: Math.round(f.width),
        height: Math.round(f.height),
        left: Math.round(f.left),
        top: Math.round(f.top),
        ...(validCropRatio === undefined ? {} : { cropRatio: validCropRatio }),
      };
    }
  }

  const transformsOut: Record<string, PortraitTransformOverride> = {};
  if (
    obj.portraitTransforms !== null &&
    typeof obj.portraitTransforms === 'object' &&
    !Array.isArray(obj.portraitTransforms)
  ) {
    for (const [rawKey, val] of Object.entries(obj.portraitTransforms as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (key.length === 0 || val === null || typeof val !== 'object' || Array.isArray(val)) {
        continue;
      }
      const t = val as Record<string, unknown>;
      const scale =
        typeof t.scale === 'number' && Number.isFinite(t.scale)
          ? Math.max(0.5, Math.min(2.0, Math.round(t.scale * 100) / 100))
          : undefined;
      const offsetX =
        typeof t.offsetX === 'number' && Number.isFinite(t.offsetX)
          ? Math.max(-300, Math.min(300, Math.round(t.offsetX)))
          : undefined;
      const offsetY =
        typeof t.offsetY === 'number' && Number.isFinite(t.offsetY)
          ? Math.max(-300, Math.min(300, Math.round(t.offsetY)))
          : undefined;
      if (scale === undefined && offsetX === undefined && offsetY === undefined) {
        continue;
      }
      transformsOut[key] = {
        ...(scale === undefined ? {} : { scale }),
        ...(offsetX === undefined ? {} : { offsetX }),
        ...(offsetY === undefined ? {} : { offsetY }),
      };
    }
  }

  return {
    ...(userCustom === undefined ? {} : { userCustomPortraitId: userCustom }),
    characterLocks: locksOut,
    ...(Object.keys(autoFramesOut).length > 0 ? { portraitAutoFrames: autoFramesOut } : {}),
    ...(Object.keys(transformsOut).length > 0 ? { portraitTransforms: transformsOut } : {}),
  };
}

export function createEmptyChatSidecarArchive(chatIdentity: string): ChatSidecarArchive {
  const cleanId = chatIdentity.trim() || 'standalone:default';
  return {
    schemaVersion: CHAT_SIDECAR_SCHEMA_VERSION,
    chatIdentity: cleanId,
    chatHash: computeChatHash(cleanId),
    updatedAt: new Date().toISOString(),
    floors: {},
    portraitOverrides: { characterLocks: {} },
  };
}

function isValidFloorRecord(raw: unknown): raw is ChatSidecarFloorRecord {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.mesId === 'number' &&
    Number.isInteger(obj.mesId) &&
    obj.mesId >= 0 &&
    typeof obj.swipeId === 'number' &&
    typeof obj.contentHash === 'string' &&
    typeof obj.expandedJsonl === 'string' &&
    typeof obj.endSnapshot === 'object' &&
    obj.endSnapshot !== null
  );
}

export function isValidChatSidecarArchive(raw: unknown): raw is ChatSidecarArchive {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj.schemaVersion !== CHAT_SIDECAR_SCHEMA_VERSION ||
    typeof obj.chatIdentity !== 'string' ||
    obj.chatIdentity.trim().length === 0 ||
    typeof obj.floors !== 'object' ||
    obj.floors === null ||
    Array.isArray(obj.floors)
  ) {
    return false;
  }
  for (const floor of Object.values(obj.floors as Record<string, unknown>)) {
    if (!isValidFloorRecord(floor)) {
      return false;
    }
  }
  return true;
}

export function normalizeChatSidecarArchive(raw: ChatSidecarArchive): ChatSidecarArchive {
  const cleanId = raw.chatIdentity.trim();
  const floorsOut: Record<string, ChatSidecarFloorRecord> = {};
  for (const [k, floor] of Object.entries(raw.floors)) {
    if (!isValidFloorRecord(floor)) continue;
    const key = String(floor.mesId ?? k);
    floorsOut[key] = {
      mesId: floor.mesId,
      swipeId: floor.swipeId,
      contentHash: floor.contentHash,
      ...(typeof floor.proseHash === 'string' && floor.proseHash.length > 0
        ? { proseHash: floor.proseHash }
        : {}),
      mode: floor.mode === 'full' ? 'full' : floor.mode === 'tiered' ? 'tiered' : 'd0',
      expandedJsonl: floor.expandedJsonl,
      startSnapshot: floor.startSnapshot ?? null,
      endSnapshot: floor.endSnapshot,
      directorScratchpad:
        typeof floor.directorScratchpad === 'string' ? floor.directorScratchpad : null,
      ...(floor.usedAssetsSummary === undefined
        ? {}
        : { usedAssetsSummary: floor.usedAssetsSummary }),
      lastBeatIndex:
        typeof floor.lastBeatIndex === 'number' &&
        Number.isFinite(floor.lastBeatIndex) &&
        floor.lastBeatIndex >= 0
          ? Math.trunc(floor.lastBeatIndex)
          : 0,
      ...(Array.isArray(floor.warnings) ? { warnings: [...floor.warnings] } : {}),
      ...(Array.isArray(floor.infos) ? { infos: [...floor.infos] } : {}),
      updatedAt:
        typeof floor.updatedAt === 'string' && floor.updatedAt.length > 0
          ? floor.updatedAt
          : new Date().toISOString(),
    };
  }
  return {
    schemaVersion: CHAT_SIDECAR_SCHEMA_VERSION,
    chatIdentity: cleanId,
    chatHash: computeChatHash(cleanId),
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0
        ? raw.updatedAt
        : new Date().toISOString(),
    floors: floorsOut,
    portraitOverrides: normalizePortraitOverrides(raw.portraitOverrides),
  };
}

export function cacheEntryToSidecarFloor(entry: FloorDirectorCacheEntry): ChatSidecarFloorRecord {
  const endSnap = entry.endSnapshot ?? entry.nextStageSnapshot;
  return {
    mesId: entry.mesId,
    swipeId: entry.swipeId,
    contentHash: entry.contentHash,
    ...(typeof entry.proseHash === 'string' && entry.proseHash.length > 0
      ? { proseHash: entry.proseHash }
      : {}),
    mode: entry.mode,
    expandedJsonl: entry.jsonl,
    startSnapshot: entry.startSnapshot ?? null,
    endSnapshot: endSnap,
    directorScratchpad: entry.directorScratchpad ?? null,
    ...(entry.usedAssetsSummary === undefined
      ? {}
      : { usedAssetsSummary: entry.usedAssetsSummary }),
    lastBeatIndex:
      typeof entry.lastBeatIndex === 'number' && entry.lastBeatIndex >= 0
        ? Math.trunc(entry.lastBeatIndex)
        : 0,
    warnings: [...entry.warnings],
    infos: [...entry.infos],
    updatedAt: entry.updatedAt,
  };
}

export function sidecarFloorToCacheEntry(
  chatIdentity: string,
  floor: ChatSidecarFloorRecord,
): FloorDirectorCacheEntry {
  return {
    schemaVersion: 2,
    key: buildFloorCacheKey({
      chatIdentity,
      mesId: floor.mesId,
      swipeId: floor.swipeId,
      contentHash: floor.contentHash,
    }),
    chatIdentity,
    mesId: floor.mesId,
    swipeId: floor.swipeId,
    contentHash: floor.contentHash,
    ...(typeof floor.proseHash === 'string' && floor.proseHash.length > 0
      ? { proseHash: floor.proseHash }
      : {}),
    mode: floor.mode,
    jsonl: floor.expandedJsonl,
    startSnapshot: floor.startSnapshot ?? null,
    endSnapshot: floor.endSnapshot,
    nextStageSnapshot: floor.endSnapshot,
    ...(floor.usedAssetsSummary === undefined
      ? {}
      : { usedAssetsSummary: floor.usedAssetsSummary }),
    directorScratchpad: floor.directorScratchpad,
    lastBeatIndex: floor.lastBeatIndex,
    warnings: [...(floor.warnings ?? [])],
    infos: [...(floor.infos ?? [])],
    createdAt: floor.updatedAt,
    updatedAt: floor.updatedAt,
    lastAccessedAt: floor.updatedAt,
  };
}

function resolveDefaultFetch(win?: Window | null): typeof fetch | null {
  try {
    const env = resolveHostEnvironment(win);
    if (typeof env.hostWindow.fetch === 'function') {
      return env.hostWindow.fetch.bind(env.hostWindow);
    }
  } catch {
    // 忽略跨域环境探测异常，回退当前窗口 fetch
  }
  if (win && typeof win.fetch === 'function') {
    return win.fetch.bind(win);
  }
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  return null;
}

export function createChatSidecarStorage(
  options: ChatSidecarStorageOptions = {},
): ChatSidecarStorage {
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_SIDECAR_DEBOUNCE_MS);
  const nowFn = options.now ?? (() => Date.now());
  const logger = options.logger;

  const getFetch = (): typeof fetch | null => options.fetchImpl ?? resolveDefaultFetch(options.win);
  const getHeaders = (): Record<string, string> =>
    options.getRequestHeaders?.() ?? readStRequestHeaders(options.win);
  const getPointers = (): Record<string, string> =>
    options.readPointers?.() ?? readStFilePointers(options.win);
  const setPointer = (chatHash: string, filename: string | null): void => {
    if (options.writePointer !== undefined) {
      options.writePointer(chatHash, filename);
      return;
    }
    writeStFilePointer(chatHash, filename, options.win);
  };

  const memoryArchives = new Map<string, ChatSidecarArchive>();
  const dirtyChats = new Set<string>();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const writeChains = new Map<string, Promise<void>>();
  const seqByChatHash = new Map<string, number>();
  const pendingBeatCacheWrites = new Map<
    string,
    {
      chatIdentity: string;
      cache: FloorDirectorCache;
      cacheKey: string;
      beatIndex: number;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();
  const beatCacheDebounceMs = Math.max(200, Math.min(2000, debounceMs));

  async function flushBeatCacheWrite(cacheKey: string): Promise<void> {
    const pending = pendingBeatCacheWrites.get(cacheKey);
    if (pending === undefined) return;
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
    }
    pendingBeatCacheWrites.delete(cacheKey);
    if (disposed) return;
    try {
      const hit = await pending.cache.get(pending.cacheKey);
      if (hit !== null && (hit.lastBeatIndex ?? 0) !== pending.beatIndex) {
        await pending.cache.put(
          { ...hit, lastBeatIndex: pending.beatIndex },
          pending.chatIdentity,
          { skipPrune: true },
        );
      }
    } catch {
      // 忽略断点写缓存异常
    }
  }

  const detectedStCtx = options.fetchImpl === undefined ? getStContext(options.win) : null;
  let fileBackendUnavailable =
    options.fetchImpl === undefined &&
    (detectedStCtx === null || typeof detectedStCtx.getRequestHeaders !== 'function');
  let lastError: string | null = fileBackendUnavailable
    ? '未检测到支持 /api/files 的 SillyTavern 宿主上下文'
    : null;
  let unavailableLogged = fileBackendUnavailable;
  let disposed = false;

  function markBackendUnavailable(reason: string): void {
    fileBackendUnavailable = true;
    lastError = reason;
    if (!unavailableLogged) {
      unavailableLogged = true;
      logger?.warn(
        'cache',
        '宿主 /api/files 文件持久化不可用，已优雅降级为 IndexedDB 热缓存 + 手动 JSON 导出/导入',
        { reason },
      );
    }
  }

  function ensureArchiveInMemory(chatIdentity: string): ChatSidecarArchive {
    const cleanId = chatIdentity.trim() || 'standalone:default';
    const existing = memoryArchives.get(cleanId);
    if (existing !== undefined) {
      return existing;
    }
    const empty = createEmptyChatSidecarArchive(cleanId);
    memoryArchives.set(cleanId, empty);
    return empty;
  }

  function parseSeqFromFilename(filename: string | undefined): number {
    if (!filename) return 0;
    const m = /^ark_stage_[a-zA-Z0-9]+_(\d+)_\d+\.json$/u.exec(filename);
    if (!m?.[1]) return 0;
    const n = Number.parseInt(m[1], 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  async function persistArchiveCow(chatIdentity: string): Promise<void> {
    if (disposed || fileBackendUnavailable) {
      dirtyChats.delete(chatIdentity);
      return;
    }
    const archive = memoryArchives.get(chatIdentity);
    if (archive === undefined) {
      dirtyChats.delete(chatIdentity);
      return;
    }
    const fetchImpl = getFetch();
    if (fetchImpl === null) {
      markBackendUnavailable('缺少可用 fetch 实现');
      dirtyChats.delete(chatIdentity);
      return;
    }

    dirtyChats.delete(chatIdentity);
    const chatHash = archive.chatHash;
    const pointers = getPointers();
    const oldFilename = pointers[chatHash] ?? null;
    const prevSeq = Math.max(
      seqByChatHash.get(chatHash) ?? 0,
      parseSeqFromFilename(oldFilename ?? undefined),
    );
    const nextSeq = prevSeq + 1;
    seqByChatHash.set(chatHash, nextSeq);
    const newFilename = `ark_stage_${chatHash}_${nextSeq}_${nowFn()}.json`;

    const payloadJson = JSON.stringify(archive);
    const base64Data = encodeUtf8ToBase64(payloadJson);
    const csrfHeaders = getHeaders();

    try {
      // Step 1 (COW): 写入新版本文件
      const uploadResp = await fetchImpl('/api/files/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...csrfHeaders,
        },
        body: JSON.stringify({
          name: newFilename,
          data: base64Data,
        }),
      });
      if (!uploadResp.ok) {
        if (uploadResp.status === 413) {
          lastError = `HTTP 413 宿主上传体积超限 (${payloadJson.length} B / ${Object.keys(archive.floors).length} 楼)`;
          logger?.warn(
            'cache',
            '宿主 /api/files/upload 返回 HTTP 413（体积超限），已保留现有指针与完整热缓存，不截断历史楼层',
            {
              status: 413,
              filename: newFilename,
              payloadBytes: payloadJson.length,
              floors: Object.keys(archive.floors).length,
            },
          );
        } else if (
          uploadResp.status === 404 ||
          uploadResp.status === 403 ||
          uploadResp.status === 405
        ) {
          markBackendUnavailable(`HTTP ${uploadResp.status} on /api/files/upload`);
        } else {
          lastError = `HTTP ${uploadResp.status} on /api/files/upload`;
          logger?.warn('cache', '旁挂文件上传失败，保留热缓存与现有指针', {
            status: uploadResp.status,
            filename: newFilename,
          });
        }
        return;
      }

      // Step 2 (COW): 原子更新 extension_settings 中的轻量指针
      setPointer(chatHash, newFilename);
      lastError = null;
      logger?.debug('cache', '已通过 COW 落盘独立聊天旁挂文件', {
        chatHash,
        filename: newFilename,
        floors: Object.keys(archive.floors).length,
      });

      // Step 3 (COW): 异步删除旧版本文件（清理失败不影响主流程）
      if (oldFilename !== null && oldFilename !== newFilename) {
        void fetchImpl('/api/files/delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...csrfHeaders,
          },
          body: JSON.stringify({
            path: `/user/files/${oldFilename}`,
          }),
        }).catch((err) => {
          logger?.debug('cache', '异步清理旧版本旁挂文件失败（可忽略）', {
            oldFilename,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      markBackendUnavailable(msg);
    }
  }

  function enqueuePersist(chatIdentity: string): Promise<void> {
    const prev = writeChains.get(chatIdentity) ?? Promise.resolve();
    const next = prev.then(() => persistArchiveCow(chatIdentity));
    writeChains.set(chatIdentity, next);
    return next;
  }

  function schedulePersist(chatIdentity: string, immediate: boolean): Promise<void> {
    dirtyChats.add(chatIdentity);
    const existingTimer = debounceTimers.get(chatIdentity);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      debounceTimers.delete(chatIdentity);
    }
    if (immediate || debounceMs <= 0) {
      return enqueuePersist(chatIdentity);
    }
    const timer = setTimeout(() => {
      debounceTimers.delete(chatIdentity);
      void enqueuePersist(chatIdentity);
    }, debounceMs);
    debounceTimers.set(chatIdentity, timer);
    return Promise.resolve();
  }

  async function loadArchive(chatIdentity: string): Promise<ChatSidecarArchive | null> {
    const cleanId = chatIdentity.trim() || 'standalone:default';
    const cached = memoryArchives.get(cleanId);
    if (cached !== undefined) {
      return cached;
    }
    if (fileBackendUnavailable) {
      return null;
    }
    const chatHash = computeChatHash(cleanId);
    const filename = getPointers()[chatHash];
    if (!filename) {
      return null;
    }
    const fetchImpl = getFetch();
    if (fetchImpl === null) {
      markBackendUnavailable('缺少可用 fetch 实现');
      return null;
    }
    try {
      const resp = await fetchImpl(`/user/files/${encodeURIComponent(filename)}`, {
        method: 'GET',
        cache: 'no-store',
        headers: getHeaders(),
      });
      if (!resp.ok) {
        if (resp.status === 403 || resp.status === 405) {
          markBackendUnavailable(`HTTP ${resp.status} on /user/files/${filename}`);
        } else {
          logger?.warn('cache', '读取旁挂归档文件未命中或不可用', {
            status: resp.status,
            filename,
          });
        }
        return null;
      }
      const raw: unknown = await resp.json();
      if (!isValidChatSidecarArchive(raw)) {
        logger?.warn('cache', '旁挂归档文件格式校验失败，忽略损坏文件', { filename });
        return null;
      }
      const normalized = normalizeChatSidecarArchive(raw);
      memoryArchives.set(cleanId, normalized);
      seqByChatHash.set(chatHash, parseSeqFromFilename(filename));
      return normalized;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      markBackendUnavailable(msg);
      return null;
    }
  }

  async function hydrateCache(
    chatIdentity: string,
    cache: FloorDirectorCache,
  ): Promise<{ readonly archive: ChatSidecarArchive | null; readonly hydratedCount: number }> {
    const cleanId = chatIdentity.trim() || 'standalone:default';
    const archive = await loadArchive(cleanId);
    if (archive === null) {
      return { archive: null, hydratedCount: 0 };
    }
    let hydratedCount = 0;
    const floors = Object.values(archive.floors).sort((a, b) => a.mesId - b.mesId);
    for (const floor of floors) {
      const entry = sidecarFloorToCacheEntry(cleanId, floor);
      const existing = await cache.get(entry.key);
      if (existing === null) {
        await cache.put(entry, cleanId);
        hydratedCount += 1;
      }
    }
    if (hydratedCount > 0) {
      logger?.info('cache', '已从独立旁挂文件水合恢复 IndexedDB 热缓存', {
        chatIdentity: cleanId,
        hydratedCount,
      });
    }
    return { archive, hydratedCount };
  }

  return {
    getBackendStatus(chatIdentity) {
      const chatHash = computeChatHash(chatIdentity);
      const pointerFilename = getPointers()[chatHash] ?? null;
      return {
        backend: fileBackendUnavailable ? 'indexeddb-only' : 'tavern-files',
        available: !fileBackendUnavailable,
        pointerFilename,
        lastError,
      };
    },
    isFileBackendUnavailable() {
      return fileBackendUnavailable;
    },
    getCachedArchive(chatIdentity) {
      return memoryArchives.get(chatIdentity.trim() || 'standalone:default') ?? null;
    },
    loadArchive,
    hydrateCache,
    getPortraitOverrides(chatIdentity) {
      const archive = memoryArchives.get(chatIdentity.trim() || 'standalone:default');
      return archive?.portraitOverrides ?? { characterLocks: {} };
    },
    async upsertFloor(chatIdentity, floor, upsertOptions) {
      const cleanId = chatIdentity.trim() || 'standalone:default';
      const base = (await loadArchive(cleanId)) ?? ensureArchiveInMemory(cleanId);
      const next: ChatSidecarArchive = {
        ...base,
        updatedAt: new Date(nowFn()).toISOString(),
        floors: {
          ...base.floors,
          [String(floor.mesId)]: {
            ...floor,
            lastBeatIndex: Math.max(0, Math.trunc(floor.lastBeatIndex)),
          },
        },
      };
      memoryArchives.set(cleanId, next);
      await schedulePersist(cleanId, upsertOptions?.immediate === true);
    },
    updateFloorBeatIndex(chatIdentity, mesId, beatIndex, cache, cacheKey) {
      const cleanId = chatIdentity.trim() || 'standalone:default';
      const normalizedBeat = Math.max(0, Math.trunc(beatIndex));
      const existing = memoryArchives.get(cleanId);
      const floorKey = String(mesId);
      const floor = existing?.floors[floorKey];
      if (existing !== undefined && floor !== undefined && floor.lastBeatIndex !== normalizedBeat) {
        const next: ChatSidecarArchive = {
          ...existing,
          updatedAt: new Date(nowFn()).toISOString(),
          floors: {
            ...existing.floors,
            [floorKey]: {
              ...floor,
              lastBeatIndex: normalizedBeat,
            },
          },
        };
        memoryArchives.set(cleanId, next);
        // 阅读进度仅记入内存与 IndexedDB 热缓存并标脏，绝不在翻句期间反复触发 /api/files COW 上传删旧；
        // 统一在退出剧场、切换聊天或页面卸载 flush() 时合并落盘 1 次。
        dirtyChats.add(cleanId);
      }
      if (cache !== undefined && cacheKey !== undefined && !disposed) {
        const prev = pendingBeatCacheWrites.get(cacheKey);
        if (prev?.timer !== null && prev !== undefined) {
          clearTimeout(prev.timer);
        }
        const entry = {
          chatIdentity: cleanId,
          cache,
          cacheKey,
          beatIndex: normalizedBeat,
          timer: setTimeout(() => {
            void flushBeatCacheWrite(cacheKey);
          }, beatCacheDebounceMs),
        };
        pendingBeatCacheWrites.set(cacheKey, entry);
      }
    },
    async updatePortraitOverrides(chatIdentity, overrides, updateOptions) {
      const cleanId = chatIdentity.trim() || 'standalone:default';
      const normalizedOverrides = normalizePortraitOverrides(overrides);
      const base = (await loadArchive(cleanId)) ?? ensureArchiveInMemory(cleanId);
      const next: ChatSidecarArchive = {
        ...base,
        updatedAt: new Date(nowFn()).toISOString(),
        portraitOverrides: normalizedOverrides,
      };
      memoryArchives.set(cleanId, next);
      await schedulePersist(cleanId, updateOptions?.immediate !== false);
      return normalizedOverrides;
    },
    async deleteFloorsFromMesId(chatIdentity, fromMesId) {
      const cleanId = chatIdentity.trim() || 'standalone:default';
      const existing = memoryArchives.get(cleanId);
      if (existing === undefined) return;
      const nextFloors: Record<string, ChatSidecarFloorRecord> = {};
      let removed = false;
      for (const [k, floor] of Object.entries(existing.floors)) {
        if (floor.mesId >= fromMesId) {
          removed = true;
          continue;
        }
        nextFloors[k] = floor;
      }
      if (!removed) return;
      memoryArchives.set(cleanId, {
        ...existing,
        updatedAt: new Date(nowFn()).toISOString(),
        floors: nextFloors,
      });
      await schedulePersist(cleanId, false);
    },
    async flush(chatIdentity) {
      const filterChatId =
        chatIdentity !== undefined ? chatIdentity.trim() || 'standalone:default' : null;
      const targets =
        filterChatId !== null
          ? [filterChatId]
          : [...new Set([...dirtyChats, ...debounceTimers.keys()])];
      const promises: Promise<void>[] = [];
      for (const [cacheKey, pending] of [...pendingBeatCacheWrites.entries()]) {
        if (filterChatId === null || pending.chatIdentity === filterChatId) {
          promises.push(flushBeatCacheWrite(cacheKey));
        }
      }
      for (const id of targets) {
        const timer = debounceTimers.get(id);
        if (timer !== undefined) {
          clearTimeout(timer);
          debounceTimers.delete(id);
        }
        if (dirtyChats.has(id)) {
          promises.push(enqueuePersist(id));
        } else {
          const inflight = writeChains.get(id);
          if (inflight !== undefined) {
            promises.push(inflight);
          }
        }
      }
      await Promise.all(promises);
    },
    async exportArchiveJson(chatIdentity, cache) {
      const cleanId = chatIdentity.trim() || 'standalone:default';
      const base = (await loadArchive(cleanId)) ?? createEmptyChatSidecarArchive(cleanId);
      const mergedFloors: Record<string, ChatSidecarFloorRecord> = { ...base.floors };
      if (cache !== undefined) {
        const cachedEntries = await cache.listByChat(cleanId);
        for (const entry of cachedEntries) {
          const key = String(entry.mesId);
          if (mergedFloors[key] === undefined) {
            mergedFloors[key] = cacheEntryToSidecarFloor(entry);
          }
        }
      }
      const exported: ChatSidecarArchive = {
        ...base,
        chatIdentity: cleanId,
        chatHash: computeChatHash(cleanId),
        updatedAt: new Date(nowFn()).toISOString(),
        floors: mergedFloors,
      };
      return JSON.stringify(exported, null, 2);
    },
    async importArchiveJson(rawJson, cache, overrideChatIdentity) {
      const parsed: unknown = JSON.parse(rawJson);
      if (!isValidChatSidecarArchive(parsed)) {
        throw new Error('导入失败：不是合法的方舟剧场独立归档 JSON（需 schemaVersion=1）');
      }
      const normalized = normalizeChatSidecarArchive(parsed);
      const targetChatId = overrideChatIdentity?.trim() || normalized.chatIdentity;
      const adapted: ChatSidecarArchive = {
        ...normalized,
        chatIdentity: targetChatId,
        chatHash: computeChatHash(targetChatId),
        updatedAt: new Date(nowFn()).toISOString(),
      };
      memoryArchives.set(targetChatId, adapted);
      let hydratedCount = 0;
      for (const floor of Object.values(adapted.floors).sort((a, b) => a.mesId - b.mesId)) {
        await cache.put(sidecarFloorToCacheEntry(targetChatId, floor), targetChatId);
        hydratedCount += 1;
      }
      await schedulePersist(targetChatId, true);
      return { archive: adapted, hydratedCount };
    },
    dispose() {
      disposed = true;
      for (const timer of debounceTimers.values()) {
        clearTimeout(timer);
      }
      debounceTimers.clear();
      for (const pending of pendingBeatCacheWrites.values()) {
        if (pending.timer !== null) {
          clearTimeout(pending.timer);
        }
      }
      pendingBeatCacheWrites.clear();
      dirtyChats.clear();
    },
  };
}

export interface UploadUserPortraitResult {
  readonly url: string;
  readonly storage: 'tavern-files' | 'data-url';
  readonly bytes: number;
  readonly autoFrame?: CustomPortraitAutoFrame;
  readonly bgRemoved?: boolean;
}

export interface UploadUserPortraitOptions {
  readonly win?: Window | null;
  readonly fetchImpl?: typeof fetch;
  readonly getRequestHeaders?: () => Record<string, string>;
  readonly maxDimension?: number;
  readonly removeSolidBg?: boolean;
}

const MAX_PORTRAIT_INPUT_BYTES = 12 * 1024 * 1024;
const DEFAULT_PORTRAIT_MAX_DIM = 1024;

function bytesToBase64Chunked(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    let binary = '';
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j] ?? 0);
    }
    parts.push(binary);
  }
  return btoa(parts.join(''));
}

async function readFileAsDataUrl(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
          resolve(reader.result);
        } else {
          reject(new Error('读取图片失败：内容不是有效的图片 Data URL'));
        }
      };
      reader.onerror = () => reject(new Error('读取本地图片文件失败'));
      reader.readAsDataURL(file);
    });
  }
  const buf = await file.arrayBuffer();
  const mime = file.type?.startsWith('image/') ? file.type : 'image/png';
  return `data:${mime};base64,${bytesToBase64Chunked(new Uint8Array(buf))}`;
}

interface ProcessedPortraitResult {
  readonly dataUrl: string;
  readonly autoFrame?: CustomPortraitAutoFrame;
  readonly bgRemoved?: boolean;
}

async function processPortraitDataUrl(
  rawDataUrl: string,
  maxDimension: number,
  win?: Window | null,
  removeSolidBg = false,
): Promise<ProcessedPortraitResult> {
  const targetDoc = win?.document ?? (typeof document !== 'undefined' ? document : null);
  if (targetDoc === null) {
    return { dataUrl: rawDataUrl };
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = targetDoc.createElement('img');
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片解码失败'));
      el.src = rawDataUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW <= 0 || natH <= 0) {
      return { dataUrl: rawDataUrl };
    }

    // 离屏解码至工作画布（大尺寸先限幅至 2048px 防止移动端 OOM）
    const workScale = Math.min(1, 2048 / Math.max(natW, natH));
    const workW = Math.max(1, Math.round(natW * workScale));
    const workH = Math.max(1, Math.round(natH * workScale));
    const workCanvas = targetDoc.createElement('canvas');
    workCanvas.width = workW;
    workCanvas.height = workH;
    const workCtx = workCanvas.getContext('2d');
    if (workCtx === null) {
      return { dataUrl: rawDataUrl };
    }
    workCtx.clearRect(0, 0, workW, workH);
    workCtx.drawImage(img, 0, 0, workW, workH);

    let cropX = 0;
    let cropY = 0;
    let cropW = workW;
    let cropH = workH;
    let autoFrame: CustomPortraitAutoFrame | undefined;
    let bgRemoved = false;

    try {
      if (typeof workCtx.getImageData === 'function') {
        const imgData = workCtx.getImageData(0, 0, workW, workH);
        if (imgData && imgData.data.length >= workW * workH * 4) {
          if (removeSolidBg) {
            const bgRes = removeSolidBackgroundRgba(imgData.data, workW, workH);
            if (bgRes.removedPixels > 0 && typeof workCtx.putImageData === 'function') {
              workCtx.putImageData(imgData, 0, 0);
              bgRemoved = true;
            }
          }
          const analysis = analyzePortraitAutoFrame(imgData.data, workW, workH);
          cropX = analysis.cropRect.x;
          cropY = analysis.cropRect.y;
          cropW = analysis.cropRect.w;
          cropH = analysis.cropRect.h;
          autoFrame = analysis.autoFrame;
        }
      }
    } catch {
      // 无真实 2D 像素读回能力时（如 happy-dom 或受限环境）安全降级
    }

    const outScale = Math.min(1, maxDimension / Math.max(cropW, cropH));
    const dstW = Math.max(1, Math.round(cropW * outScale));
    const dstH = Math.max(1, Math.round(cropH * outScale));
    const outCanvas = targetDoc.createElement('canvas');
    outCanvas.width = dstW;
    outCanvas.height = dstH;
    const outCtx = outCanvas.getContext('2d');
    if (outCtx === null) {
      return {
        dataUrl: rawDataUrl,
        ...(autoFrame === undefined ? {} : { autoFrame }),
        ...(bgRemoved ? { bgRemoved: true } : {}),
      };
    }
    outCtx.clearRect(0, 0, dstW, dstH);
    outCtx.drawImage(workCanvas, cropX, cropY, cropW, cropH, 0, 0, dstW, dstH);
    const webp = outCanvas.toDataURL('image/webp', 0.9);
    const encoded = webp.startsWith('data:image/webp;base64,')
      ? webp
      : outCanvas.toDataURL('image/png');
    return {
      dataUrl: encoded.startsWith('data:image/') ? encoded : rawDataUrl,
      ...(autoFrame === undefined ? {} : { autoFrame }),
      ...(bgRemoved ? { bgRemoved: true } : {}),
    };
  } catch {
    return { dataUrl: rawDataUrl };
  }
}

function parseImageDataUrl(
  dataUrl: string,
): { readonly ext: string; readonly base64: string } | null {
  const match = /^data:image\/([a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/u.exec(dataUrl.trim());
  if (!match?.[1] || !match[2]) {
    return null;
  }
  const subtype = match[1].toLowerCase();
  const ext =
    subtype === 'webp'
      ? 'webp'
      : subtype === 'jpeg' || subtype === 'jpg'
        ? 'jpg'
        : subtype === 'gif'
          ? 'gif'
          : 'png';
  return {
    ext,
    base64: match[2].replace(/\s+/gu, ''),
  };
}

/**
 * 将用户选择的本地立绘图片缩放压缩后永久化存储：
 * - 优先通过 SillyTavern 原生 `/api/files/upload` 写入 `/user/files/ark_user_portrait_<hash>.<ext>`（零膨胀）；
 * - 宿主不支持 `/api/files/upload` 时优雅降级为压缩后的 `data:image/...;base64,...` 随本聊旁挂配置持久保存。
 */
export async function uploadUserPortraitFile(
  file: File,
  options: UploadUserPortraitOptions = {},
): Promise<UploadUserPortraitResult> {
  const isImageMime = file.type.startsWith('image/');
  const isImageName = /\.(?:png|webp|jpe?g|gif)$/iu.test(file.name);
  if (!isImageMime && !isImageName) {
    throw new Error('请选择 PNG / WebP / JPG 格式的本地图片文件');
  }
  if (file.size > MAX_PORTRAIT_INPUT_BYTES) {
    throw new Error('图片体积超过 12 MB，请先裁剪或压缩后再上传');
  }
  const rawDataUrl = await readFileAsDataUrl(file);
  const maxDim = Math.max(256, Math.min(2048, options.maxDimension ?? DEFAULT_PORTRAIT_MAX_DIM));
  const processed = await processPortraitDataUrl(
    rawDataUrl,
    maxDim,
    options.win,
    options.removeSolidBg === true,
  );
  const finalDataUrl = processed.dataUrl;
  const parsed = parseImageDataUrl(finalDataUrl);
  if (parsed === null) {
    throw new Error('无法解析所选图片内容');
  }
  const approxBytes = Math.floor((parsed.base64.length * 3) / 4);
  const metaTail = {
    ...(processed.autoFrame === undefined ? {} : { autoFrame: processed.autoFrame }),
    ...(processed.bgRemoved ? { bgRemoved: true } : {}),
  };

  const fetchImpl = options.fetchImpl ?? resolveDefaultFetch(options.win);
  const detectedCtx = options.fetchImpl === undefined ? getStContext(options.win) : null;
  const canTryTavernFiles =
    fetchImpl !== null &&
    (options.fetchImpl !== undefined ||
      (detectedCtx !== null && typeof detectedCtx.getRequestHeaders === 'function'));

  if (canTryTavernFiles && fetchImpl !== null) {
    const hash = hashFloorText(parsed.base64);
    const filename = `ark_user_portrait_${hash}.${parsed.ext}`;
    const csrfHeaders = options.getRequestHeaders?.() ?? readStRequestHeaders(options.win);
    try {
      const resp = await fetchImpl('/api/files/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...csrfHeaders,
        },
        body: JSON.stringify({
          name: filename,
          data: parsed.base64,
        }),
      });
      if (resp.ok) {
        return {
          url: `/user/files/${filename}`,
          storage: 'tavern-files',
          bytes: approxBytes,
          ...metaTail,
        };
      }
    } catch {
      // 宿主接口不可用时自动回退 data URL
    }
  }

  return {
    url: finalDataUrl,
    storage: 'data-url',
    bytes: approxBytes,
    ...metaTail,
  };
}
