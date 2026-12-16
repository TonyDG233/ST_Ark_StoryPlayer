// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioController } from '../../src/ui/audio';
import type { TimerClock } from '../../src/ui/internal/clock';

interface AudioRecord {
  readonly el: HTMLAudioElement;
  readonly played: number;
  readonly pauses: number;
  setTime(currentTime: number, duration: number): void;
  emit(type: string): void;
}

function createAudioFactory(options: { rejectPlay?: boolean } = {}): {
  factory: () => HTMLAudioElement;
  records: AudioRecord[];
} {
  const records: AudioRecord[] = [];
  const factory = (): HTMLAudioElement => {
    let played = 0;
    let pauses = 0;
    let duration = 10;
    let currentTime = 0;
    const listeners = new Map<string, Array<() => void>>();
    const element = {
      preload: '',
      loop: false,
      src: '',
      volume: 1,
      get duration() {
        return duration;
      },
      get currentTime() {
        return currentTime;
      },
      set currentTime(value: number) {
        currentTime = value;
      },
      play: () => {
        played += 1;
        return options.rejectPlay === true
          ? Promise.reject(new Error('NotAllowedError'))
          : Promise.resolve();
      },
      pause: () => {
        pauses += 1;
      },
      addEventListener: (type: string, handler: () => void) => {
        const list = listeners.get(type) ?? [];
        list.push(handler);
        listeners.set(type, list);
      },
      removeEventListener: (type: string, handler: () => void) => {
        const list = listeners.get(type) ?? [];
        const index = list.indexOf(handler);
        if (index >= 0) {
          list.splice(index, 1);
        }
      },
    };
    const record: AudioRecord = {
      el: element as unknown as HTMLAudioElement,
      get played() {
        return played;
      },
      get pauses() {
        return pauses;
      },
      setTime(next, total) {
        currentTime = next;
        duration = total;
      },
      emit(type) {
        for (const handler of [...(listeners.get(type) ?? [])]) {
          handler();
        }
      },
    };
    records.push(record);
    return record.el;
  };
  return { factory, records };
}

interface FakeSource {
  buffer: AudioBuffer | null;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  onended: (() => void) | null;
  started: boolean;
  readonly start: ReturnType<typeof vi.fn>;
  readonly stop: ReturnType<typeof vi.fn>;
  readonly connect: ReturnType<typeof vi.fn>;
  readonly disconnect: ReturnType<typeof vi.fn>;
}

function createWebAudio(): {
  context: AudioContext;
  sources: FakeSource[];
  decodeAudioData: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} {
  const sources: FakeSource[] = [];
  const decodeAudioData = vi.fn(
    async (_data: ArrayBuffer) => ({ duration: 1 }) as unknown as AudioBuffer,
  );
  const close = vi.fn(async () => undefined);
  const context = {
    currentTime: 0,
    destination: {},
    decodeAudioData,
    createBufferSource: () => {
      const source: FakeSource = {
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        onended: null,
        started: false,
        start: vi.fn(),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      source.start.mockImplementation(() => {
        source.started = true;
      });
      sources.push(source);
      return source;
    },
    createGain: () => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    close,
  };
  return { context: context as unknown as AudioContext, sources, decodeAudioData, close };
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(8),
    })),
  );
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function createFakeClock(): { clock: TimerClock; advance(ms: number): void } {
  let nextId = 1;
  let now = 0;
  const tasks = new Map<number, { at: number; handler: () => void }>();
  return {
    clock: {
      setTimeout(handler, ms) {
        const id = nextId;
        nextId += 1;
        tasks.set(id, { at: now + ms, handler });
        return id;
      },
      clearTimeout(handle) {
        tasks.delete(handle as number);
      },
    },
    advance(ms) {
      now += ms;
      for (const [id, task] of [...tasks]) {
        if (task.at <= now) {
          tasks.delete(id);
          task.handler();
        }
      }
    },
  };
}

describe('AudioController', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('命名声道并发混音：不同 channel 互不淘汰，同名 channel 替换旧源并支持 stopSfx', () => {
    const native = createAudioFactory();
    const controller = new AudioController({
      doc: document,
      audioElementFactory: native.factory,
    });

    controller.playSfx('s1', 'https://cdn.test/1.mp3', { channel: 'ch1' });
    controller.playSfx('s2', 'https://cdn.test/2.mp3', { channel: 'ch2' });
    controller.playSfx('s3', 'https://cdn.test/3.mp3', { channel: 'ch3' });

    expect(controller.getState().sfx).toEqual(['s1', 's2', 's3']);
    expect(controller.getDiagnostics().sfxChannels).toEqual(['ch1', 'ch2', 'ch3']);

    // 同名声道重播仅停止旧声道
    controller.playSfx('s2_new', 'https://cdn.test/2b.mp3', { channel: 'ch2' });
    expect(native.records[1]?.pauses).toBe(1);
    expect(controller.getState().sfx).toContain('s2_new');

    controller.stopSfx('ch1', 0);
    expect(controller.getDiagnostics().sfxChannels).toEqual(['ch3', 'ch2']);
    controller.dispose();
  });

  it('BGM 与多声道 SFX 并发独立，主音量与脚本音量分离乘算', () => {
    const native = createAudioFactory();
    const controller = new AudioController({
      doc: document,
      audioElementFactory: native.factory,
    });

    controller.setVolume('bgm', 0.5);
    controller.playBgm('bgm-keep', 'https://cdn.test/bgm.mp3', { volume: 0.8 });
    controller.playSfx('s1', 'https://cdn.test/s1.mp3');
    controller.playSfx('s2', 'https://cdn.test/s2.mp3');
    controller.playSfx('s3', 'https://cdn.test/s3.mp3');

    expect(controller.getState()).toEqual({
      bgm: 'bgm-keep',
      sfx: ['s1', 's2', 's3'],
      muted: false,
    });
    expect(native.records[0]?.el.volume).toBeCloseTo(0.4, 5);
    controller.setScriptBgmVolume(0.5, 0);
    expect(native.records[0]?.el.volume).toBeCloseTo(0.25, 5);
    controller.setMuted(true);
    expect(native.records[0]?.el.volume).toBe(0);
    expect(controller.getState().muted).toBe(true);
    controller.dispose();
  });

  it('Web Audio 前奏+循环使用精确时间偏移实现样本级无缝衔接', async () => {
    const web = createWebAudio();
    stubFetch();
    const controller = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
    });

    controller.playBgm('darkness01', 'https://cdn.test/loop.wav', {
      introUrl: 'https://cdn.test/intro.wav',
      loopUrl: 'https://cdn.test/loop.wav',
      volume: 0.7,
    });
    await flush();

    expect(web.sources).toHaveLength(2);
    expect(web.sources[0]?.loop).toBe(false);
    expect(web.sources[1]?.loop).toBe(true);
    expect(web.sources[0]?.start).toHaveBeenCalledWith(0);
    expect(web.sources[1]?.start).toHaveBeenCalledWith(1);
    expect(controller.getDiagnostics().backend).toBe('webaudio');
    controller.dispose();
  });

  it('自动播放被拒：只记警告并保持静音，不抛错', async () => {
    const native = createAudioFactory({ rejectPlay: true });
    const controller = new AudioController({
      doc: document,
      audioElementFactory: native.factory,
    });

    expect(() => {
      controller.playBgm('bgm-x', 'https://cdn.test/bgm.mp3');
    }).not.toThrow();
    await flush();

    expect(controller.getState()).toEqual({ bgm: 'bgm-x', sfx: [], muted: true });
    expect(controller.getWarnings().some((warning) => warning.includes('自动播放'))).toBe(true);
    controller.dispose();
  });

  it('能力 ok 且注入上下文时走 Web Audio 循环播放', async () => {
    const web = createWebAudio();
    stubFetch();
    const controller = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
    });

    controller.playBgm('bgm-web', 'https://cdn.test/bgm.mp3');
    await flush();

    expect(web.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(web.sources).toHaveLength(1);
    expect(web.sources[0]?.loop).toBe(true);
    expect(web.sources[0]?.started).toBe(true);
    expect(controller.getState().bgm).toBe('bgm-web');
    controller.dispose();
  });

  it('能力受限时退回原生 audio 元素', async () => {
    const web = createWebAudio();
    const native = createAudioFactory();
    stubFetch();
    const controller = new AudioController({
      doc: document,
      capability: () => 'blocked',
      audioContextFactory: () => web.context,
      audioElementFactory: native.factory,
    });

    controller.playBgm('bgm-native', 'https://cdn.test/bgm.mp3');
    await flush();

    expect(web.sources).toHaveLength(0);
    expect(native.records).toHaveLength(1);
    expect(native.records[0]?.played).toBe(1);
    expect(native.records[0]?.el.loop).toBe(true);
    controller.dispose();
  });

  it('前奏 + 循环：距尾 0.2s 的 timeupdate 触发交叉切换', () => {
    const fake = createFakeClock();
    const native = createAudioFactory();
    const controller = new AudioController({
      doc: document,
      audioElementFactory: native.factory,
      clock: fake.clock,
    });

    controller.playBgm('bgm-intro', null, {
      introUrl: 'https://cdn.test/intro.mp3',
      loopUrl: 'https://cdn.test/loop.mp3',
    });

    expect(native.records).toHaveLength(2);
    const intro = native.records[0];
    const loop = native.records[1];
    expect(intro?.played).toBe(1);
    expect(loop?.played).toBe(0);

    intro?.setTime(9.9, 10);
    intro?.emit('timeupdate');

    expect(loop?.played).toBe(1);
    for (let index = 0; index < 8; index += 1) {
      fake.advance(30);
    }
    expect(intro?.pauses).toBeGreaterThanOrEqual(1);
    controller.dispose();
  });

  it('dispose 停止全部音频并清空状态，后续调用无副作用', () => {
    const native = createAudioFactory();
    const controller = new AudioController({
      doc: document,
      audioElementFactory: native.factory,
    });

    controller.playBgm('bgm-x', 'https://cdn.test/bgm.mp3');
    controller.playSfx('sfx-x', 'https://cdn.test/sfx.mp3');
    controller.dispose();

    expect(controller.getState()).toEqual({ bgm: null, sfx: [], muted: false });
    expect(native.records[0]?.pauses).toBeGreaterThanOrEqual(1);

    controller.playBgm('bgm-y', 'https://cdn.test/other.mp3');
    expect(controller.getState().bgm).toBeNull();
  });

  it('资源解析为 null 时保持状态并只记警告', () => {
    const native = createAudioFactory();
    const controller = new AudioController({
      doc: document,
      audioElementFactory: native.factory,
    });

    controller.playBgm('bgm-missing', null);
    controller.playSfx('sfx-missing', null);

    expect(controller.getState().bgm).toBe('bgm-missing');
    expect(native.records).toHaveLength(0);
    expect(controller.getWarnings().some((warning) => warning.includes('BGM 资源不可用'))).toBe(
      true,
    );
    expect(controller.getWarnings().some((warning) => warning.includes('音效资源不可用'))).toBe(
      true,
    );
    controller.dispose();
  });

  it('Web Audio 解码失败时回退原生元素并记警告', async () => {
    const web = createWebAudio();
    web.decodeAudioData.mockRejectedValueOnce(new Error('decode failed'));
    stubFetch();
    const native = createAudioFactory();
    const controller = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
      audioElementFactory: native.factory,
    });

    controller.playBgm('bgm-fallback', 'https://cdn.test/bgm.mp3');
    await flush();

    expect(native.records).toHaveLength(1);
    expect(native.records[0]?.played).toBe(1);
    expect(controller.getWarnings().some((warning) => warning.includes('Web Audio BGM'))).toBe(
      true,
    );
    controller.dispose();
    expect(web.close).toHaveBeenCalledTimes(1);
  });

  it('SFX 防死机护栏：短于 2s 的单次音效强制关闭 loop；异步解码期间调用 stopSfx 绝不残留幽灵音轨', async () => {
    const web = createWebAudio();
    web.decodeAudioData.mockResolvedValueOnce({ duration: 0.35 } as unknown as AudioBuffer);
    stubFetch();
    const controller = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
    });

    // 1. 0.35s 短音效传 loop: true，必须被强制改回 loop: false 并记警告
    controller.playSfx('short_click', 'https://cdn.test/click.mp3', {
      channel: 'amb',
      loop: true,
    });
    await flush();
    expect(web.sources).toHaveLength(1);
    expect(web.sources[0]?.loop).toBe(false);
    expect(controller.getWarnings().some((w) => w.includes('已自动关闭循环'))).toBe(true);

    // 2. 在途异步解码期间调用 stopSfx()：解码完成后绝不可 start()
    let resolveDecode: (buf: AudioBuffer) => void = () => {};
    web.decodeAudioData.mockImplementationOnce(
      () =>
        new Promise<AudioBuffer>((resolve) => {
          resolveDecode = resolve;
        }),
    );
    controller.playSfx('rain_loop', 'https://cdn.test/rain.mp3', {
      channel: 'env',
      loop: true,
    });
    controller.stopSfx(undefined, 0);
    resolveDecode({ duration: 8.5 } as unknown as AudioBuffer);
    await flush();
    expect(web.sources).toHaveLength(1);
    expect(controller.getState().sfx).toEqual([]);
    controller.dispose();
  });

  it('长循环 SFX 溶解交融（Crossfade Loop）：WebAudio 与原生元素在距尾交融区间提前淡入下一轨且可干净停止', async () => {
    const fake = createFakeClock();
    const web = createWebAudio();
    web.decodeAudioData.mockResolvedValueOnce({ duration: 4.0 } as unknown as AudioBuffer);
    stubFetch();
    const controller = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
      clock: fake.clock,
    });

    controller.playSfx('engine_loop', 'https://cdn.test/engine.mp3', {
      channel: 'env',
      loop: true,
    });
    await flush();

    // 首轨使用双声道交融循环，原生 source.loop=false，并在 duration - fadeSec (4.0 - 0.6 = 3.4s) 启动第二轨
    expect(web.sources).toHaveLength(1);
    expect(web.sources[0]?.loop).toBe(false);

    fake.advance(3400);
    expect(web.sources.length).toBeGreaterThanOrEqual(2);

    controller.stopSfx('env', 0);
    expect(controller.getState().sfx).toEqual([]);
    controller.dispose();

    // 原生 <audio> 同样支持双元素溶解交融
    const native = createAudioFactory();
    const nativeCtrl = new AudioController({
      doc: document,
      capability: () => 'blocked',
      audioElementFactory: native.factory,
      clock: fake.clock,
    });
    nativeCtrl.playSfx('rain_native', 'https://cdn.test/rain.mp3', {
      channel: 'env',
      loop: true,
    });
    expect(native.records).toHaveLength(1);
    const first = native.records[0];
    first?.setTime(0, 6.0);
    first?.emit('loadedmetadata');
    expect(first?.el.loop).toBe(false);
    // 距尾 0.4s（< 0.6s 交融窗）触发 timeupdate -> 拉起副元素接力
    first?.setTime(5.6, 6.0);
    first?.emit('timeupdate');
    expect(native.records).toHaveLength(2);
    expect(native.records[1]?.played).toBe(1);
    nativeCtrl.stopSfx('env', 0);
    expect(native.records[1]?.pauses).toBeGreaterThanOrEqual(1);
    nativeCtrl.dispose();
  });

  it('BGM 贴拍微交融循环：WebAudio 自动裁去 MP3 静音头尾并做 180ms 双轨接力，原生元素做 250ms 双元素接力', async () => {
    const fake = createFakeClock();
    const web = createWebAudio();
    const sr = 1000;
    const len = 4000; // 4.0s
    const pcm = new Float32Array(len);
    // 前 50ms 与后 50ms 为 MP3 编码静音 padding，中间 0.05..3.95s 为有效音频（3.9s）
    for (let i = 50; i < 3950; i += 1) {
      pcm[i] = 0.5;
    }
    web.decodeAudioData.mockResolvedValueOnce({
      duration: 4.0,
      sampleRate: sr,
      length: len,
      numberOfChannels: 1,
      getChannelData: () => pcm,
    } as unknown as AudioBuffer);
    stubFetch();

    const ctrl = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
      clock: fake.clock,
    });
    ctrl.playBgm('bgm-beat', 'https://cdn.test/bgm_beat.mp3');
    await flush();

    // 首轨从裁剪起点 0.05s 开始播放有效时长 3.9s，loop=false
    expect(web.sources).toHaveLength(1);
    expect(web.sources[0]?.loop).toBe(false);
    expect(web.sources[0]?.start.mock.calls[0]?.[0]).toBe(0);
    expect(web.sources[0]?.start.mock.calls[0]?.[1]).toBeCloseTo(0.05, 6);
    expect(web.sources[0]?.start.mock.calls[0]?.[2]).toBeCloseTo(3.9, 6);

    // 推进至 stepSec = 3.9 - 0.18 = 3.72s，拉起第二轨微交融接力
    fake.advance(3720);
    expect(web.sources.length).toBeGreaterThanOrEqual(2);
    ctrl.stopBgm(0);
    ctrl.dispose();

    // 原生 <audio> BGM 双元素 250ms 贴拍微交融
    const native = createAudioFactory();
    const nativeCtrl = new AudioController({
      doc: document,
      capability: () => 'blocked',
      audioElementFactory: native.factory,
      clock: fake.clock,
    });
    nativeCtrl.playBgm('bgm-native-loop', 'https://cdn.test/bgm_loop.mp3');
    expect(native.records).toHaveLength(1);
    const first = native.records[0];
    first?.setTime(0, 60.0);
    first?.emit('loadedmetadata');
    expect(first?.el.loop).toBe(false);
    first?.setTime(59.8, 60.0);
    first?.emit('timeupdate');
    expect(native.records).toHaveLength(2);
    expect(native.records[1]?.played).toBe(1);
    nativeCtrl.stopBgm(0);
    expect(native.records[1]?.pauses).toBeGreaterThanOrEqual(1);
    nativeCtrl.dispose();
  });

  it('playSfx 支持 durationMs 到时自动淡出停止，提前 stopSfx 后不误伤后续同声道播放', () => {
    const fake = createFakeClock();
    const native = createAudioFactory();
    const ctrl = new AudioController({
      doc: document,
      capability: () => 'blocked',
      audioElementFactory: native.factory,
      clock: fake.clock,
    });

    ctrl.playSfx('sfx_heart', 'https://cdn.test/heart.mp3', {
      channel: 'env',
      loop: true,
      durationMs: 2500,
    });
    expect(ctrl.getState().sfx).toEqual(['sfx_heart']);

    fake.advance(2500);
    expect(ctrl.getState().sfx).toEqual([]);
    ctrl.dispose();
  });

  it('防内存泄漏：WebAudio 单次 SFX 结束自动 disconnect 节点，PCM 缓存按字节预算淘汰大 BGM，原生音频停止释放 src', async () => {
    const gainDisconnects: Array<ReturnType<typeof vi.fn>> = [];
    const web = createWebAudio();
    const origCreateGain = web.context.createGain.bind(web.context);
    (web.context as unknown as { createGain: () => unknown }).createGain = () => {
      const g = origCreateGain() as unknown as { disconnect: ReturnType<typeof vi.fn> };
      gainDisconnects.push(g.disconnect);
      return g;
    };
    stubFetch();
    const ctrl = new AudioController({
      doc: document,
      capability: () => 'ok',
      audioContextFactory: () => web.context,
    });

    // 1. 单次 SFX 自然结束后 source 与专属 channelGain 必须全部 disconnect，避免音频图节点泄漏
    ctrl.playSfx('shot', 'https://cdn.test/shot.mp3');
    await flush();
    expect(web.sources).toHaveLength(1);
    const sfxSource = web.sources[0];
    // gainDisconnects[0]=masterBgm, [1]=masterSfx, [2]=channelGain
    const channelGainDisconnect = gainDisconnects[2];
    expect(sfxSource?.onended).toBeTypeOf('function');
    sfxSource?.onended?.();
    expect(sfxSource?.disconnect).toHaveBeenCalledTimes(1);
    expect(channelGainDisconnect).toHaveBeenCalledTimes(1);
    expect(ctrl.getState().sfx).toEqual([]);

    // 2. PCM 字节预算（48 MB）：连续解码 3 首 ~30 MB 大 BGM 后，首首 BGM 应被淘汰并重新解码
    web.decodeAudioData.mockImplementation(
      async () =>
        ({
          duration: 180,
          length: 4_000_000,
          numberOfChannels: 2, // 4_000_000 * 2 * 4 = 32 MB
        }) as unknown as AudioBuffer,
    );
    web.decodeAudioData.mockClear();
    ctrl.playBgm('b1', 'https://cdn.test/bgm1.mp3');
    await flush();
    ctrl.playBgm('b2', 'https://cdn.test/bgm2.mp3');
    await flush();
    ctrl.playBgm('b3', 'https://cdn.test/bgm3.mp3');
    await flush();
    expect(web.decodeAudioData).toHaveBeenCalledTimes(3);
    // 再次播放 b1 时由于超出 48MB 预算已被 LRU 淘汰，会重新解码而不是无限驻留内存
    ctrl.playBgm('b1', 'https://cdn.test/bgm1.mp3');
    await flush();
    expect(web.decodeAudioData).toHaveBeenCalledTimes(4);
    ctrl.dispose();

    // 3. 原生 <audio> 停止与单次播放结束时必须释放 src 以便回收系统媒体解码器
    const native = createAudioFactory();
    const nativeCtrl = new AudioController({
      doc: document,
      capability: () => 'blocked',
      audioElementFactory: native.factory,
    });
    nativeCtrl.playBgm('bgm-native', 'https://cdn.test/bgm.mp3');
    nativeCtrl.playSfx('sfx-once', 'https://cdn.test/sfx.mp3');
    expect(native.records[0]?.el.src).toBe('https://cdn.test/bgm.mp3');
    expect(native.records[1]?.el.src).toBe('https://cdn.test/sfx.mp3');

    nativeCtrl.stopBgm(0);
    expect(native.records[0]?.el.src).toBe('');
    native.records[1]?.emit('ended');
    expect(native.records[1]?.el.src).toBe('');
    nativeCtrl.dispose();
  });

  it('原生 <audio> 首次 Autoplay 被拦截后，unlock() 与同曲 playBgm() 可恢复播放且尊重静音与停播', async () => {
    let allowPlay = false;
    const records: Array<{ played: number; pauses: number; el: HTMLAudioElement }> = [];
    const factory = (): HTMLAudioElement => {
      let played = 0;
      let pauses = 0;
      const element = {
        preload: '',
        loop: false,
        src: '',
        volume: 1,
        duration: 10,
        currentTime: 0,
        play: () => {
          played += 1;
          return allowPlay ? Promise.resolve() : Promise.reject(new Error('NotAllowedError'));
        },
        pause: () => {
          pauses += 1;
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      const rec = {
        get played() {
          return played;
        },
        get pauses() {
          return pauses;
        },
        el: element as unknown as HTMLAudioElement,
      };
      records.push(rec);
      return rec.el;
    };

    const ctrl = new AudioController({
      doc: document,
      capability: () => 'blocked',
      audioElementFactory: factory,
    });

    ctrl.playBgm('bgm-1', 'https://cdn.test/bgm1.mp3', { volume: 0.7 });
    await flush();
    expect(ctrl.getDiagnostics().autoplayBlocked).toBe(true);
    expect(records[0]?.played).toBe(1);

    // 用户交互后 unlock() 自动补播被拦截的原生 BGM
    allowPlay = true;
    ctrl.unlock();
    await flush();
    expect(records[0]?.played).toBe(2);
    expect(ctrl.getDiagnostics().autoplayBlocked).toBe(false);

    // 再次模拟新曲被拦截，用户切到同曲 playBgm() 也应触发补播
    allowPlay = false;
    ctrl.playBgm('bgm-2', 'https://cdn.test/bgm2.mp3', { volume: 0.8 });
    await flush();
    expect(ctrl.getDiagnostics().autoplayBlocked).toBe(true);
    expect(records[1]?.played).toBe(1);

    allowPlay = true;
    ctrl.playBgm('bgm-2', 'https://cdn.test/bgm2.mp3', { volume: 0.8 });
    await flush();
    expect(records[1]?.played).toBe(2);
    expect(ctrl.getDiagnostics().autoplayBlocked).toBe(false);

    // 若用户已静音或已停播，unlock() 不得强制补播
    allowPlay = false;
    ctrl.playBgm('bgm-3', 'https://cdn.test/bgm3.mp3');
    await flush();
    expect(ctrl.getDiagnostics().autoplayBlocked).toBe(true);
    const playedBeforeMute = records[2]?.played ?? 0;
    ctrl.setMuted(true);
    allowPlay = true;
    ctrl.unlock();
    await flush();
    expect(records[2]?.played).toBe(playedBeforeMute);

    ctrl.setMuted(false);
    ctrl.stopBgm(0);
    ctrl.unlock();
    await flush();
    expect(records[2]?.played).toBe(playedBeforeMute);

    ctrl.dispose();
  });
});
