/**
 * 正式 AVG 皮肤：顶部极简单顶栏（原创内联 SVG 图标）+ 底部双栏渐变对白栏 +
 * 居中 Decision 选项面板 + 全舞台半透明 LOG 历史层 + 侧边设置抽屉 + 纯画面恢复按钮。
 * 纯 DOM 结构，不持有业务状态；所有操作均通过注入回调通知控制器。
 */

import type {
  CustomPortraitAutoFrame,
  PortraitTransformOverride,
} from '../../core/compile/portrait-auto-frame';
import type { AssetCoverageSummary } from '../../core/director/runtime-catalog';
import type { RichRun } from '../../core/text/rich-text';
import { mountSettingsDrawer } from '../panels/SettingsDrawer';
import { renderRichRuns, renderRichText, updateRichRunsIncremental } from '../rich-text-dom';
import { renderTavernMessageBody } from './tavern-log-render';

/** LOG 列表倒序分批渐进渲染每批条数（兼顾千楼秒开与流畅向上加载）。 */
export const LOG_WINDOW_BATCH_SIZE = 25;

export interface SkinPreferences {
  readonly fontSize: 20 | 24 | 28;
  readonly lineSpace: 8 | 10 | 15;
  readonly dialogAlpha: 25 | 50 | 75 | 100;
  readonly typeDelayMs: 60 | 40 | 16 | 0;
  readonly autoSpeedLevel: 0 | 1 | 2;
  readonly muted: boolean;
  readonly bgmVolume: number;
  readonly sfxVolume: number;
  readonly showProgress: boolean;
  readonly uiMotion: boolean;
  readonly mobileAutoLandscape: boolean;
}

export const DEFAULT_SKIN_PREFERENCES: SkinPreferences = {
  fontSize: 24,
  lineSpace: 10,
  dialogAlpha: 75,
  typeDelayMs: 40,
  autoSpeedLevel: 0,
  muted: false,
  bgmVolume: 0.8,
  sfxVolume: 0.8,
  showProgress: true,
  uiMotion: true,
  mobileAutoLandscape: true,
};

export interface SkinHistoryItem {
  readonly index: number;
  readonly speaker: string | null;
  readonly text: string;
  readonly current: boolean;
}

export interface SkinDecisionState {
  readonly options: readonly string[];
  readonly values: readonly string[];
  /** 为 true 时表示楼层终态玩家回复选项（与剧场内输入框及收尾条共存，支持点选填入 + 右侧一键发送）。 */
  readonly terminal?: boolean;
}

export interface SkinExtensionSettings {
  readonly apiBase: string;
  readonly model: string;
  readonly apiKey: string;
  readonly indexMode: 'd0' | 'tiered' | 'full';
  readonly maxToolTurns: 1 | 2 | 3;
  readonly maxAgentTurns?: number;
  readonly maxContextTokens?: number;
  readonly maxOutputTokens?: number;
  readonly reasoningEffort?: '' | 'low' | 'high' | 'max';
  readonly twoStageThresholdChars?: number;
  readonly stage2BatchMaxChars?: number;
  readonly stage2BatchMaxLines?: number;
  readonly enablePrtsWikiSearch?: boolean;
  readonly prtsOnlineAssets: boolean;
  readonly bindUserMacro: boolean;
  readonly triggerMode?: 'manual' | 'auto_prefetch' | 'auto_play';
  readonly worldbookPortraitMode?: 'annotate' | 'lock' | 'off';
  readonly streamingPlayback?: boolean;
  readonly experimentalStagingLint?: boolean;
  readonly showBootToast?: boolean;
  readonly autoCheckUpdates?: boolean;
  readonly debugLogs?: boolean;
}

export interface SkinUpdateState {
  readonly status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'updating' | 'error';
  readonly currentVersion: string;
  readonly latestVersion?: string;
  readonly message?: string;
  readonly changelog?: readonly string[];
  readonly releaseUrl?: string;
}

export interface SkinDiagnosticMetric {
  readonly label: string;
  readonly value: string;
}

export interface SkinDiagnosticLogLine {
  readonly ts: string;
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly stage: string;
  readonly text: string;
}

export interface SkinDirectorTraceSummary {
  readonly mesId: number | null;
  readonly ts: string;
  readonly model: string;
  readonly mode: string;
  readonly modelTurns: number;
  readonly toolCallCount: number;
  readonly latencyMs: number;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly repaired: boolean;
  readonly toolSummary: readonly string[];
  readonly userPromptPreview?: string;
  readonly finalJsonlPreview?: string;
}

export interface SkinDiagnosticsSnapshot {
  readonly environment: readonly SkinDiagnosticMetric[];
  readonly catalogs: readonly SkinDiagnosticMetric[];
  readonly assetCoverage?: AssetCoverageSummary | null;
  readonly director: readonly SkinDiagnosticMetric[];
  readonly logs: readonly SkinDiagnosticLogLine[];
  readonly traces?: readonly SkinDirectorTraceSummary[];
  readonly reportText: string;
}

export type SkinLogViewMode = 'ark' | 'tavern';

export interface SkinTavernFloorMessage {
  readonly mesId: number;
  readonly swipeId: number;
  readonly isUser: boolean;
  readonly isSystem: boolean;
  readonly speaker: string;
  readonly text: string;
  readonly cached: boolean;
  readonly current: boolean;
}

export interface SkinRenderedFloorItem {
  readonly mesId: number;
  readonly swipeId: number;
  readonly speaker: string;
  readonly preview: string;
  readonly current: boolean;
  /** 是否已渲染并缓存；为 false 时表示未渲染楼层，点击确认后将触发 AI 导演渲染并直接播放。 */
  readonly cached?: boolean;
}

export interface SkinChatLogContext {
  readonly activeMesId: number | null;
  readonly tavernMessages: readonly SkinTavernFloorMessage[];
  readonly renderedFloors: readonly SkinRenderedFloorItem[];
}

export type SkinPortraitLock =
  | { readonly mode: 'bind'; readonly packId: string }
  | { readonly mode: 'none' };

export interface SkinPortraitOverrides {
  readonly userCustomPortraitId?: string;
  readonly characterLocks: Readonly<Record<string, SkinPortraitLock>>;
  readonly portraitAutoFrames?: Readonly<Record<string, CustomPortraitAutoFrame>>;
  readonly portraitTransforms?: Readonly<Record<string, PortraitTransformOverride>>;
}

export interface SkinPortraitFormOption {
  readonly packId: string;
  readonly label: string;
  readonly previewUrl: string | null;
}

export interface SkinPortraitCharacterOption {
  readonly entityId: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly forms: readonly SkinPortraitFormOption[];
}

export interface SkinUploadedPortraitResult {
  readonly url: string;
  readonly storage: 'tavern-files' | 'data-url';
  readonly autoFrame?: CustomPortraitAutoFrame;
  readonly bgRemoved?: boolean;
}

export interface AvgSkinOptions {
  readonly doc: Document;
  readonly onPrev: () => void;
  readonly onAuto: () => void;
  readonly onSkip: () => void;
  readonly onToggle: () => void;
  readonly onSettings?: () => void;
  readonly onHistory?: () => void;
  readonly onHide?: () => void;
  readonly onRestore?: () => void;
  readonly onAdvance?: () => void;
  readonly onChoose?: (index: number, value: string) => void;
  readonly onHistoryJump?: (index: number) => void;
  readonly onReplay?: () => void;
  readonly onExit?: () => void;
  readonly onToggleFullscreen?: () => void;
  readonly onSendReply?: (text: string) => void | Promise<void>;
  readonly onPreferencesChange?: (next: SkinPreferences) => void;
  readonly extensionSettings?: SkinExtensionSettings;
  readonly onExtensionSettingsChange?: (next: SkinExtensionSettings) => void;
  readonly onClearDirectorCache?: () => Promise<number> | number;
  readonly onGetDiagnostics?: () => Promise<SkinDiagnosticsSnapshot> | SkinDiagnosticsSnapshot;
  readonly onRefreshFloorButton?: () => number | null;
  readonly onJumpToRenderedFloor?: (mesId: number) => void;
  readonly onRedirectActiveFloor?: () => void;
  readonly portraitOverrides?: SkinPortraitOverrides;
  readonly onPortraitOverridesChange?: (next: SkinPortraitOverrides) => void | Promise<void>;
  readonly portraitCatalog?: readonly SkinPortraitCharacterOption[];
  readonly onLoadPortraitCatalog?: () =>
    | Promise<readonly SkinPortraitCharacterOption[]>
    | readonly SkinPortraitCharacterOption[];
  readonly onUploadUserPortraitFile?: (
    file: File,
    options?: { readonly removeSolidBg?: boolean },
  ) => Promise<SkinUploadedPortraitResult> | SkinUploadedPortraitResult;
  readonly onExportSidecarArchive?: () => Promise<string> | string;
  readonly onImportSidecarArchive?: (
    rawJson: string,
  ) => Promise<{ readonly hydratedCount: number }> | { readonly hydratedCount: number };
  readonly onCheckUpdates?: () => void;
  readonly onApplyUpdate?: () => void;
}

export type SkinOverlayMode = 'none' | 'history' | 'settings';

export interface SkinStandbyState {
  readonly label: string;
  readonly primaryLabel: string;
  readonly primaryDisabled?: boolean;
  readonly showRedirect?: boolean;
  readonly onPrimary: () => void;
  readonly onRedirect?: () => void;
}

export interface AvgSkin {
  readonly element: HTMLElement;
  setSpeaker(speaker: string | null): void;
  setText(text: string): void;
  setRichRuns(runs: readonly RichRun[], options?: { readonly incremental?: boolean }): void;
  setCaptionVisible(visible: boolean): void;
  setAdvance(done: boolean): void;
  setAuto(on: boolean): void;
  setPrevDisabled(disabled: boolean): void;
  setSkipDisabled(disabled: boolean): void;
  setProgress(label: string): void;
  setStreamStatus(label: string | null, waiting?: boolean): void;
  setDecision(decision: SkinDecisionState | null): void;
  setHistory(items: readonly SkinHistoryItem[]): void;
  setChatLogContext(ctx: SkinChatLogContext | null): void;
  setLogViewMode(mode: SkinLogViewMode): void;
  getLogViewMode(): SkinLogViewMode;
  refreshDiagnostics(): void;
  setOverlay(mode: SkinOverlayMode): void;
  getOverlay(): SkinOverlayMode;
  setHiddenUi(hidden: boolean): void;
  setEnded(ended: boolean): void;
  setStandby(state: SkinStandbyState | null): void;
  setInlineComposerEnabled(enabled: boolean): void;
  setComposerBusy(busy: boolean, statusLabel?: string): void;
  setComposerValue(value: string, focus?: boolean): void;
  setPreferences(prefs: SkinPreferences): void;
  setExtensionSettings(next: SkinExtensionSettings): void;
  setPortraitOverrides(next: SkinPortraitOverrides): void;
  setPortraitCatalog(items: readonly SkinPortraitCharacterOption[]): void;
  setUpdateState(state: SkinUpdateState): void;
  setFullscreenState(active: boolean, visible?: boolean): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createIconSvg(
  doc: Document,
  kind: 'setting' | 'history' | 'hide' | 'skip' | 'fullscreen-enter' | 'fullscreen-exit',
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const add = (tag: string, attrs: Record<string, string>): void => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  };

  if (kind === 'setting') {
    add('circle', { cx: '12', cy: '12', r: '3.2' });
    add('path', {
      d: 'M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.2a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 0 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.2a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 0 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.2a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 0 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.2a1.6 1.6 0 0 0-1.4 1z',
    });
  } else if (kind === 'history') {
    add('path', { d: 'M4 6h16M4 12h12M4 18h14' });
    add('circle', { cx: '19', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' });
  } else if (kind === 'hide') {
    add('path', { d: 'M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z' });
    add('circle', { cx: '12', cy: '12', r: '2.8' });
    add('path', { d: 'M3.5 20.5 20.5 3.5' });
  } else if (kind === 'fullscreen-enter') {
    add('path', { d: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5' });
  } else if (kind === 'fullscreen-exit') {
    add('path', { d: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' });
  } else {
    add('path', { d: 'M5 6l6 6-6 6M13 6l6 6-6 6' });
  }
  return svg;
}

export function createAvgSkin(options: AvgSkinOptions): AvgSkin {
  const { doc } = options;
  let overlayMode: SkinOverlayMode = 'none';

  const element = doc.createElement('div');
  element.className = 'ark-sp-skin';

  // 舞台点击推进热区（覆盖整个舞台；顶栏/抽屉/选项在其之上拦截事件）。
  // 使用 pointerdown 即时推进砍掉按下→抬起的 ~100ms 延迟，同时保留 click 防重入以兼容键盘/无障碍/自动化点击。
  let lastPointerAdvanceAt = 0;
  function triggerStageAdvance(fromPointerDown: boolean): void {
    const now = Date.now();
    if (fromPointerDown) {
      lastPointerAdvanceAt = now;
    } else if (now - lastPointerAdvanceAt < 380) {
      return;
    }
    if (element.hasAttribute('data-ui-hidden')) {
      (options.onRestore ?? options.onToggle)();
      return;
    }
    options.onAdvance?.();
  }

  const hitArea = doc.createElement('button');
  hitArea.type = 'button';
  hitArea.className = 'ark-sp-hit';
  hitArea.setAttribute('aria-label', '推进台词');
  hitArea.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    triggerStageAdvance(true);
  });
  hitArea.addEventListener('click', () => {
    triggerStageAdvance(false);
  });

  // ===== 顶部极简单顶栏 =====
  const hud = doc.createElement('header');
  hud.className = 'ark-sp-hud';

  const hudLeft = doc.createElement('nav');
  hudLeft.className = 'ark-sp-hud-left';
  hudLeft.setAttribute('aria-label', '播放工具');

  const leftSpecs: readonly {
    readonly icon: 'setting' | 'history' | 'hide';
    readonly dataIcon: string;
    readonly label: string;
    readonly onClick: () => void;
  }[] = [
    {
      icon: 'setting',
      dataIcon: 'setting',
      label: '设置',
      onClick: () => {
        if (options.onSettings !== undefined) {
          options.onSettings();
        } else {
          options.onToggle();
        }
      },
    },
    {
      icon: 'history',
      dataIcon: 'exit',
      label: 'LOG 历史',
      onClick: () => {
        if (options.onHistory !== undefined) {
          options.onHistory();
        } else {
          options.onToggle();
        }
      },
    },
    {
      icon: 'hide',
      dataIcon: 'hide',
      label: '纯画面',
      onClick: () => {
        if (options.onHide !== undefined) {
          options.onHide();
        } else {
          options.onToggle();
        }
      },
    },
  ];

  let settingsHudBtn: HTMLButtonElement | null = null;
  for (const spec of leftSpecs) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'ark-sp-hud-btn';
    button.dataset.icon = spec.dataIcon;
    button.setAttribute('aria-label', spec.label);
    button.title = spec.label;
    button.appendChild(createIconSvg(doc, spec.icon));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      spec.onClick();
    });
    if (spec.dataIcon === 'setting') {
      settingsHudBtn = button;
    }
    hudLeft.appendChild(button);
  }

  const hudActions = doc.createElement('div');
  hudActions.className = 'ark-sp-hud-actions';

  const prev = doc.createElement('button');
  prev.type = 'button';
  prev.className = 'ark-sp-prev';
  prev.textContent = '上一句';
  prev.setAttribute('aria-label', '上一句');
  prev.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onPrev();
  });

  const auto = doc.createElement('button');
  auto.type = 'button';
  auto.className = 'ark-sp-auto';
  auto.textContent = '自动 OFF';
  auto.setAttribute('aria-label', '自动播放');
  auto.setAttribute('aria-pressed', 'false');
  auto.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onAuto();
  });

  const skip = doc.createElement('button');
  skip.type = 'button';
  skip.className = 'ark-sp-skip';
  skip.setAttribute('aria-label', '跳过');
  skip.title = '跳过';
  const skipLabel = doc.createElement('span');
  skipLabel.textContent = '跳过';
  skip.append(skipLabel, createIconSvg(doc, 'skip'));
  skip.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onSkip();
  });

  hudActions.append(prev, auto, skip);

  let fullscreenBtn: HTMLButtonElement | null = null;
  if (options.onToggleFullscreen !== undefined) {
    fullscreenBtn = doc.createElement('button');
    fullscreenBtn.type = 'button';
    fullscreenBtn.className = 'ark-sp-fullscreen';
    fullscreenBtn.dataset.icon = 'fullscreen';
    fullscreenBtn.setAttribute('aria-label', '进入全屏');
    fullscreenBtn.setAttribute('aria-pressed', 'false');
    fullscreenBtn.title = '进入全屏';
    fullscreenBtn.appendChild(createIconSvg(doc, 'fullscreen-enter'));
    fullscreenBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onToggleFullscreen?.();
    });
    hudActions.appendChild(fullscreenBtn);
  }

  if (options.onExit !== undefined) {
    const exitBtn = doc.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'ark-sp-exit';
    exitBtn.textContent = '退出';
    exitBtn.setAttribute('aria-label', '退出播放器');
    exitBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onExit?.();
    });
    hudActions.appendChild(exitBtn);
  }

  hud.append(hudLeft, hudActions);

  // ===== 底部双栏对白栏 =====
  const caption = doc.createElement('div');
  caption.className = 'ark-sp-caption';
  caption.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const sel = doc.defaultView?.getSelection?.();
    if (sel && !sel.isCollapsed) return;
    triggerStageAdvance(true);
  });
  caption.addEventListener('click', (event) => {
    event.stopPropagation();
    const sel = doc.defaultView?.getSelection?.();
    if (sel && !sel.isCollapsed) return;
    triggerStageAdvance(false);
  });

  const speaker = doc.createElement('div');
  speaker.className = 'ark-sp-speaker';

  const text = doc.createElement('div');
  text.className = 'ark-sp-text';

  const advance = doc.createElement('span');
  advance.className = 'ark-sp-advance';
  advance.setAttribute('aria-hidden', 'true');

  caption.append(speaker, text, advance);

  // 角落低调进度角标
  const progress = doc.createElement('div');
  progress.className = 'ark-sp-progress';
  progress.setAttribute('role', 'status');
  progress.setAttribute('aria-live', 'polite');

  // 流式边写边播非阻塞状态浮标（后台补批 / 追尾等待提示）
  const streamBadge = doc.createElement('div');
  streamBadge.className = 'ark-sp-stream-badge';
  streamBadge.setAttribute('role', 'status');
  streamBadge.setAttribute('aria-live', 'polite');
  streamBadge.hidden = true;

  // ===== 居中 Decision 选项面板 =====
  const branch = doc.createElement('aside');
  branch.className = 'ark-sp-branch';
  branch.setAttribute('aria-label', '剧情选项');
  branch.hidden = true;

  const branchHint = doc.createElement('p');
  branchHint.className = 'ark-sp-branch-hint';
  branchHint.textContent = '— 做出选择 —';

  const choicesWrap = doc.createElement('div');
  choicesWrap.className = 'ark-sp-choices';
  branch.append(branchHint, choicesWrap);

  // ===== 终态底栏坞（内嵌轻量输入框 + 终态收尾条，三区域零遮挡共存） =====
  let inlineComposerEnabled = false;
  let composerCollapsed = false;
  let composerBusy = false;
  let isEnded = false;
  let standbyState: SkinStandbyState | null = null;
  let currentDecision: SkinDecisionState | null = null;

  const endDock = doc.createElement('div');
  endDock.className = 'ark-sp-end-dock';
  endDock.hidden = true;

  const inlineComposer = doc.createElement('section');
  inlineComposer.className = 'ark-sp-inline-composer';
  inlineComposer.setAttribute('aria-label', '剧场内快捷输入');
  inlineComposer.hidden = true;
  inlineComposer.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  const composerHead = doc.createElement('div');
  composerHead.className = 'ark-sp-composer-head';

  const composerLabel = doc.createElement('span');
  composerLabel.className = 'ark-sp-composer-label';
  composerLabel.textContent = '继续交互 · 直接输入下一步行动或台词';

  const composerToggleBtn = doc.createElement('button');
  composerToggleBtn.type = 'button';
  composerToggleBtn.className = 'ark-sp-composer-toggle';
  composerToggleBtn.textContent = '收起输入';
  composerToggleBtn.setAttribute('aria-expanded', 'true');

  composerHead.append(composerLabel, composerToggleBtn);

  const composerRow = doc.createElement('div');
  composerRow.className = 'ark-sp-composer-row';

  const composerInput = doc.createElement('textarea');
  composerInput.className = 'ark-sp-composer-input';
  composerInput.rows = 2;
  composerInput.placeholder = '输入你的行动或台词…（Ctrl+Enter 发送）';
  composerInput.setAttribute('aria-label', '剧场内回复输入框');

  const composerSendBtn = doc.createElement('button');
  composerSendBtn.type = 'button';
  composerSendBtn.className = 'ark-sp-composer-send';
  composerSendBtn.textContent = '发送';
  composerSendBtn.setAttribute('aria-label', '发送回复到酒馆');

  composerRow.append(composerInput, composerSendBtn);
  inlineComposer.append(composerHead, composerRow);

  function syncComposerUi(): void {
    const showStandby = standbyState !== null;
    const showEnded = !showStandby && isEnded;
    const showBar = showStandby || showEnded;
    const showComposer = showEnded && inlineComposerEnabled && options.onSendReply !== undefined;
    inlineComposer.hidden = !showComposer;
    endBar.hidden = !showBar;
    endDock.hidden = !showBar;
    element.toggleAttribute('data-ended', showEnded);
    element.toggleAttribute('data-standby', showStandby);
    element.toggleAttribute('data-has-composer', showComposer);
    if (standbyState !== null) {
      endText.textContent = standbyState.label;
      replayBtn.textContent = standbyState.primaryLabel;
      replayBtn.disabled = standbyState.primaryDisabled === true;
      endRedirectBtn.hidden = standbyState.showRedirect !== true;
    } else {
      endText.textContent = '本段已读完';
      replayBtn.textContent = '重播';
      replayBtn.disabled = false;
      endRedirectBtn.hidden = options.onRedirectActiveFloor === undefined;
    }
    composerRow.hidden = composerCollapsed;
    inlineComposer.toggleAttribute('data-collapsed', composerCollapsed);
    composerToggleBtn.textContent = composerCollapsed ? '展开输入' : '收起输入';
    composerToggleBtn.setAttribute('aria-expanded', String(!composerCollapsed));
    composerInput.disabled = composerBusy;
    composerSendBtn.disabled = composerBusy;
    if (!composerBusy) {
      composerSendBtn.textContent = '发送';
    }
  }

  function submitReplyText(raw: string): void {
    if (composerBusy || options.onSendReply === undefined) {
      return;
    }
    const textVal = raw.trim();
    if (textVal.length === 0) {
      composerInput.focus();
      return;
    }
    composerInput.value = '';
    void options.onSendReply(textVal);
  }

  composerToggleBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    composerCollapsed = !composerCollapsed;
    syncComposerUi();
    if (!composerCollapsed) {
      composerInput.focus();
    }
  });

  composerSendBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    submitReplyText(composerInput.value);
  });

  composerInput.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      submitReplyText(composerInput.value);
    }
  });

  // ===== 终态收尾条（复用承载未渲染待机态与播放完成终态） =====
  const endBar = doc.createElement('div');
  endBar.className = 'ark-sp-end';
  endBar.hidden = true;
  endBar.addEventListener('click', (event) => {
    event.stopPropagation();
  });
  const endText = doc.createElement('span');
  endText.className = 'ark-sp-end-label';
  endText.textContent = '本段已读完';
  const replayBtn = doc.createElement('button');
  replayBtn.type = 'button';
  replayBtn.className = 'ark-sp-end-btn ark-sp-end-primary';
  replayBtn.dataset.arkAction = 'end-primary';
  replayBtn.textContent = '重播';
  replayBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (standbyState !== null) {
      standbyState.onPrimary();
      return;
    }
    options.onReplay?.();
  });
  const endRedirectBtn = doc.createElement('button');
  endRedirectBtn.type = 'button';
  endRedirectBtn.className = 'ark-sp-end-btn';
  endRedirectBtn.dataset.arkAction = 'end-redirect';
  endRedirectBtn.textContent = '重新渲染';
  endRedirectBtn.hidden = options.onRedirectActiveFloor === undefined;
  endRedirectBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (standbyState !== null) {
      (standbyState.onRedirect ?? options.onRedirectActiveFloor)?.();
      return;
    }
    options.onRedirectActiveFloor?.();
  });
  const endLogBtn = doc.createElement('button');
  endLogBtn.type = 'button';
  endLogBtn.className = 'ark-sp-end-btn';
  endLogBtn.textContent = 'LOG 回顾';
  endLogBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onHistory?.();
  });
  endBar.append(endText, replayBtn, endRedirectBtn, endLogBtn);
  if (options.onExit !== undefined) {
    const endExitBtn = doc.createElement('button');
    endExitBtn.type = 'button';
    endExitBtn.className = 'ark-sp-end-btn ark-sp-end-exit';
    endExitBtn.textContent = '退出剧场';
    endExitBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onExit?.();
    });
    endBar.appendChild(endExitBtn);
  }
  endDock.append(inlineComposer, endBar);

  // ===== 纯画面恢复按钮 =====
  const restoreBtn = doc.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.className = 'ark-sp-restore';
  restoreBtn.textContent = '显示界面';
  restoreBtn.hidden = true;
  restoreBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    (options.onRestore ?? options.onToggle)();
  });

  // ===== 全舞台半透明 LOG 历史层（双模式视图 + 已渲染楼层防误触跳转纵栏） =====
  let logViewMode: SkinLogViewMode = 'ark';
  let chatLogContext: SkinChatLogContext | null = null;
  let pendingJumpFloor: SkinRenderedFloorItem | null = null;
  let pendingRedirectConfirm = false;

  const historyPanel = doc.createElement('section');
  historyPanel.className = 'ark-sp-history';
  historyPanel.setAttribute('aria-label', '剧情历史');
  historyPanel.hidden = true;

  const historyHeader = doc.createElement('header');
  historyHeader.className = 'ark-sp-drawer-head';
  const historyTitle = doc.createElement('h2');
  historyTitle.textContent = 'LOG · 聊天记录';

  const logModeTabs = doc.createElement('div');
  logModeTabs.className = 'ark-sp-log-mode-tabs';
  logModeTabs.setAttribute('role', 'tablist');
  logModeTabs.setAttribute('aria-label', '聊天记录视图切换');

  const logArkTab = doc.createElement('button');
  logArkTab.type = 'button';
  logArkTab.className = 'ark-sp-log-mode-btn ark-sp-set-on';
  logArkTab.dataset.arkLogMode = 'ark';
  logArkTab.setAttribute('aria-pressed', 'true');
  logArkTab.textContent = '方舟记录';

  const logTavernTab = doc.createElement('button');
  logTavernTab.type = 'button';
  logTavernTab.className = 'ark-sp-log-mode-btn';
  logTavernTab.dataset.arkLogMode = 'tavern';
  logTavernTab.setAttribute('aria-pressed', 'false');
  logTavernTab.textContent = '酒馆原消息';

  logModeTabs.append(logArkTab, logTavernTab);

  const historyTip = doc.createElement('span');
  historyTip.className = 'ark-sp-drawer-tip';
  historyTip.textContent = '点击任意一句立即跳回该帧';

  const historyHeadActions = doc.createElement('div');
  historyHeadActions.className = 'ark-sp-log-head-actions';

  let redirectActiveBtn: HTMLButtonElement | null = null;
  if (options.onRedirectActiveFloor !== undefined) {
    redirectActiveBtn = doc.createElement('button');
    redirectActiveBtn.type = 'button';
    redirectActiveBtn.className = 'ark-sp-drawer-action';
    redirectActiveBtn.dataset.arkAction = 'redirect-active-floor';
    redirectActiveBtn.textContent = '↻ 重演本楼';
    redirectActiveBtn.hidden = true;
    redirectActiveBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!pendingRedirectConfirm) {
        pendingRedirectConfirm = true;
        pendingJumpFloor = null;
        syncRailConfirmUi();
        return;
      }
      pendingRedirectConfirm = false;
      syncRailConfirmUi();
      setOverlay('none');
      options.onRedirectActiveFloor?.();
    });
    historyHeadActions.appendChild(redirectActiveBtn);
  }

  const historyClose = doc.createElement('button');
  historyClose.type = 'button';
  historyClose.className = 'ark-sp-drawer-close';
  historyClose.textContent = '返回';
  historyClose.addEventListener('click', (event) => {
    event.stopPropagation();
    setOverlay('none');
  });
  historyHeadActions.appendChild(historyClose);
  historyHeader.append(historyTitle, logModeTabs, historyTip, historyHeadActions);

  const historyBody = doc.createElement('div');
  historyBody.className = 'ark-sp-history-body';

  const historyMain = doc.createElement('div');
  historyMain.className = 'ark-sp-history-main';

  const railConfirmBar = doc.createElement('div');
  railConfirmBar.className = 'ark-sp-rail-confirm';
  railConfirmBar.setAttribute('role', 'alertdialog');
  railConfirmBar.hidden = true;

  const railConfirmText = doc.createElement('span');
  railConfirmText.className = 'ark-sp-rail-confirm-text';
  const railConfirmOk = doc.createElement('button');
  railConfirmOk.type = 'button';
  railConfirmOk.className = 'ark-sp-rail-confirm-ok';
  railConfirmOk.textContent = '确认跳转';
  const railConfirmCancel = doc.createElement('button');
  railConfirmCancel.type = 'button';
  railConfirmCancel.className = 'ark-sp-rail-confirm-cancel';
  railConfirmCancel.textContent = '取消';
  railConfirmBar.append(railConfirmText, railConfirmOk, railConfirmCancel);

  const historyList = doc.createElement('ol');
  historyList.className = 'ark-sp-history-list';

  const tavernList = doc.createElement('ol');
  tavernList.className = 'ark-sp-tavern-list';
  tavernList.hidden = true;

  historyMain.append(railConfirmBar, historyList, tavernList);

  const floorRail = doc.createElement('aside');
  floorRail.className = 'ark-sp-floor-rail';
  floorRail.setAttribute('aria-label', '全部楼层快速跳转与渲染');
  floorRail.hidden = true;

  const floorRailTitle = doc.createElement('div');
  floorRailTitle.className = 'ark-sp-floor-rail-title';
  floorRailTitle.textContent = '楼层列表';

  const floorRailList = doc.createElement('div');
  floorRailList.className = 'ark-sp-floor-rail-list';
  floorRail.append(floorRailTitle, floorRailList);

  historyBody.append(historyMain, floorRail);
  historyPanel.append(historyHeader, historyBody);

  function syncRailConfirmUi(): void {
    for (const btn of Array.from(
      floorRailList.querySelectorAll<HTMLButtonElement>('.ark-sp-floor-rail-btn'),
    )) {
      const isPending =
        pendingJumpFloor !== null && btn.dataset.arkMesid === String(pendingJumpFloor.mesId);
      btn.toggleAttribute('data-pending-confirm', isPending);
    }

    if (pendingRedirectConfirm) {
      railConfirmText.textContent = `确认跳过缓存重新导演当前楼层（#${chatLogContext?.activeMesId ?? '?'}）？`;
      railConfirmOk.textContent = '确认重演';
      railConfirmBar.hidden = false;
      return;
    }

    if (pendingJumpFloor !== null) {
      const who = pendingJumpFloor.speaker || '角色';
      if (pendingJumpFloor.cached === false) {
        railConfirmText.textContent = `确认渲染并播放第 #${pendingJumpFloor.mesId} 楼（${who}）？`;
        railConfirmOk.textContent = '确认渲染';
      } else {
        railConfirmText.textContent = `确认跳转至第 #${pendingJumpFloor.mesId} 楼（${who}）？`;
        railConfirmOk.textContent = '确认跳转';
      }
      railConfirmBar.hidden = false;
      return;
    }

    railConfirmBar.hidden = true;
  }

  function requestFloorJump(item: SkinRenderedFloorItem): void {
    pendingRedirectConfirm = false;
    if (item.current) {
      pendingJumpFloor = null;
      syncRailConfirmUi();
      historyTip.textContent = `当前正在播放第 #${item.mesId} 楼`;
      return;
    }
    // 二次点击同一待确认按钮直接确认跳转
    if (pendingJumpFloor !== null && pendingJumpFloor.mesId === item.mesId) {
      const targetMesId = item.mesId;
      pendingJumpFloor = null;
      syncRailConfirmUi();
      setOverlay('none');
      options.onJumpToRenderedFloor?.(targetMesId);
      return;
    }
    pendingJumpFloor = item;
    syncRailConfirmUi();
  }

  railConfirmOk.addEventListener('click', (event) => {
    event.stopPropagation();
    if (pendingRedirectConfirm) {
      pendingRedirectConfirm = false;
      syncRailConfirmUi();
      setOverlay('none');
      options.onRedirectActiveFloor?.();
      return;
    }
    if (pendingJumpFloor !== null) {
      const targetMesId = pendingJumpFloor.mesId;
      pendingJumpFloor = null;
      syncRailConfirmUi();
      setOverlay('none');
      options.onJumpToRenderedFloor?.(targetMesId);
    }
  });
  railConfirmCancel.addEventListener('click', (event) => {
    event.stopPropagation();
    pendingJumpFloor = null;
    pendingRedirectConfirm = false;
    syncRailConfirmUi();
  });

  let currentHistoryItems: readonly SkinHistoryItem[] = [];
  let historyRenderStart = 0;
  let tavernRenderStart = 0;
  let suppressAutoLoadMore = false;
  let tavernTopObserver: IntersectionObserver | null = null;
  let historyTopObserver: IntersectionObserver | null = null;
  let pendingScrollRaf: number | null = null;

  function alignElementTopInContainer(container: HTMLElement, target: HTMLElement | null): void {
    if (target === null) {
      return;
    }
    const win = doc.defaultView;
    const padTop = win
      ? Number.parseFloat(win.getComputedStyle(container).paddingTop || '0') || 0
      : 0;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (containerRect.height > 0 || targetRect.height > 0) {
      const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - padTop;
      container.scrollTop = Math.max(0, Math.round(nextTop));
      return;
    }
    container.scrollTop = Math.max(0, target.offsetTop - container.offsetTop);
  }

  function scrollRailToLatest(): void {
    if (floorRail.hidden) return;
    const targetBtn =
      floorRailList.querySelector<HTMLElement>('.ark-sp-floor-rail-btn[data-current]') ??
      floorRailList.querySelector<HTMLElement>('.ark-sp-floor-rail-btn:last-of-type');
    if (targetBtn === null) return;
    const targetTop = targetBtn.offsetTop - floorRailList.offsetTop;
    const desired = Math.max(
      0,
      targetTop - Math.max(0, (floorRailList.clientHeight - targetBtn.offsetHeight) / 2),
    );
    floorRailList.scrollTop = desired;
    targetBtn.scrollIntoView?.({ block: 'nearest' });
  }

  function scrollActiveLogToTargetTop(explicitMesId?: number): void {
    if (overlayMode !== 'history') {
      return;
    }
    suppressAutoLoadMore = true;
    const runAlign = (): void => {
      if (logViewMode === 'tavern') {
        const targetCard =
          explicitMesId !== undefined
            ? tavernList.querySelector<HTMLElement>(
                `.ark-sp-tavern-item[data-ark-mesid="${explicitMesId}"]`,
              )
            : (tavernList.querySelector<HTMLElement>('.ark-sp-tavern-item:last-of-type') ??
              tavernList.querySelector<HTMLElement>('.ark-sp-tavern-item[data-current]'));
        alignElementTopInContainer(tavernList, targetCard);
      } else {
        const targetItem =
          historyList.querySelector<HTMLElement>('.ark-sp-history-item[data-current]') ??
          historyList.querySelector<HTMLElement>('.ark-sp-history-item:last-of-type');
        alignElementTopInContainer(historyList, targetItem);
      }
      // 仅在首次打开 LOG 或切换视图时自动滚向当前/最新楼层；
      // 用户主动在右侧楼层纵栏点选某楼预览/确认时保持纵栏停留在原地，绝不弹回底部。
      if (explicitMesId === undefined) {
        scrollRailToLatest();
      }
    };

    runAlign();
    const raf = doc.defaultView?.requestAnimationFrame;
    if (typeof raf === 'function') {
      if (pendingScrollRaf !== null) {
        doc.defaultView?.cancelAnimationFrame?.(pendingScrollRaf);
      }
      pendingScrollRaf = raf(() => {
        pendingScrollRaf = null;
        runAlign();
        // 再延一帧解除自动加载保护，防止初始定位瞬间误触发顶部哨兵
        raf(() => {
          suppressAutoLoadMore = false;
        });
      });
    } else {
      suppressAutoLoadMore = false;
    }
  }

  function createHistoryItemElement(item: SkinHistoryItem): HTMLLIElement {
    const li = doc.createElement('li');
    li.className = 'ark-sp-history-item';
    li.dataset.historyIndex = String(item.index);
    if (item.current) {
      li.setAttribute('data-current', '');
    }
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ark-sp-history-btn';
    const who = doc.createElement('strong');
    who.textContent = item.speaker ?? '旁白';
    const line = doc.createElement('span');
    renderRichText(doc, line, item.text);
    btn.append(who, line);
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onHistoryJump?.(item.index);
    });
    li.appendChild(btn);
    return li;
  }

  function createTavernItemElement(msg: SkinTavernFloorMessage): HTMLLIElement {
    const li = doc.createElement('li');
    li.className = 'ark-sp-tavern-item';
    li.dataset.arkMesid = String(msg.mesId);
    if (msg.isUser) li.setAttribute('data-user', '');
    if (msg.current) li.setAttribute('data-current', '');

    const head = doc.createElement('div');
    head.className = 'ark-sp-tavern-head';
    const badge = doc.createElement('span');
    badge.className = 'ark-sp-tavern-mesid';
    badge.textContent = `#${msg.mesId}`;
    const name = doc.createElement('strong');
    name.className = 'ark-sp-tavern-speaker';
    name.textContent = msg.speaker || (msg.isUser ? '用户' : '角色');
    head.append(badge, name);

    if (msg.current) {
      const curTag = doc.createElement('span');
      curTag.className = 'ark-sp-tavern-tag ark-sp-tavern-tag-current';
      curTag.textContent = '当前播放';
      head.appendChild(curTag);
    } else if (msg.cached) {
      const cachedTag = doc.createElement('button');
      cachedTag.type = 'button';
      cachedTag.className = 'ark-sp-tavern-tag ark-sp-tavern-tag-jump';
      cachedTag.textContent = '已渲染 · 跳转';
      cachedTag.addEventListener('click', (event) => {
        event.stopPropagation();
        const found = chatLogContext?.renderedFloors.find((f) => f.mesId === msg.mesId);
        requestFloorJump(
          found ?? {
            mesId: msg.mesId,
            swipeId: msg.swipeId,
            speaker: msg.speaker,
            preview: msg.text.slice(0, 24),
            current: msg.current,
            cached: true,
          },
        );
      });
      head.appendChild(cachedTag);
    } else if (!msg.isUser && msg.text.trim().length > 0) {
      const renderTag = doc.createElement('button');
      renderTag.type = 'button';
      renderTag.className = 'ark-sp-tavern-tag ark-sp-tavern-tag-render';
      renderTag.textContent = '未渲染 · 渲染';
      renderTag.addEventListener('click', (event) => {
        event.stopPropagation();
        const found = chatLogContext?.renderedFloors.find((f) => f.mesId === msg.mesId);
        requestFloorJump(
          found ?? {
            mesId: msg.mesId,
            swipeId: msg.swipeId,
            speaker: msg.speaker,
            preview: msg.text.slice(0, 24),
            current: msg.current,
            cached: false,
          },
        );
      });
      head.appendChild(renderTag);
    }

    const body = doc.createElement('div');
    body.className = 'ark-sp-tavern-text';
    renderTavernMessageBody(doc, body, msg.text);

    li.append(head, body);
    return li;
  }

  function createLoadMoreItem(
    remainingCount: number,
    unitLabel: string,
    onLoadMore: () => void,
  ): HTMLLIElement {
    const li = doc.createElement('li');
    li.className = 'ark-sp-log-load-more-item';
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ark-sp-log-load-more-btn';
    btn.textContent = `加载更早${unitLabel}（剩余 ${remainingCount} ${unitLabel === '楼层' ? '楼' : '条'}）`;
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      onLoadMore();
    });
    li.appendChild(btn);
    return li;
  }

  function disconnectTopObservers(): void {
    tavernTopObserver?.disconnect();
    tavernTopObserver = null;
    historyTopObserver?.disconnect();
    historyTopObserver = null;
  }

  function bindTavernTopObserver(): void {
    tavernTopObserver?.disconnect();
    tavernTopObserver = null;
    if (tavernRenderStart <= 0) return;
    const sentinel = tavernList.querySelector<HTMLElement>('.ark-sp-log-load-more-item');
    const ObserverCtor = doc.defaultView?.IntersectionObserver;
    if (sentinel === null || typeof ObserverCtor !== 'function') return;
    tavernTopObserver = new ObserverCtor(
      (entries) => {
        if (suppressAutoLoadMore || overlayMode !== 'history' || logViewMode !== 'tavern') {
          return;
        }
        if (entries.some((entry) => entry.isIntersecting)) {
          prependEarlierTavernBatch();
        }
      },
      { root: tavernList, rootMargin: '80px 0px 0px 0px', threshold: 0.01 },
    );
    tavernTopObserver.observe(sentinel);
  }

  function bindHistoryTopObserver(): void {
    historyTopObserver?.disconnect();
    historyTopObserver = null;
    if (historyRenderStart <= 0) return;
    const sentinel = historyList.querySelector<HTMLElement>('.ark-sp-log-load-more-item');
    const ObserverCtor = doc.defaultView?.IntersectionObserver;
    if (sentinel === null || typeof ObserverCtor !== 'function') return;
    historyTopObserver = new ObserverCtor(
      (entries) => {
        if (suppressAutoLoadMore || overlayMode !== 'history' || logViewMode !== 'ark') {
          return;
        }
        if (entries.some((entry) => entry.isIntersecting)) {
          prependEarlierHistoryBatch();
        }
      },
      { root: historyList, rootMargin: '80px 0px 0px 0px', threshold: 0.01 },
    );
    historyTopObserver.observe(sentinel);
  }

  function prependEarlierTavernBatch(targetIndex?: number): void {
    if (chatLogContext === null || tavernRenderStart <= 0) {
      return;
    }
    const msgs = chatLogContext.tavernMessages;
    const nextStart =
      targetIndex !== undefined
        ? Math.max(0, Math.min(tavernRenderStart, targetIndex))
        : Math.max(0, tavernRenderStart - LOG_WINDOW_BATCH_SIZE);
    if (nextStart >= tavernRenderStart) {
      return;
    }

    const prevScrollHeight = tavernList.scrollHeight;
    const prevScrollTop = tavernList.scrollTop;

    tavernList.querySelector('.ark-sp-log-load-more-item')?.remove();

    const frag = doc.createDocumentFragment();
    if (nextStart > 0) {
      frag.appendChild(createLoadMoreItem(nextStart, '楼层', () => prependEarlierTavernBatch()));
    }
    for (let i = nextStart; i < tavernRenderStart; i += 1) {
      const msg = msgs[i];
      if (msg !== undefined) {
        frag.appendChild(createTavernItemElement(msg));
      }
    }
    const firstExisting = tavernList.firstChild;
    if (firstExisting !== null) {
      tavernList.insertBefore(frag, firstExisting);
    } else {
      tavernList.appendChild(frag);
    }
    tavernRenderStart = nextStart;

    const delta = tavernList.scrollHeight - prevScrollHeight;
    if (delta > 0) {
      tavernList.scrollTop = prevScrollTop + delta;
    }
    bindTavernTopObserver();
  }

  function prependEarlierHistoryBatch(targetIndex?: number): void {
    if (historyRenderStart <= 0 || currentHistoryItems.length === 0) {
      return;
    }
    const nextStart =
      targetIndex !== undefined
        ? Math.max(0, Math.min(historyRenderStart, targetIndex))
        : Math.max(0, historyRenderStart - LOG_WINDOW_BATCH_SIZE);
    if (nextStart >= historyRenderStart) {
      return;
    }

    const prevScrollHeight = historyList.scrollHeight;
    const prevScrollTop = historyList.scrollTop;

    historyList.querySelector('.ark-sp-log-load-more-item')?.remove();

    const frag = doc.createDocumentFragment();
    if (nextStart > 0) {
      frag.appendChild(createLoadMoreItem(nextStart, '记录', () => prependEarlierHistoryBatch()));
    }
    for (let i = nextStart; i < historyRenderStart; i += 1) {
      const item = currentHistoryItems[i];
      if (item !== undefined) {
        frag.appendChild(createHistoryItemElement(item));
      }
    }
    const firstExisting = historyList.firstChild;
    if (firstExisting !== null) {
      historyList.insertBefore(frag, firstExisting);
    } else {
      historyList.appendChild(frag);
    }
    historyRenderStart = nextStart;

    const delta = historyList.scrollHeight - prevScrollHeight;
    if (delta > 0) {
      historyList.scrollTop = prevScrollTop + delta;
    }
    bindHistoryTopObserver();
  }

  function ensureTavernFloorLoadedAndScroll(mesId: number): void {
    if (chatLogContext === null) return;
    const idx = chatLogContext.tavernMessages.findIndex((m) => m.mesId === mesId);
    if (idx < 0) return;
    if (idx < tavernRenderStart) {
      prependEarlierTavernBatch(idx);
    }
    if (logViewMode === 'tavern' && overlayMode === 'history') {
      scrollActiveLogToTargetTop(mesId);
    }
  }

  tavernList.addEventListener('scroll', () => {
    if (
      !suppressAutoLoadMore &&
      overlayMode === 'history' &&
      logViewMode === 'tavern' &&
      tavernRenderStart > 0 &&
      tavernList.scrollTop <= 48
    ) {
      prependEarlierTavernBatch();
    }
  });

  historyList.addEventListener('scroll', () => {
    if (
      !suppressAutoLoadMore &&
      overlayMode === 'history' &&
      logViewMode === 'ark' &&
      historyRenderStart > 0 &&
      historyList.scrollTop <= 48
    ) {
      prependEarlierHistoryBatch();
    }
  });

  function setLogViewMode(mode: SkinLogViewMode): void {
    logViewMode = mode;
    const isArk = mode === 'ark';
    logArkTab.classList.toggle('ark-sp-set-on', isArk);
    logArkTab.setAttribute('aria-pressed', String(isArk));
    logTavernTab.classList.toggle('ark-sp-set-on', !isArk);
    logTavernTab.setAttribute('aria-pressed', String(!isArk));
    historyList.hidden = !isArk;
    tavernList.hidden = isArk;
    historyTip.textContent = isArk
      ? '点击任意一句立即跳回该帧'
      : '向上滚动浏览更早楼层；点击「未渲染 · 渲染」或右侧楼层确认后即可渲染并播放（不改写原消息）';
    if (overlayMode === 'history') {
      scrollActiveLogToTargetTop();
    }
  }

  logArkTab.addEventListener('click', (event) => {
    event.stopPropagation();
    setLogViewMode('ark');
  });
  logTavernTab.addEventListener('click', (event) => {
    event.stopPropagation();
    setLogViewMode('tavern');
  });

  function renderChatLogContext(): void {
    tavernTopObserver?.disconnect();
    tavernTopObserver = null;
    tavernList.replaceChildren();
    floorRailList.replaceChildren();
    tavernRenderStart = 0;
    pendingJumpFloor = null;
    pendingRedirectConfirm = false;
    syncRailConfirmUi();

    if (chatLogContext === null) {
      floorRail.hidden = true;
      if (redirectActiveBtn !== null) {
        redirectActiveBtn.hidden = true;
      }
      const empty = doc.createElement('li');
      empty.className = 'ark-sp-tavern-empty';
      empty.textContent = '当前为独立预览模式，暂无酒馆原消息流。';
      tavernList.appendChild(empty);
      return;
    }

    if (redirectActiveBtn !== null) {
      redirectActiveBtn.hidden = chatLogContext.activeMesId === null;
    }

    const totalMsgs = chatLogContext.tavernMessages.length;
    if (totalMsgs === 0) {
      const empty = doc.createElement('li');
      empty.className = 'ark-sp-tavern-empty';
      empty.textContent = '当前聊天暂无可读消息。';
      tavernList.appendChild(empty);
    } else {
      tavernRenderStart = Math.max(0, totalMsgs - LOG_WINDOW_BATCH_SIZE);
      const frag = doc.createDocumentFragment();
      if (tavernRenderStart > 0) {
        frag.appendChild(
          createLoadMoreItem(tavernRenderStart, '楼层', () => prependEarlierTavernBatch()),
        );
      }
      for (let i = tavernRenderStart; i < totalMsgs; i += 1) {
        const msg = chatLogContext.tavernMessages[i];
        if (msg !== undefined) {
          frag.appendChild(createTavernItemElement(msg));
        }
      }
      tavernList.appendChild(frag);
      bindTavernTopObserver();
    }

    floorRail.hidden = false;
    if (chatLogContext.renderedFloors.length === 0) {
      const hint = doc.createElement('div');
      hint.className = 'ark-sp-floor-rail-empty';
      hint.textContent = '暂无可播放楼层';
      floorRailList.appendChild(hint);
    } else {
      for (const item of chatLogContext.renderedFloors) {
        const isUncached = item.cached === false;
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'ark-sp-floor-rail-btn';
        btn.dataset.arkMesid = String(item.mesId);
        btn.title = isUncached
          ? `#${item.mesId} ${item.speaker}（未渲染，点击确认渲染并播放）：${item.preview}`
          : `#${item.mesId} ${item.speaker}（已渲染）：${item.preview}`;
        if (item.current) {
          btn.setAttribute('data-current', '');
        }
        if (isUncached) {
          btn.setAttribute('data-uncached', '');
        }
        const num = doc.createElement('span');
        num.className = 'ark-sp-floor-rail-num';
        num.textContent = `#${item.mesId}`;
        const who = doc.createElement('span');
        who.className = 'ark-sp-floor-rail-who';
        who.textContent = isUncached ? '未渲染' : item.speaker.slice(0, 5) || 'AI';
        btn.append(num, who);
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          ensureTavernFloorLoadedAndScroll(item.mesId);
          requestFloorJump(item);
        });
        floorRailList.appendChild(btn);
      }
    }

    if (overlayMode === 'history') {
      scrollActiveLogToTargetTop();
    }
  }

  // ===== 深炭黑 + #ffcf28 侧边设置抽屉（Preact + Signals 5-Tab 挂载岛） =====
  const settingsPanel = doc.createElement('aside');
  settingsPanel.className = 'ark-sp-settings';
  settingsPanel.setAttribute('aria-label', '播放器设置');
  settingsPanel.hidden = true;

  const settingsDrawer = mountSettingsDrawer(settingsPanel, {
    doc,
    initial: {
      preferences: DEFAULT_SKIN_PREFERENCES,
      extensionSettings: options.extensionSettings ?? null,
      ...(options.portraitOverrides !== undefined
        ? { portraitOverrides: options.portraitOverrides }
        : {}),
      ...(options.portraitCatalog !== undefined
        ? { portraitCatalog: options.portraitCatalog }
        : {}),
    },
    onClose: () => setOverlay('none'),
    onPreferencesChange: (next) => {
      applyPreferenceStyles(next);
      options.onPreferencesChange?.(next);
    },
    ...(options.onExtensionSettingsChange !== undefined
      ? { onExtensionSettingsChange: options.onExtensionSettingsChange }
      : {}),
    ...(options.onPortraitOverridesChange !== undefined
      ? { onPortraitOverridesChange: options.onPortraitOverridesChange }
      : {}),
    ...(options.onLoadPortraitCatalog !== undefined
      ? { onLoadPortraitCatalog: options.onLoadPortraitCatalog }
      : {}),
    ...(options.onUploadUserPortraitFile !== undefined
      ? { onUploadUserPortraitFile: options.onUploadUserPortraitFile }
      : {}),
    ...(options.onExportSidecarArchive !== undefined
      ? { onExportSidecarArchive: options.onExportSidecarArchive }
      : {}),
    ...(options.onImportSidecarArchive !== undefined
      ? { onImportSidecarArchive: options.onImportSidecarArchive }
      : {}),
    ...(options.onClearDirectorCache !== undefined
      ? { onClearDirectorCache: options.onClearDirectorCache }
      : {}),
    ...(options.onGetDiagnostics !== undefined
      ? { onGetDiagnostics: options.onGetDiagnostics }
      : {}),
    ...(options.onRefreshFloorButton !== undefined
      ? { onRefreshFloorButton: options.onRefreshFloorButton }
      : {}),
    ...(options.onCheckUpdates !== undefined ? { onCheckUpdates: options.onCheckUpdates } : {}),
    ...(options.onApplyUpdate !== undefined ? { onApplyUpdate: options.onApplyUpdate } : {}),
  });

  function applyPreferenceStyles(prefs: SkinPreferences): void {
    const nameFontSize = prefs.fontSize === 20 ? 24 : 30;
    element.style.setProperty('--ark-sp-story-font-size', `${prefs.fontSize}px`);
    element.style.setProperty('--ark-sp-story-name-size', `${nameFontSize}px`);
    element.style.setProperty(
      '--ark-sp-story-line-height',
      `${prefs.fontSize + prefs.lineSpace}px`,
    );
    progress.hidden = !prefs.showProgress;
    element.toggleAttribute('data-ui-motion-off', !prefs.uiMotion);
  }

  element.append(
    hitArea,
    hud,
    branch,
    caption,
    endDock,
    progress,
    streamBadge,
    restoreBtn,
    historyPanel,
    settingsPanel,
  );

  function setSpeaker(value: string | null): void {
    if (value === null || value.trim().length === 0) {
      speaker.textContent = '';
      speaker.setAttribute('data-narrator', '');
      return;
    }
    speaker.textContent = value;
    speaker.removeAttribute('data-narrator');
  }

  function setText(value: string): void {
    renderRichText(doc, text, value);
    text.scrollTop = 0;
  }

  function setRichRuns(runs: readonly RichRun[], opts?: { readonly incremental?: boolean }): void {
    if (opts?.incremental === true) {
      updateRichRunsIncremental(doc, text, runs);
      return;
    }
    renderRichRuns(doc, text, runs);
    text.scrollTop = 0;
  }

  function setCaptionVisible(visible: boolean): void {
    caption.hidden = !visible;
  }

  function setAdvance(done: boolean): void {
    if (done) {
      caption.setAttribute('data-done', '');
      advance.setAttribute('data-done', '');
    } else {
      caption.removeAttribute('data-done');
      advance.removeAttribute('data-done');
    }
  }

  function setAuto(on: boolean): void {
    auto.setAttribute('aria-pressed', String(on));
    auto.textContent = on ? '自动 ▶▶▶' : '自动 OFF';
  }

  function setPrevDisabled(disabled: boolean): void {
    prev.disabled = disabled;
  }

  function setSkipDisabled(disabled: boolean): void {
    skip.disabled = disabled;
  }

  function setProgress(label: string): void {
    progress.textContent = label;
  }

  function setStreamStatus(label: string | null, waiting = false): void {
    if (label === null || label.trim().length === 0) {
      streamBadge.textContent = '';
      streamBadge.hidden = true;
      streamBadge.removeAttribute('data-waiting');
      return;
    }
    streamBadge.textContent = label;
    streamBadge.hidden = false;
    streamBadge.toggleAttribute('data-waiting', waiting);
  }

  function setDecision(decision: SkinDecisionState | null): void {
    currentDecision = decision;
    choicesWrap.replaceChildren();
    if (decision === null || decision.options.length === 0) {
      branch.hidden = true;
      branch.removeAttribute('data-terminal');
      element.removeAttribute('data-choosing');
      return;
    }
    const useComposerBridge =
      decision.terminal === true && inlineComposerEnabled && options.onSendReply !== undefined;
    element.setAttribute('data-choosing', '');
    branch.toggleAttribute('data-terminal', decision.terminal === true);
    branchHint.textContent = useComposerBridge
      ? '— 选择回复（点击填入输入框 · 右侧按钮一键发送） —'
      : '— 做出选择 —';

    const TERMINAL_DEFAULT_LIMIT = 3;
    let expandedAll =
      decision.terminal !== true || decision.options.length <= TERMINAL_DEFAULT_LIMIT;

    const renderChoiceList = (): void => {
      choicesWrap.replaceChildren();
      const visibleCount = expandedAll
        ? decision.options.length
        : Math.min(TERMINAL_DEFAULT_LIMIT, decision.options.length);

      for (let index = 0; index < visibleCount; index += 1) {
        const opt = decision.options[index];
        if (opt === undefined) continue;
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'ark-sp-choice';
        btn.dataset.choiceIndex = String(index);
        const keyBadge = doc.createElement('span');
        keyBadge.className = 'ark-sp-choice-key';
        keyBadge.textContent = String(index + 1);
        const textSpan = doc.createElement('span');
        textSpan.className = 'ark-sp-choice-text';
        renderRichText(doc, textSpan, opt);
        btn.append(keyBadge, textSpan);

        if (useComposerBridge) {
          const row = doc.createElement('div');
          row.className = 'ark-sp-choice-row';
          btn.title = '点击填入下方输入框以编辑或发送';
          btn.addEventListener('click', (event) => {
            event.stopPropagation();
            composerCollapsed = false;
            syncComposerUi();
            composerInput.value = opt;
            composerInput.focus();
            try {
              composerInput.setSelectionRange(opt.length, opt.length);
            } catch {
              // 忽略非标准 DOM 环境的 setSelectionRange 差异
            }
          });

          const quickSend = doc.createElement('button');
          quickSend.type = 'button';
          quickSend.className = 'ark-sp-choice-send';
          quickSend.dataset.choiceIndex = String(index);
          quickSend.textContent = '发送 ▸';
          quickSend.title = '一键发送该选项';
          quickSend.setAttribute('aria-label', `一键发送：${opt}`);
          quickSend.disabled = composerBusy;
          quickSend.addEventListener('click', (event) => {
            event.stopPropagation();
            submitReplyText(opt);
          });

          row.append(btn, quickSend);
          choicesWrap.appendChild(row);
        } else {
          btn.addEventListener('click', (event) => {
            event.stopPropagation();
            options.onChoose?.(index, decision.values[index] ?? String(index + 1));
          });
          choicesWrap.appendChild(btn);
        }
      }

      const hiddenCount = decision.options.length - visibleCount;
      if (hiddenCount > 0) {
        const moreBtn = doc.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'ark-sp-choice-more';
        moreBtn.textContent = `展开其余 ${hiddenCount} 项选项 ▾`;
        moreBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          expandedAll = true;
          renderChoiceList();
        });
        choicesWrap.appendChild(moreBtn);
      }
    };

    renderChoiceList();
    branch.hidden = false;
  }

  function setHistory(items: readonly SkinHistoryItem[]): void {
    historyTopObserver?.disconnect();
    historyTopObserver = null;
    currentHistoryItems = items;
    historyList.replaceChildren();
    if (items.length === 0) {
      historyRenderStart = 0;
      return;
    }
    const currentIdx = items.findIndex((item) => item.current);
    const defaultStart = Math.max(0, items.length - LOG_WINDOW_BATCH_SIZE);
    historyRenderStart = currentIdx >= 0 && currentIdx < defaultStart ? currentIdx : defaultStart;

    const frag = doc.createDocumentFragment();
    if (historyRenderStart > 0) {
      frag.appendChild(
        createLoadMoreItem(historyRenderStart, '记录', () => prependEarlierHistoryBatch()),
      );
    }
    for (let i = historyRenderStart; i < items.length; i += 1) {
      const item = items[i];
      if (item !== undefined) {
        frag.appendChild(createHistoryItemElement(item));
      }
    }
    historyList.appendChild(frag);
    bindHistoryTopObserver();
    if (overlayMode === 'history' && logViewMode === 'ark') {
      scrollActiveLogToTargetTop();
    }
  }

  function setChatLogContext(ctx: SkinChatLogContext | null): void {
    chatLogContext = ctx;
    renderChatLogContext();
  }

  function refreshDiagnostics(): void {
    settingsDrawer.refreshDiagnostics();
  }

  function setOverlay(mode: SkinOverlayMode): void {
    overlayMode = mode;
    historyPanel.hidden = mode !== 'history';
    settingsPanel.hidden = mode !== 'settings';
    element.dataset.overlay = mode;
    if (mode !== 'history') {
      pendingJumpFloor = null;
      pendingRedirectConfirm = false;
      syncRailConfirmUi();
    }
    if (mode === 'history') {
      scrollActiveLogToTargetTop();
    } else if (mode === 'settings') {
      settingsDrawer.refreshDiagnostics();
    }
  }

  function getOverlay(): SkinOverlayMode {
    return overlayMode;
  }

  function setHiddenUi(hidden: boolean): void {
    if (hidden) {
      element.setAttribute('data-ui-hidden', '');
    } else {
      element.removeAttribute('data-ui-hidden');
    }
    restoreBtn.hidden = !hidden;
  }

  function setEnded(ended: boolean): void {
    isEnded = ended;
    if (ended) {
      standbyState = null;
    }
    syncComposerUi();
  }

  function setStandby(state: SkinStandbyState | null): void {
    standbyState = state;
    syncComposerUi();
  }

  function setInlineComposerEnabled(enabled: boolean): void {
    inlineComposerEnabled = enabled;
    syncComposerUi();
    if (currentDecision !== null) {
      setDecision(currentDecision);
    }
  }

  function setComposerBusy(busy: boolean, statusLabel?: string): void {
    composerBusy = busy;
    composerSendBtn.textContent = busy ? (statusLabel ?? '等待中…') : '发送';
    syncComposerUi();
    for (const btn of Array.from(
      choicesWrap.querySelectorAll<HTMLButtonElement>('.ark-sp-choice-send'),
    )) {
      btn.disabled = busy;
    }
  }

  function setComposerValue(value: string, focus = false): void {
    composerInput.value = value;
    if (focus) {
      composerCollapsed = false;
      syncComposerUi();
      composerInput.focus();
    }
  }

  function setPreferences(prefs: SkinPreferences): void {
    applyPreferenceStyles(prefs);
    settingsDrawer.store.setPreferences(prefs);
  }

  function setExtensionSettings(next: SkinExtensionSettings): void {
    settingsDrawer.store.setExtensionSettings(next);
  }

  function setPortraitOverrides(next: SkinPortraitOverrides): void {
    settingsDrawer.store.setPortraitOverrides(next);
  }

  function setPortraitCatalog(items: readonly SkinPortraitCharacterOption[]): void {
    settingsDrawer.store.setPortraitCatalog(items);
  }

  function setUpdateState(state: SkinUpdateState): void {
    if (settingsHudBtn !== null) {
      if (state.status === 'available') {
        settingsHudBtn.dataset.hasUpdate = 'true';
      } else {
        delete settingsHudBtn.dataset.hasUpdate;
      }
    }
    settingsDrawer.store.setUpdateState(state);
  }

  function setFullscreenState(active: boolean, visible = true): void {
    if (fullscreenBtn === null) {
      return;
    }
    fullscreenBtn.hidden = !visible;
    const label = active ? '退出全屏' : '进入全屏';
    fullscreenBtn.setAttribute('aria-label', label);
    fullscreenBtn.setAttribute('aria-pressed', String(active));
    fullscreenBtn.title = label;
    fullscreenBtn.dataset.fullscreen = active ? 'true' : 'false';
    fullscreenBtn.replaceChildren(
      createIconSvg(doc, active ? 'fullscreen-exit' : 'fullscreen-enter'),
    );
  }

  function setVisible(visible: boolean): void {
    element.hidden = !visible;
  }

  function dispose(): void {
    disconnectTopObservers();
    if (pendingScrollRaf !== null) {
      doc.defaultView?.cancelAnimationFrame?.(pendingScrollRaf);
      pendingScrollRaf = null;
    }
    settingsDrawer.unmount();
    element.remove();
  }

  setSpeaker(null);
  setAdvance(false);
  setPreferences(DEFAULT_SKIN_PREFERENCES);
  setLogViewMode('ark');
  renderChatLogContext();
  setOverlay('none');

  return {
    element,
    setSpeaker,
    setText,
    setRichRuns,
    setCaptionVisible,
    setAdvance,
    setAuto,
    setPrevDisabled,
    setSkipDisabled,
    setProgress,
    setStreamStatus,
    setDecision,
    setHistory,
    setChatLogContext,
    setLogViewMode,
    getLogViewMode: () => logViewMode,
    refreshDiagnostics,
    setOverlay,
    getOverlay,
    setHiddenUi,
    setEnded,
    setStandby,
    setInlineComposerEnabled,
    setComposerBusy,
    setComposerValue,
    setPreferences,
    setExtensionSettings,
    setPortraitOverrides,
    setPortraitCatalog,
    setUpdateState,
    setFullscreenState,
    setVisible,
    dispose,
  };
}
