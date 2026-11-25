import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

test.describe('阶段④ Batch 4.3：长尾演出特效与多章真实剧本回归', () => {
  test.beforeAll(() => {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
  });

  test('Focusout 景深模糊、CharacterCutin、Interlude、CgItem、AnimText、Theater 与 6 章真实剧本零报错回归', async ({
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
    const stage = page.locator('#stage-host');

    // 1. Focusout(bg 景深模糊) + CharacterCutin(特写切入条)
    const focusCutinDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[charslot(slot="m",name="avg_003_kalts_1",focus="m")]',
      '[focusout(type="bg",from=0,to=0.65,duration=0.3)]',
      '[CharacterCutin(widgetID="1",name="char_002_amiya_1#3",offsetx=-360,width=210,fadetime=0.3)]',
      '[name="凯尔希"]背景已施加景深高斯模糊，立绘与左侧 CharacterCutin 特写切入条保持锐利清晰。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.3-focus-cutin', { instant: true });
    }, focusCutinDsl);

    const m1 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m1.bgFilter).toContain('blur(');
    expect(m1.spriteFilter).toBe('none');
    expect(m1.cutinCount).toBe(1);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-3-focusout-cutin.png') });

    // 2. Interlude 过场画中画 + CgItem + AnimText + Theater 模式隐藏顶栏校验
    const interludeDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[interlude(channel=1,size="280,500",offset="-340,0",name="char_010_chen_1#1",duration=0)]',
      '[cgitem(image="cgitem_44_i18",layer=1,pfrom="180,0",pto="180,0",aduration=0)]',
      '[animtext(id="at1",pos="-520,210")]罗德岛舰桥 · 实时战术回放',
      '[Theater(mode=true)]',
      '[name="陈"]Interlude 竖条画中画、CgItem 前景物件、AnimText 铭文与 Theater 隐藏顶栏联合验证。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.3-interlude-cgitem', {
        instant: true,
      });
    }, interludeDsl);

    const m2 = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(m2.interludeCount).toBe(1);
    expect(m2.cgItemCount).toBe(1);
    expect(m2.animTexts[0]).toContain('罗德岛舰桥');
    expect(m2.theaterMode).toBe(true);
    await expect(stage.locator('.ark-sp-hud')).toBeHidden();
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-3-interlude-cgitem.png') });

    expect(consoleErrors).toEqual([]);

    // 3. 六章跨时期高复杂度真实剧本端到端回归（加载 → 推进 → 跳过终态）
    const regressionChapters = [
      'obt/level_main_17-17_end.txt',
      'activities/level_act38side_09_end.txt',
      'activities/level_act29side_st03.txt',
      'activities/level_act53side_st03.txt',
      'activities/level_act33side_08_end.txt',
      'obt/story_blemsh_1_1.txt',
    ];
    for (const relPath of regressionChapters) {
      const diag = await page.evaluate(async (p) => {
        return await window.__ARK_LOCAL_HOST__!.loadStory(p, { instant: true, maxOps: 120 });
      }, relPath);
      expect(diag.applied).toBeGreaterThan(0);
      if (relPath === 'obt/level_main_17-17_end.txt') {
        await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-3-regression-main17.png') });
      }
    }

    const non404Errors = consoleErrors.filter((m) => !m.includes('status of 404 (Not Found)'));
    expect(non404Errors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  });
});
