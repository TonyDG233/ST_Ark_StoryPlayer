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
  speaker: string;
  text: string;
}

interface HostApi {
  ready: Promise<void>;
  loadPreset(name: string): Promise<{ warnings: string[]; applied: number }>;
  loadStory(relPath: string, maxOps?: number): Promise<{ warnings: string[]; applied: number }>;
  getLayoutMetrics(): HostMetrics;
}

declare global {
  interface Window {
    __ARK_LOCAL_HOST__?: HostApi;
  }
}

test.describe('第一阶段端到端闭环验收（dist 本体 + 正式表 + RGB+[alpha] 代理）', () => {
  test.beforeAll(() => {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
  });

  test('加载 dist 本体、单人 alpha 透明、三人 50%±24% 构图、凯尔希局部换脸与真实剧本读取', async ({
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
      if (resp.status() >= 400) {
        failedResponses.push(`${resp.status()} ${resp.url()}`);
      }
    });

    await page.goto('/');
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__?.ready;
    });

    // 1. 单人：阿米娅 / 切城（验证 RGB+[alpha] 代理合成头 + 四角透明）
    const soloDiag = await page.evaluate(async () => {
      return await window.__ARK_LOCAL_HOST__!.loadPreset('solo');
    });
    expect(soloDiag.applied).toBeGreaterThan(0);

    const alphaResp = await request.get('/api/assets/portrait/char_002_amiya_1/char_002_amiya_3');
    expect(alphaResp.status()).toBe(200);
    expect(alphaResp.headers()['x-ark-alpha-composited']).toBe('true');

    const soloMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    const slot1 = soloMetrics.slots.find((s) => s.slot === 1);
    expect(slot1?.active).toBe(true);
    expect(slot1?.mediaTag).toBe('img');
    expect(slot1?.centerX).toBeCloseTo(640, 1);
    expect(soloMetrics.speaker).toBe('阿米娅');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage1-solo.png') });

    // 2. 三人同屏：50%±24%（332.8 / 640 / 947.2）构图验证
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__!.loadPreset('multi');
    });
    const multiMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    const s0 = multiMetrics.slots.find((s) => s.slot === 0);
    const s1 = multiMetrics.slots.find((s) => s.slot === 1);
    const s2 = multiMetrics.slots.find((s) => s.slot === 2);
    expect(s0?.active).toBe(true);
    expect(s1?.active).toBe(true);
    expect(s2?.active).toBe(true);
    expect(s0?.centerX).toBeCloseTo(332.8, 1);
    expect(s1?.centerX).toBeCloseTo(640, 1);
    // 陈 pos.x = -3 -> 947.2 - 3 = 944.2
    expect(s2?.centerX).toBeCloseTo(944.2, 1);
    expect(s2?.focused).toBe(true);
    expect(s0?.dimmed).toBe(true);
    expect(s1?.dimmed).toBe(true);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage1-multi.png') });

    // 3. 局部换脸：凯尔希 face-rect 贴片（canvas）vs 整身基体（img）同屏对照
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__!.loadPreset('face-patch');
    });
    const faceMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    const leftKalts = faceMetrics.slots.find((s) => s.slot === 0);
    const rightKalts = faceMetrics.slots.find((s) => s.slot === 2);
    expect(leftKalts?.mediaTag).toBe('canvas');
    expect(leftKalts?.canvasSize).toEqual({ width: 1280, height: 1280 });
    expect(leftKalts?.mediaClass).toContain('ark-sp-sprite-media');
    expect(rightKalts?.mediaTag).toBe('img');
    expect(rightKalts?.mediaClass).toContain('ark-sp-sprite-media');
    expect(leftKalts?.width).toBe(rightKalts?.width);
    expect(leftKalts?.height).toBe(rightKalts?.height);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage1-face-patch.png') });

    // 4. 真实解包剧本只读入口验证
    const listResp = await request.get('/api/stories/list?q=level_act25side_09_end&limit=5');
    expect(listResp.status()).toBe(200);
    const listJson = (await listResp.json()) as { items: Array<{ path: string }> };
    expect(listJson.items.length).toBeGreaterThan(0);
    const storyDiag = await page.evaluate(async (relPath) => {
      return await window.__ARK_LOCAL_HOST__!.loadStory(relPath, 25);
    }, listJson.items[0]!.path);
    expect(storyDiag.applied).toBeGreaterThan(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
