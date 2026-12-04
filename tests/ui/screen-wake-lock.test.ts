// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest';
import { createScreenWakeLock } from '../../src/ui/screen-wake-lock';

describe('createScreenWakeLock（双保险防息屏，零音频冲突）', () => {
  it('支持原生 Screen Wake Lock 时优先使用 native，不创建兜底 video，且 release/竞态释放干净', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const releaseSpy = vi.fn(async () => undefined);
    const releaseHandlers: Array<() => void> = [];
    const sentinel = {
      released: false,
      release: releaseSpy,
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === 'release') releaseHandlers.push(cb);
      }),
      removeEventListener: vi.fn(),
    };
    const requestSpy = vi.fn(async () => sentinel);
    const fakeWin = {
      navigator: { wakeLock: { request: requestSpy } },
      setInterval: window.setInterval.bind(window),
      clearInterval: window.clearInterval.bind(window),
    } as unknown as Window;

    const wl = createScreenWakeLock({ doc: document, win: fakeWin, container });
    const mode = await wl.acquire();
    expect(mode).toBe('native');
    expect(wl.getMode()).toBe('native');
    expect(requestSpy).toHaveBeenCalledWith('screen');
    expect(container.querySelector('video')).toBeNull();

    // 系统锁屏释放后，模式归 none，可再次重申请
    sentinel.released = true;
    for (const cb of releaseHandlers) cb();
    expect(wl.getMode()).toBe('none');

    sentinel.released = false;
    expect(await wl.acquire()).toBe('native');
    expect(requestSpy).toHaveBeenCalledTimes(2);

    wl.release();
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(wl.getMode()).toBe('none');
    wl.dispose();
    container.remove();
  });

  it('原生 wakeLock 不可用或被局域网纯 HTTP 拒绝时，自动降级为无音频轨静音 video-fallback 并在 release 时释放轨道', async () => {
    const container = document.createElement('div');
    const viewport = document.createElement('div');
    viewport.className = 'ark-player-viewport';
    container.appendChild(viewport);
    document.body.appendChild(container);

    const stopTrackSpy = vi.fn();
    const fakeStream = {
      getTracks: () => [{ kind: 'video', stop: stopTrackSpy }],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const fakeCtx = {
      fillStyle: '#000000',
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const origCreateElement = document.createElement.bind(document);
    let playAttempts = 0;
    const playSpy = vi.fn(() => {
      playAttempts += 1;
      if (playAttempts === 1) {
        return Promise.reject(new Error('NotAllowedError'));
      }
      return Promise.resolve();
    });
    const pauseSpy = vi.fn();

    const createElSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === 'canvas') {
        (el as unknown as { getContext: () => CanvasRenderingContext2D }).getContext = () =>
          fakeCtx;
        (el as unknown as { captureStream: () => MediaStream }).captureStream = () => fakeStream;
      } else if (tag === 'video') {
        let assignedSrc: MediaProvider | null = null;
        Object.defineProperty(el, 'srcObject', {
          get: () => assignedSrc,
          set: (val: MediaProvider | null) => {
            assignedSrc = val;
          },
          configurable: true,
        });
        (el as unknown as { play: () => Promise<void> }).play = playSpy;
        (el as unknown as { pause: () => void }).pause = pauseSpy;
      }
      return el;
    }) as typeof document.createElement);

    try {
      const fakeWin = {
        navigator: {
          wakeLock: {
            request: vi.fn(async () => {
              throw new Error('SecurityError');
            }),
          },
        },
        setInterval: window.setInterval.bind(window),
        clearInterval: window.clearInterval.bind(window),
      } as unknown as Window;

      const wl = createScreenWakeLock({ doc: document, win: fakeWin, container });

      // 第 1 次（非手势 autoplay 拦截）应优雅回滚，不留残留 video
      expect(await wl.acquire()).toBe('none');
      expect(container.querySelector('.ark-sp-wakelock-video')).toBeNull();

      // 用户点击后 retryOnUserGesture 成功拉起纯视频静音兜底，且置于 viewport 之前
      wl.retryOnUserGesture();
      await new Promise((r) => setTimeout(r, 20));
      expect(wl.getMode()).toBe('video-fallback');

      const video = container.querySelector<HTMLVideoElement>('.ark-sp-wakelock-video');
      expect(video).not.toBeNull();
      expect(container.firstChild).toBe(video);
      expect(video?.muted).toBe(true);
      expect(video?.defaultMuted).toBe(true);
      expect(video?.volume).toBe(0);
      expect(video?.getAttribute('playsinline')).toBe('');
      expect(video?.getAttribute('disableremoteplayback')).toBe('');
      expect(video?.getAttribute('aria-hidden')).toBe('true');

      // release 彻底清理 video 与 MediaStreamTrack
      wl.release();
      expect(pauseSpy).toHaveBeenCalled();
      expect(stopTrackSpy).toHaveBeenCalled();
      expect(container.querySelector('.ark-sp-wakelock-video')).toBeNull();
      expect(wl.getMode()).toBe('none');
      wl.dispose();
    } finally {
      createElSpy.mockRestore();
      container.remove();
    }
  });
});
