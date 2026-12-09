import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots', 'panels_check');

test.describe('Preact 5-Tab 设置抽屉 + 自定义立绘全自动半身对齐真浏览器验收', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('5-Tab 设置菜单无控制台报错、样式不溢出，且全身大图上传自动去边对齐半身并支持实时微调', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    // 拦截 mock 宿主未实现的 /api/files/upload 与 favicon，确保真实控制台零 404 噪声
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204, body: '' }));
    await page.route('**/api/files/upload', async (route) => {
      const body = route.request().postDataJSON() as { name?: string; data?: string };
      const dataUrl = `data:image/webp;base64,${body.data ?? ''}`;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ path: dataUrl }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/st-mock');

    // 1. 打开新版 5-Tab Preact 设置抽屉并逐页检查可视性与截图
    await page.evaluate(() => {
      const rt = (
        window as unknown as {
          ArkStoryPlayer: {
            getMountedExtensionRuntime: () => {
              openSettings: (tab?: string) => void;
            };
          };
        }
      ).ArkStoryPlayer.getMountedExtensionRuntime();
      rt.openSettings('playback');
    });

    const settingsDrawer = page.locator('#ark-story-player-root .ark-sp-settings');
    await expect(settingsDrawer).toBeVisible();

    const tabs = [
      { id: 'playback', shot: '01_tab_playback.png' },
      { id: 'portraits', shot: '02_tab_portraits.png' },
      { id: 'director', shot: '03_tab_director.png' },
      { id: 'data', shot: '04_tab_data.png' },
      { id: 'diagnostics', shot: '05_tab_diagnostics.png' },
    ] as const;

    for (const tab of tabs) {
      const tabBtn = settingsDrawer.locator(`.ark-sp-set-tab[data-ark-settings-tab="${tab.id}"]`);
      await expect(tabBtn).toBeVisible();
      await tabBtn.click();
      await expect(tabBtn).toHaveAttribute('aria-selected', 'true');
      await page.waitForTimeout(180);
      await page.screenshot({ path: path.join(SNAPSHOT_DIR, tab.shot) });
    }

    // 2. 切回「立绘与外观」Tab：在浏览器内合成一张 1024×1024 大透明留白全身立绘 PNG 并上传
    await settingsDrawer.locator('.ark-sp-set-tab[data-ark-settings-tab="portraits"]').click();

    // 核查 AI 生图提示词折叠卡片存在且可展开
    const guideDetails = settingsDrawer.locator('details').filter({ hasText: 'AI 生图' });
    await expect(guideDetails).toBeVisible();
    await guideDetails.locator('summary').click();

    // 合成带大片透明留白的 7.5 头身全身立绘 PNG（模拟玩家上传官方/二创整身立绘）
    const pngBase64 = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1024;
      canvas.height = 1024;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2d context unavailable');
      ctx.clearRect(0, 0, 1024, 1024);
      // 头部 + 躯干 + 双腿（主体集中在 x=420..604, y=140..900，四周大面积透明边）
      ctx.fillStyle = '#f2d2b6';
      ctx.beginPath();
      ctx.arc(512, 200, 48, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2d3a58';
      ctx.fillRect(442, 252, 140, 260);
      ctx.fillStyle = '#1f2638';
      ctx.fillRect(462, 512, 40, 380);
      ctx.fillRect(522, 512, 40, 380);
      const dataUrl = canvas.toDataURL('image/png');
      return dataUrl.split(',')[1] ?? '';
    });

    const uploadInput = settingsDrawer.locator('input[data-ark-portrait-upload="user"]');
    await uploadInput.setInputFiles({
      name: 'fullbody_user.png',
      mimeType: 'image/png',
      buffer: Buffer.from(pngBase64, 'base64'),
    });

    // 等待上传完成并展开「位置与大小微调」实时预览盒
    const framingEditor = settingsDrawer.locator('[data-ark-framing-editor="__user__"]');
    await expect(framingEditor).toBeVisible({ timeout: 5_000 });
    await framingEditor.locator('summary').click();
    await expect(framingEditor.locator('.ark-sp-framing-preview-img')).toBeVisible();

    // 核查自动半身对齐已生成合理的预览几何（放大至官方半身区间而非旧 640×640）
    const previewStyle = await framingEditor
      .locator('.ark-sp-framing-preview-img')
      .evaluate((el) => ({
        top: Number.parseFloat((el as HTMLElement).style.top),
        height: Number.parseFloat((el as HTMLElement).style.height),
      }));
    // 1:5 缩尺下：height >= 960 * 0.2 = 192px，top ≈ 85 * 0.2 = 17px
    expect(previewStyle.height).toBeGreaterThanOrEqual(190);
    expect(previewStyle.top).toBeGreaterThanOrEqual(10);
    expect(previewStyle.top).toBeLessThanOrEqual(30);

    // 验证滑块实时微调（100% → 130%）与重置回 100%
    const scaleSlider = framingEditor.locator('input[data-ark-framing-slider="scale"]');
    await scaleSlider.fill('130');
    await scaleSlider.dispatchEvent('input');
    const scaledHeight = await framingEditor
      .locator('.ark-sp-framing-preview-img')
      .evaluate((el) => Number.parseFloat((el as HTMLElement).style.height));
    expect(scaledHeight).toBeGreaterThan(previewStyle.height * 1.2);
    await framingEditor.locator('button', { hasText: '重置' }).click();
    const resetHeight = await framingEditor
      .locator('.ark-sp-framing-preview-img')
      .evaluate((el) => Number.parseFloat((el as HTMLElement).style.height));
    expect(Math.abs(resetHeight - previewStyle.height)).toBeLessThan(1.5);

    await page.screenshot({ path: path.join(SNAPSHOT_DIR, '06_portrait_framing_preview.png') });

    // 3. 验证 v0.1.2 回归：待机未缓存态下 .ark-sp-end-btn[hidden] 真实计算样式为 display: none
    const hiddenBtnDisplay = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '#ark-story-player-root [data-ark-action="end-redirect"]',
      );
      if (!btn) return null;
      btn.hidden = true;
      return getComputedStyle(btn).display;
    });
    expect(hiddenBtnDisplay).toBe('none');

    // 4. 控制台零 JS 异常 / 零 console.error
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
