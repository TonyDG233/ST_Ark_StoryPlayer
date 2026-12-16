/**
 * 资源加载器：元素直连优先，按域名记忆跨域能力，不因能力探测失败而中断显示。
 * 图片一律创建独立元素且只设置 src / decoding；不在这里读取画布像素。
 */

import { createTimerClock, type TimerClock } from './internal/clock';

export type Capability = 'ok' | 'blocked' | 'unknown';

export type AssetKind = 'portrait' | 'background' | 'cg' | 'item' | 'avatar' | 'bgm' | 'sfx';

export interface AssetResolver {
  resolve(logicalId: string, kind: AssetKind): string | null;
}

export interface LoadedImage {
  src: string;
  el: HTMLImageElement;
  capability: Capability;
}

export interface AssetLoaderOptions {
  resolver: AssetResolver;
  doc?: Document;
  probeCors?: (url: string) => Promise<Capability>;
  timeoutMs?: number;
  clock?: TimerClock;
  /** 内存已解码图片 LRU 上限（默认桌面 48、移动端 28，控制显存占用）。 */
  maxCacheSize?: number;
  /** 图片加载遇到 load/timeout 失败时的最大重试次数（默认 1 次，不重试 unresolved/disposed）。 */
  maxRetries?: number;
  /** 图片重试前的短退避等待时长（毫秒，默认 700ms）。 */
  retryDelayMs?: number;
}

export type AssetErrorReason = 'unresolved' | 'load' | 'timeout' | 'disposed';

/** 资源加载失败：携带足够的上下文供上层选择回退等级。 */
export class AssetLoadError extends Error {
  readonly logicalId: string;
  readonly kind: AssetKind;
  readonly url: string | null;
  readonly reason: AssetErrorReason;

  constructor(logicalId: string, kind: AssetKind, url: string | null, reason: AssetErrorReason) {
    const target = url === null ? '未解析到 URL' : url;
    super(`资源加载失败（${kind}）：${logicalId}，${target} [${reason}]`);
    this.name = 'AssetLoadError';
    this.logicalId = logicalId;
    this.kind = kind;
    this.url = url;
    this.reason = reason;
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_IMAGE_MAX_RETRIES = 1;
const DEFAULT_IMAGE_RETRY_DELAY_MS = 700;
const DESKTOP_MAX_IMAGE_CACHE_SIZE = 48;
const MOBILE_MAX_IMAGE_CACHE_SIZE = 28;

function resolveDefaultMaxImageCacheSize(doc: Document): number {
  try {
    if (doc.defaultView?.matchMedia?.('(pointer: coarse)').matches === true) {
      return MOBILE_MAX_IMAGE_CACHE_SIZE;
    }
  } catch {
    // 忽略 matchMedia 不可用
  }
  return DESKTOP_MAX_IMAGE_CACHE_SIZE;
}

/** 能力记忆按域名归档；相对 URL 归入空域名（同源）。 */
export function domainOf(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  return '';
}

function isCapability(value: unknown): value is Capability {
  return value === 'ok' || value === 'blocked' || value === 'unknown';
}

export class AssetLoader {
  private readonly doc: Document;
  private readonly resolver: AssetResolver;
  private readonly probe: AssetLoaderOptions['probeCors'];
  private readonly timeoutMs: number;
  private readonly maxCacheSize: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly clock: TimerClock;
  private readonly capabilities = new Map<string, Capability>();
  private readonly probes = new Map<string, Promise<Capability>>();
  private readonly imageCache = new Map<string, HTMLImageElement>();
  private readonly imageInflight = new Map<string, Promise<HTMLImageElement>>();
  private disposed = false;

  constructor(options: AssetLoaderOptions) {
    this.doc = options.doc ?? document;
    this.resolver = options.resolver;
    this.probe = options.probeCors;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxCacheSize = Math.max(
      4,
      Math.trunc(options.maxCacheSize ?? resolveDefaultMaxImageCacheSize(this.doc)),
    );
    this.maxRetries = Math.max(0, Math.trunc(options.maxRetries ?? DEFAULT_IMAGE_MAX_RETRIES));
    this.retryDelayMs = Math.max(
      0,
      Math.trunc(options.retryDelayMs ?? DEFAULT_IMAGE_RETRY_DELAY_MS),
    );
    this.clock = options.clock ?? createTimerClock(this.doc);
  }

  getCapability(domain: string): Capability {
    return this.capabilities.get(domain.toLowerCase()) ?? 'unknown';
  }

  setCapability(domain: string, value: Capability): void {
    this.capabilities.set(domain.toLowerCase(), value);
  }

  /** 便捷方法：直接按 URL 查询其域名对应的能力。 */
  getCapabilityForUrl(url: string): Capability {
    return this.getCapability(domainOf(url));
  }

  /** 只做逻辑 id → URL 解析，不发起加载；供背景/音频等元素直连路径使用。 */
  resolveUrl(logicalId: string, kind: AssetKind): string | null {
    try {
      return this.resolver.resolve(logicalId, kind);
    } catch {
      return null;
    }
  }

  /**
   * 加载图片元素（内置 LRU 已解码内存缓存与在途请求去重）。
   * 失败一律 reject `AssetLoadError`，由上层决定回退，不在本层吞掉。
   */
  async loadImage(
    logicalId: string,
    kind: 'portrait' | 'background' | 'cg' | 'item' | 'avatar',
  ): Promise<HTMLImageElement> {
    if (this.disposed) {
      throw new AssetLoadError(logicalId, kind, null, 'disposed');
    }
    const url = this.resolveUrl(logicalId, kind);
    if (url === null) {
      throw new AssetLoadError(logicalId, kind, null, 'unresolved');
    }

    const cacheKey = `${kind}:${url}`;
    const cached = this.imageCache.get(cacheKey);
    if (cached !== undefined) {
      // LRU 提权至最新位置；未挂入文档流时零拷贝复用，已挂入文档流时 clone 防止同图双槽抢节点。
      this.imageCache.delete(cacheKey);
      this.imageCache.set(cacheKey, cached);
      return cached.isConnected ? (cached.cloneNode(false) as HTMLImageElement) : cached;
    }

    const existingFlight = this.imageInflight.get(cacheKey);
    if (existingFlight !== undefined) {
      const master = await existingFlight;
      if (this.disposed) {
        throw new AssetLoadError(logicalId, kind, url, 'disposed');
      }
      return master.isConnected ? (master.cloneNode(false) as HTMLImageElement) : master;
    }

    this.maybeProbe(url);

    const flight = (async (): Promise<HTMLImageElement> => {
      let lastError: unknown;
      for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
        if (this.disposed) {
          throw new AssetLoadError(logicalId, kind, url, 'disposed');
        }
        try {
          const el = await this.loadImageOnce(logicalId, kind, url);
          if (!this.disposed) {
            this.rememberDecodedImage(cacheKey, el);
          }
          return el;
        } catch (error) {
          lastError = error;
          const retryable =
            error instanceof AssetLoadError &&
            (error.reason === 'timeout' || error.reason === 'load');
          if (!retryable || attempt >= this.maxRetries || this.disposed) {
            throw error;
          }
          await this.sleepBeforeRetry();
        }
      }
      throw lastError;
    })();

    this.imageInflight.set(cacheKey, flight);
    try {
      return await flight;
    } finally {
      if (this.imageInflight.get(cacheKey) === flight) {
        this.imageInflight.delete(cacheKey);
      }
    }
  }

  /** 静默预载并解码图片至内存 LRU 缓存，绝不抛错。 */
  async preloadImage(
    logicalId: string,
    kind: 'portrait' | 'background' | 'cg' | 'item' | 'avatar',
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      await this.loadImage(logicalId, kind);
    } catch {
      // 预载失败静默忽略，真正渲染时走既有降级告警路径。
    }
  }

  /** 按 LRU 裁剪已解码图片内存缓存（退出剧场或切换长楼层时释放显存）。 */
  trimCache(maxEntries: number): void {
    const limit = Math.max(0, Math.trunc(maxEntries));
    while (this.imageCache.size > limit) {
      const oldestKey = this.imageCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.imageCache.delete(oldestKey);
    }
  }

  /** 当前已缓存的解码图片数量（供诊断与测试使用）。 */
  getCacheSize(): number {
    return this.imageCache.size;
  }

  private rememberDecodedImage(cacheKey: string, el: HTMLImageElement): void {
    if (this.imageCache.has(cacheKey)) {
      this.imageCache.delete(cacheKey);
    } else {
      while (this.imageCache.size >= this.maxCacheSize) {
        const oldestKey = this.imageCache.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.imageCache.delete(oldestKey);
      }
    }
    this.imageCache.set(cacheKey, el);
  }

  /**
   * 音频元素直连；解析不到 URL 时返回 null，不抛错。是否播放由音频控制器决定。
   */
  loadElement(logicalId: string, kind: 'bgm' | 'sfx'): HTMLAudioElement | null {
    const url = this.resolveUrl(logicalId, kind);
    if (url === null) {
      return null;
    }
    const el = this.createAudioElement();
    el.preload = 'auto';
    el.src = url;
    this.maybeProbe(url);
    return el;
  }

  dispose(): void {
    this.disposed = true;
    this.probes.clear();
    this.capabilities.clear();
    this.imageCache.clear();
    this.imageInflight.clear();
  }

  private createAudioElement(): HTMLAudioElement {
    const view = this.doc.defaultView;
    const ctor = view?.Audio;
    if (typeof ctor === 'function') {
      try {
        return new ctor();
      } catch {
        // 宿主 Audio 构造不可用时退回通用元素创建。
      }
    }
    return this.doc.createElement('audio');
  }

  /** 仅在显式注入探测函数时调用，且同一域名只探测一次。 */
  private maybeProbe(url: string): void {
    if (this.probe === undefined || this.disposed) {
      return;
    }
    const domain = domainOf(url);
    if (this.capabilities.has(domain) || this.probes.has(domain)) {
      return;
    }

    let pending: Promise<Capability>;
    try {
      pending = Promise.resolve(this.probe(url));
    } catch {
      pending = Promise.resolve('unknown');
    }

    const normalized = pending
      .then((value) => (isCapability(value) ? value : 'unknown'))
      .catch<Capability>(() => 'unknown')
      .then((value) => {
        if (!this.disposed && !this.capabilities.has(domain)) {
          this.capabilities.set(domain, value);
        }
        this.probes.delete(domain);
        return value;
      });
    this.probes.set(domain, normalized);
    void normalized;
  }

  private async loadImageOnce(
    logicalId: string,
    kind: 'portrait' | 'background' | 'cg' | 'item' | 'avatar',
    url: string,
  ): Promise<HTMLImageElement> {
    const el = this.doc.createElement('img');
    el.decoding = 'async';
    el.alt = '';
    const settled = this.waitForImage(el, logicalId, kind, url);
    el.src = url;
    await settled;
    if (typeof el.decode === 'function') {
      try {
        await el.decode();
      } catch {
        // 部分测试环境或 SVG 场景下 decode 不可用时不影响已完成的 load。
      }
    }
    return el;
  }

  private sleepBeforeRetry(): Promise<void> {
    if (this.retryDelayMs <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.clock.setTimeout(() => {
        resolve();
      }, this.retryDelayMs);
    });
  }

  private waitForImage(
    el: HTMLImageElement,
    logicalId: string,
    kind: AssetKind,
    url: string,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: unknown = null;

      const cleanup = (): void => {
        el.removeEventListener('load', onLoad);
        el.removeEventListener('error', onError);
        if (timer !== null) {
          this.clock.clearTimeout(timer);
          timer = null;
        }
      };
      const succeed = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve();
      };
      const fail = (reason: AssetErrorReason): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(new AssetLoadError(logicalId, kind, url, reason));
      };
      const onLoad = (): void => {
        succeed();
      };
      const onError = (): void => {
        fail('load');
      };

      el.addEventListener('load', onLoad);
      el.addEventListener('error', onError);

      if (this.timeoutMs > 0) {
        timer = this.clock.setTimeout(() => {
          fail('timeout');
        }, this.timeoutMs);
      }
    });
  }
}
