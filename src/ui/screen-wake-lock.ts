/**
 * 移动端剧场防息屏控制器（双保险、零音频冲突）：
 * 1. 优先使用原生 Screen Wake Lock API（`navigator.wakeLock.request('screen')`），
 *    在 HTTPS 与本地 `127.0.0.1` / `localhost` 下零媒体开销生效，切回前台自动重申请；
 * 2. 仅当原生 API 不可用或被安全上下文拒绝（例如局域网纯 HTTP `http://192.168.x.x`）时，
 *    降级启用纯视频轨静音保活流（`canvas.captureStream(1)`，0 音频轨 + `muted` + `volume=0` +
 *    `disableRemotePlayback`），满足 Chromium `VideoWakeLock` 面积与可见性门槛且置于视口底层的纯黑之后，
 *    绝不抢占系统 AudioFocus、不干扰 BGM/SFX 正常播放。
 */

export type ScreenWakeLockMode = 'none' | 'native' | 'video-fallback';

export interface ScreenWakeLockOptions {
  readonly doc: Document;
  readonly win: Window | null;
  readonly container: HTMLElement;
  readonly onModeChange?: (mode: ScreenWakeLockMode, reason: string) => void;
}

export interface ScreenWakeLockController {
  acquire(): Promise<ScreenWakeLockMode>;
  retryOnUserGesture(): void;
  release(): void;
  getMode(): ScreenWakeLockMode;
  dispose(): void;
}

interface WakeLockSentinelLike {
  readonly released?: boolean;
  release?: () => Promise<void> | void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  readonly wakeLock?: {
    request?: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

type WakeLockApi = NonNullable<NavigatorWithWakeLock['wakeLock']>;

function resolveWakeLockApi(win: Window | null): WakeLockApi | null {
  try {
    const hostNav = win?.navigator as NavigatorWithWakeLock | undefined;
    if (typeof hostNav?.wakeLock?.request === 'function') {
      return hostNav.wakeLock;
    }
  } catch {
    // 忽略受限窗口读取 navigator 异常
  }
  try {
    const globalNav = (globalThis as { navigator?: NavigatorWithWakeLock }).navigator;
    if (typeof globalNav?.wakeLock?.request === 'function') {
      return globalNav.wakeLock;
    }
  } catch {
    // 忽略无 navigator 环境
  }
  return null;
}

export function createScreenWakeLock(options: ScreenWakeLockOptions): ScreenWakeLockController {
  const { doc, win, container, onModeChange } = options;

  let disposed = false;
  let desired = false;
  let seq = 0;
  let mode: ScreenWakeLockMode = 'none';

  let nativeSentinel: WakeLockSentinelLike | null = null;
  let nativeReleaseListener: (() => void) | null = null;

  let fallbackVideo: HTMLVideoElement | null = null;
  let fallbackStream: MediaStream | null = null;
  let fallbackTickTimer: ReturnType<typeof setInterval> | null = null;

  function setMode(next: ScreenWakeLockMode, reason: string): void {
    if (mode === next) return;
    mode = next;
    onModeChange?.(next, reason);
  }

  function clearNativeSentinel(callRelease: boolean): void {
    const sentinel = nativeSentinel;
    const listener = nativeReleaseListener;
    nativeSentinel = null;
    nativeReleaseListener = null;
    if (sentinel === null) return;
    try {
      if (listener !== null) {
        sentinel.removeEventListener?.('release', listener);
      }
    } catch {
      // 忽略解绑异常
    }
    if (callRelease && sentinel.released !== true) {
      try {
        void Promise.resolve(sentinel.release?.()).catch(() => {
          // 忽略释放异常
        });
      } catch {
        // 忽略释放异常
      }
    }
  }

  function clearVideoFallback(): void {
    if (fallbackTickTimer !== null) {
      clearInterval(fallbackTickTimer);
      fallbackTickTimer = null;
    }
    if (fallbackVideo !== null) {
      try {
        fallbackVideo.pause();
      } catch {
        // 忽略暂停异常
      }
      try {
        fallbackVideo.srcObject = null;
      } catch {
        // 忽略清空媒体源异常
      }
      fallbackVideo.remove();
      fallbackVideo = null;
    }
    if (fallbackStream !== null) {
      try {
        for (const track of fallbackStream.getTracks()) {
          track.stop();
        }
      } catch {
        // 忽略停止轨道异常
      }
      fallbackStream = null;
    }
  }

  async function tryStartVideoFallback(token: number): Promise<boolean> {
    if (disposed || !desired || token !== seq) {
      return false;
    }
    // 已有运行中的纯视频保活流：直接尝试恢复播放即可，不重复创建轨道
    if (fallbackVideo !== null && fallbackStream !== null) {
      try {
        if (fallbackVideo.paused) {
          await fallbackVideo.play();
        }
        if (disposed || !desired || token !== seq) {
          clearVideoFallback();
          return false;
        }
        setMode('video-fallback', 'video-resumed');
        return true;
      } catch {
        clearVideoFallback();
        return false;
      }
    }

    let canvas: HTMLCanvasElement;
    let ctx: CanvasRenderingContext2D | null;
    try {
      canvas = doc.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      if (typeof canvas.captureStream !== 'function') {
        return false;
      }
      ctx = canvas.getContext('2d');
      if (ctx === null) {
        return false;
      }
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 16, 16);
    } catch {
      return false;
    }

    let stream: MediaStream;
    try {
      stream = canvas.captureStream(1);
    } catch {
      return false;
    }

    const video = doc.createElement('video');
    video.className = 'ark-sp-wakelock-video';
    // 严格在绑定媒体源与 play() 前配置全套静音与内联属性，零音频焦点抢占、iOS 绝不弹原生播放器
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.loop = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.disableRemotePlayback = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('disablepictureinpicture', '');
    video.setAttribute('disableremoteplayback', '');
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;

    try {
      video.srcObject = stream;
    } catch {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // 忽略
        }
      }
      return false;
    }

    container.insertBefore(video, container.firstChild);
    fallbackVideo = video;
    fallbackStream = stream;

    try {
      await video.play();
    } catch {
      clearVideoFallback();
      return false;
    }

    if (disposed || !desired || token !== seq) {
      clearVideoFallback();
      return false;
    }

    // 每秒翻转 1 像素保证帧泵活跃，防止移动端解码器判定静止帧而提前释放 VideoWakeLock
    let toggle = false;
    fallbackTickTimer = setInterval(() => {
      if (disposed || !desired || ctx === null) return;
      toggle = !toggle;
      try {
        ctx.fillStyle = toggle ? '#010101' : '#000000';
        ctx.fillRect(0, 0, 1, 1);
      } catch {
        // 忽略画布绘制异常
      }
    }, 1000);

    setMode('video-fallback', 'video-fallback-started');
    return true;
  }

  async function acquire(): Promise<ScreenWakeLockMode> {
    if (disposed) return 'none';
    desired = true;
    const token = ++seq;

    // 原生锁仍处于活跃态时直接复用
    if (nativeSentinel !== null && nativeSentinel.released !== true) {
      clearVideoFallback();
      setMode('native', 'native-reused');
      return 'native';
    }

    const wakeLockApi = resolveWakeLockApi(win);
    const requestFn = wakeLockApi?.request;
    if (wakeLockApi !== null && typeof requestFn === 'function') {
      try {
        const sentinel = await requestFn.call(wakeLockApi, 'screen');
        if (disposed || !desired || token !== seq) {
          try {
            void Promise.resolve(sentinel.release?.()).catch(() => {
              // 忽略竞态释放异常
            });
          } catch {
            // 忽略
          }
          return mode;
        }
        clearVideoFallback();
        clearNativeSentinel(false);
        nativeSentinel = sentinel;
        const onReleased = (): void => {
          if (nativeSentinel === sentinel) {
            nativeSentinel = null;
            nativeReleaseListener = null;
            if (mode === 'native') {
              setMode('none', 'native-released-by-system');
            }
          }
        };
        nativeReleaseListener = onReleased;
        try {
          sentinel.addEventListener?.('release', onReleased);
        } catch {
          // 忽略事件监听不支持
        }
        setMode('native', 'native-acquired');
        return 'native';
      } catch {
        // 安全上下文受限（如局域网纯 HTTP）或临时拒绝：自动转入无音频轨视频兜底
      }
    }

    const fallbackOk = await tryStartVideoFallback(token);
    if (!fallbackOk && token === seq && !disposed) {
      setMode('none', 'unavailable');
    }
    return mode;
  }

  function retryOnUserGesture(): void {
    if (disposed || !desired) return;
    if (mode === 'native' && nativeSentinel !== null && nativeSentinel.released !== true) {
      return;
    }
    if (mode === 'video-fallback' && fallbackVideo !== null && !fallbackVideo.paused) {
      return;
    }
    void acquire();
  }

  function release(): void {
    desired = false;
    seq += 1;
    clearNativeSentinel(true);
    clearVideoFallback();
    setMode('none', 'released');
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    release();
  }

  return {
    acquire,
    retryOnUserGesture,
    release,
    getMode: () => mode,
    dispose,
  };
}
