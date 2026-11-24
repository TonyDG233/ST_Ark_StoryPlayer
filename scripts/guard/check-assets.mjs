#!/usr/bin/env node
/**
 * 资产守卫：防止官方素材 / 真实角色卡 / reference 泄漏进版本库。
 * 仅依赖 Node 内置模块，可在 CI 与本地 `pnpm guard` 中运行。
 *
 * 覆盖规则：
 *  A. 媒体/打包后缀只允许出现在 docs/assets/ 或 tests/fixtures/synthetic/；
 *  B. 任何位置的 .png 都读取前 512KB，命中 tEXt/iTXt + chara\0/ccv3\0 即视为角色卡；
 *  C. 全仓库所有 .json 都做角色卡 / 酒馆助手脚本卡特征扫描；
 *  D. reference/ 前缀一律禁止入库。
 */

import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

const MEDIA_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ogg',
  '.mp3',
  '.wav',
  '.ab',
  '.unity3d',
  '.zip',
  '.7z',
  '.mp4',
  '.webm',
]);

const ALLOWED_MEDIA_PREFIXES = ['docs/assets/', 'tests/fixtures/synthetic/'];
const SKIPPED_PREFIXES = ['node_modules/', 'dist/'];
const TAVERN_HELPER_DIRS = ['data/', 'docs/', 'tests/'];
const PNG_HEAD_BYTES = 512 * 1024;

const DATA_DIR = 'data';
const DATA_MAX_BYTES = 5 * 1024 * 1024;
const DATA_ALLOWED_EXTENSIONS = new Set(['.json', '.md']);
const DATA_CARD_MARKERS = ['"first_mes"', '"character_book"', '"alternate_greetings"'];

const PNG_TEXT_CHUNK = [Buffer.from('tEXt', 'latin1'), Buffer.from('iTXt', 'latin1')];
const PNG_CARD_KEYWORDS = [
  Buffer.from('chara\u0000', 'latin1'),
  Buffer.from('ccv3\u0000', 'latin1'),
];

function git(args) {
  return execFileSync('git', args, {
    encoding: 'buffer',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function splitNul(buffer) {
  return buffer
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 0);
}

function normalizePath(entry) {
  return entry.replace(/\\/g, '/');
}

/** `git ls-files -z`：无 commit 时为空，不报错。 */
function collectIndexedPaths() {
  try {
    return splitNul(git(['ls-files', '-z'])).map(normalizePath);
  } catch {
    return [];
  }
}

/** `git status --porcelain -z -uall`：解析状态前缀与 R/C 的旧路径段。 */
function collectWorkingTreePaths() {
  let raw;
  try {
    raw = git(['status', '--porcelain', '-z', '-uall']);
  } catch {
    return [];
  }

  const tokens = splitNul(raw);
  const paths = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.length === 0) {
      continue;
    }
    const status = token.slice(0, 2);
    const pathToken = token.length > 3 && token[2] === ' ' ? token.slice(3) : token;
    paths.push(normalizePath(pathToken));

    if (status.includes('R') || status.includes('C')) {
      const oldToken = tokens[index + 1];
      index += 1;
      if (oldToken !== undefined && oldToken.length > 0) {
        const oldPath = oldToken.length > 3 && oldToken[2] === ' ' ? oldToken.slice(3) : oldToken;
        if (existsSync(oldPath)) {
          paths.push(normalizePath(oldPath));
        }
      }
    }
  }
  return paths;
}

/**
 * 直接遍历 data/ 磁盘内容：白名单外的文件可能被 .gitignore 忽略，
 * 单靠 git status 会漏扫，因此这里独立补齐。
 */
function collectDataPaths() {
  const paths = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = normalizePath(path.relative(process.cwd(), absolute));
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.isFile()) {
        paths.push(relative);
      }
    }
  };
  walk(DATA_DIR);
  return paths;
}

function checkDataFile(relative) {
  const fileName = path.posix.basename(relative);
  const extension = path.posix.extname(relative).toLowerCase();
  if (fileName === '.gitkeep') {
    return;
  }
  if (!DATA_ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error(`[guard] 禁止入库: ${relative} — data/ 只允许 .json（.gitkeep/.md 例外）`);
  }

  let size;
  try {
    size = statSync(relative).size;
  } catch {
    return;
  }
  // data/generated/ 是机器派生大表（如 portrait_layouts），不设 5 MB 上限；
  // 其余 data/ 手写/补丁文件仍受 5 MB 约束。
  const isGenerated = relative.startsWith('data/generated/');
  if (!isGenerated && size > DATA_MAX_BYTES) {
    throw new Error(
      `[guard] 禁止入库: ${relative} — data/ 单文件 ${(size / 1024 / 1024).toFixed(2)} MB 超过 5 MB`,
    );
  }

  if (extension !== '.json') {
    return;
  }
  let content;
  try {
    content = readFileSync(relative, 'utf8');
  } catch {
    console.warn(`[guard] 警告：无法读取 JSON，已跳过：${relative}`);
    return;
  }
  for (const marker of DATA_CARD_MARKERS) {
    if (content.includes(marker)) {
      throw new Error(`[guard] 禁止入库: ${relative} — data/ JSON 含角色卡字段 ${marker}`);
    }
  }
}

function readHeadBytes(file, maxBytes) {
  const handle = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const bytesRead = readSync(handle, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(handle);
  }
}

/** 规则 B：PNG 前 512KB 同时出现文本块类型与 chara/ccv3 关键字。 */
function looksLikeCardPng(head) {
  const hasTextChunk = PNG_TEXT_CHUNK.some((marker) => head.includes(marker));
  if (!hasTextChunk) {
    return false;
  }
  return PNG_CARD_KEYWORDS.some((marker) => head.includes(marker));
}

function inTavernHelperScope(relative) {
  if (!relative.includes('/')) {
    return true;
  }
  return TAVERN_HELPER_DIRS.some((prefix) => relative.startsWith(prefix));
}

/** 规则 C：任意形态的角色卡 / 酒馆助手脚本卡特征。 */
function looksLikeCardJson(content, relative) {
  if (content.includes('"chara_card_v3"') || content.includes('"chara_card_v2"')) {
    return true;
  }

  if (content.includes('"first_mes"')) {
    const v3Companions = [
      '"character_book"',
      '"alternate_greetings"',
      '"creator_notes"',
      '"spec_version"',
    ];
    if (v3Companions.some((marker) => content.includes(marker))) {
      return true;
    }
    if (content.includes('"name"') && content.includes('"description"')) {
      return true;
    }
  }

  if (
    content.includes('"tavern_helper"') &&
    content.includes('"scripts"') &&
    inTavernHelperScope(relative)
  ) {
    return true;
  }

  return false;
}

function main() {
  const candidates = new Set([
    ...collectIndexedPaths(),
    ...collectWorkingTreePaths(),
    ...collectDataPaths(),
  ]);
  const failures = new Set();
  let scanned = 0;

  for (const relative of candidates) {
    if (SKIPPED_PREFIXES.some((prefix) => relative.startsWith(prefix))) {
      continue;
    }
    scanned += 1;

    if (relative.startsWith('reference/')) {
      failures.add(`[guard] 禁止入库: ${relative} — 位于 reference/ 隔离区`);
      continue;
    }

    const extension = path.posix.extname(relative).toLowerCase();

    if (relative.startsWith(`${DATA_DIR}/`)) {
      try {
        checkDataFile(relative);
      } catch (error) {
        failures.add(error instanceof Error ? error.message : String(error));
      }
    }

    if (MEDIA_EXTENSIONS.has(extension)) {
      const allowed = ALLOWED_MEDIA_PREFIXES.some((prefix) => relative.startsWith(prefix));
      if (!allowed) {
        failures.add(
          `[guard] 禁止入库: ${relative} — 媒体/打包文件只允许放在 docs/assets/ 或 tests/fixtures/synthetic/`,
        );
      }
      if (extension !== '.png') {
        continue;
      }
    }

    if (extension === '.png') {
      let head;
      try {
        head = readHeadBytes(relative, PNG_HEAD_BYTES);
      } catch {
        console.warn(`[guard] 警告：无法读取 PNG，已跳过：${relative}`);
        continue;
      }
      if (looksLikeCardPng(head)) {
        failures.add(`[guard] 禁止入库: ${relative} — PNG 内含 tEXt/iTXt 角色卡数据（chara/ccv3）`);
      }
    }

    if (extension === '.json') {
      let content;
      try {
        content = readFileSync(relative, 'utf8');
      } catch {
        console.warn(`[guard] 警告：无法读取 JSON，已跳过：${relative}`);
        continue;
      }
      if (looksLikeCardJson(content, relative)) {
        failures.add(`[guard] 禁止入库: ${relative} — 疑似角色卡 / 酒馆助手脚本卡 JSON`);
      }
    }
  }

  if (failures.size > 0) {
    for (const failure of failures) {
      console.error(failure);
    }
    console.error(`[guard] 共 ${failures.size} 处违规（扫描 ${scanned} 个路径）。`);
    process.exitCode = 1;
    return;
  }

  console.log(`[guard] assets ok (${scanned} files scanned)`);
}

main();
