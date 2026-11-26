/**
 * SillyTavern 零侵入全屏浮层挂载与组合根：
 * - 创建（或复用）`#ark-story-player-root` 全屏浮层（默认隐藏，零干扰原酒馆 DOM 与快捷键）；
 * - 内部装配正式 1280×720 `createStageFrame` + `createStoryPlayerController`；
 * - 仅在用户显式点击角色回复楼层「▶ 剧场播放」按钮时按需触发导演/缓存播放，ESC 或顶栏退出无损回到酒馆；
 * - 所有扩展配置（< 8 KB）收束至播放器自身的设置抽屉，IndexedDB 缓存按楼层/swipe 复用零 Token 重播。
 */

import {
  compileCachedFloorJsonl,
  detectExtensionBaseUrl,
  type LoadedRuntimeCatalogs,
  loadRuntimeDirectorCatalogs,
  runBrowserDirectorFloor,
} from '../adapters/browser-director';
import { createCatalogAssetResolver } from '../adapters/catalog-asset-resolver';
import {
  buildFloorCacheKey,
  createFloorDirectorCache,
  type FloorDirectorCache,
} from '../adapters/director-cache';
import {
  type ArkExtensionSettings,
  attachStFloorButtons,
  readStExtensionSettings,
  readStFloorMessage,
  readStHostNames,
  type StFloorButtonsHandle,
  writeStExtensionSettings,
} from '../adapters/st-host';
import { ARK_PLAYER_ROOT_ID } from '../types/domain';
import { AssetLoader, type AssetResolver } from '../ui/asset-loader';
import { createStageFrame, type StageFrame } from '../ui/skin/frame';
import { createStoryPlayerController, type StoryPlayerController } from './player-controller';

export interface StExtensionRuntimeOptions {
  readonly doc?: Document;
  readonly win?: Window | null;
  readonly version?: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly cache?: FloorDirectorCache;
  readonly localAssetOverride?: AssetResolver;
  readonly instant?: boolean;
  readonly autoAttachChat?: boolean;
}

export interface PlayFloorResult {
  readonly mesId: number;
  readonly fromCache: boolean;
  readonly opsCount: number;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
}

export interface StExtensionRuntime {
  readonly root: HTMLElement;
  readonly frame: StageFrame;
  readonly controller: StoryPlayerController;
  readonly cache: FloorDirectorCache;
  getSettings(): ArkExtensionSettings;
  updateSettings(patch: Partial<ArkExtensionSettings>): ArkExtensionSettings;
  open(): void;
  close(): void;
  isOpen(): boolean;
  openSettings(): void;
  playFloor(mesId: number): Promise<PlayFloorResult>;
  refreshFloorButtons(): number;
  dispose(): void;
}

const RUNTIME_BY_ROOT = new WeakMap<HTMLElement, StExtensionRuntime>();
let capturedScriptBaseUrl: string | null = null;

/** 供入口 `src/index.ts` 在模块顶层同步记录 `<script src>` 目录（供 `runtime-catalogs.json` 自动寻址）。 */
export function captureExtensionScriptBaseUrl(doc?: Document | null): string {
  if (capturedScriptBaseUrl === null) {
    capturedScriptBaseUrl = detectExtensionBaseUrl(doc);
  }
  return capturedScriptBaseUrl;
}

export function getMountedExtensionRuntime(doc: Document = document): StExtensionRuntime | null {
  const root = doc.getElementById(ARK_PLAYER_ROOT_ID);
  return root !== null ? (RUNTIME_BY_ROOT.get(root) ?? null) : null;
}

export function createStExtensionRuntime(
  options: StExtensionRuntimeOptions = {},
): StExtensionRuntime {
  const doc = options.doc ?? document;
  const win = options.win ?? doc.defaultView ?? null;
  const version = options.version ?? '0.0.0-dev';

  const existingRoot = doc.getElementById(ARK_PLAYER_ROOT_ID);
  if (existingRoot !== null) {
    const existingRuntime = RUNTIME_BY_ROOT.get(existingRoot);
    if (existingRuntime !== undefined) {
      return existingRuntime;
    }
  }

  let settings = readStExtensionSettings(win);
  const cache = options.cache ?? createFloorDirectorCache();
  let loadedCatalogs: LoadedRuntimeCatalogs | null = null;
  let catalogsPromise: Promise<LoadedRuntimeCatalogs> | null = null;
  let activeCatalogResolver: AssetResolver | null = null;
  let disposed = false;

  const dynamicResolver: AssetResolver = {
    resolve(logicalId, kind) {
      if (options.localAssetOverride !== undefined) {
        const localHit = options.localAssetOverride.resolve(logicalId, kind);
        if (localHit !== null) {
          return localHit;
        }
      }
      if (!settings.prtsOnlineAssets) {
        return null;
      }
      if (activeCatalogResolver !== null) {
        return activeCatalogResolver.resolve(logicalId, kind);
      }
      return createCatalogAssetResolver({ allowPrtsTemplateFallback: true }).resolve(
        logicalId,
        kind,
      );
    },
  };

  const root = doc.createElement('div');
  root.id = ARK_PLAYER_ROOT_ID;
  root.className = 'ark-player';
  root.dataset.arkVersion = version;
  root.hidden = true;
  doc.body.appendChild(root);

  const statusBanner = doc.createElement('div');
  statusBanner.className = 'ark-sp-status-banner';
  statusBanner.hidden = true;
  const statusText = doc.createElement('span');
  statusText.className = 'ark-sp-status-text';
  const statusSettingsBtn = doc.createElement('button');
  statusSettingsBtn.type = 'button';
  statusSettingsBtn.className = 'ark-sp-status-btn';
  statusSettingsBtn.textContent = '打开设置';
  statusSettingsBtn.hidden = true;
  const statusCloseBtn = doc.createElement('button');
  statusCloseBtn.type = 'button';
  statusCloseBtn.className = 'ark-sp-status-btn';
  statusCloseBtn.textContent = '关闭';
  statusBanner.append(statusText, statusSettingsBtn, statusCloseBtn);
  root.appendChild(statusBanner);

  const frame = createStageFrame({ doc, container: root });
  const assetLoader = new AssetLoader({
    doc,
    resolver: dynamicResolver,
  });

  function resolveMacros() {
    if (!settings.bindUserMacro) {
      return undefined;
    }
    const hostNames = readStHostNames(win);
    if (hostNames.userName === undefined && hostNames.charName === undefined) {
      return undefined;
    }
    return {
      ...(hostNames.userName === undefined
        ? {}
        : { nickname: hostNames.userName, userName: hostNames.userName }),
      ...(hostNames.charName === undefined ? {} : { charName: hostNames.charName }),
    };
  }

  function showStatus(message: string, showSettingsShortcut = false): void {
    statusText.textContent = message;
    statusSettingsBtn.hidden = !showSettingsShortcut;
    statusBanner.hidden = false;
  }

  function hideStatus(): void {
    statusBanner.hidden = true;
  }

  function open(): void {
    if (disposed) return;
    root.hidden = false;
    controller.skin.setVisible(true);
    frame.fit();
  }

  function close(): void {
    if (disposed) return;
    hideStatus();
    controller.setAuto(false);
    controller.setOverlay('none');
    controller.renderer.getAudio().stopBgm(0);
    controller.renderer.getAudio().stopSfx(undefined, 0);
    controller.skin.setVisible(false);
    root.hidden = true;
  }

  const controller = createStoryPlayerController({
    doc,
    container: frame.element,
    assetLoader,
    instant: options.instant ?? false,
    macros: resolveMacros(),
    extensionSettings: settings,
    onExtensionSettingsChange: (next) => {
      settings = writeStExtensionSettings(next, win);
      controller.setMacros(resolveMacros());
    },
    onClearDirectorCache: async () => cache.clearAll(),
    onExit: () => close(),
  });

  // 默认整体隐藏（与 tests/smoke.test.ts 初始不可见契约保持 100% 一致）
  controller.skin.setVisible(false);

  statusSettingsBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    hideStatus();
    controller.setOverlay('settings');
    root
      .querySelector<HTMLButtonElement>('.ark-sp-set-tab[data-ark-settings-tab="director"]')
      ?.click();
  });
  statusCloseBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
  });

  async function ensureCatalogs(): Promise<LoadedRuntimeCatalogs> {
    if (loadedCatalogs !== null) {
      return loadedCatalogs;
    }
    if (catalogsPromise === null) {
      const baseUrl = options.baseUrl ?? capturedScriptBaseUrl ?? detectExtensionBaseUrl(doc);
      catalogsPromise = loadRuntimeDirectorCatalogs({
        baseUrl,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      })
        .then((loaded) => {
          loadedCatalogs = loaded;
          activeCatalogResolver = createCatalogAssetResolver({
            backgrounds: loaded.backgrounds,
            bgm: loaded.bgms,
            portraitLayouts: loaded.portraitLayouts,
            allowPrtsTemplateFallback: true,
          });
          return loaded;
        })
        .catch((err) => {
          catalogsPromise = null;
          throw err;
        });
    }
    return catalogsPromise;
  }

  async function playFloor(mesId: number): Promise<PlayFloorResult> {
    const floor = readStFloorMessage(mesId, { win, doc });
    if (floor === null) {
      open();
      showStatus(`未找到第 ${mesId} 楼的可播放正文`, false);
      throw new Error(`未找到第 ${mesId} 楼的可播放正文`);
    }

    open();
    controller.setMacros(resolveMacros());
    showStatus('正在加载运行时导演目录…', false);

    try {
      const catalogs = await ensureCatalogs();
      const cacheKey = buildFloorCacheKey({
        chatIdentity: floor.chatIdentity,
        mesId: floor.mesId,
        swipeId: floor.swipeId,
        contentHash: floor.contentHash,
      });

      const previousStage = await cache.findPreviousSnapshot(floor.chatIdentity, floor.mesId);
      const cached = await cache.get(cacheKey);

      if (cached !== null) {
        const compiled = compileCachedFloorJsonl({
          jsonl: cached.jsonl,
          catalogs,
          previousStage,
        });
        hideStatus();
        await controller.load(compiled.playableScript, { startImmediately: true });
        return {
          mesId: floor.mesId,
          fromCache: true,
          opsCount: compiled.playableScript.ops.length,
          warnings: compiled.warnings,
          infos: compiled.infos,
        };
      }

      showStatus(`正在调度 AI 导演（${settings.indexMode} · ${settings.model}）…`, false);
      const result = await runBrowserDirectorFloor({
        prose: floor.text,
        catalogs,
        settings,
        previousStage,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });

      await cache.put({
        key: cacheKey,
        chatIdentity: floor.chatIdentity,
        mesId: floor.mesId,
        swipeId: floor.swipeId,
        contentHash: floor.contentHash,
        mode: result.mode,
        jsonl: result.jsonl,
        nextStageSnapshot: result.nextStageSnapshot,
        warnings: result.warnings,
        infos: result.infos,
        updatedAt: new Date().toISOString(),
      });

      hideStatus();
      await controller.load(result.playableScript, { startImmediately: true });
      return {
        mesId: floor.mesId,
        fromCache: false,
        opsCount: result.playableScript.ops.length,
        warnings: result.warnings,
        infos: result.infos,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      showStatus(`剧场导演失败：${detail}`, true);
      throw error;
    }
  }

  let floorButtons: StFloorButtonsHandle | null = null;
  if (options.autoAttachChat !== false) {
    floorButtons = attachStFloorButtons({
      doc,
      win,
      onPlayFloor: (mesId) => {
        void playFloor(mesId).catch(() => {
          // 错误已通过全屏状态条展示并引导打开设置，不抛未捕获异常
        });
      },
    });
  }

  const runtime: StExtensionRuntime = {
    root,
    frame,
    controller,
    cache,
    getSettings: () => ({ ...settings }),
    updateSettings(patch) {
      settings = writeStExtensionSettings(patch, win);
      controller.skin.setExtensionSettings(settings);
      controller.setMacros(resolveMacros());
      return { ...settings };
    },
    open,
    close,
    isOpen: () => !root.hidden,
    openSettings() {
      open();
      hideStatus();
      controller.setOverlay('settings');
    },
    playFloor,
    refreshFloorButtons: () => floorButtons?.refresh() ?? 0,
    dispose() {
      if (disposed) return;
      disposed = true;
      floorButtons?.detach();
      floorButtons = null;
      controller.dispose();
      frame.dispose();
      RUNTIME_BY_ROOT.delete(root);
      root.remove();
    },
  };

  RUNTIME_BY_ROOT.set(root, runtime);
  return runtime;
}

/**
 * 组合根挂载入口：创建（或复用）`#ark-story-player-root` 并完成零侵入酒馆运行时装配。
 */
export function mountStage(doc: Document = document, version = '0.0.0-dev'): HTMLElement {
  const existing = doc.getElementById(ARK_PLAYER_ROOT_ID);
  if (existing !== null) {
    return existing;
  }
  return createStExtensionRuntime({ doc, version }).root;
}
