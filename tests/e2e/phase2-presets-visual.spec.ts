import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots', 'phase2_presets');

async function advanceUntil(
  page: Page,
  predicate: (metrics: {
    text: string;
    stickers: Array<{ id: string; text: string }>;
    subtitle?: string;
  }) => boolean,
  maxClicks = 8,
  settleMs = 450,
): Promise<{ text: string; stickers: Array<{ id: string; text: string }> }> {
  const hit = page.locator('#stage-host .ark-sp-hit');
  for (let i = 0; i < maxClicks; i += 1) {
    const metrics = await page.evaluate(() => {
      const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
      const sub = document.querySelector<HTMLElement>('.ark-sp-subtitle');
      return {
        text: m?.text ?? '',
        stickers: (m?.stickers ?? []).map((s) => ({ id: s.id, text: s.text })),
        subtitle: sub && !sub.hidden ? (sub.textContent ?? '') : '',
      };
    });
    if (predicate(metrics)) {
      return metrics;
    }
    await hit.click();
    await page.waitForTimeout(settleMs);
  }
  const finalMetrics = await page.evaluate(() => {
    const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
    return {
      text: m?.text ?? '',
      stickers: (m?.stickers ?? []).map((s) => ({ id: s.id, text: s.text })),
    };
  });
  return finalMetrics;
}

test.describe('Phase 2 · 7 大语义预设族视觉验收与实机截图', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('Scene 11 (Story/Cinema 预设) + Scene 12 (Combat/React 预设) 逐拍视觉验证与截图留档', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const jsErrors: string[] = [];
    const server5xx: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?preset=showcase-presets-story-cinema');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);

    const frame = page.locator('#stage-host .ark-sp-frame');
    const hit = page.locator('#stage-host .ark-sp-hit');

    // Beat 1: 单人居中 + 地点报幕卡 + 默认 350ms 淡入
    await page.waitForTimeout(600);
    await hit.click(); // 补全首句打字机
    await page.waitForTimeout(250);
    const m1 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
    expect(m1?.text).toContain('开场单人居中');
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '01_solo_center_location.png') });

    // Beat 2: actor.lean_in + camera.blur_bg
    const m2 = await advanceUntil(page, (m) => m.text.includes('持续贴近'), 4, 400);
    expect(m2.text).toContain('持续贴近');
    await page.waitForTimeout(450);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '02_lean_in_blur_bg.png') });

    // Beat 3: actor.reset_pos + camera.blur_bg(on:false)
    const m3 = await advanceUntil(page, (m) => m.text.includes('平滑归位'), 4, 350);
    expect(m3.text).toContain('平滑归位');
    await page.waitForTimeout(350);

    // Beat 4: scene.flashback_in (白幕 + 灰度滤镜)
    const m4 = await advanceUntil(page, (m) => m.text.includes('白幕进入灰度回忆'), 4, 650);
    expect(m4.text).toContain('白幕进入灰度回忆');
    await page.waitForTimeout(800);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '03_flashback_grayscale.png') });

    // Beat 5 & 6: monologue.dim_open + 两行居中追打 Sticker
    const m6 = await advanceUntil(
      page,
      (m) =>
        m.stickers.length >= 1 &&
        (m.stickers[0]?.text ?? '').includes('长廊尽头的灯光早已熄灭') &&
        (m.stickers[0]?.text ?? '').includes('只有雨水顺着防爆玻璃缓慢滑落'),
      8,
      450,
    );
    expect(m6.stickers[0]?.text ?? '').toContain('长廊尽头的灯光早已熄灭');
    expect(m6.stickers[0]?.text ?? '').toContain('只有雨水顺着防爆玻璃缓慢滑落');
    // 补全第二行打字机
    await page.waitForTimeout(900);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '04_monologue_sticker_center.png') });

    // Beat 7: monologue.clear_text + 左对齐档案 Sticker
    const m7 = await advanceUntil(
      page,
      (m) => (m.stickers[0]?.text ?? '').includes('档案记录 #042'),
      5,
      400,
    );
    expect(m7.stickers[0]?.text ?? '').toContain('档案记录 #042');
    await page.waitForTimeout(1200);
    await frame.screenshot({
      path: path.join(SNAPSHOT_DIR, '05_monologue_sticker_left_archive.png'),
    });

    // Beat 8: monologue.dim_close 回归对白
    const m8 = await advanceUntil(page, (m) => m.text.includes('暗幕关闭回归对白'), 5, 500);
    expect(m8.text).toContain('暗幕关闭回归对白');
    expect(m8.stickers).toHaveLength(0);

    // Beat 9: scene.flashback_out + 暴雨 + 双人 0/2
    const m9 = await advanceUntil(page, (m) => m.text.includes('退出回忆'), 4, 650);
    expect(m9.text).toContain('退出回忆');
    await page.waitForTimeout(600);

    // Beat 10: camera.cinema_bars + zoom_in + bg_pan
    const m10 = await advanceUntil(page, (m) => m.text.includes('电影上下遮幅黑条'), 4, 450);
    expect(m10.text).toContain('电影上下遮幅黑条');
    await page.waitForTimeout(850);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '06_cinema_bars_zoom_rain.png') });

    // Beat 11: monologue.subtitle_card
    await advanceUntil(page, (m) => (m.subtitle ?? '').includes('居中字幕卡'), 5, 450);
    await page.waitForTimeout(900);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '07_subtitle_card.png') });

    // 切换到 Scene 12: 战斗与弹性反应预设
    await page.goto('/?preset=showcase-presets-combat-react');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    await page.waitForTimeout(650);
    await hit.click();
    await page.waitForTimeout(200);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '08_combat_slide_enter.png') });

    // Beat 2: actor.nod + actor.startle
    await advanceUntil(page, (m) => m.text.includes('瞬时点头与惊跳'), 4, 400);
    await page.waitForTimeout(550);

    // Beat 3: actor.lunge + impact.slash + actor.shiver（抓拍斩击特效瞬间）
    await hit.click();
    await hit.click();
    await page.waitForTimeout(160);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '09_combat_slash_impact.png') });
    await page.waitForTimeout(750);

    // Beat 4: impact.explosion
    const mExp = await advanceUntil(page, (m) => m.text.includes('重爆强闪冲击'), 4, 220);
    expect(mExp.text).toContain('重爆强闪冲击');
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '10_combat_explosion_impact.png') });
    await page.waitForTimeout(800);

    // Beat 5: impact.damage_red + audio.bgm_dip（抓拍红闪衰减瞬间）
    await hit.click();
    await page.waitForTimeout(70);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '11_combat_damage_red.png') });
    await page.waitForTimeout(750);

    // Beat 6: actor.slide_exit + audio.bgm_restore
    const mLast = await advanceUntil(page, (m) => m.text.includes('侧滑离场'), 4, 450);
    expect(mLast.text).toContain('侧滑离场');
    await page.waitForTimeout(600);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '12_combat_slide_exit.png') });

    // 验证全过程零遮罩残留、零 JS 报错、零 5xx
    const overlayOpacity = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.ark-sp-fade, .ark-sp-overlay');
      return el ? Number.parseFloat(getComputedStyle(el).opacity || '0') : 0;
    });
    expect(overlayOpacity).toBeLessThanOrEqual(0.05);
    expect(jsErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  });
});
