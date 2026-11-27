import { defineConfig } from '@playwright/test';

/**
 * 项目级 Playwright 配置：
 * - `@playwright/test@1.60.0` 精确对齐本机已有稳定内核 `chromium-1223`（Chrome 148）与
 *   `chromium_headless_shell-1223`（`chromium-1247` 仅属 1.64-alpha 预发布版且缺 headless shell，
 *   保留给全局 `agent-browser` 使用；`1223` 与同机项目共享，零下载、零硬编码绝对路径）；
 * - 统一使用 `channel: 'chromium'`，截图与临时结果落在 gitignored 的 `reference/e2e_snapshots/`。
 */
const E2E_PORT = Number(process.env.ARK_E2E_PORT ?? '14179');

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'reference/e2e_snapshots/results',
  timeout: 30_000,
  globalTimeout: 240_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${E2E_PORT}`,
    browserName: 'chromium',
    channel: 'chromium',
    viewport: { width: 1280, height: 720 },
    trace: 'off',
    screenshot: 'off',
  },
  webServer: {
    command: `node scripts/playground/server.mjs --ci --host 127.0.0.1 --port ${E2E_PORT}`,
    url: `http://127.0.0.1:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 15_000,
  },
});
