/**
 * 音频控制：BGM 1 路 + SFX 2 路；跨域能力允许且注入 Web Audio 时走样本级播放，
 * 否则退回原生元素。自动播放被拒只记警告并静音，绝不向 UI 抛出异常。
 */

import type { Capability } from './asset-loader';
import { createTimerClock, type TimerClock } from './internal/clock';

export interface AudioControllerOptions {
  doc?: Document;
  capability?: (url: string) => Capability;
  audioContextFactory?: () => AudioContext | null;
  clock?: TimerClock;
  audioElementFactory?: () => HTMLAudioElement;
}

export interface PlayBgmOptions {
  introUrl?: string;
  loopUrl?: string;
  fadeMs?: number;
}

export interface AudioState {
  bgm: string | null;
  sfx: string[];
  muted: boolean;
}

interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): void;
  linearRampToValueAtTime(value: number, time: number): void;
}

interface GainNodeLike {
  readonly gain: AudioParamLike;
  connect(destination: unknown): unknown;
  disconnect(): void;
}

interface BufferSourceLike {
  buffer: AudioBuffer | null;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  onended: (() => void) | null;
  connect(destination: unknown): unknown;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
}

interface WebAudioLike {
  readonly currentTime: number;
  readonly destination: unknown;
  decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer>;
  createBufferSource(): BufferSourceLike;
  createGain(): GainNodeLike;
  close?(): Promise<void>;
}

interface Playback {
  stop(fadeMs?: number): void;
  setVolume(value: number): void;
  onEnded(callback: () => void): void;
}

interface BgmEntry {
  stop(fadeMs?: number): void;
  setVolume(value: number): void;
}

interface SfxEntry {
  readonly logicalId: string;
  stop(): void;
  setVolume(value: number): void;
}

const MAX_SFX = 2;
const CROSSFADE_TAIL_MS = 200;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isThenable(value: unknown): value is Promise<unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { then?: unknown };
  return typeof candidate.then === 'function';
}

export class AudioController {
  private readonly doc: Document;
  private readonly capability: AudioControllerOptions['capability'];
  private readonly contextFactory: AudioControllerOptions['audioContextFactory'];
  private readonly clock: TimerClock;
  private readonly elementFactory: () => HTMLAudioElement;
  private readonly timers = new Set<unknown>();
  private readonly warnings: string[] = [];
  private readonly sfx: SfxEntry[] = [];
  private bgm: BgmEntry | null = null;
  private bgmLogicalId: string | null = null;
  private bgmVolume = 1;
  private sfxVolume = 1;
  private muted = false;
  private disposed = false;
  private token = 0;
  private context: WebAudioLike | null | undefined = undefined;

  constructor(options: AudioControllerOptions = {}) {
    this.doc = options.doc ?? document;
    this.capability = options.capability;
    this.contextFactory = options.audioContextFactory;
    this.clock = options.clock ?? createTimerClock(this.doc);
    this.elementFactory = options.audioElementFactory ?? (() => this.doc.createElement('audio'));
  }

  playBgm(logicalId: string, url: string | null, options: PlayBgmOptions = {}): void {
    if (this.disposed) {
      return;
    }
    this.token += 1;
    const token = this.token;
    this.detachBgm(0);
    this.bgmLogicalId = logicalId;

    const primary = options.loopUrl ?? options.introUrl ?? url;
    if (primary === null) {
      this.warn(`BGM 资源不可用，保持静音：${logicalId}`);
      return;
    }

    if (this.capabilityFor(primary) === 'ok' && this.contextFactory !== undefined) {
      void this.startWebBgm(primary, options, token).catch((error) => {
        if (this.disposed || token !== this.token) {
          return;
        }
        this.warn(`Web Audio BGM 失败，改用原生元素：${describeError(error)}`);
        this.startNativeBgm(primary, options, token);
      });
      return;
    }
    this.startNativeBgm(primary, options, token);
  }

  stopBgm(fadeMs = 0): void {
    if (this.disposed) {
      return;
    }
    this.token += 1;
    this.detachBgm(fadeMs);
    this.bgmLogicalId = null;
  }

  playSfx(logicalId: string, url: string | null): void {
    if (this.disposed) {
      return;
    }
    if (url === null) {
      this.warn(`音效资源不可用，跳过：${logicalId}`);
      return;
    }
    if (this.capabilityFor(url) === 'ok' && this.contextFactory !== undefined) {
      void this.startWebSfx(url)
        .then((playback) => {
          if (this.disposed) {
            playback.stop();
            return;
          }
          this.adoptSfx(logicalId, playback);
        })
        .catch((error) => {
          this.warn(`Web Audio 音效失败，改用原生元素：${describeError(error)}`);
          if (!this.disposed) {
            this.adoptSfx(logicalId, this.createNativeSfxPlayback(url));
          }
        });
      return;
    }
    this.adoptSfx(logicalId, this.createNativeSfxPlayback(url));
  }

  setVolume(kind: 'bgm' | 'sfx', volume: number): void {
    const value = clamp01(volume);
    if (kind === 'bgm') {
      this.bgmVolume = value;
      this.bgm?.setVolume(value);
      return;
    }
    this.sfxVolume = value;
    for (const entry of this.sfx) {
      entry.setVolume(value);
    }
  }

  getState(): AudioState {
    return {
      bgm: this.bgmLogicalId,
      sfx: this.sfx.map((entry) => entry.logicalId),
      muted: this.muted,
    };
  }

  getWarnings(): readonly string[] {
    return [...this.warnings];
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.token += 1;
    this.detachBgm(0);
    for (const entry of this.sfx) {
      entry.stop();
    }
    this.sfx.length = 0;
    for (const handle of this.timers) {
      this.clock.clearTimeout(handle);
    }
    this.timers.clear();
    const context = this.context;
    this.context = null;
    if (context !== null && context !== undefined && typeof context.close === 'function') {
      void context.close().catch(() => undefined);
    }
    this.bgmLogicalId = null;
    this.disposed = true;
  }

  private warn(message: string): void {
    this.warnings.push(message);
  }

  private capabilityFor(url: string): Capability {
    if (this.capability === undefined) {
      return 'unknown';
    }
    try {
      return this.capability(url);
    } catch {
      return 'unknown';
    }
  }

  private schedule(callback: () => void, ms: number): void {
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(handle);
      callback();
    }, ms);
    this.timers.add(handle);
  }

  private ramp(element: HTMLAudioElement, target: number, ms: number, done?: () => void): void {
    const from = clamp01(element.volume);
    const to = clamp01(target);
    if (ms <= 0) {
      element.volume = to;
      done?.();
      return;
    }
    const steps = Math.max(1, Math.ceil(ms / 30));
    let step = 0;
    const advance = (): void => {
      step += 1;
      const ratio = Math.min(1, step / steps);
      element.volume = clamp01(from + (to - from) * ratio);
      if (step < steps) {
        this.schedule(advance, 30);
      } else {
        done?.();
      }
    };
    this.schedule(advance, 30);
  }

  private safePlay(element: HTMLAudioElement): void {
    try {
      const result: unknown = element.play();
      if (isThenable(result)) {
        result.then(
          () => {
            this.muted = false;
          },
          (error: unknown) => {
            this.muted = true;
            this.warn(`自动播放受限，保持静音：${describeError(error)}`);
          },
        );
      }
    } catch (error) {
      this.muted = true;
      this.warn(`自动播放受限，保持静音：${describeError(error)}`);
    }
  }

  private detachBgm(fadeMs: number): void {
    const current = this.bgm;
    this.bgm = null;
    current?.stop(fadeMs);
  }

  private adoptBgm(token: number, entry: BgmEntry): void {
    if (this.disposed || token !== this.token) {
      entry.stop(0);
      return;
    }
    this.bgm = entry;
  }

  private startNativeBgm(primary: string, options: PlayBgmOptions, token: number): void {
    const fadeMs = options.fadeMs ?? 0;
    try {
      if (options.introUrl !== undefined && options.loopUrl !== undefined) {
        this.adoptBgm(token, this.createIntroPlayback(options.introUrl, options.loopUrl, fadeMs));
        return;
      }
      if (options.introUrl !== undefined && options.loopUrl === undefined) {
        this.adoptBgm(token, this.createIntroPlayback(options.introUrl, primary, fadeMs));
        return;
      }
      this.adoptBgm(token, this.createLoopPlayback(primary, fadeMs));
    } catch (error) {
      this.warn(`BGM 播放初始化失败：${describeError(error)}`);
    }
  }

  private createLoopPlayback(url: string, fadeMs = 0): BgmEntry {
    const element = this.elementFactory();
    element.preload = 'auto';
    element.loop = true;
    element.src = url;
    element.volume = fadeMs > 0 ? 0 : this.bgmVolume;
    this.safePlay(element);
    if (fadeMs > 0) {
      this.ramp(element, this.bgmVolume, fadeMs);
    }
    return {
      stop: (stopFadeMs = 0) => {
        if (stopFadeMs <= 0) {
          element.pause();
          return;
        }
        this.ramp(element, 0, stopFadeMs, () => {
          element.pause();
        });
      },
      setVolume: (value) => {
        element.volume = clamp01(value);
      },
    };
  }

  private createIntroPlayback(introUrl: string, loopUrl: string, fadeMs = 0): BgmEntry {
    const intro = this.elementFactory();
    intro.preload = 'auto';
    intro.src = introUrl;
    intro.volume = fadeMs > 0 ? 0 : this.bgmVolume;

    const loop = this.elementFactory();
    loop.preload = 'auto';
    loop.loop = true;
    loop.src = loopUrl;
    loop.volume = 0;

    let switched = false;
    let stopped = false;

    const onTimeUpdate = (): void => {
      if (switched || stopped) {
        return;
      }
      const duration = intro.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        return;
      }
      if (duration - intro.currentTime > 0.2) {
        return;
      }
      switched = true;
      this.safePlay(loop);
      this.ramp(loop, this.bgmVolume, CROSSFADE_TAIL_MS);
      this.ramp(intro, 0, CROSSFADE_TAIL_MS, () => {
        intro.pause();
      });
    };

    intro.addEventListener('timeupdate', onTimeUpdate);
    this.safePlay(intro);
    if (fadeMs > 0) {
      this.ramp(intro, this.bgmVolume, fadeMs);
    }

    return {
      stop: (stopFadeMs = 0) => {
        if (stopped) {
          return;
        }
        stopped = true;
        intro.removeEventListener('timeupdate', onTimeUpdate);
        const finish = (): void => {
          intro.pause();
          loop.pause();
        };
        if (stopFadeMs <= 0) {
          finish();
          return;
        }
        this.ramp(intro, 0, stopFadeMs, finish);
        this.ramp(loop, 0, stopFadeMs);
      },
      setVolume: (value) => {
        const clamped = clamp01(value);
        if (!switched) {
          intro.volume = clamped;
        } else {
          loop.volume = clamped;
        }
      },
    };
  }

  private createNativeSfxPlayback(url: string): Playback {
    const element = this.elementFactory();
    element.preload = 'auto';
    element.src = url;
    element.volume = this.sfxVolume;

    const stop = (): void => {
      element.removeEventListener('ended', handleEnded);
      element.pause();
    };
    const handleEnded = (): void => {
      element.removeEventListener('ended', handleEnded);
      listeners.forEach((callback) => {
        callback();
      });
      listeners.length = 0;
    };
    const listeners: Array<() => void> = [];

    this.safePlay(element);

    return {
      stop,
      setVolume: (value) => {
        element.volume = clamp01(value);
      },
      onEnded: (callback) => {
        listeners.push(callback);
        element.addEventListener('ended', handleEnded);
      },
    };
  }

  private createWebPlayback(
    context: WebAudioLike,
    buffer: AudioBuffer,
    loop: boolean,
    volume: number,
  ): Playback & { start(): void; fadeTo(value: number, ms: number): void } {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    const gain = context.createGain();
    gain.gain.value = clamp01(volume);
    source.connect(gain);
    gain.connect(context.destination);

    let started = false;
    let stopped = false;
    let endedCallback: (() => void) | null = null;
    source.onended = () => {
      endedCallback?.();
    };

    const stop = (fadeMs = 0): void => {
      if (stopped) {
        return;
      }
      stopped = true;
      try {
        if (fadeMs > 0) {
          const now = context.currentTime;
          gain.gain.setValueAtTime(gain.gain.value, now);
          gain.gain.linearRampToValueAtTime(0, now + fadeMs / 1000);
          source.stop(now + fadeMs / 1000);
        } else {
          source.stop();
        }
      } catch {
        // 已停止或上下文关闭，忽略。
      }
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // 节点可能已断开，忽略。
      }
    };

    return {
      start() {
        if (started || stopped) {
          return;
        }
        started = true;
        source.start();
      },
      stop,
      setVolume: (value) => {
        gain.gain.value = clamp01(value);
      },
      fadeTo: (value, ms) => {
        if (ms <= 0) {
          gain.gain.value = clamp01(value);
          return;
        }
        const now = context.currentTime;
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(clamp01(value), now + ms / 1000);
      },
      onEnded: (callback) => {
        endedCallback = callback;
      },
    };
  }

  private ensureContext(): WebAudioLike | null {
    if (this.context !== undefined) {
      return this.context;
    }
    if (this.contextFactory === undefined) {
      this.context = null;
      return null;
    }
    try {
      const context = this.contextFactory();
      this.context = context === null ? null : (context as unknown as WebAudioLike);
    } catch {
      this.context = null;
    }
    return this.context;
  }

  private async loadBuffer(url: string): Promise<AudioBuffer> {
    const context = this.ensureContext();
    if (context === null) {
      throw new Error('音频上下文不可用');
    }
    if (typeof fetch !== 'function') {
      throw new Error('fetch 不可用');
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = await response.arrayBuffer();
    return context.decodeAudioData(data);
  }

  private async startWebBgm(
    primary: string,
    options: PlayBgmOptions,
    token: number,
  ): Promise<void> {
    const context = this.ensureContext();
    if (context === null) {
      throw new Error('音频上下文不可用');
    }
    const loopBuffer = await this.loadBuffer(primary);
    const introBuffer =
      options.introUrl !== undefined && options.loopUrl !== undefined
        ? await this.loadBuffer(options.introUrl)
        : null;
    if (this.disposed || token !== this.token) {
      return;
    }

    if (introBuffer !== null) {
      const fadeMs = options.fadeMs ?? 0;
      const loopPlayback = this.createWebPlayback(context, loopBuffer, true, 0);
      const introPlayback = this.createWebPlayback(
        context,
        introBuffer,
        false,
        fadeMs > 0 ? 0 : this.bgmVolume,
      );
      introPlayback.onEnded(() => {
        if (!this.disposed && token === this.token) {
          loopPlayback.start();
          loopPlayback.fadeTo(this.bgmVolume, CROSSFADE_TAIL_MS);
        }
      });
      introPlayback.start();
      if (fadeMs > 0) {
        introPlayback.fadeTo(this.bgmVolume, fadeMs);
      }
      this.adoptBgm(token, {
        stop: (stopFadeMs = 0) => {
          introPlayback.stop(stopFadeMs);
          loopPlayback.stop(stopFadeMs);
        },
        setVolume: (value) => {
          loopPlayback.setVolume(value);
        },
      });
      return;
    }

    const fadeMs = options.fadeMs ?? 0;
    const playback = this.createWebPlayback(
      context,
      loopBuffer,
      true,
      fadeMs > 0 ? 0 : this.bgmVolume,
    );
    playback.start();
    if (fadeMs > 0) {
      playback.fadeTo(this.bgmVolume, fadeMs);
    }
    this.adoptBgm(token, {
      stop: (stopFadeMs = 0) => {
        playback.stop(stopFadeMs);
      },
      setVolume: (value) => {
        playback.setVolume(value);
      },
    });
  }

  private async startWebSfx(url: string): Promise<Playback> {
    const context = this.ensureContext();
    if (context === null) {
      throw new Error('音频上下文不可用');
    }
    const buffer = await this.loadBuffer(url);
    if (this.disposed) {
      throw new Error('控制器已销毁');
    }
    const playback = this.createWebPlayback(context, buffer, false, this.sfxVolume);
    playback.start();
    return playback;
  }

  private adoptSfx(logicalId: string, playback: Playback): void {
    if (this.disposed) {
      playback.stop();
      return;
    }
    while (this.sfx.length >= MAX_SFX) {
      const oldest = this.sfx.shift();
      if (oldest !== undefined) {
        oldest.stop();
        this.warn(`音效并发超限，淘汰最旧：${oldest.logicalId}`);
      }
    }
    const entry: SfxEntry = {
      logicalId,
      stop: () => {
        playback.stop();
      },
      setVolume: (value) => {
        playback.setVolume(value);
      },
    };
    playback.onEnded(() => {
      const index = this.sfx.indexOf(entry);
      if (index >= 0) {
        this.sfx.splice(index, 1);
      }
    });
    this.sfx.push(entry);
  }
}
