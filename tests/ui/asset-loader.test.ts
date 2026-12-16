// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AssetLoadError,
  AssetLoader,
  type AssetResolver,
  domainOf,
} from '../../src/ui/asset-loader';

function createResolver(map: Record<string, string | null>): AssetResolver {
  return {
    resolve: (logicalId) => map[logicalId] ?? null,
  };
}

function captureImages(): HTMLImageElement[] {
  const images: HTMLImageElement[] = [];
  const original = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    const element = options === undefined ? original(tagName) : original(tagName, options);
    if (tagName.toLowerCase() === 'img') {
      images.push(element as HTMLImageElement);
    }
    return element;
  }) as typeof document.createElement);
  return images;
}

describe('AssetLoader', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('图片元素直连：只设置 src 与 decoding，不附加跨域属性', async () => {
    const images = captureImages();
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({ hero: 'https://cdn.test/hero.png' }),
    });

    const pending = loader.loadImage('hero', 'portrait');
    expect(images).toHaveLength(1);
    const image = images[0];
    expect(image).toBeDefined();
    if (image === undefined) {
      return;
    }
    expect(image.decoding).toBe('async');
    expect(image.getAttribute('crossorigin')).toBeNull();
    expect(image.getAttribute('referrerpolicy')).toBeNull();
    expect(image.src).toBe('https://cdn.test/hero.png');

    image.dispatchEvent(new Event('load'));
    await expect(pending).resolves.toBe(image);
  });

  it('resolver 返回 null 时立即以 unresolved 拒绝，且不创建元素', async () => {
    const images = captureImages();
    const loader = new AssetLoader({ doc: document, resolver: createResolver({}) });

    const pending = loader.loadImage('missing', 'background');
    await expect(pending).rejects.toBeInstanceOf(AssetLoadError);
    await expect(pending).rejects.toMatchObject({
      logicalId: 'missing',
      kind: 'background',
      url: null,
      reason: 'unresolved',
    });
    expect(images).toHaveLength(0);
  });

  it('图片加载错误以 load 原因拒绝并携带 URL', async () => {
    const images = captureImages();
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({ bg: 'https://cdn.test/bg.png' }),
      maxRetries: 0,
    });

    const pending = loader.loadImage('bg', 'background');
    const image = images[0];
    expect(image).toBeDefined();
    image?.dispatchEvent(new Event('error'));
    await expect(pending).rejects.toMatchObject({
      logicalId: 'bg',
      kind: 'background',
      url: 'https://cdn.test/bg.png',
      reason: 'load',
    });
  });

  it('能力探测按域名记忆：同域两张图只探测一次', async () => {
    const images = captureImages();
    const probe = vi.fn(async () => 'ok' as const);
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({
        a: 'https://cdn.test/a.png',
        b: 'https://cdn.test/b.png',
      }),
      probeCors: probe,
    });

    const first = loader.loadImage('a', 'portrait');
    images[0]?.dispatchEvent(new Event('load'));
    await first;

    const second = loader.loadImage('b', 'portrait');
    images[1]?.dispatchEvent(new Event('load'));
    await second;
    await Promise.resolve();

    expect(probe).toHaveBeenCalledTimes(1);
    expect(loader.getCapability('cdn.test')).toBe('ok');
    expect(loader.getCapabilityForUrl('https://cdn.test/a.png')).toBe('ok');
  });

  it('探测函数抛错时能力记为 unknown 且加载不受影响', async () => {
    const images = captureImages();
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({ a: 'https://cdn.test/a.png' }),
      probeCors: () => Promise.reject(new Error('network down')),
    });

    const pending = loader.loadImage('a', 'portrait');
    images[0]?.dispatchEvent(new Event('load'));
    await expect(pending).resolves.toBeDefined();
    await Promise.resolve();
    await Promise.resolve();

    expect(loader.getCapability('cdn.test')).toBe('unknown');
  });

  it('setCapability 覆盖记忆并大小写归一', () => {
    const loader = new AssetLoader({ doc: document, resolver: createResolver({}) });
    loader.setCapability('CDN.Test', 'blocked');
    expect(loader.getCapability('cdn.test')).toBe('blocked');
    expect(loader.getCapabilityForUrl('https://cdn.test/x.png')).toBe('blocked');
  });

  it('loadElement 解析失败返回 null，成功则返回带 src 的音频元素', () => {
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({
        'bgm-1': 'https://cdn.test/bgm.mp3',
      }),
    });

    expect(loader.loadElement('missing', 'bgm')).toBeNull();

    const element = loader.loadElement('bgm-1', 'bgm');
    expect(element).not.toBeNull();
    expect(element?.src).toBe('https://cdn.test/bgm.mp3');
    expect(element?.preload).toBe('auto');
    expect(element?.getAttribute('crossorigin')).toBeNull();
  });

  it('超时以 timeout 原因拒绝', async () => {
    captureImages();
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({ slow: 'https://cdn.test/slow.png' }),
      timeoutMs: 5,
      retryDelayMs: 5,
    });

    await expect(loader.loadImage('slow', 'cg')).rejects.toMatchObject({
      logicalId: 'slow',
      kind: 'cg',
      reason: 'timeout',
    });
  });

  it('domainOf 提取主机名并对相对路径返回空串', () => {
    expect(domainOf('https://CDN.example.com/a.png')).toBe('cdn.example.com');
    expect(domainOf('/assets/a.png')).toBe('');
    expect(domainOf('assets/a.png')).toBe('');
  });

  it('内存 LRU 图片缓存命中后直接复用，preloadImage 静默暖缓存不重复创建元素', async () => {
    const images = captureImages();
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({ bg1: 'https://cdn.test/bg1.png' }),
    });

    const preloadP = loader.preloadImage('bg1', 'background');
    expect(images).toHaveLength(1);
    images[0]?.dispatchEvent(new Event('load'));
    await preloadP;

    const loaded = await loader.loadImage('bg1', 'background');
    expect(images).toHaveLength(1);
    expect(loaded.src).toBe('https://cdn.test/bg1.png');
  });

  it('内存 LRU 图片缓存严格受 maxCacheSize 限制，trimCache 可主动裁剪释放显存', async () => {
    const images = captureImages();
    const loader = new AssetLoader({
      doc: document,
      maxCacheSize: 4,
      resolver: createResolver({
        bg1: 'https://cdn.test/bg1.png',
        bg2: 'https://cdn.test/bg2.png',
        bg3: 'https://cdn.test/bg3.png',
        bg4: 'https://cdn.test/bg4.png',
        bg5: 'https://cdn.test/bg5.png',
      }),
    });

    for (const id of ['bg1', 'bg2', 'bg3', 'bg4', 'bg5'] as const) {
      const p = loader.loadImage(id, 'background');
      images[images.length - 1]?.dispatchEvent(new Event('load'));
      await p;
    }
    expect(loader.getCacheSize()).toBe(4);

    // bg1 已被淘汰，重新加载需新建 img 元素
    const reload1 = loader.loadImage('bg1', 'background');
    expect(images).toHaveLength(6);
    images[images.length - 1]?.dispatchEvent(new Event('load'));
    await reload1;

    loader.trimCache(2);
    expect(loader.getCacheSize()).toBe(2);
    loader.dispose();
    expect(loader.getCacheSize()).toBe(0);
  });

  it('图片瞬时 load 失败与 timeout 均自动重试一次并成功，unresolved 不重试', async () => {
    const images = captureImages();
    const loader = new AssetLoader({
      doc: document,
      resolver: createResolver({
        flaky: 'https://cdn.test/flaky.png',
        slowThenOk: 'https://cdn.test/slow.png',
      }),
      maxRetries: 1,
      retryDelayMs: 5,
      timeoutMs: 15,
    });

    // 1. 首次 error，重试后成功
    const p1 = loader.loadImage('flaky', 'portrait');
    expect(images).toHaveLength(1);
    images[0]?.dispatchEvent(new Event('error'));
    await new Promise((r) => setTimeout(r, 15));
    expect(images).toHaveLength(2);
    images[1]?.dispatchEvent(new Event('load'));
    const img1 = await p1;
    expect(img1.src).toBe('https://cdn.test/flaky.png');

    // 2. 首次 timeout，重试后成功
    const p2 = loader.loadImage('slowThenOk', 'portrait');
    expect(images).toHaveLength(3);
    await new Promise((r) => setTimeout(r, 25));
    expect(images).toHaveLength(4);
    images[3]?.dispatchEvent(new Event('load'));
    const img2 = await p2;
    expect(img2.src).toBe('https://cdn.test/slow.png');

    // 3. unresolved 立即失败且不创建任何 Image
    const countBefore = images.length;
    await expect(loader.loadImage('missing', 'portrait')).rejects.toMatchObject({
      reason: 'unresolved',
    });
    expect(images).toHaveLength(countBefore);
    loader.dispose();
  });
});
