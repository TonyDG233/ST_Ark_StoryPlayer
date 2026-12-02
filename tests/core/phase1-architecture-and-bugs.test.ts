// @vitest-environment happy-dom
/**
 * Phase 1 回归测试：
 * 1. 4 项底层硬 Bug 修复（actor.exit fadeMs / background fadeMs / 同拍 fade 顺序与清场 / Sticker & Subtitle 全参数与 block+keep）；
 * 2. 新增底层 IR 通道（hideDialog / delayMs / blocker / focusout / bgmVolume / sfx loop+stopSfx / preset）；
 * 3. 统一同头架构（Stage 1 & Stage 2 System Prompt + Tools 逐字节一致）、全局思考深度、可配置字数/分批阈值。
 */

import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ARK_EXTENSION_SETTINGS,
  normalizeExtensionSettings,
} from '../../src/adapters/st-host';
import {
  compileFromAnnotations,
  STAGING_DEFAULT_TIMINGS,
} from '../../src/core/compile/from-annotations';
import { runDirectorEngine } from '../../src/core/director/director-engine';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import { AssetLoader } from '../../src/ui/asset-loader';
import { createSpriteLayer } from '../../src/ui/sprites';

const PHASE1_ASSETS = {
  backgrounds: ['bg_room', 'bg_street'],
  portraits: ['p_amiya', 'p_kalts'],
  bgms: ['m_calm', 'm_battle'],
  sfx: ['d_gen_walk_n', 'd_avg_rain'],
};

const PHASE1_PKG: RuntimeCatalogPackage = {
  schemaVersion: 1,
  version: 'test-phase1',
  layoutScaleK: 1,
  onlineRules: {
    portraitTemplate: 'https://example.invalid/p/{pack}/{sprite}.png',
    backgroundTemplate: 'https://example.invalid/bg/{id}.png',
    bgmTemplate: 'https://example.invalid/bgm/{key}.mp3',
    sfxTemplate: 'https://example.invalid/sfx/{key}.mp3',
  },
  characters: [
    {
      id: 'avg_003_kalts_1',
      entityId: 'kalts',
      name: '凯尔希',
      aliases: ['K'],
      role: 'story_default',
      state: '常规',
      freq: 200,
    },
  ],
  portraits: {
    avg_003_kalts_1: {
      b: '1$1',
      ob: 'avg_003_kalts_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
  },
  backgrounds: [
    {
      id: 'bg_rhodesroom',
      freq: 500,
      label: '罗德岛舰桥控制室',
      region: '罗德岛',
      setting: 'indoor',
      tod: 'night',
      kw: ['舰桥', '控制室'],
    },
  ],
  bgms: [
    { k: 'm_sys_tech', dn: '科技', freq: 100, loop: 'https://example.invalid/m_sys_tech.mp3' },
  ],
  sfx: [{ k: 'd_gen_walk_n', freq: 5766, dur: 2100, single: 'https://example.invalid/s.mp3' }],
};

describe('Phase 1 · 4 项底层硬 Bug 修复与新增 IR 通道', () => {
  it('Bug #1：sprites.exit 尊重 fadeMs 平滑淡出，且淡出途中重新入场会取消旧退场避免误清', async () => {
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((
      tagName: string,
      options?: ElementCreationOptions,
    ) => {
      const el = options === undefined ? originalCreate(tagName) : originalCreate(tagName, options);
      if (tagName.toLowerCase() === 'img') {
        queueMicrotask(() => {
          (el as HTMLImageElement).dispatchEvent(new Event('load'));
        });
      }
      return el;
    }) as typeof document.createElement);

    vi.useFakeTimers();
    try {
      const loader = new AssetLoader({
        doc: document,
        resolver: {
          resolve: (id) =>
            id === 'p_amiya'
              ? 'https://example.invalid/p_amiya.png'
              : id === 'p_kalts'
                ? 'https://example.invalid/p_kalts.png'
                : null,
        },
        timeoutMs: 500,
      });
      const layer = createSpriteLayer({ doc: document, loader });
      document.body.appendChild(layer.element);

      await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'p_amiya' }]);
      const slotEl = layer.element.querySelector<HTMLElement>('[data-slot="1"]');
      expect(layer.getSlots()[1]?.portraitId).toBe('p_amiya');

      // 发起 350ms 淡出退场：200ms 时仍保留节点（opacity 过渡至 0），350ms 后才彻底清理
      const exitPromise = layer.apply([{ op: 'actor.exit', slot: 1, fadeMs: 350 }]);
      expect(slotEl?.style.opacity).toBe('0');
      expect(layer.getSlots()[1]?.portraitId).toBe('p_amiya');

      await vi.advanceTimersByTimeAsync(200);
      expect(layer.getSlots()[1]?.portraitId).toBe('p_amiya');

      await vi.advanceTimersByTimeAsync(200);
      await exitPromise;
      expect(layer.getSlots()[1]?.portraitId).toBeNull();
      expect(slotEl?.querySelector('img')).toBeNull();

      // 淡出中途重新入场：token 递增自动拦截旧淡出清理
      await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'p_amiya' }]);
      const abortedExit = layer.apply([{ op: 'actor.exit', slot: 1, fadeMs: 400 }]);
      await vi.advanceTimersByTimeAsync(150);
      await layer.apply([{ op: 'actor.enter', slot: 1, portraitId: 'p_kalts' }]);
      await vi.advanceTimersByTimeAsync(400);
      await abortedExit;
      expect(layer.getSlots()[1]?.portraitId).toBe('p_kalts');

      layer.element.remove();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('Bug #2：background 对象与顶层 backgroundFadeMs 均正确透传 fadeMs 与构图参数', () => {
    const jsonl = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_room',
        backgroundFadeMs: 500,
        text: '房间缓缓浮现。',
      }),
      JSON.stringify({
        background: {
          id: 'bg_street',
          fadeMs: 800,
          x: 20,
          y: -10,
          xScale: 1.1,
          yScale: 1.1,
          block: true,
        },
        text: '街道平移淡入。',
      }),
      JSON.stringify({
        background: null,
        backgroundFadeMs: 300,
        text: '画面归于黑暗。',
      }),
    ].join('\n');

    const res = compileFromAnnotations({ jsonl, allowedAssets: PHASE1_ASSETS });
    expect(res.structuralErrors).toEqual([]);
    expect(res.script.ops).toContainEqual({ op: 'stage.background', id: 'bg_room', fadeMs: 500 });
    expect(res.script.ops).toContainEqual({
      op: 'stage.background',
      id: 'bg_street',
      fadeMs: 800,
      x: 20,
      y: -10,
      xScale: 1.1,
      yScale: 1.1,
      block: true,
    });
    expect(res.script.ops).toContainEqual({
      op: 'stage.background',
      id: null,
      fadeMs: 300,
      block: false,
    });
  });

  it('Bug #3：同拍 fade out 先于切背景/换立绘、fade in 后于切背景；缺省 fade/flash 使用显式默认时长；stage.set 与 stage.clear 彻底清理相机与幕布残留', () => {
    const jsonl = [
      // 先打开滤镜、缩放、景深、幕布与立绘
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_room',
        actors: [{ action: 'enter', slot: 1, portraitId: 'p_amiya' }],
        cameraEffect: { effect: 'grayscale', amount: 0.8 },
        cameraZoom: { scale: 1.2 },
        focusout: { target: 'bg', to: 0.7 },
        curtain: { direction: 'top', alpha: 0.5 },
        flash: { color: '#ffffff' },
        text: '回忆开场。',
      }),
      // 同拍 fade: out + stage.set 切新场景：fade out 必须排在 stage.set 清理与新背景之前，且自动重置滤镜/缩放/景深/幕布
      JSON.stringify({
        op: 'stage.set',
        fade: { direction: 'out' },
        background: 'bg_street',
        text: '黑幕后切到街道。',
      }),
      // 同拍 background + fade: in：fade in 排在背景之后、台词之前
      JSON.stringify({
        background: 'bg_room',
        fade: { direction: 'in' },
        text: '画面重新亮起。',
      }),
      // 重新开启幕布与滤镜后执行 stage.clear，应同步清理 curtain 与 cameraEffect
      JSON.stringify({
        curtain: { direction: 'bottom', alpha: 0.4 },
        cameraEffect: { effect: 'chaos', amount: 0.5 },
        text: '暗幕降临。',
      }),
      JSON.stringify({ op: 'stage.clear' }),
    ].join('\n');

    const res = compileFromAnnotations({ jsonl, allowedAssets: PHASE1_ASSETS });
    expect(res.structuralErrors).toEqual([]);

    // 验证缺省 flash 使用 STAGING_DEFAULT_TIMINGS.flashMs
    expect(res.script.ops).toContainEqual({
      op: 'screen.flash',
      color: '#ffffff',
      durationMs: STAGING_DEFAULT_TIMINGS.flashMs,
    });

    // slice 2: fade out 必须排在 stage.background(bg_street) 之前，且自动清除了 cameraEffect/zoom/focusout/curtain
    const s2 = res.sliceToOpRange[2];
    expect(s2).toBeDefined();
    const s2Ops = res.script.ops.slice(s2?.start ?? 0, s2?.end ?? 0);
    const fadeOutIdx = s2Ops.findIndex(
      (op) =>
        op.op === 'screen.fade' &&
        op.direction === 'out' &&
        op.durationMs === STAGING_DEFAULT_TIMINGS.fadeMs,
    );
    const bgStreetIdx = s2Ops.findIndex(
      (op) => op.op === 'stage.background' && op.id === 'bg_street',
    );
    expect(fadeOutIdx).toBeGreaterThanOrEqual(0);
    expect(bgStreetIdx).toBeGreaterThan(fadeOutIdx);
    expect(s2Ops.some((op) => op.op === 'camera.effect' && op.amount === 0)).toBe(true);
    expect(s2Ops.some((op) => op.op === 'camera.zoom' && op.scale === 1)).toBe(true);
    expect(s2Ops.some((op) => op.op === 'camera.focusout' && op.to === 0)).toBe(true);
    expect(s2Ops.some((op) => op.op === 'screen.curtain' && op.alpha === 0)).toBe(true);

    // slice 3: fade in 排在 stage.background(bg_room) 之后、text.narrate 之前
    const s3 = res.sliceToOpRange[3];
    const s3Ops = res.script.ops.slice(s3?.start ?? 0, s3?.end ?? 0);
    const s3BgIdx = s3Ops.findIndex((op) => op.op === 'stage.background' && op.id === 'bg_room');
    const s3FadeInIdx = s3Ops.findIndex(
      (op) =>
        op.op === 'screen.fade' &&
        op.direction === 'in' &&
        op.durationMs === STAGING_DEFAULT_TIMINGS.fadeMs,
    );
    const s3TextIdx = s3Ops.findIndex((op) => op.op === 'text.narrate');
    expect(s3BgIdx).toBeGreaterThanOrEqual(0);
    expect(s3FadeInIdx).toBeGreaterThan(s3BgIdx);
    expect(s3TextIdx).toBeGreaterThan(s3FadeInIdx);

    // slice 5 (stage.clear): 发射 screen.curtain(alpha=0) 与 camera.effect(amount=0)
    const s5 = res.sliceToOpRange[5];
    const s5Ops = res.script.ops.slice(s5?.start ?? 0, s5?.end ?? 0);
    expect(s5Ops.some((op) => op.op === 'screen.curtain' && op.alpha === 0)).toBe(true);
    expect(s5Ops.some((op) => op.op === 'camera.effect' && op.amount === 0)).toBe(true);
  });

  it('Bug #4：Sticker / Subtitle 完整透传坐标、字号、对齐、颜色、multi/durationMs，默认 sticker.block=true 且尊重 keep', () => {
    const jsonl = [
      JSON.stringify({
        sticker: {
          id: 'st_1',
          text: '第一行铭文',
          x: 200,
          y: 260,
          width: 720,
          size: 26,
          alignment: 'left',
          color: '#ffddaa',
          delayMs: 30,
          durationMs: 400,
          multi: true,
          keep: true,
        },
      }),
      // 下一拍未写 sticker，但因上一拍显式声明 keep: true，绝不提前发射 text.stickerClear
      JSON.stringify({
        subtitle: {
          text: '常驻副标题',
          x: 180,
          y: 360,
          width: 800,
          size: 24,
          alignment: 'right',
          delayMs: 20,
          keep: true,
        },
      }),
      // 再下一拍未写 subtitle/sticker，均因 keep 保留；再显式传 null 才清空
      JSON.stringify({ text: '保留期间的旁白。' }),
      JSON.stringify({ sticker: null, subtitle: null }),
    ].join('\n');

    const res = compileFromAnnotations({ jsonl, allowedAssets: PHASE1_ASSETS });
    expect(res.structuralErrors).toEqual([]);
    expect(res.script.ops).toContainEqual({
      op: 'text.sticker',
      id: 'st_1',
      text: '第一行铭文',
      x: 200,
      y: 260,
      width: 720,
      size: 26,
      alignment: 'left',
      color: '#ffddaa',
      delayMs: 30,
      durationMs: 400,
      multi: true,
      block: true,
    });
    expect(res.script.ops).toContainEqual({
      op: 'text.subtitle',
      text: '常驻副标题',
      x: 180,
      y: 360,
      width: 800,
      size: 24,
      alignment: 'right',
      delayMs: 20,
    });

    // slice 3 期间没有提前 clear
    const s3 = res.sliceToOpRange[3];
    const s3Ops = res.script.ops.slice(s3?.start ?? 0, s3?.end ?? 0);
    expect(s3Ops.some((op) => op.op === 'text.stickerClear')).toBe(false);
    expect(s3Ops.some((op) => op.op === 'text.subtitle' && op.text === null)).toBe(false);

    // slice 4 显式清空
    const s4 = res.sliceToOpRange[4];
    const s4Ops = res.script.ops.slice(s4?.start ?? 0, s4?.end ?? 0);
    expect(s4Ops).toContainEqual({ op: 'text.stickerClear' });
    expect(s4Ops).toContainEqual({ op: 'text.subtitle', text: null });
  });

  it('已打通底层 IR 通道：hideDialog / delayMs / blocker(0..255归一) / focusout / bgmVolume / sfx(loop+stopSfx)', () => {
    const jsonl = [
      JSON.stringify({
        hideDialog: true,
        blocker: { r: 0, g: 0, b: 0, a: 0.65, aFrom: 0, durationMs: 500, block: true },
        focusout: { target: 'bg', from: 0, to: 0.8, durationMs: 450 },
        bgmVolume: { volume: 0.35, fadeMs: 700 },
        sfx: { key: 'd_avg_rain', channel: 'amb', volume: 0.6, loop: true, delayMs: 50 },
        delayMs: 600,
      }),
      JSON.stringify({
        sfx: { stop: true, channel: 'amb', fadeMs: 400 },
        blocker: null,
        focusout: null,
        bgmVolume: 0.8,
        text: '雨声渐歇。',
      }),
    ].join('\n');

    const res = compileFromAnnotations({ jsonl, allowedAssets: PHASE1_ASSETS });
    expect(res.structuralErrors).toEqual([]);
    expect(res.script.ops[0]).toEqual({ op: 'ui.dialog', variant: 'normal', visible: false });
    expect(res.script.ops).toContainEqual({
      op: 'screen.blocker',
      r: 0,
      g: 0,
      b: 0,
      a: 0.65,
      aFrom: 0,
      durationMs: 500,
      block: true,
    });
    expect(res.script.ops).toContainEqual({
      op: 'camera.focusout',
      target: 'bg',
      from: 0,
      to: 0.8,
      durationMs: 450,
    });
    expect(res.script.ops).toContainEqual({
      op: 'audio.bgmVolume',
      volume: 0.35,
      fadeMs: 700,
    });
    expect(res.script.ops).toContainEqual({
      op: 'audio.sfx',
      key: 'd_avg_rain',
      channel: 'amb',
      volume: 0.6,
      loop: true,
      delayMs: 50,
    });
    expect(res.script.ops).toContainEqual({ op: 'ctrl.delay', ms: 600 });
    expect(res.script.ops).toContainEqual({
      op: 'audio.stopSfx',
      channel: 'amb',
      fadeMs: 400,
    });
  });
});

describe('Phase 1 · 统一同头架构、全局思考深度与可配置阈值', () => {
  it('Stage 1 与 Stage 2 接收 100% 逐字节一致的 System Prompt 与完整 Tools（含 VFS），且全局 reasoningEffort 统一生效', async () => {
    const expanded = expandRuntimeCatalogPackage(PHASE1_PKG);
    const recordedBodies: Array<Record<string, unknown>> = [];
    let callIdx = 0;

    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      recordedBodies.push(body);
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    scenes: [
                      { lines: 'L001-L002', background: 'bg_rhodesroom', bgm: 'm_sys_tech' },
                    ],
                    characters: [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }],
                    backgrounds: ['bg_rhodesroom'],
                    bgms: ['m_sys_tech'],
                    sfx: ['d_gen_walk_n'],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1500, completion_tokens: 100, total_tokens: 1600 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  op: 'stage.set',
                  background: 'bg_rhodesroom',
                  text: '舰桥内一片寂静。',
                  sourceLines: [1, 1],
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 1700,
            prompt_cache_hit_tokens: 1400,
            completion_tokens: 80,
            total_tokens: 1780,
          },
        }),
        { status: 200 },
      );
    });

    const result = await runDirectorEngine({
      prose: '舰桥内一片寂静。',
      bundle: expanded.bundle,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-reasoner',
        indexMode: 'd0',
        reasoningEffort: 'high',
        twoStageThresholdChars: 0,
      },
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result.pipelineMode).toBe('two-stage');
    expect(recordedBodies).toHaveLength(2);

    const s1Msgs = recordedBodies[0]?.messages as Array<{ role: string; content: string }>;
    const s2Msgs = recordedBodies[1]?.messages as Array<{ role: string; content: string }>;

    // 1. System Prompt 逐字节 100% 一致
    expect(s2Msgs[0]?.content).toBe(s1Msgs[0]?.content);
    // 2. Tools 数组 100% 一致，且 Stage 2 恢复保留 vfs_read
    expect(recordedBodies[1]?.tools).toEqual(recordedBodies[0]?.tools);
    const toolNames = (
      (recordedBodies[1]?.tools ?? []) as Array<{ function?: { name?: string } }>
    ).map((t) => t.function?.name);
    expect(toolNames).toContain('vfs_read');
    expect(toolNames).toContain('vfs_grep');
    // 3. 全局统一 reasoningEffort 同步作用于 Stage 1 与 Stage 2
    expect(recordedBodies[0]?.reasoning_effort).toBe('high');
    expect(recordedBodies[1]?.reasoning_effort).toBe('high');
  });

  it('twoStageThresholdChars 可动态控制中短楼自动走单阶段、长楼走双阶段，且与双阶段共享同头 System', async () => {
    const expanded = expandRuntimeCatalogPackage(PHASE1_PKG);
    const singleBodies: Array<Record<string, unknown>> = [];
    const mockSingleFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      singleBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  op: 'stage.set',
                  background: 'bg_rhodesroom',
                  text: '短楼直出测试。',
                  sourceLines: [1, 1],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 1400, completion_tokens: 60, total_tokens: 1460 },
        }),
        { status: 200 },
      );
    });

    const shortRes = await runDirectorEngine({
      prose: '短楼直出测试。',
      bundle: expanded.bundle,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        indexMode: 'd0',
        twoStageThresholdChars: 3500,
      },
      fetchImpl: mockSingleFetch as unknown as typeof fetch,
    });

    expect(shortRes.pipelineMode).toBe('single');
    expect(singleBodies).toHaveLength(1);

    // 数值配置归一化钳位检查
    const norm = normalizeExtensionSettings({
      twoStageThresholdChars: 4200,
      stage2BatchMaxChars: 5000,
      stage2BatchMaxLines: 60,
    });
    expect(norm.twoStageThresholdChars).toBe(4200);
    expect(norm.stage2BatchMaxChars).toBe(5000);
    expect(norm.stage2BatchMaxLines).toBe(60);
  });
});
