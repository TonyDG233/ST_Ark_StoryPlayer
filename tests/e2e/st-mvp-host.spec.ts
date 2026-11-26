import { mkdir } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

interface MockOpenAiReq {
  messages: Array<{ role: string; content: string | null }>;
  tools?: unknown[];
}

async function startMockDirectorApi(): Promise<{
  baseUrl: string;
  calls: MockOpenAiReq[];
  close: () => Promise<void>;
}> {
  const calls: MockOpenAiReq[] = [];
  const server: Server = createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      });
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MockOpenAiReq;
      const idx = calls.length;
      calls.push(parsed);
      const jsonl =
        idx === 0
          ? JSON.stringify({
              slice: 1,
              op: 'stage.set',
              payload: {
                background: 'bg_rhodesroom',
                actors: [
                  { action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '严肃' },
                ],
                focus: 1,
                speaker: '凯尔希',
                text: '前线的监测数据已经传回来了，{{user}}。',
              },
            })
          : JSON.stringify({
              slice: 1,
              op: 'stage.patch',
              payload: {
                actors: [
                  { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1', emotion: '担忧' },
                ],
                focus: 0,
                speaker: '阿米娅',
                text: '{{user}}，我们立刻确认维多利亚前线的异常波动。',
              },
            });
      const body = Buffer.from(
        JSON.stringify({
          id: `st-mock-${idx}`,
          choices: [{ message: { role: 'assistant', content: jsonl } }],
          usage: {
            prompt_tokens: 5900,
            completion_tokens: 90,
            total_tokens: 5990,
            prompt_cache_hit_tokens: idx === 0 ? 0 : 5800,
          },
        }),
        'utf8',
      );
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Content-Length': body.length,
      });
      res.end(body);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test.describe('阶段⑤ Day 2：SillyTavern 零侵入最小可安装 MVP 端到端闭环', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('楼层按钮注入、点击弹出全屏剧场、IndexedDB 缓存零 Token 重播、跨楼快照继承、设置抽屉收束与 ESC 无损关闭', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    const mockApi = await startMockDirectorApi();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/st-mock');

      // 1. 仅非用户楼层（mesid=1, 2）注入「▶ 剧场播放」按钮；原消息正文零改动
      const playBtns = page.locator('.ark-sp-mes-play-btn');
      await expect(playBtns).toHaveCount(2);
      await expect(page.locator('.mes[mesid="0"] .ark-sp-mes-play-btn')).toHaveCount(0);
      const originalMes1 = await page.locator('.mes[mesid="1"] .mes_text').textContent();
      expect(originalMes1).toContain('前线的监测数据已经传回来了');

      // 默认全屏容器完全隐藏
      await expect(page.locator('#ark-story-player-root')).toBeHidden();

      // 2. 通过播放器内置设置抽屉配置本地 Mock 端点（验证设置收束到播放器内部 + 写入 extension_settings）
      await page.evaluate(async (apiBase) => {
        const rt = (
          window as unknown as {
            ArkStoryPlayer: {
              getMountedExtensionRuntime: () => {
                openSettings: () => void;
                cache: { clearAll: () => Promise<number> };
                updateSettings: (p: Record<string, unknown>) => unknown;
              };
            };
          }
        ).ArkStoryPlayer.getMountedExtensionRuntime();
        await rt.cache.clearAll();
        rt.openSettings();
        rt.updateSettings({
          apiBase,
          model: 'deepseek-chat',
          indexMode: 'tiered',
          prtsOnlineAssets: false,
          bindUserMacro: true,
        });
      }, mockApi.baseUrl);

      await expect(page.locator('#ark-story-player-root .ark-sp-settings')).toBeVisible();
      await page
        .locator('#ark-story-player-root .ark-sp-set-tab[data-ark-settings-tab="director"]')
        .click();
      await expect(
        page.locator('#ark-story-player-root .ark-sp-set-input[data-ark-setting="apiBase"]'),
      ).toHaveValue(mockApi.baseUrl);
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage5-st-mvp-settings.png') });

      // ESC 先关闭设置抽屉，再按一次 ESC 无损退出全屏回到酒馆
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root .ark-sp-settings')).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();

      // 验证设置已写入 SillyTavern extension_settings 并触发 saveSettingsDebounced
      const stSaved = await page.evaluate(() => ({
        saveCalls: (window as unknown as { __ST_SETTINGS_SAVED__: number }).__ST_SETTINGS_SAVED__,
        settings: window.SillyTavern?.getContext().extensionSettings.st_ark_story_player,
      }));
      expect(stSaved.saveCalls).toBeGreaterThan(0);
      expect(stSaved.settings).toMatchObject({ apiBase: mockApi.baseUrl, indexMode: 'tiered' });

      // 3. 点击第 1 楼「▶ 剧场播放」：触发导演，弹出全屏剧场，{{user}} 自动绑定为「陈博士」
      await page.locator('.mes[mesid="1"] .ark-sp-mes-play-btn').click();
      await expect(page.locator('#ark-story-player-root')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('凯尔希');
      await expect(page.locator('#ark-story-player-root .ark-sp-text')).toContainText('陈博士');
      expect(mockApi.calls).toHaveLength(1);
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage5-st-mvp-fullscreen.png') });

      // 顶栏「退出」按钮无损关闭
      await page.locator('#ark-story-player-root .ark-sp-exit').click();
      await expect(page.locator('#ark-story-player-root')).toBeHidden();

      // 4. 二次点击第 1 楼：命中 IndexedDB 热缓存，0 次 API 请求！
      await page.locator('.mes[mesid="1"] .ark-sp-mes-play-btn').click();
      await expect(page.locator('#ark-story-player-root')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-text')).toContainText('陈博士');
      expect(mockApi.calls).toHaveLength(1);

      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();

      // 5. 点击第 2 楼：自动携带第 1 楼缓存快照（bg_rhodesroom + avg_003_kalts_1）实现跨楼连贯
      await page.locator('.mes[mesid="2"] .ark-sp-mes-play-btn').click();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('阿米娅');
      expect(mockApi.calls).toHaveLength(2);
      expect(mockApi.calls[1]?.messages[1]?.content).toContain('bg_rhodesroom');
      expect(mockApi.calls[1]?.messages[1]?.content).toContain('avg_003_kalts_1');

      // 6. 原酒馆聊天 DOM 全程零改写、零 JS 错误
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();
      expect(await page.locator('.mes[mesid="1"] .mes_text').textContent()).toBe(originalMes1);
      expect(jsErrors).toEqual([]);
    } finally {
      await mockApi.close();
    }
  });

  test('酒馆助手同源 iframe 穿透：样式与按钮穿透父页、连续重载 2 次无重复、零目录请求解压内置目录并卸载干净', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    const forbiddenAssetRequests: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('request', (req) => {
      const url = req.url();
      if (
        url.includes('runtime-catalogs.json') ||
        url.includes('face_emotions.json') ||
        url.includes('background_semantics.json') ||
        url.endsWith('/dist/style.css')
      ) {
        forbiddenAssetRequests.push(url);
      }
    });

    const mockApi = await startMockDirectorApi();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/st-mock-iframe');

      // 1. 等待同源 iframe 内加载的 ark-story-player.bundle.js 穿透挂载至父页面
      await expect(page.locator('#ark-story-player-style')).toHaveCount(1);
      await expect(page.locator('#ark-story-player-root')).toHaveAttribute(
        'data-ark-host-mode',
        'iframe-penetrated',
      );
      await expect(page.locator('.ark-sp-mes-play-btn')).toHaveCount(2);

      // 2. 连续重载 iframe 两次：验证幂等清理旧句柄，绝不产生重复按钮或重复样式
      for (let round = 0; round < 2; round += 1) {
        await page.evaluate(() =>
          (
            window as unknown as { mountTavernHelperIframe: () => Promise<number> }
          ).mountTavernHelperIframe(),
        );
        await expect(page.locator('#ark-story-player-style')).toHaveCount(1);
        await expect(page.locator('#ark-story-player-root')).toHaveCount(1);
        await expect(page.locator('.ark-sp-mes-play-btn')).toHaveCount(2);
      }

      // 3. 配置本地 Mock API（关闭 PRTS 外网图以保持离线确定性）并点击第 1 楼播放
      await page.evaluate(async (apiBase) => {
        const helper = (
          window as unknown as {
            ArkStoryPlayerTavernHelper: {
              getRuntime: () => {
                cache: { clearAll: () => Promise<number> };
                updateSettings: (p: Record<string, unknown>) => unknown;
              };
            };
          }
        ).ArkStoryPlayerTavernHelper;
        const rt = helper.getRuntime();
        await rt.cache.clearAll();
        rt.updateSettings({
          apiBase,
          model: 'deepseek-chat',
          indexMode: 'tiered',
          prtsOnlineAssets: false,
          bindUserMacro: true,
        });
      }, mockApi.baseUrl);

      await page.locator('.mes[mesid="1"] .ark-sp-mes-play-btn').click();
      await expect(page.locator('#ark-story-player-root')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('凯尔希');
      await expect(page.locator('#ark-story-player-root .ark-sp-text')).toContainText('陈博士');
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage5-tavernhelper-iframe.png') });

      // 4. 严禁发出任何外部目录 JSON 或外链 CSS 请求（全部由单体包内置 gzip 解压）
      expect(forbiddenAssetRequests).toEqual([]);

      // 5. ESC 退出后卸载 iframe，验证宿主页面样式、全屏浮层与楼层按钮 100% 清理复原
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();
      await page.evaluate(() =>
        (
          window as unknown as { unmountTavernHelperIframe: () => void }
        ).unmountTavernHelperIframe(),
      );
      await expect(page.locator('#ark-story-player-style')).toHaveCount(0);
      await expect(page.locator('#ark-story-player-root')).toHaveCount(0);
      await expect(page.locator('.ark-sp-mes-play-btn')).toHaveCount(0);
      expect(jsErrors).toEqual([]);
    } finally {
      await mockApi.close();
    }
  });
});
