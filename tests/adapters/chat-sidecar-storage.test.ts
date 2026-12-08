// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  type ChatSidecarFloorRecord,
  computeChatHash,
  createChatSidecarStorage,
  sidecarFloorToCacheEntry,
  uploadUserPortraitFile,
} from '../../src/adapters/chat-sidecar-storage';
import { createFloorDirectorCache } from '../../src/adapters/director-cache';
import { createRuntimeLogger } from '../../src/adapters/runtime-logger';
import {
  readStFilePointers,
  ST_EXTENSION_SETTINGS_KEY,
  writeStExtensionSettings,
  writeStFilePointer,
} from '../../src/adapters/st-host';
import { createStoryPlayerController } from '../../src/app/player-controller';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
} from '../../src/core/director/compact-index';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import type { StageScript } from '../../src/core/ir/schema';
import { AssetLoader } from '../../src/ui/asset-loader';
import { createAvgSkin } from '../../src/ui/skin/skin';

function makeSampleFloor(mesId: number, lastBeatIndex = 0): ChatSidecarFloorRecord {
  return {
    mesId,
    swipeId: 0,
    contentHash: `hash-${mesId}`,
    mode: 'tiered',
    expandedJsonl: JSON.stringify({
      slice: 1,
      op: 'stage.set',
      payload: {
        background: 'bg_rhodesroom',
        speaker: '凯尔希',
        text: `第 ${mesId} 楼台词`,
      },
    }),
    startSnapshot: null,
    endSnapshot: {
      backgroundId: 'bg_rhodesroom',
      bgmKey: 'm_sys_tech',
      actors: [{ slot: 1, portraitId: 'avg_003_kalts_1', name: '凯尔希' }],
    },
    directorScratchpad: '【导演备忘】保持冷峻',
    lastBeatIndex,
    updatedAt: '2026-11-30T00:00:00.000Z',
  };
}

describe('Wave 6C-1A: 独立聊天旁挂持久化 (COW)、断点续播与立绘锁定', () => {
  it('1. COW 写盘全流程：纯 Base64 上传 + CSRF 头 + 指针原子更新 + 异步清理旧版本', async () => {
    const uploadedFiles = new Map<string, string>();
    const deletedPaths: string[] = [];
    const seenCsrfHeaders: string[] = [];
    const pointers: Record<string, string> = {};
    let tick = 1000;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['X-CSRF-Token']) {
        seenCsrfHeaders.push(headers['X-CSRF-Token']);
      }
      if (url === '/api/files/upload') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
        expect(body.data.startsWith('data:')).toBe(false);
        const decoded = new TextDecoder().decode(
          Uint8Array.from(atob(body.data), (c) => c.charCodeAt(0)),
        );
        uploadedFiles.set(body.name, decoded);
        return new Response(JSON.stringify({ path: `/user/files/${body.name}` }), { status: 200 });
      }
      if (url === '/api/files/delete') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { path: string };
        deletedPaths.push(body.path);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.startsWith('/user/files/')) {
        const name = decodeURIComponent(url.slice('/user/files/'.length));
        const raw = uploadedFiles.get(name);
        return raw
          ? new Response(raw, { status: 200, headers: { 'Content-Type': 'application/json' } })
          : new Response('not found', { status: 404 });
      }
      return new Response('unexpected', { status: 500 });
    };

    const storage = createChatSidecarStorage({
      fetchImpl: mockFetch,
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'tok-secret-123' }),
      readPointers: () => ({ ...pointers }),
      writePointer: (hash, name) => {
        if (name === null) delete pointers[hash];
        else pointers[hash] = name;
      },
      debounceMs: 50,
      now: () => {
        tick += 100;
        return tick;
      },
    });

    const chatId = 'st:char1:chatA';
    const chatHash = computeChatHash(chatId);

    // 第一次写入 -> seq=1
    await storage.upsertFloor(chatId, makeSampleFloor(1, 0), { immediate: true });
    const firstFile = pointers[chatHash];
    expect(firstFile).toMatch(new RegExp(`^ark_stage_${chatHash}_1_\\d+\\.json$`));
    expect(seenCsrfHeaders).toContain('tok-secret-123');
    expect(deletedPaths).toHaveLength(0);

    // 第二次写入 -> seq=2 且异步删除 seq=1
    await storage.upsertFloor(chatId, makeSampleFloor(2, 3), { immediate: true });
    await Promise.resolve();
    const secondFile = pointers[chatHash];
    expect(secondFile).toMatch(new RegExp(`^ark_stage_${chatHash}_2_\\d+\\.json$`));
    expect(secondFile).not.toBe(firstFile);
    expect(deletedPaths).toContain(`/user/files/${firstFile}`);

    // 2. 清空 IndexedDB 后通过新存储实例无感水合恢复全部楼层与断点
    const freshCache = createFloorDirectorCache({ indexedDB: null });
    expect(await freshCache.count()).toBe(0);

    const readerStorage = createChatSidecarStorage({
      fetchImpl: mockFetch,
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'tok-secret-123' }),
      readPointers: () => ({ ...pointers }),
      writePointer: (hash, name) => {
        if (name === null) delete pointers[hash];
        else pointers[hash] = name;
      },
    });
    const hydrated = await readerStorage.hydrateCache(chatId, freshCache);
    expect(hydrated.hydratedCount).toBe(2);
    const list = await freshCache.listByChat(chatId);
    expect(list.map((e) => e.mesId)).toEqual([1, 2]);
    expect(list.find((e) => e.mesId === 2)?.lastBeatIndex).toBe(3);

    storage.dispose();
    readerStorage.dispose();
  });

  it('2. 播放断点更新防抖合并 + 退出冲刷 (flush) 不刷屏上传接口', async () => {
    let uploadCount = 0;
    const pointers: Record<string, string> = {};
    const uploaded = new Map<string, string>();
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === '/api/files/upload') {
        uploadCount += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
        uploaded.set(
          body.name,
          new TextDecoder().decode(Uint8Array.from(atob(body.data), (c) => c.charCodeAt(0))),
        );
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const storage = createChatSidecarStorage({
      fetchImpl: mockFetch,
      readPointers: () => ({ ...pointers }),
      writePointer: (h, n) => {
        if (n) pointers[h] = n;
      },
      debounceMs: 10,
    });
    const chatId = 'st:char1:debounce';
    await storage.upsertFloor(chatId, makeSampleFloor(1, 0), { immediate: true });
    expect(uploadCount).toBe(1);

    // 连续点击推进 50 拍，即使超过 debounceMs 也绝不触发 /api/files/upload 刷屏
    for (let i = 1; i <= 50; i += 1) {
      storage.updateFloorBeatIndex(chatId, 1, i);
    }
    await new Promise((r) => setTimeout(r, 40));
    expect(uploadCount).toBe(1);

    // 退出剧场触发 flush() -> 合并为 1 次上传且落盘最终拍号 50
    await storage.flush(chatId);
    expect(uploadCount).toBe(2);
    const latestFile = pointers[computeChatHash(chatId)] ?? '';
    const saved = JSON.parse(uploaded.get(latestFile) ?? '{}') as {
      floors: Record<string, { lastBeatIndex: number }>;
    };
    expect(saved.floors['1']?.lastBeatIndex).toBe(50);
    storage.dispose();
  });

  it('3. 宿主 /api/files 不可用 (404) 时优雅降级为 indexeddb-only，并支持手动导出/导入 JSON 闭环', async () => {
    const fetchSpy = vi.fn(async () => new Response('Not Found', { status: 404 }));
    const storage = createChatSidecarStorage({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      readPointers: () => ({}),
      writePointer: () => {},
    });
    const chatId = 'tauri:chat-offline';
    await storage.upsertFloor(chatId, makeSampleFloor(5, 2), { immediate: true });
    expect(storage.isFileBackendUnavailable()).toBe(true);
    expect(storage.getBackendStatus(chatId).backend).toBe('indexeddb-only');

    // 标记不可用后不再重复刷屏请求
    const callsAfterFallback = fetchSpy.mock.calls.length;
    await storage.updatePortraitOverrides(chatId, {
      userCustomPortraitId: 'https://example.test/my-avatar.png',
      characterLocks: { 苇草: { mode: 'bind', packId: 'avg_1020_reed2_1' } },
    });
    expect(fetchSpy.mock.calls.length).toBe(callsAfterFallback);

    // 手动导出 + 导入到全新缓存实例
    const exportedJson = await storage.exportArchiveJson(chatId);
    const freshCache = createFloorDirectorCache({ indexedDB: null });
    const imported = await storage.importArchiveJson(
      exportedJson,
      freshCache,
      'tauri:chat-restored',
    );
    expect(imported.hydratedCount).toBe(1);
    expect(imported.archive.portraitOverrides.userCustomPortraitId).toBe(
      'https://example.test/my-avatar.png',
    );
    expect(imported.archive.portraitOverrides.characterLocks.苇草).toEqual({
      mode: 'bind',
      packId: 'avg_1020_reed2_1',
    });
    expect((await freshCache.listByChat('tauri:chat-restored')).length).toBe(1);
    storage.dispose();
  });

  it('4. 楼层中途断点续播：StoryPlayerController 支持 startBeatIndex 直达上次位置并保留回溯历史', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const controller = createStoryPlayerController({
      doc: document,
      container,
      assetLoader: new AssetLoader({ doc: document, resolver: { resolve: () => null } }),
      instant: true,
    });
    const script: StageScript = {
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'stage.background', id: 'bg_rhodesroom' },
        { op: 'text.narrate', text: '第一拍开场。' },
        { op: 'text.say', speaker: '凯尔希', text: '第二拍对白。' },
        { op: 'text.say', speaker: '阿米娅', text: '第三拍对白。' },
      ],
    };

    await controller.load(script, { startImmediately: true, startBeatIndex: 2 });
    const snap = controller.getSnapshot();
    expect(snap.dialogueIndex).toBe(2);
    expect(snap.speaker).toBe('阿米娅');
    expect(snap.text).toBe('第三拍对白。');

    // 支持直接 prev() 回到第二拍
    await controller.prev();
    expect(controller.getSnapshot().dialogueIndex).toBe(1);
    expect(controller.getSnapshot().text).toBe('第二拍对白。');

    controller.dispose();
    container.remove();
  });

  it('5. 角色立绘锁定：User Prompt 精简注入 + 编译器确定性覆写/拦截 + 设置抽屉 UI 交互', () => {
    const pkg: RuntimeCatalogPackage = {
      schemaVersion: 1,
      version: '0.1.0-test',
      layoutScaleK: 0.72,
      onlineRules: {
        portraitTemplate: 'https://example.test/char/{pack}/{name}.png',
        backgroundTemplate: 'https://example.test/bg/{id}.png',
        bgmTemplate: 'https://example.test/bgm/{resource}.mp3',
        sfxTemplate: 'https://example.test/sfx/{resource}.mp3',
      },
      characters: [
        {
          id: 'avg_003_kalts_1',
          entityId: 'kalts',
          name: '凯尔希',
          role: 'story_default',
          freq: 10,
        },
        {
          id: 'avg_003_kalts_alt',
          entityId: 'kalts',
          name: '凯尔希',
          role: 'outfit_or_state',
          state: '换装',
          freq: 5,
        },
        {
          id: 'char_002_amiya_1',
          entityId: 'amiya',
          name: '阿米娅',
          role: 'story_default',
          freq: 10,
        },
      ],
      portraits: {},
      backgrounds: [{ id: 'bg_rhodesroom', freq: 10 }],
      bgms: [{ k: 'm_sys_tech', freq: 10 }],
    };
    const expanded = expandRuntimeCatalogPackage(pkg);
    const compact = buildCompactDirectorIndex(expanded.bundle, 'tiered');
    const prompt = buildDirectorFloorPrompt({
      compactIndex: compact,
      prose: '凯尔希与阿米娅在舰桥对话。',
      portraitOverrides: {
        userCustomPortraitId: 'https://example.test/custom-doc.png',
        characterLocks: {
          凯尔希: { mode: 'bind', packId: 'avg_003_kalts_alt' },
          阿米娅: { mode: 'none' },
        },
      },
    });
    expect(prompt.user).toContain('[本聊立绘锁定]');
    expect(prompt.user).toContain('玩家专属立绘=__USER_CUSTOM_PORTRAIT__');
    expect(prompt.user).toContain('[玩家专属立绘规则]');
    expect(prompt.user).not.toContain('[玩家立绘占位规则]');
    expect(prompt.user).toContain('凯尔希=avg_003_kalts_alt');
    expect(prompt.user).toContain('阿米娅=无立绘');

    // 未导入玩家专属立绘时，自动注入 __USER_NO_PORTRAIT__ 占位符指引
    const promptWithoutUserPortrait = buildDirectorFloorPrompt({
      compactIndex: compact,
      prose: '凯尔希与阿米娅在舰桥对话。',
    });
    expect(promptWithoutUserPortrait.user).toContain('[玩家立绘占位规则]');
    expect(promptWithoutUserPortrait.user).toContain('__USER_NO_PORTRAIT__');

    // 编译器确定性覆写：AI 输出 avg_003_kalts_1 被强制替换为 avg_003_kalts_alt；阿米娅被强制无立绘拦截
    const jsonl = JSON.stringify({
      slice: 1,
      op: 'stage.set',
      payload: {
        background: 'bg_rhodesroom',
        actors: [
          { action: 'enter', slot: 0, portraitId: 'avg_003_kalts_1' },
          { action: 'enter', slot: 2, portraitId: 'char_002_amiya_1' },
        ],
        speaker: '凯尔希',
        text: '任务开始。',
      },
    });
    const compiled = compileFromAnnotations({
      jsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: expanded.bundle.matchSpeakerToPortrait,
      resolvePortraitEntity: (id) => expanded.bundle.packMeta[id]?.entityId ?? null,
      characterLocks: {
        凯尔希: { mode: 'bind', packId: 'avg_003_kalts_alt' },
        阿米娅: { mode: 'none' },
      },
    });
    const enterOps = compiled.script.ops.filter((op) => op.op === 'actor.enter');
    expect(enterOps).toHaveLength(1);
    expect(enterOps[0]?.portraitId).toBe('avg_003_kalts_alt');

    // 设置抽屉轻量 UI 验证
    const onOverrides = vi.fn();
    const skin = createAvgSkin({
      doc: document,
      onPrev: () => {},
      onAuto: () => {},
      onSkip: () => {},
      onToggle: () => {},
      extensionSettings: {
        apiBase: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'tiered',
        maxToolTurns: 3,
        prtsOnlineAssets: true,
        bindUserMacro: true,
      },
      onPortraitOverridesChange: onOverrides,
      onExportSidecarArchive: () => '{}',
      onImportSidecarArchive: () => ({ hydratedCount: 1 }),
    });
    const userInput = skin.element.querySelector<HTMLInputElement>(
      '[data-ark-portrait-override="user"]',
    );
    const saveBtn = skin.element.querySelector<HTMLButtonElement>(
      '[data-ark-action="save-user-portrait"]',
    );
    expect(userInput).not.toBeNull();
    expect(saveBtn).not.toBeNull();
    if (userInput && saveBtn) {
      userInput.value = 'avg_npc_048';
      saveBtn.click();
    }
    expect(onOverrides).toHaveBeenCalledWith({
      userCustomPortraitId: 'avg_npc_048',
      characterLocks: {},
    });
    expect(skin.element.querySelector('[data-ark-action="export-sidecar-archive"]')).not.toBeNull();
    expect(skin.element.querySelector('[data-ark-action="import-sidecar-archive"]')).not.toBeNull();
    skin.dispose();
  });

  it('6. filePointers 解除 40 条硬上限：写入 60+ 聊天指针绝不静默丢弃旧聊天，且设置更新仍正常', () => {
    const extensionSettings: Record<string, unknown> = {};
    const saveSpy = vi.fn();
    const fakeWin = {
      SillyTavern: {
        getContext: () => ({
          extensionSettings,
          saveSettingsDebounced: saveSpy,
        }),
      },
    } as unknown as Window;

    for (let i = 1; i <= 65; i += 1) {
      const hash = `chat${String(i).padStart(4, '0')}`;
      writeStFilePointer(hash, `ark_stage_${hash}_1_1700000000.json`, fakeWin);
    }

    const pointers = readStFilePointers(fakeWin);
    expect(Object.keys(pointers)).toHaveLength(65);
    expect(pointers.chat0001).toBe('ark_stage_chat0001_1_1700000000.json');
    expect(pointers.chat0065).toBe('ark_stage_chat0065_1_1700000000.json');

    // 即使已有 65 条聊天指针，常规设置写入仍正常通过且完整保留指针表
    const updated = writeStExtensionSettings({ model: 'deepseek-v4-pro' }, fakeWin);
    expect(updated.model).toBe('deepseek-v4-pro');
    expect(Object.keys(readStFilePointers(fakeWin))).toHaveLength(65);
    expect(
      Object.keys(
        (extensionSettings[ST_EXTENSION_SETTINGS_KEY] as { filePointers: Record<string, string> })
          .filePointers,
      ),
    ).toHaveLength(65);
  });

  it('7. 超大聊天无楼层/体积人为截断；遇到 HTTP 413 仅记录告警并保留旧指针，不降级锁死后端', async () => {
    const pointers: Record<string, string> = {};
    const uploaded = new Map<string, string>();
    let return413 = false;
    const logger = createRuntimeLogger({ version: '0.1.0-test' });

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === '/api/files/upload') {
        if (return413) {
          return new Response('Payload Too Large', { status: 413 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
        uploaded.set(body.name, body.data);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const storage = createChatSidecarStorage({
      fetchImpl: mockFetch,
      readPointers: () => ({ ...pointers }),
      writePointer: (h, n) => {
        if (n === null) delete pointers[h];
        else pointers[h] = n;
      },
      logger,
    });

    const chatId = 'st:char1:huge-chat';
    const chatHash = computeChatHash(chatId);
    // 先正常落盘 55 楼（无任何楼层数/字节数人为硬截断）
    for (let i = 1; i <= 55; i += 1) {
      await storage.upsertFloor(chatId, makeSampleFloor(i, 1), { immediate: false });
    }
    await storage.flush(chatId);
    const stablePointer = pointers[chatHash];
    expect(stablePointer).toBeTruthy();

    // 模拟下一次上传宿主返回 HTTP 413：保留旧指针、记录明确告警、不截断内存档案、不永久置不可用
    return413 = true;
    await storage.upsertFloor(chatId, makeSampleFloor(56, 2), { immediate: true });
    expect(pointers[chatHash]).toBe(stablePointer);
    expect(storage.isFileBackendUnavailable()).toBe(false);
    expect(storage.getBackendStatus(chatId).lastError).toContain('HTTP 413');
    expect(logger.getEntries().some((e) => e.level === 'warn' && e.message.includes('413'))).toBe(
      true,
    );

    const exported = JSON.parse(await storage.exportArchiveJson(chatId)) as {
      floors: Record<string, unknown>;
    };
    expect(Object.keys(exported.floors)).toHaveLength(56);
    storage.dispose();
  });

  it('8. IndexedDB 热缓存 LRU 淘汰绝不触碰或删减旁挂磁盘档案', async () => {
    const pointers: Record<string, string> = {};
    const uploaded = new Map<string, string>();
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === '/api/files/upload') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
        uploaded.set(
          body.name,
          new TextDecoder().decode(Uint8Array.from(atob(body.data), (c) => c.charCodeAt(0))),
        );
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const storage = createChatSidecarStorage({
      fetchImpl: mockFetch,
      readPointers: () => ({ ...pointers }),
      writePointer: (h, n) => {
        if (n) pointers[h] = n;
      },
    });
    const hotCache = createFloorDirectorCache({ indexedDB: null, maxEntries: 10 });
    const chatId = 'st:char1:lru-decoupled';

    for (let i = 1; i <= 15; i += 1) {
      const floor = makeSampleFloor(i, i);
      await storage.upsertFloor(chatId, floor, { immediate: false });
      await hotCache.put(sidecarFloorToCacheEntry(chatId, floor), 'st:char1:another-active-chat');
    }
    await storage.flush(chatId);

    // 热缓存按 maxEntries=10 仅留 10 条，但旁挂磁盘档案完整保留全部 15 楼
    expect(await hotCache.count()).toBe(10);
    const saved = JSON.parse(uploaded.get(pointers[computeChatHash(chatId)] ?? '') ?? '{}') as {
      floors: Record<string, unknown>;
    };
    expect(Object.keys(saved.floors)).toHaveLength(15);
    storage.dispose();
  });

  it('9. uploadUserPortraitFile：优先通过 /api/files/upload 持久化返回 /user/files/...，接口不可用时降级压缩 data URL，并拒绝非图片', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const file = new File([pngBytes], 'doctor_oc.png', { type: 'image/png' });

    const uploadedPayloads: Array<{ name: string; data: string }> = [];
    const okFetch: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('/api/files/upload');
      uploadedPayloads.push(
        JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string },
      );
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const resOk = await uploadUserPortraitFile(file, {
      fetchImpl: okFetch,
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'tok' }),
    });
    expect(resOk.storage).toBe('tavern-files');
    expect(resOk.url).toMatch(/^\/user\/files\/ark_user_portrait_[0-9a-f]+\.png$/u);
    expect(uploadedPayloads).toHaveLength(1);
    expect(uploadedPayloads[0]?.data.length).toBeGreaterThan(0);

    const failFetch: typeof fetch = async () => new Response('Not Found', { status: 404 });
    const resFallback = await uploadUserPortraitFile(file, { fetchImpl: failFetch });
    expect(resFallback.storage).toBe('data-url');
    expect(resFallback.url.startsWith('data:image/png;base64,')).toBe(true);

    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await expect(uploadUserPortraitFile(badFile, { fetchImpl: okFetch })).rejects.toThrow(
      /PNG|WebP|JPG/u,
    );
  });

  it('10. 高频推进拍号防抖写入热缓存且跳过全表 LRU 裁剪扫描，flush 时一次性落最新拍号', async () => {
    const hotCache = createFloorDirectorCache({ indexedDB: null });
    const chatId = 'st:char1:beat-debounce';
    const entry = sidecarFloorToCacheEntry(chatId, makeSampleFloor(1, 0));
    await hotCache.put(entry, chatId);

    const putSpy = vi.spyOn(hotCache, 'put');
    const pruneSpy = vi.spyOn(hotCache, 'pruneIfNeeded');

    const storage = createChatSidecarStorage({
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      readPointers: () => ({}),
      writePointer: () => {},
      debounceMs: 1000,
    });
    await storage.upsertFloor(chatId, makeSampleFloor(1, 0), { immediate: true });

    // 连续点击 40 拍：期间绝不逐拍触发 hotCache.put / pruneIfNeeded
    for (let beat = 1; beat <= 40; beat += 1) {
      storage.updateFloorBeatIndex(chatId, 1, beat, hotCache, entry.key);
    }
    expect(putSpy).toHaveBeenCalledTimes(0);
    expect(pruneSpy).toHaveBeenCalledTimes(0);

    // 退出剧场 flush() -> 合并为 1 次带 skipPrune: true 的轻量热缓存更新
    await storage.flush(chatId);
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(putSpy.mock.calls[0]?.[2]).toEqual({ skipPrune: true });
    expect(pruneSpy).toHaveBeenCalledTimes(0);
    expect((await hotCache.get(entry.key))?.lastBeatIndex).toBe(40);
    storage.dispose();
  });
});
