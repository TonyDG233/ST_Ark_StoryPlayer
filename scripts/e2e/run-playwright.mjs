#!/usr/bin/env node
/**
 * 项目级 Playwright CLI 封装：
 * - 强制注入 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`；
 * - 禁止透传 `install` / `install-deps` 子命令，严格遵守 AGENTS.md 红线；
 * - 启动前检查 `dist/index.js` 已构建，并自动复用 `playwright.config.ts` 的 `channel: 'chromium'`。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_ENTRY = path.join(ROOT_DIR, 'dist', 'index.js');
const PLAYWRIGHT_CLI = path.join(ROOT_DIR, 'node_modules', '@playwright', 'test', 'cli.js');

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg === 'install' || arg === 'install-deps')) {
    console.error('[e2e] 禁止通过本 CLI 下载浏览器内核（AGENTS.md 红线）。');
    process.exitCode = 1;
    return;
  }
  if (!existsSync(PLAYWRIGHT_CLI)) {
    console.error('[e2e] 未找到 @playwright/test CLI，请先安装与本机 Chromium 对齐的版本。');
    process.exitCode = 1;
    return;
  }
  if (!existsSync(DIST_ENTRY)) {
    console.error('[e2e] 未找到 dist/index.js，请先运行 pnpm build。');
    process.exitCode = 1;
    return;
  }

  const child = spawn(process.execPath, [PLAYWRIGHT_CLI, 'test', ...args], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    },
  });

  child.on('exit', (code, signal) => {
    if (signal !== null) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });
}

main();
