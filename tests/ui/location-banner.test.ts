// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { compileFromDsl } from '../../src/core/compile/from-dsl';
import {
  createLocationBannerLayer,
  evaluateLocationBannerFrame,
  LOCATION_BANNER_ENTER_MS,
  LOCATION_BANNER_STEADY_END_MS,
  LOCATION_BANNER_TOTAL_MS,
} from '../../src/ui/location-banner';

describe('原版地点/时间跳转动效（LocationBanner）时间轴与组件测试', () => {
  it('时间轴曲线精确对齐：极速入场（0→180ms，外菱形滞后 30ms）→ 稳态（180→3560ms）→ 错峰退场（菱形先消/文字慢溶）', () => {
    const t0 = evaluateLocationBannerFrame(0);
    expect(t0.visible).toBe(true);
    expect(t0.outerScale).toBeCloseTo(0.86, 2);
    expect(t0.lineScaleX).toBe(0);
    expect(t0.textTranslateX).toBe(-4);

    // 25ms：中层暗菱与文字已快速拉起，外框白菱仍在 30ms 滞后窗口内
    const t25 = evaluateLocationBannerFrame(25);
    expect(t25.midCoreOpacity).toBeGreaterThan(0.2);
    expect(t25.textOpacity).toBeGreaterThan(0.2);
    expect(t25.outerOpacity).toBe(0);
    expect(t25.lineScaleX).toBe(0);

    // 100ms：中层与文字跃升至 0.9，外框白菱与细线快速展开
    const t100 = evaluateLocationBannerFrame(100);
    expect(t100.midCoreOpacity).toBeCloseTo(0.9, 2);
    expect(t100.outerOpacity).toBeGreaterThan(0.5);
    expect(t100.outerScale).toBeGreaterThan(0.92);
    expect(t100.lineScaleX).toBeGreaterThan(0.5);

    // 180ms → 3560ms：全层全亮，期间宽边波纹大幅外扩渐隐 + 中心完成白菱→四格风车→罗盘指针三段演化
    const t320 = evaluateLocationBannerFrame(320);
    expect(t320.rippleOpacity).toBeGreaterThan(0.5);
    expect(t320.rippleScale).toBeGreaterThan(0.7);
    expect(t320.coreGridOpacity).toBe(1);
    expect(t320.coreGridRotateDeg).toBeGreaterThan(45);
    expect(t320.coreNeedleOpacity).toBe(0);

    const t680 = evaluateLocationBannerFrame(680);
    expect(t680.rippleOpacity).toBeGreaterThan(0.3);
    expect(t680.rippleScale).toBeGreaterThan(t320.rippleScale);
    expect(t680.coreGridOpacity).toBe(0);
    expect(t680.coreNeedleOpacity).toBe(1);

    const t3200 = evaluateLocationBannerFrame(3200);
    expect(t3200.rippleOpacity).toBe(0);
    expect(t3200.coreNeedleOpacity).toBe(1);

    for (const ms of [LOCATION_BANNER_ENTER_MS, 1500, LOCATION_BANNER_STEADY_END_MS]) {
      const f = evaluateLocationBannerFrame(ms);
      expect(f.midCoreOpacity).toBe(1);
      expect(f.outerOpacity).toBe(1);
      expect(f.outerScale).toBe(1);
      expect(f.lineOpacity).toBe(1);
      expect(f.lineScaleX).toBe(1);
      expect(f.textOpacity).toBe(1);
      expect(f.textTranslateX).toBe(0);
    }

    // 3980ms（退场 420ms）：菱形徽标 + 细线率先归零（外框微缩至 0.96），文字仍柔和拖尾可见
    const tExitStagger = evaluateLocationBannerFrame(3980);
    expect(tExitStagger.outerOpacity).toBeCloseTo(0, 3);
    expect(tExitStagger.midCoreOpacity).toBeCloseTo(0, 3);
    expect(tExitStagger.lineOpacity).toBeCloseTo(0, 3);
    expect(tExitStagger.outerScale).toBeCloseTo(0.96, 3);
    expect(tExitStagger.textOpacity).toBeGreaterThan(0.35);

    // 4400ms：完全退场隐藏
    const tDone = evaluateLocationBannerFrame(LOCATION_BANNER_TOTAL_MS);
    expect(tDone.done).toBe(true);
    expect(tDone.visible).toBe(false);
    expect(tDone.textOpacity).toBe(0);
  });

  it('DOM 层支持双行/单行模式、seekForTest 精确截帧、fastForwardExit 快进退场与 clear 零残留', () => {
    document.body.replaceChildren();
    const layer = createLocationBannerLayer(document, { reducedMotion: false });
    document.body.appendChild(layer.element);

    void layer.show({ title: '卡西米尔监正会总部', subtitle: '1101年11月' });
    expect(layer.isActive()).toBe(true);
    expect(layer.element.hidden).toBe(false);
    expect(layer.element.hasAttribute('data-single-line')).toBe(false);
    expect(layer.element.querySelector('.ark-sp-loc-title')?.textContent).toBe(
      '卡西米尔监正会总部',
    );
    expect(layer.element.querySelector('.ark-sp-loc-subtitle')?.textContent).toBe('1101年11月');

    layer.seekForTest(600);
    expect(
      layer.element.querySelector<HTMLElement>('.ark-sp-loc-diamond-outer')?.style.opacity,
    ).toBe('1.0000');
    expect(layer.fastForwardExit()).toBe(true);
    expect(layer.getCurrentState()?.elapsedMs).toBe(LOCATION_BANNER_STEADY_END_MS);

    layer.seekForTest(3980);
    expect(
      layer.element.querySelector<HTMLElement>('.ark-sp-loc-diamond-outer')?.style.opacity,
    ).toBe('0.0000');
    expect(
      Number(layer.element.querySelector<HTMLElement>('.ark-sp-loc-title')?.style.opacity),
    ).toBeGreaterThan(0.35);

    // 单行模式
    void layer.show({ title: '罗德岛核心控制室' });
    expect(layer.element.hasAttribute('data-single-line')).toBe(true);
    expect(layer.element.querySelector<HTMLElement>('.ark-sp-loc-subtitle')?.hidden).toBe(true);

    // clear 零残留
    layer.clear();
    expect(layer.isActive()).toBe(false);
    expect(layer.element.hidden).toBe(true);
    expect(layer.getCurrentState()).toBeNull();
    layer.dispose();
  });

  it('官方 DSL [Header(title=...)] 映射为 ui.location，而纯元数据 [HEADER(key=...)] 仍保持无 op', () => {
    const withTitle = compileFromDsl('[Header(title="卡西米尔监正会总部", subtitle="1101年11月")]');
    expect(withTitle.script.ops).toEqual([
      { op: 'ui.location', title: '卡西米尔监正会总部', subtitle: '1101年11月' },
    ]);

    const metaOnly = compileFromDsl('[HEADER(key="test", is_skippable=true)]');
    expect(metaOnly.script.ops).toEqual([]);
  });
});
