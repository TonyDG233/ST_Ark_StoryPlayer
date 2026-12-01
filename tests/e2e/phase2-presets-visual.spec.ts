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
  maxClicks = 10,
  settleMs = 550,
): Promise<{ text: string; stickers: Array<{ id: string; text: string }>; subtitle: string }> {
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
  return page.evaluate(() => {
    const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
    const sub = document.querySelector<HTMLElement>('.ark-sp-subtitle');
    return {
      text: m?.text ?? '',
      stickers: (m?.stickers ?? []).map((s) => ({ id: s.id, text: s.text })),
      subtitle: sub && !sub.hidden ? (sub.textContent ?? '') : '',
    };
  });
}

test.describe('Phase 2-B · 10 族 56 项语义预设（官剧中位数 + 真音画）视觉验收与实机截图', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('Scene 11–14 全 10 族预设音画加载零 404/5xx、关键态实拍截图与零残留', async ({ page }) => {
    test.setTimeout(120_000);
    const jsErrors: string[] = [];
    const assetFailures: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));
    page.on('response', (res) => {
      const url = res.url();
      if (res.status() >= 400 && (url.includes('/api/assets/') || url.includes('/api/presets/'))) {
        assetFailures.push(`${res.status()} ${url}`);
      }
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    const frame = page.locator('#stage-host .ark-sp-frame');
    const hit = page.locator('#stage-host .ark-sp-hit');

    // =========================================================================
    // Scene 11: 指南针铭牌 / 渐显渐隐 / 走位 / 表情气泡 / 黑影剪影 / 全息残影 / 回忆
    // =========================================================================
    await page.goto('/?preset=showcase-presets-scene-actor');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    await page.waitForTimeout(950);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '01_compass_location_banner.png') });

    // Beat 7: 头顶轻喜剧问号气泡（进入 Beat 6 后停稳，再点一次瞬间抓拍 950ms 内的头顶问号）
    const mLean = await advanceUntil(page, (m) => m.text.includes('归位 + 压迫贴近'), 16, 450);
    expect(mLean.text).toContain('归位 + 压迫贴近');
    await hit.click(); // 补全 Beat 6 打字机
    await page.waitForTimeout(120);
    await hit.click(); // 触发 Beat 7 (actor.emoji)
    await page.waitForTimeout(180);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '02_actor_emoji_question.png') });

    // Beat 8: 默认黑幕切场 + actor.silhouette 纯黑剪影（等待 2.0s+1.5s 黑幕切场完成）
    const mSil = await advanceUntil(page, (m) => m.text.includes('黑影剪影态'), 8, 900);
    expect(mSil.text).toContain('黑影剪影态');
    await page.waitForTimeout(1200);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '03_actor_silhouette.png') });

    // Beat 10: 黑影显容 + actor.hologram_ghost 半透明全息残影
    const mGhost = await advanceUntil(page, (m) => m.text.includes('半透明全息'), 8, 600);
    expect(mGhost.text).toContain('半透明全息');
    await page.waitForTimeout(1100);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '04_actor_hologram_ghost.png') });

    // =========================================================================
    // Scene 12: 日光光束 / 氛围染色 / 多行独白 / 暴雨冷蓝 / 45° 斜切幕 / 字幕卡
    // =========================================================================
    await page.goto('/?preset=showcase-presets-monologue-camera');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    await page.waitForTimeout(850);
    await hit.click();
    await page.waitForTimeout(250);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '05_env_light_ray.png') });

    // Beat 2: env.tint(warm_sepia)
    const mWarm = await advanceUntil(page, (m) => m.text.includes('暖阳怀旧氛围染色'), 4, 500);
    expect(mWarm.text).toContain('暖阳怀旧氛围染色');
    await page.waitForTimeout(950);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '06_env_tint_warm_sepia.png') });

    // Beat 3: env.tint(off) + monologue.dim_open 暗幕必须稳稳保持 0.66（绝不弹亮！）
    const mDim = await advanceUntil(
      page,
      (m) => (m.stickers[0]?.text ?? '').includes('暗幕多行居中独白'),
      6,
      550,
    );
    expect(mDim.stickers[0]?.text ?? '').toContain('暗幕多行居中独白');
    await page.waitForTimeout(1050);
    const dimOpacity = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.ark-sp-overlay');
      return el ? Number.parseFloat(getComputedStyle(el).opacity || '0') : 0;
    });
    expect(dimOpacity).toBeGreaterThanOrEqual(0.55);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '06b_monologue_dim_hold.png') });

    // Beat 8: 暴雨 + 宽屏黑条 + 寒夜冷蓝染色 + 推镜（穿越 3 拍多行独白 + 2.0s/1.5s 黑幕切场）
    const mStorm = await advanceUntil(page, (m) => m.text.includes('雨声渐轻'), 26, 700);
    expect(mStorm.text).toContain('雨声渐轻');
    await page.waitForTimeout(1000);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '07_storm_cold_blue_cinema.png') });

    // Beat 9: 45° 对峙斜切幕
    const mDiag = await advanceUntil(page, (m) => m.text.includes('45° 对峙斜切幕'), 6, 550);
    expect(mDiag.text).toContain('45° 对峙斜切幕');
    await page.waitForTimeout(900);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '08_curtain_diagonal.png') });

    // =========================================================================
    // Scene 13: 战斗打击 / 源石技艺 / 战火红幕 + 持续地震 / 速度线
    // =========================================================================
    await page.goto('/?preset=showcase-presets-combat-arts');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    await page.waitForTimeout(1100);

    // Beat 5: impact.arts 源石技艺施法爆发（抓拍瞬间）
    const mHit = await advanceUntil(page, (m) => m.text.includes('钝击碰撞'), 10, 450);
    expect(mHit.text).toContain('钝击碰撞');
    await hit.click();
    await hit.click();
    await page.waitForTimeout(120);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '09_impact_arts_burst.png') });

    // Beat 8: 战火红幕 + 持续地震 + 循环警报
    const mRumble = await advanceUntil(page, (m) => m.text.includes('战火红幕'), 10, 550);
    expect(mRumble.text).toContain('战火红幕');
    await page.waitForTimeout(950);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '10_env_red_alert_rumble.png') });

    // Beat 9: 速度线
    const mSpeed = await advanceUntil(page, (m) => m.text.includes('高速速度线'), 6, 450);
    expect(mSpeed.text).toContain('高速速度线');
    await page.waitForTimeout(600);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '11_camera_speedline.png') });

    // =========================================================================
    // Scene 14: 远程通讯画中画 / 200px 窄条特写 / 左右狭缝幕 / 精神冲击
    // =========================================================================
    await page.goto('/?preset=showcase-presets-comm-state');
    await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
    await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);
    await page.waitForTimeout(1600);

    // Beat 2: comm.call_open 远程通讯画中画
    const mComm = await advanceUntil(page, (m) => m.text.includes('接通远程通讯画中画'), 6, 650);
    expect(mComm.text).toContain('接通远程通讯画中画');
    await page.waitForTimeout(950);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '12_comm_call_open_pip.png') });

    // Beat 5: state.cutin_show 200px 窄条特写
    const mCutin = await advanceUntil(page, (m) => m.text.includes('200px 窄条特写'), 10, 550);
    expect(mCutin.text).toContain('200px 窄条特写');
    await page.waitForTimeout(700);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '13_state_cutin_200px.png') });

    // Beat 6: camera.curtain_side 左右狭缝幕
    const mSide = await advanceUntil(page, (m) => m.text.includes('左右狭缝压迫幕'), 6, 550);
    expect(mSide.text).toContain('左右狭缝压迫幕');
    await page.waitForTimeout(900);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '14_camera_curtain_side.png') });

    // Beat 7: state.mind_shock 反色精神冲击
    const mShock = await advanceUntil(page, (m) => m.text.includes('反色滤镜'), 6, 550);
    expect(mShock.text).toContain('反色滤镜');
    await page.waitForTimeout(800);
    await frame.screenshot({ path: path.join(SNAPSHOT_DIR, '15_state_mind_shock_inverse.png') });

    expect(jsErrors).toEqual([]);
    expect(assetFailures).toEqual([]);
  });
});
