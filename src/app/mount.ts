/**
 * SillyTavern / 酒馆助手零侵入全屏浮层挂载与组合根（Spec v2 · Batch 1）：
 * - 原生扩展模式绑定自身 `window` / `document`；酒馆助手同源 iframe 模式自动穿透绑定宿主 `window.parent`；
 * - 全程结构化日志（`RuntimeLogger`）直通酒馆助手脚本日志，彻底消除空 `catch` 静默吞错；
 * - 新入口：`Ark播放器` 输入栏原生脚本按钮 + 仅最新 AI 楼层外部底栏高隔离快捷按钮（与 `ST_Ark_StatusBar` 零冲突）；
 * - 真实宿主事件防抖与四元组并发锁、IndexedDB v2（含 `directorScratchpad` 预留）、双模式聊天记录与防误触纵栏。
 */

import {
  type BrowserDirectorRunResult,
  compileCachedFloorJsonl,
  detectExtensionBaseUrl,
  type EmbeddedRuntimeAssets,
  type LoadedRuntimeCatalogs,
  loadRuntimeDirectorCatalogs,
  runBrowserDirectorFloor,
} from '../adapters/browser-director';
import { createCatalogAssetResolver } from '../adapters/catalog-asset-resolver';
import {
  type ChatSidecarStorage,
  cacheEntryToSidecarFloor,
  createChatSidecarStorage,
  uploadUserPortraitFile,
} from '../adapters/chat-sidecar-storage';
import {
  buildFloorCacheKey,
  createFloorDirectorCache,
  extractAnchorSnippetsFromJsonl,
  extractStableProseForCache,
  extractUsedAssetsSummary,
  type FloorDirectorCache,
  type FloorDirectorCacheEntry,
  hashFloorProse,
} from '../adapters/director-cache';
import {
  createRuntimeLogger,
  type RuntimeLogEntry,
  type RuntimeLogger,
} from '../adapters/runtime-logger';
import {
  applyPluginInPlaceUpdate,
  checkForPluginUpdate,
  type RemoteVersionManifest,
  reloadHostPage,
} from '../adapters/self-updater';
import {
  type ArkExtensionSettings,
  attachStLatestFloorButton,
  findLatestAiFloorId,
  getStContext,
  readStActiveWorldbookMeta,
  readStChatFloors,
  readStChatIdentity,
  readStExtensionSettings,
  readStFloorMessage,
  readStHostNames,
  readStUserPersona,
  registerTavernHelperScriptButton,
  resolveHostEnvironment,
  type StHostEventSubscription,
  type StLatestFloorButtonHandle,
  sendStHostChatMessage,
  showHostToast,
  subscribeStHostEvents,
  TAVERN_HELPER_MAIN_BUTTON_NAME,
  type TavernHelperButtonRegistration,
  writeStExtensionSettings,
} from '../adapters/st-host';
import {
  isCustomPortraitUrl,
  normalizeCustomPortraitUrl,
} from '../core/compile/annotation-normalize';
import { resolveWorldbookPortraitContext } from '../core/director/worldbook-matcher';
import { ARK_PLAYER_ROOT_ID } from '../types/domain';
import { AssetLoader, type AssetResolver } from '../ui/asset-loader';
import { createScreenWakeLock } from '../ui/screen-wake-lock';
import { createStageFrame, type StageFrame } from '../ui/skin/frame';
import type {
  SkinChatLogContext,
  SkinDiagnosticsSnapshot,
  SkinPortraitCharacterOption,
  SkinPortraitFormOption,
  SkinRenderedFloorItem,
  SkinTavernFloorMessage,
} from '../ui/skin/skin';
import { portraitLogicalId, resolvePortraitRenderPlan } from '../ui/stage-layout';
import { createStoryPlayerController, type StoryPlayerController } from './player-controller';

export const ARK_PLAYER_STYLE_ID = 'ark-story-player-style';
export const ARK_HOST_RUNTIME_KEY = '__ARK_STORY_PLAYER_RUNTIME__';

/** 判断视口是否处于移动端竖屏状态（窄屏且高大于宽，需要启用自动 90° 横屏全屏兜底）。 */
export function isMobilePortraitViewport(width: number, height: number): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > width &&
    width <= 1000
  );
}

/**
 * 判断当前是否属于移动端视口（用于区分 PC 与移动端全屏策略）：
 * - 竖屏窄屏（如 390×844）或手机横屏短边视口（长边 ≤ 1000 且短边 ≤ 600，如 844×390）；
 * - 或粗指针触屏设备（pointer: coarse）且长边 ≤ 1024；
 * - 标准 PC 浏览器窗口（如 1280×720 / 1440×900 / 1920×1080）返回 false，默认仅展开页面内全屏浮层。
 */
export function isMobileViewport(width: number, height: number, win?: Window | null): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  if (isMobilePortraitViewport(width, height)) {
    return true;
  }
  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);
  if (longEdge <= 1000 && shortEdge <= 600) {
    return true;
  }
  try {
    if (win?.matchMedia?.('(pointer: coarse)')?.matches === true && longEdge <= 1024) {
      return true;
    }
  } catch {
    // 忽略 matchMedia 异常
  }
  return false;
}

export interface StExtensionRuntimeOptions {
  readonly doc?: Document;
  readonly win?: Window | null;
  /** 酒馆助手脚本所在 iframe 窗口（用于监听 `pagehide` 与输出脚本日志）。 */
  readonly scriptWin?: Window | null;
  readonly version?: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly cache?: FloorDirectorCache;
  readonly sidecarStorage?: ChatSidecarStorage;
  readonly localAssetOverride?: AssetResolver;
  readonly instant?: boolean;
  readonly autoAttachChat?: boolean;
  /** 单体包内嵌 CSS：自动注入目标宿主 `<head>` 并在 `dispose()` 时移除。 */
  readonly inlineCss?: string;
  /** 单体包内嵌压缩目录（零外部请求解压）。 */
  readonly embeddedAssets?: EmbeddedRuntimeAssets | null;
  /** 为 true 时先销毁宿主上已存在的旧运行实例，实现幂等热重载。 */
  readonly reinstall?: boolean;
  /** 自动触发防抖时长（毫秒，默认 350ms）。 */
  readonly triggerDebounceMs?: number;
  /** 可选自定义回复发送桥（测试或非 ST 宿主覆盖默认 `#send_textarea` + `#send_but`）。 */
  readonly onSendReply?: (
    text: string,
  ) =>
    | { readonly ok: boolean; readonly reason?: string }
    | Promise<{ readonly ok: boolean; readonly reason?: string }>;
}

export interface PlayFloorOptions {
  readonly forceRedirect?: boolean;
  readonly openStage?: boolean;
  readonly source?:
    | 'manual'
    | 'script-button'
    | 'rail-jump'
    | 'auto_prefetch'
    | 'auto_play'
    | 'inline-reply';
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
  readonly sidecarStorage: ChatSidecarStorage;
  readonly logger: RuntimeLogger;
  readonly inIframe: boolean;
  getSettings(): ArkExtensionSettings;
  updateSettings(patch: Partial<ArkExtensionSettings>): ArkExtensionSettings;
  open(): void;
  close(): void;
  isOpen(): boolean;
  openSettings(tab?: 'playback' | 'portraits' | 'director' | 'data' | 'diagnostics'): void;
  playFloor(mesId: number, options?: PlayFloorOptions): Promise<PlayFloorResult>;
  playLatestFloor(): Promise<PlayFloorResult | null>;
  refreshFloorButtons(): number;
  refreshLatestFloorButton(): number | null;
  getActiveMesId(): number | null;
  getDiagnosticsSnapshot(): Promise<SkinDiagnosticsSnapshot>;
  getLogs(): readonly RuntimeLogEntry[];
  dispose(): void;
}

interface LastDirectorMetrics {
  readonly mesId: number;
  readonly mode: string;
  readonly model: string;
  readonly fromCache: boolean;
  readonly latencyMs: number;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly opsCount: number;
  readonly at: string;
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

function resolveHostIndexedDb(win: Window | null): IDBFactory | null {
  try {
    if (win !== null && typeof win.indexedDB !== 'undefined' && win.indexedDB !== null) {
      return win.indexedDB;
    }
  } catch {
    // 忽略跨域/受限窗口 indexedDB 读取异常
  }
  try {
    if (typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null) {
      return globalThis.indexedDB;
    }
  } catch {
    // 忽略受限环境异常
  }
  return null;
}

function parseMesIdArg(arg: unknown): number | null {
  if (typeof arg === 'number' && Number.isInteger(arg) && arg >= 0) {
    return arg;
  }
  if (typeof arg === 'string' && /^\d+$/u.test(arg.trim())) {
    return Number.parseInt(arg.trim(), 10);
  }
  return null;
}

export function createStExtensionRuntime(
  options: StExtensionRuntimeOptions = {},
): StExtensionRuntime {
  const doc = options.doc ?? document;
  const win = options.win ?? doc.defaultView ?? null;
  const scriptWin = options.scriptWin ?? (typeof window !== 'undefined' ? window : win);
  const inIframe = Boolean(scriptWin && win && scriptWin !== win);
  const version = options.version ?? '0.0.0-dev';
  const triggerDebounceMs = Math.max(0, options.triggerDebounceMs ?? 350);

  let settings = readStExtensionSettings(win);
  const logger = createRuntimeLogger({
    version,
    scriptWin,
    hostWin: win,
    debug: settings.debugLogs,
  });

  logger.info('boot', '开始初始化方舟剧情播放器', {
    mode: inIframe ? 'tavern-helper-iframe' : 'st-extension',
    reinstall: options.reinstall === true,
  });

  // 幂等重载：先清理旧句柄（可能由不同 iframe/旧版本挂载），再清理任何残留 DOM/样式
  const priorHandle = readHostRuntimeHandle(win);
  if (options.reinstall === true) {
    if (priorHandle !== null) {
      logger.info('boot', '检测到旧运行实例，执行幂等重载清理');
      priorHandle.dispose();
    }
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
    logger.debug('ui', '已向宿主 <head> 注入内嵌样式', { bytes: options.inlineCss.length });
  }

  const cache =
    options.cache ??
    createFloorDirectorCache({
      indexedDB: resolveHostIndexedDb(win),
    });
  const sidecarStorage =
    options.sidecarStorage ??
    createChatSidecarStorage({
      win,
      logger,
    });
  let loadedCatalogs: LoadedRuntimeCatalogs | null = null;
  let catalogsPromise: Promise<LoadedRuntimeCatalogs> | null = null;
  let activeCatalogResolver: AssetResolver | null = null;
  let disposed = false;
  let activeMesId: number | null = null;
  let activeChatIdentity: string | null = null;
  let activeCacheKey: string | null = null;
  let stagePlaySessionSeq = 0;
  let resumeBannerBeat: number | null = null;
  const hydratedChats = new Set<string>();
  const hydratingPromises = new Map<string, Promise<void>>();
  let isGenerating = false;
  let pendingInlineSend = false;
  let pendingInlineSendBaselineMesId: number | null = null;
  let autoTriggerTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDirectorMetrics: LastDirectorMetrics | null = null;
  let latestRemoteManifest: RemoteVersionManifest | null = null;
  let updateCheckInFlight = false;
  let updateApplyInFlight = false;
  let hasRunOpenAutoCheck = false;

  // 四元组并发防重入锁：同一楼层正在导演时复用同一个 Promise，绝不重复扣费
  const inFlightDirects = new Map<string, Promise<PlayFloorResult>>();
  const directingMesIds = new Set<number>();

  const dynamicResolver: AssetResolver = {
    resolve(logicalId, kind) {
      const trimmed = logicalId.trim();
      if (isCustomPortraitUrl(trimmed)) {
        return normalizeCustomPortraitUrl(trimmed);
      }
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

  const viewportEl = doc.createElement('div');
  viewportEl.className = 'ark-player-viewport';
  root.appendChild(viewportEl);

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
  const statusReplayBtn = doc.createElement('button');
  statusReplayBtn.type = 'button';
  statusReplayBtn.className = 'ark-sp-status-btn';
  statusReplayBtn.dataset.arkAction = 'resume-replay-from-start';
  statusReplayBtn.textContent = '从头重播';
  statusReplayBtn.hidden = true;
  const statusCloseBtn = doc.createElement('button');
  statusCloseBtn.type = 'button';
  statusCloseBtn.className = 'ark-sp-status-btn';
  statusCloseBtn.textContent = '关闭';
  statusBanner.append(statusText, statusReplayBtn, statusSettingsBtn, statusCloseBtn);
  viewportEl.appendChild(statusBanner);

  const frame = createStageFrame({ doc, container: viewportEl });
  const screenWakeLock = createScreenWakeLock({
    doc,
    win,
    container: root,
    onModeChange(mode, reason) {
      logger.debug('ui', '防息屏状态变更', { mode, reason });
    },
  });
  let userExitedFullscreen = false;
  let needsMobileFullscreenRecovery = false;
  let viewportSyncRaf: number | null = null;
  let viewportSyncTimer: ReturnType<typeof setTimeout> | null = null;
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
        : { nickname: hostNames.userName, user: hostNames.userName }),
      ...(hostNames.charName === undefined ? {} : { char: hostNames.charName }),
    };
  }

  function showStatus(
    message: string,
    showSettingsShortcut = false,
    showReplayShortcut = false,
  ): void {
    statusText.textContent = message;
    statusSettingsBtn.hidden = !showSettingsShortcut;
    statusReplayBtn.hidden = !showReplayShortcut;
    statusBanner.hidden = false;
  }

  function hideStatus(): void {
    resumeBannerBeat = null;
    statusReplayBtn.hidden = true;
    statusBanner.hidden = true;
  }

  async function ensureChatHydrated(chatIdentity: string): Promise<void> {
    const cleanId = chatIdentity.trim();
    if (!cleanId) return;
    if (!hydratedChats.has(cleanId)) {
      let inflight = hydratingPromises.get(cleanId);
      if (inflight === undefined) {
        inflight = (async () => {
          try {
            const res = await sidecarStorage.hydrateCache(cleanId, cache);
            // 仅在真实稳定聊天 ID 且水合未抛错时标记完成；早期启动过渡态（:active / standalone）允许后续重探
            if (
              !cleanId.endsWith(':active') &&
              cleanId !== 'standalone:default' &&
              (res.archive !== null ||
                sidecarStorage.getBackendStatus(cleanId).pointerFilename === null)
            ) {
              hydratedChats.add(cleanId);
            }
          } catch (err) {
            logger.warn('cache', '尝试从独立旁挂文件水合热缓存失败', {
              error: err instanceof Error ? err.message : String(err),
            });
          } finally {
            hydratingPromises.delete(cleanId);
          }
        })();
        hydratingPromises.set(cleanId, inflight);
      }
      await inflight;
    }
    const hydratedOverrides = sidecarStorage.getPortraitOverrides(cleanId);
    controller.skin.setPortraitOverrides(hydratedOverrides);
    controller.setCustomPortraitMeta({
      ...(hydratedOverrides.portraitAutoFrames
        ? { autoFrames: hydratedOverrides.portraitAutoFrames }
        : {}),
      ...(hydratedOverrides.portraitTransforms
        ? { transforms: hydratedOverrides.portraitTransforms }
        : {}),
      ...(hydratedOverrides.userCustomPortraitId
        ? { userPortraitId: hydratedOverrides.userCustomPortraitId }
        : {}),
    });
  }

  function readViewportSize(): { readonly width: number; readonly height: number } {
    const vv = win?.visualViewport;
    const width =
      vv && vv.width > 0
        ? vv.width
        : win && win.innerWidth > 0
          ? win.innerWidth
          : doc.documentElement?.clientWidth || root.clientWidth || 0;
    const height =
      vv && vv.height > 0
        ? vv.height
        : win && win.innerHeight > 0
          ? win.innerHeight
          : doc.documentElement?.clientHeight || root.clientHeight || 0;
    return { width, height };
  }

  function clearViewportBoxStyle(): void {
    root.style.removeProperty('left');
    root.style.removeProperty('top');
    root.style.removeProperty('--ark-vp-w');
    root.style.removeProperty('--ark-vp-h');
  }

  function clearScheduledViewportSync(): void {
    if (viewportSyncRaf !== null) {
      try {
        (win ?? globalThis).cancelAnimationFrame?.(viewportSyncRaf);
      } catch {
        // 忽略 rAF 取消异常
      }
      viewportSyncRaf = null;
    }
    if (viewportSyncTimer !== null) {
      clearTimeout(viewportSyncTimer);
      viewportSyncTimer = null;
    }
  }

  function syncFullscreenButtonUi(): void {
    if (disposed) return;
    const { width, height } = readViewportSize();
    const isMobile = isMobileViewport(width, height, win);
    const active = doc.fullscreenElement === root;
    const canRequestFs =
      typeof (root as { requestFullscreen?: unknown }).requestFullscreen === 'function';
    // PC 端常显全屏按钮；移动端在原生全屏内隐藏保持简洁，一旦因息屏/切后台掉出全屏则立即显示兜底恢复按钮
    const visible = !isMobile || (!active && canRequestFs);
    controller.skin.setFullscreenState(active, visible);
  }

  function syncOrientationLayout(): void {
    if (disposed) return;
    if (root.hidden) {
      root.removeAttribute('data-ark-force-landscape');
      root.removeAttribute('data-ark-mobile');
      clearViewportBoxStyle();
      return;
    }
    const { width, height } = readViewportSize();
    const vv = win?.visualViewport;
    // 非原生全屏时，按 visualViewport 真实可视矩形对齐位置与宽高，防止手机退全屏后导航栏/地址栏把浮层顶偏到一侧
    if (doc.fullscreenElement !== root && vv && vv.width > 0 && vv.height > 0) {
      root.style.left = `${Math.round(vv.offsetLeft)}px`;
      root.style.top = `${Math.round(vv.offsetTop)}px`;
      root.style.setProperty('--ark-vp-w', `${Math.round(vv.width)}px`);
      root.style.setProperty('--ark-vp-h', `${Math.round(vv.height)}px`);
    } else {
      clearViewportBoxStyle();
    }
    const isMobile = isMobileViewport(width, height, win);
    if (isMobile) {
      root.setAttribute('data-ark-mobile', 'true');
    } else {
      root.removeAttribute('data-ark-mobile');
    }
    const autoLandscape = controller.getPreferences().mobileAutoLandscape;
    const shouldForce = autoLandscape && isMobilePortraitViewport(width, height);
    if (shouldForce) {
      root.setAttribute('data-ark-force-landscape', 'true');
    } else {
      root.removeAttribute('data-ark-force-landscape');
    }
    syncFullscreenButtonUi();
    frame.fit();
  }

  /** 在全屏/亮屏/旋转切换后立即同步，并在动画落稳后（下一帧 + 250ms）复测排版，避免读到导航栏滑出中间态。 */
  function scheduleViewportSync(): void {
    syncOrientationLayout();
    if (disposed || root.hidden) return;
    clearScheduledViewportSync();
    const rafHost = win ?? globalThis;
    if (typeof rafHost.requestAnimationFrame === 'function') {
      viewportSyncRaf = rafHost.requestAnimationFrame(() => {
        viewportSyncRaf = null;
        if (!disposed && !root.hidden) {
          syncOrientationLayout();
        }
      });
    }
    viewportSyncTimer = setTimeout(() => {
      viewportSyncTimer = null;
      if (!disposed && !root.hidden) {
        syncOrientationLayout();
      }
    }, 250);
  }

  function toggleBrowserFullscreen(): void {
    if (disposed) return;
    try {
      if (doc.fullscreenElement === root) {
        userExitedFullscreen = true;
        needsMobileFullscreenRecovery = false;
        if (typeof doc.exitFullscreen === 'function') {
          void Promise.resolve(doc.exitFullscreen()).catch(() => {
            // 忽略退出全屏异常
          });
        }
      } else {
        userExitedFullscreen = false;
        needsMobileFullscreenRecovery = false;
        const reqFs = root.requestFullscreen as (() => Promise<void> | void) | undefined;
        if (typeof reqFs === 'function') {
          void Promise.resolve(reqFs.call(root)).catch(() => {
            // 浏览器策略拒绝全屏时静默回退页面内全屏
          });
        }
        const { width, height } = readViewportSize();
        if (
          isMobileViewport(width, height, win) &&
          controller.getPreferences().mobileAutoLandscape
        ) {
          tryLockLandscapeOrientation();
        }
      }
    } catch {
      // 忽略全屏 API 不可用
    }
    scheduleViewportSync();
  }

  function tryLockLandscapeOrientation(): void {
    try {
      const orientation = (
        win?.screen as
          | (Screen & {
              orientation?: {
                lock?: (mode: string) => Promise<void>;
                unlock?: () => void;
              };
            })
          | undefined
      )?.orientation;
      if (typeof orientation?.lock === 'function') {
        void Promise.resolve(orientation.lock('landscape')).catch(() => {
          // iOS Safari / 桌面浏览器不支持方向锁定时静默回退 CSS 90° 横屏兜底
        });
      }
    } catch {
      // 忽略方向锁不支持
    }
  }

  function tryEnterMobileNativeLandscape(): void {
    const { width, height } = readViewportSize();
    // 仅移动端自动静默尝试浏览器全屏 + 方向锁；PC 端默认只展开页面内全屏浮层，由顶栏图标按钮按需切换浏览器全屏
    if (!isMobileViewport(width, height, win) || !controller.getPreferences().mobileAutoLandscape) {
      return;
    }
    try {
      const reqFs = root.requestFullscreen as (() => Promise<void> | void) | undefined;
      if (typeof reqFs === 'function' && doc.fullscreenElement !== root) {
        void Promise.resolve(reqFs.call(root)).catch(() => {
          // 移动端或非手势场景被浏览器拒绝时静默回退 CSS 90° 横屏兜底
        });
      }
    } catch {
      // 忽略全屏 API 不支持
    }
    tryLockLandscapeOrientation();
  }

  function releaseNativeFullscreenAndOrientation(): void {
    try {
      const orientation = (
        win?.screen as (Screen & { orientation?: { unlock?: () => void } }) | undefined
      )?.orientation;
      if (typeof orientation?.unlock === 'function') {
        orientation.unlock();
      }
    } catch {
      // 忽略解锁失败
    }
    try {
      if (doc.fullscreenElement === root && typeof doc.exitFullscreen === 'function') {
        void Promise.resolve(doc.exitFullscreen()).catch(() => {
          // 忽略退出全屏异常
        });
      }
    } catch {
      // 忽略退出全屏异常
    }
  }

  function triggerBrowserDownload(filename: string, content: string): void {
    try {
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = doc.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      doc.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // 忽略释放异常
        }
      }, 1500);
    } catch {
      // 受限环境忽略自动下载异常
    }
  }

  async function triggerCheckUpdates(force: boolean): Promise<void> {
    if (disposed || updateCheckInFlight || updateApplyInFlight) {
      return;
    }
    updateCheckInFlight = true;
    if (force) {
      controller.skin.setUpdateState({
        status: 'checking',
        currentVersion: version,
        message: '正在检查新版本…',
      });
    }
    try {
      const res = await checkForPluginUpdate({
        currentVersion: version,
        force,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      if (disposed) return;
      if (!res.ok) {
        if (force) {
          controller.skin.setUpdateState({
            status: 'error',
            currentVersion: version,
            message: res.error,
          });
        }
        return;
      }
      latestRemoteManifest = res.remote;
      if (res.hasUpdate) {
        controller.skin.setUpdateState({
          status: 'available',
          currentVersion: version,
          latestVersion: res.remote.version,
          message: `发现新版本 v${res.remote.version}`,
          changelog: res.remote.changelog,
          ...(res.remote.releaseUrl === undefined ? {} : { releaseUrl: res.remote.releaseUrl }),
        });
        logger.info('boot', '检测到可用插件更新', {
          currentVersion: version,
          latestVersion: res.remote.version,
          fromCache: res.fromCache,
        });
      } else if (force) {
        controller.skin.setUpdateState({
          status: 'up-to-date',
          currentVersion: version,
          latestVersion: res.remote.version,
          message: `当前已是最新版本（v${version}）`,
        });
      } else {
        controller.skin.setUpdateState({
          status: 'idle',
          currentVersion: version,
        });
      }
    } finally {
      updateCheckInFlight = false;
    }
  }

  async function triggerApplyUpdate(): Promise<void> {
    if (disposed || updateApplyInFlight || latestRemoteManifest === null) {
      return;
    }
    updateApplyInFlight = true;
    const remote = latestRemoteManifest;
    controller.skin.setUpdateState({
      status: 'updating',
      currentVersion: version,
      latestVersion: remote.version,
      message: '正在准备原地更新…',
    });
    try {
      const res = await applyPluginInPlaceUpdate({
        inIframe,
        remote,
        hostWin: win,
        scriptWin,
        scriptBaseUrl: options.baseUrl ?? capturedScriptBaseUrl,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        onProgress: (label) => {
          if (disposed) return;
          controller.skin.setUpdateState({
            status: 'updating',
            currentVersion: version,
            latestVersion: remote.version,
            message: label,
          });
        },
      });
      if (disposed) return;
      if (res.ok) {
        controller.skin.setUpdateState({
          status: 'updating',
          currentVersion: version,
          latestVersion: res.updatedVersion,
          message: `已安装 v${res.updatedVersion}，正在刷新页面…`,
        });
        logger.info('boot', '一键原地更新成功，准备刷新宿主页面', {
          mode: res.mode,
          updatedVersion: res.updatedVersion,
        });
        setTimeout(() => {
          reloadHostPage(win, scriptWin);
        }, 450);
        return;
      }
      if (res.fallbackDownload !== undefined) {
        triggerBrowserDownload(res.fallbackDownload.filename, res.fallbackDownload.content);
      }
      controller.skin.setUpdateState({
        status: 'error',
        currentVersion: version,
        latestVersion: remote.version,
        message: res.error,
        ...(res.releaseUrl === undefined ? {} : { releaseUrl: res.releaseUrl }),
      });
      logger.warn('boot', '一键原地更新未完成', { error: res.error });
    } finally {
      updateApplyInFlight = false;
    }
  }

  function open(): void {
    if (disposed) return;
    userExitedFullscreen = false;
    needsMobileFullscreenRecovery = false;
    root.hidden = false;
    controller.skin.setVisible(true);
    controller.renderer.getAudio().unlock();
    void screenWakeLock.acquire();
    tryEnterMobileNativeLandscape();
    scheduleViewportSync();
    if (
      settings.autoCheckUpdates &&
      version !== '0.0.0-dev' &&
      options.fetchImpl === undefined &&
      !hasRunOpenAutoCheck &&
      !updateCheckInFlight
    ) {
      hasRunOpenAutoCheck = true;
      void triggerCheckUpdates(false);
    }
  }

  function close(): void {
    if (disposed) return;
    clearScheduledViewportSync();
    userExitedFullscreen = false;
    needsMobileFullscreenRecovery = false;
    screenWakeLock.release();
    stagePlaySessionSeq += 1;
    pendingInlineSend = false;
    pendingInlineSendBaselineMesId = null;
    lastSyncedBeatProgressKey = null;
    controller.skin.setComposerBusy(false);
    hideStatus();
    controller.setAuto(false);
    controller.setOverlay('none');
    controller.skin.setStandby(null);
    controller.renderer.cancelPendingWaits();
    controller.renderer.getAudio().stopBgm(0);
    controller.renderer.getAudio().stopSfx(undefined, 0);
    // 退出剧场后停止后台 60fps 粒子画布、相机震动 RAF 与覆盖文本打字机，并裁剪图片解码缓存释放显存
    controller.renderer.getEffects().clearAll();
    controller.renderer.getCamera().reset();
    controller.renderer.getOverlayText().clearAll();
    assetLoader.trimCache(16);
    controller.skin.setVisible(false);
    root.removeAttribute('data-ark-force-landscape');
    clearViewportBoxStyle();
    root.hidden = true;
    releaseNativeFullscreenAndOrientation();
    // 退出剧场时立即冲刷防抖队列，确保当前楼层断点与立绘锁定落盘不丢失
    void sidecarStorage.flush(activeChatIdentity ?? undefined);
  }

  function syncInlineComposerAvailability(): void {
    if (disposed) return;
    const latestAiId = findLatestAiFloorId({ win, doc });
    const hasHostBridge =
      options.onSendReply !== undefined ||
      (doc.querySelector('#send_textarea') !== null && doc.querySelector('#send_but') !== null);
    const enabled =
      activeMesId !== null && latestAiId !== null && activeMesId === latestAiId && hasHostBridge;
    controller.skin.setInlineComposerEnabled(enabled);
  }

  function tryResumeAfterInlineSend(reason: string, hintedMesId?: number | null): boolean {
    if (disposed || !pendingInlineSend || root.hidden) {
      return false;
    }
    const targetId = hintedMesId ?? findLatestAiFloorId({ win, doc });
    if (targetId === null) {
      return false;
    }
    if (pendingInlineSendBaselineMesId !== null && targetId <= pendingInlineSendBaselineMesId) {
      return false;
    }
    const floor = readStFloorMessage(targetId, { win, doc });
    if (floor === null || floor.isUser || floor.isSystem) {
      return false;
    }
    pendingInlineSend = false;
    pendingInlineSendBaselineMesId = null;
    controller.skin.setComposerBusy(false);
    showStatus('回复已送达，正在导演下一幕…', false);
    logger.info('event', '剧场内发送后收到新 AI 回复，无缝衔接下一幕', {
      reason,
      mesId: floor.mesId,
    });
    void playFloor(floor.mesId, { openStage: true, source: 'inline-reply' }).catch(() => {
      // 错误已通过状态栏与日志呈现
    });
    return true;
  }

  function matchCachedEntryForFloor(
    floor: {
      readonly chatIdentity: string;
      readonly mesId: number;
      readonly swipeId: number;
      readonly contentHash: string;
      readonly text: string;
    },
    sameFloorCandidates: readonly FloorDirectorCacheEntry[],
  ): {
    readonly entry: FloorDirectorCacheEntry | null;
    readonly matchedBy: 'exact' | 'prose' | 'anchor' | null;
  } {
    const exactKey = buildFloorCacheKey({
      chatIdentity: floor.chatIdentity,
      mesId: floor.mesId,
      swipeId: floor.swipeId,
      contentHash: floor.contentHash,
    });
    for (const candidate of sameFloorCandidates) {
      if (candidate.key === exactKey) {
        return { entry: candidate, matchedBy: 'exact' };
      }
    }
    const stableProse = extractStableProseForCache(floor.text);
    const currentProseHash = hashFloorProse(floor.text);
    for (const candidate of sameFloorCandidates) {
      if (candidate.proseHash !== undefined && candidate.proseHash === currentProseHash) {
        return { entry: candidate, matchedBy: 'prose' };
      }
    }
    const compactRaw = floor.text
      .replace(/[*_`~]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
    const compactProse = stableProse
      .replace(/[*_`~]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
    const matchTarget = compactProse.length > 0 ? compactProse : compactRaw;
    if (matchTarget.length > 0) {
      for (const candidate of sameFloorCandidates) {
        const excerpt = (candidate.usedAssetsSummary?.lastLineExcerpt ?? '')
          .replace(/…+$/u, '')
          .replace(/[*_`~]/gu, '')
          .replace(/^[「『“"'‘]+|[」』”"'’]+$/gu, '')
          .replace(/\s+/gu, ' ')
          .trim();
        if (
          excerpt.length >= 6 &&
          (matchTarget.includes(excerpt) || compactRaw.includes(excerpt))
        ) {
          return { entry: candidate, matchedBy: 'anchor' };
        }
        const anchors = extractAnchorSnippetsFromJsonl(candidate.jsonl);
        if (
          anchors.some((snippet) => matchTarget.includes(snippet) || compactRaw.includes(snippet))
        ) {
          return { entry: candidate, matchedBy: 'anchor' };
        }
      }
    }
    return { entry: null, matchedBy: null };
  }

  async function buildChatLogContext(): Promise<SkinChatLogContext> {
    const chatIdentity = readStChatIdentity(win);
    await ensureChatHydrated(chatIdentity);
    const floors = readStChatFloors({ win, doc });
    const cachedEntries = await cache.listByChat(chatIdentity);

    // 与 findCachedFloorEntry 使用同一套严格命中判定，避免 LOG 显示「已渲染 · 跳转」但点开触发重导
    const entriesByMesId = new Map<number, FloorDirectorCacheEntry[]>();
    for (const entry of cachedEntries) {
      const bucket = entriesByMesId.get(entry.mesId);
      if (bucket === undefined) {
        entriesByMesId.set(entry.mesId, [entry]);
      } else {
        bucket.push(entry);
      }
    }
    const floorByMesId = new Map(floors.map((f) => [f.mesId, f]));
    const matchedEntryByMesId = new Map<number, FloorDirectorCacheEntry>();

    const tavernMessages: SkinTavernFloorMessage[] = floors.map((floor) => {
      const candidates = (entriesByMesId.get(floor.mesId) ?? []).filter(
        (item) => item.swipeId === floor.swipeId,
      );
      const matched = matchCachedEntryForFloor(floor, candidates).entry;
      if (matched !== null) {
        matchedEntryByMesId.set(floor.mesId, matched);
      }
      return {
        mesId: floor.mesId,
        swipeId: floor.swipeId,
        isUser: floor.isUser,
        isSystem: floor.isSystem,
        speaker: floor.speakerName || (floor.isUser ? '博士' : '角色'),
        text: floor.text,
        cached: matched !== null,
        current: activeMesId === floor.mesId,
      };
    });

    const renderedFloorMap = new Map<number, SkinRenderedFloorItem>();
    for (const [mesId, entry] of matchedEntryByMesId.entries()) {
      const liveFloor = floorByMesId.get(mesId);
      const speaker = liveFloor?.speakerName || entry.usedAssetsSummary?.lastSpeaker || '角色';
      const rawPreview =
        liveFloor?.text.replace(/\s+/gu, ' ').trim() ||
        entry.usedAssetsSummary?.lastLineExcerpt ||
        `第 #${mesId} 楼`;
      renderedFloorMap.set(mesId, {
        mesId,
        swipeId: liveFloor?.swipeId ?? entry.swipeId,
        speaker,
        preview: rawPreview.length > 26 ? `${rawPreview.slice(0, 26)}…` : rawPreview,
        current: activeMesId === mesId,
        cached: true,
      });
    }
    // 兜底保留已删除或未在当前 DOM/chat 中枚举到的离线缓存楼层
    for (const [mesId, entries] of entriesByMesId.entries()) {
      if (renderedFloorMap.has(mesId) || floorByMesId.has(mesId)) continue;
      const entry = entries[0];
      if (entry === undefined) continue;
      const speaker = entry.usedAssetsSummary?.lastSpeaker || '角色';
      const rawPreview = entry.usedAssetsSummary?.lastLineExcerpt || `第 #${mesId} 楼`;
      renderedFloorMap.set(mesId, {
        mesId,
        swipeId: entry.swipeId,
        speaker,
        preview: rawPreview.length > 26 ? `${rawPreview.slice(0, 26)}…` : rawPreview,
        current: activeMesId === mesId,
        cached: true,
      });
    }
    // 侧栏同时列出尚未渲染的历史 AI 楼层（含被 SillyTavern `/hide` 或记忆插件标为 `is_system: true` 的隐藏剧情楼）
    for (const floor of floors) {
      if (renderedFloorMap.has(floor.mesId)) continue;
      if (floor.isUser || floor.text.trim().length === 0) continue;
      const rawPreview = floor.text.replace(/\s+/gu, ' ').trim() || `第 #${floor.mesId} 楼`;
      renderedFloorMap.set(floor.mesId, {
        mesId: floor.mesId,
        swipeId: floor.swipeId,
        speaker: floor.speakerName || '角色',
        preview: rawPreview.length > 26 ? `${rawPreview.slice(0, 26)}…` : rawPreview,
        current: activeMesId === floor.mesId,
        cached: false,
      });
    }
    const renderedFloors = [...renderedFloorMap.values()].sort((a, b) => a.mesId - b.mesId);

    return {
      activeMesId,
      tavernMessages,
      renderedFloors,
    };
  }

  async function syncChatLogContextToSkin(): Promise<void> {
    if (disposed) return;
    try {
      const ctx = await buildChatLogContext();
      controller.skin.setChatLogContext(ctx);
    } catch (error) {
      logger.warn('ui', '刷新双模式聊天记录上下文失败', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function findCachedFloorEntry(floor: {
    readonly chatIdentity: string;
    readonly mesId: number;
    readonly swipeId: number;
    readonly contentHash: string;
    readonly text: string;
  }): Promise<{
    readonly entry: FloorDirectorCacheEntry | null;
    readonly matchedBy: 'exact' | 'prose' | 'anchor' | null;
  }> {
    await ensureChatHydrated(floor.chatIdentity);
    const exactKey = buildFloorCacheKey({
      chatIdentity: floor.chatIdentity,
      mesId: floor.mesId,
      swipeId: floor.swipeId,
      contentHash: floor.contentHash,
    });
    const exactHit = await cache.get(exactKey);
    if (exactHit !== null) {
      return { entry: exactHit, matchedBy: 'exact' };
    }
    const sameFloorCandidates = (await cache.listByChat(floor.chatIdentity)).filter(
      (item) => item.mesId === floor.mesId && item.swipeId === floor.swipeId,
    );
    return matchCachedEntryForFloor(floor, sameFloorCandidates);
  }

  async function syncLatestFloorCacheVisualState(): Promise<void> {
    if (disposed || latestFloorButton === null) return;
    const mesId = latestFloorButton.getAttachedMesId();
    if (mesId === null) return;
    if (directingMesIds.has(mesId)) {
      latestFloorButton.setFloorState(mesId, 'directing');
      return;
    }
    const floor = readStFloorMessage(mesId, { win, doc });
    if (floor === null) {
      latestFloorButton.setFloorState(mesId, 'idle');
      return;
    }
    const { entry: hit } = await findCachedFloorEntry(floor);
    if (!disposed) {
      latestFloorButton.setFloorState(mesId, hit !== null ? 'cached' : 'idle');
    }
  }

  async function getDiagnosticsSnapshot(): Promise<SkinDiagnosticsSnapshot> {
    const ctx = getStContext(win);
    const chatIdentity = readStChatIdentity(win);
    const floors = readStChatFloors({ win, doc });
    const aiFloors = floors.filter((f) => !f.isUser && !f.isSystem);
    const totalCached = await cache.count();
    const chatCached = (await cache.listByChat(chatIdentity)).length;
    const attachedMesId = latestFloorButton?.getAttachedMesId() ?? null;

    const environment = [
      {
        label: '版本与形态',
        value: `v${version} · ${inIframe ? '酒馆助手 iframe 穿透' : 'ST 原生扩展'}`,
      },
      { label: '宿主上下文', value: ctx !== null ? 'SillyTavern 已就绪' : '独立/降级模式' },
      { label: '聊天标识', value: chatIdentity },
      {
        label: '楼层与快捷入口',
        value: `AI 楼层 ${aiFloors.length} 条 · 底栏挂载=${attachedMesId === null ? '无' : `#${attachedMesId}`}`,
      },
      {
        label: '输入栏脚本按钮',
        value: scriptButtonReg?.registered
          ? `${TAVERN_HELPER_MAIN_BUTTON_NAME} 已绑定`
          : '未检测到酒馆助手按钮 API',
      },
      {
        label: '事件通道',
        value: `${eventSub?.mode ?? 'none'} (${eventSub?.subscribedEvents.length ?? 0} 项)`,
      },
      {
        label: '缓存后端',
        value: `${cache.backend} · 本聊 ${chatCached} 条 / 总计 ${totalCached} 条`,
      },
      {
        label: '旁挂硬盘持久化',
        value: (() => {
          const st = sidecarStorage.getBackendStatus(chatIdentity);
          return st.available
            ? `tavern-files (COW) · ${st.pointerFilename ?? '未落盘'}`
            : `indexeddb-only (降级${st.lastError ? `: ${st.lastError}` : ''})`;
        })(),
      },
    ];

    const catalogs =
      loadedCatalogs !== null
        ? [
            { label: '目录来源', value: loadedCatalogs.source },
            {
              label: '角色实体 / 立绘包',
              value: `${loadedCatalogs.bundle.stats.mappedEntities} / ${loadedCatalogs.bundle.stats.characterPacks}`,
            },
            {
              label: '背景 / 语义已标',
              value: `${loadedCatalogs.bundle.stats.sceneBackgrounds} / ${loadedCatalogs.bundle.stats.semanticTaggedBackgrounds}`,
            },
            {
              label: 'BGM / 表情已标包',
              value: `${loadedCatalogs.bundle.stats.bgmTracks} / ${loadedCatalogs.bundle.stats.faceTaggedPacks}`,
            },
          ]
        : [
            {
              label: '运行时目录',
              value: options.embeddedAssets ? '内置压缩包（首次播放解压）' : '按需加载中',
            },
          ];

    const director =
      lastDirectorMetrics !== null
        ? [
            {
              label: '最近楼层',
              value: `#${lastDirectorMetrics.mesId} · ${lastDirectorMetrics.fromCache ? '命中缓存' : '实时导演'}`,
            },
            {
              label: '模型与索引',
              value: `${lastDirectorMetrics.model} (${lastDirectorMetrics.mode})`,
            },
            {
              label: '耗时 / 节拍',
              value: `${lastDirectorMetrics.latencyMs}ms · ${lastDirectorMetrics.opsCount} ops`,
            },
            {
              label: 'KV Cache 命中',
              value:
                lastDirectorMetrics.promptTokens > 0
                  ? `${lastDirectorMetrics.cacheHitTokens}/${lastDirectorMetrics.promptTokens} (${Math.round((lastDirectorMetrics.cacheHitTokens / lastDirectorMetrics.promptTokens) * 100)}%)`
                  : '缓存直出 (0 tok)',
            },
          ]
        : [{ label: '触发模式', value: `${settings.triggerMode} · 尚未执行导演` }];

    const entries = logger.getEntries();
    const logs = entries.map((item) => ({
      ts: item.ts,
      level: item.level,
      stage: item.stage,
      text:
        item.meta === undefined
          ? item.message
          : `${item.message} (${Object.entries(item.meta)
              .map(([k, v]) => `${k}=${String(v)}`)
              .join(', ')})`,
    }));

    const headerLines = [
      ...environment.map((m) => `${m.label}: ${m.value}`),
      ...catalogs.map((m) => `${m.label}: ${m.value}`),
      ...director.map((m) => `${m.label}: ${m.value}`),
    ];

    const traces = logger.getDirectorTraces().map((tr) => ({
      mesId: tr.mesId,
      ts: tr.ts,
      model: tr.model,
      mode: tr.mode,
      modelTurns: tr.modelTurns,
      toolCallCount: tr.toolCallCount,
      latencyMs: tr.latencyMs,
      promptTokens: tr.promptTokens,
      cacheHitTokens: tr.cacheHitTokens,
      repaired: tr.repaired,
      toolSummary: tr.steps
        .filter((s) => s.kind === 'tool_call')
        .map((s) => `${s.toolName ?? '?'}(${s.ok ? `hits=${s.hits ?? 0}` : 'err'})`),
      userPromptPreview: tr.userPromptPreview,
      finalJsonlPreview: tr.finalJsonlPreview,
    }));

    return {
      environment,
      catalogs,
      assetCoverage: loadedCatalogs?.coverageStats ?? null,
      director,
      logs,
      traces,
      reportText: logger.formatReport(headerLines),
    };
  }

  const seenRenderWarnings = new Set<string>();
  let lastSyncedBeatProgressKey: string | null = null;

  const controller = createStoryPlayerController({
    doc,
    container: frame.element,
    assetLoader,
    instant: options.instant ?? false,
    macros: resolveMacros(),
    extensionSettings: settings,
    onStateChange: (snapshot) => {
      for (const w of snapshot.warnings) {
        if (!seenRenderWarnings.has(w)) {
          seenRenderWarnings.add(w);
          logger.warn('ui', w);
        }
      }
      if (
        resumeBannerBeat !== null &&
        snapshot.phase === 'waiting_input' &&
        snapshot.dialogueIndex !== resumeBannerBeat
      ) {
        hideStatus();
      }
      if (activeChatIdentity !== null && activeMesId !== null && !snapshot.streaming) {
        let nextBeat: number | null = null;
        if (snapshot.phase === 'waiting_input' && snapshot.dialogueIndex >= 0) {
          nextBeat = snapshot.dialogueIndex;
        } else if (snapshot.phase === 'ended') {
          nextBeat = 0;
        }
        if (nextBeat !== null) {
          const progressKey = `${activeChatIdentity}:${activeMesId}:${activeCacheKey ?? ''}:${nextBeat}`;
          if (progressKey !== lastSyncedBeatProgressKey) {
            lastSyncedBeatProgressKey = progressKey;
            sidecarStorage.updateFloorBeatIndex(
              activeChatIdentity,
              activeMesId,
              nextBeat,
              cache,
              activeCacheKey ?? undefined,
            );
          }
        }
      }
    },
    portraitOverrides: sidecarStorage.getPortraitOverrides(readStChatIdentity(win)),
    onPortraitOverridesChange: async (nextOverrides) => {
      controller.setCustomPortraitMeta({
        ...(nextOverrides.portraitAutoFrames
          ? { autoFrames: nextOverrides.portraitAutoFrames }
          : {}),
        ...(nextOverrides.portraitTransforms
          ? { transforms: nextOverrides.portraitTransforms }
          : {}),
        ...(nextOverrides.userCustomPortraitId
          ? { userPortraitId: nextOverrides.userCustomPortraitId }
          : {}),
      });
      const chatId = readStChatIdentity(win);
      await sidecarStorage.updatePortraitOverrides(chatId, nextOverrides, { immediate: true });
      logger.info('host', '已更新本聊立绘锁定配置', {
        chatIdentity: chatId,
        hasUserCustom: Boolean(nextOverrides.userCustomPortraitId),
        lockCount: Object.keys(nextOverrides.characterLocks).length,
      });
    },
    onReplay: async () => {
      if (activeMesId === null) {
        return false;
      }
      const floor = readStFloorMessage(activeMesId, { win, doc });
      const chatId = floor?.chatIdentity ?? activeChatIdentity ?? readStChatIdentity(win);
      await ensureChatHydrated(chatId);
      const cached =
        floor !== null
          ? (await findCachedFloorEntry(floor)).entry
          : activeCacheKey !== null
            ? await cache.get(activeCacheKey)
            : null;
      if (cached === null) {
        return false;
      }
      const catalogs = await ensureCatalogs();
      const portraitOverrides = sidecarStorage.getPortraitOverrides(chatId);
      const hostNames = readStHostNames(win);
      const playerNames = [
        '{{user}}',
        ...(hostNames.userName ? [hostNames.userName] : []),
        ...(!settings.bindUserMacro ? ['博士'] : []),
      ];
      const compiled = compileCachedFloorJsonl({
        jsonl: cached.jsonl,
        catalogs,
        previousStage: cached.startSnapshot ?? null,
        playerNames,
        ...(portraitOverrides.userCustomPortraitId
          ? { userCustomPortraitId: portraitOverrides.userCustomPortraitId }
          : {}),
        characterLocks: portraitOverrides.characterLocks,
      });
      sidecarStorage.updateFloorBeatIndex(
        chatId,
        activeMesId,
        0,
        cache,
        activeCacheKey ?? undefined,
      );
      lastSyncedBeatProgressKey = null;
      seenRenderWarnings.clear();
      hideStatus();
      await controller.load(compiled.playableScript, { startImmediately: true });
      return true;
    },
    onLoadPortraitCatalog: async () => {
      const catalogs = await ensureCatalogs();
      return buildPortraitCatalogOptions(catalogs);
    },
    onUploadUserPortraitFile: (file, uploadOpts) =>
      uploadUserPortraitFile(file, {
        win,
        ...(uploadOpts?.removeSolidBg ? { removeSolidBg: true } : {}),
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      }),
    onExportSidecarArchive: async () => {
      const chatId = readStChatIdentity(win);
      return sidecarStorage.exportArchiveJson(chatId, cache);
    },
    onImportSidecarArchive: async (rawJson) => {
      const chatId = readStChatIdentity(win);
      const res = await sidecarStorage.importArchiveJson(rawJson, cache, chatId);
      hydratedChats.add(chatId);
      const importedOverrides = res.archive.portraitOverrides;
      controller.skin.setPortraitOverrides(importedOverrides);
      controller.setCustomPortraitMeta({
        ...(importedOverrides.portraitAutoFrames
          ? { autoFrames: importedOverrides.portraitAutoFrames }
          : {}),
        ...(importedOverrides.portraitTransforms
          ? { transforms: importedOverrides.portraitTransforms }
          : {}),
        ...(importedOverrides.userCustomPortraitId
          ? { userPortraitId: importedOverrides.userCustomPortraitId }
          : {}),
      });
      await syncLatestFloorCacheVisualState();
      await syncChatLogContextToSkin();
      logger.info('cache', '已手动导入本聊独立归档 JSON', {
        chatIdentity: chatId,
        hydratedCount: res.hydratedCount,
      });
      return { hydratedCount: res.hydratedCount };
    },
    onExtensionSettingsChange: (next) => {
      settings = writeStExtensionSettings(next, win);
      logger.setDebug(settings.debugLogs);
      controller.setMacros(resolveMacros());
      logger.info('host', '扩展设置已更新', {
        triggerMode: settings.triggerMode,
        indexMode: settings.indexMode,
        showBootToast: settings.showBootToast,
        debugLogs: settings.debugLogs,
      });
    },
    onClearDirectorCache: async () => {
      const cleared = await cache.clearAll();
      logger.info('cache', '已清空全部导演缓存', { cleared });
      await syncLatestFloorCacheVisualState();
      await syncChatLogContextToSkin();
      return cleared;
    },
    onGetDiagnostics: getDiagnosticsSnapshot,
    onRefreshFloorButton: () => {
      const mesId = latestFloorButton?.refresh() ?? null;
      void syncLatestFloorCacheVisualState();
      return mesId;
    },
    onJumpToRenderedFloor: (mesId) => {
      logger.info('ui', '用户经纵栏确认跨楼跳转', { targetMesId: mesId });
      void playFloor(mesId, { openStage: true, source: 'rail-jump' }).catch(() => {
        // 错误已通过状态栏与日志呈现
      });
    },
    onRedirectActiveFloor: () => {
      if (activeMesId === null) return;
      logger.info('director', '用户触发重新导演当前楼层', { mesId: activeMesId });
      void playFloor(activeMesId, {
        forceRedirect: true,
        openStage: true,
        source: 'manual',
      }).catch(() => {
        // 错误已通过状态栏与日志呈现
      });
    },
    onCheckUpdates: () => {
      void triggerCheckUpdates(true);
    },
    onApplyUpdate: () => {
      void triggerApplyUpdate();
    },
    onOverlayChange: (mode) => {
      if (mode === 'history') {
        void syncChatLogContextToSkin();
      } else if (mode === 'settings') {
        controller.skin.refreshDiagnostics();
      }
    },
    onPreferencesChange: () => {
      syncOrientationLayout();
    },
    onToggleFullscreen: () => toggleBrowserFullscreen(),
    onExit: () => close(),
    onSendReply: async (replyText) => {
      const trimmed = replyText.trim();
      if (trimmed.length === 0) return;
      const sendRes =
        options.onSendReply !== undefined
          ? await options.onSendReply(trimmed)
          : sendStHostChatMessage(trimmed, { doc, win, logger });
      if (!sendRes.ok) {
        logger.warn('host', '剧场内发送回复失败', { reason: sendRes.reason ?? 'unknown' });
        showStatus(`发送失败：${sendRes.reason ?? '未找到酒馆发送入口'}`, false);
        return;
      }
      pendingInlineSend = true;
      pendingInlineSendBaselineMesId = findLatestAiFloorId({ win, doc }) ?? activeMesId;
      controller.skin.setComposerBusy(true, '等待回复中…');
      showStatus('已发送指令，等待回复中…', false);
    },
  });

  // 默认整体隐藏（与 tests/smoke.test.ts 初始不可见契约保持 100% 一致）
  controller.skin.setVisible(false);

  statusSettingsBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    hideStatus();
    openSettings('director');
  });
  statusReplayBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    hideStatus();
    if (activeChatIdentity !== null && activeMesId !== null) {
      sidecarStorage.updateFloorBeatIndex(
        activeChatIdentity,
        activeMesId,
        0,
        cache,
        activeCacheKey ?? undefined,
      );
    }
    void controller.replay();
  });
  statusCloseBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
  });

  controller.skin.setUpdateState({
    status: 'idle',
    currentVersion: version,
  });

  function openSettings(
    tab: 'playback' | 'portraits' | 'director' | 'data' | 'diagnostics' = 'playback',
  ): void {
    open();
    hideStatus();
    controller.setOverlay('settings');
    root
      .querySelector<HTMLButtonElement>(`.ark-sp-set-tab[data-ark-settings-tab="${tab}"]`)
      ?.click();
  }

  function buildPortraitCatalogOptions(
    loaded: LoadedRuntimeCatalogs,
  ): readonly SkinPortraitCharacterOption[] {
    const out: SkinPortraitCharacterOption[] = [];
    for (const entity of loaded.bundle.entities) {
      const nonDupPacks = entity.packs.filter(
        (pack) =>
          pack.visualDuplicateOf === undefined &&
          !(pack.specialTags?.includes('april_fools') ?? false),
      );
      const effectivePacks = nonDupPacks.length > 0 ? nonDupPacks : entity.packs;
      const forms: SkinPortraitFormOption[] = effectivePacks.map((pack) => {
        const plan = resolvePortraitRenderPlan(
          pack.packId,
          undefined,
          loaded.portraitLayouts.portraits,
        );
        const previewLogicalId =
          plan !== null
            ? portraitLogicalId(
                plan.packId,
                plan.mode === 'face-patch' ? plan.baseSprite : plan.sprite,
              )
            : (() => {
                const defaultSprite =
                  loaded.bundle.defaultSprites[pack.packId] ??
                  loaded.portraitLayouts.portraits[pack.packId]?.sprites[0]?.name;
                return defaultSprite !== undefined ? `${pack.packId}/${defaultSprite}` : null;
              })();
        const previewUrl =
          previewLogicalId !== null ? dynamicResolver.resolve(previewLogicalId, 'portrait') : null;
        return {
          packId: pack.packId,
          label: pack.stateLabel || '常规',
          previewUrl,
        };
      });
      if (forms.length === 0) continue;
      out.push({
        entityId: entity.entityId,
        name: entity.name,
        aliases: entity.aliases,
        forms,
      });
    }
    return out;
  }

  async function ensureCatalogs(): Promise<LoadedRuntimeCatalogs> {
    if (loadedCatalogs !== null) {
      return loadedCatalogs;
    }
    if (catalogsPromise === null) {
      const startedAt = Date.now();
      const baseUrl = options.baseUrl ?? capturedScriptBaseUrl ?? detectExtensionBaseUrl(doc);
      catalogsPromise = loadRuntimeDirectorCatalogs({
        baseUrl,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        ...(options.embeddedAssets === undefined ? {} : { embeddedAssets: options.embeddedAssets }),
      })
        .then((loaded) => {
          loadedCatalogs = loaded;
          controller.setPortraitLayouts(loaded.portraitLayouts.portraits);
          activeCatalogResolver = createCatalogAssetResolver({
            backgrounds: loaded.backgrounds,
            bgm: loaded.bgms,
            sfx: loaded.sfx,
            portraitLayouts: loaded.portraitLayouts,
            allowPrtsTemplateFallback: true,
          });
          controller.skin.setPortraitCatalog(buildPortraitCatalogOptions(loaded));
          logger.info('catalog', '运行时导演目录加载完成', {
            source: loaded.source,
            ms: Date.now() - startedAt,
            entities: loaded.bundle.stats.mappedEntities,
            packs: loaded.bundle.stats.characterPacks,
            bgs: loaded.bundle.stats.sceneBackgrounds,
            bgSemantics: loaded.bundle.stats.semanticTaggedBackgrounds,
            bgms: loaded.bundle.stats.bgmTracks,
            sfx: loaded.bundle.stats.sfxTracks,
          });
          return loaded;
        })
        .catch((err) => {
          catalogsPromise = null;
          logger.error('catalog', '运行时导演目录加载失败', {
            error: err instanceof Error ? err.message : String(err),
          });
          throw err;
        });
    }
    return catalogsPromise;
  }

  async function executeFloorDirect(
    mesId: number,
    playOptions: PlayFloorOptions,
  ): Promise<PlayFloorResult> {
    const openStage = playOptions.openStage !== false;
    const forceRedirect = playOptions.forceRedirect === true;
    const source = playOptions.source ?? 'manual';
    let myPlaySessionId: number | null = null;
    if (openStage) {
      stagePlaySessionSeq += 1;
      myPlaySessionId = stagePlaySessionSeq;
    }
    const stillOwnsStage = (): boolean =>
      openStage && !disposed && myPlaySessionId === stagePlaySessionSeq;

    const floor = readStFloorMessage(mesId, { win, doc });
    if (floor === null) {
      logger.warn('director', '未找到可播放正文', { mesId, source });
      if (stillOwnsStage()) {
        open();
        showStatus(`未找到第 ${mesId} 楼的可播放正文`, false);
      }
      throw new Error(`未找到第 ${mesId} 楼的可播放正文`);
    }

    if (stillOwnsStage()) {
      open();
      controller.skin.setStandby(null);
      controller.setMacros(resolveMacros());
      showStatus('正在加载运行时导演目录…', false);
    }

    // 首次访问本聊时先尝试从独立旁挂文件水合 IndexedDB 热缓存并同步立绘锁定
    await ensureChatHydrated(floor.chatIdentity);
    const portraitOverrides = sidecarStorage.getPortraitOverrides(floor.chatIdentity);

    const cacheKey = buildFloorCacheKey({
      chatIdentity: floor.chatIdentity,
      mesId: floor.mesId,
      swipeId: floor.swipeId,
      contentHash: floor.contentHash,
    });

    // 四元组并发防重入锁：后台预导演进行中时复用同一 Promise
    const existingFlight = !forceRedirect ? inFlightDirects.get(cacheKey) : undefined;
    if (existingFlight !== undefined) {
      logger.info('director', '命中进行中的同楼层并发任务，复用结果', { mesId, source });
      if (stillOwnsStage()) {
        showStatus(`正在等待第 #${mesId} 楼导演完成…`, false);
      }
      const res = await existingFlight;
      if (stillOwnsStage()) {
        const catalogs = await ensureCatalogs();
        const { entry: cached } = await findCachedFloorEntry(floor);
        if (cached !== null && stillOwnsStage()) {
          const hostNames = readStHostNames(win);
          const playerNames = [
            '{{user}}',
            ...(hostNames.userName ? [hostNames.userName] : []),
            ...(!settings.bindUserMacro ? ['博士'] : []),
          ];
          const compiled = compileCachedFloorJsonl({
            jsonl: cached.jsonl,
            catalogs,
            previousStage: cached.startSnapshot ?? null,
            playerNames,
            ...(portraitOverrides.userCustomPortraitId
              ? { userCustomPortraitId: portraitOverrides.userCustomPortraitId }
              : {}),
            characterLocks: portraitOverrides.characterLocks,
          });
          activeMesId = floor.mesId;
          activeChatIdentity = floor.chatIdentity;
          activeCacheKey = cached.key;
          lastSyncedBeatProgressKey = null;
          seenRenderWarnings.clear();
          hideStatus();
          syncInlineComposerAvailability();
          await controller.load(compiled.playableScript, { startImmediately: true });
          await syncChatLogContextToSkin();
        }
      }
      return res;
    }

    const work = (async (): Promise<PlayFloorResult> => {
      const startedAt = Date.now();
      directingMesIds.add(floor.mesId);
      latestFloorButton?.setFloorState(floor.mesId, 'directing');
      try {
        const catalogs = await ensureCatalogs();
        const lookup = forceRedirect
          ? { entry: null, matchedBy: null }
          : await findCachedFloorEntry(floor);
        const cached = lookup.entry;
        const previousStage =
          cached?.startSnapshot !== undefined
            ? cached.startSnapshot
            : await cache.findPreviousSnapshot(floor.chatIdentity, floor.mesId);

        if (cached !== null) {
          const hostNames = readStHostNames(win);
          const playerNames = [
            '{{user}}',
            ...(hostNames.userName ? [hostNames.userName] : []),
            ...(!settings.bindUserMacro ? ['博士'] : []),
          ];
          const compiled = compileCachedFloorJsonl({
            jsonl: cached.jsonl,
            catalogs,
            previousStage,
            playerNames,
            ...(portraitOverrides.userCustomPortraitId
              ? { userCustomPortraitId: portraitOverrides.userCustomPortraitId }
              : {}),
            characterLocks: portraitOverrides.characterLocks,
          });
          const sidecarFloor = sidecarStorage.getCachedArchive(floor.chatIdentity)?.floors[
            String(floor.mesId)
          ];
          const savedBeatIndex = Math.max(
            0,
            cached.lastBeatIndex ?? sidecarFloor?.lastBeatIndex ?? 0,
          );
          lastDirectorMetrics = {
            mesId: floor.mesId,
            mode: cached.mode,
            model: settings.model,
            fromCache: true,
            latencyMs: Date.now() - startedAt,
            promptTokens: 0,
            cacheHitTokens: 0,
            opsCount: compiled.playableScript.ops.length,
            at: new Date().toISOString(),
          };
          logger.info(
            'cache',
            lookup.matchedBy === 'exact'
              ? '命中楼层导演缓存'
              : '命中同楼正文指纹缓存（忽略非正文标签/空白变动）',
            {
              mesId: floor.mesId,
              swipeId: floor.swipeId,
              matchedBy: lookup.matchedBy,
              ops: compiled.playableScript.ops.length,
              resumeBeat: savedBeatIndex,
              source,
            },
          );
          if (stillOwnsStage()) {
            activeMesId = floor.mesId;
            activeChatIdentity = floor.chatIdentity;
            activeCacheKey = cached.key;
            lastSyncedBeatProgressKey = null;
            seenRenderWarnings.clear();
            hideStatus();
            syncInlineComposerAvailability();
            await controller.load(compiled.playableScript, {
              startImmediately: true,
              ...(savedBeatIndex > 0 ? { startBeatIndex: savedBeatIndex } : {}),
            });
            const landedSnap = controller.getSnapshot();
            if (savedBeatIndex > 0 && landedSnap.dialogueIndex > 0) {
              resumeBannerBeat = landedSnap.dialogueIndex;
              showStatus(
                `已恢复上次阅读位置（第 ${landedSnap.dialogueIndex + 1} / ${landedSnap.totalDialogues} 拍）`,
                false,
                true,
              );
            }
            await syncChatLogContextToSkin();
          }
          return {
            mesId: floor.mesId,
            fromCache: true,
            opsCount: compiled.playableScript.ops.length,
            warnings: compiled.warnings,
            infos: compiled.infos,
          };
        }

        if (stillOwnsStage()) {
          if (activeMesId !== null && activeMesId !== floor.mesId) {
            controller.renderer.getAudio().stopSfx(undefined, 0);
          }
          showStatus(
            `正在调度 AI 导演（#${floor.mesId} · ${settings.indexMode} · ${settings.model}）…`,
            false,
          );
        }
        logger.info('director', '开始调用 AI 导演', {
          mesId: floor.mesId,
          swipeId: floor.swipeId,
          chars: floor.text.length,
          mode: settings.indexMode,
          model: settings.model,
          forceRedirect,
          source,
        });

        const allPriorCached = (await cache.listByChat(floor.chatIdentity)).filter(
          (entry) => entry.mesId < floor.mesId,
        );
        const latestPrior = allPriorCached[allPriorCached.length - 1] ?? null;
        const recentTwo = allPriorCached.slice(-2);
        const recentAssets =
          recentTwo.length > 0
            ? {
                backgrounds: [
                  ...new Set(recentTwo.flatMap((e) => e.usedAssetsSummary?.backgrounds ?? [])),
                ],
                portraitPacks: [
                  ...new Set(recentTwo.flatMap((e) => e.usedAssetsSummary?.portraitPacks ?? [])),
                ],
                ...(latestPrior?.usedAssetsSummary?.lastSpeaker === undefined
                  ? {}
                  : { lastSpeaker: latestPrior.usedAssetsSummary.lastSpeaker }),
                ...(latestPrior?.usedAssetsSummary?.lastLineExcerpt === undefined
                  ? {}
                  : { lastLineExcerpt: latestPrior.usedAssetsSummary.lastLineExcerpt }),
              }
            : null;
        const prevScratchpad = latestPrior?.directorScratchpad ?? null;
        const recentFloors = readStChatFloors({ win, doc }).map((f) => ({
          mesId: f.mesId,
          isUser: f.isUser,
          speaker: f.speakerName || (f.isUser ? '博士' : '角色'),
          text: f.text,
        }));

        const hostNames = readStHostNames(win);
        const userPersona = readStUserPersona(win);
        const worldbookContext =
          settings.worldbookPortraitMode !== 'off' && catalogs.worldbookPortraitMap !== null
            ? resolveWorldbookPortraitContext({
                map: catalogs.worldbookPortraitMap,
                activeEntries: await readStActiveWorldbookMeta(win),
                mode: settings.worldbookPortraitMode,
              })
            : null;
        if (worldbookContext !== null && worldbookContext.matchedForms.length > 0) {
          logger.debug('director', '已从激活世界书解析多形态立绘参考（仅元数据，零正文）', {
            mode: worldbookContext.mode,
            matched: worldbookContext.matchedForms.length,
            locks: Object.keys(worldbookContext.locks).length,
            multiForm: worldbookContext.multiFormEntities.length,
            guardedSkips: worldbookContext.guardedSkips,
          });
        }
        const playerNames = [
          '{{user}}',
          ...(hostNames.userName ? [hostNames.userName] : []),
          ...(!settings.bindUserMacro ? ['博士'] : []),
        ];
        const useStreamingPlayback = settings.streamingPlayback !== false && openStage;
        let streamLoaded = false;
        const result: BrowserDirectorRunResult = await runBrowserDirectorFloor({
          prose: floor.text,
          catalogs,
          settings,
          previousStage,
          recentAssets,
          directorScratchpad: prevScratchpad,
          recentFloors,
          currentMesId: floor.mesId,
          variables: floor.variables,
          playerNames,
          ...(portraitOverrides.userCustomPortraitId
            ? { userCustomPortraitId: portraitOverrides.userCustomPortraitId }
            : {}),
          characterLocks: portraitOverrides.characterLocks,
          ...(worldbookContext ? { worldbookContext } : {}),
          ...(userPersona.length > 0 ? { userPersona } : {}),
          logger,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          onStageProgress: (ev) => {
            if (!stillOwnsStage()) return;
            if (!streamLoaded) {
              showStatus(ev.message, false);
            } else if (ev.stage === 'stage2_batch_start' || ev.stage === 'stage2_batch_done') {
              const snap = controller.getSnapshot();
              if (snap.phase !== 'waiting_stream' && snap.streaming) {
                controller.skin.setStreamStatus(ev.message, false);
              }
            }
          },
          ...(useStreamingPlayback
            ? {
                onBatchCompiled: async (batchEv) => {
                  if (!stillOwnsStage()) return;
                  const nextStatusLabel = batchEv.isFinal
                    ? batchEv.partial
                      ? `部分完成（至 L${String(batchEv.endLine).padStart(3, '0')}），可继续观看或重导`
                      : null
                    : batchEv.allLinesCovered
                      ? '正在校验收尾…'
                      : '正在继续编排后续演出…';
                  if (!streamLoaded) {
                    if (batchEv.failed || batchEv.newOps.length === 0) {
                      return;
                    }
                    streamLoaded = true;
                    activeMesId = floor.mesId;
                    activeChatIdentity = floor.chatIdentity;
                    activeCacheKey = cacheKey;
                    lastSyncedBeatProgressKey = null;
                    seenRenderWarnings.clear();
                    hideStatus();
                    syncInlineComposerAvailability();
                    await controller.load(
                      {
                        irVersion: 1,
                        source: 'annotations',
                        ops: [...batchEv.seedOps, ...batchEv.newOps],
                      },
                      {
                        startImmediately: true,
                        streaming: !batchEv.isFinal,
                        allLinesCovered: batchEv.allLinesCovered === true,
                        streamStatusLabel: nextStatusLabel,
                      },
                    );
                    return;
                  }
                  await controller.appendOps(batchEv.newOps, {
                    isFinal: batchEv.isFinal,
                    allLinesCovered: batchEv.allLinesCovered === true,
                    batchIndex: batchEv.batchIndex,
                    totalBatches: batchEv.totalBatches,
                    partial: batchEv.partial,
                    statusLabel: nextStatusLabel,
                  });
                },
              }
            : {}),
        });

        if (!streamLoaded && result.script.ops.length === 0) {
          const reason = result.truncated
            ? '输出触及长度上限且未能解析出有效节拍'
            : result.partial
              ? '输出格式校验未通过，未能解析出有效节拍'
              : '模型未返回任何有效演出节拍';
          throw new Error(`${reason}，请点击「重新生成」重试`);
        }

        const nowIso = new Date().toISOString();
        const usedAssetsSummary = extractUsedAssetsSummary(
          result.playableScript,
          result.nextStageSnapshot,
        );
        const nextScratchpad = result.scratchpadNote ?? prevScratchpad;
        const liveBeatIndex =
          streamLoaded && activeMesId === floor.mesId
            ? Math.max(0, controller.getSnapshot().dialogueIndex)
            : 0;
        const newCacheEntry = {
          schemaVersion: 2 as const,
          key: cacheKey,
          chatIdentity: floor.chatIdentity,
          mesId: floor.mesId,
          swipeId: floor.swipeId,
          contentHash: floor.contentHash,
          proseHash: hashFloorProse(floor.text),
          mode: result.mode,
          jsonl: result.jsonl,
          startSnapshot: previousStage,
          endSnapshot: result.nextStageSnapshot,
          nextStageSnapshot: result.nextStageSnapshot,
          usedAssetsSummary,
          directorScratchpad: nextScratchpad,
          lastBeatIndex: liveBeatIndex,
          warnings: result.warnings,
          infos: result.infos,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastAccessedAt: nowIso,
        };

        // 边界 3 & 边界 4：流式期间零 COW 上传；仅全楼完整完成（!result.partial）时落热缓存并统一执行 1 次 COW 落盘。
        // 若中途失败/中止（partial === true），严禁覆盖此前已存在的完整存档或污染硬盘旁挂真源。
        if (!result.partial) {
          await cache.put(newCacheEntry, floor.chatIdentity);
          void sidecarStorage
            .upsertFloor(floor.chatIdentity, cacheEntryToSidecarFloor(newCacheEntry), {
              immediate: true,
            })
            .catch(() => {
              // 降级保留在 IndexedDB 热缓存
            });
        } else {
          logger.warn('director', '楼层导演中途部分完成，已保留当前可播批次且不覆盖完整旁挂档', {
            mesId: floor.mesId,
            completedLineRange: result.completedLineRange ?? 'unknown',
            ops: result.playableScript.ops.length,
          });
        }

        lastDirectorMetrics = {
          mesId: floor.mesId,
          mode: result.mode,
          model: result.model,
          fromCache: false,
          latencyMs: result.latencyMs,
          promptTokens: result.usage.promptTokens,
          cacheHitTokens: result.usage.cacheHitTokens,
          opsCount: result.playableScript.ops.length,
          at: nowIso,
        };
        logger.info('director', 'AI 导演调度完成并写入缓存', {
          mesId: floor.mesId,
          turns: result.modelTurns,
          tools: result.toolCallCount,
          ops: result.playableScript.ops.length,
          ms: result.latencyMs,
          promptTokens: result.usage.promptTokens,
          cacheHitTokens: result.usage.cacheHitTokens,
          repaired: result.repaired,
          partial: result.partial,
          streamed: streamLoaded,
        });

        if (stillOwnsStage()) {
          activeMesId = floor.mesId;
          activeChatIdentity = floor.chatIdentity;
          activeCacheKey = cacheKey;
          if (!streamLoaded) {
            lastSyncedBeatProgressKey = null;
            seenRenderWarnings.clear();
          }
          hideStatus();
          syncInlineComposerAvailability();
          if (!streamLoaded) {
            await controller.load(result.playableScript, {
              startImmediately: true,
              ...(result.partial
                ? {
                    streamStatusLabel: `部分完成（${result.completedLineRange ?? '前序批次'}），可继续观看或重导`,
                  }
                : {}),
            });
          } else if (controller.getSnapshot().streaming) {
            await controller.appendOps([], {
              isFinal: true,
              partial: result.partial,
              statusLabel: result.partial
                ? `部分完成（${result.completedLineRange ?? '前序批次'}），可继续观看或重导`
                : null,
            });
          }
          await syncChatLogContextToSkin();
        } else if (!disposed) {
          await syncChatLogContextToSkin();
        }
        return {
          mesId: floor.mesId,
          fromCache: false,
          opsCount: result.playableScript.ops.length,
          warnings: result.warnings,
          infos: result.infos,
        };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        logger.error('director', '楼层导演调度失败', {
          mesId: floor.mesId,
          source,
          error: detail,
        });
        if (openStage) {
          showStatus(`剧场导演失败：${detail}`, true);
          if (stillOwnsStage()) {
            const compactDetail = detail.length > 68 ? `${detail.slice(0, 68)}…` : detail;
            controller.skin.setStandby({
              label: `第 #${floor.mesId} 楼生成失败：${compactDetail}`,
              primaryLabel: '重新生成',
              showRedirect: false,
              onPrimary: () => {
                void playFloor(floor.mesId, {
                  forceRedirect: true,
                  openStage: true,
                  source: 'manual',
                }).catch(() => {
                  // 错误已通过状态条与日志呈现
                });
              },
            });
          }
        }
        throw error;
      } finally {
        directingMesIds.delete(floor.mesId);
        inFlightDirects.delete(cacheKey);
        await syncLatestFloorCacheVisualState();
      }
    })();

    inFlightDirects.set(cacheKey, work);
    return work;
  }

  async function playFloor(
    mesId: number,
    playOptions: PlayFloorOptions = {},
  ): Promise<PlayFloorResult> {
    return executeFloorDirect(mesId, playOptions);
  }

  async function openStandbyForLatestFloor(): Promise<void> {
    if (disposed) return;
    stagePlaySessionSeq += 1;
    const mySession = stagePlaySessionSeq;
    open();
    hideStatus();
    controller.setAuto(false);
    controller.setOverlay('none');
    controller.renderer.cancelPendingWaits();
    controller.renderer.getAudio().stopBgm(0);
    controller.renderer.getAudio().stopSfx(undefined, 0);
    controller.renderer.reset();
    controller.skin.setCaptionVisible(false);
    controller.skin.setDecision(null);
    controller.skin.setEnded(false);

    const latestId = findLatestAiFloorId({ win, doc });
    if (latestId === null) {
      controller.skin.setStandby({
        label: '当前聊天尚无 AI 楼层',
        primaryLabel: '配置模型',
        showRedirect: false,
        onPrimary: () => openSettings('director'),
      });
      await syncChatLogContextToSkin();
      return;
    }

    const floor = readStFloorMessage(latestId, { win, doc });
    if (floor !== null) {
      await ensureChatHydrated(floor.chatIdentity);
    }
    if (disposed || mySession !== stagePlaySessionSeq) {
      return;
    }
    const cachedLookup = floor !== null ? await findCachedFloorEntry(floor) : { entry: null };
    if (disposed || mySession !== stagePlaySessionSeq) {
      return;
    }
    const hasCached = cachedLookup.entry !== null;
    controller.skin.setStandby({
      label: hasCached ? `第 #${latestId} 楼已缓存 · 等待播放` : `第 #${latestId} 楼待渲染`,
      primaryLabel: hasCached ? '继续播放' : '开始渲染',
      showRedirect: hasCached,
      onPrimary: () => {
        void playFloor(latestId, { openStage: true, source: 'script-button' }).catch(() => {
          // 错误已通过状态条与日志呈现
        });
      },
      onRedirect: () => {
        void playFloor(latestId, {
          forceRedirect: true,
          openStage: true,
          source: 'manual',
        }).catch(() => {
          // 错误已通过状态条与日志呈现
        });
      },
    });
    await syncChatLogContextToSkin();
  }

  async function playLatestFloor(): Promise<PlayFloorResult | null> {
    const latestId = findLatestAiFloorId({ win, doc });
    if (latestId === null) {
      logger.info('ui', '当前聊天尚无 AI 楼层，打开设置/诊断面板');
      openSettings('diagnostics');
      return null;
    }
    return playFloor(latestId, { openStage: true, source: 'script-button' });
  }

  function clearAutoTriggerTimer(): void {
    if (autoTriggerTimer !== null) {
      clearTimeout(autoTriggerTimer);
      autoTriggerTimer = null;
    }
  }

  function scheduleAutoTriggerCheck(reason: string, hintedMesId?: number | null): void {
    clearAutoTriggerTimer();
    if (disposed || settings.triggerMode === 'manual') {
      return;
    }
    autoTriggerTimer = setTimeout(() => {
      autoTriggerTimer = null;
      if (disposed || isGenerating || settings.triggerMode === 'manual') {
        return;
      }
      const targetId = hintedMesId ?? findLatestAiFloorId({ win, doc });
      if (targetId === null) {
        return;
      }
      const floor = readStFloorMessage(targetId, { win, doc });
      if (floor === null || floor.isUser || floor.isSystem) {
        return;
      }
      const openStage = settings.triggerMode === 'auto_play';
      logger.info('event', '触发自动导演调度', {
        reason,
        triggerMode: settings.triggerMode,
        mesId: floor.mesId,
      });
      void playFloor(floor.mesId, {
        openStage,
        source: settings.triggerMode,
      }).catch(() => {
        // 错误已记录日志，避免自动触发产生未捕获异常
      });
    }, triggerDebounceMs);
  }

  let latestFloorButton: StLatestFloorButtonHandle | null = null;
  let eventSub: StHostEventSubscription | null = null;
  let scriptButtonReg: TavernHelperButtonRegistration | null = null;

  if (options.autoAttachChat !== false) {
    latestFloorButton = attachStLatestFloorButton({
      doc,
      win,
      logger,
      onPlayFloor: (mesId) => {
        void playFloor(mesId, { openStage: true, source: 'manual' }).catch(() => {
          // 错误已通过全屏状态条与日志呈现
        });
      },
      onRedirectFloor: (mesId) => {
        void playFloor(mesId, {
          forceRedirect: true,
          openStage: true,
          source: 'manual',
        }).catch(() => {
          // 错误已通过全屏状态条与日志呈现
        });
      },
    });
    const bootChatId = readStChatIdentity(win);
    void ensureChatHydrated(bootChatId).then(() => {
      void syncLatestFloorCacheVisualState();
    });

    scriptButtonReg = registerTavernHelperScriptButton({
      name: TAVERN_HELPER_MAIN_BUTTON_NAME,
      scriptWin,
      hostWin: win,
      logger,
      onClick: () => {
        logger.info('ui', '点击酒馆助手脚本按钮（进入黑屏待渲染态）', {
          button: TAVERN_HELPER_MAIN_BUTTON_NAME,
        });
        void openStandbyForLatestFloor().catch(() => {
          // 忽略异常
        });
      },
    });

    eventSub = subscribeStHostEvents({
      win,
      scriptWin,
      logger,
      handlers: {
        onChatChanged: () => {
          void sidecarStorage.flush(activeChatIdentity ?? undefined);
          isGenerating = false;
          pendingInlineSend = false;
          pendingInlineSendBaselineMesId = null;
          controller.skin.setComposerBusy(false);
          clearAutoTriggerTimer();
          activeMesId = null;
          activeChatIdentity = null;
          activeCacheKey = null;
          syncInlineComposerAvailability();
          const nextChatId = readStChatIdentity(win);
          logger.info('event', '检测到聊天切换', { chatIdentity: nextChatId });
          latestFloorButton?.refresh();
          void ensureChatHydrated(nextChatId).then(() => {
            void syncLatestFloorCacheVisualState();
            void syncChatLogContextToSkin();
          });
        },
        onGenerationStarted: () => {
          isGenerating = true;
          clearAutoTriggerTimer();
          if (pendingInlineSend && !root.hidden) {
            showStatus('等待回复中…', false);
          }
          logger.debug('event', '宿主开始生成回复');
        },
        onGenerationStopped: () => {
          isGenerating = false;
          if (pendingInlineSend) {
            pendingInlineSend = false;
            pendingInlineSendBaselineMesId = null;
            controller.skin.setComposerBusy(false);
            hideStatus();
          }
          clearAutoTriggerTimer();
          logger.info('event', '用户中止生成，跳过自动导演');
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
        },
        onGenerationEnded: (arg) => {
          isGenerating = false;
          const mesId = parseMesIdArg(arg);
          logger.debug('event', '宿主生成结束', { mesId: mesId ?? 'latest' });
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
          syncInlineComposerAvailability();
          if (!tryResumeAfterInlineSend('GENERATION_ENDED', mesId)) {
            scheduleAutoTriggerCheck('GENERATION_ENDED', mesId);
          }
        },
        onMessageReceived: (arg) => {
          const mesId = parseMesIdArg(arg);
          logger.debug('event', '收到新消息事件', { mesId: mesId ?? 'latest' });
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
          syncInlineComposerAvailability();
          if (!isGenerating && !tryResumeAfterInlineSend('MESSAGE_RECEIVED', mesId)) {
            scheduleAutoTriggerCheck('MESSAGE_RECEIVED', mesId);
          }
        },
        onCharacterMessageRendered: (arg) => {
          const mesId = parseMesIdArg(arg);
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
          syncInlineComposerAvailability();
          if (!isGenerating && !tryResumeAfterInlineSend('CHARACTER_MESSAGE_RENDERED', mesId)) {
            scheduleAutoTriggerCheck('CHARACTER_MESSAGE_RENDERED', mesId);
          }
        },
        onMoreMessagesLoaded: () => {
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
        },
        onMessageSwiped: (arg) => {
          const mesId = parseMesIdArg(arg);
          logger.debug('event', '楼层 Swipe 切换', { mesId: mesId ?? 'unknown' });
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
          void syncChatLogContextToSkin();
        },
        onMessageEdited: (arg) => {
          const mesId = parseMesIdArg(arg);
          logger.debug('event', '楼层消息已编辑', { mesId: mesId ?? 'unknown' });
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
          void syncChatLogContextToSkin();
        },
        onMessageUpdated: (arg) => {
          const mesId = parseMesIdArg(arg);
          logger.debug('event', '楼层消息已更新', { mesId: mesId ?? 'unknown' });
          latestFloorButton?.refresh();
          void syncLatestFloorCacheVisualState();
        },
        onMessageDeleted: (arg) => {
          const deletedId = parseMesIdArg(arg);
          const chatIdentity = readStChatIdentity(win);
          if (deletedId !== null) {
            void sidecarStorage.deleteFloorsFromMesId(chatIdentity, deletedId);
            void cache.deleteFromMesId(chatIdentity, deletedId).then((removed) => {
              logger.info('cache', '楼层删除已清理后续失效缓存', {
                deletedMesId: deletedId,
                removed,
              });
              void syncLatestFloorCacheVisualState();
              void syncChatLogContextToSkin();
            });
          }
          latestFloorButton?.refresh();
        },
      },
    });
  }

  const onViewportLayoutChange = (): void => {
    syncOrientationLayout();
  };
  const onOrientationChange = (): void => {
    scheduleViewportSync();
  };
  const onFullscreenChange = (): void => {
    if (!disposed && !root.hidden) {
      if (doc.fullscreenElement === root) {
        userExitedFullscreen = false;
        needsMobileFullscreenRecovery = false;
      } else {
        const { width, height } = readViewportSize();
        if (
          isMobileViewport(width, height, win) &&
          controller.getPreferences().mobileAutoLandscape &&
          !userExitedFullscreen
        ) {
          needsMobileFullscreenRecovery = true;
        }
      }
    }
    scheduleViewportSync();
  };
  const onVisibilityChange = (): void => {
    if (disposed || root.hidden) return;
    if (doc.visibilityState === 'visible') {
      void screenWakeLock.acquire();
      const { width, height } = readViewportSize();
      if (
        isMobileViewport(width, height, win) &&
        controller.getPreferences().mobileAutoLandscape &&
        doc.fullscreenElement !== root &&
        !userExitedFullscreen
      ) {
        needsMobileFullscreenRecovery = true;
      }
      scheduleViewportSync();
    }
  };
  const onRootUserGestureRecovery = (event: Event): void => {
    if (disposed || root.hidden) return;
    screenWakeLock.retryOnUserGesture();
    if (!needsMobileFullscreenRecovery || userExitedFullscreen || doc.fullscreenElement === root) {
      return;
    }
    const target = event.target;
    if (
      target !== null &&
      typeof (target as Element).closest === 'function' &&
      (target as Element).closest('.ark-sp-close, .ark-sp-fullscreen') !== null
    ) {
      return;
    }
    needsMobileFullscreenRecovery = false;
    tryEnterMobileNativeLandscape();
  };
  try {
    doc.addEventListener('fullscreenchange', onFullscreenChange);
    doc.addEventListener('visibilitychange', onVisibilityChange);
    root.addEventListener('click', onRootUserGestureRecovery, true);
  } catch {
    // 忽略只读文档事件受限
  }
  if (win !== null) {
    try {
      win.addEventListener('resize', onViewportLayoutChange);
      win.addEventListener('orientationchange', onOrientationChange);
      win.visualViewport?.addEventListener('resize', onViewportLayoutChange);
      win.visualViewport?.addEventListener('scroll', onViewportLayoutChange);
    } catch {
      // 忽略只读窗口事件绑定受限
    }
  }

  const onHostPageHide = (): void => {
    void sidecarStorage.flush(activeChatIdentity ?? undefined);
  };
  if (win !== null) {
    try {
      win.addEventListener('pagehide', onHostPageHide);
    } catch {
      // 忽略只读窗口事件绑定受限
    }
  }

  const onIframeUnload = (): void => {
    logger.info('teardown', '收到 iframe 卸载事件，执行宿主资源清理');
    runtime.dispose();
  };
  if (inIframe && scriptWin !== null) {
    try {
      scriptWin.addEventListener('pagehide', onIframeUnload);
      scriptWin.addEventListener('beforeunload', onIframeUnload);
    } catch (error) {
      logger.warn('host', '注册 iframe 卸载监听器受限', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const runtime: StExtensionRuntime = {
    root,
    frame,
    controller,
    cache,
    sidecarStorage,
    logger,
    inIframe,
    getSettings: () => ({ ...settings }),
    updateSettings(patch) {
      settings = writeStExtensionSettings(patch, win);
      logger.setDebug(settings.debugLogs);
      controller.skin.setExtensionSettings(settings);
      controller.setMacros(resolveMacros());
      return { ...settings };
    },
    open,
    close,
    isOpen: () => !root.hidden,
    openSettings,
    playFloor,
    playLatestFloor,
    refreshFloorButtons: () => (latestFloorButton?.refresh() !== null ? 1 : 0),
    refreshLatestFloorButton: () => latestFloorButton?.refresh() ?? null,
    getActiveMesId: () => activeMesId,
    getDiagnosticsSnapshot,
    getLogs: () => logger.getEntries(),
    dispose() {
      if (disposed) return;
      void sidecarStorage.flush(activeChatIdentity ?? undefined);
      sidecarStorage.dispose();
      disposed = true;
      clearAutoTriggerTimer();
      clearScheduledViewportSync();
      screenWakeLock.dispose();
      inFlightDirects.clear();
      directingMesIds.clear();
      try {
        doc.removeEventListener('fullscreenchange', onFullscreenChange);
        doc.removeEventListener('visibilitychange', onVisibilityChange);
        root.removeEventListener('click', onRootUserGestureRecovery, true);
      } catch {
        // 忽略解绑异常
      }
      if (win !== null) {
        try {
          win.removeEventListener('pagehide', onHostPageHide);
          win.removeEventListener('resize', onViewportLayoutChange);
          win.removeEventListener('orientationchange', onOrientationChange);
          win.visualViewport?.removeEventListener('resize', onViewportLayoutChange);
          win.visualViewport?.removeEventListener('scroll', onViewportLayoutChange);
        } catch {
          // 忽略解绑异常
        }
      }
      releaseNativeFullscreenAndOrientation();
      if (inIframe && scriptWin !== null) {
        try {
          scriptWin.removeEventListener('pagehide', onIframeUnload);
          scriptWin.removeEventListener('beforeunload', onIframeUnload);
        } catch {
          // 忽略解绑异常
        }
      }
      eventSub?.detach();
      eventSub = null;
      scriptButtonReg?.detach();
      scriptButtonReg = null;
      latestFloorButton?.detach();
      latestFloorButton = null;
      controller.dispose();
      frame.dispose();
      injectedStyleEl?.remove();
      injectedStyleEl = null;
      RUNTIME_BY_ROOT.delete(root);
      if (readHostRuntimeHandle(win) === runtime) {
        writeHostRuntimeHandle(win, null);
      }
      root.remove();
      logger.info('teardown', '方舟剧情播放器实例已完整卸载清理');
    },
  };

  RUNTIME_BY_ROOT.set(root, runtime);
  writeHostRuntimeHandle(win, runtime);

  const attachedMesId = latestFloorButton?.getAttachedMesId() ?? null;
  const stReady = getStContext(win) !== null;
  logger.info('host', '方舟剧情播放器启动就绪', {
    mode: inIframe ? 'iframe-penetrated' : 'st-extension',
    stContext: stReady,
    chatIdentity: readStChatIdentity(win),
    latestFloorDock: attachedMesId === null ? 'none' : `#${attachedMesId}`,
    scriptButton: scriptButtonReg?.registered === true,
    events: eventSub?.subscribedEvents.length ?? 0,
    triggerMode: settings.triggerMode,
    cacheBackend: cache.backend,
  });

  if (settings.showBootToast && stReady) {
    showHostToast(
      'info',
      `v${version} 已就绪${attachedMesId !== null ? `（已挂载最新楼 #${attachedMesId}）` : ''}`,
      {
        title: 'Ark 剧情播放器',
        timeOut: 3000,
        scriptWin,
        hostWin: win,
      },
    );
  }

  return runtime;
}

/**
 * 酒馆助手 / 单体自包含包专用引导函数：
 * 自动穿透同源 iframe 绑定宿主窗口，先销毁旧实例再注入内嵌样式与压缩目录；
 * 异常不再静默吞没，明确向控制台与宿主 toastr 报告原因。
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
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    try {
      console.error(`[ArkStoryPlayer v${options.version}][boot] 启动失败: ${detail}`, error);
    } catch {
      // 忽略控制台不可写
    }
    showHostToast('error', `启动失败：${detail}`, {
      title: 'Ark 剧情播放器',
      timeOut: 5000,
      scriptWin: options.scriptWin,
    });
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
