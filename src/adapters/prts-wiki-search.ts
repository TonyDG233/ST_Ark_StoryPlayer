/**
 * PRTS Wiki 在线只读检索适配层（辅助未打标 BGM / SFX 等素材查验）：
 * - 对接 PRTS Wiki MediaWiki API（`origin=*`）并支持本地同源代理 `/api/prts-wiki/search` 兜底；
 * - 硬护栏：5000ms 超时熔断、HTML 噪声清洗与返回字符严格截断、失败平滑降级绝不阻塞演出；
 * - 持久化缓存：命中结果写入独立 IndexedDB（降级内存 Map），同一素材一次查验永久 0ms 复用。
 */

export interface PrtsWikiHit {
  readonly title: string;
  readonly snippet: string;
  readonly url: string;
}

export interface PrtsWikiSearchResult {
  readonly query: string;
  readonly effectiveQuery: string;
  readonly assetKey?: string;
  readonly cached: boolean;
  readonly unavailable?: boolean;
  readonly note?: string;
  readonly hits: readonly PrtsWikiHit[];
}

export interface PrtsWikiCacheEntry {
  readonly cacheKey: string;
  readonly result: PrtsWikiSearchResult;
  readonly updatedAt: string;
}

export interface PrtsWikiSearchOptions {
  readonly query: string;
  readonly assetKey?: string;
  readonly limit?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  /** 可选本地同源转发代理路径（如 `/api/prts-wiki/search`），直连失败时作为兜底。 */
  readonly proxyPath?: string | null;
  readonly indexedDB?: IDBFactory | null;
}

const PRTS_API_ENDPOINT = 'https://prts.wiki/api.php';
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_HITS = 3;
const MAX_SNIPPET_CHARS = 180;
const MAX_TOTAL_SNIPPET_CHARS = 640;

const DB_NAME = 'ark-story-player-prts-wiki-cache';
const DB_VERSION = 1;
const STORE_NAME = 'wiki_hits';

const memoryCache = new Map<string, PrtsWikiCacheEntry>();

function stripWikiHtml(raw: string): string {
  return raw
    .replace(/<[^>]+>/gu, '')
    .replace(/&quot;/gu, '"')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** 从内部音频/素材键（如 `m_sys_act1mainss` / `m_bat_act17side_01`）提炼辅助检索词。 */
export function derivePrtsSearchHints(assetKey?: string): string {
  if (assetKey === undefined || assetKey.trim().length === 0) {
    return '';
  }
  const clean = assetKey.trim().toLowerCase();
  const hints: string[] = [];
  if (clean.includes('_bat_') || clean.startsWith('m_bat')) hints.push('战斗音乐');
  else if (clean.includes('_sys_') || clean.includes('_dia_')) hints.push('剧情音乐');
  else if (clean.includes('sfx') || clean.startsWith('p_')) hints.push('音效');

  const actMatch = /(act\d+[a-z]*|main\d*|story\d*|ss\d*)/u.exec(clean);
  if (actMatch?.[1]) {
    hints.push(actMatch[1]);
  }
  hints.push(assetKey.trim());
  return [...new Set(hints)].join(' ');
}

function normalizeCacheKey(query: string, assetKey?: string): string {
  const keyPart = assetKey?.trim().toLowerCase();
  if (keyPart && keyPart.length > 0) {
    return `asset:${keyPart}`;
  }
  return `q:${query.trim().toLowerCase()}`;
}

function openWikiDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'cacheKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('PRTS Wiki IndexedDB 打开失败'));
  });
}

async function readCachedWikiEntry(
  cacheKey: string,
  idb: IDBFactory | null,
): Promise<PrtsWikiCacheEntry | null> {
  const mem = memoryCache.get(cacheKey);
  if (mem !== undefined) {
    return mem;
  }
  if (idb === null) {
    return null;
  }
  try {
    const db = await openWikiDb(idb);
    const tx = db.transaction(STORE_NAME, 'readonly');
    const found = await new Promise<PrtsWikiCacheEntry | undefined>((resolve, reject) => {
      const req = tx.objectStore(STORE_NAME).get(cacheKey);
      req.onsuccess = () => resolve(req.result as PrtsWikiCacheEntry | undefined);
      req.onerror = () => reject(req.error ?? new Error('读取失败'));
    });
    if (found !== undefined) {
      memoryCache.set(cacheKey, found);
      return found;
    }
  } catch {
    // 忽略受限存储
  }
  return null;
}

async function writeCachedWikiEntry(
  entry: PrtsWikiCacheEntry,
  idb: IDBFactory | null,
): Promise<void> {
  memoryCache.set(entry.cacheKey, entry);
  if (idb === null) {
    return;
  }
  try {
    const db = await openWikiDb(idb);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await new Promise<void>((resolve, reject) => {
      const req = tx.objectStore(STORE_NAME).put(entry);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('写入失败'));
    });
  } catch {
    // 降级保留内存缓存
  }
}

interface MediaWikiSearchResponse {
  query?: {
    search?: Array<{
      title?: string;
      snippet?: string;
    }>;
  };
}

function parseMediaWikiHits(payload: unknown, limit: number): PrtsWikiHit[] {
  const rawList = (payload as MediaWikiSearchResponse | null)?.query?.search;
  if (!Array.isArray(rawList)) {
    return [];
  }
  const hits: PrtsWikiHit[] = [];
  let accChars = 0;
  for (const item of rawList) {
    if (hits.length >= limit) break;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (title.length === 0) continue;
    const rawSnippet = typeof item?.snippet === 'string' ? stripWikiHtml(item.snippet) : '';
    const snippet =
      rawSnippet.length > MAX_SNIPPET_CHARS
        ? `${rawSnippet.slice(0, MAX_SNIPPET_CHARS)}…`
        : rawSnippet;
    if (accChars + snippet.length > MAX_TOTAL_SNIPPET_CHARS && hits.length > 0) {
      break;
    }
    accChars += snippet.length;
    hits.push({
      title,
      snippet,
      url: `https://prts.wiki/w/${encodeURIComponent(title.replace(/ /gu, '_'))}`,
    });
  }
  return hits;
}

async function fetchWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: 'GET',
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export function clearPrtsWikiMemoryCache(): void {
  memoryCache.clear();
}

/**
 * 执行 PRTS Wiki 只读检索（带持久化缓存、5000ms 超时熔断、长度硬截断与零阻断降级）。
 */
export async function searchPrtsWiki(
  options: PrtsWikiSearchOptions,
): Promise<PrtsWikiSearchResult> {
  const rawQuery = options.query.trim();
  const assetKey = options.assetKey?.trim();
  const primaryQuery = rawQuery.length > 0 ? rawQuery : (assetKey ?? '');
  const hintQuery = derivePrtsSearchHints(assetKey);
  const fallbackQuery =
    rawQuery.length > 0
      ? hintQuery.length > 0 && !rawQuery.toLowerCase().includes((assetKey ?? '').toLowerCase())
        ? `${rawQuery} ${hintQuery}`.trim()
        : ''
      : hintQuery !== primaryQuery
        ? hintQuery
        : '';

  if (primaryQuery.length === 0) {
    return {
      query: rawQuery,
      effectiveQuery: '',
      ...(assetKey ? { assetKey } : {}),
      cached: false,
      unavailable: true,
      note: 'query 与 assetKey 均为空',
      hits: [],
    };
  }

  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? MAX_HITS), MAX_HITS));
  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 10_000));
  const idb =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis.indexedDB !== 'undefined'
        ? globalThis.indexedDB
        : null;
  const cacheKey = normalizeCacheKey(rawQuery, assetKey);

  const cached = await readCachedWikiEntry(cacheKey, idb);
  if (cached !== null) {
    return { ...cached.result, cached: true };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const queryAttempts = fallbackQuery.length > 0 ? [primaryQuery, fallbackQuery] : [primaryQuery];

  let lastError = '';
  let anySucceeded = false;
  let finalEffectiveQuery = primaryQuery;

  for (const attemptQuery of queryAttempts) {
    finalEffectiveQuery = attemptQuery;
    const encoded = encodeURIComponent(attemptQuery);
    const directUrl = `${PRTS_API_ENDPOINT}?action=query&list=search&srsearch=${encoded}&srlimit=${limit}&utf8=1&format=json&origin=*`;
    const urlsToTry: string[] = [directUrl];
    if (typeof options.proxyPath === 'string' && options.proxyPath.trim().length > 0) {
      const sep = options.proxyPath.includes('?') ? '&' : '?';
      urlsToTry.push(`${options.proxyPath}${sep}q=${encoded}&limit=${limit}`);
    }

    for (const url of urlsToTry) {
      try {
        const payload = await fetchWithTimeout(url, fetchImpl, timeoutMs);
        anySucceeded = true;
        const hits = parseMediaWikiHits(payload, limit);
        if (hits.length > 0) {
          const result: PrtsWikiSearchResult = {
            query: rawQuery,
            effectiveQuery: attemptQuery,
            ...(assetKey ? { assetKey } : {}),
            cached: false,
            hits,
          };
          await writeCachedWikiEntry(
            { cacheKey, result, updatedAt: new Date().toISOString() },
            idb,
          );
          return result;
        }
        break;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  if (anySucceeded) {
    return {
      query: rawQuery,
      effectiveQuery: finalEffectiveQuery,
      ...(assetKey ? { assetKey } : {}),
      cached: false,
      hits: [],
      note: 'PRTS Wiki 未检索到直接匹配条目，请按素材命名与场景氛围合理推断。',
    };
  }

  return {
    query: rawQuery,
    effectiveQuery: primaryQuery,
    ...(assetKey ? { assetKey } : {}),
    cached: false,
    unavailable: true,
    note: `PRTS Wiki 检索超时或不可达（${lastError || 'network'}），已降级继续演出，请依据现有 key 与上下文合理挑选。`,
    hits: [],
  };
}
