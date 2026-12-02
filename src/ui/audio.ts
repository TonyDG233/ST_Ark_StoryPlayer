/**
 * 真实 WebAudio 音频引擎（含原生 `<audio>` 降级）：
 * - 对齐 PC 2.7.91 `AudioManager` / `AudioChannel` / `m_allSoundChannels` 语义：
 *   1. BGM 支持 `intro → loop` 样本级定时无缝衔接（`introSource.start(t0)` 接 `loopSource.start(t0 + intro.duration)`）；
 *   2. 跨曲目切换按 `crossfade`/`fadeMs` 线性交叉淡出旧曲、淡入新曲；同曲（`intro`+`loop` URL 一致）仅平滑调音量；
 *   3. SFX 按命名 `channel` Map 并发混音（取消旧 `MAX_SFX=2` 硬限），支持 `loop` / `delayMs` / `stopSfx` / `setSfxChannelVolume`；
 *   4. 用户设置主音量（`masterBgm` / `masterSfx` / `muted`）与脚本音量（`PlayMusic(volume)` / `MusicVolume`）独立乘算，互不覆写；
 *   5. 自动播放受限时静默降级并记警告，用户首次手势调用 `unlock()` 自动恢复 `AudioContext`。
 */

import type { Capability } from './asset-loader';
import { createTimerClock, type TimerClock } from './internal/clock';

export interface AudioControllerOptions {
  doc?: Document;
  capability?: (url: string) => Capability;
  onCorsBlocked?: (url: string) => void;
  audioContextFactory?: () => AudioContext | null;
  clock?: TimerClock;
  audioElementFactory?: () => HTMLAudioElement;
}

export interface PlayBgmOptions {
  introUrl?: string;
  loopUrl?: string;
  fadeMs?: number;
  volume?: number;
  delayMs?: number;
}

export interface PlaySfxOptions {
  channel?: string;
  volume?: number;
  loop?: boolean;
  delayMs?: number;
}

export interface AudioState {
  bgm: string | null;
  sfx: string[];
  muted: boolean;
}

export interface AudioDiagnostics {
  readonly bgm: string | null;
  readonly introUrl: string | null;
  readonly loopUrl: string | null;
  readonly scriptBgmVolume: number;
  readonly masterBgm: number;
  readonly masterSfx: number;
  readonly muted: boolean;
  readonly autoplayBlocked: boolean;
  readonly sfxChannels: readonly string[];
  readonly backend: 'webaudio' | 'native' | 'idle';
}

interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): void;
  linearRampToValueAtTime(value: number, time: number): void;
  cancelScheduledValues?(time: number): void;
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
  readonly state?: string;
  resume?(): Promise<void>;
  decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer>;
  createBufferSource(): BufferSourceLike;
  createGain(): GainNodeLike;
  close?(): Promise<void>;
}

interface Playback {
  stop(fadeMs?: number): void;
  setVolume(value: number, fadeMs?: number): void;
  onEnded(callback: () => void): void;
}

interface BgmEntry {
  readonly introUrl: string | null;
  readonly loopUrl: string;
  stop(fadeMs?: number): void;
  setScriptVolume(value: number, fadeMs?: number): void;
  syncMaster(): void;
}

interface SfxChannelEntry {
  readonly channel: string;
  readonly logicalId: string;
  scriptVolume: number;
  stop(fadeMs?: number): void;
  setScriptVolume(value: number, fadeMs?: number): void;
  syncMaster(): void;
}

const INSTANT_THRESHOLD_MS = 10;
const CROSSFADE_TAIL_MS = 200;
/** 短单次音效禁止开启无缝循环（防止 0.1~1.5s 短脉冲循环成死机锯齿噪音）。 */
const MIN_LOOPABLE_SFX_DURATION_SEC = 2.0;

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
  private readonly onCorsBlocked: AudioControllerOptions['onCorsBlocked'];
  private readonly contextFactory: AudioControllerOptions['audioContextFactory'];
  private readonly clock: TimerClock;
  private readonly elementFactory: () => HTMLAudioElement;
  private readonly timers = new Set<unknown>();
  private readonly warnings: string[] = [];
  private readonly sfxChannels = new Map<string, SfxChannelEntry>();
  private readonly bufferCache = new Map<string, Promise<AudioBuffer>>();
  private bgm: BgmEntry | null = null;
  private bgmLogicalId: string | null = null;
  private scriptBgmVolume = 1;
  private masterBgmVolume = 1;
  private masterSfxVolume = 1;
  private userMuted = false;
  private autoplayBlocked = false;
  private backend: 'webaudio' | 'native' | 'idle' = 'idle';
  private disposed = false;
  private token = 0;
  private sfxGeneration = 0;
  private readonly sfxChannelTokens = new Map<string, number>();
  private context: WebAudioLike | null | undefined = undefined;
  private masterBgmGain: GainNodeLike | null = null;
  private masterSfxGain: GainNodeLike | null = null;

  constructor(options: AudioControllerOptions = {}) {
    this.doc = options.doc ?? document;
    this.capability = options.capability;
    this.onCorsBlocked = options.onCorsBlocked;
    this.contextFactory = options.audioContextFactory;
    this.clock = options.clock ?? createTimerClock(this.doc);
    this.elementFactory = options.audioElementFactory ?? (() => this.doc.createElement('audio'));
  }

  private effectiveMasterBgm(): number {
    return this.userMuted ? 0 : this.masterBgmVolume;
  }

  private effectiveMasterSfx(): number {
    return this.userMuted ? 0 : this.masterSfxVolume;
  }

  private syncAllMasterGains(): void {
    if (this.masterBgmGain !== null) {
      this.masterBgmGain.gain.value = this.effectiveMasterBgm();
    }
    if (this.masterSfxGain !== null) {
      this.masterSfxGain.gain.value = this.effectiveMasterSfx();
    }
    this.bgm?.syncMaster();
    for (const entry of this.sfxChannels.values()) {
      entry.syncMaster();
    }
  }

  unlock(): void {
    if (this.disposed) {
      return;
    }
    const ctx = this.ensureContext();
    if (ctx !== null && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().then(
        () => {
          this.autoplayBlocked = false;
        },
        () => undefined,
      );
    }
  }

  playBgm(logicalId: string, url: string | null, options: PlayBgmOptions = {}): void {
    if (this.disposed) {
      return;
    }
    const loopUrl = options.loopUrl ?? url;
    const introUrl = options.introUrl ?? null;
    const primary = loopUrl ?? introUrl;
    if (primary === null) {
      this.token += 1;
      this.detachBgm(0);
      this.bgmLogicalId = logicalId;
      this.warn(`BGM 资源不可用，保持静音：${logicalId}`);
      return;
    }

    const nextScriptVol = options.volume !== undefined ? clamp01(options.volume) : 1;
    const fadeMs = Math.max(0, options.fadeMs ?? 0);
    const delayMs =
      options.delayMs !== undefined && options.delayMs >= INSTANT_THRESHOLD_MS
        ? options.delayMs
        : 0;

    // 原版 AssetMusicInfo.IsSameAudio：intro 与 loop URL 均一致时不重播，仅平滑调音量。
    if (this.bgm !== null && this.bgm.introUrl === introUrl && this.bgm.loopUrl === primary) {
      this.bgmLogicalId = logicalId;
      this.scriptBgmVolume = nextScriptVol;
      this.bgm.setScriptVolume(nextScriptVol, fadeMs);
      return;
    }

    this.token += 1;
    const token = this.token;
    this.scriptBgmVolume = nextScriptVol;
    this.detachBgm(fadeMs);
    this.bgmLogicalId = logicalId;

    const launch = (): void => {
      if (this.disposed || token !== this.token) {
        return;
      }
      if (this.canUseWebAudio(primary)) {
        void this.startWebBgm(primary, introUrl, fadeMs, nextScriptVol, token).catch((error) => {
          if (this.disposed || token !== this.token) {
            return;
          }
          this.onCorsBlocked?.(primary);
          this.warn(`Web Audio BGM 失败，改用原生元素：${describeError(error)}`);
          this.startNativeBgm(primary, introUrl, fadeMs, nextScriptVol, token);
        });
        return;
      }
      this.startNativeBgm(primary, introUrl, fadeMs, nextScriptVol, token);
    };

    if (delayMs > 0) {
      this.schedule(launch, delayMs);
    } else {
      launch();
    }
  }

  setScriptBgmVolume(volume: number, fadeMs = 0): void {
    if (this.disposed) {
      return;
    }
    this.scriptBgmVolume = clamp01(volume);
    this.bgm?.setScriptVolume(this.scriptBgmVolume, fadeMs >= INSTANT_THRESHOLD_MS ? fadeMs : 0);
  }

  stopBgm(fadeMs = 0): void {
    if (this.disposed) {
      return;
    }
    this.token += 1;
    this.detachBgm(fadeMs >= INSTANT_THRESHOLD_MS ? fadeMs : 0);
    this.bgmLogicalId = null;
  }

  playSfx(logicalId: string, url: string | null, options: PlaySfxOptions = {}): void {
    if (this.disposed) {
      return;
    }
    if (url === null) {
      this.warn(`音效资源不可用，跳过：${logicalId}`);
      return;
    }
    const channel = options.channel ?? logicalId;
    const scriptVol = options.volume !== undefined ? clamp01(options.volume) : 1;
    const loop = options.loop === true;
    const delayMs =
      options.delayMs !== undefined && options.delayMs >= INSTANT_THRESHOLD_MS
        ? options.delayMs
        : 0;

    // 同名声道重新播放先停旧声道，并递增声道取消令牌使在途异步解码失效。
    const generation = this.sfxGeneration;
    const channelToken = (this.sfxChannelTokens.get(channel) ?? 0) + 1;
    this.sfxChannelTokens.set(channel, channelToken);
    const isStillValid = (): boolean =>
      !this.disposed &&
      generation === this.sfxGeneration &&
      this.sfxChannelTokens.get(channel) === channelToken;

    const existing = this.sfxChannels.get(channel);
    if (existing !== undefined) {
      this.sfxChannels.delete(channel);
      existing.stop(0);
    }

    const launch = (): void => {
      if (!isStillValid()) {
        return;
      }
      if (this.canUseWebAudio(url)) {
        void this.startWebSfx(url, loop, scriptVol, isStillValid)
          .then((playback) => {
            if (playback === null) {
              return;
            }
            if (!isStillValid()) {
              playback.stop(0);
              return;
            }
            this.adoptSfx(channel, logicalId, scriptVol, playback, true);
          })
          .catch((error) => {
            if (!isStillValid()) {
              return;
            }
            this.onCorsBlocked?.(url);
            this.warn(`Web Audio 音效失败，改用原生元素：${describeError(error)}`);
            if (isStillValid()) {
              this.adoptSfx(
                channel,
                logicalId,
                scriptVol,
                this.createNativeSfxPlayback(url, loop, scriptVol),
                false,
              );
            }
          });
        return;
      }
      this.adoptSfx(
        channel,
        logicalId,
        scriptVol,
        this.createNativeSfxPlayback(url, loop, scriptVol),
        false,
      );
    };

    if (delayMs > 0) {
      this.schedule(launch, delayMs);
    } else {
      launch();
    }
  }

  stopSfx(channel?: string, fadeMs = 0): void {
    if (this.disposed) {
      return;
    }
    const effectiveFade = fadeMs >= INSTANT_THRESHOLD_MS ? fadeMs : 0;
    if (channel !== undefined) {
      this.sfxChannelTokens.set(channel, (this.sfxChannelTokens.get(channel) ?? 0) + 1);
      const entry = this.sfxChannels.get(channel);
      if (entry !== undefined) {
        this.sfxChannels.delete(channel);
        entry.stop(effectiveFade);
      }
      return;
    }
    this.sfxGeneration += 1;
    this.sfxChannelTokens.clear();
    for (const [key, entry] of [...this.sfxChannels]) {
      this.sfxChannels.delete(key);
      entry.stop(effectiveFade);
    }
  }

  setSfxChannelVolume(channel: string | undefined, volume: number, fadeMs = 0): void {
    if (this.disposed) {
      return;
    }
    const clamped = clamp01(volume);
    const effectiveFade = fadeMs >= INSTANT_THRESHOLD_MS ? fadeMs : 0;
    if (channel !== undefined) {
      const entry = this.sfxChannels.get(channel);
      if (entry !== undefined) {
        entry.scriptVolume = clamped;
        entry.setScriptVolume(clamped, effectiveFade);
      }
      return;
    }
    for (const entry of this.sfxChannels.values()) {
      entry.scriptVolume = clamped;
      entry.setScriptVolume(clamped, effectiveFade);
    }
  }

  setVolume(kind: 'bgm' | 'sfx', volume: number): void {
    const value = clamp01(volume);
    if (kind === 'bgm') {
      this.masterBgmVolume = value;
    } else {
      this.masterSfxVolume = value;
    }
    this.syncAllMasterGains();
  }

  setMuted(muted: boolean): void {
    this.userMuted = muted;
    this.syncAllMasterGains();
  }

  getState(): AudioState {
    return {
      bgm: this.bgmLogicalId,
      sfx: Array.from(this.sfxChannels.values(), (entry) => entry.logicalId),
      muted: this.userMuted || this.autoplayBlocked,
    };
  }

  getDiagnostics(): AudioDiagnostics {
    return {
      bgm: this.bgmLogicalId,
      introUrl: this.bgm?.introUrl ?? null,
      loopUrl: this.bgm?.loopUrl ?? null,
      scriptBgmVolume: this.scriptBgmVolume,
      masterBgm: this.effectiveMasterBgm(),
      masterSfx: this.effectiveMasterSfx(),
      muted: this.userMuted || this.autoplayBlocked,
      autoplayBlocked: this.autoplayBlocked,
      sfxChannels: Array.from(this.sfxChannels.keys()),
      backend: this.backend,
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
    this.sfxGeneration += 1;
    this.sfxChannelTokens.clear();
    this.detachBgm(0);
    for (const entry of this.sfxChannels.values()) {
      entry.stop(0);
    }
    this.sfxChannels.clear();
    this.bufferCache.clear();
    for (const handle of this.timers) {
      this.clock.clearTimeout(handle);
    }
    this.timers.clear();
    const context = this.context;
    this.context = null;
    this.masterBgmGain = null;
    this.masterSfxGain = null;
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

  private canUseWebAudio(url: string): boolean {
    if (this.capabilityFor(url) !== 'ok') {
      return false;
    }
    if (this.contextFactory !== undefined) {
      return true;
    }
    const view = this.doc.defaultView as
      | (Window & {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        })
      | null;
    return (
      typeof view?.AudioContext === 'function' || typeof view?.webkitAudioContext === 'function'
    );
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
            this.autoplayBlocked = false;
          },
          (error: unknown) => {
            this.autoplayBlocked = true;
            this.warn(`自动播放受限，保持静音：${describeError(error)}`);
          },
        );
      }
    } catch (error) {
      this.autoplayBlocked = true;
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

  private startNativeBgm(
    loopUrl: string,
    introUrl: string | null,
    fadeMs: number,
    scriptVol: number,
    token: number,
  ): void {
    this.backend = 'native';
    try {
      if (introUrl !== null) {
        this.adoptBgm(token, this.createNativeIntroPlayback(introUrl, loopUrl, fadeMs, scriptVol));
        return;
      }
      this.adoptBgm(token, this.createNativeLoopPlayback(loopUrl, fadeMs, scriptVol));
    } catch (error) {
      this.warn(`BGM 播放初始化失败：${describeError(error)}`);
    }
  }

  private createNativeLoopPlayback(
    url: string,
    fadeMs: number,
    initialScriptVol: number,
  ): BgmEntry {
    const element = this.elementFactory();
    element.preload = 'auto';
    element.loop = true;
    element.src = url;
    let scriptVol = clamp01(initialScriptVol);
    const targetVol = () => clamp01(scriptVol * this.effectiveMasterBgm());
    element.volume = fadeMs > 0 ? 0 : targetVol();
    this.safePlay(element);
    if (fadeMs > 0) {
      this.ramp(element, targetVol(), fadeMs);
    }
    return {
      introUrl: null,
      loopUrl: url,
      stop: (stopFadeMs = 0) => {
        if (stopFadeMs <= 0) {
          element.pause();
          return;
        }
        this.ramp(element, 0, stopFadeMs, () => {
          element.pause();
        });
      },
      setScriptVolume: (value, ms = 0) => {
        scriptVol = clamp01(value);
        this.ramp(element, targetVol(), ms);
      },
      syncMaster: () => {
        element.volume = targetVol();
      },
    };
  }

  private createNativeIntroPlayback(
    introUrl: string,
    loopUrl: string,
    fadeMs: number,
    initialScriptVol: number,
  ): BgmEntry {
    const intro = this.elementFactory();
    intro.preload = 'auto';
    intro.src = introUrl;
    let scriptVol = clamp01(initialScriptVol);
    const targetVol = () => clamp01(scriptVol * this.effectiveMasterBgm());
    intro.volume = fadeMs > 0 ? 0 : targetVol();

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
      this.ramp(loop, targetVol(), CROSSFADE_TAIL_MS);
      this.ramp(intro, 0, CROSSFADE_TAIL_MS, () => {
        intro.pause();
      });
    };

    intro.addEventListener('timeupdate', onTimeUpdate);
    this.safePlay(intro);
    if (fadeMs > 0) {
      this.ramp(intro, targetVol(), fadeMs);
    }

    return {
      introUrl,
      loopUrl,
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
      setScriptVolume: (value, ms = 0) => {
        scriptVol = clamp01(value);
        this.ramp(switched ? loop : intro, targetVol(), ms);
      },
      syncMaster: () => {
        if (!switched) {
          intro.volume = targetVol();
        } else {
          loop.volume = targetVol();
        }
      },
    };
  }

  private createNativeSfxPlayback(url: string, loop: boolean, scriptVol: number): Playback {
    const element = this.elementFactory();
    element.preload = 'auto';
    element.loop = loop;
    element.src = url;
    element.volume = clamp01(scriptVol * this.effectiveMasterSfx());

    const handleLoadedMetadata = (): void => {
      element.removeEventListener('loadedmetadata', handleLoadedMetadata);
      if (
        loop &&
        Number.isFinite(element.duration) &&
        element.duration > 0 &&
        element.duration < MIN_LOOPABLE_SFX_DURATION_SEC
      ) {
        element.loop = false;
        this.warn(
          `短单次音效（${element.duration.toFixed(2)}s < ${MIN_LOOPABLE_SFX_DURATION_SEC}s）已自动关闭循环，防止刺耳噪音`,
        );
      }
    };
    if (loop) {
      element.addEventListener('loadedmetadata', handleLoadedMetadata);
    }

    const listeners: Array<() => void> = [];
    const handleEnded = (): void => {
      element.removeEventListener('ended', handleEnded);
      for (const callback of listeners) {
        callback();
      }
      listeners.length = 0;
    };

    this.safePlay(element);

    return {
      stop: (fadeMs = 0) => {
        element.removeEventListener('loadedmetadata', handleLoadedMetadata);
        element.removeEventListener('ended', handleEnded);
        if (fadeMs <= 0) {
          element.pause();
          return;
        }
        this.ramp(element, 0, fadeMs, () => {
          element.pause();
        });
      },
      setVolume: (value, fadeMs = 0) => {
        this.ramp(element, clamp01(value), fadeMs);
      },
      onEnded: (callback) => {
        listeners.push(callback);
        element.addEventListener('ended', handleEnded);
      },
    };
  }

  private ensureContext(): WebAudioLike | null {
    if (this.context !== undefined) {
      return this.context;
    }
    try {
      let raw: AudioContext | null = null;
      if (this.contextFactory !== undefined) {
        raw = this.contextFactory();
      } else {
        const view = this.doc.defaultView as
          | (Window & {
              AudioContext?: typeof AudioContext;
              webkitAudioContext?: typeof AudioContext;
            })
          | null;
        const Ctor = view?.AudioContext ?? view?.webkitAudioContext;
        if (typeof Ctor === 'function') {
          raw = new Ctor();
        }
      }
      if (raw === null) {
        this.context = null;
        return null;
      }
      const ctx = raw as unknown as WebAudioLike;
      const bgmMaster = ctx.createGain();
      bgmMaster.gain.value = this.effectiveMasterBgm();
      bgmMaster.connect(ctx.destination);
      const sfxMaster = ctx.createGain();
      sfxMaster.gain.value = this.effectiveMasterSfx();
      sfxMaster.connect(ctx.destination);
      this.masterBgmGain = bgmMaster;
      this.masterSfxGain = sfxMaster;
      this.context = ctx;
      return ctx;
    } catch {
      this.context = null;
      return null;
    }
  }

  private loadBuffer(url: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(url);
    if (cached !== undefined) {
      return cached;
    }
    const promise = (async () => {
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
      return await context.decodeAudioData(data);
    })();
    promise.catch(() => {
      this.bufferCache.delete(url);
    });
    this.bufferCache.set(url, promise);
    return promise;
  }

  private rampGain(context: WebAudioLike, gain: GainNodeLike, to: number, fadeMs: number): void {
    const target = clamp01(to);
    const now = context.currentTime;
    gain.gain.cancelScheduledValues?.(now);
    if (fadeMs <= 0) {
      gain.gain.setValueAtTime(target, now);
      gain.gain.value = target;
      return;
    }
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(target, now + fadeMs / 1000);
  }

  private async startWebBgm(
    loopUrl: string,
    introUrl: string | null,
    fadeMs: number,
    scriptVol: number,
    token: number,
  ): Promise<void> {
    const context = this.ensureContext();
    const masterOut = this.masterBgmGain;
    if (context === null || masterOut === null) {
      throw new Error('音频上下文不可用');
    }
    if (context.state === 'suspended' && typeof context.resume === 'function') {
      void context.resume().catch(() => {
        this.autoplayBlocked = true;
      });
    }

    const [loopBuffer, introBuffer] = await Promise.all([
      this.loadBuffer(loopUrl),
      introUrl !== null ? this.loadBuffer(introUrl) : Promise.resolve(null),
    ]);
    if (this.disposed || token !== this.token) {
      return;
    }

    this.backend = 'webaudio';
    const trackGain = context.createGain();
    const initialGain = fadeMs > 0 ? 0 : clamp01(scriptVol);
    trackGain.gain.value = initialGain;
    trackGain.connect(masterOut);

    const startTime = context.currentTime;
    const sources: BufferSourceLike[] = [];

    if (introBuffer !== null) {
      const introSource = context.createBufferSource();
      introSource.buffer = introBuffer;
      introSource.loop = false;
      introSource.connect(trackGain);

      const loopSource = context.createBufferSource();
      loopSource.buffer = loopBuffer;
      loopSource.loop = true;
      loopSource.connect(trackGain);

      // 样本级无缝衔接：loop 在 intro 精确结束时刻启动，零停顿间隙。
      const introDuration = Number.isFinite(introBuffer.duration)
        ? Math.max(0, introBuffer.duration)
        : 0;
      introSource.start(startTime);
      loopSource.start(startTime + introDuration);
      sources.push(introSource, loopSource);
    } else {
      const loopSource = context.createBufferSource();
      loopSource.buffer = loopBuffer;
      loopSource.loop = true;
      loopSource.connect(trackGain);
      loopSource.start(startTime);
      sources.push(loopSource);
    }

    if (fadeMs > 0) {
      this.rampGain(context, trackGain, scriptVol, fadeMs);
    }

    let stopped = false;
    this.adoptBgm(token, {
      introUrl,
      loopUrl,
      stop: (stopFadeMs = 0) => {
        if (stopped) {
          return;
        }
        stopped = true;
        const now = context.currentTime;
        const stopAt = stopFadeMs > 0 ? now + stopFadeMs / 1000 : now;
        if (stopFadeMs > 0) {
          this.rampGain(context, trackGain, 0, stopFadeMs);
        }
        for (const source of sources) {
          try {
            if (stopFadeMs > 0) {
              source.stop(stopAt);
            } else {
              source.stop();
            }
          } catch {
            // 源可能尚未启动或已结束，忽略。
          }
        }
        const cleanup = (): void => {
          for (const source of sources) {
            try {
              source.disconnect();
            } catch {
              // 忽略。
            }
          }
          try {
            trackGain.disconnect();
          } catch {
            // 忽略。
          }
        };
        if (stopFadeMs > 0) {
          this.schedule(cleanup, stopFadeMs + 50);
        } else {
          cleanup();
        }
      },
      setScriptVolume: (value, ms = 0) => {
        this.rampGain(context, trackGain, value, ms);
      },
      syncMaster: () => {
        if (this.masterBgmGain !== null) {
          this.masterBgmGain.gain.value = this.effectiveMasterBgm();
        }
      },
    });
  }

  private async startWebSfx(
    url: string,
    loop: boolean,
    scriptVol: number,
    isStillValid: () => boolean,
  ): Promise<Playback | null> {
    const context = this.ensureContext();
    const masterOut = this.masterSfxGain;
    if (context === null || masterOut === null) {
      throw new Error('音频上下文不可用');
    }
    const buffer = await this.loadBuffer(url);
    if (!isStillValid()) {
      return null;
    }
    this.backend = 'webaudio';
    let effectiveLoop = loop;
    if (
      effectiveLoop &&
      Number.isFinite(buffer.duration) &&
      buffer.duration > 0 &&
      buffer.duration < MIN_LOOPABLE_SFX_DURATION_SEC
    ) {
      effectiveLoop = false;
      this.warn(
        `短单次音效（${buffer.duration.toFixed(2)}s < ${MIN_LOOPABLE_SFX_DURATION_SEC}s）已自动关闭循环，防止刺耳噪音`,
      );
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = effectiveLoop;
    const channelGain = context.createGain();
    channelGain.gain.value = clamp01(scriptVol);
    source.connect(channelGain);
    channelGain.connect(masterOut);

    let stopped = false;
    let endedCallback: (() => void) | null = null;
    source.onended = () => {
      if (!stopped) {
        endedCallback?.();
      }
    };
    source.start(context.currentTime);

    return {
      stop: (fadeMs = 0) => {
        if (stopped) {
          return;
        }
        stopped = true;
        const now = context.currentTime;
        if (fadeMs > 0) {
          this.rampGain(context, channelGain, 0, fadeMs);
        }
        try {
          if (fadeMs > 0) {
            source.stop(now + fadeMs / 1000);
          } else {
            source.stop();
          }
        } catch {
          // 忽略。
        }
        const cleanup = (): void => {
          try {
            source.disconnect();
            channelGain.disconnect();
          } catch {
            // 忽略。
          }
        };
        if (fadeMs > 0) {
          this.schedule(cleanup, fadeMs + 50);
        } else {
          cleanup();
        }
      },
      setVolume: (value, fadeMs = 0) => {
        this.rampGain(context, channelGain, value, fadeMs);
      },
      onEnded: (callback) => {
        endedCallback = callback;
      },
    };
  }

  private adoptSfx(
    channel: string,
    logicalId: string,
    scriptVolume: number,
    playback: Playback,
    isWebAudio: boolean,
  ): void {
    if (this.disposed) {
      playback.stop(0);
      return;
    }
    const existing = this.sfxChannels.get(channel);
    if (existing !== undefined) {
      existing.stop(0);
    }
    const entry: SfxChannelEntry = {
      channel,
      logicalId,
      scriptVolume,
      stop: (fadeMs = 0) => {
        playback.stop(fadeMs);
      },
      setScriptVolume: (value, fadeMs = 0) => {
        entry.scriptVolume = clamp01(value);
        playback.setVolume(
          isWebAudio ? entry.scriptVolume : entry.scriptVolume * this.effectiveMasterSfx(),
          fadeMs,
        );
      },
      syncMaster: () => {
        if (!isWebAudio) {
          playback.setVolume(entry.scriptVolume * this.effectiveMasterSfx(), 0);
        }
      },
    };
    playback.onEnded(() => {
      if (this.sfxChannels.get(channel) === entry) {
        this.sfxChannels.delete(channel);
      }
    });
    this.sfxChannels.set(channel, entry);
  }
}
