import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');
const REF_FRAMES_DIR = path.join(SNAPSHOT_DIR, 'motion_ref_frames');
const COMPARE_OUT = path.join(SNAPSHOT_DIR, 'location_banner_compare.png');

test.describe('原版地点/时间跳转动效（LocationBanner）1:1 复刻与真源视频并排对比', () => {
  test('复刻左下角三层菱形渐隐细线地点卡，截取入场/稳态/错峰退场三帧并与真源视频拼图落盘', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    await mkdir(SNAPSHOT_DIR, { recursive: true });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?preset=dual');
    await page.evaluate(
      () =>
        (window as unknown as { __ARK_LOCAL_HOST__: { ready: Promise<void> } }).__ARK_LOCAL_HOST__
          .ready,
    );

    // 隐藏外围开发顶条，让 1280×720 舞台满屏无边框呈现以便 1:1 构图比对
    await page.addStyleTag({
      content: `
        body { margin: 0 !important; background: #000 !important; overflow: hidden !important; }
        .host-bar, #host-toolbar, header.toolbar, aside, .side-panel, #host-side { display: none !important; }
        #host-main, #stage-host { position: fixed !important; inset: 0 !important; width: 1280px !important; height: 720px !important; padding: 0 !important; margin: 0 !important; }
      `,
    });

    // 加载干净背景 + 地点卡（使用与参考视频一致的“卡西米尔监正会总部 / 1101年11月”便于目视比对）
    const dsl = [
      '[Background(image="bg_rhodesroom",screenadapt="coverall")]',
      '[Header(title="卡西米尔监正会总部", subtitle="1101年11月")]',
      '[name="凯尔希"]地点卡退场尾段结束后，首句台词无缝衔接出现。',
    ].join('\n');

    await page.evaluate(async (text) => {
      const host = (
        window as unknown as {
          __ARK_LOCAL_HOST__: {
            playDsl: (
              dslText: string,
              label: string,
              opts?: { instant?: boolean },
            ) => Promise<void>;
            getController: () => {
              renderer: {
                getLocationBanner: () => {
                  seekForTest: (ms: number) => void;
                  isActive: () => boolean;
                };
              };
            };
          };
        }
      ).__ARK_LOCAL_HOST__;
      // 非阻塞触发播放，立刻冻结到入场中帧
      void host.playDsl(text, 'LocationBanner 验收', { instant: false });
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const ctrl = host.getController();
        if (ctrl?.renderer?.getLocationBanner?.().isActive()) {
          ctrl.renderer.getLocationBanner().seekForTest(42);
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    }, dsl);

    const stage = page.locator('#stage-host .ark-sp-stage');
    const banner = page.locator('#stage-host .ark-sp-loc-banner');
    await expect(banner).toBeVisible();

    // 1. 截取入场中（42ms：中菱与文字快速浮现，外菱形滞后微扩 + 细线向右展开）
    const enterPng = await stage.screenshot();

    // 2. 截取稳态（600ms：左下角全亮，校验坐标锚点 x≈54px / y≈555px 与无硬框）
    const steadyGeom = await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __ARK_LOCAL_HOST__: {
            getController: () => {
              renderer: {
                root: HTMLElement;
                getLocationBanner: () => { seekForTest: (ms: number) => void };
              };
            };
          };
        }
      ).__ARK_LOCAL_HOST__.getController();
      ctrl.renderer.getLocationBanner().seekForTest(600);
      const stageRect = ctrl.renderer.root.getBoundingClientRect();
      const bannerEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-banner');
      const outerEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-diamond-outer');
      const titleEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-title');
      const subEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-subtitle');
      const lineEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-line');
      const bRect = bannerEl?.getBoundingClientRect();
      const oRect = outerEl?.getBoundingClientRect();
      const lRect = lineEl?.getBoundingClientRect();
      const tRect = titleEl?.getBoundingClientRect();
      const sRect = subEl?.getBoundingClientRect();
      return {
        scale: stageRect.width / 1280,
        outerLeftX: oRect ? (oRect.left - stageRect.left) / (stageRect.width / 1280) : -1,
        emblemCenterY: oRect
          ? (oRect.top + oRect.height / 2 - stageRect.top) / (stageRect.height / 720)
          : -1,
        bannerBg: bannerEl ? getComputedStyle(bannerEl).backgroundColor : '',
        lineWidth: lRect ? lRect.width / (stageRect.width / 1280) : 0,
        maxTextWidth:
          tRect && sRect ? Math.max(tRect.width, sRect.width) / (stageRect.width / 1280) : 0,
        hasBanner: Boolean(bRect),
      };
    });
    expect(steadyGeom.hasBanner).toBe(true);
    expect(steadyGeom.outerLeftX).toBeGreaterThanOrEqual(46);
    expect(steadyGeom.outerLeftX).toBeLessThanOrEqual(62);
    expect(steadyGeom.emblemCenterY).toBeGreaterThanOrEqual(545);
    expect(steadyGeom.emblemCenterY).toBeLessThanOrEqual(565);
    expect(steadyGeom.bannerBg).toBe('rgba(0, 0, 0, 0)');
    expect(steadyGeom.lineWidth).toBeGreaterThanOrEqual(steadyGeom.maxTextWidth + 32);

    const steadyPng = await stage.screenshot();

    // 3. 截取错峰退场（3920ms：菱形徽标与细线几近归零，双行文字仍在柔和拖尾）
    const exitOpacity = await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __ARK_LOCAL_HOST__: {
            getController: () => {
              renderer: {
                root: HTMLElement;
                getLocationBanner: () => { seekForTest: (ms: number) => void };
              };
            };
          };
        }
      ).__ARK_LOCAL_HOST__.getController();
      ctrl.renderer.getLocationBanner().seekForTest(3920);
      const outer = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-diamond-outer');
      const title = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-title');
      return {
        outer: Number(outer?.style.opacity ?? '1'),
        title: Number(title?.style.opacity ?? '0'),
      };
    });
    expect(exitOpacity.outer).toBeLessThan(0.15);
    expect(exitOpacity.title).toBeGreaterThan(0.4);

    const exitPng = await stage.screenshot();

    // 4. 验证切场（clear）零残留
    await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __ARK_LOCAL_HOST__: {
            getController: () => {
              renderer: { getLocationBanner: () => { clear: () => void } };
            };
          };
        }
      ).__ARK_LOCAL_HOST__.getController();
      ctrl.renderer.getLocationBanner().clear();
    });
    await expect(banner).toBeHidden();

    // 5. 若本地存在真源参考帧，拼接 2×3 并排对比图落盘至 reference/e2e_snapshots/location_banner_compare.png
    const readOptionalB64 = async (filePath: string): Promise<string | null> => {
      try {
        const buf = await readFile(filePath);
        return `data:image/png;base64,${buf.toString('base64')}`;
      } catch {
        return null;
      }
    };

    const refEnter = await readOptionalB64(path.join(REF_FRAMES_DIR, 'ref_enter.png'));
    const refSteady = await readOptionalB64(path.join(REF_FRAMES_DIR, 'ref_steady.png'));
    const refExit = await readOptionalB64(path.join(REF_FRAMES_DIR, 'ref_exit.png'));

    const rows = [
      {
        labelLeft: '真源视频 · 入场中 (~02.433s)',
        labelRight: '1:1 复刻 · 入场中 (42ms · 外菱形滞后微扩 + 细线右展)',
        left: refEnter,
        right: `data:image/png;base64,${enterPng.toString('base64')}`,
      },
      {
        labelLeft: '真源视频 · 稳定停留 (~02.600s)',
        labelRight: '1:1 复刻 · 稳态 (600ms · 左下角 x=54/y=555 无硬框)',
        left: refSteady,
        right: `data:image/png;base64,${steadyPng.toString('base64')}`,
      },
      {
        labelLeft: '真源视频 · 错峰退场 (~06.333s)',
        labelRight: '1:1 复刻 · 错峰退场 (3920ms · 菱形先消 / 文字拖尾)',
        left: refExit,
        right: `data:image/png;base64,${exitPng.toString('base64')}`,
      },
    ];

    const composedB64 = await page.evaluate(async (items) => {
      const colW = 640;
      const rowH = 360;
      const headH = 32;
      const gap = 14;
      const pad = 16;
      const totalW = pad * 2 + colW * 2 + gap;
      const totalH = pad * 2 + items.length * (headH + rowH) + (items.length - 1) * gap;

      const canvas = document.createElement('canvas');
      canvas.width = totalW;
      canvas.height = totalH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = '#0e1014';
      ctx.fillRect(0, 0, totalW, totalH);

      const loadImg = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (!item) continue;
        const y0 = pad + i * (headH + rowH + gap);
        const xLeft = pad;
        const xRight = pad + colW + gap;

        ctx.fillStyle = '#181b22';
        ctx.fillRect(xLeft, y0, colW, headH);
        ctx.fillRect(xRight, y0, colW, headH);
        ctx.fillStyle = '#ffcf28';
        ctx.font = '600 15px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.labelLeft, xLeft + 12, y0 + headH / 2);
        ctx.fillText(item.labelRight, xRight + 12, y0 + headH / 2);

        if (item.left) {
          const leftImg = await loadImg(item.left);
          ctx.drawImage(leftImg, xLeft, y0 + headH, colW, rowH);
        } else {
          ctx.fillStyle = '#14161c';
          ctx.fillRect(xLeft, y0 + headH, colW, rowH);
          ctx.fillStyle = '#8b92a2';
          ctx.fillText('（未找到本地参考视频帧）', xLeft + 24, y0 + headH + rowH / 2);
        }

        const rightImg = await loadImg(item.right);
        ctx.drawImage(rightImg, xRight, y0 + headH, colW, rowH);
      }

      return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/u, '');
    }, rows);

    expect(composedB64).not.toBeNull();
    if (composedB64 !== null) {
      await writeFile(COMPARE_OUT, Buffer.from(composedB64, 'base64'));
    }
    expect(jsErrors).toEqual([]);
  });
});
