#!/usr/bin/env node

/**
 * 版本号同步脚本（`pnpm release:bump <patch|minor|major|x.y.z> [--dry-run]`）：
 * - 同步更新根 `package.json` 与 `manifest.json` 的 `version`；
 * - 若 `docs/CHANGELOGS.md` 存在且尚未包含目标版本段落，在首个 `## ` 标题前预置模板；
 * - `--dry-run` 仅输出变更预览，不写入任何文件。
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bumpSemver, extractChangelogSection } from './release-utils.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJsonPath = path.join(rootDir, 'package.json');
const manifestJsonPath = path.join(rootDir, 'manifest.json');
const changelogPath = path.join(rootDir, 'docs', 'CHANGELOGS.md');

function parseArgs(argv) {
  let spec = '';
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (!arg.startsWith('-') && spec.length === 0) {
      spec = arg;
    } else {
      throw new Error(`无法识别的参数：${arg}`);
    }
  }
  if (spec.length === 0) {
    throw new Error('用法：node scripts/release-bump.mjs <patch|minor|major|x.y.z> [--dry-run]');
  }
  return { spec, dryRun };
}

function formatUtcDate(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function prependChangelogTemplate(markdown, nextVersion, dateStr) {
  const heading = `## [v${nextVersion}] - ${dateStr}`;
  const template = `${heading}\n\n- 待补充更新说明\n\n`;
  const firstHeadingMatch = /^##\s+/mu.exec(markdown);
  if (firstHeadingMatch !== null && typeof firstHeadingMatch.index === 'number') {
    const idx = firstHeadingMatch.index;
    return `${markdown.slice(0, idx)}${template}${markdown.slice(idx)}`;
  }
  const normalized = markdown.endsWith('\n') ? markdown : `${markdown}\n`;
  return `${normalized}\n${template}`;
}

async function main() {
  const { spec, dryRun } = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  const manifest = JSON.parse(await readFile(manifestJsonPath, 'utf8'));
  const currentVersion = typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  const nextVersion = bumpSemver(currentVersion, spec);

  const nextPkg = { ...pkg, version: nextVersion };
  const nextManifest = { ...manifest, version: nextVersion };

  let changelogStatus = 'docs/CHANGELOGS.md 不存在（跳过）';
  let nextChangelog = null;
  try {
    const rawChangelog = await readFile(changelogPath, 'utf8');
    const existing = extractChangelogSection(rawChangelog, nextVersion);
    const hasHeading = new RegExp(
      `^##\\s+(?:\\[v?${nextVersion.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\]|v?${nextVersion.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')})(?:\\s|$)`,
      'imu',
    ).test(rawChangelog);
    if (existing.body.length > 0 || hasHeading) {
      changelogStatus = `docs/CHANGELOGS.md 已存在 v${nextVersion} 段落（保持不变）`;
    } else {
      nextChangelog = prependChangelogTemplate(rawChangelog, nextVersion, formatUtcDate());
      changelogStatus = `docs/CHANGELOGS.md 将预置 ## [v${nextVersion}] - ${formatUtcDate()} 模板`;
    }
  } catch {
    // docs/CHANGELOGS.md 尚未创建时静默跳过
  }

  console.log(`[release:bump] ${currentVersion} -> ${nextVersion}${dryRun ? ' (dry-run)' : ''}`);
  console.log(`  - package.json: ${pkg.version} -> ${nextVersion}`);
  console.log(`  - manifest.json: ${manifest.version} -> ${nextVersion}`);
  console.log(`  - ${changelogStatus}`);

  if (dryRun) {
    return;
  }

  await writeFile(packageJsonPath, `${JSON.stringify(nextPkg, null, 2)}\n`, 'utf8');
  await writeFile(manifestJsonPath, `${JSON.stringify(nextManifest, null, 2)}\n`, 'utf8');
  if (nextChangelog !== null) {
    await writeFile(changelogPath, nextChangelog, 'utf8');
  }
  console.log('[release:bump] 更新完成');
}

main().catch((error) => {
  console.error(`[release:bump] 错误：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
