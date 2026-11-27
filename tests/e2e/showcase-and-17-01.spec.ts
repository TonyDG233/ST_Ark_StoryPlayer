import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { expect, type Locator, type Page, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

function decodePngRaw(pngBuf: Buffer): {
  width: number;
  height: number;
  bpp: number;
  stride: number;
  recon: Buffer;
} {
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  const colorType = pngBuf[25];
  const bpp = colorType === 6 ? 4 : 3;
  const idatChunks: Buffer[] = [];
  let offset = 8;
  while (offset < pngBuf.length) {
    const len = pngBuf.readUInt32BE(offset);
    const type = pngBuf.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') {
      idatChunks.push(pngBuf.subarray(offset + 8, offset + 8 + len));
    }
    offset += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? (recon[outStart + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (recon[outStart - stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (recon[outStart - stride + x - bpp] ?? 0) : 0;
      const v = raw[rowStart + x] ?? 0;
      let val = v;
      if (filter === 1) val = (v + a) & 0xff;
      else if (filter === 2) val = (v + b) & 0xff;
      else if (filter === 3) val = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (v + pr) & 0xff;
      }
      recon[outStart + x] = val;
    }
  }
  return { width, height, bpp, stride, recon };
}

/** 纯 Node PNG 解码器（仅用于 E2E 验证非整数视口截图四边及全画面零亮缝，零浏览器端读回）。 */
function decodePngRgbMax(
  pngBuf: Buffer,
  excludeRect?: { x: number; y: number; width: number; height: number } | null,
): {
  width: number;
  height: number;
  maxAllRgb: number;
  maxBorderRgb: number;
  maxBottomEdgeRgb: number;
} {
  const { width, height, bpp, stride, recon } = decodePngRaw(pngBuf);
  let maxAllRgb = 0;
  let maxBorderRgb = 0;
  let maxBottomEdgeRgb = 0;
  const ex = excludeRect ?? null;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (
        ex !== null &&
        x >= ex.x - 4 &&
        x <= ex.x + ex.width + 4 &&
        y >= ex.y - 4 &&
        y <= ex.y + ex.height + 4
      ) {
        continue;
      }
      const idx = y * stride + x * bpp;
      const lum = Math.max(recon[idx] ?? 0, recon[idx + 1] ?? 0, recon[idx + 2] ?? 0);
      if (lum > maxAllRgb) maxAllRgb = lum;
      if (y <= 3 || y >= height - 4 || x <= 3 || x >= width - 4) {
        if (lum > maxBorderRgb) maxBorderRgb = lum;
      }
      if (y >= height - 6) {
        if (lum > maxBottomEdgeRgb) maxBottomEdgeRgb = lum;
      }
    }
  }
  return { width, height, maxAllRgb, maxBorderRgb, maxBottomEdgeRgb };
}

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

    // 7. Canvas 2D 粒子特效（战斗打击 + 离散花屏双帧实拍）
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
    await advanceAndWait(page, stage);
    await stage
      .locator('.ark-sp-frame')
      .screenshot({ path: path.join(SNAPSHOT_DIR, 'showcase-07-glitch.png') });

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
    await page.waitForFunction(
      () => window.__ARK_LOCAL_HOST__?.getLayoutMetrics().snapshot?.phase === 'waiting_decision',
      undefined,
      { timeout: 10_000 },
    );
    const m8a = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m8a?.snapshot?.phase).toBe('waiting_decision');
    await stage.locator('.ark-sp-choice').first().click();
    await page.waitForFunction(
      () => window.__ARK_LOCAL_HOST__?.getLayoutMetrics().snapshot?.phase === 'waiting_input',
      undefined,
      { timeout: 10_000 },
    );
    const m8b = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m8b?.cameraFilter).toContain('grayscale');
    expect(m8b?.curtains.length).toBe(1);
    expect(m8b?.effects?.activeBgEffects.length).toBe(1);

    // 点上一句回到干净基准态：滤镜/模糊/帘幕/粒子必须全部归零无残留！
    await stage.locator('.ark-sp-prev').click();
    await page.waitForFunction(
      () => {
        const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
        return m?.snapshot?.phase === 'waiting_input' && m.cameraFilter === 'none';
      },
      undefined,
      { timeout: 10_000 },
    );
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

  test('非整数视口(1366×768 / 1536×864 / 1024×820)四边零 1px 亮缝 + 17-01 Sticker 逐字打字与自动播放回归', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    // 1. 在宽屏(左右黑边 1366×768 / 1536×864)与窄高屏(上下黑边 1024×820)三个非整数缩放视口下验证 Blocker(a=1) 盖在亮色 CG + 顶底立绘上全图四边 0 亮缝
    const seamDsl = [
      '[Background(image="60_g4_rhodesabyss_w", screenadapt="coverall")]',
      '[charslot(slot="l", name="char_002_amiya_1#3")]',
      '[charslot(slot="m", name="avg_003_kalts_1#2$1")]',
      '[charslot(slot="r", name="char_010_chen_1#1", focus="all")]',
      '[Image(image="49_i22", screenadapt="coverall")]',
      '[ImageTween(xScaleFrom=1.2, yScaleFrom=1.2, xScaleTo=1.2, yScaleTo=1.2, duration=0.1)]',
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0, block=true)]',
      '[Dialog]',
    ].join('\n');

    for (const vp of [
      { width: 1366, height: 768 },
      { width: 1536, height: 864 },
      { width: 1024, height: 820 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/?preset=interactive&instant=1');
      await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
      await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
      await page.evaluate(
        (dsl) => window.__ARK_LOCAL_HOST__?.playDsl(dsl, 'seam-check', { instant: true }),
        seamDsl,
      );
      await page.locator('#stage-host .ark-sp-hud-btn[data-icon="hide"]').click();
      await page.waitForTimeout(80);
      const restoreRect = await page.evaluate(() => {
        const host = document.getElementById('stage-host');
        const btn = host?.querySelector<HTMLElement>('.ark-sp-restore');
        if (!host || !btn) return null;
        const hr = host.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return {
          x: Math.floor(br.left - hr.left),
          y: Math.floor(br.top - hr.top),
          width: Math.ceil(br.width),
          height: Math.ceil(br.height),
        };
      });
      const stageBuf = await page.locator('#stage-host').screenshot({
        path: path.join(SNAPSHOT_DIR, `showcase-seam-${vp.width}x${vp.height}.png`),
      });
      const check = decodePngRgbMax(stageBuf, restoreRect);
      // 除右下“显示界面”按钮外，全画幅（含舞台与上下/左右黑边交界全部像素）必须纯黑零亮线！
      expect(check.maxAllRgb).toBeLessThanOrEqual(2);
      expect(check.maxBorderRgb).toBeLessThanOrEqual(2);
      expect(check.maxBottomEdgeRgb).toBeLessThanOrEqual(2);
    }

    // 1.5 非整数视口(1366×768)下验证 verticalbg 拼图接缝处零 <1px 黑线 + 顶栏跳过无边框 + 放大结束条 + 界面动效开关
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/?preset=interactive&instant=1');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    await page.evaluate(() => {
      const solidBg =
        'data:image/svg+xml;utf8,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="360"><rect width="1280" height="360" fill="#e6ecf5"/></svg>',
        );
      window.__ARK_LOCAL_HOST__?.playDsl(
        [
          '[VerticalBg(imagegroup="bg_rhodesroom/bg_rhodesroom", solidwidth="1280", solidheight="360/360", x=0, y=180, fadetime=0)]',
          '[name="测试"]结束态与拼图接缝验证。',
        ].join('\n'),
        'tile-seam-check',
        { instant: true },
      );
      const tiles = document.querySelectorAll<HTMLElement>('.ark-sp-large-bg-tile');
      for (const tile of tiles) {
        tile.style.backgroundImage = `url("${solidBg}")`;
      }
      // 隐藏 HUD 检查中间拼图接缝行（y=360px 逻辑坐标处）严禁出现黑缝
      const hideBtn = document.querySelector<HTMLButtonElement>(
        '#stage-host .ark-sp-hud-btn[data-icon="hide"]',
      );
      hideBtn?.click();
    });
    await page.waitForTimeout(80);
    const tileShot = await page.locator('#stage-host .ark-sp-frame').screenshot({
      path: path.join(SNAPSHOT_DIR, 'ui-polish-tile-seam-1366x768.png'),
    });
    const tilePng = decodePngRaw(tileShot);
    const midY = Math.floor(tilePng.height / 2);
    let minSeamLuma = 255;
    for (let y = Math.max(0, midY - 4); y <= Math.min(tilePng.height - 1, midY + 4); y += 1) {
      for (let x = Math.floor(tilePng.width * 0.2); x < Math.floor(tilePng.width * 0.8); x += 4) {
        const idx = y * tilePng.stride + x * tilePng.bpp;
        const r = tilePng.recon[idx] ?? 0;
        const g = tilePng.recon[idx + 1] ?? 0;
        const b = tilePng.recon[idx + 2] ?? 0;
        const luma = Math.min(r, g, b);
        if (luma < minSeamLuma) minSeamLuma = luma;
      }
    }
    // 亮灰底拼图接缝附近所有像素亮度必须保持高亮，彻底零黑缝！
    expect(minSeamLuma).toBeGreaterThan(200);

    // 恢复界面并校验：顶栏跳过无边框、推进到终态后底部结束条按钮 >= 40px、界面动效开关可用
    await page.locator('#stage-host .ark-sp-restore').click();
    const skipBorderWidth = await page
      .locator('#stage-host .ark-sp-skip')
      .evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(skipBorderWidth).toBe('0px');

    await page.locator('#stage-host .ark-sp-hit').click();
    await expect(page.locator('#stage-host .ark-sp-end')).toBeVisible();
    const endBtnBox = await page.locator('#stage-host .ark-sp-end-primary').boundingBox();
    expect(endBtnBox).not.toBeNull();
    if (endBtnBox !== null) {
      expect(endBtnBox.height).toBeGreaterThanOrEqual(40);
    }

    await page.locator('#stage-host .ark-sp-hud-btn[data-icon="setting"]').click();
    await expect(page.locator('#stage-host .ark-sp-settings')).toBeVisible();
    const motionRowOff = page
      .locator('#stage-host .ark-sp-set-row', { hasText: '界面动效' })
      .locator('button', { hasText: '关闭' });
    await motionRowOff.click();
    await expect(page.locator('#stage-host .ark-sp-skin')).toHaveAttribute(
      'data-ui-motion-off',
      '',
    );

    // 2. 非 instant 模式下验证 17-01 多行 Sticker 后续行逐字打字 + 开启自动播放跨行不卡停
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?preset=interactive');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    const stage = page.locator('#stage-host');

    const sticker17Snippet = [
      '[Background(image="60_g3_cvilizationtombstone", screenadapt="coverall")]',
      '[Blocker(a=0.4, r=0, g=0, b=0, fadetime=0, block=true)]',
      '[Sticker(id="st1", multi = true, text="诗句一", x=300, y=230, alignment="center", size=24, delay=0.04, width=700, block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n诗句二测试打字", block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n诗句三自动推进", block = true)]',
      '[Sticker(id="st1")]',
      '[name="终句验证"]自动播放完整跨越全部 Sticker。',
    ].join('\n');

    await page.evaluate((dsl) => {
      const ctrl = window.__ARK_LOCAL_HOST__?.playDsl(dsl, '17-01-sticker-autoplay', {
        instant: false,
      });
      return ctrl;
    }, sticker17Snippet);

    // 等第 1 行自然打字完
    await page.waitForFunction(
      () => window.__ARK_LOCAL_HOST__?.getLayoutMetrics().snapshot?.typing === false,
      undefined,
      { timeout: 5_000 },
    );

    // 手动点击进入第 2 行：立刻进入 typing=true 且绝不被同次点击误杀！
    await stage.locator('.ark-sp-hit').click();
    const afterClick = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(afterClick?.snapshot?.typing).toBe(true);

    // 切 3 档自动播放（最快档），开启 AUTO，验证自动播完第 2 行、第 3 行、清除贴纸并抵达最终对白！
    await page.evaluate(() => {
      const c = (
        window.__ARK_LOCAL_HOST__ as unknown as {
          getController(): {
            setPreferences(p: Record<string, unknown>): void;
            setAuto(on: boolean): void;
          };
        }
      ).getController();
      c.setPreferences({ autoSpeedLevel: 2 });
      c.setAuto(true);
    });

    await page.waitForFunction(
      () => window.__ARK_LOCAL_HOST__?.getLayoutMetrics().text === '自动播放完整跨越全部 Sticker。',
      undefined,
      { timeout: 10_000 },
    );
    const finalMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(finalMetrics?.stickers).toHaveLength(0);
    expect(jsErrors).toEqual([]);
  });
});
