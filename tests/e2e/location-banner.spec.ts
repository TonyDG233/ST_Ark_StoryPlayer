import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');
const REF_FRAMES_DIR = path.join(SNAPSHOT_DIR, 'motion_ref_frames');
const COMPARE_OUT = path.join(SNAPSHOT_DIR, 'location_banner_compare.png');

interface TimelineSample {
  readonly ms: number;
  readonly refFile: string;
  readonly labelLeft: string;
  readonly labelRight: string;
}

const TIMELINE_SAMPLES: readonly TimelineSample[] = [
  {
    ms: 85,
    refFile: 'ref_f1_085ms.png',
    labelLeft: '真源 02.467s · 入场初现（中心小点 + 灰菱 + 波纹起扩）',
    labelRight: '复刻 85ms · 入场初现（中心白菱 + 银灰实心菱 + 波纹起扩）',
  },
  {
    ms: 180,
    refFile: 'ref_f2_180ms.png',
    labelLeft: '真源 02.560s · 中心白菱放大 + 宽边波纹高亮外扩',
    labelRight: '复刻 180ms · 中心白菱放大 + 宽边波纹高亮外扩',
  },
  {
    ms: 320,
    refFile: 'ref_f3_320ms.png',
    labelLeft: '真源 02.700s · 中心 2×2 四格菱形风车旋转',
    labelRight: '复刻 320ms · 中心 2×2 四格菱形风车旋转',
  },
  {
    ms: 480,
    refFile: 'ref_f4_480ms.png',
    labelLeft: '真源 02.860s · 四格风车收束过渡 + 宽边波纹外扩',
    labelRight: '复刻 480ms · 四格风车向指针过渡 + 宽边波纹外扩',
  },
  {
    ms: 680,
    refFile: 'ref_f5_680ms.png',
    labelLeft: '真源 03.060s · 垂直罗盘指针定型 + 波纹大幅扩散',
    labelRight: '复刻 680ms · 垂直罗盘指针定型 + 波纹大幅扩散',
  },
  {
    ms: 1420,
    refFile: 'ref_f6_1420ms.png',
    labelLeft: '真源 03.800s · 稳态全亮（波纹远距柔和渐隐）',
    labelRight: '复刻 1420ms · 稳态全亮（波纹远距柔和渐隐）',
  },
  {
    ms: 3860,
    refFile: 'ref_f7_3780ms.png',
    labelLeft: '真源 06.160s · 错峰退场初段（菱形与文字淡化）',
    labelRight: '复刻 3860ms · 错峰退场初段（菱形加速衰减）',
  },
  {
    ms: 4040,
    refFile: 'ref_f8_4040ms.png',
    labelLeft: '真源 06.420s · 错峰退场尾段（菱形先消 / 文字拖尾）',
    labelRight: '复刻 4040ms · 错峰退场尾段（菱形先消 / 文字拖尾）',
  },
];

test.describe('原版地点/时间跳转动效（LocationBanner）1:1 复刻与多帧真源并排对比', () => {
  test('复刻宽边扩散菱形波纹、银灰实心菱形与中心三段微动效，生成 8 帧特写 + 全屏稳态并排对比图', async ({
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

    // 隐藏外围开发顶条，并铺设与卡西米尔参考视频一致的中灰地板亮度底色，便于像素级同亮度比对灰菱与半透波纹
    await page.addStyleTag({
      content: `
        body { margin: 0 !important; background: #000 !important; overflow: hidden !important; }
        .host-bar, #host-toolbar, header.toolbar, aside, .side-panel, #host-side { display: none !important; }
        #host-main, #stage-host { position: fixed !important; inset: 0 !important; width: 1280px !important; height: 720px !important; padding: 0 !important; margin: 0 !important; }
        #stage-host .ark-sp-bg-a, #stage-host .ark-sp-bg-b {
          background: linear-gradient(180deg, #5d6166 0%, #7d8186 52%, #75797e 100%) !important;
        }
        #stage-host .ark-sp-bg-a img, #stage-host .ark-sp-bg-b img { opacity: 0 !important; }
      `,
    });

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
      void host.playDsl(text, 'LocationBanner 多帧验收', { instant: false });
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const ctrl = host.getController();
        if (ctrl?.renderer?.getLocationBanner?.().isActive()) {
          ctrl.renderer.getLocationBanner().seekForTest(85);
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    }, dsl);

    const stage = page.locator('#stage-host .ark-sp-stage');
    const banner = page.locator('#stage-host .ark-sp-loc-banner');
    await expect(banner).toBeVisible();

    const seekTo = async (ms: number): Promise<void> => {
      await page.evaluate((targetMs) => {
        const ctrl = (
          window as unknown as {
            __ARK_LOCAL_HOST__: {
              getController: () => {
                renderer: {
                  getLocationBanner: () => { seekForTest: (m: number) => void };
                };
              };
            };
          }
        ).__ARK_LOCAL_HOST__.getController();
        ctrl.renderer.getLocationBanner().seekForTest(targetMs);
      }, ms);
    };

    // 校验 680ms 稳态几何、颜色与各层结构
    await seekTo(680);
    const steadyGeom = await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __ARK_LOCAL_HOST__: {
            getController: () => {
              renderer: { root: HTMLElement };
            };
          };
        }
      ).__ARK_LOCAL_HOST__.getController();
      const stageRect = ctrl.renderer.root.getBoundingClientRect();
      const bannerEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-banner');
      const outerEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-diamond-outer');
      const midEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-diamond-mid');
      const rippleEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-ripple');
      const needleEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-core-needle');
      const titleEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-title');
      const subEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-subtitle');
      const lineEl = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-line');
      const oRect = outerEl?.getBoundingClientRect();
      const lRect = lineEl?.getBoundingClientRect();
      const tRect = titleEl?.getBoundingClientRect();
      const sRect = subEl?.getBoundingClientRect();
      return {
        outerLeftX: oRect ? (oRect.left - stageRect.left) / (stageRect.width / 1280) : -1,
        emblemCenterY: oRect
          ? (oRect.top + oRect.height / 2 - stageRect.top) / (stageRect.height / 720)
          : -1,
        bannerBg: bannerEl ? getComputedStyle(bannerEl).backgroundColor : '',
        midBg: midEl ? getComputedStyle(midEl).backgroundImage : '',
        rippleOpacity: Number(rippleEl?.style.opacity ?? '0'),
        needleOpacity: Number(needleEl?.style.opacity ?? '0'),
        titleWeight: titleEl ? getComputedStyle(titleEl).fontWeight : '',
        lineWidth: lRect ? lRect.width / (stageRect.width / 1280) : 0,
        maxTextWidth:
          tRect && sRect ? Math.max(tRect.width, sRect.width) / (stageRect.width / 1280) : 0,
      };
    });
    expect(steadyGeom.outerLeftX).toBeGreaterThanOrEqual(46);
    expect(steadyGeom.outerLeftX).toBeLessThanOrEqual(64);
    expect(steadyGeom.emblemCenterY).toBeGreaterThanOrEqual(545);
    expect(steadyGeom.emblemCenterY).toBeLessThanOrEqual(565);
    expect(steadyGeom.bannerBg).toBe('rgba(0, 0, 0, 0)');
    expect(steadyGeom.midBg).toContain('160');
    expect(steadyGeom.rippleOpacity).toBeGreaterThan(0.3);
    expect(steadyGeom.needleOpacity).toBe(1);
    expect(Number(steadyGeom.titleWeight)).toBeGreaterThanOrEqual(700);
    expect(steadyGeom.lineWidth).toBeGreaterThanOrEqual(steadyGeom.maxTextWidth + 32);

    const fullSteadyPng = await stage.screenshot();

    // 逐帧截取 8 个关键时间点的左下角特写（572×242，与 1164×650 视频的 520×220 裁切同比例）
    const capturedCloseups: {
      readonly sample: TimelineSample;
      readonly rightB64: string;
    }[] = [];

    for (const sample of TIMELINE_SAMPLES) {
      await seekTo(sample.ms);
      const buf = await page.screenshot({
        clip: { x: 0, y: 458, width: 572, height: 242 },
      });
      capturedCloseups.push({
        sample,
        rightB64: `data:image/png;base64,${buf.toString('base64')}`,
      });
    }

    // 校验 4040ms 错峰退场（菱形已归零、文字仍拖尾）
    const exitOpacity = await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __ARK_LOCAL_HOST__: {
            getController: () => { renderer: { root: HTMLElement } };
          };
        }
      ).__ARK_LOCAL_HOST__.getController();
      const outer = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-diamond-outer');
      const title = ctrl.renderer.root.querySelector<HTMLElement>('.ark-sp-loc-title');
      return {
        outer: Number(outer?.style.opacity ?? '1'),
        title: Number(title?.style.opacity ?? '0'),
      };
    });
    expect(exitOpacity.outer).toBeLessThan(0.05);
    expect(exitOpacity.title).toBeGreaterThan(0.25);

    // 校验切场（clear）零残留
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

    // 拼接 8 帧左下角特写并排对比 + 第 9 行全屏稳态概览
    const readOptionalB64 = async (filePath: string): Promise<string | null> => {
      try {
        const buf = await readFile(filePath);
        return `data:image/png;base64,${buf.toString('base64')}`;
      } catch {
        return null;
      }
    };

    const closeupRows = await Promise.all(
      capturedCloseups.map(async ({ sample, rightB64 }) => ({
        labelLeft: sample.labelLeft,
        labelRight: sample.labelRight,
        left: await readOptionalB64(path.join(REF_FRAMES_DIR, sample.refFile)),
        right: rightB64,
        rowH: 220,
      })),
    );

    const overviewRow = {
      labelLeft: '真源全屏 · 03.060s（整体构图与左下角锚点）',
      labelRight: '复刻全屏 · 680ms（1280×720 左下角 x=54/y=555 无硬框）',
      left: await readOptionalB64(path.join(REF_FRAMES_DIR, 'ref_full_steady.png')),
      right: `data:image/png;base64,${fullSteadyPng.toString('base64')}`,
      rowH: 292,
    };

    const allRows = [...closeupRows, overviewRow];

    const composedB64 = await page.evaluate(async (items) => {
      const colW = 520;
      const headH = 28;
      const gap = 10;
      const pad = 14;
      const totalW = pad * 2 + colW * 2 + gap;
      const totalH =
        pad * 2 + items.reduce((acc, it) => acc + headH + it.rowH, 0) + (items.length - 1) * gap;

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

      let cursorY = pad;
      for (const item of items) {
        const xLeft = pad;
        const xRight = pad + colW + gap;

        ctx.fillStyle = '#181b22';
        ctx.fillRect(xLeft, cursorY, colW, headH);
        ctx.fillRect(xRight, cursorY, colW, headH);
        ctx.fillStyle = '#ffcf28';
        ctx.font = '600 13px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.labelLeft, xLeft + 10, cursorY + headH / 2);
        ctx.fillText(item.labelRight, xRight + 10, cursorY + headH / 2);

        if (item.left) {
          const leftImg = await loadImg(item.left);
          ctx.drawImage(leftImg, xLeft, cursorY + headH, colW, item.rowH);
        } else {
          ctx.fillStyle = '#14161c';
          ctx.fillRect(xLeft, cursorY + headH, colW, item.rowH);
          ctx.fillStyle = '#8b92a2';
          ctx.fillText('（未找到本地参考视频帧）', xLeft + 20, cursorY + headH + item.rowH / 2);
        }

        const rightImg = await loadImg(item.right);
        ctx.drawImage(rightImg, xRight, cursorY + headH, colW, item.rowH);
        cursorY += headH + item.rowH + gap;
      }

      return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/u, '');
    }, allRows);

    expect(composedB64).not.toBeNull();
    if (composedB64 !== null) {
      await writeFile(COMPARE_OUT, Buffer.from(composedB64, 'base64'));
    }
    expect(jsErrors).toEqual([]);
  });
});
