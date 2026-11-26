import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

async function advanceAndWait(page: Page, stage: Locator): Promise<void> {
  const before = await page.evaluate(() => {
    const snap = window.__ARK_LOCAL_HOST__?.getLayoutMetrics().snapshot;
    return {
      idx: snap?.dialogueIndex ?? -1,
      text: window.__ARK_LOCAL_HOST__?.getLayoutMetrics().text ?? '',
      stickers:
        window.__ARK_LOCAL_HOST__
          ?.getLayoutMetrics()
          .stickers.map((s) => s.text)
          .join('|') ?? '',
    };
  });
  await stage.locator('.ark-sp-hit').click();
  await page.waitForFunction(
    (prev) => {
      const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
      const snap = m?.snapshot;
      if (!snap || snap.phase === 'playing') {
        return false;
      }
      const curStickers = m?.stickers.map((s) => s.text).join('|') ?? '';
      return (
        snap.phase === 'ended' ||
        snap.phase === 'waiting_decision' ||
        snap.dialogueIndex !== prev.idx ||
        (m?.text ?? '') !== prev.text ||
        curStickers !== prev.stickers
      );
    },
    before,
    { timeout: 10_000 },
  );
}

test.describe('全景演出演示集与 17 章真实剧本（level_spst_17-01）双检验真', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('剧本列表过滤短桩且主线置顶 + PRTS Wikitext 模板粘贴直播', async ({ page }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    await page.goto('/?preset=interactive&instant=1');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);

    // 1. 验证 /api/stories/list 默认过滤战斗教学短桩并把主线剧情排最前
    const storiesResp = await page.request.get('/api/stories/list?limit=160');
    expect(storiesResp.ok()).toBe(true);
    const storiesData = (await storiesResp.json()) as {
      total: number;
      filteredStubs: number;
      items: Array<{ path: string; category: string; isStub: boolean }>;
    };
    expect(storiesData.filteredStubs).toBeGreaterThan(1000);
    expect(storiesData.items.length).toBeGreaterThan(20);
    expect(storiesData.items[0]?.category).toBe('main');
    expect(storiesData.items.every((item) => !item.isStub)).toBe(true);

    const spstResp = await page.request.get('/api/stories/list?q=level_spst_17-01');
    const spstData = (await spstResp.json()) as {
      items: Array<{ path: string; category: string }>;
    };
    expect(spstData.items.some((item) => item.path === 'obt/level_spst_17-01.txt')).toBe(true);

    // 2. 验证粘贴 PRTS Wiki {{剧情模拟器|...|文本数据=...}} 外壳能自动剥离并播放
    const wikiWrapped = [
      '{{剧情模拟器|标题=测试粘贴|文本数据=',
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[name="阿米娅"]Dr.{@nickname}，<color=#d41f1f>PRTS 模板自动剥离成功</color>！',
      '}}',
    ].join('\n');
    await page.evaluate(
      (raw) => window.__ARK_LOCAL_HOST__?.playDsl(raw, 'PRTS 粘贴测试', { instant: true }),
      wikiWrapped,
    );
    const metrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(metrics?.text).toBe('Dr.博士，PRTS 模板自动剥离成功！');
    expect(metrics?.text).not.toContain('{{剧情模拟器');
    expect(metrics?.text).not.toContain('<color');
    expect(metrics?.richSpans?.some((s) => s.text === 'PRTS 模板自动剥离成功')).toBe(true);
    expect(jsErrors).toEqual([]);
  });

  test('真实剧本 obt/level_spst_17-01.txt：宏展开、多行 Sticker 追加、VerticalBg 满幅与零崩', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    const server5xx: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/?story=obt/level_spst_17-01.txt&instant=1');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    const stage = page.locator('#stage-host');

    // 首句 Dr.{@nickname} 必须已展开为 Dr.博士
    const m0 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m0?.text).toContain('Dr.博士');
    expect(m0?.text).not.toContain('{@nickname}');

    // 推进至第一组 Sticker 诗歌四行全出（第 1→2→3 句对白 + 4 条 block=true Sticker）
    for (let i = 0; i < 6; i += 1) {
      await stage.locator('.ark-sp-hit').click();
    }
    const mSticker = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(mSticker?.stickers).toHaveLength(1);
    const st1 = mSticker?.stickers[0];
    expect(st1?.id).toBe('st1');
    expect(st1?.left).toBe(300);
    expect(st1?.top).toBe(230);
    expect(st1?.text).not.toContain('\\n');
    expect((st1?.text.match(/\n/gu) ?? []).length).toBeGreaterThanOrEqual(4);

    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-17-01-sticker.png') });

    // 直接测试 17-01 第 110 行真实 verticalbg 片段（66_i18_4/3/2/1）满幅铺满验证
    const verticalSnippet = [
      '[verticalbg(imagegroup="66_i18_4/66_i18_3/66_i18_2/66_i18_1", solidwidth=1280, solidheight="720/720/720/720", y=1200)]',
      '[name="17-01 实测节点"]确认 66_i18 四图纵向拼接 100% 铺满视口、底部零黑屏。',
    ].join('\n');
    await page.evaluate(
      (dsl) => window.__ARK_LOCAL_HOST__?.playDsl(dsl, '17-01 verticalbg', { instant: true }),
      verticalSnippet,
    );
    await page.waitForTimeout(250);
    const mVbg = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(mVbg?.largeBg?.visible).toBe(true);
    expect(mVbg?.largeBg?.layout).toBe('vertical');
    expect(mVbg?.largeBg?.tiles).toHaveLength(4);
    expect(mVbg?.largeBg?.tiles[1]?.top).toBe(720);
    expect(mVbg?.largeBg?.tiles[2]?.top).toBe(1440);
    expect(mVbg?.largeBg?.tiles[3]?.top).toBe(2160);
    // 验证 tile 实际渲染矩形覆盖了整个舞台底边（绝不出现上半截有图、下半截全黑）
    const frameBox = await stage.locator('.ark-sp-frame').boundingBox();
    expect(frameBox).not.toBeNull();
    const tiles = mVbg?.largeBg?.tiles ?? [];
    const maxTileBottom = Math.max(...tiles.map((t) => t.rect.bottom));
    const minTileTop = Math.min(...tiles.map((t) => t.rect.top));
    expect(minTileTop).toBeLessThanOrEqual((frameBox?.y ?? 0) + 1);
    expect(maxTileBottom).toBeGreaterThanOrEqual(
      (frameBox?.y ?? 0) + (frameBox?.height ?? 720) - 1,
    );

    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-17-01-verticalbg.png') });

    // 跑完 17-01 全篇跳过，验证零异常
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadStory('obt/level_spst_17-01.txt', { instant: true }),
    );
    await stage.locator('.ark-sp-skip').click();
    const mEnd = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(mEnd?.snapshot?.phase).toBe('ended');
    expect(jsErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  });

  test('全景演出演示集（10 大场景）自动化断言与逐场景实拍', async ({ page }) => {
    const jsErrors: string[] = [];
    const server5xx: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/?preset=showcase-text-rich&instant=1');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    const stage = page.locator('#stage-host');

    // 1. 宏替换 + 富文本 + 分页
    const m1 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m1?.speaker).toBe('阿米娅');
    expect(m1?.text).toContain('Dr.博士');
    expect(m1?.text).not.toContain('<color');
    expect(m1?.richSpans?.length ?? 0).toBeGreaterThanOrEqual(4);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-01-text-rich.png') });

    // 2. Sticker 多行追加 + \n\n + Subtitle + AnimText
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-sticker-subtitle', { instant: true }),
    );
    await advanceAndWait(page, stage);
    await advanceAndWait(page, stage);
    const m2 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m2?.stickers[0]?.left).toBe(300);
    expect(m2?.stickers[0]?.top).toBe(210);
    expect(m2?.stickers[0]?.text).toContain('第一行测试诗节');
    expect(m2?.stickers[0]?.text).toContain('第三行收束');
    expect(m2?.stickers[0]?.text).not.toContain('\\n');
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-02-sticker-multi.png') });

    // 3. 三槽站位 + 换脸 + Action
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-slots-actions', { instant: true }),
    );
    await advanceAndWait(page, stage);
    await advanceAndWait(page, stage);
    const m3 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m3?.slots.filter((s) => s.active)).toHaveLength(3);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-03-slots-actions.png') });

    // 4. CG / ShowItem / Cutin / Interlude
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-bg-cg-tweens', { instant: true }),
    );
    await advanceAndWait(page, stage);
    await advanceAndWait(page, stage);
    const m4 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m4?.cutinCount).toBe(1);
    expect(m4?.interludeCount).toBe(1);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-04-cutin-interlude.png') });

    // 5. VerticalBg 滚屏拼图
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-largebg-puzzle', { instant: true }),
    );
    await page.waitForTimeout(200);
    const m5 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m5?.largeBg?.visible).toBe(true);
    expect(m5?.largeBg?.tiles).toHaveLength(4);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-05-largebg-puzzle.png') });

    // 6. CameraEffect + Focusout + 45° Curtain + Blocker 无 1px 漏边校验
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-camera-masks', { instant: true }),
    );
    const m6a = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m6a?.cameraFilter).toContain('grayscale');
    expect(m6a?.bgFilter).toContain('blur');
    expect(m6a?.curtains.length).toBe(3);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-06-camera-curtains.png') });

    // 推进到 Blocker(a=1) 覆在 1.2x 缩放 CG 上，断言 overlayRect 四边完全包住 cgRect（零 1px 漏缝）
    await advanceAndWait(page, stage);
    const m6b = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m6b?.overlayRect?.opacity).toBeGreaterThanOrEqual(0.99);
    if (m6b?.overlayRect && m6b.cgRect) {
      expect(m6b.overlayRect.top).toBeLessThanOrEqual(m6b.cgRect.top);
      expect(m6b.overlayRect.left).toBeLessThanOrEqual(m6b.cgRect.left);
      expect(m6b.overlayRect.bottom).toBeGreaterThanOrEqual(m6b.cgRect.bottom);
      expect(m6b.overlayRect.right).toBeGreaterThanOrEqual(m6b.cgRect.right);
    }

    // 7. Canvas 2D 粒子特效
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-particles', { instant: true }),
    );
    await advanceAndWait(page, stage);
    const m7 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m7?.effects?.bgHasDrawn).toBe(true);
    expect(m7?.effects?.fgHasDrawn).toBe(true);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-07-particles.png') });

    // 8. 音频 PRTS 线上回退接口验证（本地缺失的 17 章原曲 $m_sys_act1mainss_intro）
    const bgmFallbackResp = await page.request.get('/api/assets/bgm/%24m_sys_act1mainss_intro');
    if (bgmFallbackResp.ok()) {
      const sourceHeader = bgmFallbackResp.headers()['x-ark-asset-source'];
      expect(['prts-online', 'online-cache']).toContain(sourceHeader);
      expect((await bgmFallbackResp.body()).length).toBeGreaterThan(1024);
    }

    // 9. 分支、跳过停靠与 LOG 回跳零残留
    await page.evaluate(() =>
      window.__ARK_LOCAL_HOST__?.loadPreset('showcase-flow-history', { instant: true }),
    );
    await stage.locator('.ark-sp-skip').click();
    const m8a = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m8a?.snapshot?.phase).toBe('waiting_decision');
    await stage.locator('.ark-sp-choice').first().click();
    const m8b = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m8b?.cameraFilter).toContain('grayscale');
    expect(m8b?.curtains.length).toBe(1);
    expect(m8b?.effects?.activeBgEffects.length).toBe(1);

    // 点上一句回到干净基准态：滤镜/模糊/帘幕/粒子必须全部归零无残留！
    await stage.locator('.ark-sp-prev').click();
    const m8c = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m8c?.cameraFilter).toBe('none');
    expect(m8c?.bgFilter).toBe('none');
    expect(m8c?.curtains.length).toBe(0);
    expect(m8c?.effects?.activeBgEffects.length).toBe(0);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-08-history-clean.png') });

    expect(jsErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  });
});
