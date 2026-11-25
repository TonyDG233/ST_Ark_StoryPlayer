import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

test.describe('阶段④ Batch 4.1：高频动效补间、相机滤镜与 WebAudio 真实音频引擎', () => {
  test.beforeAll(() => {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
  });

  test('立绘/背景/CG 补间、CameraEffect 相机隔离与 WebAudio intro→loop/声道并发/设置联动', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedLocalResponses: string[] = [];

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
        failedLocalResponses.push(`${resp.status()} ${resp.url()}`);
      }
    });

    // 1. 验证本地 BGM（intro + loop）与 SFX（$变量展开）代理均返回 200 真实 WAV
    const introResp = await request.get('/api/assets/bgm/$darkness01_intro');
    expect(introResp.status()).toBe(200);
    expect(introResp.headers()['x-ark-audio-resolved']).toBe('darkness01');

    const loopResp = await request.get('/api/assets/bgm/$darkness01_loop');
    expect(loopResp.status()).toBe(200);
    expect(loopResp.headers()['x-ark-audio-resolved']).toBe('darkness01');

    const sfxResp = await request.get('/api/assets/sfx/$d_gen_walk_n');
    expect(sfxResp.status()).toBe(200);

    await page.goto('/?preset=solo&instant=1');
    await page.evaluate(async () => {
      await window.__ARK_LOCAL_HOST__?.ready;
    });

    const stage = page.locator('#stage-host');

    // 2. 场景一：BackgroundTween + ImageTween + charslot posto + CharacterAction 动作终态
    const motionDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[BackgroundTween(xFrom=0,xTo=48,xScaleFrom=1,xScaleTo=1.12,yScaleFrom=1,yScaleTo=1.12,duration=0.4)]',
      '[charslot(slot="l",name="char_002_amiya_1#3",posfrom="-140,0",posto="-60,0",duration=0.4)]',
      '[charslot(slot="r",name="avg_003_kalts_1#2$1",posfrom="140,0",posto="60,0",duration=0.4,focus="l")]',
      '[CharacterAction(name="left",type="jump",power=18,times=2,fadetime=0.3)]',
      '[name="阿米娅"]立绘 posfrom→posto、CharacterAction 与 BackgroundTween 补间终态验证。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.1-motion', { instant: true });
    }, motionDsl);

    const motionMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(motionMetrics.bgTransform).toContain('translate3d(48px');
    expect(motionMetrics.bgTransform).toContain('scale(1.12, 1.12)');
    expect(motionMetrics.slots.find((s) => s.slot === 0)?.centerX).toBeCloseTo(380, 1);
    expect(motionMetrics.slots.find((s) => s.slot === 2)?.centerX).toBeCloseTo(900, 1);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-1-motion-tween.png') });

    // 3. 场景二：CameraEffect(Grayscale, keep=true) 仅作用于 .ark-sp-camera，不污染 .ark-sp-skin HUD
    const effectDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[charslot(slot="m",name="avg_003_kalts_1",focus="m")]',
      '[CameraEffect(effect="Grayscale",amount=1,keep=true,fadetime=0.2)]',
      '[name="凯尔希"]CameraEffect 灰度滤镜仅作用于场景相机层，顶部图标与字幕保持原色。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.1-effect', { instant: true });
    }, effectDsl);

    const effectMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(effectMetrics.cameraFilter).toContain('grayscale(1)');
    expect(effectMetrics.skinFilter).toBe('none');
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-1-camera-effect.png') });

    // 4. 场景三：WebAudio intro+loop 无缝 BGM + 多声道并发 SFX + 设置抽屉调音/静音实时联动
    const audioDsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[PlayMusic(intro="$darkness01_intro",key="$darkness01_loop",volume=0.6,crossfade=0.3)]',
      '[PlaySound(key="$d_gen_walk_n",channel="ch_walk",volume=0.8,loop=true)]',
      '[PlaySound(key="$d_gen_dooropen",channel="ch_door",volume=0.7,loop=true)]',
      '[PlaySound(key="$d_gen_explo_n",channel="ch_fx",volume=0.5,loop=true)]',
      '[MusicVolume(volume=0.45,fadetime=0.2)]',
      '[charslot(slot="m",name="char_002_amiya_1#3",focus="m")]',
      '[name="阿米娅"]WebAudio 样本级 intro→loop 与三声道并发混音已就绪，打开设置抽屉核验实时音量联动。',
    ].join('\n');

    await page.evaluate(async (dsl) => {
      await window.__ARK_LOCAL_HOST__!.playDsl(dsl, 'batch4.1-audio', { instant: true });
    }, audioDsl);

    await page.waitForTimeout(300);
    const audioMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(audioMetrics.audio?.bgm).toBe('$darkness01_loop');
    expect(audioMetrics.audio?.introUrl).toContain('/api/assets/bgm/');
    expect(audioMetrics.audio?.loopUrl).toContain('/api/assets/bgm/');
    expect(audioMetrics.audio?.scriptBgmVolume).toBeCloseTo(0.45, 2);
    expect(audioMetrics.audio?.sfxChannels.length).toBeGreaterThanOrEqual(3);

    // 打开设置抽屉切换静音并校验 masterBgm 立刻归零，再恢复
    await stage.locator('.ark-sp-hud-btn[data-icon="setting"]').click();
    await expect(stage.locator('.ark-sp-settings')).toBeVisible();
    await stage.locator('.ark-sp-settings button', { hasText: '静音' }).click();
    const mutedMetrics = await page.evaluate(() => window.__ARK_LOCAL_HOST__!.getLayoutMetrics());
    expect(mutedMetrics.audio?.masterBgm).toBe(0);
    expect(mutedMetrics.audio?.muted).toBe(true);
    await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage4-1-audio-active.png') });
    await stage.locator('.ark-sp-settings button', { hasText: '声音开' }).click();
    await stage.locator('.ark-sp-settings .ark-sp-drawer-close').click();

    // 本地资产场景（步骤 1~4）必须零 console.error（零 404）
    expect(consoleErrors).toEqual([]);

    // 5. 三份真实高复杂度剧本零报错加载验证（允许 online-only BGM 返回 404 并优雅降级）
    for (const relPath of [
      'obt/story_blemsh_1_1.txt',
      'activities/level_act38side_09_end.txt',
      'activities/level_act14side_st03.txt',
    ]) {
      const diag = await page.evaluate(async (p) => {
        return await window.__ARK_LOCAL_HOST__!.loadStory(p, { instant: true, maxOps: 80 });
      }, relPath);
      expect(diag.applied).toBeGreaterThan(0);
    }

    const non404ConsoleErrors = consoleErrors.filter(
      (msg) => !msg.includes('status of 404 (Not Found)'),
    );
    expect(non404ConsoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedLocalResponses).toEqual([]);
  });
});
