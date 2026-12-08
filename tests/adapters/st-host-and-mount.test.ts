// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRuntimeDirectorCatalogs } from '../../src/adapters/browser-director';
import { createCatalogAssetResolver } from '../../src/adapters/catalog-asset-resolver';
import {
  buildArkChatBundle,
  createIndexedDbChatArchiveBackend,
  isValidArkChatBundle,
} from '../../src/adapters/chat-archive-persistence';
import { computeChatHash, createChatSidecarStorage } from '../../src/adapters/chat-sidecar-storage';
import {
  buildFloorCacheKey,
  createFloorDirectorCache,
  extractStableProseForCache,
  hashFloorText,
  normalizeFloorCacheEntry,
} from '../../src/adapters/director-cache';
import {
  createRuntimeLogger,
  formatRuntimeLogLine,
  sanitizeLogString,
} from '../../src/adapters/runtime-logger';
import {
  API_KEY_OBFUSCATION_PREFIX,
  attachStLatestFloorButton,
  DEFAULT_ARK_EXTENSION_SETTINGS,
  deobfuscateApiKey,
  MAX_EXTENSION_SETTINGS_BYTES,
  obfuscateApiKey,
  readRawStChatId,
  readStChatFloors,
  readStChatIdentity,
  readStExtensionSettings,
  readStFloorMessage,
  readStHostNames,
  registerTavernHelperScriptButton,
  resolveHostEnvironment,
  ST_EXTENSION_SETTINGS_KEY,
  sendStHostChatMessage,
  subscribeStHostEvents,
  TAVERN_HELPER_MAIN_BUTTON_NAME,
  writeStExtensionSettings,
} from '../../src/adapters/st-host';
import {
  ARK_HOST_RUNTIME_KEY,
  ARK_PLAYER_STYLE_ID,
  bootstrapSelfContained,
  createStExtensionRuntime,
} from '../../src/app/mount';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import { resolvePortraitRenderPlan } from '../../src/ui/stage-layout';

const SAMPLE_RUNTIME_PKG: RuntimeCatalogPackage = {
  schemaVersion: 1,
  version: '0.1.0-test',
  layoutScaleK: 0.72,
  onlineRules: {
    portraitTemplate: 'https://cdn.test/char/{pack}/{name}.png',
    backgroundTemplate: 'https://cdn.test/bg/{id}.png',
    bgmTemplate: 'https://cdn.test/bgm/{resource}.mp3',
    sfxTemplate: 'https://cdn.test/sfx/{resource}.mp3',
  },
  characters: [
    {
      id: 'char_002_amiya_1',
      entityId: 'char_002_amiya',
      name: '阿米娅',
      role: 'story_default',
      state: '常规',
      freq: 500,
      defaultSprite: '1$1',
    },
    {
      id: 'avg_003_kalts_1',
      entityId: 'char_003_kalts',
      name: '凯尔希',
      role: 'story_default',
      state: '常规',
      freq: 420,
      defaultSprite: '1$1',
    },
  ],
  portraits: {
    char_002_amiya_1: {
      b: '1$1',
      ob: 'char_002_amiya_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
    avg_003_kalts_1: {
      b: '1$1',
      ob: 'avg_003_kalts_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
  },
  backgrounds: [{ id: 'bg_rhodesroom', grp: 'avg_bkg_rhodes', freq: 200 }],
  bgms: [{ k: 'm_dia_rhodes', dn: '罗德岛日常', freq: 100 }],
};

describe('RuntimeLogger 脱敏结构化日志与环形缓冲', () => {
  it('输出统一前缀、自动脱敏敏感 Key/Bearer 并受环形上限保护', () => {
    const infoSpy = vi.fn();
    const fakeWin = {
      console: { info: infoSpy, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as Window;
    const logger = createRuntimeLogger({
      version: '0.1.0',
      scriptWin: fakeWin,
      maxEntries: 25,
    });

    const entry = logger.info('boot', '初始化完成 sk-secret12345678', {
      apiKey: 'sk-live-abcdef',
      chatId: 'st:0:abcd',
    });
    expect(entry.message).not.toContain('sk-secret12345678');
    expect(entry.meta?.apiKey).toBe('***');
    expect(formatRuntimeLogLine('0.1.0', entry)).toContain('[ArkStoryPlayer v0.1.0][boot]');
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(sanitizeLogString('Bearer tok_12345678 ok')).toBe('*** ok');

    for (let i = 0; i < 30; i += 1) {
      logger.info('event', `msg-${i}`);
    }
    expect(logger.getEntries()).toHaveLength(25);

    // 独立 Agent 轨迹环形缓冲：严格限制最近 5 次且自动脱敏凭证，不挤占轻量日志流
    for (let i = 1; i <= 7; i += 1) {
      logger.recordDirectorTrace({
        mesId: i,
        mode: 'full',
        model: 'deepseek-chat',
        modelTurns: 2,
        toolCallCount: 1,
        latencyMs: 500 + i,
        promptTokens: 1000,
        cacheHitTokens: 800,
        completionTokens: 120,
        repaired: false,
        userPromptPreview: `floor ${i} with sk-leaked-secret999`,
        finalJsonlPreview: '{"slice":1,"op":"stage.patch","payload":{"text":"ok"}}',
        steps: [
          {
            turn: 1,
            kind: 'tool_call',
            toolName: 'vfs_grep',
            argsPreview: '{"path":"/chat","pattern":"sk-secret123456"}',
            durationMs: 4,
            ok: true,
            hits: 2,
          },
        ],
      });
    }
    const traces = logger.getDirectorTraces();
    expect(traces).toHaveLength(5);
    expect(traces[0]?.mesId).toBe(3);
    expect(traces[4]?.mesId).toBe(7);
    expect(traces[4]?.userPromptPreview).not.toContain('sk-leaked-secret999');
    expect(traces[4]?.steps[0]?.argsPreview).not.toContain('sk-secret123456');
    expect(logger.getEntries()).toHaveLength(25);
    expect(logger.formatReport(['Mode: test'])).toContain('最近 Agent 导演轨迹');
    expect(logger.formatReport(['Mode: test'])).toContain('Ark Story Player 诊断报告');
  });
});

describe('st-host 只读适配、最新楼层高隔离底栏入口与真实事件解绑', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    delete window.SillyTavern;
    delete window.toastr;
    delete window.tavern_events;
    delete window.eventOn;
    delete window.getButtonEvent;
    delete window.appendInexistentScriptButtons;
  });

  afterEach(() => {
    delete window.SillyTavern;
    vi.restoreAllMocks();
  });

  it('无 SillyTavern 环境静默降级零抛错', () => {
    expect(readStChatIdentity(window)).toBe('standalone:default');
    expect(readStHostNames(window)).toEqual({});
    expect(readStExtensionSettings(window)).toEqual(DEFAULT_ARK_EXTENSION_SETTINGS);
    expect(readStFloorMessage(0, { win: window, doc: document })).toBeNull();
    expect(readStChatFloors({ win: window, doc: document })).toEqual([]);
  });

  it('优先读取 SillyTavern.getCurrentChatId()，并读写 8 KB 轻量设置', () => {
    const saveSpy = vi.fn();
    const extensionSettings: Record<string, unknown> = {};
    window.SillyTavern = {
      getCurrentChatId: () => 'authoritative-chat-id',
      getContext: () => ({
        characters: [],
        characterId: 0,
        name1: '陈博士',
        name2: '凯尔希',
        chatId: 'stale-chat-id',
        chat: [],
        eventSource: null,
        eventTypes: {},
        extensionSettings,
        saveSettingsDebounced: saveSpy,
      }),
    };

    expect(readRawStChatId(window)).toBe('authoritative-chat-id');
    expect(readStChatIdentity(window)).toBe(`st:0:${hashFloorText('authoritative-chat-id')}`);

    const saved = writeStExtensionSettings(
      {
        apiBase: 'http://127.0.0.1:8787/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-test-secret-key-9999',
        indexMode: 'full',
        maxAgentTurns: 18,
        maxContextTokens: 256000,
        enablePrtsWikiSearch: true,
        prtsOnlineAssets: false,
        triggerMode: 'auto_prefetch',
        showBootToast: false,
      },
      window,
    );

    expect(saved.indexMode).toBe('full');
    expect(saved.maxAgentTurns).toBe(18);
    expect(saved.maxContextTokens).toBe(256000);
    expect(saved.apiKey).toBe('sk-test-secret-key-9999');
    expect(saved.triggerMode).toBe('auto_prefetch');
    expect(saved.showBootToast).toBe(false);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    const persistedRaw = extensionSettings[ST_EXTENSION_SETTINGS_KEY] as Record<string, unknown>;
    expect(typeof persistedRaw.apiKey).toBe('string');
    expect(String(persistedRaw.apiKey).startsWith(API_KEY_OBFUSCATION_PREFIX)).toBe(true);
    expect(String(persistedRaw.apiKey)).not.toContain('sk-test-secret-key-9999');
    expect(deobfuscateApiKey(obfuscateApiKey('sk-abc123'))).toBe('sk-abc123');
    expect(readStExtensionSettings(window).apiKey).toBe('sk-test-secret-key-9999');

    // 旧版明文 apiKey 自动迁移为 obf:v1:
    extensionSettings[ST_EXTENSION_SETTINGS_KEY] = {
      ...persistedRaw,
      apiKey: 'sk-legacy-plaintext-key',
    };
    const migrated = readStExtensionSettings(window);
    expect(migrated.apiKey).toBe('sk-legacy-plaintext-key');
    expect(
      String(
        (extensionSettings[ST_EXTENSION_SETTINGS_KEY] as Record<string, unknown>).apiKey,
      ).startsWith(API_KEY_OBFUSCATION_PREFIX),
    ).toBe(true);
    expect(JSON.stringify(extensionSettings[ST_EXTENSION_SETTINGS_KEY]).length).toBeLessThan(
      MAX_EXTENSION_SETTINGS_BYTES,
    );
    expect(readStHostNames(window)).toEqual({ userName: '陈博士', charName: '凯尔希' });
  });

  it('聊天演出存档契约（ChatArchiveStorageBackend）：导出/校验/导入跨楼层 ArkChatBundle 闭环', async () => {
    const cache = createFloorDirectorCache({ indexedDB: null });
    const archive = createIndexedDbChatArchiveBackend(cache);
    expect(archive.kind).toBe('indexeddb');
    const bundle = buildArkChatBundle({
      chatIdentity: 'st:0:archive-test',
      characterName: '凯尔希',
      userName: '博士',
      indexMode: 'full',
      messages: [
        {
          chatIdentity: 'st:0:archive-test',
          mesId: 0,
          swipeId: 0,
          isUser: true,
          isSystem: false,
          speakerName: '博士',
          text: '测试开场',
          contentHash: 'h0',
        },
        {
          chatIdentity: 'st:0:archive-test',
          mesId: 1,
          swipeId: 0,
          isUser: false,
          isSystem: false,
          speakerName: '凯尔希',
          text: '存档验证',
          contentHash: 'h1',
        },
      ],
      renderedFloors: [
        normalizeFloorCacheEntry({
          key: 'k1',
          chatIdentity: 'st:0:archive-test',
          mesId: 1,
          swipeId: 0,
          contentHash: 'h1',
          mode: 'full',
          jsonl: '{"slice":1,"op":"stage.set","payload":{"text":"存档验证"}}',
          nextStageSnapshot: { backgroundId: 'bg_rhodesroom', bgmKey: null, actors: [] },
          directorScratchpad: '【场景】罗德岛测试',
          warnings: [],
          infos: [],
          updatedAt: '2026-11-27T00:00:00Z',
        }),
      ],
    });
    expect(isValidArkChatBundle(bundle)).toBe(true);
    await archive.saveBundle(bundle);
    const loaded = await archive.loadBundle('st:0:archive-test');
    expect(loaded?.renderedFloors).toHaveLength(1);
    expect(loaded?.renderedFloors[0]?.jsonl).toContain('存档验证');
    expect(loaded?.agentContext.latestScratchpad).toBe('【场景】罗德岛测试');
    const exportedJson = archive.exportBundleJson(bundle);
    const imported = await archive.importBundleJson(exportedJson);
    expect(imported.meta.chatIdentity).toBe('st:0:archive-test');
    expect(await archive.deleteBundle('st:0:archive-test')).toBe(1);
    expect(await archive.loadBundle('st:0:archive-test')).toBeNull();
  });

  it('线上立绘 URL 解析与压缩立绘包还原：完整 onlineBase 不双重拼接、已编码 onlineName 不二次编码且 face-patch 语义完整', () => {
    const pkg: RuntimeCatalogPackage = {
      ...SAMPLE_RUNTIME_PKG,
      portraits: {
        avg_003_kalts_1: {
          b: 'avg_003_kalts_1$1',
          ob: 'https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/',
          g: 'prts-pos-size',
          px: 0,
          py: 180,
          sx: 890,
          sy: 890,
          sp: [
            {
              n: 'avg_003_kalts_1$1',
              o: 'avg_003_kalts_1%241',
              rw: 1280,
              rh: 1280,
              f: [551, 62, 687, 243],
              ib: true,
              gi: 0,
            },
            {
              n: '2$1',
              o: '2%241',
              rw: 256,
              rh: 256,
              gi: 0,
              fr: true,
            },
          ],
        },
      },
    };
    const expanded = expandRuntimeCatalogPackage(pkg);
    const resolver = createCatalogAssetResolver({
      portraitLayouts: expanded.portraitLayouts,
      allowPrtsTemplateFallback: true,
    });

    // 1. 完整 onlineBase + 已编码 onlineName 绝不双重域名前缀、绝不二次编码 %2524
    expect(resolver.resolve('avg_003_kalts_1/avg_003_kalts_1$1', 'portrait')).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/avg_003_kalts_1%241.png',
    );
    expect(resolver.resolve('avg_003_kalts_1/2$1', 'portrait')).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/2%241.png',
    );

    // 2. 无表情差分走基体 whole，小脸贴片 2$1 走 face-patch 合成（不再误拉伸整身）
    const wholePlan = resolvePortraitRenderPlan(
      'avg_003_kalts_1',
      null,
      expanded.portraitLayouts.portraits,
    );
    expect(wholePlan).toEqual({
      mode: 'whole',
      packId: 'avg_003_kalts_1',
      sprite: 'avg_003_kalts_1$1',
    });

    const patchPlan = resolvePortraitRenderPlan(
      'avg_003_kalts_1',
      '2$1',
      expanded.portraitLayouts.portraits,
    );
    expect(patchPlan).toEqual({
      mode: 'face-patch',
      packId: 'avg_003_kalts_1',
      baseSprite: 'avg_003_kalts_1$1',
      patchSprite: '2$1',
      faceRect: [551, 62, 687, 243],
      baseRawWidth: 1280,
      baseRawHeight: 1280,
    });
  });

  it('仅在最新 AI 楼层的 .mes_text 外部挂载高隔离底栏，清空 .mes_text（模拟 ST_Ark_StatusBar 开局 UI）不会破坏按钮', () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="0" is_user="true">
          <div class="mes_block"><div class="mes_text">用户提问</div></div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="mes_block"><div class="mes_text">旧 AI 回复</div></div>
        </div>
        <div class="mes" mesid="2" is_user="false">
          <div class="mes_block"><div class="mes_text"><div class="ark-statusbar-html">状态栏</div>最新 AI 回复</div></div>
        </div>
      </div>
    `;
    const onPlay = vi.fn();
    const onRedirect = vi.fn();
    const handle = attachStLatestFloorButton({
      doc: document,
      win: window,
      onPlayFloor: onPlay,
      onRedirectFloor: onRedirect,
    });

    // 仅最新 AI 楼（#2）挂载，历史楼（#1）与用户楼（#0）不塞按钮
    const docks = document.querySelectorAll<HTMLElement>('.ark-sp-latest-floor-dock');
    expect(docks).toHaveLength(1);
    expect(docks[0]?.dataset.arkMesid).toBe('2');
    expect(document.querySelector('.mes[mesid="1"] .ark-sp-latest-floor-dock')).toBeNull();
    // 铁律：绝不在 .mes_text 内部（模拟 ST_Ark_StatusBar 清空 .mes_text 不受影响）
    const mes2Text = document.querySelector<HTMLElement>('.mes[mesid="2"] .mes_text');
    expect(mes2Text?.querySelector('.ark-sp-latest-floor-dock')).toBeNull();
    if (mes2Text !== null) {
      mes2Text.innerHTML = '<div class="ark-startup-mount-point">开局UI</div>';
    }
    expect(document.querySelectorAll('.ark-sp-latest-floor-dock')).toHaveLength(1);

    // 点击播放与已缓存态重演
    const playBtn = document.querySelector<HTMLButtonElement>('.ark-sp-latest-floor-btn');
    playBtn?.click();
    expect(onPlay).toHaveBeenCalledWith(2);

    handle.setFloorState(2, 'cached');
    const redirectBtn = document.querySelector<HTMLButtonElement>('.ark-sp-latest-floor-redirect');
    expect(redirectBtn?.hidden).toBe(false);
    redirectBtn?.click();
    expect(onRedirect).toHaveBeenCalledWith(2);

    handle.detach();
    expect(document.querySelectorAll('.ark-sp-latest-floor-dock')).toHaveLength(0);
  });

  it('事件订阅优先使用 removeListener 解绑，且支持注册酒馆助手 Ark播放器 按钮', () => {
    const bound = new Map<string, (...args: unknown[]) => void>();
    const removeSpy = vi.fn((ev: string) => {
      bound.delete(ev);
    });
    window.SillyTavern = {
      getContext: () => ({
        characters: [],
        chat: [],
        eventSource: {
          on(ev, fn) {
            bound.set(ev, fn);
          },
          removeListener: removeSpy,
        },
        eventTypes: {
          CHAT_CHANGED: 'chat_id_changed',
          GENERATION_ENDED: 'generation_ended',
          MESSAGE_DELETED: 'message_deleted',
        },
        extensionSettings: {},
      }),
    };

    const sub = subscribeStHostEvents({
      win: window,
      handlers: {
        onChatChanged: vi.fn(),
        onGenerationEnded: vi.fn(),
        onMessageDeleted: vi.fn(),
      },
    });
    expect(sub.mode).toBe('st-eventSource');
    expect(sub.subscribedEvents).toEqual([
      'chat_id_changed',
      'generation_ended',
      'message_deleted',
    ]);
    sub.detach();
    expect(removeSpy).toHaveBeenCalledTimes(3);

    // 模拟酒馆助手原生按钮注册
    const appendSpy = vi.fn();
    let triggerBtn: (() => void) | undefined;
    window.appendInexistentScriptButtons = appendSpy;
    window.getButtonEvent = (name) => `btn_ev:${name}`;
    window.eventOn = (_ev, fn) => {
      triggerBtn = fn;
      return { stop: vi.fn() };
    };
    const clicked = vi.fn();
    const reg = registerTavernHelperScriptButton({
      scriptWin: window,
      hostWin: window,
      onClick: clicked,
    });
    expect(reg.registered).toBe(true);
    expect(appendSpy).toHaveBeenCalledWith([
      { name: TAVERN_HELPER_MAIN_BUTTON_NAME, visible: true },
    ]);
    expect(triggerBtn).toBeDefined();
    triggerBtn?.();
    expect(clicked).toHaveBeenCalledTimes(1);
    reg.detach();
  });
});

describe('FloorDirectorCache v2 跨楼快照、记事板预留、删除清理与 LRU 裁剪', () => {
  it('无损升级 v1 记录、支持 listByChat / deleteFromMesId / directorScratchpad 与 LRU 保护活跃聊', async () => {
    const cache = createFloorDirectorCache({ indexedDB: null, maxEntries: 10 });
    expect(cache.backend).toBe('memory');

    const v1Upgraded = normalizeFloorCacheEntry({
      key: 'k0',
      chatIdentity: 'st:0:abc',
      mesId: 1,
      swipeId: 0,
      contentHash: 'aaaa',
      mode: 'tiered',
      jsonl: '{"slice":1,"op":"stage.set","payload":{"text":"旧记录"}}',
      nextStageSnapshot: { backgroundId: 'bg_rhodesroom', bgmKey: null, actors: [] },
      warnings: [],
      infos: [],
      updatedAt: '2026-11-26T00:00:01Z',
    });
    expect(v1Upgraded.schemaVersion).toBe(2);
    expect(v1Upgraded.endSnapshot?.backgroundId).toBe('bg_rhodesroom');
    expect(v1Upgraded.startSnapshot).toBeNull();

    for (const mesId of [1, 2, 3]) {
      const key = buildFloorCacheKey({
        chatIdentity: 'st:0:abc',
        mesId,
        swipeId: 0,
        contentHash: hashFloorText(`楼层${mesId}`),
      });
      await cache.put({
        key,
        chatIdentity: 'st:0:abc',
        mesId,
        swipeId: 0,
        contentHash: hashFloorText(`楼层${mesId}`),
        mode: 'tiered',
        jsonl: `{"slice":1,"op":"stage.set","payload":{"text":"第${mesId}楼"}}`,
        startSnapshot:
          mesId === 1 ? null : { backgroundId: 'bg_rhodesroom', bgmKey: null, actors: [] },
        endSnapshot: {
          backgroundId: 'bg_rhodesroom',
          bgmKey: 'm_dia_rhodes',
          actors: [{ slot: 1, portraitId: 'avg_003_kalts_1', name: '凯尔希', stateLabel: '常规' }],
        },
        nextStageSnapshot: {
          backgroundId: 'bg_rhodesroom',
          bgmKey: 'm_dia_rhodes',
          actors: [{ slot: 1, portraitId: 'avg_003_kalts_1', name: '凯尔希', stateLabel: '常规' }],
        },
        directorScratchpad: `【当前场景】罗德岛 #${mesId}`,
        warnings: [],
        infos: [],
        updatedAt: `2026-11-26T00:00:0${mesId}Z`,
      });
    }

    const listed = await cache.listByChat('st:0:abc');
    expect(listed.map((e) => e.mesId)).toEqual([1, 2, 3]);
    expect(listed[2]?.directorScratchpad).toBe('【当前场景】罗德岛 #3');

    const prevForFloor3 = await cache.findPreviousSnapshot('st:0:abc', 3);
    expect(prevForFloor3?.backgroundId).toBe('bg_rhodesroom');

    // 删除楼层 2 及后续失效缓存
    expect(await cache.deleteFromMesId('st:0:abc', 2)).toBe(2);
    expect((await cache.listByChat('st:0:abc')).map((e) => e.mesId)).toEqual([1]);

    expect(await cache.clearAll()).toBe(1);
    expect(await cache.count()).toBe(0);
  });
});

describe('createStExtensionRuntime 全屏挂载、并发锁、三 Tab 诊断与双模式 LOG 防误触纵栏', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    delete window.SillyTavern;
    delete window.toastr;
  });

  it('首次播放走导演并写入 v2 缓存、同楼并发锁防重入、跨楼纵栏二次确认跳转且双模式 LOG 切换正常', async () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="0" is_user="true">
          <div class="mes_block"><div class="mes_text">你好</div></div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="mes_block"><div class="mes_text">楼层一正文</div></div>
        </div>
        <div class="mes" mesid="2" is_user="false">
          <div class="mes_block"><div class="mes_text">楼层二正文</div></div>
        </div>
      </div>
    `;
    const toastSpy = vi.fn();
    window.toastr = { info: toastSpy };
    const extensionSettings: Record<string, unknown> = {
      [ST_EXTENSION_SETTINGS_KEY]: {
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-chat',
        apiKey: '',
        indexMode: 'full',
        maxToolTurns: 2,
        prtsOnlineAssets: false,
        bindUserMacro: true,
        triggerMode: 'manual',
        showBootToast: true,
      },
    };
    window.SillyTavern = {
      getCurrentChatId: () => 'chat-e2e-unit',
      getContext: () => ({
        characters: [],
        characterId: 0,
        name1: '陈博士',
        name2: '凯尔希',
        chatId: 'chat-e2e-unit',
        chat: [
          { name: '陈博士', is_user: true, mes: '你好', swipe_id: 0 },
          { name: '凯尔希', is_user: false, mes: '欢迎回来，{{user}}。', swipe_id: 0 },
          { name: '阿米娅', is_user: false, mes: '我们继续下一步吧，{{user}}。', swipe_id: 0 },
        ],
        eventSource: null,
        eventTypes: {},
        extensionSettings,
      }),
    };

    const directorCalls: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('runtime-catalogs.json')) {
        return new Response(JSON.stringify(SAMPLE_RUNTIME_PKG), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (
        url.endsWith('face_emotions.json') ||
        url.endsWith('background_semantics.json') ||
        url.endsWith('bgm_semantics.json') ||
        url.endsWith('generic_npc_semantics.json') ||
        url.endsWith('sfx_semantics.json') ||
        url.endsWith('worldbook_portrait_map.json')
      ) {
        return new Response('not found', { status: 404 });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      directorCalls.push(parsed);
      const isFloor1 = directorCalls.length === 1;
      const jsonl = isFloor1
        ? JSON.stringify({
            slice: 1,
            op: 'stage.set',
            payload: {
              background: 'bg_rhodesroom',
              actors: [
                { action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '平静' },
              ],
              speaker: '凯尔希',
              text: '欢迎回来，{{user}}。',
            },
          })
        : JSON.stringify({
            slice: 1,
            op: 'stage.patch',
            payload: {
              speaker: '阿米娅',
              text: '继续推进，{{user}}。',
            },
          });
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: jsonl } }],
          usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const runtime = createStExtensionRuntime({
      doc: document,
      win: window,
      version: '0.1.0',
      baseUrl: 'https://ext.test/',
      fetchImpl: mockFetch,
      cache: createFloorDirectorCache({ indexedDB: null }),
      instant: true,
    });

    // 启动日志与 toastr 均已触发
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(runtime.getLogs().length).toBeGreaterThan(0);

    // 1. 并发同时调用两次 playFloor(1)：并发防重入锁确保只发 1 次 API 请求
    const [res1a, res1b] = await Promise.all([runtime.playFloor(1), runtime.playFloor(1)]);
    expect(res1a.fromCache).toBe(false);
    expect(res1b.mesId).toBe(1);
    expect(directorCalls).toHaveLength(1);
    expect(runtime.controller.getSnapshot().text).toBe('欢迎回来，陈博士。');

    // 2. 播放楼层 2（继承楼层 1 舞台快照）
    const res2 = await runtime.playFloor(2);
    expect(res2.fromCache).toBe(false);
    expect(directorCalls).toHaveLength(2);
    expect(directorCalls[1]?.messages[1]?.content).toContain('bg_rhodesroom');
    expect(runtime.getActiveMesId()).toBe(2);

    // 3. 打开 LOG：验证双模式切换（方舟记录 <-> 酒馆原消息）与纵栏防误触二次确认
    runtime.controller.setOverlay('history');
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));

    const tavernTab = runtime.root.querySelector<HTMLButtonElement>(
      '.ark-sp-log-mode-btn[data-ark-log-mode="tavern"]',
    );
    tavernTab?.click();
    expect(runtime.controller.skin.getLogViewMode()).toBe('tavern');
    expect(runtime.root.querySelectorAll('.ark-sp-tavern-item')).toHaveLength(3);

    // 纵栏点击 #1：第一次点击仅展示二次确认条，绝不立刻跳转！
    const railBtn1 = runtime.root.querySelector<HTMLButtonElement>(
      '.ark-sp-floor-rail-btn[data-ark-mesid="1"]',
    );
    expect(railBtn1).not.toBeNull();
    railBtn1?.click();
    const confirmBar = runtime.root.querySelector<HTMLElement>('.ark-sp-rail-confirm');
    expect(confirmBar?.hidden).toBe(false);
    expect(runtime.getActiveMesId()).toBe(2);

    // 点击「确认跳转」后才真正切回 #1（零新增 API 请求）
    runtime.root.querySelector<HTMLButtonElement>('.ark-sp-rail-confirm-ok')?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(runtime.getActiveMesId()).toBe(1);
    expect(runtime.controller.getSnapshot().text).toBe('欢迎回来，陈博士。');
    expect(directorCalls).toHaveLength(2);

    // 4. 打开设置「运行诊断」Tab
    runtime.openSettings('diagnostics');
    const diagSnap = await runtime.getDiagnosticsSnapshot();
    expect(diagSnap.reportText).toContain('Ark Story Player 诊断报告');
    expect(diagSnap.environment.some((m) => m.value.includes('v0.1.0'))).toBe(true);

    runtime.dispose();
  });

  it('酒馆助手同源 iframe 穿透：样式与最新楼底栏穿透父页、重载幂等、pagehide 彻底清理', async () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="1" is_user="false">
          <div class="mes_block"><div class="mes_text">宿主楼层正文</div></div>
        </div>
      </div>
    `;

    const listeners = new Map<string, Set<() => void>>();
    const fakeIframeWin = {
      parent: window,
      document: document.implementation.createHTMLDocument('iframe'),
      console: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const env = resolveHostEnvironment(fakeIframeWin, fakeIframeWin.document);
    expect(env.inIframe).toBe(true);
    expect(env.hostWindow).toBe(window);
    expect(env.hostDocument).toBe(document);

    const gzB64 = gzipSync(Buffer.from(JSON.stringify(SAMPLE_RUNTIME_PKG), 'utf8')).toString(
      'base64',
    );
    const fetchSpy = vi.fn();
    const loaded = await loadRuntimeDirectorCatalogs({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
    });
    expect(loaded.source).toBe('embedded');
    expect(fetchSpy).not.toHaveBeenCalled();

    const rt1 = bootstrapSelfContained({
      version: '0.1.0',
      inlineCss: '.ark-player { color: #ffcf28; }',
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      scriptWin: fakeIframeWin,
      scriptDoc: fakeIframeWin.document,
    });
    expect(rt1?.inIframe).toBe(true);
    expect(document.head.querySelectorAll(`#${ARK_PLAYER_STYLE_ID}`)).toHaveLength(1);
    expect(document.querySelectorAll('.ark-sp-latest-floor-dock')).toHaveLength(1);

    const rt2 = bootstrapSelfContained({
      version: '0.1.0',
      inlineCss: '.ark-player { color: #ffcf28; }',
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      scriptWin: fakeIframeWin,
      scriptDoc: fakeIframeWin.document,
    });
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);
    expect(document.head.querySelectorAll(`#${ARK_PLAYER_STYLE_ID}`)).toHaveLength(1);
    expect(document.querySelectorAll('#ark-story-player-root')).toHaveLength(1);
    expect(document.querySelectorAll('.ark-sp-latest-floor-dock')).toHaveLength(1);
    expect((window as unknown as Record<string, unknown>)[ARK_HOST_RUNTIME_KEY]).toBe(rt2);

    for (const fn of listeners.get('pagehide') ?? []) {
      fn();
    }
    expect(document.head.querySelector(`#${ARK_PLAYER_STYLE_ID}`)).toBeNull();
    expect(document.getElementById('ark-story-player-root')).toBeNull();
    expect(document.querySelectorAll('.ark-sp-latest-floor-dock')).toHaveLength(0);
    expect((window as unknown as Record<string, unknown>)[ARK_HOST_RUNTIME_KEY]).toBeUndefined();
  });

  it('sendStHostChatMessage 完整触发 #send_textarea input/change 与 #send_but 点击，剧场内发送后自动衔接下一幕', async () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="0" is_user="true"><div class="mes_block"><div class="mes_text">开场</div></div></div>
        <div class="mes" mesid="1" is_user="false"><div class="mes_block"><div class="mes_text">第一幕正文</div></div></div>
      </div>
      <textarea id="send_textarea"></textarea>
      <button id="send_but" type="button">发送</button>
    `;

    const inputSpy = vi.fn();
    const changeSpy = vi.fn();
    const sentTexts: string[] = [];
    const textarea = document.getElementById('send_textarea') as HTMLTextAreaElement;
    const sendBtn = document.getElementById('send_but') as HTMLButtonElement;
    textarea.addEventListener('input', inputSpy);
    textarea.addEventListener('change', changeSpy);
    sendBtn.addEventListener('click', () => {
      sentTexts.push(textarea.value);
    });

    // 空文本拒绝发送
    expect(sendStHostChatMessage('   ', { doc: document, win: window }).ok).toBe(false);
    expect(sentTexts).toHaveLength(0);

    // 正常发送完整触发原生事件链
    const res = sendStHostChatMessage('前往医疗部查看干员状态', { doc: document, win: window });
    expect(res.ok).toBe(true);
    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(sentTexts).toEqual(['前往医疗部查看干员状态']);

    // 组合根闭环：在剧场终态通过内嵌输入框发送 → GENERATION_ENDED 到来自动无缝进入 #3 下一幕
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const chatList = [
      { name: '博士', is_user: true, mes: '开场', swipe_id: 0 },
      { name: '阿米娅', is_user: false, mes: '第一幕正文', swipe_id: 0 },
    ];
    window.SillyTavern = {
      getCurrentChatId: () => 'inline-loop-chat',
      getContext: () => ({
        characters: [{ name: '阿米娅' }],
        characterId: 0,
        name1: '博士',
        name2: '阿米娅',
        chatId: 'inline-loop-chat',
        chat: chatList,
        eventSource: {
          on(ev, fn) {
            const s = listeners.get(ev) ?? new Set();
            s.add(fn);
            listeners.set(ev, s);
          },
          removeListener(ev, fn) {
            listeners.get(ev)?.delete(fn);
          },
        },
        eventTypes: {
          GENERATION_STARTED: 'generation_started',
          GENERATION_ENDED: 'generation_ended',
          GENERATION_STOPPED: 'generation_stopped',
        },
        extensionSettings: {},
      }),
    };

    const gzB64 = gzipSync(Buffer.from(JSON.stringify(SAMPLE_RUNTIME_PKG), 'utf8')).toString(
      'base64',
    );
    let apiCalls = 0;
    const mockFetch = vi.fn(async () => {
      apiCalls += 1;
      const text = apiCalls === 1 ? '第一幕台词。' : '第二幕无缝衔接台词！';
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  slice: 1,
                  op: 'stage.set',
                  payload: {
                    background: 'bg_rhodesroom',
                    speaker: '阿米娅',
                    text,
                    ...(apiCalls === 1
                      ? { decision: { options: ['查看舰桥日志', '直接出发'] } }
                      : {}),
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const rt = createStExtensionRuntime({
      doc: document,
      win: window,
      instant: true,
      cache: createFloorDirectorCache({ indexedDB: null }),
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      fetchImpl: mockFetch as unknown as typeof fetch,
      reinstall: true,
    });
    rt.updateSettings({
      apiBase: 'http://127.0.0.1:9999/v1',
      indexMode: 'full',
      prtsOnlineAssets: false,
    });

    await rt.playFloor(1, { openStage: true });
    await rt.controller.advance();
    expect(rt.controller.getSnapshot().phase).toBe('ended');
    const composer = rt.root.querySelector<HTMLElement>('.ark-sp-inline-composer');
    expect(composer?.hidden).toBe(false);

    // 点选右侧一键发送按钮，不离开剧场
    const quickSend = rt.root.querySelector<HTMLButtonElement>('.ark-sp-choice-send');
    expect(quickSend).not.toBeNull();
    quickSend?.click();
    expect(sentTexts[sentTexts.length - 1]).toBe('查看舰桥日志');
    expect(rt.isOpen()).toBe(true);

    // 模拟宿主生成用户消息 #2 与 AI 新回复 #3，并派发 GENERATION_ENDED
    chatList.push(
      { name: '博士', is_user: true, mes: '查看舰桥日志', swipe_id: 0 },
      { name: '阿米娅', is_user: false, mes: '第二幕正文', swipe_id: 0 },
    );
    for (const fn of listeners.get('generation_ended') ?? []) {
      fn(3);
    }
    await vi.waitFor(() => {
      expect(rt.getActiveMesId()).toBe(3);
    });
    expect(rt.controller.getSnapshot().text).toContain('第二幕无缝衔接台词');
    rt.dispose();
  });

  it('PC 端默认仅展开页面全屏浮层（不自动 requestFullscreen），提供纯 SVG 图标按需切换全屏；移动端自动尝试原生全屏并隐藏该图标', () => {
    const originalInnerW = window.innerWidth;
    const originalInnerH = window.innerHeight;
    const setWinSize = (w: number, h: number): void => {
      Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: h, configurable: true });
    };

    try {
      setWinSize(1440, 900);
      const rt = createStExtensionRuntime({
        doc: document,
        win: window,
        instant: true,
        cache: createFloorDirectorCache({ indexedDB: null }),
        reinstall: true,
      });

      let fsEl: Element | null = null;
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => fsEl,
        configurable: true,
      });
      const reqFs = vi.fn(() => {
        fsEl = rt.root;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      const exitFs = vi.fn(() => {
        fsEl = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      rt.root.requestFullscreen = reqFs;
      document.exitFullscreen = exitFs;

      // 1. PC 端打开剧场：默认不自动调用 requestFullscreen，显示纯图形 SVG 按钮（无汉字），不挂移动端放大属性
      rt.open();
      expect(reqFs).not.toHaveBeenCalled();
      expect(rt.root.getAttribute('data-ark-mobile')).toBeNull();
      const fsBtn = rt.root.querySelector<HTMLButtonElement>('.ark-sp-fullscreen');
      expect(fsBtn).not.toBeNull();
      expect(fsBtn?.hidden).toBe(false);
      expect(fsBtn?.textContent?.trim()).toBe('');
      expect(fsBtn?.querySelector('svg')).not.toBeNull();
      expect(fsBtn?.getAttribute('aria-label')).toBe('进入全屏');

      // 2. 点击 SVG 图标按钮进入浏览器全屏，再点击退出
      fsBtn?.click();
      expect(reqFs).toHaveBeenCalledTimes(1);
      expect(fsBtn?.getAttribute('aria-label')).toBe('退出全屏');
      expect(fsBtn?.dataset.fullscreen).toBe('true');

      fsBtn?.click();
      expect(exitFs).toHaveBeenCalledTimes(1);
      expect(fsBtn?.getAttribute('aria-label')).toBe('进入全屏');
      expect(fsBtn?.dataset.fullscreen).toBe('false');

      // 3. 移动端（390×844）打开剧场：自动静默尝试原生全屏，自动隐藏该图标按钮，并挂载 data-ark-mobile 放大整套字体
      rt.close();
      setWinSize(390, 844);
      rt.open();
      expect(reqFs).toHaveBeenCalledTimes(2);
      expect(fsBtn?.hidden).toBe(true);
      expect(rt.root.getAttribute('data-ark-force-landscape')).toBe('true');
      expect(rt.root.getAttribute('data-ark-mobile')).toBe('true');

      // 4. 移动端物理横屏（844×390）同样保持 data-ark-mobile 放大整套字体（不再强旋 90°）
      rt.close();
      setWinSize(844, 390);
      rt.open();
      expect(rt.root.getAttribute('data-ark-force-landscape')).toBeNull();
      expect(rt.root.getAttribute('data-ark-mobile')).toBe('true');

      rt.dispose();
    } finally {
      setWinSize(originalInnerW, originalInnerH);
      Object.defineProperty(document, 'fullscreenElement', {
        value: null,
        configurable: true,
      });
    }
  });

  it('索引模式默认为 d0（30 轮），设置抽屉附带计费说明小字且切换 full/d0 自动联动轮次为 1/30', () => {
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.indexMode).toBe('d0');
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.reasoningEffort).toBe('');
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.twoStageThresholdChars).toBe(6000);
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.stage2BatchMaxChars).toBe(3200);
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.stage2BatchMaxLines).toBe(48);
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.maxAgentTurns).toBe(30);

    const rt = createStExtensionRuntime({
      doc: document,
      win: window,
      reinstall: true,
    });

    rt.open();
    const settingsBtn = rt.root.querySelector<HTMLButtonElement>('.ark-sp-settings-btn');
    settingsBtn?.click();
    const extTab = rt.root.querySelector<HTMLButtonElement>('[data-ark-set-tab="director"]');
    extTab?.click();

    const noteEl = rt.root.querySelector<HTMLElement>('.ark-sp-set-note');
    expect(noteEl?.textContent).toContain('DeepSeek');
    expect(noteEl?.textContent).toContain('反代');

    const turnsInput = rt.root.querySelector<HTMLInputElement>(
      'input[data-ark-setting="maxAgentTurns"]',
    );
    expect(turnsInput?.value).toBe('30');

    const modeButtons = Array.from(
      rt.root.querySelectorAll<HTMLButtonElement>('.ark-sp-set-btns button'),
    );
    const d0Btn = modeButtons.find((b) => b.textContent?.includes('d0'));
    const fullBtn = modeButtons.find((b) => b.textContent?.includes('full'));
    const tieredBtn = modeButtons.find((b) => b.textContent?.includes('tiered'));
    expect(d0Btn).toBeDefined();
    expect(fullBtn).toBeDefined();
    expect(tieredBtn).toBeUndefined();

    fullBtn?.click();
    expect(turnsInput?.value).toBe('1');

    d0Btn?.click();
    expect(turnsInput?.value).toBe('30');

    rt.dispose();
  });

  it('旧版持久化设置（v1：tiered / 15 轮 / 0 阈值）自动一次性迁移为 v2（d0 / 30 轮 / 6000 阈值），迁移后保留用户手动修改', () => {
    const extSettings: Record<string, unknown> = {
      [ST_EXTENSION_SETTINGS_KEY]: {
        apiBase: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        apiKey: 'sk-legacy-plain',
        indexMode: 'tiered',
        maxAgentTurns: 15,
        twoStageThresholdChars: 0,
        filePointers: { chat1: 'ark_stage_chat1_1_1700000000.json' },
      },
    };
    const saveSpy = vi.fn();
    const fakeWin = {
      SillyTavern: {
        getContext: () => ({
          extensionSettings: extSettings,
          saveSettingsDebounced: saveSpy,
        }),
      },
    } as unknown as Window;

    const migrated = readStExtensionSettings(fakeWin);
    expect(migrated.indexMode).toBe('d0');
    expect(migrated.maxAgentTurns).toBe(30);
    expect(migrated.twoStageThresholdChars).toBe(6000);
    expect(migrated.apiKey).toBe('sk-legacy-plain');
    expect(saveSpy).toHaveBeenCalledTimes(1);

    const persistedAfter = extSettings[ST_EXTENSION_SETTINGS_KEY] as Record<string, unknown>;
    expect(persistedAfter.settingsVersion).toBe(2);
    expect(persistedAfter.filePointers).toEqual({ chat1: 'ark_stage_chat1_1_1700000000.json' });

    // 升级至 v2 后用户手动改为 15 轮或 0 阈值，再次读取绝不被二次覆盖
    writeStExtensionSettings({ maxAgentTurns: 15, twoStageThresholdChars: 0 }, fakeWin);
    const reread = readStExtensionSettings(fakeWin);
    expect(reread.maxAgentTurns).toBe(15);
    expect(reread.twoStageThresholdChars).toBe(0);
  });

  it('后续楼层触发插件改写前楼非正文标签（UpdateVariable/thinking）后回看前楼仍命中正文指纹缓存，真正换 Swipe 或改写正文才重新导演', async () => {
    const chatList = [
      { name: '博士', is_user: true, mes: '开场', swipe_id: 0 },
      {
        name: '阿米娅',
        is_user: false,
        mes: '<thinking>草稿</thinking>\n第二楼核心剧情正文。\n<UpdateVariable>hp=100</UpdateVariable>',
        swipe_id: 0,
      },
      { name: '博士', is_user: true, mes: '继续', swipe_id: 0 },
      { name: '阿米娅', is_user: false, mes: '第三楼剧情正文。', swipe_id: 0 },
    ];
    window.SillyTavern = {
      getCurrentChatId: () => 'prose-hash-cache-chat',
      getContext: () => ({
        characters: [{ name: '阿米娅' }],
        characterId: 0,
        name1: '博士',
        name2: '阿米娅',
        chatId: 'prose-hash-cache-chat',
        chat: chatList,
        eventSource: { on: () => undefined, removeListener: () => undefined },
        eventTypes: {},
        extensionSettings: {},
      }),
    };

    const gzB64 = gzipSync(Buffer.from(JSON.stringify(SAMPLE_RUNTIME_PKG), 'utf8')).toString(
      'base64',
    );
    let apiCalls = 0;
    const mockFetch = vi.fn(async () => {
      apiCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  slice: 1,
                  op: 'stage.set',
                  payload: {
                    background: 'bg_rhodesroom',
                    speaker: '阿米娅',
                    text: `第 ${apiCalls} 次导演台词。`,
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const rt = createStExtensionRuntime({
      doc: document,
      win: window,
      instant: true,
      cache: createFloorDirectorCache({ indexedDB: null }),
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      fetchImpl: mockFetch as unknown as typeof fetch,
      reinstall: true,
    });
    rt.updateSettings({
      apiBase: 'http://127.0.0.1:9999/v1',
      indexMode: 'full',
      prtsOnlineAssets: false,
    });

    // 1. 首次导演第 1 楼与第 3 楼
    const first = await rt.playFloor(1, { openStage: true });
    expect(first.fromCache).toBe(false);
    expect(apiCalls).toBe(1);

    // 模拟跑第三楼时 MVU/数据库/总结插件剥离了第二楼的 <UpdateVariable> 和 <thinking>
    if (chatList[1] !== undefined) {
      chatList[1].mes = '第二楼核心剧情正文。';
    }
    const third = await rt.playFloor(3, { openStage: true });
    expect(third.fromCache).toBe(false);
    expect(apiCalls).toBe(2);

    // 2. 回看第二楼：原始 contentHash 已变但正文指纹未变，必须直接命中缓存不重导
    const replay = await rt.playFloor(1, { openStage: true });
    expect(replay.fromCache).toBe(true);
    expect(apiCalls).toBe(2);

    // 3. 真正切 Swipe 或改写第二楼正文：必须未命中并重新导演
    if (chatList[1] !== undefined) {
      chatList[1].mes = '彻底重写后的新剧情内容。';
    }
    const rewritten = await rt.playFloor(1, { openStage: true });
    expect(rewritten.fromCache).toBe(false);
    expect(apiCalls).toBe(3);

    rt.dispose();
  });

  it('酒馆助手按钮进入黑屏待渲染态不直接触发模型；未配置模型报错回落待机态可点开始渲染；播放终态底栏支持一键重新渲染', async () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="0" is_user="true">
          <div class="mes_block"><div class="mes_text">你好</div></div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="mes_block"><div class="mes_text">罗德岛深夜的甲板。</div></div>
        </div>
      </div>
    `;
    const eventHandlers = new Map<string, Array<() => void>>();
    const winWithTh = window as unknown as Record<string, unknown>;
    winWithTh.SillyTavern = {
      getContext: () => ({
        chatId: 'standby-flow-chat',
        characterId: 0,
        chat: [
          { mes: '你好', is_user: true, is_system: false, name: '博士', swipe_id: 0 },
          {
            mes: '罗德岛深夜的甲板。',
            is_user: false,
            is_system: false,
            name: '阿米娅',
            swipe_id: 0,
          },
        ],
        extensionSettings: {},
        saveSettingsDebounced: vi.fn(),
      }),
    };
    winWithTh.getScriptId = () => 'script-standby-test';
    winWithTh.getScriptButtons = () => [];
    winWithTh.replaceScriptButtons = vi.fn();
    winWithTh.getButtonEvent = (name: string) => `btn_ev:${name}`;
    winWithTh.eventOn = (ev: string, fn: () => void) => {
      const list = eventHandlers.get(ev) ?? [];
      list.push(fn);
      eventHandlers.set(ev, list);
    };

    const gzB64 = gzipSync(Buffer.from(JSON.stringify(SAMPLE_RUNTIME_PKG), 'utf8')).toString(
      'base64',
    );
    let apiCalls = 0;
    const mockFetch = vi.fn(async () => {
      apiCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  slice: 1,
                  op: 'stage.set',
                  payload: {
                    background: 'bg_rhodesroom',
                    speaker: '阿米娅',
                    text: `第 ${apiCalls} 次渲染对白。`,
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const rt = createStExtensionRuntime({
      doc: document,
      win: window,
      instant: true,
      cache: createFloorDirectorCache({ indexedDB: null }),
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      fetchImpl: mockFetch as unknown as typeof fetch,
      reinstall: true,
    });
    rt.updateSettings({
      apiBase: 'http://127.0.0.1:9999/v1',
      indexMode: 'full',
      prtsOnlineAssets: false,
    });

    // 1. 点击酒馆助手按钮：进入黑屏待机态，绝不直接触发导演 API 请求
    for (const fn of eventHandlers.get('btn_ev:Ark播放器') ?? []) {
      fn();
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(rt.root.hidden).toBe(false);
    expect(apiCalls).toBe(0);
    const primaryBtn = rt.root.querySelector<HTMLButtonElement>('[data-ark-action="end-primary"]');
    const redirectBtn = rt.root.querySelector<HTMLButtonElement>(
      '[data-ark-action="end-redirect"]',
    );
    expect(primaryBtn?.textContent).toBe('开始渲染');
    expect(redirectBtn?.hidden).toBe(true);

    // 2. 点击底栏「开始渲染」后才触发第 1 次渲染，推进至终态后应出现「重播」+「重新渲染」
    primaryBtn?.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(apiCalls).toBe(1);
    await rt.controller.advance();
    expect(rt.controller.getSnapshot().phase).toBe('ended');
    expect(primaryBtn?.textContent).toBe('重播');
    expect(redirectBtn?.hidden).toBe(false);
    expect(redirectBtn?.textContent).toBe('重新渲染');

    // 3. 点击终态底栏「重新渲染」直接重导本楼
    redirectBtn?.click();
    await new Promise((r) => setTimeout(r, 40));
    expect(apiCalls).toBe(2);

    // 4. 已有缓存时再点酒馆助手按钮：仍进黑屏待机态不自动播，但主按钮为「继续播放」且附带「重新渲染」
    for (const fn of eventHandlers.get('btn_ev:Ark播放器') ?? []) {
      fn();
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(apiCalls).toBe(2);
    expect(primaryBtn?.textContent).toBe('继续播放');
    expect(redirectBtn?.hidden).toBe(false);

    rt.dispose();
    delete winWithTh.getScriptId;
    delete winWithTh.getScriptButtons;
    delete winWithTh.replaceScriptButtons;
    delete winWithTh.getButtonEvent;
    delete winWithTh.eventOn;
  });

  it('移动端息屏/退全屏恢复闭环：亮屏重申请防息屏、visualViewport 校准不偏位、显出全屏兜底按钮且下一次点屏无缝自动回全屏', async () => {
    const originalInnerW = window.innerWidth;
    const originalInnerH = window.innerHeight;
    const originalVisualViewport = window.visualViewport;
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const originalWakeLock = (navigator as { wakeLock?: unknown }).wakeLock;

    const setWinSize = (w: number, h: number): void => {
      Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: h, configurable: true });
    };

    try {
      setWinSize(844, 390);
      const vvListeners = new Map<string, Set<() => void>>();
      const mockVv = {
        width: 780,
        height: 360,
        offsetLeft: 48,
        offsetTop: 12,
        addEventListener: vi.fn((type: string, cb: () => void) => {
          const set = vvListeners.get(type) ?? new Set<() => void>();
          set.add(cb);
          vvListeners.set(type, set);
        }),
        removeEventListener: vi.fn((type: string, cb: () => void) => {
          vvListeners.get(type)?.delete(cb);
        }),
      };
      Object.defineProperty(window, 'visualViewport', { value: mockVv, configurable: true });

      const wakeReleaseSpy = vi.fn(async () => undefined);
      const wakeRequestSpy = vi.fn(async () => ({
        released: false,
        release: wakeReleaseSpy,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      Object.defineProperty(navigator, 'wakeLock', {
        value: { request: wakeRequestSpy },
        configurable: true,
      });

      const rt = createStExtensionRuntime({
        doc: document,
        win: window,
        instant: true,
        cache: createFloorDirectorCache({ indexedDB: null }),
        reinstall: true,
      });

      let fsEl: Element | null = null;
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => fsEl,
        configurable: true,
      });
      const reqFs = vi.fn(() => {
        fsEl = rt.root;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      const exitFs = vi.fn(() => {
        fsEl = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      rt.root.requestFullscreen = reqFs;
      document.exitFullscreen = exitFs;

      const fsBtn = rt.root.querySelector<HTMLButtonElement>('.ark-sp-fullscreen');

      // 1. 移动端打开：进入全屏、申请防息屏、隐藏全屏图标，且全屏时不强写 visualViewport 偏移
      rt.open();
      await new Promise((r) => setTimeout(r, 10));
      expect(reqFs).toHaveBeenCalledTimes(1);
      expect(wakeRequestSpy).toHaveBeenCalledTimes(1);
      expect(fsBtn?.hidden).toBe(true);
      expect(rt.root.style.left).toBe('');

      // 2. 模拟手机息屏：系统强制退出全屏并切入 hidden，随后亮屏回到 visible
      fsEl = null;
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      document.dispatchEvent(new Event('visibilitychange'));

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((r) => setTimeout(r, 10));

      // 退全屏期间：顶栏全屏兜底按钮自动显现，且容器严格对齐 visualViewport 避开导航栏偏移
      expect(fsBtn?.hidden).toBe(false);
      expect(rt.root.style.left).toBe('48px');
      expect(rt.root.style.top).toBe('12px');
      expect(rt.root.style.getPropertyValue('--ark-vp-w')).toBe('780px');
      expect(rt.root.style.getPropertyValue('--ark-vp-h')).toBe('360px');

      // 3. 用户轻点舞台任意位置推进剧情：借合法用户手势自动无缝恢复原生全屏，并清空偏移重隐按钮
      const viewport = rt.root.querySelector<HTMLElement>('.ark-player-viewport');
      viewport?.click();
      expect(reqFs).toHaveBeenCalledTimes(2);
      expect(fsBtn?.hidden).toBe(true);
      expect(rt.root.style.left).toBe('');

      // 4. 关闭剧场：释放防息屏锁与全屏
      rt.close();
      expect(wakeReleaseSpy).toHaveBeenCalled();
      rt.dispose();
    } finally {
      setWinSize(originalInnerW, originalInnerH);
      Object.defineProperty(window, 'visualViewport', {
        value: originalVisualViewport,
        configurable: true,
      });
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      }
      Object.defineProperty(navigator, 'wakeLock', {
        value: originalWakeLock,
        configurable: true,
      });
      Object.defineProperty(document, 'fullscreenElement', {
        value: null,
        configurable: true,
      });
    }
  });

  it('并发启动水合不丢缓存：慢速 /user/files 水合期间打开待机态与播放同一最新楼层均等待完成并直接命中缓存', async () => {
    const floorText = '罗德岛舰桥的夜风吹过窗棂，阿米娅轻轻推开了档案室的门。';
    const rawChatId = 'concurrent-hydrate-chat-001';
    const chatIdentity = `st:0:${hashFloorText(rawChatId)}`;
    const chatHash = computeChatHash(chatIdentity);
    const pointerFilename = `ark_stage_${chatHash}_1_1700000001.json`;

    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="0" is_user="true"><div class="mes_block"><div class="mes_text">开始</div></div></div>
        <div class="mes" mesid="1" is_user="false"><div class="mes_block"><div class="mes_text">${floorText}</div></div></div>
      </div>
    `;
    const eventHandlers = new Map<string, Array<() => void>>();
    const winWithTh = window as unknown as Record<string, unknown>;
    winWithTh.SillyTavern = {
      getCurrentChatId: () => rawChatId,
      getContext: () => ({
        chatId: rawChatId,
        characterId: 0,
        name1: '博士',
        name2: '阿米娅',
        chat: [
          { mes: '开始', is_user: true, is_system: false, name: '博士', swipe_id: 0 },
          { mes: floorText, is_user: false, is_system: false, name: '阿米娅', swipe_id: 0 },
        ],
        extensionSettings: {
          [ST_EXTENSION_SETTINGS_KEY]: {
            filePointers: { [chatHash]: pointerFilename },
          },
        },
        saveSettingsDebounced: vi.fn(),
      }),
    };
    winWithTh.getScriptId = () => 'script-hydrate-race';
    winWithTh.getScriptButtons = () => [];
    winWithTh.replaceScriptButtons = vi.fn();
    winWithTh.getButtonEvent = (name: string) => `btn_ev:${name}`;
    winWithTh.eventOn = (ev: string, fn: () => void) => {
      const list = eventHandlers.get(ev) ?? [];
      list.push(fn);
      eventHandlers.set(ev, list);
    };

    const gzB64 = gzipSync(Buffer.from(JSON.stringify(SAMPLE_RUNTIME_PKG), 'utf8')).toString(
      'base64',
    );
    const sidecarArchive = {
      schemaVersion: 1,
      chatIdentity,
      chatHash,
      updatedAt: '2026-12-09T00:00:00.000Z',
      floors: {
        '1': {
          mesId: 1,
          swipeId: 0,
          contentHash: hashFloorText(floorText),
          mode: 'full',
          expandedJsonl: JSON.stringify({
            slice: 1,
            op: 'stage.set',
            payload: {
              background: 'bg_rhodesroom',
              speaker: '阿米娅',
              text: '罗德岛舰桥的夜风吹过窗棂。',
            },
          }),
          startSnapshot: null,
          endSnapshot: {
            backgroundId: 'bg_rhodesroom',
            bgmKey: null,
            actors: [],
          },
          directorScratchpad: null,
          lastBeatIndex: 0,
          warnings: [],
          infos: [],
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
      },
      portraitOverrides: { characterLocks: {} },
    };

    let sidecarFetchCount = 0;
    let directorApiCalls = 0;
    const mockSidecarFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/user/files/${pointerFilename}`)) {
        sidecarFetchCount += 1;
        // 故意制造 45ms 网络延迟，验证并发调用方共同 await 同一水合 Promise
        await new Promise((r) => setTimeout(r, 45));
        return new Response(JSON.stringify(sidecarArchive), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const mockFetch = vi.fn(async () => {
      directorApiCalls += 1;
      return new Response(JSON.stringify({ error: 'unexpected director call' }), { status: 500 });
    });

    const rt = createStExtensionRuntime({
      doc: document,
      win: window,
      instant: true,
      cache: createFloorDirectorCache({ indexedDB: null }),
      sidecarStorage: createChatSidecarStorage({
        win: window,
        fetchImpl: mockSidecarFetch as unknown as typeof fetch,
      }),
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      fetchImpl: mockFetch as unknown as typeof fetch,
      reinstall: true,
    });
    rt.updateSettings({
      apiBase: 'http://127.0.0.1:9999/v1',
      indexMode: 'full',
      prtsOnlineAssets: false,
    });

    // 启动后立即（水合尚未完成时）点击脚本按钮进入待机态
    for (const fn of eventHandlers.get('btn_ev:Ark播放器') ?? []) {
      fn();
    }
    await new Promise((r) => setTimeout(r, 80));

    const primaryBtn = rt.root.querySelector<HTMLButtonElement>('[data-ark-action="end-primary"]');
    const redirectBtn = rt.root.querySelector<HTMLButtonElement>(
      '[data-ark-action="end-redirect"]',
    );
    expect(sidecarFetchCount).toBe(1);
    expect(primaryBtn?.textContent).toBe('继续播放');
    expect(redirectBtn?.hidden).toBe(false);

    // 紧接着播放最新楼：必须 100% 命中已水合缓存，0 次 AI 导演请求
    const playRes = await rt.playFloor(1, { openStage: true });
    expect(playRes.fromCache).toBe(true);
    expect(directorApiCalls).toBe(0);

    rt.dispose();
    delete winWithTh.getScriptId;
    delete winWithTh.getScriptButtons;
    delete winWithTh.replaceScriptButtons;
    delete winWithTh.getButtonEvent;
    delete winWithTh.eventOn;
  });

  it('v2 缓存兼容外部预设/插件非正文标签变更（think_nya/options/comment/game）与锚点回退，且 LOG 与播放命中判定完全一致', async () => {
    const rawWithPluginTags = [
      '<think_nya>预设思考块</think_nya>',
      '<game>',
      '甲板上的警示灯闪烁着微弱的琥珀色光芒。',
      '“博士，舰桥的通信链路已经恢复正常了。”阿米娅轻声汇报。',
      '</game>',
      '<options>1. 前往舰桥\n2. 留在甲板</options>',
      '<comment>小剧场备注</comment><tag_fixed/>',
    ].join('\n');
    const strippedProse = extractStableProseForCache(rawWithPluginTags);
    expect(strippedProse).not.toContain('预设思考块');
    expect(strippedProse).not.toContain('前往舰桥');
    expect(strippedProse).not.toContain('小剧场备注');
    expect(strippedProse).toContain('甲板上的警示灯闪烁着微弱的琥珀色光芒。');

    const chatList = [
      { name: '博士', is_user: true, mes: '汇报情况', swipe_id: 0 },
      { name: '阿米娅', is_user: false, mes: rawWithPluginTags, swipe_id: 0 },
    ];
    const rawChatId = 'anchor-fallback-consistency-chat';
    window.SillyTavern = {
      getCurrentChatId: () => rawChatId,
      getContext: () => ({
        characters: [{ name: '阿米娅' }],
        characterId: 0,
        name1: '博士',
        name2: '阿米娅',
        chatId: rawChatId,
        chat: chatList,
        eventSource: { on: () => undefined, removeListener: () => undefined },
        eventTypes: {},
        extensionSettings: {},
      }),
    };

    const gzB64 = gzipSync(Buffer.from(JSON.stringify(SAMPLE_RUNTIME_PKG), 'utf8')).toString(
      'base64',
    );
    let apiCalls = 0;
    const mockFetch = vi.fn(async () => {
      apiCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  slice: 1,
                  op: 'stage.set',
                  payload: {
                    background: 'bg_rhodesroom',
                    speaker: '阿米娅',
                    text: '全新的重写台词内容。',
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const memCache = createFloorDirectorCache({ indexedDB: null });
    const chatIdentity = readStChatIdentity(window);
    const oldContentHash = hashFloorText('旧版带未剔除标签时的原文');
    // 预置一条旧版 v2 缓存：其 contentHash 和 proseHash 都与当前楼层不同（模拟更新前旧算法计算出的 v2 proseHash）
    await memCache.put(
      {
        schemaVersion: 2,
        key: buildFloorCacheKey({
          chatIdentity,
          mesId: 1,
          swipeId: 0,
          contentHash: oldContentHash,
        }),
        chatIdentity,
        mesId: 1,
        swipeId: 0,
        contentHash: oldContentHash,
        proseHash: 'deadbeef',
        mode: 'full',
        jsonl: JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_rhodesroom',
            speaker: '阿米娅',
            text: '博士，舰桥的通信链路已经恢复正常了。',
          },
        }),
        startSnapshot: null,
        endSnapshot: {
          backgroundId: 'bg_rhodesroom',
          bgmKey: null,
          actors: [],
        },
        nextStageSnapshot: {
          backgroundId: 'bg_rhodesroom',
          bgmKey: null,
          actors: [],
        },
        usedAssetsSummary: {
          backgrounds: ['bg_rhodesroom'],
          bgms: [],
          portraitPacks: [],
          lastSpeaker: '阿米娅',
          lastLineExcerpt: '博士，舰桥的通信链路已经恢复正常了。',
        },
        warnings: [],
        infos: [],
        updatedAt: '2026-12-09T00:00:00.000Z',
      },
      chatIdentity,
    );

    const rt = createStExtensionRuntime({
      doc: document,
      win: window,
      instant: true,
      cache: memCache,
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      fetchImpl: mockFetch as unknown as typeof fetch,
      reinstall: true,
    });
    rt.updateSettings({
      apiBase: 'http://127.0.0.1:9999/v1',
      indexMode: 'full',
      prtsOnlineAssets: false,
    });

    // 1. 虽然 v2 记录已有旧 proseHash='deadbeef'，仍须通过锚点比对命中缓存（0 次 AI 请求）
    const anchorHit = await rt.playFloor(1, { openStage: true });
    expect(anchorHit.fromCache).toBe(true);
    expect(apiCalls).toBe(0);

    // 2. 若楼层正文被彻底改写（无指纹也无锚点命中），LOG 视图必须与播放一致判定为未缓存，而非误标「已渲染 · 跳转」
    if (chatList[1] !== undefined) {
      chatList[1].mes = '完全不相关的另一段新剧情，凯尔希站在切尔诺伯格废墟前。';
    }
    rt.controller.setOverlay('history');
    await new Promise((r) => setTimeout(r, 25));
    const railBtn = rt.root.querySelector<HTMLButtonElement>(
      '.ark-sp-floor-rail-btn[data-ark-mesid="1"]',
    );
    expect(railBtn?.hasAttribute('data-uncached')).toBe(true);

    // 3. style.css 显式守护 .ark-sp-end-btn[hidden] 隐藏规则，防止待机态「开始渲染」与「重新渲染」并排同显
    const styleCss = readFileSync(resolve(process.cwd(), 'src/ui/style.css'), 'utf8');
    expect(styleCss).toMatch(/\.ark-sp-end-btn\[hidden\]\s*\{\s*display:\s*none/u);

    rt.dispose();
  });
});
