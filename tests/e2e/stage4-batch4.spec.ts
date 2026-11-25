import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

test.describe('阶段④ Batch 4.4：Canvas 2D 程序化粒子与屏幕特效引擎', () => {
  test.beforeAll(() => {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
  });

  test('bgeffect 氛围粒子、effect 打击/斩击、分层不遮挡 UI、清除机制与真实章节实拍', async ({
    page,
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

    await page.goto('/?preset=solo&instant=1');
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__?.ready;
    });

    // 1. 背景氛围粒子：暴雨 + 余烬火星（位于背景之上、立绘之下/之上分层）
    const weatherDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[bgeffect(name="$eb_rain",layer=1)]',
      '[bgeffect(name="$eb_burn",layer=2)]',
      '[charslot(slot="m",name="char_002_amiya_1#3",focus="m")]',
      '[name="阿米娅"]Canvas 2D 程序化暴雨与燃烧余烬粒子已启用，顶栏与对白层保持完全清晰。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.4-weather', { instant: true });
    }, weatherDsl);

    const m1 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m1.effects?.activeBgEffects).toEqual(['$eb_rain', '$eb_burn']);
    expect(m1.effects?.bgHasDrawn).toBe(true);
    expect(m1.effects?.fgHasDrawn).toBe(true);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-4-effects-weather.png') });

    // 2. 战斗瞬时打击与斩击特效：暴风雪背景 + 猩红刀光 + 爆裂星芒火花 + 雷电
    const combatDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[bgeffect(name="$eb_blizzard",layer=1)]',
      '[charslot(slot="l",name="char_002_amiya_1#3")]',
      '[charslot(slot="r",name="char_010_chen_1#1",focus="r")]',
      '[Effect(name="$e_bladeline_red",x=0,y=40,roz=-18,layer=2)]',
      '[Effect(name="$e_spark_01_large",x=80,y=60,layer=2)]',
      '[Effect(name="$e_magic_lightning_01",x=-220,y=0,layer=2)]',
      '[name="陈"]暴风雪背景叠加猩红刀光、大号星芒火花与源石雷电，全部零依赖 Canvas 2D 绘制。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.4-combat', { instant: true });
    }, combatDsl);

    const m2 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m2.effects?.activeBgEffects).toEqual(['$eb_blizzard']);
    expect(m2.effects?.activeOneshotEffects).toEqual([
      '$e_bladeline_red',
      '$e_spark_01_large',
      '$e_magic_lightning_01',
    ]);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-4-effects-combat.png') });

    // 3. 信号干扰 + 速度线 + 清场验证
    const glitchDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[bgeffect(name="$eb_signalInterference",layer=2)]',
      '[bgeffect(name="$eb_speedline",layer=1)]',
      '[charslot(slot="m",name="avg_003_kalts_1",focus="m")]',
      '[name="凯尔希"]信号干扰扫描线与放射状速度线并发验证。',
      '[bgeffect]',
      '[name="凯尔希"]空 [bgeffect] 后所有背景持续粒子应彻底清除。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.4-glitch', { instant: true });
    }, glitchDsl);

    const m3 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m3.effects?.activeBgEffects).toEqual(['$eb_signalInterference', '$eb_speedline']);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-4-effects-glitch.png') });

    await page.locator('#stage-host .ark-sp-hit').click();
    const m3Cleared = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m3Cleared.effects?.activeBgEffects).toEqual([]);

    expect(consoleErrors).toEqual([]);

    // 4. 三份高频特效真实章节回归（含雨、雷电、刀光、火花、黑烟、火焰）
    for (const relPath of [
      'obt/level_main_14-10_beg.txt',
      'activities/level_act44side_07_end.txt',
      'activities/level_act41side_08_beg.txt',
    ]) {
      const diag = await page.evaluate(async (p) => {
        return await window.__ARK_LOCAL_HOST__!.loadStory(p, { instant: true, maxOps: 120 });
      }, relPath);
      expect(diag.applied).toBeGreaterThan(0);
    }

    const non404Errors = consoleErrors.filter((m) => !m.includes('status of 404 (Not Found)'));
    expect(non404Errors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  });
});
