import { Window as HappyDomWindow } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  applyPluginInPlaceUpdate,
  checkForPluginUpdate,
  compareSemver,
  computeSha256Hex,
  extractStExtensionFolderName,
  type RemoteVersionManifest,
  UPDATE_CHECK_CACHE_KEY,
} from '../../src/adapters/self-updater';
import { DEFAULT_ARK_EXTENSION_SETTINGS } from '../../src/adapters/st-host';
import { createAvgSkin } from '../../src/ui/skin/skin';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('adapters/self-updater', () => {
  describe('compareSemver', () => {
    it('compares core versions, v-prefixes, and prerelease tags accurately', () => {
      expect(compareSemver('0.1.0-beta.1', '0.1.0')).toBe(-1);
      expect(compareSemver('0.1.0', '0.1.1')).toBe(-1);
      expect(compareSemver('0.1.1', '0.2.0')).toBe(-1);
      expect(compareSemver('v0.2.0', '0.2.0')).toBe(0);
      expect(compareSemver('0.2.0-beta.2', '0.2.0-beta.10')).toBe(-1);
      expect(compareSemver('0.2.0-rc.1', '0.2.0-beta.9')).toBe(1);
      expect(compareSemver('1.0.0', '0.9.9')).toBe(1);
    });
  });

  describe('extractStExtensionFolderName', () => {
    it('extracts folder name from third-party and standard extension URLs', () => {
      expect(
        extractStExtensionFolderName(
          'http://127.0.0.1:8000/scripts/extensions/third-party/ST_Ark_StoryPlayer/',
        ),
      ).toBe('ST_Ark_StoryPlayer');
      expect(extractStExtensionFolderName('/scripts/extensions/ark-story-player/index.js')).toBe(
        'ark-story-player',
      );
      expect(extractStExtensionFolderName('./')).toBeNull();
      expect(extractStExtensionFolderName(null)).toBeNull();
    });
  });

  describe('checkForPluginUpdate', () => {
    it('falls back across multiple CDN sources and respects 12h cooldown cache', async () => {
      const storage = createMemoryStorage();
      let nowMs = 1_700_000_000_000;
      const calls: string[] = [];

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('source-1')) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            version: '0.2.0',
            changelog: ['新增一键原地更新', '优化构建体积'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const first = await checkForPluginUpdate({
        currentVersion: '0.1.0',
        fetchImpl,
        storage,
        sourceUrls: ['https://source-1/version.json', 'https://source-2/version.json'],
        now: () => nowMs,
      });

      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.hasUpdate).toBe(true);
        expect(first.fromCache).toBe(false);
        expect(first.sourceUrl).toBe('https://source-2/version.json');
        expect(first.remote.changelog).toEqual(['新增一键原地更新', '优化构建体积']);
      }
      expect(calls).toEqual(['https://source-1/version.json', 'https://source-2/version.json']);
      expect(storage.getItem(UPDATE_CHECK_CACHE_KEY)).not.toBeNull();

      nowMs += 60 * 60 * 1000;
      const cached = await checkForPluginUpdate({
        currentVersion: '0.1.0',
        fetchImpl,
        storage,
        sourceUrls: ['https://source-1/version.json', 'https://source-2/version.json'],
        now: () => nowMs,
      });
      expect(cached.ok).toBe(true);
      if (cached.ok) {
        expect(cached.fromCache).toBe(true);
        expect(cached.hasUpdate).toBe(true);
      }
      expect(calls).toHaveLength(2);

      const forced = await checkForPluginUpdate({
        currentVersion: '0.1.0',
        force: true,
        fetchImpl,
        storage,
        sourceUrls: ['https://source-1/version.json', 'https://source-2/version.json'],
        now: () => nowMs,
      });
      expect(forced.ok).toBe(true);
      if (forced.ok) {
        expect(forced.fromCache).toBe(false);
      }
      expect(calls).toHaveLength(4);
    });

    it('races all default sources and selects the highest SemVer instead of short-circuiting on stale @release', async () => {
      const storage = createMemoryStorage();
      const calls: string[] = [];

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('data.jsdelivr.com')) {
          return new Response(
            JSON.stringify({
              versions: ['release-v0.1.1', 'release-v0.1.3', 'v0.1.3'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('@release-v0.1.3/version.json')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              version: '0.1.3',
              changelog: ['修复国内 CDN 镜像缓存延迟'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // 模拟 @release 分支节点返回 HTTP 200 的旧版 0.1.1
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            version: '0.1.1',
            changelog: ['旧版缓存'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const res = await checkForPluginUpdate({
        currentVersion: '0.1.1',
        force: true,
        fetchImpl,
        storage,
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.hasUpdate).toBe(true);
        expect(res.remote.version).toBe('0.1.3');
        expect(res.sourceUrl).toContain('@release-v0.1.3/version.json');
      }
      expect(calls.some((u) => u.includes('data.jsdelivr.com'))).toBe(true);
      expect(calls.some((u) => u.includes('@release/version.json'))).toBe(true);
    });
  });

  describe('applyPluginInPlaceUpdate', () => {
    it('rejects tampered TavernHelper bundle when SHA-256 does not match', async () => {
      const payload = JSON.stringify({
        type: 'script',
        id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
        name: 'Ark v0.2.0',
        content: 'console.log("v0.2.0");',
      });
      const remote: RemoteVersionManifest = {
        version: '0.2.0',
        tavernHelperSha256: '0'.repeat(64),
        changelog: [],
      };
      const fetchImpl = vi.fn(
        async () => new Response(payload, { status: 200 }),
      ) as unknown as typeof fetch;

      const res = await applyPluginInPlaceUpdate({
        inIframe: true,
        remote,
        fetchImpl,
        downloadUrls: ['https://cdn.example/ark.json'],
        settleDelayMs: 0,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('SHA-256');
        expect(res.fallbackDownload).toBeUndefined();
      }
    });

    it('falls back to the next mirror when the first mirror serves a stale SHA-256 payload', async () => {
      const stalePayload = JSON.stringify({
        type: 'script',
        id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
        name: 'Ark v0.1.0',
        content: 'console.log("v0.1.0");',
      });
      const freshPayload = JSON.stringify({
        type: 'script',
        id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
        name: 'Ark v0.2.0',
        content: 'console.log("v0.2.0");',
      });
      const expectedSha = await computeSha256Hex(freshPayload);
      expect(expectedSha).not.toBeNull();
      const remote: RemoteVersionManifest = {
        version: '0.2.0',
        ...(expectedSha === null ? {} : { tavernHelperSha256: expectedSha }),
        changelog: [],
      };
      const calls: string[] = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        return new Response(url.includes('stale') ? stalePayload : freshPayload, { status: 200 });
      }) as unknown as typeof fetch;

      let storedTrees: unknown[] = [
        {
          type: 'script',
          id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
          name: 'Ark v0.1.0',
          content: 'console.log("v0.1.0");',
          enabled: true,
        },
      ];
      const hostWin = {
        TavernHelper: {
          getScriptTrees: () => storedTrees,
          replaceScriptTrees: (next: unknown[]) => {
            storedTrees = next;
          },
        },
      } as unknown as Window;

      const res = await applyPluginInPlaceUpdate({
        inIframe: true,
        remote,
        hostWin,
        scriptWin: hostWin,
        fetchImpl,
        downloadUrls: ['https://stale.cdn/ark.json', 'https://fresh.cdn/ark.json'],
        settleDelayMs: 0,
      });

      expect(res.ok).toBe(true);
      expect(calls).toEqual(['https://stale.cdn/ark.json', 'https://fresh.cdn/ark.json']);
      expect((storedTrees[0] as { content: string }).content).toBe('console.log("v0.2.0");');
    });

    it('prefers immutable @release-vX.Y.Z bundle URL and verifies SHA-256 by default', async () => {
      const payload = JSON.stringify({
        type: 'script',
        id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
        name: 'Ark v0.1.3',
        content: 'console.log("v0.1.3");',
      });
      const expectedSha = await computeSha256Hex(payload);
      expect(expectedSha).not.toBeNull();
      const remote: RemoteVersionManifest = {
        version: '0.1.3',
        ...(expectedSha === null ? {} : { tavernHelperSha256: expectedSha }),
        changelog: [],
      };
      const calls: string[] = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        return new Response(payload, { status: 200 });
      }) as unknown as typeof fetch;

      let storedTrees: unknown[] = [
        {
          type: 'script',
          id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
          name: 'Ark v0.1.1',
          content: 'console.log("v0.1.1");',
          enabled: true,
        },
      ];
      const hostWin = {
        TavernHelper: {
          getScriptTrees: () => storedTrees,
          replaceScriptTrees: (next: unknown[]) => {
            storedTrees = next;
          },
        },
      } as unknown as Window;

      const res = await applyPluginInPlaceUpdate({
        inIframe: true,
        remote,
        hostWin,
        scriptWin: hostWin,
        fetchImpl,
        settleDelayMs: 0,
      });

      expect(res.ok).toBe(true);
      expect(calls[0]).toBe(
        'https://cdn.jsdelivr.net/gh/TonyDG233/ST_Ark_StoryPlayer@release-v0.1.3/ark-story-player.tavernhelper.json',
      );
      expect((storedTrees[0] as { content: string }).content).toBe('console.log("v0.1.3");');
    });

    it('recursively updates script inside ScriptFolder while preserving enabled/button/data', async () => {
      const scriptId = 'custom-script-id-123';
      const payload = JSON.stringify({
        type: 'script',
        id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
        name: '方舟剧情播放器 (Ark Story Player v0.2.0)',
        info: 'new info v0.2.0',
        content: 'console.log("updated-v0.2.0");',
      });
      const sha256 = await computeSha256Hex(payload);
      const remote: RemoteVersionManifest = {
        version: '0.2.0',
        ...(sha256 ? { tavernHelperSha256: sha256 } : {}),
        changelog: [],
      };

      let storedTrees: unknown[] = [
        {
          type: 'folder',
          id: 'folder-1',
          name: '我的插件',
          enabled: true,
          scripts: [
            {
              type: 'script',
              id: scriptId,
              name: '旧版方舟播放器',
              info: 'old info',
              enabled: true,
              content: 'console.log("old");',
              button: { enabled: true, buttons: [{ name: '自定义按钮', visible: true }] },
              data: { userPref: 42 },
            },
          ],
        },
      ];
      const saveSettings = vi.fn(async () => {});
      const mockHostWin = {
        SillyTavern: {
          getContext: () => ({
            characters: [],
            chat: [],
            eventSource: null,
            eventTypes: {},
            extensionSettings: {},
            saveSettings,
          }),
        },
        TavernHelper: {
          getScriptTrees: (opt: { type: string }) => (opt.type === 'global' ? storedTrees : []),
          updateScriptTreesWith: async (
            updater: (trees: unknown[]) => unknown[],
            opt: { type: string },
          ) => {
            if (opt.type === 'global') {
              storedTrees = updater(storedTrees);
            }
            return storedTrees;
          },
        },
      } as unknown as Window;
      const mockScriptWin = {
        getScriptId: () => scriptId,
      } as unknown as Window;
      const fetchImpl = vi.fn(
        async () => new Response(payload, { status: 200 }),
      ) as unknown as typeof fetch;

      const res = await applyPluginInPlaceUpdate({
        inIframe: true,
        remote,
        hostWin: mockHostWin,
        scriptWin: mockScriptWin,
        fetchImpl,
        downloadUrls: ['https://cdn.example/ark.json'],
        settleDelayMs: 0,
      });

      expect(res).toEqual({
        ok: true,
        mode: 'tavernhelper-inplace',
        shouldReload: true,
        updatedVersion: '0.2.0',
        scope: 'global',
      });
      expect(saveSettings).toHaveBeenCalledTimes(1);

      const folder = storedTrees[0] as {
        type: string;
        scripts: Array<{
          id: string;
          name: string;
          info: string;
          content: string;
          enabled: boolean;
          button: unknown;
          data: unknown;
        }>;
      };
      const updated = folder.scripts[0]!;
      expect(updated.id).toBe(scriptId);
      expect(updated.content).toBe('console.log("updated-v0.2.0");');
      expect(updated.name).toBe('方舟剧情播放器 (Ark Story Player v0.2.0)');
      expect(updated.info).toBe('new info v0.2.0');
      expect(updated.enabled).toBe(true);
      expect(updated.button).toEqual({
        enabled: true,
        buttons: [{ name: '自定义按钮', visible: true }],
      });
      expect(updated.data).toEqual({ userPref: 42 });
    });

    it('gracefully falls back to fallbackDownload when script tree API is missing', async () => {
      const payload = JSON.stringify({
        type: 'script',
        id: '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100',
        name: 'Ark v0.2.0',
        content: 'console.log("v0.2.0");',
      });
      const remote: RemoteVersionManifest = {
        version: '0.2.0',
        changelog: [],
      };
      const fetchImpl = vi.fn(
        async () => new Response(payload, { status: 200 }),
      ) as unknown as typeof fetch;

      const res = await applyPluginInPlaceUpdate({
        inIframe: true,
        remote,
        hostWin: {} as unknown as Window,
        scriptWin: {} as unknown as Window,
        fetchImpl,
        downloadUrls: ['https://cdn.example/ark.json'],
        settleDelayMs: 0,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.fallbackDownload).toEqual({
          filename: 'ark-story-player.tavernhelper.json',
          content: payload,
        });
      }
    });

    it('retries /api/extensions/update with global:true on 404 in native ST mode', async () => {
      const calls: Array<{ url: string; body: unknown; csrf?: string }> = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const body = JSON.parse(String(init?.body ?? '{}'));
        calls.push({ url: String(input), body, csrf: headers['X-CSRF-TOKEN'] });
        if (body.global === false) {
          return new Response('not found', { status: 404 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as unknown as typeof fetch;

      const mockHostWin = {
        SillyTavern: {
          getContext: () => ({
            characters: [],
            chat: [],
            eventSource: null,
            eventTypes: {},
            extensionSettings: {},
            getRequestHeaders: () => ({ 'X-CSRF-TOKEN': 'csrf-abc' }),
          }),
        },
      } as unknown as Window;

      const res = await applyPluginInPlaceUpdate({
        inIframe: false,
        remote: { version: '0.2.0', changelog: [] },
        hostWin: mockHostWin,
        scriptBaseUrl: 'http://127.0.0.1:8000/scripts/extensions/third-party/ark-story-player/',
        fetchImpl,
      });

      expect(res).toEqual({
        ok: true,
        mode: 'st-extension-inplace',
        shouldReload: true,
        updatedVersion: '0.2.0',
      });
      expect(calls).toEqual([
        {
          url: '/api/extensions/update',
          body: { extensionName: 'ark-story-player', global: false },
          csrf: 'csrf-abc',
        },
        {
          url: '/api/extensions/update',
          body: { extensionName: 'ark-story-player', global: true },
          csrf: 'csrf-abc',
        },
      ]);
    });
  });

  describe('skin update badge & card UI', () => {
    it('highlights settings button badge and shows apply button when update is available', () => {
      const win = new HappyDomWindow();
      const doc = win.document as unknown as Document;
      const onCheckUpdates = vi.fn();
      const onApplyUpdate = vi.fn();

      const skin = createAvgSkin({
        doc,
        onPrev: () => {},
        onAuto: () => {},
        onSkip: () => {},
        onToggle: () => {},
        extensionSettings: { ...DEFAULT_ARK_EXTENSION_SETTINGS },
        onCheckUpdates,
        onApplyUpdate,
      });

      const settingsBtn = skin.element.querySelector<HTMLButtonElement>(
        '.ark-sp-hud-btn[data-icon="setting"]',
      );
      const applyBtn = skin.element.querySelector<HTMLButtonElement>(
        'button[data-ark-action="apply-update"]',
      );
      const checkBtn = skin.element.querySelector<HTMLButtonElement>(
        'button[data-ark-action="check-updates"]',
      );

      expect(settingsBtn?.dataset.hasUpdate).toBeUndefined();
      expect(applyBtn?.hidden).toBe(true);

      skin.setUpdateState({
        status: 'available',
        currentVersion: '0.1.0',
        latestVersion: '0.2.0',
        changelog: ['新增一键更新', '修复若干体验问题'],
      });

      expect(settingsBtn?.dataset.hasUpdate).toBe('true');
      expect(applyBtn?.hidden).toBe(false);
      expect(skin.element.querySelectorAll('.ark-sp-update-changelog li').length).toBe(2);

      checkBtn?.click();
      applyBtn?.click();
      expect(onCheckUpdates).toHaveBeenCalledTimes(1);
      expect(onApplyUpdate).toHaveBeenCalledTimes(1);

      skin.setUpdateState({
        status: 'up-to-date',
        currentVersion: '0.2.0',
      });
      expect(settingsBtn?.dataset.hasUpdate).toBeUndefined();
      expect(applyBtn?.hidden).toBe(true);

      skin.dispose();
    });
  });
});
