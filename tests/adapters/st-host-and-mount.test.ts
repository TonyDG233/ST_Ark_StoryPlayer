// @vitest-environment happy-dom

import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRuntimeDirectorCatalogs } from '../../src/adapters/browser-director';
import {
  buildFloorCacheKey,
  createFloorDirectorCache,
  hashFloorText,
} from '../../src/adapters/director-cache';
import {
  attachStFloorButtons,
  DEFAULT_ARK_EXTENSION_SETTINGS,
  MAX_EXTENSION_SETTINGS_BYTES,
  readStChatIdentity,
  readStExtensionSettings,
  readStFloorMessage,
  readStHostNames,
  resolveHostEnvironment,
  ST_EXTENSION_SETTINGS_KEY,
  writeStExtensionSettings,
} from '../../src/adapters/st-host';
import {
  ARK_HOST_RUNTIME_KEY,
  ARK_PLAYER_STYLE_ID,
  bootstrapSelfContained,
  createStExtensionRuntime,
} from '../../src/app/mount';
import type { RuntimeCatalogPackage } from '../../src/core/director/runtime-catalog';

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

describe('st-host 只读适配、楼层按钮零侵入注入与轻量设置', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    delete window.SillyTavern;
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
  });

  it('读写 extension_settings 受 8 KB 轻量红线保护并触发 saveSettingsDebounced', () => {
    const saveSpy = vi.fn();
    const extensionSettings: Record<string, unknown> = {};
    window.SillyTavern = {
      getContext: () => ({
        characters: [],
        characterId: 0,
        name1: '陈博士',
        name2: '凯尔希',
        chatId: 'chat-rhodes-1',
        chat: [],
        eventSource: null,
        eventTypes: {},
        extensionSettings,
        saveSettingsDebounced: saveSpy,
      }),
    };

    const saved = writeStExtensionSettings(
      {
        apiBase: 'http://127.0.0.1:8787/v1',
        model: 'deepseek-chat',
        indexMode: 'full',
        prtsOnlineAssets: false,
      },
      window,
    );

    expect(saved.indexMode).toBe('full');
    expect(saved.prtsOnlineAssets).toBe(false);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(extensionSettings[ST_EXTENSION_SETTINGS_KEY]).toMatchObject({
      apiBase: 'http://127.0.0.1:8787/v1',
      indexMode: 'full',
    });
    expect(JSON.stringify(extensionSettings[ST_EXTENSION_SETTINGS_KEY]).length).toBeLessThan(
      MAX_EXTENSION_SETTINGS_BYTES,
    );
    expect(readStHostNames(window)).toEqual({ userName: '陈博士', charName: '凯尔希' });
  });

  it('仅对非用户回复楼层幂等注入「▶ 剧场播放」按钮，绝不改写 .mes_text，detach 即 100% 复原', () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="0" is_user="true">
          <div class="extraMesButtons"></div>
          <div class="mes_text">用户提问原文</div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="extraMesButtons"></div>
          <div class="mes_text">凯尔希回复原文</div>
        </div>
      </div>
    `;
    const onPlay = vi.fn();
    const handle = attachStFloorButtons({ doc: document, win: window, onPlayFloor: onPlay });

    const btns = document.querySelectorAll<HTMLButtonElement>('.ark-sp-mes-play-btn');
    expect(btns).toHaveLength(1);
    expect(btns[0]?.dataset.arkMesid).toBe('1');
    expect(document.querySelector('.mes[mesid="1"] .mes_text')?.textContent).toBe('凯尔希回复原文');

    // 幂等重复刷新不重复插入
    expect(handle.refresh()).toBe(0);
    expect(document.querySelectorAll('.ark-sp-mes-play-btn')).toHaveLength(1);

    btns[0]?.click();
    expect(onPlay).toHaveBeenCalledWith(1);

    handle.detach();
    expect(document.querySelectorAll('.ark-sp-mes-play-btn')).toHaveLength(0);
    expect(document.querySelector('.mes[mesid="1"] .mes_text')?.textContent).toBe('凯尔希回复原文');
  });
});

describe('FloorDirectorCache 跨楼快照连续性与缓存管理', () => {
  it('按 chatIdentity/mesId/swipeId/hash 存取，自动取最近上一楼压缩快照并支持清空', async () => {
    const cache = createFloorDirectorCache({ indexedDB: null });
    expect(cache.backend).toBe('memory');

    const key1 = buildFloorCacheKey({
      chatIdentity: 'st:0:abc',
      mesId: 1,
      swipeId: 0,
      contentHash: hashFloorText('楼层1'),
    });
    await cache.put({
      key: key1,
      chatIdentity: 'st:0:abc',
      mesId: 1,
      swipeId: 0,
      contentHash: hashFloorText('楼层1'),
      mode: 'tiered',
      jsonl: '{"slice":1,"op":"stage.set","payload":{"text":"一"}}',
      nextStageSnapshot: {
        backgroundId: 'bg_rhodesroom',
        bgmKey: 'm_dia_rhodes',
        actors: [{ slot: 1, portraitId: 'avg_003_kalts_1', name: '凯尔希', stateLabel: '常规' }],
      },
      warnings: [],
      infos: [],
      updatedAt: '2026-11-26T00:00:01Z',
    });

    const prevForFloor3 = await cache.findPreviousSnapshot('st:0:abc', 3);
    expect(prevForFloor3?.backgroundId).toBe('bg_rhodesroom');
    expect(prevForFloor3?.actors[0]?.portraitId).toBe('avg_003_kalts_1');
    expect(await cache.findPreviousSnapshot('st:0:abc', 1)).toBeNull();

    expect(await cache.count()).toBe(1);
    expect(await cache.clearAll()).toBe(1);
    expect(await cache.count()).toBe(0);
  });
});

describe('createStExtensionRuntime 全屏挂载、缓存重播与跨楼接力', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    delete window.SillyTavern;
  });

  it('首次点击楼层走导演并写入缓存，二次点击命中缓存 0 次请求，第二楼自动继承上一楼快照，ESC 无损关闭', async () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="1" is_user="false">
          <div class="extraMesButtons"></div>
          <div class="mes_text">楼层一正文</div>
        </div>
        <div class="mes" mesid="2" is_user="false">
          <div class="extraMesButtons"></div>
          <div class="mes_text">楼层二正文</div>
        </div>
      </div>
    `;
    const extensionSettings: Record<string, unknown> = {
      [ST_EXTENSION_SETTINGS_KEY]: {
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-chat',
        apiKey: '',
        indexMode: 'full',
        maxToolTurns: 2,
        prtsOnlineAssets: false,
        bindUserMacro: true,
      },
    };
    window.SillyTavern = {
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
      if (url.endsWith('face_emotions.json') || url.endsWith('background_semantics.json')) {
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

    // 1. 首次播放楼层 1：触发 1 次导演请求 + {{user}} 宏自动展开为「陈博士」
    const res1 = await runtime.playFloor(1);
    expect(res1.fromCache).toBe(false);
    expect(directorCalls).toHaveLength(1);
    expect(runtime.isOpen()).toBe(true);
    expect(runtime.controller.getSnapshot().text).toBe('欢迎回来，陈博士。');

    // 2. ESC 无损关闭全屏浮层
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(runtime.isOpen()).toBe(false);

    // 3. 再次播放楼层 1：命中缓存，导演请求数仍为 1（0 Token 消耗）
    const res1Again = await runtime.playFloor(1);
    expect(res1Again.fromCache).toBe(true);
    expect(directorCalls).toHaveLength(1);

    // 4. 播放楼层 2：自动携带楼层 1 的压缩舞台快照（bg_rhodesroom + avg_003_kalts_1）
    const res2 = await runtime.playFloor(2);
    expect(res2.fromCache).toBe(false);
    expect(directorCalls).toHaveLength(2);
    expect(directorCalls[1]?.messages[1]?.content).toContain('bg_rhodesroom');
    expect(directorCalls[1]?.messages[1]?.content).toContain('avg_003_kalts_1');

    // 5. 设置抽屉内收束了 AI 导演与扩展配置项
    runtime.openSettings();
    const apiInput = runtime.root.querySelector<HTMLInputElement>(
      '.ark-sp-set-input[data-ark-setting="apiBase"]',
    );
    expect(apiInput?.value).toBe('http://127.0.0.1:9999/v1');

    runtime.dispose();
  });

  it('酒馆助手同源 iframe 穿透：样式与舞台挂载至宿主、gzip 内嵌目录零 fetch 解压、重载不重复按钮且 pagehide 彻底清理', async () => {
    document.body.innerHTML = `
      <div id="chat">
        <div class="mes" mesid="1" is_user="false">
          <div class="extraMesButtons"></div>
          <div class="mes_text">宿主楼层正文</div>
        </div>
      </div>
    `;

    // 构造模拟同源 iframe 窗口（parent 指向宿主 window）
    const listeners = new Map<string, Set<() => void>>();
    const fakeIframeWin = {
      parent: window,
      document: document.implementation.createHTMLDocument('iframe'),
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
    expect(loaded.bundle.entities.length).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 连续挂载两次（模拟酒馆助手重载脚本）：必须幂等销毁旧实例，零重复按钮/样式
    const rt1 = bootstrapSelfContained({
      version: '0.1.0',
      inlineCss: '.ark-player { color: #ffcf28; }',
      embeddedAssets: { runtimeCatalogsGzipB64: gzB64 },
      scriptWin: fakeIframeWin,
      scriptDoc: fakeIframeWin.document,
    });
    expect(rt1?.inIframe).toBe(true);
    expect(document.head.querySelectorAll(`#${ARK_PLAYER_STYLE_ID}`)).toHaveLength(1);
    expect(document.querySelectorAll('.ark-sp-mes-play-btn')).toHaveLength(1);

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
    expect(document.querySelectorAll('.ark-sp-mes-play-btn')).toHaveLength(1);
    expect((window as unknown as Record<string, unknown>)[ARK_HOST_RUNTIME_KEY]).toBe(rt2);

    // 触发 iframe pagehide（脚本卸载）→ 自动清理全部注入节点与句柄
    for (const fn of listeners.get('pagehide') ?? []) {
      fn();
    }
    expect(document.head.querySelector(`#${ARK_PLAYER_STYLE_ID}`)).toBeNull();
    expect(document.getElementById('ark-story-player-root')).toBeNull();
    expect(document.querySelectorAll('.ark-sp-mes-play-btn')).toHaveLength(0);
    expect((window as unknown as Record<string, unknown>)[ARK_HOST_RUNTIME_KEY]).toBeUndefined();
  });
});
