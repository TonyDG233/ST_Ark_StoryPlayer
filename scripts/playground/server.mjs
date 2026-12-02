#!/usr/bin/env node
/**
 * 项目独立本地预览与只读资产代理服务（零框架、零打包）。
 * - 静态直载 `dist/index.js` + `dist/style.css`（直接验证生产构建产物）；
 * - 依据 `data/generated/*.json` 正式索引只读映射 `reference/game_assets/`；
 * - 本地立绘存在独立 `[alpha]` 遮罩时，在代理层实时合成为透明 RGBA PNG 返回（纯内存 LRU，不落盘）；
 * - 提供 `reference/game_assets/1_stories/` 下 `.txt` 只读列表与读取入口，零依赖 `reference/tagging_tasks/`。
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePlaygroundExportPath, scanPlaygroundExportFiles } from './ab-runs-store.mjs';
import {
  formatDirectorRunMarkdown,
  getCompactIndexPreview,
  getDirectorBundleAndIndexes,
  getDirectorMeta,
  runDirectorFloor,
  sanitizeForExport,
} from './director-runner.mjs';
import { compositeRgbAndAlphaPng } from './png-alpha.mjs';
import { SHOWCASE_MAP, SHOWCASE_SCENES } from './showcase-presets.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAYGROUND_DIR = path.join(ROOT_DIR, 'scripts', 'playground');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const GENERATED_DIR = path.join(ROOT_DIR, 'data', 'generated');
const REF_ROOT = path.join(ROOT_DIR, 'reference', 'game_assets');
const LOCAL_CHATS_ROOT = path.join(ROOT_DIR, 'reference', 'local_chats');
const PLAYGROUND_EXPORTS_ROOT = path.join(ROOT_DIR, 'reference', 'playground_exports');

function extractFloorVariables(rawVars, swipeId) {
  if (rawVars === null || rawVars === undefined) return null;
  if (Array.isArray(rawVars)) {
    const idx =
      typeof swipeId === 'number' && Number.isInteger(swipeId) && swipeId >= 0 ? swipeId : 0;
    return rawVars[idx] ?? rawVars.find((v) => v && typeof v === 'object') ?? null;
  }
  return typeof rawVars === 'object' ? rawVars : null;
}

async function parseLocalChatFile(absPath, fileName) {
  const raw = await readFile(absPath, 'utf8');
  if (fileName.toLowerCase().endsWith('.jsonl')) {
    const lines = raw.split(/\r?\n/u).filter((line) => line.trim().length > 0);
    let header = {};
    let startIdx = 0;
    if (lines.length > 0) {
      const first = JSON.parse(lines[0]);
      if (
        first &&
        typeof first === 'object' &&
        typeof first.mes !== 'string' &&
        ('user_name' in first || 'character_name' in first || 'chat_metadata' in first)
      ) {
        header = first;
        startIdx = 1;
      }
    }
    const floors = [];
    const openingSwipes = [];
    for (let i = startIdx; i < lines.length; i += 1) {
      let msg = null;
      try {
        msg = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== 'object') continue;
      const mesId = floors.length;
      const isUser = Boolean(msg.is_user);
      const isSystem = Boolean(msg.is_system);
      const mes = typeof msg.mes === 'string' ? msg.mes : '';
      const name = String(
        msg.name ?? (isUser ? header.user_name : header.character_name) ?? '',
      ).trim();
      const variables = extractFloorVariables(msg.variables, msg.swipe_id);
      floors.push({
        mesId,
        name,
        isUser,
        isSystem,
        mes,
        sendDate: typeof msg.send_date === 'string' ? msg.send_date : '',
        ...(variables === null ? {} : { variables }),
      });
      if (mesId === 0 && Array.isArray(msg.swipes) && msg.swipes.length > 1) {
        msg.swipes.forEach((sw, idx) => {
          if (typeof sw === 'string' && sw.trim().length > 0) {
            openingSwipes.push({ swipeId: idx, mes: sw });
          }
        });
      }
    }
    return {
      format: 'st-jsonl',
      characterName: String(header.character_name ?? ''),
      userName: String(header.user_name ?? ''),
      chatId: fileName.replace(/\.jsonl$/iu, ''),
      exportedAt: String(header.create_date ?? ''),
      floors,
      openingSwipes,
    };
  }
  return JSON.parse(raw);
}
const ONLINE_CACHE_ROOT = path.join(ROOT_DIR, 'reference', 'online_cache');
const CHARACTERS_ROOT = path.join(REF_ROOT, '4_visual_assets', 'characters');
const ITEMS_ROOT = path.join(REF_ROOT, '4_visual_assets', 'items');
const STORIES_ROOT = path.join(REF_ROOT, '1_stories');
const STORY_VARIABLES_PATH = path.join(REF_ROOT, '2_mappings', 'story_variables.json');
const LOCAL_FONT_ROOT = path.join(ROOT_DIR, 'reference', 'fonts');
const UI_FONT_ROOT = path.join(REF_ROOT, '3_ui_and_specs', 'fonts');
const PRTS_ORIGIN = 'https://torappu.prts.wiki/assets';
const ONLINE_FETCH_TIMEOUT_MS = 8_000;

const DEFAULT_PORT = 4173;
const DEFAULT_HOST = '127.0.0.1';
const ALPHA_CACHE_LIMIT = 96;

const CONTENT_TYPES = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.mp3', 'audio/mpeg'],
  ['.otf', 'font/otf'],
  ['.ttf', 'font/ttf'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

/** 内置真实场景快捷预设：从本地解包剧本逐行读取或组合真实资产 ID，不含正文入库。 */
const PRESET_SPECS = {
  solo: {
    title: '单人：阿米娅 / 切城（RGB+[alpha] 透明合成）',
    file: 'activities/level_act25side_09_end.txt',
    lines: [476, 453, 454],
    note: '逐行取自原剧本：背景 476 + 阿米娅 #3 入场 453 + 对白 454',
  },
  dual: {
    title: '双人：凯尔希 440/840（400px 间距 + 局部换脸 vs 整身对照）',
    dsl: [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[charslot(slot="l",name="avg_003_kalts_1#2$1")]',
      '[charslot(slot="r",name="avg_003_kalts_1",focus="l")]',
      '[name="凯尔希"]左侧位于 440px（face-rect 贴片合成），右侧位于 840px（整身基体原图），间距对齐原版 400px。',
    ].join('\n'),
    note: '验证二进制真源 640±200（440/840）双人构图与 face-patch/whole 对照',
  },
  'face-patch': {
    title: '局部换脸：凯尔希 face-rect 贴片合成 vs 整身对比',
    dsl: [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[charslot(slot="l",name="avg_003_kalts_1#2$1")]',
      '[charslot(slot="r",name="avg_003_kalts_1",focus="l")]',
      '[name="凯尔希"]左侧为 face-rect 局部贴片合成（avg_003_kalts_1#2$1），右侧为整身基体原图对照。',
    ].join('\n'),
    note: '验证 portrait_layouts v2 的 face-patch 与 whole 同屏对照',
  },
  multi: {
    title: '三人同屏：阿米娅 + 凯尔希 + 陈（440/640/840 + posfrom/posto 外扩）',
    dsl: [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[charslot(slot="l",name="char_002_amiya_1#3",posfrom="-100,0",posto="-100,0")]',
      '[charslot(slot="m",name="avg_003_kalts_1#2$1")]',
      '[charslot(slot="r",name="char_010_chen_1#1",posfrom="100,0",posto="100,0",focus="m")]',
      '[name="凯尔希"]三人基准遵循 440/640/840 与 m→l→r 叠放序，左右角色按剧本 posto 外扩 ±100px，非焦点仅降亮度至 0.5。',
    ].join('\n'),
    note: '验证三人构图 + posfrom/posto 外扩 + m→l→r 固定叠放序',
  },
  interactive: {
    title: '综合交互：Blocker 转场 + 换脸 + 多句推进 + Decision 分支',
    dsl: [
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.1, block=true)]',
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.4, block=true)]',
      '[charslot(slot="m",name="avg_003_kalts_1",focus="m")]',
      '[name="凯尔希"]第一句：用于验证打字机、自动 OFF 静置不推进、上一句与 LOG 回跳。',
      '[charslot]',
      '[charslot(slot="l",name="char_002_amiya_1#3")]',
      '[charslot(slot="r",name="avg_003_kalts_1#2$1",focus="l")]',
      '[name="阿米娅"]第二句：双人 440/840 站位与右侧凯尔希局部换脸，同时验证跳过将在下方分支前停靠。',
      '[Decision(options="继续听取作战汇报;转入档案复核", values="1;2")]',
      '[Predicate(references="1")]',
      '[charslot(slot="r",focus="r")]',
      '[name="凯尔希"]分支一已命中：Predicate(references="1") 生效，且本句无 name 的 charslot 仅切换焦点而不清场。',
      '[Predicate(references="2")]',
      '[charslot(slot="l",focus="l")]',
      '[name="阿米娅"]分支二已命中：Predicate(references="2") 生效。',
      '[Predicate]',
      '[charslot(slot="l",focus="all")]',
      '[name="凯尔希"]汇合终句：确认分支汇合、跳过直达终态与「本段已读完」收尾条。',
    ].join('\n'),
    note: '覆盖 Blocker、440/840、face-patch、charslot 焦点、Decision/Predicate 与终态收尾全链路',
  },
};

function printUsage() {
  console.log(
    [
      '用法: node scripts/playground/server.mjs [--port 4173] [--host 127.0.0.1] [--ci]',
      '  --port  <n>  监听端口（默认 4173，0 表示随机）',
      '  --host  <h>  监听地址（默认 127.0.0.1）',
      '  --ci         只打印 ready，不自动打开浏览器',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const options = { port: DEFAULT_PORT, host: DEFAULT_HOST, ci: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--ci') {
      options.ci = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    }
    if (arg === '--port' || arg === '--host') {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(`${arg} 缺少参数`);
      }
      options[arg === '--port' ? 'port' : 'host'] = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--port=')) {
      options.port = arg.slice('--port='.length);
      continue;
    }
    if (arg.startsWith('--host=')) {
      options.host = arg.slice('--host='.length);
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }

  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port 非法：${options.port}`);
  }
  if (typeof options.host !== 'string' || options.host.trim().length === 0) {
    throw new Error('--host 非法');
  }
  options.port = port;
  return options;
}

function send(response, status, type, body, extraHeaders = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  response.end(payload);
}

function sendJson(response, status, data, extraHeaders = {}) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(data), extraHeaders);
}

function openBrowser(url) {
  try {
    const command =
      process.platform === 'win32'
        ? `start "" "${url}"`
        : process.platform === 'darwin'
          ? `open "${url}"`
          : `xdg-open "${url}"`;
    const child = spawn(command, { shell: true, detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    // 忽略自动拉起浏览器失败
  }
}

function isInside(candidate, root) {
  const resolved = path.resolve(candidate);
  return resolved === root || resolved.startsWith(root + path.sep);
}

async function isFile(absolutePath) {
  try {
    return (await stat(absolutePath)).isFile();
  } catch {
    return false;
  }
}

async function serveUnderPrefix(response, pathname, prefix, root) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    send(response, 400, 'text/plain; charset=utf-8', 'bad path');
    return;
  }
  const resolved = path.resolve(root, relative);
  if (!isInside(resolved, root)) {
    send(response, 403, 'text/plain; charset=utf-8', 'forbidden');
    return;
  }
  if (!(await isFile(resolved))) {
    send(response, 404, 'text/plain; charset=utf-8', 'not found');
    return;
  }
  const type =
    CONTENT_TYPES.get(path.extname(resolved).toLowerCase()) ?? 'application/octet-stream';
  send(response, 200, type, await readFile(resolved));
}

// ===== 正式目录只读缓存（data/generated/*.json） =====

const catalogCache = new Map();
const dirFileCache = new Map();
const alphaLru = new Map();
const inflightOnlineFetches = new Map();
const prtsWikiSearchCache = new Map();
let characterDirsMap = null;
let storiesIndexCache = null;

async function handlePrtsWikiSearchProxy(response, query, rawLimit) {
  const cleanQuery = String(query ?? '').trim();
  if (cleanQuery.length === 0) {
    sendJson(response, 400, { ok: false, error: 'query 不能为空', hits: [] });
    return;
  }
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 5) : 3;
  const cacheKey = `${cleanQuery.toLowerCase()}|${limit}`;
  const cached = prtsWikiSearchCache.get(cacheKey);
  if (cached !== undefined) {
    sendJson(response, 200, { ok: true, query: cleanQuery, cached: true, hits: cached });
    return;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const url = `https://prts.wiki/api.php?action=query&list=search&format=json&utf8=1&srlimit=${limit}&srsearch=${encodeURIComponent(cleanQuery)}`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'ST-Ark-StoryPlayer-LocalPreview/0.1' },
    });
    if (!res.ok) {
      sendJson(response, 200, { ok: false, error: `PRTS Wiki HTTP ${res.status}`, hits: [] });
      return;
    }
    const payload = await res.json();
    const rawList = Array.isArray(payload?.query?.search) ? payload.query.search : [];
    const hits = rawList.slice(0, limit).map((item) => ({
      title: String(item?.title ?? ''),
      snippet: String(item?.snippet ?? '')
        .replace(/<[^>]+>/gu, '')
        .replace(/&quot;/gu, '"')
        .replace(/&amp;/gu, '&')
        .replace(/&lt;/gu, '<')
        .replace(/&gt;/gu, '>')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 180),
      url: `https://prts.wiki/w/${encodeURIComponent(String(item?.title ?? '').replace(/\s+/gu, '_'))}`,
    }));
    if (prtsWikiSearchCache.size > 128) {
      const oldest = prtsWikiSearchCache.keys().next().value;
      if (oldest !== undefined) prtsWikiSearchCache.delete(oldest);
    }
    prtsWikiSearchCache.set(cacheKey, hits);
    sendJson(response, 200, { ok: true, query: cleanQuery, cached: false, hits });
  } catch (error) {
    sendJson(response, 200, {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      hits: [],
    });
  } finally {
    clearTimeout(timer);
  }
}

function encodePathSegments(raw) {
  return raw
    .split('/')
    .map((segment) => (/%[0-9a-fA-F]{2}/u.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/');
}

function renderTemplate(template, params) {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/gu, (_m, key) => {
    const val = params[key];
    return val === undefined ? '' : encodePathSegments(String(val));
  });
}

function buildOnlineCachePath(kind, remoteUrl) {
  let ext = '.bin';
  try {
    const pathname = new URL(remoteUrl).pathname;
    const candidate = path.extname(pathname).toLowerCase();
    if (candidate.length > 0 && candidate.length <= 6) {
      ext = candidate;
    }
  } catch {
    // 忽略非法 URL 扩展名
  }
  const stem = remoteUrl
    .replace(/^https?:\/\//iu, '')
    .replace(/[^a-zA-Z0-9._-]+/gu, '_')
    .slice(-64);
  const hash = createHash('sha1').update(remoteUrl).digest('hex').slice(0, 12);
  const fileName = stem.endsWith(ext) ? `${hash}_${stem}` : `${hash}_${stem}${ext}`;
  return path.join(ONLINE_CACHE_ROOT, kind, fileName);
}

/**
 * 本地缺失素材按需回退 PRTS Wiki 并缓存到 gitignored 的 `reference/online_cache/`，
 * 以同源响应返回浏览器（彻底避免 WebAudio 跨域限制，且支持二次复用）。
 */
async function serveFromPrtsOnline(response, kind, remoteUrl, extraHeaders = {}) {
  if (typeof remoteUrl !== 'string' || !/^https?:\/\//iu.test(remoteUrl)) {
    return false;
  }
  const cachePath = buildOnlineCachePath(kind, remoteUrl);
  const contentType =
    CONTENT_TYPES.get(path.extname(cachePath).toLowerCase()) ??
    (kind === 'bgm' || kind === 'sfx' ? 'audio/mpeg' : 'image/png');

  if (await isFile(cachePath)) {
    const cached = await readFile(cachePath);
    send(response, 200, contentType, cached, {
      'X-Ark-Asset-Source': 'online-cache',
      'X-Ark-Online-Url': remoteUrl,
      ...extraHeaders,
    });
    return true;
  }

  let pending = inflightOnlineFetches.get(remoteUrl);
  if (pending === undefined) {
    pending = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ONLINE_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(remoteUrl, {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'ST-Ark-StoryPlayer-LocalPreview/0.1' },
        });
        if (!res.ok) {
          return null;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0) {
          return null;
        }
        await mkdir(path.dirname(cachePath), { recursive: true });
        const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmpPath, buf);
        try {
          await rename(tmpPath, cachePath);
        } catch {
          // 并发落盘时目标已存在忽略
        }
        return {
          buffer: buf,
          contentType: res.headers.get('content-type') || contentType,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        inflightOnlineFetches.delete(remoteUrl);
      }
    })();
    inflightOnlineFetches.set(remoteUrl, pending);
  }

  const fetched = await pending;
  if (fetched === null) {
    return false;
  }
  send(response, 200, fetched.contentType, fetched.buffer, {
    'X-Ark-Asset-Source': 'prts-online',
    'X-Ark-Online-Url': remoteUrl,
    ...extraHeaders,
  });
  return true;
}

async function readGeneratedCatalog(fileName) {
  if (catalogCache.has(fileName)) {
    return catalogCache.get(fileName);
  }
  const raw = await readFile(path.join(GENERATED_DIR, fileName), 'utf8');
  const parsed = JSON.parse(raw);
  catalogCache.set(fileName, parsed);
  return parsed;
}

function lookupCaseInsensitive(record, key) {
  if (record === null || typeof record !== 'object') {
    return null;
  }
  if (Object.hasOwn(record, key)) {
    return { key, value: record[key] };
  }
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) {
      return { key: k, value: v };
    }
  }
  return null;
}

async function getCharacterDirIndex() {
  if (characterDirsMap !== null) {
    return characterDirsMap;
  }
  const map = new Map();
  try {
    const entries = await readdir(CHARACTERS_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        map.set(entry.name.toLowerCase(), path.join(CHARACTERS_ROOT, entry.name));
      }
    }
  } catch {
    // 本地目录缺失时保持空表
  }
  characterDirsMap = map;
  return map;
}

async function listDirFilesMap(dirPath) {
  const key = dirPath.toLowerCase();
  if (dirFileCache.has(key)) {
    return dirFileCache.get(key);
  }
  const files = new Map();
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        files.set(entry.name.toLowerCase(), path.join(dirPath, entry.name));
      }
    }
  } catch {
    // 目录不可读时返回空 map
  }
  dirFileCache.set(key, files);
  return files;
}

/**
 * 兼容解析目录内的立绘/alpha PNG：同时支持原名、`$`→`_` 落盘名与 `T_` 前缀 + 大小写不敏感匹配。
 */
function findPngInDir(filesMap, name) {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const stem = trimmed.toLowerCase().endsWith('.png') ? trimmed.slice(0, -4) : trimmed;
  const bases = [stem];
  if (stem.includes('$')) {
    bases.push(stem.replace(/\$/gu, '_'));
  }
  const candidates = [];
  for (const base of bases) {
    candidates.push(`${base}.png`, `T_${base}.png`);
    if (base.toLowerCase().startsWith('t_')) {
      candidates.push(`${base.slice(2)}.png`);
    }
  }
  for (const candidate of candidates) {
    const hit = filesMap.get(candidate.toLowerCase());
    if (hit !== undefined) {
      return hit;
    }
  }
  return null;
}

function cacheAlphaResult(cacheKey, buffer) {
  if (alphaLru.has(cacheKey)) {
    alphaLru.delete(cacheKey);
  }
  alphaLru.set(cacheKey, buffer);
  while (alphaLru.size > ALPHA_CACHE_LIMIT) {
    const oldest = alphaLru.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    alphaLru.delete(oldest);
  }
}

async function resolvePackDir(packId) {
  try {
    const charCatalog = await readGeneratedCatalog('character_catalog.json');
    const hit = lookupCaseInsensitive(charCatalog.characters, packId);
    if (hit !== null && typeof hit.value?.packPath === 'string') {
      const candidate = path.resolve(REF_ROOT, hit.value.packPath);
      if (isInside(candidate, REF_ROOT)) {
        try {
          if ((await stat(candidate)).isDirectory()) {
            return candidate;
          }
        } catch {
          // 回退到目录扫描
        }
      }
    }
  } catch {
    // 忽略目录表读取异常
  }
  const dirs = await getCharacterDirIndex();
  return dirs.get(packId.toLowerCase()) ?? null;
}

async function resolvePortraitOnlineUrl(packId, spriteName) {
  try {
    const layouts = await readGeneratedCatalog('portrait_layouts.json');
    const packHit = lookupCaseInsensitive(layouts.portraits, packId);
    const tpl =
      layouts.onlineRules?.portraitTemplate ?? `${PRTS_ORIGIN}/avg/characters/{pack}/{name}.png`;
    if (packHit !== null) {
      const lowerSprite = spriteName.toLowerCase();
      const spriteEntry = Array.isArray(packHit.value?.sprites)
        ? packHit.value.sprites.find(
            (item) => typeof item?.name === 'string' && item.name.toLowerCase() === lowerSprite,
          )
        : null;
      const rawOnlinePack = packHit.value?.onlineBase ?? packId.toLowerCase();
      let onlinePack = rawOnlinePack;
      const bodySprite = packHit.value?.bodySprite;
      if (typeof bodySprite === 'string' && bodySprite.length > 0) {
        const trimmedPack = rawOnlinePack.replace(/\/+$/u, '');
        const lastSlash = trimmedPack.lastIndexOf('/');
        const dirSeg = lastSlash >= 0 ? trimmedPack.slice(lastSlash + 1) : trimmedPack;
        if (dirSeg.length > 0 && bodySprite.toLowerCase().startsWith(dirSeg.toLowerCase())) {
          const canonicalDir = bodySprite.slice(0, dirSeg.length);
          if (canonicalDir !== dirSeg) {
            onlinePack =
              lastSlash >= 0
                ? `${trimmedPack.slice(0, lastSlash + 1)}${canonicalDir}`
                : canonicalDir;
          }
        }
      }
      const onlineName = spriteEntry?.onlineName ?? spriteName.toLowerCase();
      if (/^https?:\/\//iu.test(onlinePack)) {
        const base = onlinePack.replace(/\/+$/u, '');
        const cleanName = onlineName.replace(/^\/+/u, '').replace(/\.png$/iu, '');
        return `${base}/${encodePathSegments(cleanName)}.png`;
      }
      return renderTemplate(tpl, {
        pack: onlinePack.replace(/^\/+|\/+$/gu, ''),
        name: onlineName.replace(/^\/+/u, '').replace(/\.png$/iu, ''),
      });
    }
    return renderTemplate(tpl, { pack: packId.toLowerCase(), name: spriteName.toLowerCase() });
  } catch {
    return `${PRTS_ORIGIN}/avg/characters/${encodePathSegments(packId.toLowerCase())}/${encodeURIComponent(spriteName.toLowerCase())}.png`;
  }
}

async function handlePortraitAsset(response, packId, spriteName) {
  const packDir = await resolvePackDir(packId);
  const filesMap = packDir === null ? null : await listDirFilesMap(packDir);
  const basePath = filesMap === null ? null : findPngInDir(filesMap, spriteName);
  if (basePath === null) {
    const onlineUrl = await resolvePortraitOnlineUrl(packId, spriteName);
    if (await serveFromPrtsOnline(response, 'portrait', onlineUrl)) {
      return;
    }
    sendJson(response, 404, {
      error: `立绘贴图不存在：${packId}/${spriteName}`,
      online: onlineUrl,
    });
    return;
  }

  let alphaName = null;
  try {
    const layouts = await readGeneratedCatalog('portrait_layouts.json');
    const packHit = lookupCaseInsensitive(layouts.portraits, packId);
    if (packHit !== null && Array.isArray(packHit.value?.sprites)) {
      const lowerSprite = spriteName.toLowerCase();
      const spriteEntry = packHit.value.sprites.find(
        (item) => typeof item?.name === 'string' && item.name.toLowerCase() === lowerSprite,
      );
      if (typeof spriteEntry?.alpha === 'string' && spriteEntry.alpha.trim().length > 0) {
        alphaName = spriteEntry.alpha;
      }
    }
  } catch {
    // 布局表异常时不静默掩盖后续读取
  }

  if (alphaName !== null) {
    const alphaPath = findPngInDir(filesMap, alphaName);
    if (alphaPath !== null) {
      const cacheKey = `${basePath}|${alphaPath}`;
      const cached = alphaLru.get(cacheKey);
      if (cached !== undefined) {
        cacheAlphaResult(cacheKey, cached);
        send(response, 200, 'image/png', cached, { 'X-Ark-Alpha-Composited': 'true' });
        return;
      }
      try {
        const [baseBuf, alphaBuf] = await Promise.all([readFile(basePath), readFile(alphaPath)]);
        const composited = compositeRgbAndAlphaPng(baseBuf, alphaBuf);
        cacheAlphaResult(cacheKey, composited);
        send(response, 200, 'image/png', composited, { 'X-Ark-Alpha-Composited': 'true' });
        return;
      } catch (error) {
        sendJson(response, 500, {
          error: `RGB+[alpha] 实时合成失败：${error instanceof Error ? error.message : String(error)}`,
          packId,
          spriteName,
          alphaName,
        });
        return;
      }
    }
  }

  const raw = await readFile(basePath);
  send(response, 200, 'image/png', raw, { 'X-Ark-Alpha-Composited': 'false' });
}

async function handleCatalogFileAsset(response, catalogFile, rootField, id) {
  const doc = await readGeneratedCatalog(catalogFile);
  const hit = lookupCaseInsensitive(doc[rootField], id);
  const entry = hit?.value ?? null;
  const relPath = typeof entry?.path === 'string' ? entry.path : null;
  if (relPath !== null) {
    const abs = path.resolve(REF_ROOT, relPath);
    if (isInside(abs, REF_ROOT) && (await isFile(abs))) {
      const type = CONTENT_TYPES.get(path.extname(abs).toLowerCase()) ?? 'application/octet-stream';
      send(response, 200, type, await readFile(abs), { 'X-Ark-Asset-Source': 'local' });
      return;
    }
  }

  // 本地缺失时按 catalog 条目 online 或 onlineRules 模板自动回退 PRTS Wiki 并缓存。
  const kind = rootField === 'cgs' ? 'cg' : 'background';
  let onlineUrl =
    typeof entry?.online === 'string' && entry.online.length > 0 ? entry.online : null;
  if (onlineUrl === null) {
    const template =
      doc.onlineRules?.template ??
      (kind === 'cg'
        ? `${PRTS_ORIGIN}/avg/images/{id}.png`
        : `${PRTS_ORIGIN}/avg/background/{id}.png`);
    onlineUrl = renderTemplate(template, { id: id.trim().toLowerCase() });
  }
  if (await serveFromPrtsOnline(response, kind, onlineUrl)) {
    return;
  }
  sendJson(response, 404, {
    error: `资源本地与 PRTS 线上均不可用：${id}`,
    online: onlineUrl,
  });
}

function buildPrtsAudioUrlFromExpanded(expanded, template) {
  if (typeof expanded !== 'string' || expanded.trim().length === 0) {
    return null;
  }
  const normalized = expanded.trim().replace(/\\/gu, '/').toLowerCase();
  const resource = normalized.replace(/^sound_beta_2\//u, '');
  if (typeof template === 'string' && template.includes('{resource}')) {
    return renderTemplate(template, { resource });
  }
  return `${PRTS_ORIGIN}/audio/${encodePathSegments(resource)}.mp3`;
}

async function handleBgmAsset(response, rawKey) {
  const doc = await readGeneratedCatalog('bgm_catalog.json');
  const vars = await readStoryVariables();
  const cleaned = rawKey.replace(/^\$/u, '');
  const expanded = lookupVariable(vars, cleaned);
  const candidates = collectAudioCandidates(cleaned, expanded);
  const roleHint =
    /_intro$/iu.test(cleaned) || (expanded !== null && /_intro$/iu.test(expanded))
      ? 'intro'
      : /_loop$/iu.test(cleaned) || (expanded !== null && /_loop$/iu.test(expanded))
        ? 'loop'
        : null;

  let hit = null;
  for (const cand of candidates) {
    hit = lookupCaseInsensitive(doc.bgm, cand);
    if (hit !== null) {
      break;
    }
  }
  const entry = hit?.value ?? null;
  let relPath = typeof entry?.path === 'string' ? entry.path : null;
  if (Array.isArray(entry?.variants) && entry.variants.length > 0) {
    const matchedVariant =
      roleHint === null
        ? (entry.variants.find((v) => v.role === 'loop') ?? entry.variants[0])
        : (entry.variants.find((v) => v.role === roleHint) ?? entry.variants[0]);
    if (typeof matchedVariant?.path === 'string') {
      relPath = matchedVariant.path;
    }
  }
  if (relPath !== null) {
    const abs = path.resolve(REF_ROOT, relPath);
    if (isInside(abs, REF_ROOT) && (await isFile(abs))) {
      const type = CONTENT_TYPES.get(path.extname(abs).toLowerCase()) ?? 'audio/wav';
      send(response, 200, type, await readFile(abs), {
        'X-Ark-Audio-Resolved': hit.key,
        'X-Ark-Asset-Source': 'local',
      });
      return;
    }
  }

  // 本地无 BGM 文件 → 依据 catalog online 或 story_variables + onlineRules 线上回退 PRTS Wiki。
  let onlineUrl = null;
  if (entry?.online && typeof entry.online === 'object') {
    onlineUrl =
      roleHint === 'intro'
        ? (entry.online.intro ?? entry.online.single ?? entry.online.loop ?? null)
        : roleHint === 'loop'
          ? (entry.online.loop ?? entry.online.single ?? entry.online.intro ?? null)
          : (entry.online.loop ?? entry.online.single ?? entry.online.intro ?? null);
  }
  if (onlineUrl === null) {
    onlineUrl = buildPrtsAudioUrlFromExpanded(expanded, doc.onlineRules?.bgm);
  }
  if (
    onlineUrl !== null &&
    (await serveFromPrtsOnline(response, 'bgm', onlineUrl, {
      'X-Ark-Audio-Resolved': hit?.key ?? cleaned,
    }))
  ) {
    return;
  }

  sendJson(response, 404, {
    error: `BGM 本地与线上均不可用：${rawKey}`,
    online: onlineUrl,
  });
}

let storyVariablesCache = null;

async function readStoryVariables() {
  if (storyVariablesCache !== null) {
    return storyVariablesCache;
  }
  try {
    const raw = JSON.parse(await readFile(STORY_VARIABLES_PATH, 'utf8'));
    const lowerMap = new Map();
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') {
        lowerMap.set(k.toLowerCase(), v);
      }
    }
    storyVariablesCache = lowerMap;
  } catch {
    storyVariablesCache = new Map();
  }
  return storyVariablesCache;
}

function lookupVariable(vars, key) {
  return vars.get(key.toLowerCase()) ?? null;
}

function collectAudioCandidates(cleaned, expanded) {
  const set = new Set();
  const addVariants = (raw) => {
    if (!raw) {
      return;
    }
    const base = path.posix.basename(raw.replace(/\\/gu, '/'));
    set.add(base);
    const noRole = base.replace(/_(intro|loop)$/iu, '');
    set.add(noRole);
    const stripped = noRole.replace(/^m_(?:dia|avg|bat|sys)_/iu, '');
    set.add(stripped);
  };
  addVariants(cleaned);
  addVariants(expanded);
  return [...set];
}

async function handleSfxAsset(response, rawKey) {
  const doc = await readGeneratedCatalog('sfx_catalog.json');
  const vars = await readStoryVariables();
  const cleaned = rawKey.replace(/^\$/u, '');
  const expanded = lookupVariable(vars, cleaned);
  const candidates = collectAudioCandidates(cleaned, expanded);
  let hit = null;
  for (const cand of candidates) {
    hit = lookupCaseInsensitive(doc.sfx, cand);
    if (hit !== null) {
      break;
    }
  }
  if (hit === null) {
    const loweredCandidates = new Set(candidates.map((c) => c.toLowerCase()));
    for (const [key, entry] of Object.entries(doc.sfx)) {
      if (
        Array.isArray(entry?.storyKeys) &&
        entry.storyKeys.some(
          (alias) => typeof alias === 'string' && loweredCandidates.has(alias.toLowerCase()),
        )
      ) {
        hit = { key, value: entry };
        break;
      }
    }
  }
  const relPath = typeof hit?.value?.path === 'string' ? hit.value.path : null;
  if (relPath !== null) {
    const abs = path.resolve(REF_ROOT, relPath);
    if (isInside(abs, REF_ROOT) && (await isFile(abs))) {
      const type = CONTENT_TYPES.get(path.extname(abs).toLowerCase()) ?? 'audio/wav';
      send(response, 200, type, await readFile(abs), {
        'X-Ark-Audio-Resolved': hit.key,
        'X-Ark-Asset-Source': 'local',
      });
      return;
    }
  }

  let onlineUrl = null;
  if (hit?.value?.online && typeof hit.value.online === 'object') {
    onlineUrl = hit.value.online.single ?? hit.value.online.loop ?? hit.value.online.intro ?? null;
  }
  if (onlineUrl === null && Array.isArray(doc.missing)) {
    const lowerSet = new Set(candidates.map((c) => c.toLowerCase()));
    const missingHit = doc.missing.find(
      (item) => typeof item?.id === 'string' && lowerSet.has(item.id.toLowerCase()),
    );
    if (missingHit?.online && typeof missingHit.online === 'object') {
      onlineUrl =
        missingHit.online.single ?? missingHit.online.loop ?? missingHit.online.intro ?? null;
    }
  }
  if (onlineUrl === null) {
    onlineUrl = buildPrtsAudioUrlFromExpanded(expanded, doc.onlineRules?.sfx);
  }
  if (
    onlineUrl !== null &&
    (await serveFromPrtsOnline(response, 'sfx', onlineUrl, {
      'X-Ark-Audio-Resolved': hit?.key ?? cleaned,
    }))
  ) {
    return;
  }
  sendJson(response, 404, { error: `SFX 本地与线上均不可用：${rawKey}`, online: onlineUrl });
}

let itemsIndexCache = null;

async function getItemsIndex() {
  if (itemsIndexCache !== null) {
    return itemsIndexCache;
  }
  const map = new Map();
  const walk = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) {
        const stem = entry.name.slice(0, -4).toLowerCase();
        map.set(stem, full);
        if (stem.startsWith('t_')) {
          map.set(stem.slice(2), full);
        }
      }
    }
  };
  await walk(ITEMS_ROOT);
  itemsIndexCache = map;
  return map;
}

async function handleItemAsset(response, rawId) {
  const index = await getItemsIndex();
  const clean = rawId.trim().toLowerCase();
  const filePath =
    index.get(clean) ??
    index.get(`t_${clean}`) ??
    index.get(clean.replace(/\$/gu, '_')) ??
    index.get(`t_${clean.replace(/\$/gu, '_')}`);
  if (filePath === undefined) {
    const onlineUrl = `${PRTS_ORIGIN}/avg/items/${encodePathSegments(clean)}.png`;
    if (await serveFromPrtsOnline(response, 'item', onlineUrl)) {
      return;
    }
    sendJson(response, 404, { error: `本地道具图片未找到：${rawId}`, online: onlineUrl });
    return;
  }
  const alphaPath =
    index.get(`${clean}[alpha]`) ?? index.get(`t_${clean}[alpha]`) ?? index.get(`${clean}_alpha_`);
  if (alphaPath !== undefined) {
    try {
      const [baseBuf, alphaBuf] = await Promise.all([readFile(filePath), readFile(alphaPath)]);
      const composited = compositeRgbAndAlphaPng(baseBuf, alphaBuf);
      send(response, 200, 'image/png', composited, { 'X-Ark-Alpha-Composited': 'true' });
      return;
    } catch {
      // 透明合成失败时回退原图
    }
  }
  send(response, 200, 'image/png', await readFile(filePath));
}

async function handleAvatarAsset(response, rawHead) {
  const vars = await readStoryVariables();
  const cleaned = rawHead.replace(/^\$/u, '');
  const expanded = lookupVariable(vars, cleaned) ?? cleaned;
  // 尝试用同名立绘包基体作为头像回退（本地无独立小头像表时不报 500）。
  const packCandidate = `${expanded}_1`;
  const layouts = await readGeneratedCatalog('portrait_layouts.json');
  const hit =
    lookupCaseInsensitive(layouts.portraits, expanded) ??
    lookupCaseInsensitive(layouts.portraits, packCandidate) ??
    lookupCaseInsensitive(layouts.portraits, `char_${expanded}_1`) ??
    lookupCaseInsensitive(layouts.portraits, `avg_${expanded}`);
  if (hit !== null && Array.isArray(hit.value?.sprites) && hit.value.sprites[0]?.name) {
    await handlePortraitAsset(response, hit.key, hit.value.sprites[0].name);
    return;
  }
  const onlineUrl = `${PRTS_ORIGIN}/avg/avatars/${encodePathSegments(expanded.toLowerCase())}.png`;
  if (await serveFromPrtsOnline(response, 'avatar', onlineUrl)) {
    return;
  }
  sendJson(response, 404, { error: `头像资源未命中：${rawHead}`, online: onlineUrl });
}

// ===== 本地真实剧本只读枚举与智能分组过滤（1_stories/**/*.txt） =====

const STORY_GROUP_ORDER = {
  main: 0,
  sidestory: 1,
  storyset: 2,
  operator: 3,
  other: 4,
};

const STORY_GROUP_LABELS = {
  main: '主线剧情',
  sidestory: 'SideStory',
  storyset: '故事集',
  operator: '干员密录',
  other: '其他剧情',
};

const STUB_FILE_RE =
  /^(?:0_|1_|1a_|1b_|1c_|1d_|guide|training|tutorial|trig_|tr_|ui_|wk_|workshop|trade_|dorm_|camp_|roguelike_guide|bossrush|chat_|fortress_|avg_segment|ark_odc_)/iu;

function classifyStoryEntry(relPath, bytes) {
  const parts = relPath.split('/');
  const top = (parts[0] ?? '').toLowerCase();
  const base = (parts[parts.length - 1] ?? '').toLowerCase();
  const isStub =
    top === 'info_briefs' ||
    bytes < 600 ||
    STUB_FILE_RE.test(base) ||
    /(?:tutorial|guide|training|_tr\d|enemyduel|autochess)/iu.test(base);

  let category = 'other';
  let chapterRank = 0;

  const mainMatch = /^level_(main|spst|st)_(\d+)-(\d+)/iu.exec(base);
  if (mainMatch !== null) {
    category = 'main';
    const ep = Number(mainMatch[2]);
    const stage = Number(mainMatch[3]);
    // 最新主线大章排在前面，同章内按关卡序升序，便于快速定位 17 章等最新剧情。
    chapterRank = -ep * 1000 + stage;
  } else if (/^level_act(\d+)side/iu.test(base)) {
    category = 'sidestory';
    const m = /^level_act(\d+)side/iu.exec(base);
    chapterRank = -(m ? Number(m[1]) : 0);
  } else if (/^level_act(\d+)mini/iu.test(base)) {
    category = 'storyset';
    const m = /^level_act(\d+)mini/iu.exec(base);
    chapterRank = -(m ? Number(m[1]) : 0);
  } else if (/^story_[a-z0-9]+_\d/iu.test(base)) {
    category = 'operator';
  }

  return {
    path: relPath,
    bytes,
    category,
    groupLabel: STORY_GROUP_LABELS[category],
    isStub,
    chapterRank,
  };
}

async function getStoriesIndex() {
  if (storiesIndexCache !== null) {
    return storiesIndexCache;
  }
  const list = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.txt')) {
        const info = await stat(full);
        const rel = path.relative(STORIES_ROOT, full).split(path.sep).join('/');
        list.push(classifyStoryEntry(rel, info.size));
      }
    }
  };
  await walk(STORIES_ROOT);
  list.sort((a, b) => {
    const ga = STORY_GROUP_ORDER[a.category] ?? 9;
    const gb = STORY_GROUP_ORDER[b.category] ?? 9;
    if (ga !== gb) {
      return ga - gb;
    }
    if (a.chapterRank !== b.chapterRank) {
      return a.chapterRank - b.chapterRank;
    }
    return a.path.localeCompare(b.path);
  });
  storiesIndexCache = list;
  return list;
}

async function resolvePreset(name) {
  const showcase = SHOWCASE_MAP.get(name);
  if (showcase !== undefined) {
    return {
      name: showcase.id,
      title: showcase.title,
      group: showcase.group,
      expected: showcase.expected,
      ...(typeof showcase.dsl === 'string' ? { dsl: showcase.dsl } : {}),
      ...(typeof showcase.jsonl === 'string' ? { jsonl: showcase.jsonl } : {}),
      ...(showcase.allowedAssets !== undefined ? { allowedAssets: showcase.allowedAssets } : {}),
      provenance: { note: showcase.expected },
    };
  }
  const spec = PRESET_SPECS[name];
  if (spec === undefined) {
    return null;
  }
  if (typeof spec.dsl === 'string') {
    return {
      name,
      title: spec.title,
      dsl: spec.dsl,
      provenance: { note: spec.note },
    };
  }
  const abs = path.resolve(STORIES_ROOT, spec.file);
  if (!isInside(abs, STORIES_ROOT) || !(await isFile(abs))) {
    return null;
  }
  const text = await readFile(abs, 'utf8');
  const lines = text.split(/\r?\n/);
  const selected = [];
  for (const lineNumber of spec.lines) {
    const line = lines[lineNumber - 1];
    if (typeof line !== 'string') {
      return null;
    }
    selected.push(line);
  }
  return {
    name,
    title: spec.title,
    dsl: selected.join('\n'),
    provenance: {
      file: `reference/game_assets/1_stories/${spec.file}`,
      lines: [...spec.lines],
      note: spec.note,
    },
  };
}

async function readVersion() {
  try {
    const pkg = JSON.parse(await readFile(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const MAX_JSON_BODY_BYTES = 8 * 1024 * 1024;

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error('请求体超过 8 MB 上限');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text.length === 0) {
    return {};
  }
  return JSON.parse(text);
}

function createHandler(getVersion) {
  return async function handler(request, response) {
    const method = request.method ?? 'GET';
    let requestUrl;
    let pathname;
    try {
      requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      pathname = requestUrl.pathname;
    } catch {
      send(response, 400, 'text/plain; charset=utf-8', 'bad request');
      return;
    }

    if (method === 'POST' && pathname === '/api/director/run-stream') {
      const abortController = new AbortController();
      // 注意：Node.js 18+ 中 request.on('close') 会在 POST body 读完时立即触发，
      // 客户端断连必须监听 response.on('close') 且核验 !response.writableEnded。
      response.on('close', () => {
        if (!response.writableEnded) {
          abortController.abort();
        }
      });
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        sendJson(response, 400, { ok: false, error: detail });
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const writeSse = (eventName, payload) => {
        if (response.writableEnded) return;
        response.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      try {
        const result = await runDirectorFloor(ROOT_DIR, body, {
          signal: abortController.signal,
          onStageProgress: (ev) => writeSse('progress', ev),
          onBatchCompiled: (ev) => writeSse('batch', ev),
        });
        writeSse('done', result);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error(`[local-server] director stream failed: ${detail}`);
        writeSse('error', { ok: false, error: detail });
      } finally {
        if (!response.writableEnded) {
          response.end();
        }
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/director/run') {
      try {
        const body = await readJsonBody(request);
        const result = await runDirectorFloor(ROOT_DIR, body);
        sendJson(response, 200, result);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        // 严禁把任何请求体或 API Key 打入控制台日志
        console.error(`[local-server] director failed: ${detail}`);
        sendJson(response, 400, { ok: false, error: detail });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/director/pretag') {
      try {
        const body = await readJsonBody(request);
        const prose = typeof body?.prose === 'string' ? body.prose : '';
        const { core } = await getDirectorBundleAndIndexes(ROOT_DIR);
        const pretag = core.pretagFloorMessage(prose, body?.variables);
        const foldedChars = pretag.blocks
          .filter(
            (b) =>
              b.hint === 'probable_cot' ||
              b.hint === 'probable_status' ||
              b.hint === 'probable_choices',
          )
          .reduce((acc, b) => acc + b.originalChars, 0);
        const proseChars = pretag.blocks
          .filter((b) => b.hint === 'probable_prose')
          .reduce((acc, b) => acc + b.originalChars, 0);
        sendJson(response, 200, {
          ok: true,
          originalChars: pretag.originalChars,
          formattedChars: pretag.formattedChars,
          proseChars,
          foldedChars,
          statusClues: pretag.statusClues,
          detectedChoices: pretag.detectedChoices,
          blocks: pretag.blocks.map((b) => ({
            id: b.id,
            tagName: b.tagName,
            hint: b.hint,
            reason: b.reason,
            originalChars: b.originalChars,
            displayChars: b.text.length,
            truncated: b.truncated,
            preview: b.text.slice(0, 180),
          })),
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        sendJson(response, 400, { ok: false, error: detail });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/playground/export') {
      try {
        const body = await readJsonBody(request);
        const safePayload = sanitizeForExport(body ?? {});
        const latest = safePayload.latest ?? safePayload;
        const meta = {
          timestamp: new Date().toISOString(),
          source: safePayload.source ?? 'playground-ui',
          ...(safePayload.floor !== undefined ? { floor: safePayload.floor } : {}),
        };
        const markdown = formatDirectorRunMarkdown(latest, meta);
        const stamp = meta.timestamp.replace(/[:.]/gu, '-').slice(0, 19);
        const rawLabel = String(safePayload.label ?? `pg_${latest?.mode ?? 'run'}`)
          .replace(/[^a-zA-Z0-9_-]+/gu, '_')
          .slice(0, 48);
        const stem = `${stamp}_${rawLabel || 'run'}`;
        await mkdir(PLAYGROUND_EXPORTS_ROOT, { recursive: true });
        const jsonAbs = path.join(PLAYGROUND_EXPORTS_ROOT, `${stem}.json`);
        const mdAbs = path.join(PLAYGROUND_EXPORTS_ROOT, `${stem}.md`);
        await Promise.all([
          writeFile(jsonAbs, `${JSON.stringify(safePayload, null, 2)}\n`, 'utf8'),
          writeFile(mdAbs, markdown, 'utf8'),
        ]);
        sendJson(response, 200, {
          ok: true,
          jsonPath: `reference/playground_exports/${stem}.json`,
          mdPath: `reference/playground_exports/${stem}.md`,
          markdown,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        sendJson(response, 400, { ok: false, error: detail });
      }
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      send(response, 405, 'text/plain; charset=utf-8', 'method not allowed');
      return;
    }

    try {
      if (pathname === '/api/health') {
        const distReady =
          (await isFile(path.join(DIST_DIR, 'index.js'))) &&
          (await isFile(path.join(DIST_DIR, 'style.css')));
        sendJson(response, 200, { ok: true, distReady, version: getVersion() });
        return;
      }

      if (pathname === '/api/director/meta') {
        sendJson(response, 200, await getDirectorMeta(ROOT_DIR));
        return;
      }

      if (pathname === '/api/director/index') {
        const mode = requestUrl.searchParams.get('mode') === 'tiered' ? 'tiered' : 'full';
        sendJson(response, 200, await getCompactIndexPreview(ROOT_DIR, mode));
        return;
      }

      if (pathname === '/api/prts-wiki/search') {
        const q = requestUrl.searchParams.get('q') ?? '';
        const limit = Number(requestUrl.searchParams.get('limit') ?? 3);
        await handlePrtsWikiSearchProxy(response, q, limit);
        return;
      }

      if (pathname === '/api/ab-runs/list') {
        const items = await scanPlaygroundExportFiles(PLAYGROUND_EXPORTS_ROOT);
        sendJson(response, 200, { items });
        return;
      }

      if (pathname === '/api/ab-runs/read') {
        const file = (requestUrl.searchParams.get('file') ?? '').trim();
        if (file.length === 0 || !file.toLowerCase().endsWith('.json')) {
          sendJson(response, 400, { error: 'file 参数必须指向 .json 实验导出文件' });
          return;
        }
        const full = resolvePlaygroundExportPath(PLAYGROUND_EXPORTS_ROOT, file);
        if (!full || !(await isFile(full))) {
          sendJson(response, 404, { error: '实验导出文件不存在或越界' });
          return;
        }
        const raw = await readFile(full, 'utf8');
        send(response, 200, 'application/json; charset=utf-8', raw);
        return;
      }

      if (pathname === '/api/local-chats/list') {
        const items = [];
        try {
          const entries = await readdir(LOCAL_CHATS_ROOT, { withFileTypes: true });
          for (const entry of entries) {
            const lower = entry.name.toLowerCase();
            if (!entry.isFile() || (!lower.endsWith('.json') && !lower.endsWith('.jsonl')))
              continue;
            const full = path.join(LOCAL_CHATS_ROOT, entry.name);
            try {
              const parsed = await parseLocalChatFile(full, entry.name);
              items.push({
                file: entry.name,
                format: String(parsed?.format ?? 'json'),
                characterName: String(parsed?.characterName ?? ''),
                chatId: String(parsed?.chatId ?? ''),
                floorCount: Array.isArray(parsed?.floors) ? parsed.floors.length : 0,
                openingSwipesCount: Array.isArray(parsed?.openingSwipes)
                  ? parsed.openingSwipes.length
                  : 0,
                exportedAt: String(parsed?.exportedAt ?? ''),
              });
            } catch {
              // 忽略无法解析的会话文件
            }
          }
          items.sort((a, b) => (a.file < b.file ? 1 : a.file > b.file ? -1 : 0));
        } catch {
          // 目录尚未创建时返回空列表
        }
        sendJson(response, 200, { items });
        return;
      }

      if (pathname === '/api/local-chats/read') {
        const file = (requestUrl.searchParams.get('file') ?? '').trim();
        const lowerFile = file.toLowerCase();
        if (file.length === 0 || (!lowerFile.endsWith('.json') && !lowerFile.endsWith('.jsonl'))) {
          sendJson(response, 400, { error: 'file 参数必须指向 .json 或 .jsonl 会话文件' });
          return;
        }
        const abs = path.resolve(LOCAL_CHATS_ROOT, file);
        if (!isInside(abs, LOCAL_CHATS_ROOT)) {
          sendJson(response, 403, { error: 'forbidden' });
          return;
        }
        if (!(await isFile(abs))) {
          sendJson(response, 404, { error: `本地会话不存在：${file}` });
          return;
        }
        const parsed = await parseLocalChatFile(abs, file);
        sendJson(response, 200, { file, ...parsed });
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        const template = await readFile(path.join(PLAYGROUND_DIR, 'index.html'), 'utf8');
        const html = template.replaceAll('__PLAYER_VERSION__', `v${getVersion()}`);
        send(response, 200, 'text/html; charset=utf-8', html);
        return;
      }

      if (pathname === '/host.mjs') {
        const script = await readFile(path.join(PLAYGROUND_DIR, 'host.mjs'), 'utf8');
        send(response, 200, 'text/javascript; charset=utf-8', script);
        return;
      }

      if (pathname === '/st-mock') {
        const html = [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '<head>',
          '  <meta charset="utf-8" />',
          '  <title>SillyTavern Mock Host</title>',
          '  <link rel="stylesheet" href="/dist/style.css" />',
          '  <style>',
          '    body { margin: 0; padding: 20px; background: #14171d; color: #e5e8f0; font-family: system-ui, sans-serif; }',
          '    #chat { max-width: 820px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }',
          '    .mes { padding: 12px 14px; border: 1px solid #2b303c; border-radius: 6px; background: #1c2029; }',
          '    .mes_header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }',
          '    .name_text { font-weight: 700; color: #ffdf6b; }',
          '    .extraMesButtons { display: flex; align-items: center; gap: 6px; }',
          '    .mes_text { line-height: 1.6; white-space: pre-wrap; }',
          '  </style>',
          '</head>',
          '<body>',
          '  <div id="chat">',
          '    <div class="mes" mesid="0" is_user="true">',
          '      <div class="mes_block">',
          '        <div class="mes_header"><span class="name_text">博士</span><div class="mes_buttons"><div class="extraMesButtons" style="display:none"></div></div></div>',
          '        <div class="mes_text">早上好，今天罗德岛舰桥一切正常吗？</div>',
          '      </div>',
          '    </div>',
          '    <div class="mes" mesid="1" is_user="false">',
          '      <div class="mes_block">',
          '        <div class="mes_header"><span class="name_text">凯尔希</span><div class="mes_buttons"><div class="extraMesButtons" style="display:none"></div></div></div>',
          '        <div class="mes_text">罗德岛舰桥的灯光微微偏冷。凯尔希站在战术屏幕前：“前线的监测数据已经传回来了，{{user}}。”</div>',
          '      </div>',
          '    </div>',
          '    <div class="mes" mesid="2" is_user="false">',
          '      <div class="mes_block">',
          '        <div class="mes_header"><span class="name_text">阿米娅</span><div class="mes_buttons"><div class="extraMesButtons" style="display:none"></div></div></div>',
          '        <div class="mes_text"><div class="mock-statusbar-widget" style="padding:6px;border:1px solid #3c4252;margin-bottom:8px;">[状态栏占位 · 模拟正则UI]</div>阿米娅走近一步：“{{user}}，我们立刻确认维多利亚前线的异常波动。”</div>',
          '      </div>',
          '    </div>',
          '  </div>',
          '  <div id="send_form" style="max-width:820px;margin:16px auto 0;display:flex;gap:8px;">',
          '    <textarea id="send_textarea" rows="2" style="flex:1;background:#1c2029;color:#e5e8f0;border:1px solid #3c4252;padding:8px;"></textarea>',
          '    <button id="send_but" type="button" style="padding:8px 16px;">发送</button>',
          '  </div>',
          '  <script>',
          '    window.__ST_SETTINGS_SAVED__ = 0;',
          '    window.__ST_TOASTS__ = [];',
          '    window.__ST_SENT_MESSAGES__ = [];',
          '    window.__ST_INPUT_EVENTS__ = 0;',
          '    document.getElementById("send_textarea")?.addEventListener("input", () => { window.__ST_INPUT_EVENTS__ += 1; });',
          '    document.getElementById("send_but")?.addEventListener("click", () => {',
          '      const ta = document.getElementById("send_textarea");',
          '      if (ta && ta.value.trim()) { window.__ST_SENT_MESSAGES__.push(ta.value.trim()); ta.value = ""; }',
          '    });',
          '    window.toastr = { info(m, t) { window.__ST_TOASTS__.push({ level: "info", m, t }); }, error(m, t) { window.__ST_TOASTS__.push({ level: "error", m, t }); } };',
          '    const stListeners = new Map();',
          '    const stContext = {',
          '      characters: [{ name: "凯尔希" }],',
          '      characterId: 0,',
          '      name1: "陈博士",',
          '      name2: "凯尔希",',
          '      chatId: "mock-chat-rhodes-01",',
          '      chat: [',
          '        { name: "陈博士", is_user: true, mes: "早上好，今天罗德岛舰桥一切正常吗？", swipe_id: 0 },',
          '        { name: "凯尔希", is_user: false, mes: "罗德岛舰桥的灯光微微偏冷。凯尔希站在战术屏幕前：“前线的监测数据已经传回来了，{{user}}。”", swipe_id: 0 },',
          '        { name: "阿米娅", is_user: false, mes: "阿米娅走近一步：“{{user}}，我们立刻确认维多利亚前线的异常波动。”", swipe_id: 0 },',
          '      ],',
          '      eventSource: {',
          '        on(ev, fn) { const s = stListeners.get(ev) || new Set(); s.add(fn); stListeners.set(ev, s); },',
          '        removeListener(ev, fn) { stListeners.get(ev)?.delete(fn); },',
          '        emit(ev, ...args) { for (const fn of stListeners.get(ev) || []) fn(...args); },',
          '      },',
          '      eventTypes: { CHARACTER_MESSAGE_RENDERED: "character_message_rendered", CHAT_CHANGED: "chat_id_changed", GENERATION_STARTED: "generation_started", GENERATION_ENDED: "generation_ended", GENERATION_STOPPED: "generation_stopped", MESSAGE_DELETED: "message_deleted", MESSAGE_SWIPED: "message_swiped", MESSAGE_EDITED: "message_edited" },',
          '      extensionSettings: {},',
          '      saveSettingsDebounced() { window.__ST_SETTINGS_SAVED__ += 1; },',
          '    };',
          '    window.SillyTavern = { getContext: () => stContext, getCurrentChatId: () => stContext.chatId };',
          '  </script>',
          '  <script src="/dist/index.js"></script>',
          '</body>',
          '</html>',
        ].join('\n');
        send(response, 200, 'text/html; charset=utf-8', html);
        return;
      }

      if (pathname === '/st-mock-iframe') {
        const html = [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '<head>',
          '  <meta charset="utf-8" />',
          '  <title>TavernHelper Iframe Mock Host</title>',
          '  <style>',
          '    body { margin: 0; padding: 20px; background: #14171d; color: #e5e8f0; font-family: system-ui, sans-serif; }',
          '    #chat { max-width: 820px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }',
          '    .mes { padding: 12px 14px; border: 1px solid #2b303c; border-radius: 6px; background: #1c2029; }',
          '    .mes_header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }',
          '    .name_text { font-weight: 700; color: #ffdf6b; }',
          '    .mes_text { line-height: 1.6; white-space: pre-wrap; }',
          '    #th-script-buttons { max-width: 820px; margin: 14px auto 0; display: flex; gap: 8px; }',
          '    .th-script-btn { padding: 6px 12px; border: 1px solid #4c556a; background: #222733; color: #f0f2f8; cursor: pointer; }',
          '  </style>',
          '</head>',
          '<body>',
          '  <div id="chat">',
          '    <div class="mes" mesid="0" is_user="true">',
          '      <div class="mes_block">',
          '        <div class="mes_header"><span class="name_text">博士</span></div>',
          '        <div class="mes_text">早上好，今天罗德岛舰桥一切正常吗？</div>',
          '      </div>',
          '    </div>',
          '    <div class="mes" mesid="1" is_user="false">',
          '      <div class="mes_block">',
          '        <div class="mes_header"><span class="name_text">凯尔希</span></div>',
          '        <div class="mes_text">罗德岛舰桥的灯光微微偏冷。凯尔希站在战术屏幕前：“前线的监测数据已经传回来了，{{user}}。”</div>',
          '      </div>',
          '    </div>',
          '    <div class="mes" mesid="2" is_user="false">',
          '      <div class="mes_block">',
          '        <div class="mes_header"><span class="name_text">阿米娅</span></div>',
          '        <div class="mes_text">阿米娅走近一步：“{{user}}，我们立刻确认维多利亚前线的异常波动。”</div>',
          '      </div>',
          '    </div>',
          '  </div>',
          '  <div id="th-script-buttons"></div>',
          '  <div id="send_form" style="max-width:820px;margin:16px auto 0;display:flex;gap:8px;">',
          '    <textarea id="send_textarea" rows="2" style="flex:1;background:#1c2029;color:#e5e8f0;border:1px solid #3c4252;padding:8px;"></textarea>',
          '    <button id="send_but" type="button" style="padding:8px 16px;">发送</button>',
          '  </div>',
          '  <script>',
          '    window.__ST_SETTINGS_SAVED__ = 0;',
          '    window.__ST_TOASTS__ = [];',
          '    window.__ST_SENT_MESSAGES__ = [];',
          '    window.__ST_INPUT_EVENTS__ = 0;',
          '    document.getElementById("send_textarea")?.addEventListener("input", () => { window.__ST_INPUT_EVENTS__ += 1; });',
          '    document.getElementById("send_but")?.addEventListener("click", () => {',
          '      const ta = document.getElementById("send_textarea");',
          '      if (ta && ta.value.trim()) { window.__ST_SENT_MESSAGES__.push(ta.value.trim()); ta.value = ""; }',
          '    });',
          '    window.toastr = { info(m, t) { window.__ST_TOASTS__.push({ level: "info", m, t }); }, error(m, t) { window.__ST_TOASTS__.push({ level: "error", m, t }); } };',
          '    const thBus = new Map();',
          '    window.tavern_events = { CHARACTER_MESSAGE_RENDERED: "character_message_rendered", CHAT_CHANGED: "chat_id_changed", GENERATION_STARTED: "generation_started", GENERATION_ENDED: "generation_ended", GENERATION_STOPPED: "generation_stopped", MESSAGE_DELETED: "message_deleted", MESSAGE_SWIPED: "message_swiped", MESSAGE_EDITED: "message_edited" };',
          '    window.eventOn = function (ev, fn) { const s = thBus.get(ev) || new Set(); s.add(fn); thBus.set(ev, s); return { stop() { s.delete(fn); } }; };',
          '    window.getButtonEvent = function (name) { return "th_btn:" + name; };',
          '    window.appendInexistentScriptButtons = function (buttons) {',
          '      const bar = document.getElementById("th-script-buttons");',
          '      for (const b of buttons || []) {',
          '        if (!bar || bar.querySelector("[data-th-btn=\\"" + b.name + "\\"]")) continue;',
          '        const btn = document.createElement("button");',
          '        btn.type = "button";',
          '        btn.className = "th-script-btn";',
          '        btn.dataset.thBtn = b.name;',
          '        btn.textContent = b.name;',
          '        btn.onclick = () => { for (const fn of thBus.get("th_btn:" + b.name) || []) fn(); };',
          '        bar.appendChild(btn);',
          '      }',
          '    };',
          '    const stContext = {',
          '      characters: [{ name: "凯尔希" }],',
          '      characterId: 0,',
          '      name1: "陈博士",',
          '      name2: "凯尔希",',
          '      chatId: "mock-th-iframe-01",',
          '      chat: [',
          '        { name: "陈博士", is_user: true, mes: "早上好，今天罗德岛舰桥一切正常吗？", swipe_id: 0 },',
          '        { name: "凯尔希", is_user: false, mes: "罗德岛舰桥的灯光微微偏冷。凯尔希站在战术屏幕前：“前线的监测数据已经传回来了，{{user}}。”", swipe_id: 0 },',
          '        { name: "阿米娅", is_user: false, mes: "阿米娅走近一步：“{{user}}，我们立刻确认维多利亚前线的异常波动。”", swipe_id: 0 },',
          '      ],',
          '      eventSource: { on() {}, removeListener() {} },',
          '      eventTypes: window.tavern_events,',
          '      extensionSettings: {},',
          '      saveSettingsDebounced() { window.__ST_SETTINGS_SAVED__ += 1; },',
          '    };',
          '    window.SillyTavern = { getContext: () => stContext, getCurrentChatId: () => stContext.chatId };',
          '    let reloadSeq = 0;',
          '    window.mountTavernHelperIframe = function () {',
          '      const old = document.getElementById("th-script-frame");',
          '      if (old) old.remove();',
          '      reloadSeq += 1;',
          '      return new Promise((resolve, reject) => {',
          '        const iframe = document.createElement("iframe");',
          '        iframe.id = "th-script-frame";',
          '        iframe.style.display = "none";',
          '        iframe.src = "/st-mock-iframe-worker?v=" + reloadSeq;',
          '        iframe.onload = () => resolve(reloadSeq);',
          '        iframe.onerror = (e) => reject(e);',
          '        document.body.appendChild(iframe);',
          '      });',
          '    };',
          '    window.unmountTavernHelperIframe = function () {',
          '      const old = document.getElementById("th-script-frame");',
          '      if (old) old.remove();',
          '    };',
          '    void window.mountTavernHelperIframe();',
          '  </script>',
          '</body>',
          '</html>',
        ].join('\n');
        send(response, 200, 'text/html; charset=utf-8', html);
        return;
      }

      if (pathname === '/st-mock-iframe-worker') {
        const html = [
          '<!doctype html>',
          '<html><head><meta charset="utf-8" /></head><body>',
          '<script>',
          '  window.tavern_events = window.parent.tavern_events;',
          '  window.eventOn = window.parent.eventOn;',
          '  window.getButtonEvent = window.parent.getButtonEvent;',
          '  window.appendInexistentScriptButtons = window.parent.appendInexistentScriptButtons;',
          '  window.toastr = window.parent.toastr;',
          '</script>',
          '<script src="/dist/tavernhelper/ark-story-player.bundle.js"></script>',
          '</body></html>',
        ].join('\n');
        send(response, 200, 'text/html; charset=utf-8', html);
        return;
      }

      if (pathname.startsWith('/dist/')) {
        await serveUnderPrefix(response, pathname, '/dist/', DIST_DIR);
        return;
      }

      if (pathname.startsWith('/data/generated/')) {
        await serveUnderPrefix(response, pathname, '/data/generated/', GENERATED_DIR);
        return;
      }

      if (pathname.startsWith('/api/ui/')) {
        let relative;
        try {
          relative = decodeURIComponent(pathname.slice('/api/ui/'.length));
        } catch {
          send(response, 400, 'text/plain; charset=utf-8', 'bad path');
          return;
        }
        const candidates = [LOCAL_FONT_ROOT, UI_FONT_ROOT];
        for (const root of candidates) {
          const resolved = path.resolve(root, relative);
          if (isInside(resolved, root) && (await isFile(resolved))) {
            const type =
              CONTENT_TYPES.get(path.extname(resolved).toLowerCase()) ?? 'application/octet-stream';
            send(response, 200, type, await readFile(resolved));
            return;
          }
        }
        send(response, 404, 'text/plain; charset=utf-8', 'not found');
        return;
      }

      if (pathname.startsWith('/api/assets/portrait/')) {
        const rest = pathname.slice('/api/assets/portrait/'.length);
        const slash = rest.indexOf('/');
        if (slash <= 0 || slash === rest.length - 1) {
          sendJson(response, 400, { error: '路径格式应为 /api/assets/portrait/:pack/:sprite' });
          return;
        }
        const packId = decodeURIComponent(rest.slice(0, slash));
        const spriteName = decodeURIComponent(rest.slice(slash + 1));
        await handlePortraitAsset(response, packId, spriteName);
        return;
      }

      if (pathname.startsWith('/api/assets/background/')) {
        const id = decodeURIComponent(pathname.slice('/api/assets/background/'.length));
        await handleCatalogFileAsset(response, 'background_catalog.json', 'backgrounds', id);
        return;
      }

      if (pathname.startsWith('/api/assets/cg/')) {
        const id = decodeURIComponent(pathname.slice('/api/assets/cg/'.length));
        await handleCatalogFileAsset(response, 'cg_catalog.json', 'cgs', id);
        return;
      }

      if (pathname.startsWith('/api/assets/item/')) {
        const id = decodeURIComponent(pathname.slice('/api/assets/item/'.length));
        await handleItemAsset(response, id);
        return;
      }

      if (pathname.startsWith('/api/assets/avatar/')) {
        const id = decodeURIComponent(pathname.slice('/api/assets/avatar/'.length));
        await handleAvatarAsset(response, id);
        return;
      }

      if (pathname.startsWith('/api/assets/bgm/')) {
        const key = decodeURIComponent(pathname.slice('/api/assets/bgm/'.length));
        await handleBgmAsset(response, key);
        return;
      }

      if (pathname.startsWith('/api/assets/sfx/')) {
        const key = decodeURIComponent(pathname.slice('/api/assets/sfx/'.length));
        await handleSfxAsset(response, key);
        return;
      }

      if (pathname === '/api/showcase/list') {
        sendJson(response, 200, {
          items: SHOWCASE_SCENES.map((scene) => ({
            id: scene.id,
            group: scene.group,
            title: scene.title,
            expected: scene.expected,
          })),
        });
        return;
      }

      if (pathname === '/api/presets') {
        const items = Object.entries(PRESET_SPECS).map(([name, spec]) => ({
          name,
          title: spec.title,
          note: spec.note,
        }));
        sendJson(response, 200, { items });
        return;
      }

      if (pathname.startsWith('/api/presets/')) {
        const name = decodeURIComponent(pathname.slice('/api/presets/'.length));
        const preset = await resolvePreset(name);
        if (preset === null) {
          sendJson(response, 404, { error: `预设不存在或本地源文件缺失：${name}` });
          return;
        }
        sendJson(response, 200, preset);
        return;
      }

      if (pathname === '/api/stories/list') {
        const query = (requestUrl.searchParams.get('q') ?? '').trim().toLowerCase();
        const includeAll = requestUrl.searchParams.get('all') === '1';
        const rawLimit = Number(requestUrl.searchParams.get('limit') ?? 160);
        const limit = Number.isFinite(rawLimit)
          ? Math.min(Math.max(1, Math.floor(rawLimit)), 500)
          : 160;
        const all = await getStoriesIndex();
        const baseList = includeAll ? all : all.filter((item) => !item.isStub);
        const filtered =
          query.length === 0
            ? baseList
            : baseList.filter(
                (item) =>
                  item.path.toLowerCase().includes(query) ||
                  item.groupLabel.toLowerCase().includes(query),
              );
        sendJson(response, 200, {
          total: filtered.length,
          filteredStubs: all.length - baseList.length,
          items: filtered.slice(0, limit),
        });
        return;
      }

      if (pathname === '/api/stories/read') {
        const rel = requestUrl.searchParams.get('path') ?? '';
        if (rel.trim().length === 0 || !rel.toLowerCase().endsWith('.txt')) {
          sendJson(response, 400, { error: 'path 参数必须指向 .txt 剧本文件' });
          return;
        }
        const abs = path.resolve(STORIES_ROOT, rel);
        if (!isInside(abs, STORIES_ROOT)) {
          sendJson(response, 403, { error: 'forbidden' });
          return;
        }
        if (!(await isFile(abs))) {
          sendJson(response, 404, { error: `剧本不存在：${rel}` });
          return;
        }
        const dsl = await readFile(abs, 'utf8');
        sendJson(response, 200, { path: rel, dsl });
        return;
      }

      send(response, 404, 'text/plain; charset=utf-8', 'not found');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[local-server] request failed (${pathname}): ${detail}`);
      if (!response.headersSent) {
        sendJson(response, 500, { error: detail });
      } else {
        response.end();
      }
    }
  };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[local-server] ${error instanceof Error ? error.message : String(error)}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  const version = await readVersion();
  const server = createServer(createHandler(() => version));

  server.on('error', (error) => {
    console.error(
      `[local-server] 启动失败：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });

  server.listen(options.port, options.host, () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : options.port;
    const url = `http://${options.host}:${port}`;
    console.log(`[local-server] ready ${url}`);
    if (!options.ci) {
      openBrowser(url);
    }
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
