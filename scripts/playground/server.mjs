#!/usr/bin/env node
/**
 * 零框架演练台服务器：Node HTTP + esbuild 内存 bundle。
 * 只服务 scripts/playground 的页面与合成资源；/ref/* 只读映射本地素材隔离区。
 * 不写仓库文件，不依赖 express / vite / webpack。
 */

import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { resolveRealCase } from './real-case.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAYGROUND_DIR = path.join(ROOT_DIR, 'scripts', 'playground');
const ENTRY_FILE = path.join(PLAYGROUND_DIR, 'main.ts');
const INDEX_FILE = path.join(PLAYGROUND_DIR, 'index.html');
const DATA_ROOT = path.join(ROOT_DIR, 'data');
const REF_ROOT = path.join(ROOT_DIR, 'reference', 'game_assets');
const STORY_ROOT = path.join(REF_ROOT, '1_stories', 'activities');
// 本地派生缓存/索引（tagging_tasks 为活动隔离根；历史数据见 _deprecated_tagging_work_202611）
const TAGGING_ROOT = path.join(ROOT_DIR, 'reference', 'tagging_tasks');
const ASSET_INDEX_FILE = path.join(TAGGING_ROOT, 'asset_paths.json');
const BACKGROUNDS_INDEX_FILE = path.join(TAGGING_ROOT, 'index', 'backgrounds.json');

/**
 * 真实案例只读来源：逐字取 reference/game_assets 内的原版剧本行。
 * solo 非连续（背景 476 + 阿米娅 453/454）；multi 取 179/163/183/173/164 的关键行。
 */
const REAL_SCENES = {
  solo: {
    file: 'level_act25side_09_end.txt',
    lines: [476, 453, 454],
    note: '非连续：背景 476 + 阿米娅 #3 入场 453 + 对白 454，逐字取自原文件',
  },
  multi: {
    file: 'level_act6d5_st03.txt',
    lines: [179, 163, 183, 173, 164],
    note: '非连续：背景 179 + 阿米娅/陈 163/173（focus=2）+ 年 183 + 陈对白 164，逐字取自原文件',
  },
};
const UI_ROOT = path.join(
  ROOT_DIR,
  'reference',
  'game_assets',
  '0_demo_player',
  'demo',
  'assets',
  'ui',
);
const UI_FONT_ROOT = path.join(ROOT_DIR, 'reference', 'game_assets', '3_ui_and_specs', 'fonts');
const FONT_EXTENSIONS = new Set(['.otf', '.ttf', '.woff', '.woff2']);
/** 目标卡实际没有 NotoSansHans-Medium.otf，按仓库内真实字体文件做等价别名。 */
const UI_FONT_ALIASES = new Map([['NotoSansHans-Medium.otf', 'SourceHanSansCN-Bold.otf']]);
const VIRTUAL_OUTDIR = path.join(PLAYGROUND_DIR, '.virtual');

const DEFAULT_PORT = 4173;
const DEFAULT_HOST = '127.0.0.1';

const CONTENT_TYPES = new Map([
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.mp3', 'audio/mpeg'],
  ['.json', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.otf', 'font/otf'],
  ['.ttf', 'font/ttf'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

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

function colorOf(seed) {
  let hash = 0;
  for (const ch of seed) {
    hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue} 62% 52%)`;
}

function portraitSvg(label, seed) {
  const colors = [
    colorOf(`${seed}-1`),
    colorOf(`${seed}-2`),
    colorOf(`${seed}-3`),
    colorOf(`${seed}-4`),
  ];
  const blocks = colors
    .map((color, index) => {
      const column = index % 2;
      const row = Math.floor(index / 2);
      const x = column * 300;
      const y = row * 450;
      return [
        `<rect x="${x + 14}" y="${y + 14}" width="272" height="422" rx="20" fill="${color}" stroke="#0b0f14" stroke-width="6"/>`,
        `<text x="${x + 150}" y="${y + 300}" font-size="190" font-weight="700" text-anchor="middle" fill="#0b0f14" opacity="0.72">${index + 1}</text>`,
      ].join('');
    })
    .join('');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900">',
    '<rect width="600" height="900" fill="#121820"/>',
    blocks,
    `<text x="300" y="40" font-size="26" font-family="monospace" text-anchor="middle" fill="#e9edf2">PORTRAIT ${label}</text>`,
    '</svg>',
  ].join('');
}

function expressionSvg(label, seed) {
  const color = colorOf(`expr-${seed}`);
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">',
    `<circle cx="100" cy="100" r="92" fill="${color}" stroke="#0b0f14" stroke-width="6"/>`,
    '<circle cx="68" cy="78" r="12" fill="#0b0f14"/>',
    '<circle cx="132" cy="78" r="12" fill="#0b0f14"/>',
    '<path d="M60 132 Q100 164 140 132" fill="none" stroke="#0b0f14" stroke-width="8" stroke-linecap="round"/>',
    `<text x="100" y="190" font-size="18" font-family="monospace" text-anchor="middle" fill="#e9edf2">${label}</text>`,
    '</svg>',
  ].join('');
}

function backgroundSvg(label, seed) {
  const bands = Array.from({ length: 6 }, (_, index) => {
    const color = colorOf(`${seed}-band-${index}`);
    const height = 150;
    return `<rect x="0" y="${index * height}" width="1600" height="${height}" fill="${color}"/>`;
  }).join('');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900">',
    bands,
    '<rect x="40" y="40" width="1520" height="820" fill="none" stroke="#0b0f14" stroke-width="12" opacity="0.6"/>',
    `<text x="800" y="470" font-size="96" font-family="monospace" text-anchor="middle" fill="#f6f8fa" stroke="#0b0f14" stroke-width="4" paint-order="stroke">${label}</text>`,
    '</svg>',
  ].join('');
}

function cgSvg() {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">',
    '<rect width="1200" height="675" fill="#1b2530"/>',
    '<rect x="40" y="40" width="1120" height="595" fill="#263447" stroke="#58a6ff" stroke-width="10"/>',
    '<circle cx="600" cy="300" r="140" fill="#58a6ff" opacity="0.35"/>',
    '<text x="600" y="320" font-size="64" font-family="monospace" text-anchor="middle" fill="#e9edf2">CG-01</text>',
    '<text x="600" y="560" font-size="28" font-family="monospace" text-anchor="middle" fill="#9aa4b2">synthetic calibration frame</text>',
    '</svg>',
  ].join('');
}

/** 0.2s / 22050Hz / 16bit 单声道静音 WAV。 */
function silentWav(durationSec = 0.2, sampleRate = 22050) {
  const samples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

function syntheticAsset(name) {
  if (name.startsWith('missing/')) {
    return { status: 404, body: 'missing asset' };
  }
  if (name === 'silent.wav') {
    return { body: silentWav(), type: 'audio/wav' };
  }
  if (name === 'portrait-a.svg') {
    return { body: portraitSvg('A', 'portrait-a'), type: CONTENT_TYPES.get('.svg') };
  }
  if (name === 'portrait-b.svg') {
    return { body: portraitSvg('B', 'portrait-b'), type: CONTENT_TYPES.get('.svg') };
  }
  if (name === 'bg-roof.svg') {
    return { body: backgroundSvg('BG ROOF', 'bg-roof'), type: CONTENT_TYPES.get('.svg') };
  }
  if (name === 'bg-hall.svg') {
    return { body: backgroundSvg('BG HALL', 'bg-hall'), type: CONTENT_TYPES.get('.svg') };
  }
  if (name === 'bg-street.svg') {
    return { body: backgroundSvg('BG STREET', 'bg-street'), type: CONTENT_TYPES.get('.svg') };
  }
  if (name === 'cg-01.svg') {
    return { body: cgSvg(), type: CONTENT_TYPES.get('.svg') };
  }
  if (name.startsWith('expr-a-') && name.endsWith('.svg')) {
    const label = name.slice('expr-a-'.length, -'.svg'.length);
    return { body: expressionSvg(`A:${label}`, label), type: CONTENT_TYPES.get('.svg') };
  }
  return null;
}

function formatBuildError(error) {
  if (typeof error === 'object' && error !== null && Array.isArray(error.errors)) {
    return error.errors
      .map((item) => {
        const location = item.location;
        const where =
          typeof location === 'object' && location !== null
            ? `${location.file}:${location.line}:${location.column} `
            : '';
        return `${where}${item.text}`;
      })
      .join('\n');
  }
  return error instanceof Error ? error.message : String(error);
}

function send(response, status, type, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
  });
  response.end(payload);
}

async function bundle() {
  const result = await esbuild.build({
    entryPoints: [ENTRY_FILE],
    outdir: VIRTUAL_OUTDIR,
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
    loader: { '.css': 'css' },
    // /ui/* 是运行时只读路由，交给浏览器请求；不让 esbuild 去磁盘解析。
    external: ['/ui/*'],
  });
  let js = '';
  let css = '';
  for (const file of result.outputFiles ?? []) {
    if (file.path.endsWith('.css')) {
      css = file.text;
    } else if (file.path.endsWith('.js')) {
      js = file.text;
    }
  }
  return { js, css };
}

function pad(num) {
  return String(num).padStart(2, '0');
}

function timestamp() {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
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
  } catch (error) {
    console.warn(`[playground] 无法自动打开浏览器：${formatBuildError(error)}`);
  }
}

async function readVersion() {
  try {
    const raw = await readFile(path.join(ROOT_DIR, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** 只读静态路由：路径规范化 + 前缀校验，越界 403、缺失 404。 */
async function serveUnderPrefix(response, pathname, prefix, root) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    send(response, 400, 'text/plain; charset=utf-8', 'bad path');
    return;
  }
  const resolved = path.resolve(root, relative);
  const inside = resolved === root || resolved.startsWith(root + path.sep);
  if (!inside) {
    send(response, 403, 'text/plain; charset=utf-8', 'forbidden');
    return;
  }
  let info;
  try {
    info = await stat(resolved);
  } catch {
    send(response, 404, 'text/plain; charset=utf-8', 'not found');
    return;
  }
  if (!info.isFile()) {
    send(response, 404, 'text/plain; charset=utf-8', 'not found');
    return;
  }
  const type =
    CONTENT_TYPES.get(path.extname(resolved).toLowerCase()) ?? 'application/octet-stream';
  try {
    send(response, 200, type, await readFile(resolved));
  } catch {
    send(response, 404, 'text/plain; charset=utf-8', 'not found');
  }
}

async function serveReference(response, pathname) {
  await serveUnderPrefix(response, pathname, '/ref/', REF_ROOT);
}

/** /real/* 直通 reference/game_assets；真实案例的立绘与背景由此取流。 */
async function serveReal(response, pathname) {
  await serveUnderPrefix(response, pathname, '/real/', REF_ROOT);
}

/** /data/* 只读映射仓库 data/；路径规范化由 serveUnderPrefix 负责防穿越。 */
async function serveData(response, pathname) {
  await serveUnderPrefix(response, pathname, '/data/', DATA_ROOT);
}

function encodeRealPath(relative) {
  return `/real/${relative
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
}

async function fileExists(relative) {
  try {
    return (await stat(path.join(REF_ROOT, relative))).isFile();
  } catch {
    return false;
  }
}

let assetIndexCache = null;
let backgroundsCache = null;

async function readJsonFile(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** basename 索引缺失时用真实素材案例重建一次（与 /api/real/case 共用缓存）。 */
async function loadAssetIndex() {
  if (assetIndexCache !== null) {
    return assetIndexCache;
  }
  let index = await readJsonFile(ASSET_INDEX_FILE);
  if (index === null || typeof index !== 'object' || Object.keys(index).length === 0) {
    await resolveRealCase().catch(() => null);
    index = await readJsonFile(ASSET_INDEX_FILE);
  }
  if (index === null || typeof index !== 'object') {
    return {};
  }
  assetIndexCache = index;
  return index;
}

async function loadBackgrounds() {
  if (backgroundsCache !== null) {
    return backgroundsCache;
  }
  const doc = await readJsonFile(BACKGROUNDS_INDEX_FILE);
  const list = Array.isArray(doc?.backgrounds) ? doc.backgrounds : [];
  const map = new Map();
  for (const entry of list) {
    if (typeof entry?.id === 'string' && typeof entry?.path === 'string') {
      map.set(entry.id, entry.path);
    }
  }
  backgroundsCache = map;
  return map;
}

/** T_xxx / T_xxx[alpha] 走 basename 索引；背景 id 走 backgrounds.json；一律返回 /real/*。 */
async function resolveRealId(id) {
  const backgrounds = await loadBackgrounds();
  const byBackground = backgrounds.get(id);
  if (typeof byBackground === 'string' && (await fileExists(byBackground))) {
    return encodeRealPath(byBackground);
  }

  const index = await loadAssetIndex();
  const key = id.toLowerCase();
  const candidates = index[key];
  if (!Array.isArray(candidates)) {
    return null;
  }
  for (const relative of candidates) {
    if (typeof relative === 'string' && (await fileExists(relative))) {
      return encodeRealPath(relative);
    }
  }
  return null;
}

async function resolveRealIds(ids) {
  const resolved = {};
  for (const id of ids) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      continue;
    }
    resolved[id] = await resolveRealId(id);
  }
  return resolved;
}

async function resolveRealScene(mode) {
  const spec = REAL_SCENES[mode];
  if (spec === undefined) {
    return null;
  }
  let text;
  try {
    text = await readFile(path.join(STORY_ROOT, spec.file), 'utf8');
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  const selected = [];
  for (const lineNumber of spec.lines) {
    const line = lines[lineNumber - 1];
    if (typeof line !== 'string' || !line.trimStart().startsWith('[')) {
      return null;
    }
    selected.push(line);
  }
  const contiguous = spec.lines.every(
    (lineNumber, index) => index === 0 || lineNumber === spec.lines[index - 1] + 1,
  );
  return {
    dsl: selected.join('\n'),
    provenance: {
      file: `reference/game_assets/1_stories/activities/${spec.file}`,
      lines: [...spec.lines],
      note: spec.note,
      nonContiguous: !contiguous,
    },
  };
}

async function serveUi(response, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice('/ui/'.length));
  } catch {
    send(response, 400, 'text/plain; charset=utf-8', 'bad path');
    return;
  }
  if (relative.length === 0) {
    send(response, 404, 'text/plain; charset=utf-8', 'not found');
    return;
  }

  const candidates = [];
  const primary = path.resolve(UI_ROOT, relative);
  if (primary === UI_ROOT || primary.startsWith(UI_ROOT + path.sep)) {
    candidates.push(primary);
  }
  const alias = UI_FONT_ALIASES.get(relative);
  if (alias !== undefined) {
    const fontPath = path.resolve(UI_FONT_ROOT, alias);
    if (fontPath === UI_FONT_ROOT || fontPath.startsWith(UI_FONT_ROOT + path.sep)) {
      candidates.push(fontPath);
    }
  }
  if (FONT_EXTENSIONS.has(path.extname(relative).toLowerCase())) {
    const fontPath = path.resolve(UI_FONT_ROOT, relative);
    if (fontPath === UI_FONT_ROOT || fontPath.startsWith(UI_FONT_ROOT + path.sep)) {
      candidates.push(fontPath);
    }
  }
  if (candidates.length === 0) {
    send(response, 403, 'text/plain; charset=utf-8', 'forbidden');
    return;
  }

  for (const candidate of candidates) {
    let info;
    try {
      info = await stat(candidate);
    } catch {
      continue;
    }
    if (!info.isFile()) {
      continue;
    }
    const type =
      CONTENT_TYPES.get(path.extname(candidate).toLowerCase()) ?? 'application/octet-stream';
    try {
      send(response, 200, type, await readFile(candidate));
    } catch {
      continue;
    }
    return;
  }
  send(response, 404, 'text/plain; charset=utf-8', 'not found');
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
      if (pathname === '/' || pathname === '/index.html') {
        const template = await readFile(INDEX_FILE, 'utf8');
        const html = template.replaceAll('__PLAYGROUND_VERSION__', `v${getVersion()}`);
        if (method === 'HEAD') {
          response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          response.end();
          return;
        }
        send(response, 200, 'text/html; charset=utf-8', html);
        return;
      }

      if (pathname === '/main.js' || pathname === '/main.css') {
        try {
          const built = await bundle();
          if (pathname === '/main.js') {
            send(response, 200, 'text/javascript; charset=utf-8', built.js);
          } else {
            send(response, 200, 'text/css; charset=utf-8', built.css);
          }
        } catch (error) {
          const detail = formatBuildError(error);
          console.error(`[playground] ${timestamp()} bundle failed:\n${detail}`);
          if (pathname === '/main.js') {
            const script = `console.error(${JSON.stringify(`[playground] bundle failed: ${detail}`)});`;
            send(response, 500, 'text/javascript; charset=utf-8', script);
          } else {
            send(response, 500, 'text/css; charset=utf-8', `/* bundle failed: ${detail} */`);
          }
        }
        return;
      }

      if (pathname.startsWith('/assets/')) {
        let name;
        try {
          name = decodeURIComponent(pathname.slice('/assets/'.length));
        } catch {
          send(response, 400, 'text/plain; charset=utf-8', 'bad path');
          return;
        }
        const asset = syntheticAsset(name);
        if (asset === null) {
          send(response, 404, 'text/plain; charset=utf-8', 'not found');
          return;
        }
        if (asset.status === 404) {
          send(response, 404, 'text/plain; charset=utf-8', asset.body);
          return;
        }
        send(response, 200, asset.type ?? 'application/octet-stream', asset.body);
        return;
      }

      if (pathname.startsWith('/ui/')) {
        await serveUi(response, pathname);
        return;
      }

      if (pathname.startsWith('/data/')) {
        await serveData(response, pathname);
        return;
      }

      if (pathname === '/api/real/scene') {
        const mode = requestUrl.searchParams.get('mode') ?? 'solo';
        if (mode !== 'solo' && mode !== 'multi') {
          send(
            response,
            400,
            'application/json; charset=utf-8',
            JSON.stringify({ error: 'mode 必须是 solo 或 multi' }),
          );
          return;
        }
        const payload = await resolveRealScene(mode);
        if (payload === null) {
          send(
            response,
            404,
            'application/json; charset=utf-8',
            JSON.stringify({ error: `real scene unresolved: ${mode}` }),
          );
          return;
        }
        send(response, 200, 'application/json; charset=utf-8', JSON.stringify(payload));
        return;
      }

      if (pathname === '/api/real/resolve') {
        const raw = requestUrl.searchParams.get('ids') ?? '';
        const ids = raw
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
        const resolved = await resolveRealIds(ids);
        send(response, 200, 'application/json; charset=utf-8', JSON.stringify(resolved));
        return;
      }

      if (pathname === '/api/real/case') {
        const payload = await resolveRealCase();
        if (payload === null) {
          send(
            response,
            404,
            'application/json; charset=utf-8',
            JSON.stringify({ error: 'real case unresolved' }),
          );
          return;
        }
        send(response, 200, 'application/json; charset=utf-8', JSON.stringify(payload));
        return;
      }

      if (pathname.startsWith('/real/')) {
        await serveReal(response, pathname);
        return;
      }

      if (pathname.startsWith('/ref/')) {
        await serveReference(response, pathname);
        return;
      }

      send(response, 404, 'text/plain; charset=utf-8', 'not found');
    } catch (error) {
      console.error(`[playground] ${timestamp()} request failed: ${formatBuildError(error)}`);
      if (!response.headersSent) {
        send(response, 500, 'text/plain; charset=utf-8', 'internal error');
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
    console.error(`[playground] ${formatBuildError(error)}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  const version = await readVersion();
  const server = createServer(createHandler(() => version));

  server.on('error', (error) => {
    console.error(`[playground] 启动失败：${formatBuildError(error)}`);
    process.exitCode = 1;
  });

  server.listen(options.port, options.host, () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : options.port;
    const url = `http://${options.host}:${port}`;
    console.log(`[playground] ready ${url}`);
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
