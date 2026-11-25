import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

interface HostMetrics {
  frame: { width: number; height: number };
  slots: Array<{
    slot: number;
    active: boolean;
    focused: boolean;
    dimmed: boolean;
    zIndex: number;
    filter: string;
    left: number;
    top: number;
    width: number;
    height: number;
    centerX: number;
    mediaTag: string | null;
    mediaClass: string | null;
    mediaSrc: string | null;
    canvasSize: { width: number; height: number } | null;
  }>;
  cameraContainsCaption: boolean;
  hudBtns: Array<{ icon?: string; hasSvg: boolean; rect: { width: number; height: number } }>;
  speaker: string;
  text: string;
  progress: string;
  snapshot: {
    phase: string;
    dialogueIndex: number;
    totalDialogues: number;
    auto: boolean;
    hiddenUi: boolean;
    overlay: string;
    decisionOptions: string[] | null;
  } | null;
}

interface HostApi {
  ready: Promise<void>;
  loadPreset(
    name: string,
    options?: { instant?: boolean },
  ): Promise<{ warnings: string[]; applied: number }>;
  loadStory(
    relPath: string,
    options?: { instant?: boolean; maxOps?: number },
  ): Promise<{ warnings: string[]; applied: number }>;
  getLayoutMetrics(): HostMetrics;
}

declare global {
  interface Window {
    __ARK_LOCAL_HOST__?: HostApi;
  }
}

test.describe('阶段①+③端到端闭环验收（真源 440/640/840 + 相机内外分层 + HUD/交互全链路）', () => {
  test.beforeAll(() => {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
  });

  test('单人/双人 400px/三人 posto 外扩、本地思源黑体、HUD 矢量图标与交互闭环', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedResponses: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (resp) => {
      // 忽略离线沙盒/代理环境下外部 Google Fonts 失败（本地 @font-face 兜底生效）
      if (resp.status() >= 400 && resp.url().startsWith('http://127.0.0.1')) {
        failedResponses.push(`${resp.status()} ${resp.url()}`);
      }
    });

    // 0. 验证本地开源思源黑体路由可用
    const fontResp = await request.get('/api/ui/SourceHanSansCN-Medium.otf');
    expect(fontResp.status()).toBe(200);

    await page.goto('/?preset=solo&instant=1');
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__?.ready;
    });

    // 1. 单人：阿米娅 / 切城（RGB+[alpha] 透明合成 + HUD SVG 图标 + 相机内外分层）
    const alphaResp = await request.get('/api/assets/portrait/char_002_amiya_1/char_002_amiya_3');
    expect(alphaResp.status()).toBe(200);
    expect(alphaResp.headers()['x-ark-alpha-composited']).toBe('true');

    const soloMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(soloMetrics.cameraContainsCaption).toBe(false);
    expect(soloMetrics.hudBtns).toHaveLength(3);
    for (const btn of soloMetrics.hudBtns) {
      expect(btn.hasSvg).toBe(true);
      expect(btn.rect.width).toBeGreaterThan(20);
      expect(btn.rect.height).toBeGreaterThan(20);
    }
    const slot1 = soloMetrics.slots.find((s) => s.slot === 1);
    expect(slot1?.active).toBe(true);
    expect(slot1?.mediaTag).toBe('img');
    expect(slot1?.centerX).toBeCloseTo(640, 1);
    expect(soloMetrics.speaker).toBe('阿米娅');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-solo.png') });

    // 2. 双人对照：凯尔希 440/840（间距严格 400px + face-patch canvas vs whole img 零跳动）
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__!.loadPreset('dual', { instant: true });
    });
    const dualMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    const leftKalts = dualMetrics.slots.find((s) => s.slot === 0);
    const rightKalts = dualMetrics.slots.find((s) => s.slot === 2);
    expect(leftKalts?.centerX).toBeCloseTo(440, 1);
    expect(rightKalts?.centerX).toBeCloseTo(840, 1);
    expect((rightKalts?.centerX ?? 0) - (leftKalts?.centerX ?? 0)).toBeCloseTo(400, 1);
    expect(leftKalts?.mediaTag).toBe('canvas');
    expect(leftKalts?.canvasSize).toEqual({ width: 1280, height: 1280 });
    expect(rightKalts?.mediaTag).toBe('img');
    expect(leftKalts?.width).toBe(rightKalts?.width);
    expect(leftKalts?.height).toBe(rightKalts?.height);
    expect(leftKalts?.focused).toBe(true);
    expect(rightKalts?.dimmed).toBe(true);
    expect(rightKalts?.filter).toBe('brightness(0.5)');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-dual-400px.png') });

    // 3. 三人同屏：440/640/840 + posfrom/posto 外扩 ±100px + m→l→r 固定叠放序
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__!.loadPreset('multi', { instant: true });
    });
    const multiMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    const ms0 = multiMetrics.slots.find((s) => s.slot === 0);
    const ms1 = multiMetrics.slots.find((s) => s.slot === 1);
    const ms2 = multiMetrics.slots.find((s) => s.slot === 2);
    expect(ms0?.active).toBe(true);
    expect(ms1?.active).toBe(true);
    expect(ms2?.active).toBe(true);
    // l: 440 - 100 = 340；m: 640；r: 840 + 100 + pos.x(-3) = 937
    expect(ms0?.centerX).toBeCloseTo(340, 1);
    expect(ms1?.centerX).toBeCloseTo(640, 1);
    expect(ms2?.centerX).toBeCloseTo(937, 1);
    // 固定叠放序 m(1) < l(2) < r(3)，聚焦 m 不抬高 zIndex
    expect(ms1?.zIndex).toBe(1);
    expect(ms0?.zIndex).toBe(2);
    expect(ms2?.zIndex).toBe(3);
    expect(ms1?.focused).toBe(true);
    expect(ms0?.dimmed).toBe(true);
    expect(ms2?.dimmed).toBe(true);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-multi-posto.png') });

    // 4. 综合交互全链路：Blocker → 自动 OFF 静置不推进 → 推进 → Decision → Predicate → LOG → 设置 → 纯画面 → 跳过终态
    const stage = page.locator('#stage-host');
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__!.loadPreset('interactive', { instant: true });
    });
    let snap = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics().snapshot);
    expect(snap?.dialogueIndex).toBe(0);
    expect(snap?.auto).toBe(false);

    // 自动 OFF 静置 1.2s 绝不误推进
    await page.waitForTimeout(1200);
    snap = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics().snapshot);
    expect(snap?.dialogueIndex).toBe(0);

    // 跳过遇到未选 Decision 停靠
    await stage.locator('.ark-sp-skip').click();
    await expect(stage.locator('.ark-sp-branch')).toBeVisible();
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-decision.png') });

    // 点击分支 1 → 命中 Predicate("1")
    await stage.locator('.ark-sp-choice[data-choice-index="0"]').click();
    await expect(stage.locator('.ark-sp-branch')).toBeHidden();
    const afterChoice = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(afterChoice.text).toContain('分支一已命中');
    // 确认无 name 的 charslot(focus="r") 未清场
    expect(afterChoice.slots.find((s) => s.slot === 0)?.active).toBe(true);
    expect(afterChoice.slots.find((s) => s.slot === 2)?.active).toBe(true);

    // 打开全屏 LOG 历史层并截图，点击第 0 句回跳
    await stage.locator('.ark-sp-hud-btn[data-icon="exit"]').click();
    await expect(stage.locator('.ark-sp-history')).toBeVisible();
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-log.png') });
    await stage.locator('.ark-sp-history-item[data-history-index="0"] button').click();
    await expect(stage.locator('.ark-sp-history')).toBeHidden();
    const afterLogJump = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(afterLogJump.text).toContain('第一句');

    // 打开侧边设置抽屉并截图（验证深炭黑 + #ffcf28 风格）
    await stage.locator('.ark-sp-hud-btn[data-icon="setting"]').click();
    await expect(stage.locator('.ark-sp-settings')).toBeVisible();
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-settings.png') });
    await stage.locator('.ark-sp-settings .ark-sp-drawer-close').click();
    await expect(stage.locator('.ark-sp-settings')).toBeHidden();

    // 纯画面隐藏与恢复
    await stage.locator('.ark-sp-hud-btn[data-icon="hide"]').click();
    await expect(stage.locator('.ark-sp-restore')).toBeVisible();
    await stage.locator('.ark-sp-restore').click();
    await expect(stage.locator('.ark-sp-restore')).toBeHidden();

    // 跳过至终态（先经 Decision 选 1，再跳过直达终态收尾条）
    await stage.locator('.ark-sp-skip').click();
    await stage.locator('.ark-sp-choice[data-choice-index="0"]').click();
    await stage.locator('.ark-sp-skip').click();
    await expect(stage.locator('.ark-sp-end')).toBeVisible();
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage3-ended.png') });

    // 5. 真实解包剧本加载验证
    const listResp = await request.get('/api/stories/list?q=level_act25side_09_end&limit=5');
    expect(listResp.status()).toBe(200);
    const listJson = (await listResp.json()) as { items: Array<{ path: string }> };
    expect(listJson.items.length).toBeGreaterThan(0);
    const storyDiag = await page.evaluate(async (relPath) => {
      return await window.__ARK_LOCAL_HOST__!.loadStory(relPath, { instant: true, maxOps: 30 });
    }, listJson.items[0]!.path);
    expect(storyDiag.applied).toBeGreaterThan(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
