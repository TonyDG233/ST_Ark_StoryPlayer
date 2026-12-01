// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createChatSidecarStorage } from '../../src/adapters/chat-sidecar-storage';
import {
  DEFAULT_ARK_EXTENSION_SETTINGS,
  normalizeExtensionSettings,
} from '../../src/adapters/st-host';
import { createStExtensionRuntime } from '../../src/app/mount';
import { createStoryPlayerController } from '../../src/app/player-controller';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import { DEFAULT_DIRECTOR_PROMPTS } from '../../src/core/director/default-prompts';
import {
  type DirectorBatchCompiledEvent,
  type DirectorStageProgressEvent,
  runDirectorEngine,
} from '../../src/core/director/director-engine';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import type { StageOp, StageScript } from '../../src/core/ir/schema';
import { AssetLoader } from '../../src/ui/asset-loader';
import { createStageRenderer } from '../../src/ui/stage-renderer';

const BATCH3_PKG: RuntimeCatalogPackage = {
  schemaVersion: 1,
  version: 'test-batch3',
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
    {
      id: 'char_002_amiya_1',
      entityId: 'amiya',
      name: '阿米娅',
      aliases: ['兔兔'],
      role: 'operator',
      state: '常规',
      freq: 240,
    },
  ],
  portraits: {
    avg_003_kalts_1: {
      b: '1$1',
      ob: 'avg_003_kalts_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
    char_002_amiya_1: {
      b: '1$1',
      ob: 'char_002_amiya_1',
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
    {
      id: 'bg_hillside',
      freq: 12,
      label: '荒原山丘北坡',
      region: '维多利亚',
      setting: 'outdoor',
      tod: 'dusk',
      kw: ['山丘', '北坡'],
    },
  ],
  bgms: [
    { k: 'm_sys_tech', dn: '科技', freq: 100, loop: 'https://example.invalid/m_sys_tech.mp3' },
  ],
  sfx: [{ k: 'd_gen_walk_n', freq: 5766, dur: 2100, single: 'https://example.invalid/s1.mp3' }],
};

function createStubAssetLoader(): AssetLoader {
  return new AssetLoader({
    doc: document,
    resolver: { resolve: () => null },
    timeoutMs: 200,
  });
}

describe('Batch 3 任务 1：编译层全原语 1:1 透传解锁与渲染器真实消费', () => {
  it('扁平协议与旧封套协议 1:1 透传全部新解锁原语，超界数值钳位 + 软警告不丢整条，并被 StageRenderer 无错消费', async () => {
    const expanded = expandRuntimeCatalogPackage(BATCH3_PKG);
    const jsonl = [
      // 1. 扁平 stage.set：带 bgTween + bgmFadeMs + actors[].pos(enter) + bgeffect 坐标 + cameraZoom + cameraEffect
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        bgTween: {
          xFrom: -40,
          xTo: 20,
          xScaleTo: 1.15,
          yScaleTo: 1.15,
          durationMs: 600,
          ease: 'OutQuad',
        },
        bgm: 'm_sys_tech',
        bgmFadeMs: 800,
        bgeffect: { name: 'rain', x: 10, y: -20, layer: 1, flip: true },
        actors: [
          {
            action: 'enter',
            slot: 1,
            portraitId: 'avg_003_kalts_1',
            pos: { posfrom: [-120, 0], posto: [0, 0], durationMs: 400 },
            scale: 1.05,
          },
        ],
        cameraZoom: { scale: 1.2, durationMs: 500 },
        cameraEffect: { effect: 'grayscale', amount: 0.7, durationMs: 300, keep: true },
        text: '舰桥的灯光暗了下来。',
        sourceLines: [1, 1],
      }),
      // 2. 扁平增量：actors[].action(jump / shake / move / zoom) + 精细 cameraShake(含超界钳位) + effect 坐标旋转 + curtain 方向羽化(含超界钳位)
      JSON.stringify({
        actors: [
          { action: 'jump', slot: 1, power: 30, times: 2, durationMs: 360 },
          { action: 'move', slot: 1, pos: { x: 60, y: -10, durationMs: 280 } },
        ],
        cameraShake: {
          amplitude: 160,
          durationMs: 350,
          xStrength: 24,
          yStrength: 12,
          vibrato: 18,
          randomness: 90,
          fadeOut: true,
        },
        effect: { name: 'slash', x: 120, y: -40, roz: 35, layer: 2 },
        curtain: { direction: 9, alpha: 1.5, fadeMs: 400, grad: true },
        speaker: '凯尔希',
        text: '“全体注意警戒。”',
        sourceLines: [2, 2],
      }),
      // 3. 显式 BGM 淡出停曲 + 方向滑出离场 + cameraEffect 清零 + curtain 清退 + 8 项 decision（突破旧 6 项截断）
      JSON.stringify({
        bgm: null,
        bgmFadeMs: 1200,
        cameraEffect: null,
        curtain: 'clear',
        actors: [{ action: 'exit', slot: 1, direction: 'left', durationMs: 320 }],
        text: '一切归于沉寂。',
        decision: {
          options: ['选项1', '选项2', '选项3', '选项4', '选项5', '选项6', '选项7', '选项8'],
        },
        sourceLines: [3, 3],
      }),
      // 4. 旧版 { slice, op, payload } 封套兼容测试（含 bgm: "none" 与 cameraZoom 数字简写）
      JSON.stringify({
        slice: 10,
        op: 'stage.patch',
        payload: {
          bgm: 'none',
          bgmFadeMs: 500,
          cameraZoom: 1,
          cameraEffect: { kind: 'colorinverse', amount: 0.5, durationMs: 200 },
          text: '旧版存档协议完全兼容。',
        },
      }),
    ].join('\n');

    const compiled = compileFromAnnotations({
      jsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
    });

    // 超界钳位只记软 warning，不写阻断性 structuralErrors
    expect(compiled.structuralErrors).toEqual([]);
    expect(compiled.warnings.some((w) => w.includes('cameraShake.amplitude'))).toBe(true);
    expect(compiled.warnings.some((w) => w.includes('curtain.direction'))).toBe(true);
    expect(compiled.warnings.some((w) => w.includes('curtain.alpha'))).toBe(true);

    const ops = compiled.script.ops;
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'stage.backgroundTween',
        xFrom: -40,
        xTo: 20,
        xScaleTo: 1.15,
        durationMs: 600,
        ease: 'OutQuad',
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({ op: 'audio.bgm', key: 'm_sys_tech', fadeMs: 800 }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'stage.bgEffect',
        name: 'avg_rain',
        x: 10,
        y: -20,
        layer: 1,
        flip: true,
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'actor.enter',
        slot: 1,
        portraitId: 'avg_003_kalts_1',
        fromX: -120,
        fromY: 0,
        x: 0,
        y: 0,
        scale: 1.05,
        fadeMs: 400,
      }),
    );
    expect(ops).toContainEqual({ op: 'camera.zoom', scale: 1.2, durationMs: 500 });
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'camera.effect',
        effect: 'grayscale',
        amount: 0.7,
        durationMs: 300,
        keep: true,
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'actor.action',
        slot: 1,
        action: 'jump',
        power: 30,
        times: 2,
        durationMs: 360,
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'actor.action',
        slot: 1,
        action: 'move',
        x: 60,
        y: -10,
        durationMs: 280,
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'camera.shake',
        amplitude: 100,
        durationMs: 350,
        xStrength: 24,
        yStrength: 12,
        vibrato: 18,
        randomness: 90,
        fadeOut: true,
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'stage.effect',
        name: 'avg_slash',
        x: 120,
        y: -40,
        roz: 35,
        layer: 2,
      }),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({
        op: 'screen.curtain',
        direction: 7,
        alpha: 1,
        fadeMs: 400,
        grad: true,
      }),
    );
    expect(ops).toContainEqual({ op: 'audio.stopBgm', fadeMs: 1200 });
    expect(ops).toContainEqual(
      expect.objectContaining({ op: 'actor.action', slot: 1, action: 'exit', direction: 'left' }),
    );
    expect(ops).toContainEqual({ op: 'screen.curtain', direction: -1, fadeMs: 400 });
    expect(ops).toContainEqual({ op: 'audio.stopBgm', fadeMs: 500 });
    expect(ops).toContainEqual(
      expect.objectContaining({ op: 'camera.effect', effect: 'colorinverse', amount: 0.5 }),
    );
    const decisionOp = ops.find((o) => o.op === 'flow.decision');
    expect(decisionOp?.op === 'flow.decision' ? decisionOp.options : []).toHaveLength(8);

    // 验证 StageRenderer 逐条真实消费不抛异常
    const host = document.createElement('div');
    document.body.appendChild(host);
    const renderer = createStageRenderer({
      doc: document,
      container: host,
      assetLoader: createStubAssetLoader(),
      instant: true,
    });
    for (const op of ops) {
      await renderer.applyOp(op, { instant: true });
    }
    expect(renderer.getCamera().getEffect().inverse).toBe(0.5);
    renderer.dispose();
    host.remove();
  });
});

describe('Batch 3 任务 2：流式 appendOps 水位线锁、4 个生产边界态与可选开关', () => {
  it('appendOps 严格遵守 playedSliceWatermark 不重播前序、追尾等待态不提前结束且新批到达自动解锁', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const controller = createStoryPlayerController({
      doc: document,
      container,
      assetLoader: createStubAssetLoader(),
      instant: true,
      storage: null,
    });

    const resetSpy = vi.spyOn(controller.renderer, 'reset');
    const applyOpSpy = vi.spyOn(controller.renderer, 'applyOp');

    const batch1: StageScript = {
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'stage.background', id: 'bg_rhodesroom' },
        { op: 'audio.bgm', key: 'm_sys_tech' },
        { op: 'text.narrate', text: '第一批第1句。' },
        { op: 'text.say', speaker: '凯尔希', text: '第一批第2句。' },
      ],
    };

    await controller.load(batch1, {
      startImmediately: true,
      streaming: true,
      streamStatusLabel: '已开播（后台补齐第 2/2 批）…',
    });

    expect(resetSpy).toHaveBeenCalledTimes(1);
    let snap = controller.getSnapshot();
    expect(snap.phase).toBe('waiting_input');
    expect(snap.text).toBe('第一批第1句。');
    expect(snap.streaming).toBe(true);
    expect(snap.playedSliceWatermark).toBe(2);

    // 推进到第 1 批末句，再继续点击推进 -> 进入追尾等待态（waiting_stream），绝不误判 ended！
    await controller.advance();
    expect(controller.getSnapshot().text).toBe('第一批第2句。');
    await controller.advance();

    snap = controller.getSnapshot();
    expect(snap.phase).toBe('waiting_stream');
    expect(snap.streaming).toBe(true);
    expect(snap.playedSliceWatermark).toBe(3);
    const badge = container.querySelector('.ark-sp-stream-badge') as HTMLElement | null;
    expect(badge?.hidden).toBe(false);
    expect(badge?.hasAttribute('data-waiting')).toBe(true);
    expect(badge?.textContent).toContain('正在生成后续演出');

    // 在追尾等待态再次点击 advance，保持 waiting_stream 不崩不结束
    await controller.advance();
    expect(controller.getSnapshot().phase).toBe('waiting_stream');

    const bgCallsBeforeAppend = applyOpSpy.mock.calls.filter(
      (c) => (c[0] as StageOp).op === 'stage.background',
    ).length;
    const bgmCallsBeforeAppend = applyOpSpy.mock.calls.filter(
      (c) => (c[0] as StageOp).op === 'audio.bgm',
    ).length;

    // 第 2 批到达：appendOps 纯尾追加 + 自动解除追尾等待态并无缝进入第 2 批第 1 句！
    await controller.appendOps(
      [
        { op: 'text.narrate', text: '第二批第1句（自动接续）。' },
        { op: 'text.say', speaker: '阿米娅', text: '第二批终句。' },
      ],
      { isFinal: true, batchIndex: 1, totalBatches: 2 },
    );

    // 水位线锁核验：绝未调用 renderer.reset，也绝未重演第 1 批的背景与 BGM！
    expect(resetSpy).toHaveBeenCalledTimes(1);
    const bgCallsAfterAppend = applyOpSpy.mock.calls.filter(
      (c) => (c[0] as StageOp).op === 'stage.background',
    ).length;
    const bgmCallsAfterAppend = applyOpSpy.mock.calls.filter(
      (c) => (c[0] as StageOp).op === 'audio.bgm',
    ).length;
    expect(bgCallsAfterAppend).toBe(bgCallsBeforeAppend);
    expect(bgmCallsAfterAppend).toBe(bgmCallsBeforeAppend);

    snap = controller.getSnapshot();
    expect(snap.phase).toBe('waiting_input');
    expect(snap.streaming).toBe(false);
    expect(snap.text).toBe('第二批第1句（自动接续）。');
    expect(snap.totalDialogues).toBe(4);
    expect(snap.playedSliceWatermark).toBe(4);

    // 推进到终句并完结
    await controller.advance();
    expect(controller.getSnapshot().text).toBe('第二批终句。');
    await controller.advance();
    expect(controller.getSnapshot().phase).toBe('ended');

    controller.dispose();
    container.remove();
  });

  it('runDirectorEngine 流式回调逐批触发；第 2 批网络中断时保留第 1 批并标 partial=true，且不丢失已完成行号', async () => {
    const expanded = expandRuntimeCatalogPackage(BATCH3_PKG);
    const longProse = Array.from(
      { length: 68 },
      (_, i) =>
        `第${i + 1}段：荒原北坡的风声呼啸而过，凯尔希站在高处观察远方移动城市的轮廓，手持战术终端记录气象与源石尘浓度变化，准备下一步行动部署。`,
    ).join('\n\n');

    let callNum = 0;
    const mockFetch = vi.fn(async (_url: string, _init?: RequestInit) => {
      callNum += 1;
      if (callNum === 1) {
        // Stage 1 直接返回通告单
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    scenes: [{ lines: 'L001-L060', background: 'bg_hillside', bgm: 'm_sys_tech' }],
                    characters: [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }],
                    backgrounds: ['bg_hillside'],
                    bgms: ['m_sys_tech'],
                    sfx: [],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1500, completion_tokens: 120, total_tokens: 1620 },
          }),
          { status: 200 },
        );
      }
      if (callNum === 2) {
        // Stage 2 Turn 1: append_beats 写入第 1 批（L001..L035）并即时流式推出
        const batch1 = Array.from({ length: 35 }, (_, i) => ({
          ...(i === 0 ? { op: 'stage.set', background: 'bg_hillside', bgm: 'm_sys_tech' } : {}),
          text: `第${i + 1}段风声。`,
          sourceLines: [i + 1, i + 1],
        }));
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'b3_a1',
                      type: 'function',
                      function: {
                        name: 'append_beats',
                        arguments: JSON.stringify({ beats: batch1 }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 1600, completion_tokens: 200, total_tokens: 1800 },
          }),
          { status: 200 },
        );
      }
      // Stage 2 Turn 2 模拟网络中断
      throw new Error('simulated network reset on batch 2');
    });

    const progressEvents: DirectorStageProgressEvent[] = [];
    const batchEvents: DirectorBatchCompiledEvent[] = [];

    const result = await runDirectorEngine({
      prose: longProse,
      bundle: expanded.bundle,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        indexMode: 'd0',
        twoStageThresholdChars: 0,
      },
      fetchImpl: mockFetch as unknown as typeof fetch,
      onStageProgress: (ev) => progressEvents.push(ev),
      onBatchCompiled: (ev) => {
        batchEvents.push(ev);
      },
    });

    expect(result.partial).toBe(true);
    expect(result.script.ops.length).toBeGreaterThan(0);
    expect(result.completedLineRange).toMatch(/^L001\.\.L\d{3}$/u);
    expect(progressEvents.some((e) => e.stage === 'stage1_ready')).toBe(true);
    expect(progressEvents.some((e) => e.stage === 'aborted')).toBe(true);
    expect(batchEvents).toHaveLength(2);
    expect(batchEvents[0]?.isFinal).toBe(false);
    expect(batchEvents[0]?.newOps.length).toBeGreaterThan(0);
    expect(batchEvents[1]?.isFinal).toBe(true);
    expect(batchEvents[1]?.partial).toBe(true);
    expect(batchEvents[1]?.failed).toBe(true);
  });

  it('酒馆挂载端：流式期间零 COW 上传，完结后仅落盘 1 次；中途失败绝不覆盖已有完整旁挂档；streamingPlayback 可关闭', async () => {
    expect(normalizeExtensionSettings({}).streamingPlayback).toBe(true);
    expect(normalizeExtensionSettings({ streamingPlayback: false }).streamingPlayback).toBe(false);

    // 构造轻量 ST 宿主与长楼层（68 段 > 60 行且 > 3800 字，触发两阶段 >= 2 批）
    const longFloor = Array.from(
      { length: 68 },
      (_, i) =>
        `第${i + 1}段：荒原北坡的风声呼啸而过，凯尔希站在高处观察远方移动城市的轮廓，手持战术终端记录气象与源石尘浓度变化，准备下一步行动部署。`,
    ).join('\n\n');

    const chatEl = document.createElement('div');
    chatEl.id = 'chat';
    const mesEl = document.createElement('div');
    mesEl.className = 'mes';
    mesEl.setAttribute('mesid', '1');
    mesEl.innerHTML = `<div class="mes_text"></div>`;
    chatEl.appendChild(mesEl);
    document.body.appendChild(chatEl);

    const extSettingsStore: Record<string, unknown> = {};
    const fakeWin = window as unknown as Record<string, unknown>;
    const prevSt = fakeWin.SillyTavern;
    fakeWin.SillyTavern = {
      getContext: () => ({
        chatId: 'batch3-stream-chat',
        characterId: 'char-b3',
        name1: '博士',
        name2: '凯尔希',
        chat: [
          { is_user: true, name: '博士', mes: '出发吧。' },
          { is_user: false, name: '凯尔希', mes: longFloor, swipe_id: 0 },
        ],
        extensionSettings: extSettingsStore,
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }),
      }),
    };

    const uploadCalls: string[] = [];
    let uploadsBeforeRun = 0;
    const uploadedFiles = new Map<string, string>();
    let failSecondBatch = false;
    let apiCallInRun = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/files/upload')) {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
        uploadCalls.push(payload.name);
        uploadedFiles.set(payload.name, payload.data);
        return new Response(JSON.stringify({ path: `/user/files/${payload.name}` }), {
          status: 200,
        });
      }
      if (url.includes('/api/files/delete')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/user/files/')) {
        const fname = url.split('/user/files/')[1] ?? '';
        const b64 = uploadedFiles.get(fname);
        if (b64) {
          return new Response(Buffer.from(b64, 'base64').toString('utf8'), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }
      if (url.includes('/chat/completions')) {
        apiCallInRun += 1;
        if (apiCallInRun === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      scenes: [
                        { lines: 'L001-L060', background: 'bg_hillside', bgm: 'm_sys_tech' },
                      ],
                      characters: [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }],
                      backgrounds: ['bg_hillside'],
                      bgms: ['m_sys_tech'],
                      sfx: [],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1500, completion_tokens: 100, total_tokens: 1600 },
            }),
            { status: 200 },
          );
        }
        if (failSecondBatch && apiCallInRun >= 3) {
          throw new Error('batch 2 aborted');
        }
        // 流式中间（在所有批结束前）断言本轮 COW 上传次数必为 0！
        if (apiCallInRun === 3 && !failSecondBatch) {
          expect(uploadCalls.length - uploadsBeforeRun).toBe(0);
        }
        if (apiCallInRun === 2) {
          const b1 = Array.from({ length: 35 }, (_, i) => ({
            ...(i === 0 ? { op: 'stage.set', background: 'bg_hillside', bgm: 'm_sys_tech' } : {}),
            text: `第${i + 1}段演播。`,
            sourceLines: [i + 1, i + 1],
          }));
          return new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'st_a1',
                        type: 'function',
                        function: {
                          name: 'append_beats',
                          arguments: JSON.stringify({ beats: b1 }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 1400, completion_tokens: 180, total_tokens: 1580 },
            }),
            { status: 200 },
          );
        }
        if (apiCallInRun === 3) {
          const b2 = Array.from({ length: 33 }, (_, i) => ({
            text: `第${i + 36}段演播。`,
            sourceLines: [i + 36, i + 36],
          }));
          return new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'st_a2',
                        type: 'function',
                        function: {
                          name: 'append_beats',
                          arguments: JSON.stringify({ beats: b2 }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 1600, completion_tokens: 180, total_tokens: 1780 },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'st_fin',
                      type: 'function',
                      function: { name: 'finish_script', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 1700, completion_tokens: 40, total_tokens: 1740 },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const sidecarStorage = createChatSidecarStorage({
      win: window,
      fetchImpl: mockFetch as unknown as typeof fetch,
      debounceMs: 0,
    });

    const rt = createStExtensionRuntime({
      win: window,
      doc: document,
      instant: true,
      embeddedAssets: { runtimeCatalogsJson: BATCH3_PKG },
      fetchImpl: mockFetch as unknown as typeof fetch,
      sidecarStorage,
    });

    try {
      rt.updateSettings({
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        indexMode: 'd0',
        twoStageThresholdChars: 0,
        streamingPlayback: true,
        prtsOnlineAssets: false,
      });

      // 1. 完整流式播放：中途 0 次 COW 上传，完结后恰好落盘 1 次
      apiCallInRun = 0;
      uploadsBeforeRun = uploadCalls.length;
      failSecondBatch = false;
      await rt.playFloor(1, { openStage: true });
      await new Promise((r) => setTimeout(r, 30));
      expect(apiCallInRun).toBeGreaterThanOrEqual(3);
      expect(uploadCalls).toHaveLength(1);
      const completeUploadName = uploadCalls[0];

      // 2. 强制重导但第 2 批中途网络失败：已播前序保留，且绝不覆盖已有完整旁挂档（uploadCalls 保持 1！）
      apiCallInRun = 0;
      uploadsBeforeRun = uploadCalls.length;
      failSecondBatch = true;
      await rt.playFloor(1, { forceRedirect: true, openStage: true });
      await new Promise((r) => setTimeout(r, 30));
      expect(uploadCalls).toHaveLength(1);
      expect(uploadCalls[0]).toBe(completeUploadName);
      expect(rt.controller.getSnapshot().partialStream).toBe(true);

      // 3. 关闭 streamingPlayback 开关：验证降级回整楼写完再播，且仍正常落盘 1 次
      rt.updateSettings({ streamingPlayback: false });
      apiCallInRun = 0;
      uploadsBeforeRun = uploadCalls.length;
      failSecondBatch = false;
      await rt.playFloor(1, { forceRedirect: true, openStage: true });
      await new Promise((r) => setTimeout(r, 30));
      expect(uploadCalls).toHaveLength(2);
      expect(rt.controller.getSnapshot().streaming).toBe(false);
    } finally {
      rt.dispose();
      chatEl.remove();
      if (prevSt === undefined) {
        delete fakeWin.SillyTavern;
      } else {
        fakeWin.SillyTavern = prevSt;
      }
    }
  });
});

describe('Batch 3 任务 3：提示词 3 项精准收口与中性协议核验', () => {
  it('default-prompts.json 包含新原语中性语法与 3 项收口文案，且不含预设宏/推荐区间', () => {
    const s1 = DEFAULT_DIRECTOR_PROMPTS.twoStage.stage1UserTask.join('\n');
    const s2 = DEFAULT_DIRECTOR_PROMPTS.twoStage.stage2FullFloorUserTask.join('\n');
    const fullMd = DEFAULT_DIRECTOR_PROMPTS.playbooks.fullMarkdown.join('\n');

    expect(s1).toContain('scenes[].background');
    expect(s2).toContain('备选背景');
    expect(s2).toContain('夹心段');
    expect(s2).toContain('各自闭合 `*...*`');
    expect(s2).toContain('悬空逗号');
    expect(s2).toContain('严禁将角色动作描写混入带 `speaker` 的对话栏');

    for (const field of [
      'cameraZoom',
      'cameraEffect',
      'bgTween',
      'bgmFadeMs',
      'xStrength',
      'roz',
    ]) {
      expect(fullMd).toContain(field);
    }
    expect(fullMd).not.toContain('严禁滥用');
  });
});
