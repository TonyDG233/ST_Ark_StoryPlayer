#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;

function parseSemver(version, label) {
  if (typeof version !== 'string') {
    throw new Error(`${label}必须是字符串`);
  }
  const trimmed = version.trim();
  const match = STRICT_SEMVER_RE.exec(trimmed);
  if (match === null) {
    throw new Error(`非法的 SemVer ${label}：${JSON.stringify(version)}`);
  }
  return {
    raw: trimmed,
    major: Number.parseInt(match[1] ?? '0', 10),
    minor: Number.parseInt(match[2] ?? '0', 10),
    patch: Number.parseInt(match[3] ?? '0', 10),
  };
}

/**
 * 按递增类型（patch / minor / major）或显式合规 SemVer 计算下一版本号。
 */
export function bumpSemver(current, spec) {
  const base = parseSemver(current, '当前版本号');
  if (typeof spec !== 'string' || spec.trim().length === 0) {
    throw new Error('缺少版本递增参数（需要 patch / minor / major 或显式 SemVer）');
  }
  const normalized = spec.trim();
  if (normalized === 'patch') {
    return `${base.major}.${base.minor}.${base.patch + 1}`;
  }
  if (normalized === 'minor') {
    return `${base.major}.${base.minor + 1}.0`;
  }
  if (normalized === 'major') {
    return `${base.major + 1}.0.0`;
  }
  return parseSemver(normalized, '目标版本号').raw;
}

/**
 * 从 docs/CHANGELOGS.md 中按 `## [v<version>]` / `## v<version>` / `## <version>`
 * 提取对应版本块的非空条目数组与原始 Markdown 正文。
 */
export function extractChangelogSection(markdown, version) {
  if (typeof markdown !== 'string' || typeof version !== 'string') {
    return { entries: [], body: '' };
  }
  const target = version.trim().replace(/^v/iu, '');
  if (target.length === 0 || markdown.trim().length === 0) {
    return { entries: [], body: '' };
  }

  const lines = markdown.split(/\r?\n/u);
  const headingRe = /^##\s+(?:\[v?([^\]]+)\]|v?([^\s(]+))(?:\s|$)/iu;
  let startIndex = -1;
  let endIndex = lines.length;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const match = headingRe.exec(line);
    if (match === null) continue;
    const foundVersion = (match[1] ?? match[2] ?? '').trim();
    if (startIndex === -1) {
      if (foundVersion === target) {
        startIndex = i + 1;
      }
    } else if (/^##\s+/u.test(line)) {
      endIndex = i;
      break;
    }
  }

  if (startIndex === -1) {
    return { entries: [], body: '' };
  }

  const sectionLines = lines.slice(startIndex, endIndex);
  const body = sectionLines.join('\n').trim();
  if (body.length === 0) {
    return { entries: [], body: '' };
  }

  const bulletEntries = [];
  const plainEntries = [];
  for (const rawLine of sectionLines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const bulletMatch = /^[-*+]\s+(.+)$/u.exec(trimmed);
    if (bulletMatch !== null) {
      const item = (bulletMatch[1] ?? '').trim();
      if (item.length > 0) {
        bulletEntries.push(item);
      }
    } else {
      plainEntries.push(trimmed);
    }
  }

  return {
    entries: bulletEntries.length > 0 ? bulletEntries : plainEntries,
    body,
  };
}

async function runCli(argv) {
  const [cmd, version, changelogPath, outPath] = argv;
  if (cmd !== 'extract-changelog' || !version) {
    console.error(
      '用法: node scripts/release-utils.mjs extract-changelog <version> [changelogPath] [outPath]',
    );
    process.exitCode = 1;
    return;
  }
  const sourcePath = changelogPath ?? 'docs/CHANGELOGS.md';
  let markdown = '';
  try {
    markdown = await readFile(sourcePath, 'utf8');
  } catch {
    markdown = '';
  }
  const { body } = extractChangelogSection(markdown, version);
  const output =
    body.length > 0
      ? `${body}\n`
      : `Ark Story Player v${version.replace(/^v/iu, '')} 自动构建发布。\n`;

  if (outPath) {
    await writeFile(outPath, output, 'utf8');
  } else {
    process.stdout.write(output);
  }
}

const isCli =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
