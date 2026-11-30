// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { classifyEffectArchetype, createEffectsLayer } from '../../src/ui/effects';

describe('EffectsLayer 与原型分类器', () => {
  it('覆盖全语料高频 14 类程序化原型，冷门专属名返回 matched=false 优雅降级', () => {
    expect(classifyEffectArchetype('$eb_signalInterference')).toMatchObject({
      archetype: 'glitch',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_dim_openeye')).toMatchObject({
      archetype: 'eyelid',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_burn')).toMatchObject({
      archetype: 'embers',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_blizzard')).toMatchObject({
      archetype: 'snow',
      variant: 'heavy',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_smoke_01')).toMatchObject({
      archetype: 'smoke',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_rain')).toMatchObject({
      archetype: 'rain',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_speedline')).toMatchObject({
      archetype: 'speedline',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_sand02')).toMatchObject({
      archetype: 'dust',
      variant: 'sand',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_spotlight')).toMatchObject({
      archetype: 'light',
      matched: true,
    });
    expect(classifyEffectArchetype('$eb_whitemask')).toMatchObject({
      archetype: 'mask',
      matched: true,
    });
    expect(classifyEffectArchetype('sparkles')).toMatchObject({
      archetype: 'sparkle',
      variant: 'starlight',
      matched: true,
    });
    expect(classifyEffectArchetype('avg_sparkles')).toMatchObject({
      archetype: 'sparkle',
      variant: 'starlight',
      matched: true,
    });
    expect(classifyEffectArchetype('$e_spark_01_mid')).toMatchObject({
      archetype: 'spark',
      matched: true,
    });
    expect(classifyEffectArchetype('$e_bladeline_red')).toMatchObject({
      archetype: 'slash',
      variant: 'red',
      matched: true,
    });
    expect(classifyEffectArchetype('$e_magic_lightning_01')).toMatchObject({
      archetype: 'magic',
      variant: 'lightning',
      matched: true,
    });
    expect(classifyEffectArchetype('$e_emoji_question')).toMatchObject({
      archetype: 'emoji',
      variant: 'question',
      matched: true,
    });

    expect(classifyEffectArchetype('$eb_062cg_phantom_front')).toEqual({
      archetype: null,
      variant: null,
      matched: false,
    });
  });

  it('双画布分层管理多特效并发、按层清除与冷门 Prefab 结构化 info 诊断', () => {
    const layer = createEffectsLayer({ doc: document, reducedMotion: true });
    expect(layer.bgCanvas.width).toBe(1280);
    expect(layer.bgCanvas.height).toBe(720);
    expect(layer.fgCanvas.width).toBe(1280);
    expect(layer.fgCanvas.height).toBe(720);

    expect(layer.applyBgEffect({ name: '$eb_rain', layer: 1 }, true)).toBeNull();
    expect(layer.applyBgEffect({ name: '$eb_burn', layer: 2 }, true)).toBeNull();
    expect(
      layer.applyEffect({ name: '$e_bladeline_01_large', x: 20, y: 10, roz: -20 }, true),
    ).toBeNull();
    expect(layer.getDiagnostics().activeBgEffects).toEqual(['$eb_rain', '$eb_burn']);
    expect(layer.getDiagnostics().activeOneshotEffects).toEqual(['$e_bladeline_01_large']);

    expect(layer.applyBgEffect({ name: 'avg_sparkles', layer: 1 }, true)).toBeNull();
    const fallbackWarn = layer.applyBgEffect({ name: '$eb_062cg_phantom_front' }, true);
    expect(fallbackWarn).toContain('[warn]');

    layer.applyBgEffect({ name: null, layer: 1 }, true);
    expect(layer.getDiagnostics().activeBgEffects).toEqual(['$eb_burn']);

    layer.clearAll();
    expect(layer.getDiagnostics().activeBgEffects).toEqual([]);
    expect(layer.getDiagnostics().activeOneshotEffects).toEqual([]);
    layer.dispose();
  });
});
