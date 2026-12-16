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
  /** 可选自动淡出时长（毫秒）：到时后若该声道仍为本次播放则自动平滑淡出停止。 */
  durationMs?: number;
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
  start(when?: number, offset?: number, duration?: number): void;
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
  resumeIfBlocked(): void;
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
/** 循环环境音效双轨溶解交融最大交叠时长（秒；按时长自动钳位至 ≤ 25% 音长）。 */
const SFX_CROSSFADE_MAX_SEC = 0.6;
/** BGM 启用双轨贴拍微交融循环的最短音长门槛（秒）。 */
const BGM_CROSSFADE_MIN_DURATION_SEC = 1.5;
/** WebAudio BGM 循环贴拍微交融交叠时长（秒，配合 MP3 静音头尾裁切避免破拍）。 */
const BGM_WEB_CROSSFADE_SEC = 0.18;
/** 原生 `<audio>` BGM 循环双元素贴拍微交融交叠时长（秒，跨过浏览器 loop 重启卡顿与 MP3 padding）。 */
const BGM_NATIVE_CROSSFADE_SEC = 0.25;
/** WebAudio 自动裁切 MP3 编码静音头尾的振幅门限（约 -55 dB）与单端上限（秒）。 */
const BGM_SILENCE_TRIM_THRESHOLD = 0.0018;
const BGM_SILENCE_TRIM_MAX_SEC = 0.12;

function findAudioBufferTrimRange(buffer: AudioBuffer): {
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
} {
  const rawDur = Number.isFinite(buffer.duration) ? Math.max(0, buffer.duration) : 0;
  const sampleRate =
    typeof buffer.sampleRate === 'number' && Number.isFinite(buffer.sampleRate)
      ? buffer.sampleRate
      : 0;
  const length =
    typeof buffer.length === 'number' && Number.isFinite(buffer.length) ? buffer.length : 0;
  const numChannels =
    typeof buffer.numberOfChannels === 'number' && buffer.numberOfChannels > 0
      ? Math.min(2, buffer.numberOfChannels)
      : 0;
  if (
    rawDur <= 0 ||
    sampleRate <= 0 ||
    length <= 0 ||
    numChannels === 0 ||
    typeof buffer.getChannelData !== 'function'
  ) {
    return { startSec: 0, endSec: rawDur, durationSec: rawDur };
  }

  const maxTrimSamples = Math.min(
    Math.floor(BGM_SILENCE_TRIM_MAX_SEC * sampleRate),
    Math.floor(length * 0.15),
  );
  if (maxTrimSamples <= 0) {
    return { startSec: 0, endSec: rawDur, durationSec: rawDur };
  }

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    try {
      channels.push(buffer.getChannelData(ch));
    } catch {
      return { startSec: 0, endSec: rawDur, durationSec: rawDur };
    }
  }

  let startSample = 0;
  while (startSample < maxTrimSamples) {
    let loud = false;
    for (const data of channels) {
      if (Math.abs(data[startSample] ?? 0) > BGM_SILENCE_TRIM_THRESHOLD) {
        loud = true;
        break;
      }
    }
    if (loud) break;
    startSample += 1;
  }

  let endSample = length - 1;
  const minEndSample = Math.max(startSample + 1, length - maxTrimSamples);
  while (endSample > minEndSample) {
    let loud = false;
    for (const data of channels) {
      if (Math.abs(data[endSample] ?? 0) > BGM_SILENCE_TRIM_THRESHOLD) {
        loud = true;
        break;
      }
    }
    if (loud) break;
    endSample -= 1;
  }

  const startSec = startSample / sampleRate;
  const endSec = Math.min(rawDur, (endSample + 1) / sampleRate);
  const durationSec = Math.max(0, endSec - startSec);
  if (durationSec <= 0.1) {
    return { startSec: 0, endSec: rawDur, durationSec: rawDur };
  }
  return { startSec, endSec, durationSec };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

const MAX_BUFFER_CACHE_ENTRIES = 32;
const MAX_BUFFER_CACHE_BYTES = 48 * 1024 * 1024;

function estimateAudioBufferBytes(buffer: AudioBuffer): number {
  const len =
    typeof buffer.length === 'number' && Number.isFinite(buffer.length) ? buffer.length : 0;
  const channels =
    typeof buffer.numberOfChannels === 'number' && Number.isFinite(buffer.numberOfChannels)
      ? buffer.numberOfChannels
      : 2;
  if (len > 0 && channels > 0) {
    return len * channels * 4;
  }
  const dur =
    typeof buffer.duration === 'number' && Number.isFinite(buffer.duration) ? buffer.duration : 0;
  return Math.max(4096, Math.round(dur * 48_000 * 2 * 4));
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
  private readonly activeRamps = new WeakMap<HTMLAudioElement, unknown>();
  private readonly warnings: string[] = [];
  private readonly sfxChannels = new Map<string, SfxChannelEntry>();
  private readonly bufferCache = new Map<string, Promise<AudioBuffer>>();
  private readonly bufferCacheBytes = new Map<string, number>();
  private bufferCacheTotalBytes = 0;
  private bgm: BgmEntry | null = null;
  private pendingBgmUrls: { introUrl: string | null; loopUrl: string } | null = null;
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
    this.bgm?.resumeIfBlocked();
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
      this.pendingBgmUrls = null;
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

    // 原版 AssetMusicInfo.IsSameAudio：intro 与 loop URL 均一致时不重播，仅平滑调音量；
    // 兼容在途异步加载中的同曲重复触发（如快速连点「上一句」），避免中断重下。
    if (this.bgm !== null && this.bgm.introUrl === introUrl && this.bgm.loopUrl === primary) {
      this.bgmLogicalId = logicalId;
      this.scriptBgmVolume = nextScriptVol;
      this.bgm.setScriptVolume(nextScriptVol, fadeMs);
      this.bgm.resumeIfBlocked();
      return;
    }
    if (
      this.bgm === null &&
      this.pendingBgmUrls !== null &&
      this.pendingBgmUrls.introUrl === introUrl &&
      this.pendingBgmUrls.loopUrl === primary
    ) {
      this.bgmLogicalId = logicalId;
      this.scriptBgmVolume = nextScriptVol;
      return;
    }

    this.token += 1;
    const token = this.token;
    this.scriptBgmVolume = nextScriptVol;
    this.pendingBgmUrls = { introUrl, loopUrl: primary };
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
    this.pendingBgmUrls = null;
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
    const durationMs =
      options.durationMs !== undefined && options.durationMs >= INSTANT_THRESHOLD_MS
        ? options.durationMs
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

    if (durationMs > 0) {
      const autoFadeMs = Math.min(800, Math.max(120, Math.round(durationMs * 0.35)));
      this.schedule(() => {
        if (!isStillValid()) {
          return;
        }
        const entry = this.sfxChannels.get(channel);
        if (entry !== undefined) {
          this.sfxChannels.delete(channel);
          entry.stop(autoFadeMs);
        }
      }, delayMs + durationMs);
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
    this.pendingBgmUrls = null;
    this.detachBgm(0);
    for (const entry of this.sfxChannels.values()) {
      entry.stop(0);
    }
    this.sfxChannels.clear();
    this.bufferCache.clear();
    this.bufferCacheBytes.clear();
    this.bufferCacheTotalBytes = 0;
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

  private schedule(callback: () => void, ms: number): unknown {
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(handle);
      callback();
    }, ms);
    this.timers.add(handle);
    return handle;
  }

  private cancelRamp(element: HTMLAudioElement): void {
    const prev = this.activeRamps.get(element);
    if (prev !== undefined) {
      this.clock.clearTimeout(prev);
      this.timers.delete(prev);
      this.activeRamps.delete(element);
    }
  }

  private releaseAudioElement(element: HTMLAudioElement | null): void {
    if (element === null) {
      return;
    }
    this.cancelRamp(element);
    try {
      element.pause();
    } catch {
      // 忽略暂停异常
    }
    try {
      if (typeof element.removeAttribute === 'function') {
        element.removeAttribute('src');
      } else {
        element.src = '';
      }
      if (typeof element.load === 'function') {
        element.load();
      }
    } catch {
      // 忽略释放媒体解码器异常
    }
  }

  private ramp(element: HTMLAudioElement, target: number, ms: number, done?: () => void): void {
    this.cancelRamp(element);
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
      this.activeRamps.delete(element);
      step += 1;
      const ratio = Math.min(1, step / steps);
      element.volume = clamp01(from + (to - from) * ratio);
      if (step < steps) {
        const nextHandle = this.schedule(advance, 30);
        this.activeRamps.set(element, nextHandle);
      } else {
        done?.();
      }
    };
    const firstHandle = this.schedule(advance, 30);
    this.activeRamps.set(element, firstHandle);
  }

  private safePlay(
    element: HTMLAudioElement,
    hooks?: { readonly onSuccess?: () => void; readonly onBlocked?: () => void },
  ): void {
    try {
      const result: unknown = element.play();
      if (isThenable(result)) {
        result.then(
          () => {
            this.autoplayBlocked = false;
            hooks?.onSuccess?.();
          },
          (error: unknown) => {
            this.autoplayBlocked = true;
            hooks?.onBlocked?.();
            this.warn(`自动播放受限，保持静音：${describeError(error)}`);
          },
        );
      } else {
        this.autoplayBlocked = false;
        hooks?.onSuccess?.();
      }
    } catch (error) {
      this.autoplayBlocked = true;
      hooks?.onBlocked?.();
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
    this.pendingBgmUrls = null;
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
    let activeEl = this.elementFactory();
    let standbyEl: HTMLAudioElement | null = null;
    let scriptVol = clamp01(initialScriptVol);
    let stopped = false;
    let blocked = false;
    let crossfadeSec = 0;
    let crossfading = false;
    const targetVol = () => clamp01(scriptVol * this.effectiveMasterBgm());
    const playEl = (el: HTMLAudioElement): void => {
      this.safePlay(el, {
        onSuccess: () => {
          blocked = false;
        },
        onBlocked: () => {
          if (!stopped) {
            blocked = true;
          }
        },
      });
    };

    const triggerCrossfade = (): void => {
      if (stopped || crossfading || crossfadeSec <= 0) {
        return;
      }
      crossfading = true;
      const outgoing = activeEl;
      const incoming = standbyEl ?? this.elementFactory();
      standbyEl = outgoing;
      activeEl = incoming;

      outgoing.removeEventListener('timeupdate', onTimeUpdate);
      outgoing.removeEventListener('ended', onEndedFallback);

      incoming.preload = 'auto';
      incoming.loop = false;
      if (incoming.src !== url) {
        incoming.src = url;
      }
      try {
        incoming.currentTime = 0;
      } catch {
        // 忽略未就绪 currentTime 重置异常
      }
      incoming.volume = 0;
      incoming.addEventListener('timeupdate', onTimeUpdate);
      incoming.addEventListener('ended', onEndedFallback);
      this.safePlay(incoming);

      const fadeDurationMs = Math.max(120, Math.round(crossfadeSec * 1000));
      this.ramp(incoming, targetVol(), fadeDurationMs, () => {
        crossfading = false;
      });
      this.ramp(outgoing, 0, fadeDurationMs, () => {
        outgoing.pause();
      });
    };

    const onTimeUpdate = (): void => {
      if (stopped || crossfading || crossfadeSec <= 0) {
        return;
      }
      const dur = activeEl.duration;
      if (!Number.isFinite(dur) || dur <= 0) {
        return;
      }
      if (dur - activeEl.currentTime <= crossfadeSec) {
        triggerCrossfade();
      }
    };

    const onEndedFallback = (): void => {
      if (stopped) {
        return;
      }
      if (crossfadeSec > 0) {
        triggerCrossfade();
      }
    };

    const onLoadedMetadata = (): void => {
      activeEl.removeEventListener('loadedmetadata', onLoadedMetadata);
      if (stopped) {
        return;
      }
      const dur = activeEl.duration;
      if (Number.isFinite(dur) && dur >= BGM_CROSSFADE_MIN_DURATION_SEC) {
        // 启用双元素贴拍微交融循环，消除原生 <audio loop> 的 MP3 静音接缝与重启停顿。
        // 提前建好 standbyEl 并设置 preload=auto，避免曲尾切换瞬间冷启动缓冲导致断断续续。
        crossfadeSec = Math.min(BGM_NATIVE_CROSSFADE_SEC, dur * 0.15);
        activeEl.loop = false;
        if (standbyEl === null) {
          const preloaded = this.elementFactory();
          preloaded.preload = 'auto';
          preloaded.loop = false;
          preloaded.volume = 0;
          preloaded.src = url;
          standbyEl = preloaded;
        }
        activeEl.addEventListener('timeupdate', onTimeUpdate);
        activeEl.addEventListener('ended', onEndedFallback);
      }
    };

    activeEl.preload = 'auto';
    activeEl.loop = true;
    activeEl.src = url;
    activeEl.volume = fadeMs > 0 ? 0 : targetVol();
    activeEl.addEventListener('loadedmetadata', onLoadedMetadata);
    playEl(activeEl);
    if (fadeMs > 0) {
      this.ramp(activeEl, targetVol(), fadeMs);
    }
    return {
      introUrl: null,
      loopUrl: url,
      stop: (stopFadeMs = 0) => {
        if (stopped) {
          return;
        }
        stopped = true;
        blocked = false;
        activeEl.removeEventListener('loadedmetadata', onLoadedMetadata);
        activeEl.removeEventListener('timeupdate', onTimeUpdate);
        activeEl.removeEventListener('ended', onEndedFallback);
        standbyEl?.removeEventListener('timeupdate', onTimeUpdate);
        standbyEl?.removeEventListener('ended', onEndedFallback);
        const finish = (): void => {
          this.releaseAudioElement(activeEl);
          this.releaseAudioElement(standbyEl);
        };
        if (stopFadeMs <= 0) {
          finish();
          return;
        }
        this.ramp(activeEl, 0, stopFadeMs, finish);
        if (standbyEl !== null) {
          this.ramp(standbyEl, 0, stopFadeMs);
        }
      },
      setScriptVolume: (value, ms = 0) => {
        scriptVol = clamp01(value);
        this.ramp(activeEl, targetVol(), ms);
      },
      syncMaster: () => {
        activeEl.volume = targetVol();
        if (standbyEl !== null && crossfading) {
          standbyEl.volume = Math.min(standbyEl.volume, targetVol());
        }
      },
      resumeIfBlocked: () => {
        if (stopped || this.disposed || this.userMuted) {
          return;
        }
        if (blocked || this.autoplayBlocked) {
          playEl(activeEl);
        }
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

    let activeLoop = this.elementFactory();
    let standbyLoop: HTMLAudioElement | null = null;
    activeLoop.preload = 'auto';
    activeLoop.loop = true;
    activeLoop.src = loopUrl;
    activeLoop.volume = 0;

    let switched = false;
    let stopped = false;
    let blocked = false;
    let loopCrossfadeSec = 0;
    let loopCrossfading = false;
    const playEl = (el: HTMLAudioElement): void => {
      this.safePlay(el, {
        onSuccess: () => {
          blocked = false;
        },
        onBlocked: () => {
          if (!stopped) {
            blocked = true;
          }
        },
      });
    };

    const triggerLoopCrossfade = (): void => {
      if (stopped || !switched || loopCrossfading || loopCrossfadeSec <= 0) {
        return;
      }
      loopCrossfading = true;
      const outgoing = activeLoop;
      const incoming = standbyLoop ?? this.elementFactory();
      standbyLoop = outgoing;
      activeLoop = incoming;

      outgoing.removeEventListener('timeupdate', onLoopTimeUpdate);
      outgoing.removeEventListener('ended', onLoopEndedFallback);

      incoming.preload = 'auto';
      incoming.loop = false;
      if (incoming.src !== loopUrl) {
        incoming.src = loopUrl;
      }
      try {
        incoming.currentTime = 0;
      } catch {
        // 忽略未就绪 currentTime 重置异常
      }
      incoming.volume = 0;
      incoming.addEventListener('timeupdate', onLoopTimeUpdate);
      incoming.addEventListener('ended', onLoopEndedFallback);
      this.safePlay(incoming);

      const fadeDurationMs = Math.max(120, Math.round(loopCrossfadeSec * 1000));
      this.ramp(incoming, targetVol(), fadeDurationMs, () => {
        loopCrossfading = false;
      });
      this.ramp(outgoing, 0, fadeDurationMs, () => {
        outgoing.pause();
      });
    };

    const onLoopTimeUpdate = (): void => {
      if (stopped || !switched || loopCrossfading || loopCrossfadeSec <= 0) {
        return;
      }
      const dur = activeLoop.duration;
      if (!Number.isFinite(dur) || dur <= 0) {
        return;
      }
      if (dur - activeLoop.currentTime <= loopCrossfadeSec) {
        triggerLoopCrossfade();
      }
    };

    const onLoopEndedFallback = (): void => {
      if (stopped || !switched) {
        return;
      }
      if (loopCrossfadeSec > 0) {
        triggerLoopCrossfade();
      }
    };

    const onLoopLoadedMetadata = (): void => {
      activeLoop.removeEventListener('loadedmetadata', onLoopLoadedMetadata);
      if (stopped) {
        return;
      }
      const dur = activeLoop.duration;
      if (Number.isFinite(dur) && dur >= BGM_CROSSFADE_MIN_DURATION_SEC) {
        loopCrossfadeSec = Math.min(BGM_NATIVE_CROSSFADE_SEC, dur * 0.15);
        activeLoop.loop = false;
        activeLoop.addEventListener('timeupdate', onLoopTimeUpdate);
        activeLoop.addEventListener('ended', onLoopEndedFallback);
      }
    };
    activeLoop.addEventListener('loadedmetadata', onLoopLoadedMetadata);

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
      this.safePlay(activeLoop);
      this.ramp(activeLoop, targetVol(), CROSSFADE_TAIL_MS);
      this.ramp(intro, 0, CROSSFADE_TAIL_MS, () => {
        this.releaseAudioElement(intro);
      });
    };

    intro.addEventListener('timeupdate', onTimeUpdate);
    playEl(intro);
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
        blocked = false;
        intro.removeEventListener('timeupdate', onTimeUpdate);
        activeLoop.removeEventListener('loadedmetadata', onLoopLoadedMetadata);
        activeLoop.removeEventListener('timeupdate', onLoopTimeUpdate);
        activeLoop.removeEventListener('ended', onLoopEndedFallback);
        standbyLoop?.removeEventListener('timeupdate', onLoopTimeUpdate);
        standbyLoop?.removeEventListener('ended', onLoopEndedFallback);
        const finish = (): void => {
          this.releaseAudioElement(intro);
          this.releaseAudioElement(activeLoop);
          this.releaseAudioElement(standbyLoop);
        };
        if (stopFadeMs <= 0) {
          finish();
          return;
        }
        this.ramp(intro, 0, stopFadeMs, finish);
        this.ramp(activeLoop, 0, stopFadeMs);
        if (standbyLoop !== null) {
          this.ramp(standbyLoop, 0, stopFadeMs);
        }
      },
      setScriptVolume: (value, ms = 0) => {
        scriptVol = clamp01(value);
        this.ramp(switched ? activeLoop : intro, targetVol(), ms);
      },
      syncMaster: () => {
        if (!switched) {
          intro.volume = targetVol();
        } else {
          activeLoop.volume = targetVol();
          if (standbyLoop !== null && loopCrossfading) {
            standbyLoop.volume = Math.min(standbyLoop.volume, targetVol());
          }
        }
      },
      resumeIfBlocked: () => {
        if (stopped || this.disposed || this.userMuted) {
          return;
        }
        if (blocked || this.autoplayBlocked) {
          playEl(switched ? activeLoop : intro);
        }
      },
    };
  }

  private createNativeSfxPlayback(url: string, loop: boolean, scriptVol: number): Playback {
    let targetVol = clamp01(scriptVol * this.effectiveMasterSfx());
    let activeEl = this.elementFactory();
    let standbyEl: HTMLAudioElement | null = null;
    let stopped = false;
    let crossfadeSec = 0;
    let crossfading = false;
    const listeners: Array<() => void> = [];

    const fireEnded = (): void => {
      for (const callback of listeners) {
        callback();
      }
      listeners.length = 0;
    };

    const handleSingleEnded = (): void => {
      activeEl.removeEventListener('ended', handleSingleEnded);
      this.releaseAudioElement(activeEl);
      fireEnded();
    };

    const triggerNativeCrossfade = (): void => {
      if (stopped || crossfading || crossfadeSec <= 0) {
        return;
      }
      crossfading = true;
      const outgoing = activeEl;
      const incoming = standbyEl ?? this.elementFactory();
      standbyEl = outgoing;
      activeEl = incoming;

      outgoing.removeEventListener('timeupdate', handleTimeUpdate);
      outgoing.removeEventListener('ended', handleLoopFallbackEnded);

      incoming.preload = 'auto';
      incoming.loop = false;
      if (incoming.src !== url) {
        incoming.src = url;
      }
      try {
        incoming.currentTime = 0;
      } catch {
        // 忽略未就绪 currentTime 重置异常
      }
      incoming.volume = 0;
      incoming.addEventListener('timeupdate', handleTimeUpdate);
      incoming.addEventListener('ended', handleLoopFallbackEnded);
      this.safePlay(incoming);

      const fadeMs = Math.max(150, Math.round(crossfadeSec * 1000));
      this.ramp(incoming, targetVol, fadeMs, () => {
        crossfading = false;
      });
      this.ramp(outgoing, 0, fadeMs, () => {
        outgoing.pause();
      });
    };

    const handleTimeUpdate = (): void => {
      if (stopped || crossfading || crossfadeSec <= 0) {
        return;
      }
      const dur = activeEl.duration;
      if (!Number.isFinite(dur) || dur <= 0) {
        return;
      }
      if (dur - activeEl.currentTime <= crossfadeSec) {
        triggerNativeCrossfade();
      }
    };

    const handleLoopFallbackEnded = (): void => {
      if (stopped) {
        return;
      }
      if (crossfadeSec > 0) {
        triggerNativeCrossfade();
      }
    };

    const handleLoadedMetadata = (): void => {
      activeEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      if (!loop || stopped) {
        return;
      }
      const dur = activeEl.duration;
      if (Number.isFinite(dur) && dur > 0 && dur < MIN_LOOPABLE_SFX_DURATION_SEC) {
        activeEl.loop = false;
        activeEl.addEventListener('ended', handleSingleEnded);
        this.warn(
          `短单次音效（${dur.toFixed(2)}s < ${MIN_LOOPABLE_SFX_DURATION_SEC}s）已自动关闭循环，防止刺耳噪音`,
        );
        return;
      }
      if (Number.isFinite(dur) && dur >= MIN_LOOPABLE_SFX_DURATION_SEC) {
        // 启用双轨溶解交融循环，消除原生 <audio loop> MP3 头尾静音断档。
        crossfadeSec = Math.min(SFX_CROSSFADE_MAX_SEC, dur * 0.25);
        activeEl.loop = false;
        activeEl.addEventListener('timeupdate', handleTimeUpdate);
        activeEl.addEventListener('ended', handleLoopFallbackEnded);
      }
    };

    activeEl.preload = 'auto';
    activeEl.loop = loop;
    activeEl.src = url;
    activeEl.volume = targetVol;
    if (loop) {
      activeEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    }
    this.safePlay(activeEl);

    return {
      stop: (fadeMs = 0) => {
        if (stopped) {
          return;
        }
        stopped = true;
        activeEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
        activeEl.removeEventListener('timeupdate', handleTimeUpdate);
        activeEl.removeEventListener('ended', handleLoopFallbackEnded);
        activeEl.removeEventListener('ended', handleSingleEnded);
        if (standbyEl !== null) {
          standbyEl.removeEventListener('timeupdate', handleTimeUpdate);
          standbyEl.removeEventListener('ended', handleLoopFallbackEnded);
        }
        const stopEl = (el: HTMLAudioElement): void => {
          if (fadeMs <= 0) {
            this.releaseAudioElement(el);
            return;
          }
          this.ramp(el, 0, fadeMs, () => {
            this.releaseAudioElement(el);
          });
        };
        stopEl(activeEl);
        if (standbyEl !== null) {
          stopEl(standbyEl);
        }
      },
      setVolume: (value, fadeMs = 0) => {
        targetVol = clamp01(value);
        if (stopped) {
          return;
        }
        this.ramp(activeEl, targetVol, fadeMs);
      },
      onEnded: (callback) => {
        listeners.push(callback);
        if (!loop) {
          activeEl.addEventListener('ended', handleSingleEnded);
        }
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

  /** 静默预热单条音效至 WebAudio bufferCache（仅在 CORS 允许且音频上下文可用时触发），避免战斗高潮首次触发音效时现场解码掉帧。 */
  preloadSfx(url: string | null): Promise<void> {
    if (this.disposed || url === null || url.length === 0 || !this.canUseWebAudio(url)) {
      return Promise.resolve();
    }
    return this.loadBuffer(url).then(
      () => undefined,
      () => undefined,
    );
  }

  private deleteBufferCacheEntry(url: string): void {
    this.bufferCache.delete(url);
    const prevBytes = this.bufferCacheBytes.get(url);
    if (prevBytes !== undefined) {
      this.bufferCacheBytes.delete(url);
      this.bufferCacheTotalBytes = Math.max(0, this.bufferCacheTotalBytes - prevBytes);
    }
  }

  private evictBufferCache(preserveUrl?: string): void {
    for (const key of this.bufferCache.keys()) {
      const overCount = this.bufferCache.size > MAX_BUFFER_CACHE_ENTRIES;
      const overBytes =
        this.bufferCacheTotalBytes > MAX_BUFFER_CACHE_BYTES && this.bufferCache.size > 1;
      if (!overCount && !overBytes) {
        break;
      }
      if (key === preserveUrl && this.bufferCache.size > 1) {
        continue;
      }
      this.deleteBufferCacheEntry(key);
    }
  }

  private loadBuffer(url: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(url);
    if (cached !== undefined) {
      // LRU 刷新访问顺序
      this.bufferCache.delete(url);
      this.bufferCache.set(url, cached);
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
    void promise.then(
      (decoded) => {
        if (!this.disposed && this.bufferCache.get(url) === promise) {
          const bytes = estimateAudioBufferBytes(decoded);
          const prevBytes = this.bufferCacheBytes.get(url) ?? 0;
          this.bufferCacheBytes.set(url, bytes);
          this.bufferCacheTotalBytes = Math.max(0, this.bufferCacheTotalBytes - prevBytes + bytes);
          this.evictBufferCache(url);
        }
      },
      () => {
        if (this.bufferCache.get(url) === promise) {
          this.deleteBufferCacheEntry(url);
        }
      },
    );
    this.bufferCache.set(url, promise);
    this.evictBufferCache(url);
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
    const voiceGains: GainNodeLike[] = [];
    const activeVoices = new Set<{ source: BufferSourceLike; gain: GainNodeLike }>();
    let loopTimer: unknown = null;
    let stopped = false;

    const clearLoopTimer = (): void => {
      if (loopTimer !== null) {
        this.clock.clearTimeout(loopTimer);
        this.timers.delete(loopTimer);
        loopTimer = null;
      }
    };

    const loopTrim = findAudioBufferTrimRange(loopBuffer);
    const useCrossfadeLoop = loopTrim.durationSec >= BGM_CROSSFADE_MIN_DURATION_SEC;

    if (!useCrossfadeLoop) {
      if (introBuffer !== null) {
        const introSource = context.createBufferSource();
        introSource.buffer = introBuffer;
        introSource.loop = false;
        introSource.connect(trackGain);
        introSource.onended = () => {
          try {
            introSource.disconnect();
          } catch {
            // 忽略断开异常
          }
        };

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
    } else {
      // 真实长 BGM：先裁去 MP3 头尾静音 padding，再用双轨 180ms 贴拍微交融循环，消除接缝且不破拍。
      const fadeSec = Math.min(BGM_WEB_CROSSFADE_SEC, loopTrim.durationSec * 0.15);
      const stepSec = Math.max(0.2, loopTrim.durationSec - fadeSec);

      const spawnLoopVoice = (
        when: number,
        fadeIn: boolean,
      ): { source: BufferSourceLike; gain: GainNodeLike } => {
        const source = context.createBufferSource();
        source.buffer = loopBuffer;
        source.loop = false;
        const voiceGain = context.createGain();
        if (fadeIn) {
          voiceGain.gain.setValueAtTime(0, when);
          voiceGain.gain.linearRampToValueAtTime(1, when + fadeSec);
        } else {
          voiceGain.gain.setValueAtTime(1, when);
        }
        const fadeOutStart = when + stepSec;
        voiceGain.gain.setValueAtTime(1, fadeOutStart);
        voiceGain.gain.linearRampToValueAtTime(0, fadeOutStart + fadeSec);

        source.connect(voiceGain);
        voiceGain.connect(trackGain);
        const voice = { source, gain: voiceGain };
        activeVoices.add(voice);
        source.onended = () => {
          activeVoices.delete(voice);
          try {
            source.disconnect();
            voiceGain.disconnect();
          } catch {
            // 忽略断开异常
          }
        };
        if (loopTrim.startSec > 0 || loopTrim.endSec < loopBuffer.duration) {
          source.start(when, loopTrim.startSec, loopTrim.durationSec);
        } else {
          source.start(when);
        }
        return voice;
      };

      const scheduleNextLoop = (delayMs: number): void => {
        clearLoopTimer();
        if (stopped || this.disposed || token !== this.token) {
          return;
        }
        const handle = this.clock.setTimeout(() => {
          this.timers.delete(handle);
          loopTimer = null;
          if (stopped || this.disposed || token !== this.token) {
            return;
          }
          spawnLoopVoice(context.currentTime, true);
          scheduleNextLoop(Math.max(120, Math.round(stepSec * 1000)));
        }, delayMs);
        this.timers.add(handle);
        loopTimer = handle;
      };

      if (introBuffer !== null) {
        const introTrim = findAudioBufferTrimRange(introBuffer);
        const introSource = context.createBufferSource();
        introSource.buffer = introBuffer;
        introSource.loop = false;
        const introGain = context.createGain();
        const introOverlap = Math.min(fadeSec * 0.5, introTrim.durationSec * 0.15);
        const loopStartAt = startTime + Math.max(0, introTrim.durationSec - introOverlap);
        if (introOverlap > 0.01) {
          introGain.gain.setValueAtTime(1, startTime);
          introGain.gain.setValueAtTime(1, loopStartAt);
          introGain.gain.linearRampToValueAtTime(0, loopStartAt + introOverlap);
        } else {
          introGain.gain.setValueAtTime(1, startTime);
        }
        introSource.connect(introGain);
        introGain.connect(trackGain);
        introSource.onended = () => {
          try {
            introSource.disconnect();
            introGain.disconnect();
          } catch {
            // 忽略断开异常
          }
        };
        if (introTrim.startSec > 0 || introTrim.endSec < introBuffer.duration) {
          introSource.start(startTime, introTrim.startSec, introTrim.durationSec);
        } else {
          introSource.start(startTime);
        }
        sources.push(introSource);
        voiceGains.push(introGain);

        spawnLoopVoice(loopStartAt, introOverlap > 0.01);
        const firstLoopDelayMs = Math.max(
          120,
          Math.round((Math.max(0, introTrim.durationSec - introOverlap) + stepSec) * 1000),
        );
        scheduleNextLoop(firstLoopDelayMs);
      } else {
        spawnLoopVoice(startTime, false);
        scheduleNextLoop(Math.max(120, Math.round(stepSec * 1000)));
      }
    }

    if (fadeMs > 0) {
      this.rampGain(context, trackGain, scriptVol, fadeMs);
    }

    this.adoptBgm(token, {
      introUrl,
      loopUrl,
      stop: (stopFadeMs = 0) => {
        if (stopped) {
          return;
        }
        stopped = true;
        clearLoopTimer();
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
        for (const voice of activeVoices) {
          try {
            if (stopFadeMs > 0) {
              voice.source.stop(stopAt);
            } else {
              voice.source.stop();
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
          for (const gain of voiceGains) {
            try {
              gain.disconnect();
            } catch {
              // 忽略。
            }
          }
          for (const voice of activeVoices) {
            try {
              voice.source.disconnect();
              voice.gain.disconnect();
            } catch {
              // 忽略。
            }
          }
          activeVoices.clear();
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
      resumeIfBlocked: () => undefined,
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
    const channelGain = context.createGain();
    channelGain.gain.value = clamp01(scriptVol);
    channelGain.connect(masterOut);

    let stopped = false;
    let endedCallback: (() => void) | null = null;
    const activeVoices = new Set<{ source: BufferSourceLike; gain: GainNodeLike }>();

    const useCrossfadeLoop =
      effectiveLoop &&
      Number.isFinite(buffer.duration) &&
      buffer.duration >= MIN_LOOPABLE_SFX_DURATION_SEC;

    if (useCrossfadeLoop) {
      const crossfadeSec = Math.min(SFX_CROSSFADE_MAX_SEC, buffer.duration * 0.25);
      const crossfadeMs = Math.round(crossfadeSec * 1000);
      const stepMs = Math.max(200, Math.round((buffer.duration - crossfadeSec) * 1000));

      const spawnVoice = (fadeInMs: number): { source: BufferSourceLike; gain: GainNodeLike } => {
        const src = context.createBufferSource();
        src.buffer = buffer;
        src.loop = false;
        const vGain = context.createGain();
        vGain.gain.value = fadeInMs > 0 ? 0 : 1;
        src.connect(vGain);
        vGain.connect(channelGain);
        src.start(context.currentTime);
        if (fadeInMs > 0) {
          this.rampGain(context, vGain, 1, fadeInMs);
        }
        const voice = { source: src, gain: vGain };
        activeVoices.add(voice);
        return voice;
      };

      const scheduleNextHandoff = (currentVoice: {
        source: BufferSourceLike;
        gain: GainNodeLike;
      }): void => {
        this.schedule(() => {
          if (stopped || !isStillValid()) {
            return;
          }
          const nextVoice = spawnVoice(crossfadeMs);
          this.rampGain(context, currentVoice.gain, 0, crossfadeMs);
          this.schedule(() => {
            activeVoices.delete(currentVoice);
            try {
              currentVoice.source.stop();
            } catch {
              // 忽略已自然结束
            }
            try {
              currentVoice.source.disconnect();
              currentVoice.gain.disconnect();
            } catch {
              // 忽略
            }
          }, crossfadeMs + 50);
          scheduleNextHandoff(nextVoice);
        }, stepMs);
      };

      const firstVoice = spawnVoice(0);
      scheduleNextHandoff(firstVoice);
    } else {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = effectiveLoop;
      source.connect(channelGain);
      const voice = { source, gain: channelGain };
      activeVoices.add(voice);
      source.onended = () => {
        activeVoices.delete(voice);
        try {
          source.disconnect();
          channelGain.disconnect();
        } catch {
          // 忽略重复断开异常
        }
        if (!stopped) {
          endedCallback?.();
        }
      };
      source.start(context.currentTime);
    }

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
        for (const voice of activeVoices) {
          try {
            if (fadeMs > 0) {
              voice.source.stop(now + fadeMs / 1000);
            } else {
              voice.source.stop();
            }
          } catch {
            // 忽略。
          }
        }
        const cleanup = (): void => {
          for (const voice of [...activeVoices]) {
            activeVoices.delete(voice);
            try {
              voice.source.disconnect();
              if (voice.gain !== channelGain) {
                voice.gain.disconnect();
              }
            } catch {
              // 忽略。
            }
          }
          try {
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
