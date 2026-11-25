import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

test.describe('阶段④ Batch 4.2：高频叙事排版与过场演出', () => {
  test.beforeAll(() => {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
  });

  test('Curtain 电影黑边、Subtitle 居中字幕、多 Sticker/Multiline、ShowItem 相框与通讯弹窗', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const server5xx: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (resp) => {
      if (resp.status() >= 500 && resp.url().startsWith('http://127.0.0.1')) {
        server5xx.push(`${resp.status()} ${resp.url()}`);
      }
    });

    // 0. 验证本地道具代理路由返回 200
    const itemResp = await request.get('/api/assets/item/item_36_eu1');
    expect(itemResp.status()).toBe(200);

    await page.goto('/?preset=solo&instant=1');
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__?.ready;
    });
    const stage = page.locator('#stage-host');

    // 1. Curtain 上下电影黑边（fillto=0.15 → 108px）+ Subtitle 居中字幕（相机外层）
    const curtainSubtitleDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[charslot(slot="m",name="avg_003_kalts_1",focus="m")]',
      '[Curtain(direction=0,fillfrom=0,fillto=0.15,fadetime=0.2,grad=true)]',
      '[Curtain(direction=4,fillfrom=0,fillto=0.15,fadetime=0.2,grad=true)]',
      '[Subtitle(text="—— 阶段④ Batch 4.2：电影黑边 Curtain 与居中 Subtitle 叠加验证 ——", x=240, y=540, width=800, size=24, alignment="center")]',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.2-curtain-subtitle', { instant: true });
    }, curtainSubtitleDsl);

    const m1 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m1.curtains).toHaveLength(2);
    expect(m1.curtains.find((c) => c.direction === 0)?.height).toBeCloseTo(108, 1);
    expect(m1.curtains.find((c) => c.direction === 4)?.height).toBeCloseTo(108, 1);
    expect(m1.subtitle).toContain('电影黑边 Curtain');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-2-subtitle-curtain.png') });

    // 2. 多 Sticker 同屏并存 + Multiline 续写对白 + StickerClear 清理验证
    const stickerMultilineDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[Sticker(id="st1",text="第一条贴字：记录编号 #01",x=260,y=180,width=760,size=24,alignment="center",multi=true,block=false)]',
      '[Sticker(id="st2",text="第二条贴字：与 st1 同屏并存",x=260,y=235,width=760,size=24,alignment="center",multi=true,block=false)]',
      '[multiline(name="阿米娅")]第一段续写内容，',
      '[multiline(name="阿米娅",end=true)]紧接着拼接第二段完成整句！',
      '[StickerClear]',
      '[name="阿米娅"]StickerClear 之后所有贴字应已清空。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.2-sticker-multiline', {
        instant: true,
      });
    }, stickerMultilineDsl);

    await stage.locator('.ark-sp-hit').click();
    const m2 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m2.stickers).toHaveLength(2);
    expect(m2.text).toBe('第一段续写内容，紧接着拼接第二段完成整句！');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-2-sticker-multiline.png') });

    await stage.locator('.ark-sp-hit').click();
    const m2Cleared = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m2Cleared.stickers).toHaveLength(0);

    // 3. ShowItem（32px 衬边相框）+ PopupDialog 通讯弹窗
    const itemPopupDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[ShowItem(image="item_36_eu1",fadetime=0.2)]',
      '[PopupDialog(dialogHead="$avatar_amiya")]通讯链路已建立：居中道具相框（双边 32px 衬边）与弹窗通讯并存。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.2-item-popup', { instant: true });
    }, itemPopupDsl);

    const m3 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m3.item).not.toBeNull();
    expect(m3.item?.naturalWidth).toBeGreaterThan(0);
    expect((m3.item?.boxWidth ?? 0) - (m3.item?.imgWidth ?? 0)).toBeGreaterThanOrEqual(60);
    expect(m3.popupText).toContain('通讯链路已建立');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-2-showitem-comm.png') });

    expect(consoleErrors).toEqual([]);

    // 4. 四份真实章节编译与加载回归
    for (const relPath of [
      'activities/level_act39side_01_beg.txt',
      'activities/level_act33side_08_end.txt',
      'activities/text_Agenir_2_1_1_1.txt',
      'activities/training_act1dp_tr01_a.txt',
    ]) {
      const diag = await page.evaluate(async (p) => {
        return await window.__ARK_LOCAL_HOST__!.loadStory(p, { instant: true, maxOps: 80 });
      }, relPath);
      expect(diag.applied).toBeGreaterThan(0);
    }

    const non404Errors = consoleErrors.filter((m) => !m.includes('status of 404 (Not Found)'));
    expect(non404Errors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  });
});
