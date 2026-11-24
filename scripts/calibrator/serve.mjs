#!/usr/bin/env node
/**
 * 立绘情绪校对台：仅绑定 127.0.0.1，只读 batches/results，原子写 data/overrides。
 * 零依赖，只使用 Node 内置模块；不进入 dist/。
 */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CALIBRATOR_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(CALIBRATOR_DIR, '..', '..');
// 旧情绪校对台只服务于迁移前批次；历史数据在 deprecated 目录（只读）。
// 如需指向新批次根，可设 ARK_TAGGING_TASKS_ROOT=reference/tagging_tasks。
const WORK_ROOT =
  process.env.ARK_TAGGING_TASKS_ROOT ??
  path.join(ROOT_DIR, 'reference', '_deprecated_tagging_work_202611');
const BATCH_ROOT = path.join(WORK_ROOT, 'batches');
const RESULTS_ROOT = path.join(WORK_ROOT, 'results');
const VALIDATED_ROOT = path.join(WORK_ROOT, 'validated');
const STATS_FILE = path.join(WORK_ROOT, 'stats', 'story_stats.json');
const OVERRIDES_ROOT = path.join(ROOT_DIR, 'data', 'overrides');
const OVERRIDE_FILE = path.join(OVERRIDES_ROOT, 'characters.override.json');

const DEFAULT_PORT = 4174;
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const LOW_CONFIDENCE = 0.55;
const EMOTIONS = ['平静', '开心', '微笑', '沉思', '严肃', '惊讶', '生气', '担忧'];
const CELL_FIELDS = new Set(['index', 'emotion', 'confidence']);
const TOP_FIELDS = new Set(['packId', 'cells']);

const STATIC_ROUTES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseArgs(argv) {
  const options = { port: DEFAULT_PORT, ci: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--ci') {
      options.ci = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/calibrator/serve.mjs [--port 4174] [--ci]');
      process.exit(0);
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? argv[index + 1] : arg.slice('--port='.length);
      if (arg === '--port') {
        index += 1;
      }
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`--port 非法：${value}`);
      }
      options.port = port;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function tryReadJson(file) {
  try {
    return await readJson(file);
  } catch {
    return null;
  }
}

function noStore(response, status, headers = {}) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    ...headers,
  });
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  noStore(response, status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function sendStatic(response, file, contentType) {
  try {
    const body = await readFile(path.join(CALIBRATOR_DIR, file));
    noStore(response, 200, {
      'Content-Type': contentType,
      'Content-Length': body.length,
    });
    response.end(body);
  } catch {
    sendJson(response, 404, { error: 'not found' });
  }
}

async function listJsonFiles(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
      .map((entry) => path.join(directory, entry.name));
  } catch {
    return [];
  }
}

async function loadBatches() {
  const manifests = new Map();
  let directories = [];
  try {
    directories = await readdir(BATCH_ROOT, { withFileTypes: true });
  } catch {
    return manifests;
  }
  for (const entry of directories) {
    if (!entry.isDirectory()) {
      continue;
    }
    const manifest = await tryReadJson(path.join(BATCH_ROOT, entry.name, 'batch_manifest.json'));
    if (manifest && typeof manifest.packId === 'string' && Array.isArray(manifest.cells)) {
      manifests.set(manifest.packId, manifest);
    }
  }
  return manifests;
}

async function loadCellLayer(directory) {
  const layer = new Map();
  for (const file of await listJsonFiles(directory)) {
    const payload = await tryReadJson(file);
    if (!payload || typeof payload.packId !== 'string' || !Array.isArray(payload.cells)) {
      continue;
    }
    const cells = new Map();
    for (const cell of payload.cells) {
      if (cell && Number.isInteger(cell.index)) {
        cells.set(cell.index, cell);
      }
    }
    layer.set(payload.packId, cells);
  }
  return layer;
}

async function loadResults() {
  const results = await loadCellLayer(RESULTS_ROOT);
  const validated = await loadCellLayer(VALIDATED_ROOT);
  for (const [packId, cells] of validated) {
    if (!results.has(packId)) {
      results.set(packId, cells);
    }
  }
  return results;
}

function cellsFromOverridePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const out = new Map();
  if (Array.isArray(payload.overrides)) {
    for (const item of payload.overrides) {
      if (item && typeof item.packId === 'string' && Array.isArray(item.cells)) {
        out.set(item.packId, item.cells);
      }
    }
    return out;
  }
  if (typeof payload.packId === 'string' && Array.isArray(payload.cells)) {
    out.set(payload.packId, payload.cells);
    return out;
  }
  return out.size > 0 ? out : null;
}

async function loadOverrides() {
  const overrides = new Map();
  for (const file of await listJsonFiles(OVERRIDES_ROOT)) {
    const parsed = cellsFromOverridePayload(await tryReadJson(file));
    if (!parsed) {
      continue;
    }
    for (const [packId, cells] of parsed) {
      const byIndex = new Map();
      for (const cell of cells) {
        if (cell && Number.isInteger(cell.index)) {
          byIndex.set(cell.index, cell);
        }
      }
      overrides.set(packId, byIndex);
    }
  }
  return overrides;
}

async function loadHeat() {
  const stats = await tryReadJson(STATS_FILE);
  const heat = new Map();
  if (!stats || !Array.isArray(stats.spriteCombos)) {
    return heat;
  }
  for (const combo of stats.spriteCombos) {
    if (!combo || typeof combo.pack !== 'string' || !Number.isInteger(combo.count)) {
      continue;
    }
    heat.set(combo.pack, (heat.get(combo.pack) ?? 0) + combo.count);
  }
  return heat;
}

function publicCell(cell, aiCell, overrideCell) {
  const reviewed = Boolean(overrideCell);
  const confidence = typeof aiCell?.confidence === 'number' ? aiCell.confidence : null;
  return {
    index: cell.index,
    sprite: cell.sprite,
    crop: cell.crop ?? null,
    emotionPrior: Array.isArray(cell.emotionPrior) ? cell.emotionPrior : [],
    ai: aiCell
      ? {
          emotion: aiCell.emotion,
          confidence,
          appearance: aiCell.appearance ?? '',
          notes: aiCell.notes ?? '',
        }
      : null,
    override: overrideCell ? { emotion: overrideCell.emotion } : null,
    reviewed,
    lowConfidence: !reviewed && (confidence === null || confidence < LOW_CONFIDENCE),
  };
}

async function getState() {
  const manifests = await loadBatches();
  const results = await loadResults();
  const overrides = await loadOverrides();
  const heat = await loadHeat();
  let emotions = EMOTIONS;

  const packs = [];
  for (const [packId, manifest] of manifests) {
    if (Array.isArray(manifest.emotionEnum) && manifest.emotionEnum.length > 0) {
      emotions = manifest.emotionEnum;
    }
    const resultCells = results.get(packId) ?? new Map();
    const overrideCells = overrides.get(packId) ?? new Map();
    const cells = manifest.cells.map((cell) =>
      publicCell(cell, resultCells.get(cell.index), overrideCells.get(cell.index)),
    );
    packs.push({
      packId,
      displayName: manifest.displayName ?? packId,
      heat: heat.get(packId) ?? 0,
      cellSize: manifest.cellSize ?? 256,
      cols: manifest.cols ?? 4,
      rows: manifest.rows ?? 1,
      image: manifest.image ?? null,
      sheetUrl: `/api/sheet/${encodeURIComponent(packId)}`,
      reviewed: cells.some((cell) => cell.reviewed),
      lowConfidence: cells.filter((cell) => cell.lowConfidence).length,
      cells,
    });
  }

  packs.sort((left, right) => right.heat - left.heat || left.packId.localeCompare(right.packId));
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    lowConfidenceThreshold: LOW_CONFIDENCE,
    emotionEnum: emotions,
    packs,
  };
}

function safePackId(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128) {
    return null;
  }
  if (raw === '.' || raw === '..' || !/^[A-Za-z0-9._-]+$/.test(raw)) {
    return null;
  }
  return raw;
}

async function serveSheet(response, rawPackId) {
  let packId;
  try {
    packId = safePackId(decodeURIComponent(rawPackId));
  } catch {
    packId = null;
  }
  if (!packId) {
    throw new HttpError(404, 'invalid pack id');
  }
  const candidate = path.resolve(BATCH_ROOT, packId, 'sheet.png');
  const relative = path.relative(BATCH_ROOT, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new HttpError(404, 'invalid path');
  }
  let body;
  try {
    body = await readFile(candidate);
  } catch {
    throw new HttpError(404, 'sheet not found');
  }
  noStore(response, 200, {
    'Content-Type': 'image/png',
    'Content-Length': body.length,
  });
  response.end(body);
}

async function readBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, 'override 超过 5 MB');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function validateOverrideCells(cells, stripped) {
  if (!Array.isArray(cells) || cells.length === 0) {
    throw new HttpError(400, 'cells 必须是非空数组');
  }
  const cleaned = [];
  const seen = new Set();
  for (const cell of cells) {
    if (!cell || typeof cell !== 'object') {
      throw new HttpError(400, 'cell 必须是对象');
    }
    for (const key of Object.keys(cell)) {
      if (!CELL_FIELDS.has(key)) {
        stripped.add(key);
      }
    }
    if (!Number.isInteger(cell.index) || cell.index < 1 || seen.has(cell.index)) {
      throw new HttpError(400, `index 非法或重复：${cell.index}`);
    }
    seen.add(cell.index);
    if (!EMOTIONS.includes(cell.emotion)) {
      throw new HttpError(400, `emotion 非法：${cell.emotion}`);
    }
    const entry = { index: cell.index, emotion: cell.emotion, source: 'human' };
    if (
      typeof cell.confidence === 'number' &&
      Number.isFinite(cell.confidence) &&
      cell.confidence >= 0 &&
      cell.confidence <= 1
    ) {
      entry.confidence = cell.confidence;
    }
    cleaned.push(entry);
  }
  return cleaned;
}

async function existingOverrides() {
  const payload = await tryReadJson(OVERRIDE_FILE);
  if (payload === null) {
    return [];
  }
  const parsed = cellsFromOverridePayload(payload);
  if (!parsed) {
    throw new HttpError(500, 'override 文件结构无法解析，拒绝覆盖');
  }
  const out = [];
  for (const [packId, cells] of parsed) {
    out.push({ packId, cells });
  }
  return out;
}

async function saveOverride(request, response) {
  const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type 必须是 application/json');
  }
  const body = await readBody(request);
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
  const packId = safePackId(payload?.packId);
  if (!packId) {
    throw new HttpError(400, 'packId 非法');
  }
  const stripped = new Set();
  if (payload && typeof payload === 'object') {
    for (const key of Object.keys(payload)) {
      if (!TOP_FIELDS.has(key)) {
        stripped.add(key);
      }
    }
  }
  const manifests = await loadBatches();
  if (!manifests.has(packId)) {
    throw new HttpError(404, `packId 不在 batches 中：${packId}`);
  }
  const cells = validateOverrideCells(payload?.cells, stripped);
  const overrides = await existingOverrides();
  const next = overrides.filter((item) => item.packId !== packId);
  next.push({ packId, cells });
  next.sort((left, right) => left.packId.localeCompare(right.packId));
  const document = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    overrides: next,
  };
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const size = Buffer.byteLength(text);
  if (size > MAX_BODY_BYTES) {
    throw new HttpError(413, 'override 文件超过 5 MB');
  }
  await mkdir(OVERRIDES_ROOT, { recursive: true });
  const temporary = `${OVERRIDE_FILE}.${process.pid}.tmp`;
  await writeFile(temporary, text, 'utf8');
  await rename(temporary, OVERRIDE_FILE);
  sendJson(response, 200, {
    ok: true,
    packId,
    packs: next.length,
    cells: cells.length,
    bytes: size,
    stripped: [...stripped].sort(),
  });
}

async function handle(request, response) {
  const url = new URL(request.url ?? '/', `http://${HOST}`);
  if (request.method === 'GET' && STATIC_ROUTES.has(url.pathname)) {
    const [file, contentType] = STATIC_ROUTES.get(url.pathname);
    await sendStatic(response, file, contentType);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/state') {
    sendJson(response, 200, await getState());
    return;
  }
  if (request.method === 'GET' && url.pathname.startsWith('/api/sheet/')) {
    await serveSheet(response, url.pathname.slice('/api/sheet/'.length));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/override') {
    await saveOverride(request, response);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/favicon.ico') {
    noStore(response, 204);
    response.end();
    return;
  }
  sendJson(response, 404, { error: 'not found' });
}

const options = parseArgs(process.argv.slice(2));
const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) {
      console.error('[calibrator]', error);
    }
    if (!response.headersSent) {
      sendJson(response, status, { error: error instanceof Error ? error.message : 'error' });
    } else {
      response.end();
    }
  });
});

server.on('error', (error) => {
  console.error(`[calibrator] ${error.message}`);
  process.exitCode = 1;
});

server.listen(options.port, HOST, () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  console.log(`[calibrator] ready http://${HOST}:${port}`);
  if (!options.ci) {
    console.log('[calibrator] 仅监听 127.0.0.1；Ctrl+C 停止');
  }
});
