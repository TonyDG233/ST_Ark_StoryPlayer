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
      const lastUserContent =
        parsed.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
      const currentFloorProse =
        lastUserContent.split('[当前楼层正文]')[1] ??
        lastUserContent.split('[本批原文')[1] ??
        lastUserContent;
      const isKalts = currentFloorProse.includes('前线的监测数据已经传回来了');
      const isStage1 = lastUserContent.includes('阶段一') && !lastUserContent.includes('阶段二');
      const replyContent = isStage1
        ? JSON.stringify({
            scenes: [{ lines: 'L001-L005', background: 'bg_rhodesroom' }],
            characters: isKalts
              ? [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }]
              : [{ name: '阿米娅', portraitId: 'char_002_amiya_1' }],
            backgrounds: ['bg_rhodesroom'],
            bgms: [],
            sfx: [],
          })
        : isKalts
          ? JSON.stringify({
              op: 'stage.set',
              background: 'bg_rhodesroom',
              actors: [
                { action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '严肃' },
              ],
              focus: 1,
              speaker: '凯尔希',
              text: '前线的监测数据已经传回来了，{{user}}。',
              sourceLines: [1, 1],
            })
          : JSON.stringify({
              actors: [
                { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1', emotion: '担忧' },
              ],
              focus: 0,
              speaker: '阿米娅',
              text: '{{user}}，我们立刻确认维多利亚前线的异常波动。',
              sourceLines: [1, 1],
            });
      const body = Buffer.from(
        JSON.stringify({
          id: `st-mock-${idx}`,
          choices: [{ message: { role: 'assistant', content: replyContent } }],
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

test.describe('Spec v2 · Batch 1：真实酒馆可观测性、最新楼防打架入口、三 Tab 诊断与双模式 LOG 防误触纵栏', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('最新楼底栏高隔离挂载、启动日志与诊断 Tab、双模式聊天记录与纵栏防误触二次确认跨楼跳转', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    const consoleLogs: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('console', (msg) => consoleLogs.push(msg.text()));

    const mockApi = await startMockDirectorApi();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/st-mock');

      // 1. 启动日志与 toastr 提示已触发；仅最新 AI 楼（mesid=2）底部挂载独立高隔离容器，绝不在 .mes_text 内
      expect(consoleLogs.some((line) => line.includes('[ArkStoryPlayer'))).toBe(true);
      const toastCount = await page.evaluate(
        () => (window as unknown as { __ST_TOASTS__: unknown[] }).__ST_TOASTS__.length,
      );
      expect(toastCount).toBeGreaterThanOrEqual(1);

      const docks = page.locator('.ark-sp-latest-floor-dock');
      await expect(docks).toHaveCount(1);
      await expect(docks.first()).toHaveAttribute('data-ark-mesid', '2');
      await expect(page.locator('.mes[mesid="2"] .mes_text .ark-sp-latest-floor-dock')).toHaveCount(
        0,
      );
      // 模拟正则状态栏与最新楼底栏无重叠
      const statusBox = await page.locator('.mes[mesid="2"] .mock-statusbar-widget').boundingBox();
      const dockBox = await docks.first().boundingBox();
      expect(statusBox).not.toBeNull();
      expect(dockBox).not.toBeNull();
      if (statusBox !== null && dockBox !== null) {
        expect(dockBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height);
      }

      const originalMes1 = await page.locator('.mes[mesid="1"] .mes_text').textContent();
      expect(originalMes1).toContain('前线的监测数据已经传回来了');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();

      // 2. 打开三 Tab 设置抽屉：校验「AI 导演配置」与新增「运行诊断」Tab
      await page.evaluate(async (apiBase) => {
        const rt = (
          window as unknown as {
            ArkStoryPlayer: {
              getMountedExtensionRuntime: () => {
                openSettings: (tab?: string) => void;
                cache: { clearAll: () => Promise<number> };
                updateSettings: (p: Record<string, unknown>) => unknown;
              };
            };
          }
        ).ArkStoryPlayer.getMountedExtensionRuntime();
        await rt.cache.clearAll();
        rt.updateSettings({
          apiBase,
          model: 'deepseek-chat',
          indexMode: 'tiered',
          prtsOnlineAssets: false,
          bindUserMacro: true,
        });
        rt.openSettings('diagnostics');
      }, mockApi.baseUrl);

      await expect(page.locator('#ark-story-player-root .ark-sp-settings')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-diag-cards')).toContainText(
        'SillyTavern 已就绪',
      );
      await expect(page.locator('#ark-story-player-root .ark-sp-diag-logs')).toContainText(
        '启动就绪',
      );
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'batch1-settings-diagnostics.png') });

      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root .ark-sp-settings')).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();

      // 3. 依次导演 #1（通过运行时）与 #2（通过点击最新楼底栏按钮），两阶段各 2 次请求（Stage1 + Stage2）
      await page.evaluate(async () => {
        const rt = (
          window as unknown as {
            ArkStoryPlayer: {
              getMountedExtensionRuntime: () => {
                playFloor: (id: number) => Promise<unknown>;
                close: () => void;
              };
            };
          }
        ).ArkStoryPlayer.getMountedExtensionRuntime();
        await rt.playFloor(1);
        rt.close();
      });
      expect(mockApi.calls).toHaveLength(2);

      await page.locator('.mes[mesid="2"] .ark-sp-latest-floor-btn').click();
      await expect(page.locator('#ark-story-player-root')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('阿米娅');
      await expect(page.locator('#ark-story-player-root .ark-sp-text')).toContainText('陈博士');
      expect(mockApi.calls).toHaveLength(4);
      expect(mockApi.calls[2]?.messages[1]?.content).toContain('bg_rhodesroom');

      // 4. 打开 LOG 抽屉：验证双模式切换（方舟记录 <-> 酒馆原消息）+ 纵栏防误触二次确认
      await page.locator('#ark-story-player-root .ark-sp-hud-btn[data-icon="exit"]').click();
      await expect(page.locator('#ark-story-player-root .ark-sp-history')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-floor-rail-btn')).toHaveCount(2);

      // 切到「酒馆原消息」视图
      await page
        .locator('#ark-story-player-root .ark-sp-log-mode-btn[data-ark-log-mode="tavern"]')
        .click();
      await expect(page.locator('#ark-story-player-root .ark-sp-tavern-item')).toHaveCount(3);

      // 纵栏第一次点击 #1：弹出二次确认浮条，不立刻切楼
      await page
        .locator('#ark-story-player-root .ark-sp-floor-rail-btn[data-ark-mesid="1"]')
        .click();
      await expect(page.locator('#ark-story-player-root .ark-sp-rail-confirm')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-rail-confirm-text')).toContainText(
        '#1',
      );
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'batch1-dual-log-rail-confirm.png') });

      // 点取消后确认条隐藏，舞台仍停在阿米娅（#2）
      await page.locator('#ark-story-player-root .ark-sp-rail-confirm-cancel').click();
      await expect(page.locator('#ark-story-player-root .ark-sp-rail-confirm')).toBeHidden();

      // 再次点击 #1 并点击「确认跳转」：无损切回 #1 凯尔希，且 0 新增 API 请求！
      await page
        .locator('#ark-story-player-root .ark-sp-floor-rail-btn[data-ark-mesid="1"]')
        .click();
      await page.locator('#ark-story-player-root .ark-sp-rail-confirm-ok').click();
      await expect(page.locator('#ark-story-player-root .ark-sp-history')).toBeHidden();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('凯尔希');
      await expect(page.locator('#ark-story-player-root .ark-sp-text')).toContainText(
        '前线的监测数据已经传回来了，陈博士',
      );
      expect(mockApi.calls).toHaveLength(4);

      // 5. ESC 退出后验证底栏已缓存态 + 原正文零改写 + 零 JS 错误
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();
      await expect(page.locator('.mes[mesid="2"] .ark-sp-latest-floor-btn')).toContainText(
        '已缓存',
      );
      await expect(page.locator('.mes[mesid="2"] .ark-sp-latest-floor-redirect')).toBeVisible();
      expect(await page.locator('.mes[mesid="1"] .mes_text').textContent()).toBe(originalMes1);
      expect(jsErrors).toEqual([]);
    } finally {
      await mockApi.close();
    }
  });

  test('酒馆助手同源 iframe 穿透：Ark播放器输入栏按钮生效、重载幂等、零外部目录请求并卸载干净', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    const consoleLogs: string[] = [];
    const forbiddenAssetRequests: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('console', (msg) => consoleLogs.push(msg.text()));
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

      // 1. 等待穿透挂载 + 「Ark播放器」原生脚本按钮 + 启动日志
      await expect(page.locator('#ark-story-player-style')).toHaveCount(1);
      await expect(page.locator('#ark-story-player-root')).toHaveAttribute(
        'data-ark-host-mode',
        'iframe-penetrated',
      );
      await expect(page.locator('.ark-sp-latest-floor-dock')).toHaveCount(1);
      await expect(page.locator('button[data-th-btn="Ark播放器"]')).toHaveCount(1);
      expect(consoleLogs.some((line) => line.includes('[ArkStoryPlayer'))).toBe(true);

      // 2. 连续重载 iframe 两次：零重复样式/浮层/底栏按钮
      for (let round = 0; round < 2; round += 1) {
        await page.evaluate(() =>
          (
            window as unknown as { mountTavernHelperIframe: () => Promise<number> }
          ).mountTavernHelperIframe(),
        );
        await expect(page.locator('#ark-story-player-style')).toHaveCount(1);
        await expect(page.locator('#ark-story-player-root')).toHaveCount(1);
        await expect(page.locator('.ark-sp-latest-floor-dock')).toHaveCount(1);
      }

      // 3. 配置本地 Mock API 并直接点击输入栏「Ark播放器」按钮：一键全屏演绎最新 AI 楼（#2 阿米娅）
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

      await page.locator('button[data-th-btn="Ark播放器"]').click();
      await expect(page.locator('#ark-story-player-root')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('阿米娅');
      await expect(page.locator('#ark-story-player-root .ark-sp-text')).toContainText('陈博士');
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'batch1-tavernhelper-ark-btn.png') });

      // 4. 严禁发出外部目录或外链 CSS 请求
      expect(forbiddenAssetRequests).toEqual([]);

      // 5. ESC 退出后卸载 iframe：100% 清理复原
      await page.keyboard.press('Escape');
      await expect(page.locator('#ark-story-player-root')).toBeHidden();
      await page.evaluate(() =>
        (
          window as unknown as { unmountTavernHelperIframe: () => void }
        ).unmountTavernHelperIframe(),
      );
      await expect(page.locator('#ark-story-player-style')).toHaveCount(0);
      await expect(page.locator('#ark-story-player-root')).toHaveCount(0);
      await expect(page.locator('.ark-sp-latest-floor-dock')).toHaveCount(0);
      expect(jsErrors).toEqual([]);
    } finally {
      await mockApi.close();
    }
  });

  test('移动端宿主 html{transform;height:0} + body{position:fixed} 环境下自动 90° 横屏全屏防窄条透字，切物理横屏无缝退出（390×844 / 844×390）', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/st-mock');

    // 复现真实 SillyTavern 移动端（<=1000px）CSS 现场：html 挂 transform 且高度塌缩为 0px，body 为 position: fixed
    await page.addStyleTag({
      content: `
        html { transform: matrix(1, 0, 0, 1, 0, 0) !important; height: 0px !important; }
        body { position: fixed !important; overflow: hidden !important; width: 100vw !important; height: 100vh !important; }
        button { font-family: Georgia, serif; font-weight: 900; border: 4px solid red; background: yellow; }
      `,
    });

    await page.evaluate(() => {
      const rt = (
        window as unknown as {
          ArkStoryPlayer: {
            getMountedExtensionRuntime: () => { openSettings: (tab?: string) => void };
          };
        }
      ).ArkStoryPlayer.getMountedExtensionRuntime();
      rt.openSettings('playback');
    });

    const portraitBoxes = await page.evaluate(() => {
      const root = document.getElementById('ark-story-player-root');
      const frame = root?.querySelector('.ark-sp-frame');
      const autoBtn = root?.querySelector('.ark-sp-auto');
      const htmlRect = document.documentElement.getBoundingClientRect();
      return {
        htmlH: Math.round(htmlRect.height),
        forceLandscape: root?.getAttribute('data-ark-force-landscape') ?? null,
        rootBg: root ? getComputedStyle(root).backgroundColor : '',
        root: root?.getBoundingClientRect().toJSON() ?? null,
        frame: frame?.getBoundingClientRect().toJSON() ?? null,
        autoBtnBg: autoBtn ? getComputedStyle(autoBtn).backgroundColor : '',
        autoBtnBorder: autoBtn ? getComputedStyle(autoBtn).borderTopWidth : '',
        autoBtnWeight: autoBtn ? getComputedStyle(autoBtn).fontWeight : '',
      };
    });
    expect(portraitBoxes.htmlH).toBe(0);
    // 1. 纯黑不透明底防透字 + 自动 90° 强制横屏全屏（390×844 下旋转后舞台铺满约 390×693，不再缩成 219px 窄条）
    expect(portraitBoxes.rootBg).toBe('rgb(0, 0, 0)');
    expect(portraitBoxes.forceLandscape).toBe('true');
    expect(Math.round(portraitBoxes.root?.width ?? 0)).toBe(390);
    expect(Math.round(portraitBoxes.root?.height ?? 0)).toBe(844);
    expect((portraitBoxes.frame?.width ?? 0) > 350).toBe(true);
    expect((portraitBoxes.frame?.height ?? 0) > 600).toBe(true);
    // 2. 宿主全局 button 污染被隔离（绝不渗入红边框/黄底/900 粗体）
    expect(portraitBoxes.autoBtnBg).toBe('rgba(0, 0, 0, 0)');
    expect(portraitBoxes.autoBtnBorder).toBe('0px');
    expect(portraitBoxes.autoBtnWeight).toBe('500');

    // 3. 在播放设置中关闭「移动端自动横屏」后立刻退出强制旋转，再重新开启恢复旋转
    await page.evaluate(() => {
      const rt = (
        window as unknown as {
          ArkStoryPlayer: {
            getMountedExtensionRuntime: () => {
              controller: { setPreferences: (p: { mobileAutoLandscape: boolean }) => void };
            };
          };
        }
      ).ArkStoryPlayer.getMountedExtensionRuntime();
      rt.controller.setPreferences({ mobileAutoLandscape: false });
    });
    const disabledForce = await page.evaluate(() =>
      document.getElementById('ark-story-player-root')?.getAttribute('data-ark-force-landscape'),
    );
    expect(disabledForce).toBeNull();
    await page.evaluate(() => {
      const rt = (
        window as unknown as {
          ArkStoryPlayer: {
            getMountedExtensionRuntime: () => {
              controller: { setPreferences: (p: { mobileAutoLandscape: boolean }) => void };
            };
          };
        }
      ).ArkStoryPlayer.getMountedExtensionRuntime();
      rt.controller.setPreferences({ mobileAutoLandscape: true });
    });

    // 4. 切物理横屏 844×390 时自动退出旋转兜底，无缝衔接原生横屏
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(200);
    const landscapeBoxes = await page.evaluate(() => {
      const root = document.getElementById('ark-story-player-root');
      const frame = root?.querySelector('.ark-sp-frame');
      return {
        forceLandscape: root?.getAttribute('data-ark-force-landscape') ?? null,
        root: root?.getBoundingClientRect().toJSON() ?? null,
        frame: frame?.getBoundingClientRect().toJSON() ?? null,
      };
    });
    expect(landscapeBoxes.forceLandscape).toBeNull();
    expect(Math.round(landscapeBoxes.root?.width ?? 0)).toBe(844);
    expect(Math.round(landscapeBoxes.root?.height ?? 0)).toBe(390);
    expect((landscapeBoxes.frame?.width ?? 0) > 600).toBe(true);
    expect((landscapeBoxes.frame?.height ?? 0) > 350).toBe(true);
  });

  test('演出终态三区域共存（Decision 选项 + 剧场内输入框 + 底部重播/LOG/退出条）零重叠且经原生 #send_textarea/#send_but 发送', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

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
        const jsonl = [
          JSON.stringify({
            slice: 1,
            op: 'stage.set',
            payload: {
              background: 'bg_rhodesroom',
              actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
              focus: 1,
              speaker: '阿米娅',
              text: '博士，前方有两条路线，您决定先去哪边？',
              decision: {
                options: [
                  '立刻前往指挥室查看源石雷达',
                  '先去医疗部确认干员状态',
                  '保持原地警戒并联系凯尔希',
                ],
              },
            },
          }),
        ].join('\n');
        const body = Buffer.from(
          JSON.stringify({
            id: 'end-state-mock',
            choices: [{ message: { role: 'assistant', content: jsonl } }],
            usage: { prompt_tokens: 1000, completion_tokens: 80, total_tokens: 1080 },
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
    const apiBase = `http://127.0.0.1:${typeof addr === 'object' && addr !== null ? addr.port : 0}/v1`;

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/st-mock');

      await page.evaluate(async (base) => {
        const rt = (
          window as unknown as {
            ArkStoryPlayer: {
              getMountedExtensionRuntime: () => {
                cache: { clearAll: () => Promise<number> };
                updateSettings: (p: Record<string, unknown>) => unknown;
              };
            };
          }
        ).ArkStoryPlayer.getMountedExtensionRuntime();
        await rt.cache.clearAll();
        rt.updateSettings({
          apiBase: base,
          model: 'deepseek-chat',
          indexMode: 'full',
          prtsOnlineAssets: false,
          bindUserMacro: true,
        });
      }, apiBase);

      // 播放最新 AI 楼（#2）：第一次点击补全打字机，第二次点击推进到终态（Decision + 内嵌输入框 + 底部重播/LOG/退出条）
      await page.locator('.mes[mesid="2"] .ark-sp-latest-floor-btn').click();
      await expect(page.locator('#ark-story-player-root')).toBeVisible();
      await expect(page.locator('#ark-story-player-root .ark-sp-speaker')).toHaveText('阿米娅');
      await page.locator('#ark-story-player-root .ark-sp-hit').click();
      await page.locator('#ark-story-player-root .ark-sp-hit').click();

      const branch = page.locator('#ark-story-player-root .ark-sp-branch');
      const composer = page.locator('#ark-story-player-root .ark-sp-inline-composer');
      const endBar = page.locator('#ark-story-player-root .ark-sp-end');
      await expect(branch).toBeVisible();
      await expect(composer).toBeVisible();
      await expect(endBar).toBeVisible();
      await expect(endBar).toContainText('重播');
      await expect(endBar).toContainText('LOG 回顾');
      await expect(endBar).toContainText('退出剧场');

      const assertNoOverlap = async (label: string) => {
        const rotated = await page.evaluate(
          () =>
            document
              .getElementById('ark-story-player-root')
              ?.getAttribute('data-ark-force-landscape') === 'true',
        );
        const bBox = await branch.boundingBox();
        const cBox = await composer.boundingBox();
        const eBox = await endBar.boundingBox();
        expect(bBox, `${label}: branch visible`).not.toBeNull();
        expect(cBox, `${label}: composer visible`).not.toBeNull();
        expect(eBox, `${label}: endBar visible`).not.toBeNull();
        if (bBox && cBox && eBox) {
          if (rotated) {
            // 顺时针 90° 强制横屏下，舞台“自上而下”映射到屏幕“自右向左”
            expect(
              cBox.x + cBox.width,
              `${label}: branch above composer (rotated)`,
            ).toBeLessThanOrEqual(bBox.x + 1);
            expect(
              eBox.x + eBox.width,
              `${label}: composer above endBar (rotated)`,
            ).toBeLessThanOrEqual(cBox.x + 1);
          } else {
            expect(bBox.y + bBox.height, `${label}: branch above composer`).toBeLessThanOrEqual(
              cBox.y + 1,
            );
            expect(cBox.y + cBox.height, `${label}: composer above endBar`).toBeLessThanOrEqual(
              eBox.y + 1,
            );
          }
        }
      };

      await assertNoOverlap('desktop-1280x800');
      await page.screenshot({
        path: path.join(SNAPSHOT_DIR, 'batch3-end-state-composer-desktop.png'),
      });

      // 移动端竖屏 & 横屏零重叠校验
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150);
      await assertNoOverlap('mobile-390x844');
      await page.screenshot({
        path: path.join(SNAPSHOT_DIR, 'batch3-end-state-composer-mobile.png'),
      });

      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(150);
      await assertNoOverlap('mobile-844x390');

      // 切回桌面验证交互：1) 点击选项正文仅填入输入框不自动发送；2) 编辑后点发送走 #send_textarea + #send_but
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(100);
      await page.locator('#ark-story-player-root .ark-sp-choice').first().click();
      const input = page.locator('#ark-story-player-root .ark-sp-composer-input');
      await expect(input).toHaveValue('立刻前往指挥室查看源石雷达');
      const sentBefore = await page.evaluate(
        () => (window as unknown as { __ST_SENT_MESSAGES__: string[] }).__ST_SENT_MESSAGES__.length,
      );
      expect(sentBefore).toBe(0);

      // 编辑后点击「发送」触发原生桥接
      await input.fill('先前往指挥室查看源石雷达，并让凯尔希同步接入。');
      await page.locator('#ark-story-player-root .ark-sp-composer-send').click();
      await expect(page.locator('#ark-story-player-root .ark-sp-status-banner')).toContainText(
        '等待回复中',
      );
      const bridgeState = await page.evaluate(() => ({
        sent: (window as unknown as { __ST_SENT_MESSAGES__: string[] }).__ST_SENT_MESSAGES__,
        inputEvents: (window as unknown as { __ST_INPUT_EVENTS__: number }).__ST_INPUT_EVENTS__,
      }));
      expect(bridgeState.sent).toEqual(['先前往指挥室查看源石雷达，并让凯尔希同步接入。']);
      expect(bridgeState.inputEvents).toBeGreaterThanOrEqual(1);
      expect(jsErrors).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('Wave 6C-1A 补丁：LOG 末楼顶部对齐 + 向上渐进加载零跳动 + XML/代码块折叠抽屉 + 空态无截断', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/st-mock');

    // 1. 先校验独立空态文案水平无截断（scrollWidth <= clientWidth）
    const emptyOverflow = await page.evaluate(() => {
      const rt = (
        window as unknown as {
          ArkStoryPlayer: {
            getMountedExtensionRuntime: () => {
              openSettings: (tab?: string) => void;
              controller: {
                skin: {
                  setChatLogContext: (ctx: unknown) => void;
                  setOverlay: (m: string) => void;
                  setLogViewMode: (m: string) => void;
                };
              };
              root: HTMLElement;
            };
          };
        }
      ).ArkStoryPlayer.getMountedExtensionRuntime();
      rt.openSettings('playback');
      rt.controller.skin.setChatLogContext(null);
      rt.controller.skin.setOverlay('history');
      rt.controller.skin.setLogViewMode('tavern');
      const list = rt.root.querySelector<HTMLElement>('.ark-sp-tavern-list');
      const empty = rt.root.querySelector<HTMLElement>('.ark-sp-tavern-empty');
      if (!list || !empty) return null;
      const lr = list.getBoundingClientRect();
      const er = empty.getBoundingClientRect();
      return {
        listScrollW: list.scrollWidth,
        listClientW: list.clientWidth,
        emptyRightOverflow: er.right - lr.right,
        text: empty.textContent,
      };
    });
    expect(emptyOverflow).not.toBeNull();
    expect(emptyOverflow?.text).toContain('当前为独立预览模式');
    expect(emptyOverflow?.listScrollW).toBeLessThanOrEqual((emptyOverflow?.listClientW ?? 0) + 2);
    expect(emptyOverflow?.emptyRightOverflow ?? 99).toBeLessThanOrEqual(2);

    // 2. 注入 80 条包含长文本、XML 区块与 python 代码块的酒馆原消息，验证末楼顶部对齐 + 渐进加载 + 抽屉切换
    await page.evaluate(() => {
      const rt = (
        window as unknown as {
          ArkStoryPlayer: {
            getMountedExtensionRuntime: () => {
              controller: {
                skin: {
                  setChatLogContext: (ctx: unknown) => void;
                  setOverlay: (m: string) => void;
                  setLogViewMode: (m: string) => void;
                };
              };
            };
          };
        }
      ).ArkStoryPlayer.getMountedExtensionRuntime();

      const longParagraphs = Array.from(
        { length: 16 },
        (_, p) =>
          `第 ${p + 1} 段长篇叙事：窗外雨滴沿着装甲舷窗缓慢滑落，凯尔希低声说道：“源石风暴正在逼近，请做好全面防御准备。”`,
      ).join('\n\n');

      const tavernMessages = Array.from({ length: 80 }, (_, idx) => {
        const mesId = idx + 1;
        const text =
          mesId === 80
            ? [
                '<konatan_planning~>',
                '内部规划：本楼聚焦舰桥危机推演与长文排版检验。',
                '</konatan_planning~>',
                '<content>',
                '# 第 80 楼终幕',
                longParagraphs,
                '</content>',
                '<UpdateVariable>',
                '_.set("alert_level", "RED")',
                '</UpdateVariable>',
                '```python',
                'def scan_originium(level):',
                '    return level * 2',
                '```',
              ].join('\n')
            : `第 #${mesId} 楼历史记录：“这是第 ${mesId} 楼的对白样本。”`;
        return {
          mesId,
          swipeId: 0,
          isUser: mesId % 2 === 1,
          speaker: mesId % 2 === 1 ? '博士' : '凯尔希',
          text,
          cached: mesId % 2 === 0,
          current: mesId === 80,
        };
      });

      rt.controller.skin.setChatLogContext({
        activeMesId: 80,
        tavernMessages,
        renderedFloors: tavernMessages
          .filter((m) => !m.isUser)
          .map((m) => ({
            mesId: m.mesId,
            swipeId: 0,
            speaker: m.speaker,
            preview: m.text.slice(0, 20),
            current: m.current,
          })),
      });
      rt.controller.skin.setOverlay('history');
      rt.controller.skin.setLogViewMode('tavern');
    });

    await page.waitForTimeout(120);

    // 校验初始仅渲染尾部 25 条，且自动定位到第 #80 楼卡片顶部（而非滚到长文最底部）
    await expect(page.locator('#ark-story-player-root .ark-sp-tavern-item')).toHaveCount(25);
    const alignment = await page.evaluate(() => {
      const list = document.querySelector<HTMLElement>(
        '#ark-story-player-root .ark-sp-tavern-list',
      );
      const card80 = document.querySelector<HTMLElement>(
        '#ark-story-player-root .ark-sp-tavern-item[data-ark-mesid="80"]',
      );
      const head80 = card80?.querySelector<HTMLElement>('.ark-sp-tavern-head');
      if (!list || !card80 || !head80) return null;
      const lr = list.getBoundingClientRect();
      const hr = head80.getBoundingClientRect();
      return {
        scrollTop: list.scrollTop,
        maxScrollTop: list.scrollHeight - list.clientHeight,
        headDeltaFromListTop: hr.top - lr.top,
      };
    });
    expect(alignment).not.toBeNull();
    expect(alignment?.headDeltaFromListTop ?? -999).toBeGreaterThanOrEqual(-6);
    expect(alignment?.headDeltaFromListTop ?? 999).toBeLessThanOrEqual(80);
    expect(alignment?.scrollTop ?? 0).toBeLessThan((alignment?.maxScrollTop ?? 0) - 50);

    // 校验抽屉默认状态：<content> 展开，<konatan_planning~>/<UpdateVariable>/```python 收起且可点击展开
    const card80Loc = page.locator(
      '#ark-story-player-root .ark-sp-tavern-item[data-ark-mesid="80"]',
    );
    await expect(card80Loc.locator('details[data-ark-xml-tag="content"]')).toHaveAttribute(
      'open',
      '',
    );
    await expect(
      card80Loc.locator('details[data-ark-xml-tag="konatan_planning~"]'),
    ).not.toHaveAttribute('open', '');
    await expect(card80Loc.locator('details.ark-sp-log-code-drawer')).not.toHaveAttribute(
      'open',
      '',
    );

    await card80Loc.locator('details.ark-sp-log-code-drawer > summary').click();
    await expect(card80Loc.locator('details.ark-sp-log-code-drawer')).toHaveAttribute('open', '');

    // 滚动到顶部并点击「加载更早楼层」：校验条数增至 50 且锚定卡片 #56 相对视口零跳动
    const jumpCheck = await page.evaluate(() => {
      const list = document.querySelector<HTMLElement>(
        '#ark-story-player-root .ark-sp-tavern-list',
      );
      const card56 = document.querySelector<HTMLElement>(
        '#ark-story-player-root .ark-sp-tavern-item[data-ark-mesid="56"]',
      );
      const btn = document.querySelector<HTMLButtonElement>(
        '#ark-story-player-root .ark-sp-log-load-more-btn',
      );
      if (!list || !card56 || !btn) return null;
      // 先滚到距离顶部 120px（不触发 48px 自动加载），记录 #56 的视觉位置再点按钮
      list.scrollTop = 120;
      const beforeTop = card56.getBoundingClientRect().top;
      btn.click();
      const afterTop = card56.getBoundingClientRect().top;
      return {
        beforeTop,
        afterTop,
        drift: Math.abs(afterTop - beforeTop),
        totalCards: document.querySelectorAll('#ark-story-player-root .ark-sp-tavern-item').length,
      };
    });
    expect(jumpCheck).not.toBeNull();
    expect(jumpCheck?.totalCards).toBe(50);
    expect(jumpCheck?.drift ?? 999).toBeLessThanOrEqual(4);
    expect(jsErrors).toEqual([]);
  });
});
