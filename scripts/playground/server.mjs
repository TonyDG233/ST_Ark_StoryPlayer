#!/usr/bin/env node
/**
 * 项目独立本地预览与只读资产代理服务（零框架、零打包）。
 * - 静态直载 `dist/index.js` + `dist/style.css`（直接验证生产构建产物）；
 * - 依据 `data/generated/*.json` 正式索引只读映射 `reference/game_assets/`；
 * - 本地立绘存在独立 `[alpha]` 遮罩时，在代理层实时合成为透明 RGBA PNG 返回（纯内存 LRU，不落盘）；
 * - 提供 `reference/game_assets/1_stories/` 下 `.txt` 只读列表与读取入口，零依赖 `reference/tagging_tasks/`。
 */

import { spawn } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compositeRgbAndAlphaPng } from './png-alpha.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAYGROUND_DIR = path.join(ROOT_DIR, 'scripts', 'playground');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const GENERATED_DIR = path.join(ROOT_DIR, 'data', 'generated');
const REF_ROOT = path.join(ROOT_DIR, 'reference', 'game_assets');
const CHARACTERS_ROOT = path.join(REF_ROOT, '4_visual_assets', 'characters');
const ITEMS_ROOT = path.join(REF_ROOT, '4_visual_assets', 'items');
const STORIES_ROOT = path.join(REF_ROOT, '1_stories');
const STORY_VARIABLES_PATH = path.join(REF_ROOT, '2_mappings', 'story_variables.json');
const LOCAL_FONT_ROOT = path.join(ROOT_DIR, 'reference', 'fonts');
const UI_FONT_ROOT = path.join(REF_ROOT, '3_ui_and_specs', 'fonts');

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
let characterDirsMap = null;
let storiesIndexCache = null;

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

async function handlePortraitAsset(response, packId, spriteName) {
  const packDir = await resolvePackDir(packId);
  if (packDir === null) {
    sendJson(response, 404, { error: `本地立绘包不存在：${packId}` });
    return;
  }
  const filesMap = await listDirFilesMap(packDir);
  const basePath = findPngInDir(filesMap, spriteName);
  if (basePath === null) {
    sendJson(response, 404, { error: `立绘贴图不存在：${packId}/${spriteName}` });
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
  if (hit === null) {
    sendJson(response, 404, { error: `${catalogFile} 未命中：${id}` });
    return;
  }
  const entry = hit.value;
  const relPath = typeof entry?.path === 'string' ? entry.path : null;
  if (relPath === null) {
    sendJson(response, 404, {
      error: `资源无本地文件（availability=${entry?.availability ?? 'unknown'}）`,
      online: entry?.online ?? null,
    });
    return;
  }
  const abs = path.resolve(REF_ROOT, relPath);
  if (!isInside(abs, REF_ROOT) || !(await isFile(abs))) {
    sendJson(response, 404, { error: `本地文件缺失：${relPath}` });
    return;
  }
  const type = CONTENT_TYPES.get(path.extname(abs).toLowerCase()) ?? 'application/octet-stream';
  send(response, 200, type, await readFile(abs));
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
  if (hit === null) {
    sendJson(response, 404, { error: `bgm_catalog 未命中：${rawKey}` });
    return;
  }
  const entry = hit.value;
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
  if (relPath === null) {
    sendJson(response, 404, {
      error: `BGM 无本地文件（availability=${entry?.availability ?? 'unknown'}）`,
      online: entry?.online ?? null,
    });
    return;
  }
  const abs = path.resolve(REF_ROOT, relPath);
  if (!isInside(abs, REF_ROOT) || !(await isFile(abs))) {
    sendJson(response, 404, { error: `本地 BGM 文件缺失：${relPath}` });
    return;
  }
  const type = CONTENT_TYPES.get(path.extname(abs).toLowerCase()) ?? 'audio/wav';
  send(response, 200, type, await readFile(abs), { 'X-Ark-Audio-Resolved': hit.key });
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
  if (hit === null) {
    sendJson(response, 404, { error: `sfx_catalog 未命中：${rawKey}` });
    return;
  }
  const relPath = typeof hit.value?.path === 'string' ? hit.value.path : null;
  if (relPath === null) {
    sendJson(response, 404, { error: `SFX 无本地文件：${rawKey}` });
    return;
  }
  const abs = path.resolve(REF_ROOT, relPath);
  if (!isInside(abs, REF_ROOT) || !(await isFile(abs))) {
    sendJson(response, 404, { error: `本地 SFX 文件缺失：${relPath}` });
    return;
  }
  const type = CONTENT_TYPES.get(path.extname(abs).toLowerCase()) ?? 'audio/wav';
  send(response, 200, type, await readFile(abs), { 'X-Ark-Audio-Resolved': hit.key });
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
    sendJson(response, 404, { error: `本地道具图片未找到：${rawId}` });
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
  sendJson(response, 404, { error: `头像资源未命中：${rawHead}` });
}

// ===== 本地真实剧本只读枚举与读取（1_stories/**/*.txt） =====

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
        list.push({ path: rel, bytes: info.size });
      }
    }
  };
  await walk(STORIES_ROOT);
  list.sort((a, b) => a.path.localeCompare(b.path));
  storiesIndexCache = list;
  return list;
}

async function resolvePreset(name) {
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

function createHandler(getVersion) {
  return async function handler(request, response) {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      send(response, 405, 'text/plain; charset=utf-8', 'method not allowed');
      return;
    }

    let requestUrl;
    let pathname;
    try {
      requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      pathname = requestUrl.pathname;
    } catch {
      send(response, 400, 'text/plain; charset=utf-8', 'bad request');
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
        const rawLimit = Number(requestUrl.searchParams.get('limit') ?? 50);
        const limit = Number.isFinite(rawLimit)
          ? Math.min(Math.max(1, Math.floor(rawLimit)), 200)
          : 50;
        const all = await getStoriesIndex();
        const filtered =
          query.length === 0 ? all : all.filter((item) => item.path.toLowerCase().includes(query));
        sendJson(response, 200, {
          total: filtered.length,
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
