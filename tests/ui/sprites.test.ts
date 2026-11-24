// @vitest-environment happy-dom

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeometryTable } from '../../src/core/data/geometry';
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
  readonly composite: string[];
}

function createCanvasRecorder(): DrawRecorder {
  const calls: unknown[][] = [];
  const composite: string[] = [];
  const factory: CanvasFactory = {
    create(width, height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context: SpriteCanvasContext = {
        clearRect: vi.fn(),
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
  return { factory, calls, composite };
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

  it('槽位记忆防瞬移：同一立绘请求新槽位仍留在原槽位并记警告', async () => {
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ hero: 'https://cdn.test/hero.png' }),
    });

    await layer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero' }]);
    const second = await layer.apply([{ op: 'actor.enter', slot: 3, portraitId: 'hero' }]);

    expect(second.warnings.some((warning) => warning.includes('槽位记忆生效'))).toBe(true);
    expect(layer.getSlots()[0]?.portraitId).toBe('hero');
    expect(layer.getSlots()[3]?.portraitId).toBeNull();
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

  it('geometry + alphaTex：加载 T_ 底图与蒙版，canvas 用 destination-in 合成', async () => {
    const recorder = createCanvasRecorder();
    const geometry: GeometryTable = {
      hero: {
        size: { x: 1090, y: 1090 },
        pos: { x: 0, y: 203 },
        sprites: [{ name: 'hero', alpha: 'hero[alpha]' }],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        T_hero: 'https://cdn.test/T_hero.png',
        'T_hero[alpha]': 'https://cdn.test/T_hero_alpha.png',
      }),
      canvasFactory: recorder.factory,
      geometry,
    });

    const result = await layer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero' }]);

    expect(result.level).toBe('full');
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[0]?.slice(1)).toEqual([0, 0, 1090, 1090]);
    expect(recorder.calls[1]?.slice(1)).toEqual([0, 0, 1090, 1090]);
    expect(recorder.composite).toContain('destination-in');
    const canvas = slotElement(layer, 0)?.querySelector<HTMLCanvasElement>('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas?.style.getPropertyValue('mask-mode')).toBe('luminance');
    expect(canvas?.style.getPropertyValue('mask-image')).toContain('T_hero_alpha.png');
  });

  it('阿米娅 #3 解析为 char_002_amiya_3 并合成对应 alpha', async () => {
    const recorder = createCanvasRecorder();
    const geometry: GeometryTable = {
      char_002_amiya_1: {
        size: { x: 1090, y: 1090 },
        pos: { x: 0, y: 203 },
        sprites: [
          { name: 'char_002_amiya_1', alpha: 'char_002_amiya_1[alpha]' },
          { name: 'char_002_amiya_3', alpha: 'char_002_amiya_3[alpha]' },
        ],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({
        T_char_002_amiya_3: 'https://cdn.test/T_char_002_amiya_3.png',
        'T_char_002_amiya_3[alpha]': 'https://cdn.test/T_char_002_amiya_3_alpha.png',
      }),
      canvasFactory: recorder.factory,
      geometry,
    });

    const result = await layer.apply([
      { op: 'actor.enter', slot: 1, portraitId: 'char_002_amiya_1#3' },
    ]);

    expect(result.level).toBe('full');
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.composite).toContain('destination-in');
  });

  it('alpha 蒙版加载失败时回退整身图并记警告', async () => {
    const recorder = createCanvasRecorder();
    const geometry: GeometryTable = {
      hero: {
        size: { x: 900, y: 900 },
        pos: { x: 0, y: 180 },
        sprites: [{ name: 'hero', alpha: 'hero[alpha]' }],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ T_hero: 'https://cdn.test/T_hero.png' }),
      canvasFactory: recorder.factory,
      geometry,
    });

    const result = await layer.apply([{ op: 'actor.enter', slot: 0, portraitId: 'hero' }]);

    expect(result.level).toBe('partial');
    expect(result.warnings.some((warning) => warning.includes('alpha 蒙版加载失败'))).toBe(true);
    expect(recorder.calls).toHaveLength(0);
    expect(slotElement(layer, 0)?.querySelector('img')).not.toBeNull();
  });

  it('geometry 驱动内联站位：按原始公式写入四边与 zIndex', async () => {
    const geometry: GeometryTable = {
      hero: {
        size: { x: 1090, y: 1090 },
        pos: { x: 0, y: 203 },
        sprites: [{ name: 'hero', alpha: null }],
      },
    };
    const layer = createSpriteLayer({
      doc: document,
      loader: createLoader({ T_hero: 'https://cdn.test/T_hero.png' }),
      geometry,
    });

    await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'hero', x: 10, y: 20, scale: 1 }]);

    const element = slotElement(layer, 1) as HTMLElement | null;
    expect(element?.style.left).toBe('105px');
    expect(element?.style.top).toBe('-8px');
    expect(element?.style.width).toBe('1090px');
    expect(element?.style.height).toBe('1090px');
    expect(element?.style.zIndex).toBe('2');
    expect(element?.style.transformOrigin).toBe('bottom center');
  });

  it('焦点置顶并压暗其余槽位', async () => {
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
      { op: 'actor.focus', slots: [1], dimOthers: true },
    ]);

    const focused = slotElement(layer, 1) as HTMLElement | null;
    expect(focused?.style.zIndex).toBe('1001');
    expect(slotElement(layer, 0)?.classList.contains('ark-sp-dim')).toBe(true);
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
