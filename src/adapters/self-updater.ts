/**
 * 内置多源检查更新与双端一键原地更新适配器：
 * - 零侵入：仅在用户开启静默检查或手动点击时请求多源 CDN `version.json`；
 * - 强校验：覆盖脚本前进行 SHA-256 完整性核验与结构检查，拒绝半截包或损坏 JSON；
 * - 双端适配：酒馆助手模式递归穿透 `ScriptFolder` 原地替换并保留用户设置；
 *   SillyTavern 原生扩展模式走 `TavernHelper.updateExtension` 或 `/api/extensions/update`；
 * - 优雅降级：脚本树 API 缺失或未命中时返回 `fallbackDownload` 供 UI 触发本地下载。
 */

import { getStContext, readStRequestHeaders } from './st-host';

export const UPDATE_CHECK_CACHE_KEY = 'ark_story_player_update_check_v1';
export const UPDATE_CHECK_COOLDOWN_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_TAVERN_HELPER_SCRIPT_ID = '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100';
export const DEFAULT_TAVERN_HELPER_FILENAME = 'ark-story-player.tavernhelper.json';
export const DEFAULT_RELEASE_URL =
  'https://github.com/TonyDG233/ST_Ark_StoryPlayer/releases/latest';
export const JSDELIVR_PACKAGE_METADATA_URL =
  'https://data.jsdelivr.com/v1/packages/gh/TonyDG233/ST_Ark_StoryPlayer';

const REPO_SLUG = 'TonyDG233/ST_Ark_StoryPlayer';
const RELEASE_TAG_PATTERN = /^release-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u;

export const DEFAULT_VERSION_CHECK_URLS: readonly string[] = [
  `https://raw.githubusercontent.com/${REPO_SLUG}/release/version.json`,
  `https://fastly.jsdelivr.net/gh/${REPO_SLUG}@release/version.json`,
  `https://gcore.jsdelivr.net/gh/${REPO_SLUG}@release/version.json`,
];

export type TavernHelperScriptScope = 'global' | 'character' | 'preset';

export interface RemoteVersionManifest {
  readonly version: string;
  readonly releasedAt?: string;
  readonly releaseUrl?: string;
  readonly tavernHelperFilename?: string;
  readonly tavernHelperSha256?: string;
  readonly tavernHelperBytes?: number;
  readonly changelog: readonly string[];
}

export type UpdateCheckResult =
  | {
      readonly ok: true;
      readonly hasUpdate: boolean;
      readonly currentVersion: string;
      readonly remote: RemoteVersionManifest;
      readonly sourceUrl: string;
      readonly fromCache: boolean;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type ApplyUpdateResult =
  | {
      readonly ok: true;
      readonly mode: 'tavernhelper-inplace';
      readonly shouldReload: true;
      readonly updatedVersion: string;
      readonly scope: TavernHelperScriptScope;
    }
  | {
      readonly ok: true;
      readonly mode: 'st-extension-inplace';
      readonly shouldReload: true;
      readonly updatedVersion: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly releaseUrl?: string;
      readonly fallbackDownload?: {
        readonly filename: string;
        readonly content: string;
      };
    };

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

function parseSemverParts(input: string): ParsedSemver {
  const cleaned = input.trim().replace(/^v/iu, '').split('+')[0] ?? '';
  const dashIdx = cleaned.indexOf('-');
  const coreStr = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const preStr = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
  const coreParts = coreStr.split('.');
  const toInt = (part: string | undefined): number => {
    if (part === undefined || !/^\d+$/u.test(part)) {
      return 0;
    }
    return Number.parseInt(part, 10);
  };
  const prerelease = preStr.length > 0 ? preStr.split('.').filter((token) => token.length > 0) : [];
  return {
    major: toInt(coreParts[0]),
    minor: toInt(coreParts[1]),
    patch: toInt(coreParts[2]),
    prerelease,
  };
}

/**
 * 纯 SemVer 比较：剥离前导 `v`，支持 `x.y.z` 与 `-beta.1` 预发布号。
 * 返回 `-1`（a < b）、`0`（a === b）或 `1`（a > b）。
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (aHasPre && !bHasPre) return -1;
  if (!aHasPre && bHasPre) return 1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const aNum = /^\d+$/u.test(idA);
    const bNum = /^\d+$/u.test(idB);
    if (aNum && bNum) {
      const nA = Number.parseInt(idA, 10);
      const nB = Number.parseInt(idB, 10);
      if (nA !== nB) return nA < nB ? -1 : 1;
    } else if (aNum && !bNum) {
      return -1;
    } else if (!aNum && bNum) {
      return 1;
    } else {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

export function parseRemoteVersionManifest(raw: unknown): RemoteVersionManifest | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (version.length === 0) {
    return null;
  }
  const releasedAt =
    typeof obj.releasedAt === 'string' && obj.releasedAt.trim().length > 0
      ? obj.releasedAt.trim()
      : undefined;
  const releaseUrl =
    typeof obj.releaseUrl === 'string' && obj.releaseUrl.trim().length > 0
      ? obj.releaseUrl.trim()
      : undefined;
  const tavernHelperFilename =
    typeof obj.tavernHelperFilename === 'string' && obj.tavernHelperFilename.trim().length > 0
      ? obj.tavernHelperFilename.trim()
      : undefined;
  const rawSha =
    typeof obj.tavernHelperSha256 === 'string' ? obj.tavernHelperSha256.trim().toLowerCase() : '';
  const tavernHelperSha256 = /^[0-9a-f]{64}$/u.test(rawSha) ? rawSha : undefined;
  const tavernHelperBytes =
    typeof obj.tavernHelperBytes === 'number' &&
    Number.isFinite(obj.tavernHelperBytes) &&
    obj.tavernHelperBytes > 0
      ? Math.trunc(obj.tavernHelperBytes)
      : undefined;
  const changelog = Array.isArray(obj.changelog)
    ? obj.changelog
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];

  return {
    version,
    ...(releasedAt === undefined ? {} : { releasedAt }),
    ...(releaseUrl === undefined ? {} : { releaseUrl }),
    ...(tavernHelperFilename === undefined ? {} : { tavernHelperFilename }),
    ...(tavernHelperSha256 === undefined ? {} : { tavernHelperSha256 }),
    ...(tavernHelperBytes === undefined ? {} : { tavernHelperBytes }),
    changelog,
  };
}

async function fetchTextWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string }
> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    if (controller !== null && timeoutMs > 0) {
      timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);
    }
    const resp = await fetchImpl(url, {
      cache: 'no-store',
      ...(controller !== null ? { signal: controller.signal } : {}),
    });
    if (!resp.ok) {
      return { ok: false, error: `HTTP ${resp.status}` };
    }
    const text = await resp.text();
    return { ok: true, text };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

interface CachedUpdateCheckRecord {
  readonly checkedAt: number;
  readonly sourceUrl: string;
  readonly remote: RemoteVersionManifest;
}

function readCachedUpdateCheck(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): CachedUpdateCheckRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UPDATE_CHECK_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const checkedAt =
      typeof obj.checkedAt === 'number' && Number.isFinite(obj.checkedAt) ? obj.checkedAt : 0;
    const sourceUrl = typeof obj.sourceUrl === 'string' ? obj.sourceUrl : '';
    const remote = parseRemoteVersionManifest(obj.remote);
    if (checkedAt <= 0 || sourceUrl.length === 0 || remote === null) {
      return null;
    }
    return { checkedAt, sourceUrl, remote };
  } catch {
    return null;
  }
}

function writeCachedUpdateCheck(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  record: CachedUpdateCheckRecord,
): void {
  if (!storage) return;
  try {
    storage.setItem(UPDATE_CHECK_CACHE_KEY, JSON.stringify(record));
  } catch {
    // 忽略无痕/受限存储写入异常
  }
}

export interface CheckForPluginUpdateOptions {
  readonly currentVersion: string;
  readonly force?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly sourceUrls?: readonly string[];
  readonly timeoutMs?: number;
  readonly cooldownMs?: number;
  readonly now?: () => number;
}

type ManifestProbeResult =
  | { readonly ok: true; readonly remote: RemoteVersionManifest; readonly sourceUrl: string }
  | { readonly ok: false; readonly error: string };

async function fetchManifestFromUrl(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ManifestProbeResult> {
  const res = await fetchTextWithTimeout(url, fetchImpl, timeoutMs);
  if (!res.ok) {
    return { ok: false, error: `${url}: ${res.error}` };
  }
  try {
    const parsed: unknown = JSON.parse(res.text);
    const remote = parseRemoteVersionManifest(parsed);
    if (remote === null) {
      return { ok: false, error: `${url}: version.json 格式无效` };
    }
    return { ok: true, remote, sourceUrl: url };
  } catch (error) {
    return {
      ok: false,
      error: `${url}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function extractHighestReleaseTag(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const versions = (raw as Record<string, unknown>).versions;
  if (!Array.isArray(versions)) {
    return null;
  }
  let bestTag: string | null = null;
  let bestVer = '';
  for (const item of versions) {
    const tag =
      typeof item === 'string'
        ? item.trim()
        : item !== null &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).version === 'string'
          ? String((item as Record<string, unknown>).version).trim()
          : '';
    const match = RELEASE_TAG_PATTERN.exec(tag);
    const ver = match?.[1];
    if (!ver) continue;
    if (bestTag === null || compareSemver(ver, bestVer) > 0) {
      bestTag = tag;
      bestVer = ver;
    }
  }
  return bestTag;
}

async function probeJsdelivrImmutableManifest(
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ManifestProbeResult> {
  const metaRes = await fetchTextWithTimeout(
    JSDELIVR_PACKAGE_METADATA_URL,
    fetchImpl,
    Math.min(timeoutMs, 3500),
  );
  if (!metaRes.ok) {
    return { ok: false, error: `${JSDELIVR_PACKAGE_METADATA_URL}: ${metaRes.error}` };
  }
  let latestTag: string | null = null;
  try {
    latestTag = extractHighestReleaseTag(JSON.parse(metaRes.text));
  } catch (error) {
    return {
      ok: false,
      error: `${JSDELIVR_PACKAGE_METADATA_URL}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (latestTag === null) {
    return { ok: false, error: `${JSDELIVR_PACKAGE_METADATA_URL}: 未发现 release-v* 标签` };
  }
  const tagUrls = [
    `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@${latestTag}/version.json`,
    `https://fastly.jsdelivr.net/gh/${REPO_SLUG}@${latestTag}/version.json`,
    `https://gcore.jsdelivr.net/gh/${REPO_SLUG}@${latestTag}/version.json`,
  ];
  let lastError = `${latestTag}: 不可达`;
  for (const url of tagUrls) {
    const res = await fetchManifestFromUrl(url, fetchImpl, timeoutMs);
    if (res.ok) {
      return res;
    }
    lastError = res.error;
  }
  return { ok: false, error: lastError };
}

export async function checkForPluginUpdate(
  options: CheckForPluginUpdateOptions,
): Promise<UpdateCheckResult> {
  const nowFn = options.now ?? (() => Date.now());
  const cooldownMs = options.cooldownMs ?? UPDATE_CHECK_COOLDOWN_MS;
  const timeoutMs = options.timeoutMs ?? 4000;
  const storage =
    options.storage !== undefined
      ? options.storage
      : typeof globalThis.localStorage !== 'undefined'
        ? globalThis.localStorage
        : null;

  if (options.force !== true) {
    const cached = readCachedUpdateCheck(storage);
    if (cached !== null && nowFn() - cached.checkedAt < cooldownMs) {
      return {
        ok: true,
        hasUpdate: compareSemver(cached.remote.version, options.currentVersion) > 0,
        currentVersion: options.currentVersion,
        remote: cached.remote,
        sourceUrl: cached.sourceUrl,
        fromCache: true,
      };
    }
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const probes: Promise<ManifestProbeResult>[] =
    options.sourceUrls !== undefined
      ? options.sourceUrls.map((url) => fetchManifestFromUrl(url, fetchImpl, timeoutMs))
      : [
          probeJsdelivrImmutableManifest(fetchImpl, timeoutMs),
          ...DEFAULT_VERSION_CHECK_URLS.map((url) =>
            fetchManifestFromUrl(url, fetchImpl, timeoutMs),
          ),
        ];

  const results = await Promise.all(probes);
  const errors: string[] = [];
  let best: { readonly remote: RemoteVersionManifest; readonly sourceUrl: string } | null = null;

  for (const res of results) {
    if (!res.ok) {
      errors.push(res.error);
      continue;
    }
    if (best === null || compareSemver(res.remote.version, best.remote.version) > 0) {
      best = { remote: res.remote, sourceUrl: res.sourceUrl };
    }
  }

  if (best !== null) {
    writeCachedUpdateCheck(storage, {
      checkedAt: nowFn(),
      sourceUrl: best.sourceUrl,
      remote: best.remote,
    });
    return {
      ok: true,
      hasUpdate: compareSemver(best.remote.version, options.currentVersion) > 0,
      currentVersion: options.currentVersion,
      remote: best.remote,
      sourceUrl: best.sourceUrl,
      fromCache: false,
    };
  }

  return {
    ok: false,
    error: errors.length > 0 ? `所有更新源均不可达（${errors[0]}）` : '未配置可用的更新源',
  };
}

/** 使用 Web Crypto Subtle 计算 UTF-8 文本的 64 位小写 SHA-256 摘要；环境不支持时返回 null。 */
export async function computeSha256Hex(text: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    return null;
  }
  try {
    const bytes = new TextEncoder().encode(text);
    const digest = await subtle.digest('SHA-256', bytes);
    const view = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < view.length; i += 1) {
      hex += (view[i] ?? 0).toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return null;
  }
}

/** 从 `<script src>` 根 URL 中提取 SillyTavern 扩展目录名。 */
export function extractStExtensionFolderName(scriptBaseUrl: string | null): string | null {
  if (typeof scriptBaseUrl !== 'string' || scriptBaseUrl.trim().length === 0) {
    return null;
  }
  const match = /(?:^|\/)scripts\/extensions\/(?:third-party\/)?([^/?#]+)/iu.exec(
    scriptBaseUrl.trim(),
  );
  const raw = match?.[1]?.trim() ?? '';
  if (raw.length === 0) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function buildTavernHelperDownloadUrls(
  filename: string,
  version?: string,
): readonly string[] {
  const safeName = encodeURIComponent(filename);
  const cleanVer = version?.trim().replace(/^v/iu, '') ?? '';
  const immutableTagUrls =
    cleanVer.length > 0
      ? [
          `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@release-v${cleanVer}/${safeName}`,
          `https://fastly.jsdelivr.net/gh/${REPO_SLUG}@release-v${cleanVer}/${safeName}`,
          `https://gcore.jsdelivr.net/gh/${REPO_SLUG}@release-v${cleanVer}/${safeName}`,
          `https://raw.githubusercontent.com/${REPO_SLUG}/release-v${cleanVer}/${safeName}`,
        ]
      : [];
  return [
    ...immutableTagUrls,
    `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@release/${safeName}`,
    `https://fastly.jsdelivr.net/gh/${REPO_SLUG}@release/${safeName}`,
    `https://gcore.jsdelivr.net/gh/${REPO_SLUG}@release/${safeName}`,
    `https://raw.githubusercontent.com/${REPO_SLUG}/release/${safeName}`,
    `https://github.com/${REPO_SLUG}/releases/latest/download/${safeName}`,
  ];
}

interface IncomingTavernHelperScript {
  readonly content: string;
  readonly name?: string;
  readonly info?: string;
}

function parseIncomingTavernHelperScript(raw: unknown): IncomingTavernHelperScript | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type !== 'script' || typeof obj.content !== 'string' || obj.content.length === 0) {
    return null;
  }
  const name = typeof obj.name === 'string' && obj.name.trim().length > 0 ? obj.name : undefined;
  const info = typeof obj.info === 'string' ? obj.info : undefined;
  return {
    content: obj.content,
    ...(name === undefined ? {} : { name }),
    ...(info === undefined ? {} : { info }),
  };
}

function replaceScriptNodeInTrees(
  trees: readonly unknown[],
  targetId: string,
  incoming: IncomingTavernHelperScript,
): { readonly replaced: boolean; readonly nextTrees: unknown[] } {
  let replaced = false;
  const nextTrees = trees.map((node) => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      return node;
    }
    const rec = node as Record<string, unknown>;
    if (rec.type === 'script' && rec.id === targetId) {
      replaced = true;
      return {
        ...rec,
        content: incoming.content,
        ...(incoming.name === undefined ? {} : { name: incoming.name }),
        ...(incoming.info === undefined ? {} : { info: incoming.info }),
      };
    }
    if (rec.type === 'folder') {
      let folderChanged = false;
      let nextRec: Record<string, unknown> = rec;
      if (Array.isArray(rec.scripts)) {
        const sub = replaceScriptNodeInTrees(rec.scripts, targetId, incoming);
        if (sub.replaced) {
          replaced = true;
          folderChanged = true;
          nextRec = { ...nextRec, scripts: sub.nextTrees };
        }
      }
      if (Array.isArray(rec.children)) {
        const sub = replaceScriptNodeInTrees(rec.children, targetId, incoming);
        if (sub.replaced) {
          replaced = true;
          folderChanged = true;
          nextRec = { ...nextRec, children: sub.nextTrees };
        }
      }
      return folderChanged ? nextRec : rec;
    }
    return node;
  });
  return { replaced, nextTrees };
}

function containsScriptIdInTrees(trees: readonly unknown[], targetId: string): boolean {
  for (const node of trees) {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      continue;
    }
    const rec = node as Record<string, unknown>;
    if (rec.type === 'script' && rec.id === targetId) {
      return true;
    }
    if (rec.type === 'folder') {
      if (Array.isArray(rec.scripts) && containsScriptIdInTrees(rec.scripts, targetId)) {
        return true;
      }
      if (Array.isArray(rec.children) && containsScriptIdInTrees(rec.children, targetId)) {
        return true;
      }
    }
  }
  return false;
}

interface ResolvedScriptTreeApi {
  readonly getScriptTrees?: (option: { readonly type: TavernHelperScriptScope }) => unknown;
  readonly updateScriptTreesWith?: (
    updater: (trees: unknown) => unknown,
    option: { readonly type: TavernHelperScriptScope },
  ) => Promise<unknown> | unknown;
  readonly replaceScriptTrees?: (
    trees: unknown,
    option: { readonly type: TavernHelperScriptScope },
  ) => unknown;
}

function resolveScriptTreeApi(
  hostWin: Window | null,
  scriptWin: Window | null,
): ResolvedScriptTreeApi {
  const hostTh = hostWin?.TavernHelper;
  const scriptTh = scriptWin?.TavernHelper;
  const getScriptTrees =
    (typeof hostTh?.getScriptTrees === 'function'
      ? hostTh.getScriptTrees.bind(hostTh)
      : undefined) ??
    (typeof scriptTh?.getScriptTrees === 'function'
      ? scriptTh.getScriptTrees.bind(scriptTh)
      : undefined) ??
    (typeof scriptWin?.getScriptTrees === 'function'
      ? scriptWin.getScriptTrees.bind(scriptWin)
      : undefined) ??
    (typeof hostWin?.getScriptTrees === 'function'
      ? hostWin.getScriptTrees.bind(hostWin)
      : undefined);

  const updateScriptTreesWith =
    (typeof hostTh?.updateScriptTreesWith === 'function'
      ? hostTh.updateScriptTreesWith.bind(hostTh)
      : undefined) ??
    (typeof scriptTh?.updateScriptTreesWith === 'function'
      ? scriptTh.updateScriptTreesWith.bind(scriptTh)
      : undefined) ??
    (typeof scriptWin?.updateScriptTreesWith === 'function'
      ? scriptWin.updateScriptTreesWith.bind(scriptWin)
      : undefined) ??
    (typeof hostWin?.updateScriptTreesWith === 'function'
      ? hostWin.updateScriptTreesWith.bind(hostWin)
      : undefined);

  const replaceScriptTrees =
    (typeof hostTh?.replaceScriptTrees === 'function'
      ? hostTh.replaceScriptTrees.bind(hostTh)
      : undefined) ??
    (typeof scriptTh?.replaceScriptTrees === 'function'
      ? scriptTh.replaceScriptTrees.bind(scriptTh)
      : undefined) ??
    (typeof scriptWin?.replaceScriptTrees === 'function'
      ? scriptWin.replaceScriptTrees.bind(scriptWin)
      : undefined) ??
    (typeof hostWin?.replaceScriptTrees === 'function'
      ? hostWin.replaceScriptTrees.bind(hostWin)
      : undefined);

  return {
    ...(getScriptTrees === undefined ? {} : { getScriptTrees }),
    ...(updateScriptTreesWith === undefined ? {} : { updateScriptTreesWith }),
    ...(replaceScriptTrees === undefined ? {} : { replaceScriptTrees }),
  };
}

function resolveTargetScriptId(hostWin: Window | null, scriptWin: Window | null): string {
  for (const candidate of [scriptWin, hostWin]) {
    try {
      if (typeof candidate?.getScriptId === 'function') {
        const id = candidate.getScriptId();
        if (typeof id === 'string' && id.trim().length > 0) {
          return id.trim();
        }
      }
    } catch {
      // 非脚本上下文调用 getScriptId 可能抛错，静默回退固定 ID
    }
  }
  return DEFAULT_TAVERN_HELPER_SCRIPT_ID;
}

export interface ApplyPluginInPlaceUpdateOptions {
  readonly inIframe: boolean;
  readonly remote: RemoteVersionManifest;
  readonly hostWin?: Window | null;
  readonly scriptWin?: Window | null;
  readonly scriptBaseUrl?: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly downloadUrls?: readonly string[];
  readonly downloadTimeoutMs?: number;
  readonly settleDelayMs?: number;
  readonly onProgress?: (label: string) => void;
}

export async function applyPluginInPlaceUpdate(
  options: ApplyPluginInPlaceUpdateOptions,
): Promise<ApplyUpdateResult> {
  const hostWin = options.hostWin ?? (typeof window !== 'undefined' ? window : null);
  const scriptWin = options.scriptWin ?? hostWin;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const releaseUrl = options.remote.releaseUrl ?? DEFAULT_RELEASE_URL;

  if (options.inIframe) {
    const filename = options.remote.tavernHelperFilename ?? DEFAULT_TAVERN_HELPER_FILENAME;
    const downloadUrls =
      options.downloadUrls ?? buildTavernHelperDownloadUrls(filename, options.remote.version);
    const timeoutMs = options.downloadTimeoutMs ?? 30_000;

    options.onProgress?.('正在下载最新酒馆助手脚本包…');
    let downloadedText: string | null = null;
    let shaMismatchSeen = false;
    const expectedSha = options.remote.tavernHelperSha256?.toLowerCase();
    const downloadErrors: string[] = [];
    for (const url of downloadUrls) {
      const res = await fetchTextWithTimeout(url, fetchImpl, timeoutMs);
      if (!res.ok || res.text.trim().length === 0) {
        downloadErrors.push(`${url}: ${res.ok ? '响应为空' : res.error}`);
        continue;
      }
      if (expectedSha !== undefined) {
        options.onProgress?.('正在校验安装包完整性（SHA-256）…');
        const actualSha = await computeSha256Hex(res.text);
        if (actualSha !== null && actualSha !== expectedSha) {
          shaMismatchSeen = true;
          downloadErrors.push(`${url}: SHA-256 不匹配（可能命中旧缓存）`);
          continue;
        }
      }
      downloadedText = res.text;
      break;
    }

    if (downloadedText === null) {
      if (shaMismatchSeen) {
        return {
          ok: false,
          error: '安装包 SHA-256 完整性校验不匹配，已拒绝覆盖以保护现有脚本',
          releaseUrl,
        };
      }
      return {
        ok: false,
        error: `下载更新包失败（${downloadErrors[0] ?? '网络异常'}）`,
        releaseUrl,
      };
    }

    let incoming: IncomingTavernHelperScript | null = null;
    try {
      incoming = parseIncomingTavernHelperScript(JSON.parse(downloadedText));
    } catch {
      incoming = null;
    }
    if (incoming === null) {
      return {
        ok: false,
        error: '下载的酒馆助手脚本包结构无效，已中止更新',
        releaseUrl,
      };
    }
    const validIncoming = incoming;

    const api = resolveScriptTreeApi(hostWin, scriptWin);
    const canWrite =
      api.updateScriptTreesWith !== undefined ||
      (api.getScriptTrees !== undefined && api.replaceScriptTrees !== undefined);
    if (!canWrite) {
      return {
        ok: false,
        error: '当前酒馆助手不支持脚本树原地写入，已改为自动下载脚本包请手动导入',
        releaseUrl,
        fallbackDownload: { filename, content: downloadedText },
      };
    }

    const targetScriptId = resolveTargetScriptId(hostWin, scriptWin);
    const scopes: readonly TavernHelperScriptScope[] = ['global', 'character', 'preset'];
    let updatedScope: TavernHelperScriptScope | null = null;

    options.onProgress?.('正在原地更新酒馆助手脚本…');
    for (const scope of scopes) {
      try {
        if (api.getScriptTrees !== undefined) {
          const currentTrees = await Promise.resolve(api.getScriptTrees({ type: scope }));
          if (
            !Array.isArray(currentTrees) ||
            !containsScriptIdInTrees(currentTrees, targetScriptId)
          ) {
            continue;
          }
          if (api.updateScriptTreesWith !== undefined) {
            let hit = false;
            await Promise.resolve(
              api.updateScriptTreesWith(
                (trees) => {
                  if (!Array.isArray(trees)) return trees;
                  const replaced = replaceScriptNodeInTrees(trees, targetScriptId, validIncoming);
                  hit = replaced.replaced;
                  return replaced.nextTrees;
                },
                { type: scope },
              ),
            );
            if (hit) {
              updatedScope = scope;
              break;
            }
          } else if (api.replaceScriptTrees !== undefined) {
            const replaced = replaceScriptNodeInTrees(currentTrees, targetScriptId, validIncoming);
            if (replaced.replaced) {
              await Promise.resolve(api.replaceScriptTrees(replaced.nextTrees, { type: scope }));
              updatedScope = scope;
              break;
            }
          }
        } else if (api.updateScriptTreesWith !== undefined) {
          let hit = false;
          await Promise.resolve(
            api.updateScriptTreesWith(
              (trees) => {
                if (!Array.isArray(trees)) return trees;
                const replaced = replaceScriptNodeInTrees(trees, targetScriptId, validIncoming);
                hit = replaced.replaced;
                return replaced.nextTrees;
              },
              { type: scope },
            ),
          );
          if (hit) {
            updatedScope = scope;
            break;
          }
        }
      } catch {
        // 某作用域不可用（例如未选角色卡）时继续探测下一作用域
      }
    }

    if (updatedScope === null) {
      return {
        ok: false,
        error: '未在酒馆助手脚本库中定位到当前脚本，已改为自动下载脚本包请手动导入',
        releaseUrl,
        fallbackDownload: { filename, content: downloadedText },
      };
    }

    const ctx = getStContext(hostWin);
    try {
      if (typeof ctx?.saveSettings === 'function') {
        await Promise.resolve(ctx.saveSettings());
      } else {
        ctx?.saveSettingsDebounced?.();
      }
    } catch {
      // 忽略宿主保存回调差异
    }

    const settleMs = options.settleDelayMs ?? 300;
    if (settleMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, settleMs);
      });
    }

    return {
      ok: true,
      mode: 'tavernhelper-inplace',
      shouldReload: true,
      updatedVersion: options.remote.version,
      scope: updatedScope,
    };
  }

  // 分支 B：SillyTavern 原生扩展模式
  const extensionName =
    extractStExtensionFolderName(options.scriptBaseUrl ?? null) ?? 'ST_Ark_StoryPlayer';
  options.onProgress?.(`正在更新扩展 ${extensionName}…`);

  const updateExtFn = hostWin?.TavernHelper?.updateExtension;
  if (typeof updateExtFn === 'function') {
    try {
      const resp = await updateExtFn.call(hostWin?.TavernHelper, extensionName);
      if (resp.ok) {
        return {
          ok: true,
          mode: 'st-extension-inplace',
          shouldReload: true,
          updatedVersion: options.remote.version,
        };
      }
      return {
        ok: false,
        error: `扩展更新接口返回 HTTP ${resp.status}，请确认通过 Git 安装或手动下载新版`,
        releaseUrl,
      };
    } catch (error) {
      return {
        ok: false,
        error: `调用扩展更新失败：${error instanceof Error ? error.message : String(error)}`,
        releaseUrl,
      };
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...readStRequestHeaders(hostWin),
  };

  try {
    let resp = await fetchImpl('/api/extensions/update', {
      method: 'POST',
      headers,
      body: JSON.stringify({ extensionName, global: false }),
    });
    if (resp.status === 404) {
      resp = await fetchImpl('/api/extensions/update', {
        method: 'POST',
        headers,
        body: JSON.stringify({ extensionName, global: true }),
      });
    }
    if (resp.ok) {
      return {
        ok: true,
        mode: 'st-extension-inplace',
        shouldReload: true,
        updatedVersion: options.remote.version,
      };
    }
    return {
      ok: false,
      error: `原生扩展更新失败（HTTP ${resp.status}），若非 Git 安装请前往 Release 手动下载`,
      releaseUrl,
    };
  } catch (error) {
    return {
      ok: false,
      error: `请求 /api/extensions/update 失败：${error instanceof Error ? error.message : String(error)}`,
      releaseUrl,
    };
  }
}

/** 刷新宿主页面：优先调用酒馆助手 `/reload-page`，缺失时回退 `location.reload()`。 */
export function reloadHostPage(win?: Window | null, scriptWin?: Window | null): void {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : null);
  const triggerSlash =
    scriptWin?.TavernHelper?.triggerSlash ??
    scriptWin?.triggerSlash ??
    targetWin?.TavernHelper?.triggerSlash ??
    targetWin?.triggerSlash;

  if (typeof triggerSlash === 'function') {
    try {
      void Promise.resolve(triggerSlash('/reload-page')).catch(() => {
        targetWin?.location?.reload?.();
      });
      return;
    } catch {
      // 回退 location.reload
    }
  }
  try {
    targetWin?.location?.reload?.();
  } catch {
    // 忽略受限环境刷新异常
  }
}
