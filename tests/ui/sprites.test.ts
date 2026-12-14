// @vitest-environment happy-dom

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PortraitLayoutTable, PortraitSprite } from '../../src/core/data/catalogs';
import { AssetLoader } from '../../src/ui/asset-loader';
import {
  type CanvasFactory,
  createSpriteLayer,
  type SpriteCanvasContext,
  type SpriteLayer,
  type SpriteMeta,
} from '../../src/ui/sprites';

function autoLoadImages(): void {
  const original = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    const element = options === undefined ? original(tagName) : original(tagName, options);
    if (tagName.toLowerCase() === 'img') {
      queueMicrotask(() => {
        (element as HTMLImageElement).dispatchEvent(new Event('load'));
      });
    }
    return element;
  }) as typeof document.createElement);
}

function createLoader(map: Record<string, string | null>): AssetLoader {
  return new AssetLoader({
    doc: document,
    resolver: { resolve: (logicalId) => map[logicalId] ?? null },
    timeoutMs: 500,
  });
}

interface DrawRecorder {
  readonly factory: CanvasFactory;
  readonly calls: unknown[][];
  readonly clears: unknown[][];
  readonly composite: string[];
}

function createCanvasRecorder(): DrawRecorder {
  const calls: unknown[][] = [];
  const clears: unknown[][] = [];
  const composite: string[] = [];
  const factory: CanvasFactory = {
    create(width, height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context: SpriteCanvasContext = {
        clearRect: (...args: unknown[]) => {
          clears.push(args);
        },
        setCompositeOperation: (value) => {
          composite.push(value);
        },
        drawImage: ((...args: unknown[]) => {
          calls.push(args);
        }) as SpriteCanvasContext['drawImage'],
      };
      return { canvas, context };
    },
  };
  return { factory, calls, clears, composite };
}

function slotElement(layer: SpriteLayer, slot: number): Element | null {
  return layer.element.querySelector(`[data-slot="${slot}"]`);
}

describe('SpriteLayer', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    autoLoadImages();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('创建四个固定槽位容器', () => {
    const layer = createSpriteLayer({ doc: document, loader: createLoader({}) });
    const slots = Array.from(layer.element.children);
    expect(slots).toHaveLength(4);
    expect(slots.map((element) => element.getAttribute('data-slot'))).toEqual(['0', '1', '2', '3']);
    expect(layer.element.className).toBe('ark-sp-sprites');
  });

  it('四条回退链：整身图进入各槽位并保持区间最差等级', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        p0: 'https://cdn.test/p0.png',
        p1: 'https://cdn.test/p1.png',
        p2: 'https://cdn.test/p2.png',
        p3: 'https://cdn.test/p3.png',
      }),
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 0, portraitId: 'p0' },
      { op: 'actor.enter', slot: 1, portraitId: 'p1' },
      { op: 'actor.enter', slot: 2, portraitId: 'p2' },
      { op: 'actor.enter', slot: 3, portraitId: 'p3' },
    ]);

    expect(result.level).toBe('partial');
    expect(result.warnings).toHaveLength(0);
    const snapshots = layer.getSlots();
    expect(snapshots.map((snapshot) => snapshot.portraitId)).toEqual(['p0', 'p1', 'p2', 'p3']);
    for (const slot of [0, 1, 2, 3]) {
      expect(slotElement(layer, slot)?.querySelector('img')).not.toBeNull();
    }
  });

  it('显式开启 slotMemory 时同一立绘留在原槽位；默认模式遵从剧本显式 slot 且聚焦动态提层', async () => {
    const withMem = createSpriteLayer({
      doc: document,
      loader: createLoader({ hero: 'https://cdn.test/hero.png' }),
      slotMemory: true,
    });
    await withMem.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero' }]);
    const second = await withMem.apply([{ op: 'actor.enter', slot: 3, portraitId: 'hero' }]);
    expect(second.warnings.some((warning) => warning.includes('槽位记忆生效'))).toBe(true);
    expect(withMem.getSlots()[0]?.portraitId).toBe('hero');
    expect(withMem.getSlots()[3]?.portraitId).toBeNull();

    const defaultLayer = createSpriteLayer({
      doc: document,
      loader: createLoader({ hero: 'https://cdn.test/hero.png' }),
    });
    await defaultLayer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero' }]);
    defaultLayer.focus([0], true);
    expect((slotElement(defaultLayer, 0) as HTMLElement | null)?.style.zIndex).toBe('12');
  });

  it('槽位被其他立绘占用时先退出原占用者', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        a: 'https://cdn.test/a.png',
        b: 'https://cdn.test/b.png',
      }),
    });

    await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'a' }]);
    const result = await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'b' }]);

    expect(result.warnings.some((warning) => warning.includes('退出'))).toBe(true);
    const snapshots = layer.getSlots();
    expect(snapshots[1]?.portraitId).toBe('b');
    expect(snapshots.some((snapshot) => snapshot.portraitId === 'a')).toBe(false);
  });

  it('聚焦与压暗：focus 槽位高亮，dimOthers 只影响其余槽位', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        a: 'https://cdn.test/a.png',
        b: 'https://cdn.test/b.png',
      }),
    });

    await layer.apply([
      { op: 'actor.enter', slot: 0, portraitId: 'a' },
      { op: 'actor.enter', slot: 1, portraitId: 'b' },
      { op: 'actor.focus', slots: [0], dimOthers: true },
    ]);

    expect(slotElement(layer, 0)?.classList.contains('ark-sp-focus')).toBe(true);
    expect(slotElement(layer, 1)?.classList.contains('ark-sp-dim')).toBe(true);
    expect(layer.getSlots()[0]?.focused).toBe(true);
    expect(layer.getSlots()[1]?.dimmed).toBe(true);

    layer.focus([2], false);
    expect(slotElement(layer, 1)?.classList.contains('ark-sp-dim')).toBe(false);
    expect(layer.getSlots()[1]?.dimmed).toBe(false);
    expect(layer.getSlots()[2]?.focused).toBe(true);
  });

  it('有换脸坐标时走可见 canvas 合成：底图一次、贴片按框一次', async () => {
    const recorder = createCanvasRecorder();
    const meta: SpriteMeta = {
      hero: {
        canvasWidth: 1024,
        canvasHeight: 1024,
        faceSize: { x: 10, y: 20, width: 30, height: 40 },
        exprLogicalIds: { smile: 'hero_smile' },
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        hero: 'https://cdn.test/hero.png',
        hero_smile: 'https://cdn.test/hero_smile.png',
      }),
      canvasFactory: recorder.factory,
      spriteMeta: meta,
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 2, portraitId: 'hero', expr: 'smile' },
    ]);

    expect(result.level).toBe('full');
    expect(recorder.calls).toHaveLength(2);
    const baseCall = recorder.calls[0];
    expect(baseCall?.slice(1)).toEqual([0, 0, 1024, 1024]);
    const patchCall = recorder.calls[1];
    expect(patchCall?.slice(5)).toEqual([10, 20, 30, 40]);
    expect(slotElement(layer, 2)?.querySelector('canvas')).not.toBeNull();
  });

  it('无换脸坐标时走 img 整身图（partial）', async () => {
    const recorder = createCanvasRecorder();
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ hero: 'https://cdn.test/hero.png' }),
      canvasFactory: recorder.factory,
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 0, portraitId: 'hero', expr: 'smile' },
    ]);

    expect(result.level).toBe('partial');
    expect(recorder.calls).toHaveLength(0);
    expect(slotElement(layer, 0)?.querySelector('img')).not.toBeNull();
  });

  it('有坐标但缺对应表情贴片时降级为整身图并记警告', async () => {
    const recorder = createCanvasRecorder();
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ hero: 'https://cdn.test/hero.png' }),
      canvasFactory: recorder.factory,
      spriteMeta: {
        hero: { faceSize: { x: 1, y: 2, width: 3, height: 4 }, exprLogicalIds: {} },
      },
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'hero', expr: 'sad' },
    ]);

    expect(result.level).toBe('partial');
    expect(recorder.calls).toHaveLength(0);
    expect(slotElement(layer, 1)?.querySelector('img')).not.toBeNull();
  });

  it('立绘缺失时呈现灰底 + 角色名（static），不抛错', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({}),
    });

    const result = await layer.apply([{ op: 'actor.enter', slot: 3, portraitId: 'unknown-hero' }]);

    expect(result.level).toBe('static');
    expect(result.warnings.length).toBeGreaterThanOrEqual(1);
    const fallback = slotElement(layer, 3)?.querySelector('.ark-sp-sprite-static');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toBe('unknown-hero');
  });

  it('退出清空槽位与记忆：再次进入按新槽位摆放', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ hero: 'https://cdn.test/hero.png' }),
    });

    await layer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero' }]);
    const exited = await layer.apply([{ op: 'actor.exit', slot: 0 }]);
    expect(exited.level).toBe('none');
    expect(slotElement(layer, 0)?.children).toHaveLength(0);

    await layer.apply([{ op: 'actor.enter', slot: 2, portraitId: 'hero' }]);
    expect(layer.getSlots()[2]?.portraitId).toBe('hero');
    expect(layer.getSlots()[0]?.portraitId).toBeNull();
  });

  it('换姿只更新表达式并重绘当前槽位', async () => {
    const recorder = createCanvasRecorder();
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        hero: 'https://cdn.test/hero.png',
        hero_smile: 'https://cdn.test/hero_smile.png',
      }),
      canvasFactory: recorder.factory,
      spriteMeta: {
        hero: {
          faceSize: { x: 2, y: 4, width: 6, height: 8 },
          exprLogicalIds: { smile: 'hero_smile' },
        },
      },
    });

    await layer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero', expr: 'normal' }]);
    const result = await layer.apply([
      { op: 'actor.pose', slot: 0, portraitId: 'hero', expr: 'smile' },
    ]);

    expect(result.level).toBe('full');
    expect(layer.getSlots()[0]?.expr).toBe('smile');
    expect(recorder.calls).toHaveLength(2);
  });

  it('portraitLayouts whole 整身立绘：直接加载 <pack>/<sprite> 透明图，不走 canvas/luminance mask', async () => {
    const recorder = createCanvasRecorder();
    const amiyaSprites: PortraitSprite[] = [
      {
        name: 'char_002_amiya_1',
        onlineName: 'char_002_amiya_1',
        alias: '',
        availability: 'local+online',
        alpha: 'char_002_amiya_1[alpha]',
        isBody: true,
        isWholeBody: false,
        geometrySource: 'prts-pos-size',
        rawWidth: 1024,
        rawHeight: 1024,
        groupIndex: 0,
      },
      {
        name: 'char_002_amiya_3',
        onlineName: 'char_002_amiya_3',
        alias: '',
        availability: 'local+online',
        alpha: 'char_002_amiya_3[alpha]',
        isBody: true,
        isWholeBody: false,
        geometrySource: 'prts-pos-size',
        rawWidth: 1024,
        rawHeight: 1024,
        groupIndex: 0,
      },
    ];
    const portraitLayouts: PortraitLayoutTable = {
      char_002_amiya_1: {
        bodySprite: 'char_002_amiya_1',
        geometrySource: 'prts-pos-size',
        width: 1090,
        height: 1090,
        left: -545,
        top: -28,
        size: { x: 1090, y: 1090 },
        pos: { x: 0, y: 203 },
        onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/char_002_amiya_1/',
        sprites: amiyaSprites,
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        'char_002_amiya_1/char_002_amiya_3':
          '/api/assets/portrait/char_002_amiya_1/char_002_amiya_3',
      }),
      canvasFactory: recorder.factory,
      portraitLayouts,
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'char_002_amiya_1#3' },
    ]);

    expect(result.level).toBe('full');
    expect(recorder.calls).toHaveLength(0);
    const img = slotElement(layer, 1)?.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.classList.contains('ark-sp-sprite-media')).toBe(true);
  });

  it('portraitLayouts face-patch：按基体原始尺寸与 face 框合成，且切回整身共享同一盒模型类', async () => {
    const recorder = createCanvasRecorder();
    const portraitLayouts: PortraitLayoutTable = {
      avg_003_kalts_1: {
        bodySprite: 'avg_003_kalts_1$1',
        geometrySource: 'prts-pos-size',
        width: 890,
        height: 890,
        left: -445,
        top: 95,
        size: { x: 890, y: 890 },
        pos: { x: 0, y: 180 },
        onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/',
        sprites: [
          {
            name: 'avg_003_kalts_1$1',
            onlineName: 'avg_003_kalts_1%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: [551, 62, 687, 243],
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            rawWidth: 1280,
            rawHeight: 1280,
            groupIndex: 0,
          },
          {
            name: '2$1',
            onlineName: '2%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: null,
            isBody: false,
            isWholeBody: false,
            geometrySource: 'face-rect',
            rawWidth: 256,
            rawHeight: 256,
            groupIndex: 0,
          },
        ],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        'avg_003_kalts_1/avg_003_kalts_1$1':
          '/api/assets/portrait/avg_003_kalts_1/avg_003_kalts_1%241',
        'avg_003_kalts_1/2$1': '/api/assets/portrait/avg_003_kalts_1/2%241',
      }),
      canvasFactory: recorder.factory,
      portraitLayouts,
    });

    const patchResult = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'avg_003_kalts_1#2$1' },
    ]);
    expect(patchResult.level).toBe('full');
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[0]?.slice(1)).toEqual([0, 0, 1280, 1280]);
    expect(recorder.calls[1]?.slice(5)).toEqual([551, 62, 136, 181]);
    const canvas = slotElement(layer, 1)?.querySelector('canvas');
    expect(canvas?.classList.contains('ark-sp-sprite-media')).toBe(true);

    const wholeResult = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'avg_003_kalts_1' },
    ]);
    expect(wholeResult.level).toBe('full');
    const img = slotElement(layer, 1)?.querySelector('img');
    expect(img?.classList.contains('ark-sp-sprite-media')).toBe(true);
  });

  it('portraitLayouts online-only 基体 baseRawWidth=0 时使用 base.naturalWidth/Height（2048×2048）合成', async () => {
    const recorder = createCanvasRecorder();
    const portraitLayouts: PortraitLayoutTable = {
      avg_4247_oxi_1: {
        bodySprite: 'avg_4247_oxi_1$1',
        onlineBase: 'avg_4247_oxi_1',
        geometrySource: 'prts-pos-size',
        width: 1024,
        height: 1024,
        left: -512,
        top: 0,
        sprites: [
          {
            name: 'avg_4247_oxi_1$1',
            onlineName: 'avg_4247_oxi_1%241',
            alias: '',
            availability: 'online-only',
            alpha: null,
            face: [920, 262, 1029, 352],
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            groupIndex: 0,
          },
          {
            name: '1$1',
            onlineName: '1%241',
            alias: '',
            availability: 'online-only',
            alpha: null,
            face: null,
            isBody: false,
            isWholeBody: false,
            geometrySource: 'face-rect',
            groupIndex: 0,
          },
        ],
      },
    };
    const onlineLoader: AssetLoader = {
      loadImage: async (logicalId: string) => {
        const img = document.createElement('img');
        if (logicalId === 'avg_4247_oxi_1/avg_4247_oxi_1$1') {
          Object.defineProperty(img, 'naturalWidth', { value: 2048, configurable: true });
          Object.defineProperty(img, 'naturalHeight', { value: 2048, configurable: true });
        } else {
          Object.defineProperty(img, 'naturalWidth', { value: 109, configurable: true });
          Object.defineProperty(img, 'naturalHeight', { value: 90, configurable: true });
        }
        return img;
      },
    } as unknown as AssetLoader;

    const layer = createSpriteLayer({
      doc: document,
      loader: onlineLoader,
      canvasFactory: recorder.factory,
      portraitLayouts,
    });

    const patchResult = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'avg_4247_oxi_1#1$1' },
    ]);
    expect(patchResult.level).toBe('full');
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[0]?.slice(1)).toEqual([0, 0, 2048, 2048]);
    expect(recorder.calls[1]?.slice(5)).toEqual([920, 262, 109, 90]);
  });

  it('portraitLayouts 当 faceRect 超出旧 baseRawWidth 时自动退回 base.naturalWidth/Height 合成', async () => {
    const recorder = createCanvasRecorder();
    const portraitLayouts: PortraitLayoutTable = {
      avg_497_ctable_1: {
        bodySprite: 'avg_497_ctable_1$1',
        onlineBase: 'avg_497_ctable_1',
        geometrySource: 'prts-pos-size',
        width: 1024,
        height: 1024,
        left: -512,
        top: 0,
        sprites: [
          {
            name: 'avg_497_ctable_1$1',
            onlineName: 'avg_497_ctable_1%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: [800, 105, 1100, 262],
            rawWidth: 1024,
            rawHeight: 1024,
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            groupIndex: 0,
          },
          {
            name: '1$1',
            onlineName: '1%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: null,
            rawWidth: 256,
            rawHeight: 256,
            isBody: false,
            isWholeBody: false,
            geometrySource: 'face-rect',
            groupIndex: 0,
          },
        ],
      },
    };
    const prtsLoader: AssetLoader = {
      loadImage: async (logicalId: string) => {
        const img = document.createElement('img');
        if (logicalId === 'avg_497_ctable_1/avg_497_ctable_1$1') {
          Object.defineProperty(img, 'naturalWidth', { value: 1600, configurable: true });
          Object.defineProperty(img, 'naturalHeight', { value: 1600, configurable: true });
        } else {
          Object.defineProperty(img, 'naturalWidth', { value: 256, configurable: true });
          Object.defineProperty(img, 'naturalHeight', { value: 256, configurable: true });
        }
        return img;
      },
    } as unknown as AssetLoader;

    const layer = createSpriteLayer({
      doc: document,
      loader: prtsLoader,
      canvasFactory: recorder.factory,
      portraitLayouts,
    });

    const patchResult = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'avg_497_ctable_1#1$1' },
    ]);
    expect(patchResult.level).toBe('full');
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[0]?.slice(1)).toEqual([0, 0, 1600, 1600]);
    expect(recorder.calls[1]?.slice(5)).toEqual([800, 105, 300, 157]);
  });

  it('portraitLayouts face-patch 贴片加载失败时回退基体整图（partial）并记警告', async () => {
    const recorder = createCanvasRecorder();
    const portraitLayouts: PortraitLayoutTable = {
      avg_003_kalts_1: {
        bodySprite: 'avg_003_kalts_1$1',
        geometrySource: 'prts-pos-size',
        width: 890,
        height: 890,
        left: -445,
        top: 95,
        size: { x: 890, y: 890 },
        pos: { x: 0, y: 180 },
        onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/',
        sprites: [
          {
            name: 'avg_003_kalts_1$1',
            onlineName: 'avg_003_kalts_1%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: [551, 62, 687, 243],
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            rawWidth: 1280,
            rawHeight: 1280,
            groupIndex: 0,
          },
          {
            name: '2$1',
            onlineName: '2%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: null,
            isBody: false,
            isWholeBody: false,
            geometrySource: 'face-rect',
            rawWidth: 256,
            rawHeight: 256,
            groupIndex: 0,
          },
        ],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        'avg_003_kalts_1/avg_003_kalts_1$1':
          '/api/assets/portrait/avg_003_kalts_1/avg_003_kalts_1%241',
      }),
      canvasFactory: recorder.factory,
      portraitLayouts,
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 0, portraitId: 'avg_003_kalts_1#2$1' },
    ]);

    expect(result.level).toBe('partial');
    expect(result.warnings.some((warning) => warning.includes('表情贴片加载失败'))).toBe(true);
    expect(recorder.calls).toHaveLength(0);
    expect(slotElement(layer, 0)?.querySelector('img')).not.toBeNull();
  });

  it('portraitLayouts 驱动内联站位：按原始公式写入四边与 zIndex', async () => {
    const portraitLayouts: PortraitLayoutTable = {
      hero: {
        bodySprite: 'hero',
        geometrySource: 'prts-pos-size',
        width: 1090,
        height: 1090,
        left: -545,
        top: -28,
        size: { x: 1090, y: 1090 },
        pos: { x: 0, y: 203 },
        onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/hero/',
        sprites: [
          {
            name: 'hero',
            onlineName: 'hero',
            alias: '',
            availability: 'local+online',
            alpha: null,
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            rawWidth: 1024,
            rawHeight: 1024,
            groupIndex: 0,
          },
        ],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ 'hero/hero': 'https://cdn.test/hero.png' }),
      portraitLayouts,
    });

    await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'hero', x: 10, y: 20, scale: 1 }]);

    const element = slotElement(layer, 1) as HTMLElement | null;
    expect(element?.style.left).toBe('105px');
    expect(element?.style.top).toBe('-48px');
    expect(element?.style.width).toBe('1090px');
    expect(element?.style.height).toBe('1090px');
    expect(element?.style.zIndex).toBe('1');
    expect(element?.style.transformOrigin).toBe('bottom center');
  });

  it('焦点高亮槽位动态提层至压暗角色之上，避免右槽压暗武器遮挡中槽发言人脸部', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        a: 'https://cdn.test/a.png',
        b: 'https://cdn.test/b.png',
      }),
    });

    await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'b' },
      { op: 'actor.enter', slot: 2, portraitId: 'a' },
      { op: 'actor.focus', slots: [1], dimOthers: true },
    ]);

    const focused = slotElement(layer, 1) as HTMLElement | null;
    const other = slotElement(layer, 2) as HTMLElement | null;
    expect(focused?.style.zIndex).toBe('11');
    expect(focused?.classList.contains('ark-sp-focus')).toBe(true);
    expect(other?.style.zIndex).toBe('3');
    expect(other?.classList.contains('ark-sp-dim')).toBe(true);
    expect(Number(focused?.style.zIndex)).toBeGreaterThan(Number(other?.style.zIndex));
  });

  it('同槽位连续切换脸部贴片复用同一 canvas 且只重绘脸部脏区', async () => {
    const recorder = createCanvasRecorder();
    const createSpy = vi.spyOn(recorder.factory, 'create');
    const portraitLayouts: PortraitLayoutTable = {
      avg_003_kalts_1: {
        bodySprite: 'avg_003_kalts_1$1',
        geometrySource: 'prts-pos-size',
        width: 890,
        height: 890,
        left: -445,
        top: 95,
        size: { x: 890, y: 890 },
        pos: { x: 0, y: 180 },
        onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/',
        sprites: [
          {
            name: 'avg_003_kalts_1$1',
            onlineName: 'avg_003_kalts_1%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: [551, 62, 687, 243],
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            rawWidth: 1280,
            rawHeight: 1280,
            groupIndex: 0,
          },
          {
            name: '2$1',
            onlineName: '2%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: null,
            isBody: false,
            isWholeBody: false,
            geometrySource: 'face-rect',
            rawWidth: 256,
            rawHeight: 256,
            groupIndex: 0,
          },
          {
            name: '3$1',
            onlineName: '3%241',
            alias: '',
            availability: 'local+online',
            alpha: null,
            face: null,
            isBody: false,
            isWholeBody: false,
            geometrySource: 'face-rect',
            rawWidth: 256,
            rawHeight: 256,
            groupIndex: 0,
          },
        ],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        'avg_003_kalts_1/avg_003_kalts_1$1': 'https://cdn.test/body.png',
        'avg_003_kalts_1/2$1': 'https://cdn.test/face2.png',
        'avg_003_kalts_1/3$1': 'https://cdn.test/face3.png',
      }),
      canvasFactory: recorder.factory,
      portraitLayouts,
    });

    await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'avg_003_kalts_1', expr: '2$1' }]);
    const firstCanvas = slotElement(layer, 1)?.querySelector('canvas');
    expect(createSpy).toHaveBeenCalledTimes(1);
    // 首绘须在绘完基体后清空脸区再绘贴片（对齐 AVG_Char_AlphaSplit 整块替换语义，防四只兽耳重影）
    expect(recorder.clears).toEqual([
      [0, 0, 1280, 1280],
      [551, 62, 136, 181],
    ]);

    await layer.apply([{ op: 'actor.pose', slot: 1, expr: '3$1' }]);
    const secondCanvas = slotElement(layer, 1)?.querySelector('canvas');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(secondCanvas).toBe(firstCanvas);
    // 第二次换表情仅清空脸部脏矩形并直绘新贴片，既不重绘整图也不回填基体旧轮廓
    expect(recorder.clears).toEqual([
      [0, 0, 1280, 1280],
      [551, 62, 136, 181],
      [551, 62, 136, 181],
    ]);
    expect(recorder.calls).toHaveLength(3);
    expect(recorder.calls[2]?.slice(5)).toEqual([551, 62, 136, 181]);
  });

  it('同一角色跨槽位迁移（slot 1 → slot 2 / slot 0）自动清理旧槽防止复制人，同批双槽入场予以保留', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        texas: 'https://cdn.test/texas.png',
        exusiai: 'https://cdn.test/exusiai.png',
      }),
    });

    await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'texas' }]);
    expect(layer.getSlots().map((s) => s.portraitId)).toEqual([null, 'texas', null, null]);

    // 从居中 slot 1 迁往右侧 slot 2，同时能天使入左侧 slot 0：原 slot 1 必须立即清空
    await layer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'exusiai' }]);
    await layer.apply([{ op: 'actor.enter', slot: 2, portraitId: 'texas' }]);
    expect(layer.getSlots().map((s) => s.portraitId)).toEqual(['exusiai', null, 'texas', null]);
    expect(slotElement(layer, 1)?.children.length).toBe(0);

    // 同批显式双槽入场同一立绘（如双人镜面/双路人）保留两个槽位
    layer.clearAll();
    await layer.apply([
      { op: 'actor.enter', slot: 0, portraitId: 'texas' },
      { op: 'actor.enter', slot: 2, portraitId: 'texas' },
    ]);
    expect(layer.getSlots().map((s) => s.portraitId)).toEqual(['texas', null, 'texas', null]);
  });

  it('自定义 URL 立绘（本地上传 / 外链）采用半身对齐下延默认框，并支持 autoFrame 与实时 transforms 无损叠加', async () => {
    const customUrl = '/user/files/ark_user_portrait_demo.webp';
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ [customUrl]: customUrl }),
    });

    await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: customUrl }]);
    const el = slotElement(layer, 1) as HTMLElement | null;
    expect(el).not.toBeNull();
    expect(Number.parseFloat(el?.style.top ?? 'NaN')).toBe(75);
    expect(Number.parseFloat(el?.style.height ?? 'NaN')).toBe(900);
    expect(el?.querySelector('img')).not.toBeNull();

    layer.setCustomPortraitMeta({
      autoFrames: {
        [customUrl]: { framing: 'full-body', width: 520, height: 1080, left: -260, top: 85 },
      },
      transforms: {
        [customUrl]: { scale: 1.15, offsetX: 24, offsetY: -18 },
      },
    });
    expect(Number.parseFloat(el?.style.height ?? 'NaN')).toBeGreaterThan(1000);
    expect(el?.style.top).toBeDefined();
  });

  it('源码扫描：UI 层不包含画布像素读回 API', () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const root = path.resolve(currentDir, '..', '..');
    const uiDir = path.join(root, 'src', 'ui');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          files.push(full);
        }
      }
    };
    walk(uiDir);
    expect(files.length).toBeGreaterThanOrEqual(6);
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(source).not.toMatch(/getImageData|toDataURL|toBlob/);
  });
});
