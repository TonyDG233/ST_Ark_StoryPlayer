/**
 * SillyTavern 零侵入全屏浮层挂载与组合根（同时兼容原生 ST 扩展与酒馆助手同源 iframe 穿透）：
 * - 原生扩展模式：直接绑定 `window` / `document`；
 * - 酒馆助手 iframe 模式：自动穿透绑定宿主 `window.parent` / `window.parent.document`，
 *   将内嵌 `<style>` 注入宿主 `<head>`、全屏舞台挂载至宿主 `<body>`、楼层按钮监听宿主 `#chat .mes`；
 * - 幂等重载与卸载清理：在宿主窗口登记当前句柄，重载或 `pagehide` 卸载时自动销毁旧监听、旧浮层与旧样式。
 */

import {
  compileCachedFloorJsonl,
  detectExtensionBaseUrl,
  type EmbeddedRuntimeAssets,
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
  resolveHostEnvironment,
  type StFloorButtonsHandle,
  writeStExtensionSettings,
} from '../adapters/st-host';
import { ARK_PLAYER_ROOT_ID } from '../types/domain';
import { AssetLoader, type AssetResolver } from '../ui/asset-loader';
import { createStageFrame, type StageFrame } from '../ui/skin/frame';
import { createStoryPlayerController, type StoryPlayerController } from './player-controller';

export const ARK_PLAYER_STYLE_ID = 'ark-story-player-style';
export const ARK_HOST_RUNTIME_KEY = '__ARK_STORY_PLAYER_RUNTIME__';

export interface StExtensionRuntimeOptions {
  readonly doc?: Document;
  readonly win?: Window | null;
  /** 酒馆助手脚本所在 iframe 窗口（用于监听 `pagehide` 自动清理宿主节点）。 */
  readonly scriptWin?: Window | null;
  readonly version?: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly cache?: FloorDirectorCache;
  readonly localAssetOverride?: AssetResolver;
  readonly instant?: boolean;
  readonly autoAttachChat?: boolean;
  /** 单体包内嵌 CSS：自动注入目标宿主 `<head>` 并在 `dispose()` 时移除。 */
  readonly inlineCss?: string;
  /** 单体包内嵌压缩目录（零外部请求解压）。 */
  readonly embeddedAssets?: EmbeddedRuntimeAssets | null;
  /** 为 true 时先销毁宿主上已存在的旧运行实例，实现幂等热重载。 */
  readonly reinstall?: boolean;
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
  readonly inIframe: boolean;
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

function readHostRuntimeHandle(win: Window | null): StExtensionRuntime | null {
  if (win === null) return null;
  const holder = win as unknown as Record<string, unknown>;
  const handle = holder[ARK_HOST_RUNTIME_KEY];
  if (handle && typeof (handle as StExtensionRuntime).dispose === 'function') {
    return handle as StExtensionRuntime;
  }
  return null;
}

function writeHostRuntimeHandle(win: Window | null, runtime: StExtensionRuntime | null): void {
  if (win === null) return;
  const holder = win as unknown as Record<string, unknown>;
  if (runtime === null) {
    delete holder[ARK_HOST_RUNTIME_KEY];
  } else {
    holder[ARK_HOST_RUNTIME_KEY] = runtime;
  }
}

/** 供入口在模块顶层同步记录 `<script src>` 目录（供 `runtime-catalogs.json` 自动寻址）。 */
export function captureExtensionScriptBaseUrl(doc?: Document | null): string {
  if (capturedScriptBaseUrl === null) {
    capturedScriptBaseUrl = detectExtensionBaseUrl(doc);
  }
  return capturedScriptBaseUrl;
}

export function getMountedExtensionRuntime(doc?: Document): StExtensionRuntime | null {
  let targetDoc = doc;
  let targetWin: Window | null = doc?.defaultView ?? null;
  if (targetDoc === undefined) {
    try {
      const env = resolveHostEnvironment();
      targetDoc = env.hostDocument;
      targetWin = env.hostWindow;
    } catch {
      targetDoc = typeof document !== 'undefined' ? document : undefined;
      targetWin = typeof window !== 'undefined' ? window : null;
    }
  }
  const fromHandle = readHostRuntimeHandle(targetWin);
  if (fromHandle !== null) {
    return fromHandle;
  }
  if (targetDoc === undefined) {
    return null;
  }
  const root = targetDoc.getElementById(ARK_PLAYER_ROOT_ID);
  return root !== null ? (RUNTIME_BY_ROOT.get(root) ?? null) : null;
}

export function createStExtensionRuntime(
  options: StExtensionRuntimeOptions = {},
): StExtensionRuntime {
  const doc = options.doc ?? document;
  const win = options.win ?? doc.defaultView ?? null;
  const scriptWin = options.scriptWin ?? (typeof window !== 'undefined' ? window : win);
  const inIframe = Boolean(scriptWin && win && scriptWin !== win);
  const version = options.version ?? '0.0.0-dev';

  // 幂等重载：先清理旧句柄（可能由不同 iframe/旧版本挂载），再清理任何残留 DOM/样式
  const priorHandle = readHostRuntimeHandle(win);
  if (options.reinstall === true) {
    priorHandle?.dispose();
    const staleRoot = doc.getElementById(ARK_PLAYER_ROOT_ID);
    staleRoot?.remove();
    const staleStyle = doc.getElementById(ARK_PLAYER_STYLE_ID);
    staleStyle?.remove();
  } else {
    if (priorHandle !== null && doc.getElementById(ARK_PLAYER_ROOT_ID) === priorHandle.root) {
      return priorHandle;
    }
    const existingRoot = doc.getElementById(ARK_PLAYER_ROOT_ID);
    if (existingRoot !== null) {
      const existingRuntime = RUNTIME_BY_ROOT.get(existingRoot);
      if (existingRuntime !== undefined) {
        return existingRuntime;
      }
    }
  }

  // 单体包样式穿透注入宿主 <head>
  let injectedStyleEl: HTMLStyleElement | null = null;
  if (typeof options.inlineCss === 'string' && options.inlineCss.length > 0 && doc.head !== null) {
    const prevStyle = doc.getElementById(ARK_PLAYER_STYLE_ID);
    prevStyle?.remove();
    const styleEl = doc.createElement('style');
    styleEl.id = ARK_PLAYER_STYLE_ID;
    styleEl.textContent = options.inlineCss;
    doc.head.appendChild(styleEl);
    injectedStyleEl = styleEl;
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
  if (inIframe) {
    root.dataset.arkHostMode = 'iframe-penetrated';
  }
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
        ...(options.embeddedAssets === undefined ? {} : { embeddedAssets: options.embeddedAssets }),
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

  const onIframeUnload = (): void => {
    runtime.dispose();
  };
  if (inIframe && scriptWin !== null) {
    try {
      scriptWin.addEventListener('pagehide', onIframeUnload);
      scriptWin.addEventListener('beforeunload', onIframeUnload);
    } catch {
      // 忽略受限上下文事件绑定异常
    }
  }

  const runtime: StExtensionRuntime = {
    root,
    frame,
    controller,
    cache,
    inIframe,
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
      if (inIframe && scriptWin !== null) {
        try {
          scriptWin.removeEventListener('pagehide', onIframeUnload);
          scriptWin.removeEventListener('beforeunload', onIframeUnload);
        } catch {
          // 忽略解绑异常
        }
      }
      floorButtons?.detach();
      floorButtons = null;
      controller.dispose();
      frame.dispose();
      injectedStyleEl?.remove();
      injectedStyleEl = null;
      RUNTIME_BY_ROOT.delete(root);
      if (readHostRuntimeHandle(win) === runtime) {
        writeHostRuntimeHandle(win, null);
      }
      root.remove();
    },
  };

  RUNTIME_BY_ROOT.set(root, runtime);
  writeHostRuntimeHandle(win, runtime);
  return runtime;
}

/**
 * 酒馆助手 / 单体自包含包专用引导函数：
 * 自动穿透同源 iframe 绑定宿主窗口，先销毁旧实例再注入内嵌样式与压缩目录。
 */
export function bootstrapSelfContained(options: {
  readonly version: string;
  readonly inlineCss: string;
  readonly embeddedAssets: EmbeddedRuntimeAssets;
  readonly scriptWin?: Window | null;
  readonly scriptDoc?: Document | null;
}): StExtensionRuntime | null {
  try {
    const env = resolveHostEnvironment(options.scriptWin, options.scriptDoc);
    return createStExtensionRuntime({
      doc: env.hostDocument,
      win: env.hostWindow,
      scriptWin: env.scriptWindow,
      version: options.version,
      inlineCss: options.inlineCss,
      embeddedAssets: options.embeddedAssets,
      reinstall: true,
    });
  } catch {
    return null;
  }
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
