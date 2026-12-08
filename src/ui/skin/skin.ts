/**
 * 正式 AVG 皮肤：顶部极简单顶栏（原创内联 SVG 图标）+ 底部双栏渐变对白栏 +
 * 居中 Decision 选项面板 + 全舞台半透明 LOG 历史层 + 侧边设置抽屉 + 纯画面恢复按钮。
 * 纯 DOM 结构，不持有业务状态；所有操作均通过注入回调通知控制器。
 */

import type { AssetCoverageSummary } from '../../core/director/runtime-catalog';
import type { RichRun } from '../../core/text/rich-text';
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
  let currentPrefs: SkinPreferences = { ...DEFAULT_SKIN_PREFERENCES };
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

  // ===== 深炭黑 + #ffcf28 侧边设置抽屉 =====
  const settingsPanel = doc.createElement('aside');
  settingsPanel.className = 'ark-sp-settings';
  settingsPanel.setAttribute('aria-label', '播放器设置');
  settingsPanel.hidden = true;

  const settingsHeader = doc.createElement('header');
  settingsHeader.className = 'ark-sp-drawer-head';
  const settingsTitle = doc.createElement('h2');
  settingsTitle.textContent = '播放器设置';
  const settingsClose = doc.createElement('button');
  settingsClose.type = 'button';
  settingsClose.className = 'ark-sp-drawer-close';
  settingsClose.textContent = '返回';
  settingsClose.addEventListener('click', (event) => {
    event.stopPropagation();
    setOverlay('none');
  });
  settingsHeader.append(settingsTitle, settingsClose);

  const settingsBody = doc.createElement('div');
  settingsBody.className = 'ark-sp-settings-body';

  const playbackPane = doc.createElement('div');
  playbackPane.className = 'ark-sp-settings-pane';
  settingsBody.appendChild(playbackPane);

  settingsPanel.append(settingsHeader, settingsBody);

  function emitPrefs(patch: Partial<SkinPreferences>): void {
    currentPrefs = { ...currentPrefs, ...patch };
    applyPreferenceStyles(currentPrefs);
    syncSettingsControls();
    options.onPreferencesChange?.(currentPrefs);
  }

  function makeChoiceRow<T extends string | number>(
    title: string,
    items: readonly { readonly value: T; readonly label: string }[],
    getCurrent: () => T,
    onPick: (value: T) => void,
  ): { row: HTMLElement; sync: () => void } {
    const row = doc.createElement('div');
    row.className = 'ark-sp-set-row';
    const label = doc.createElement('div');
    label.className = 'ark-sp-set-label';
    label.textContent = title;
    const group = doc.createElement('div');
    group.className = 'ark-sp-set-btns';
    const buttons: { btn: HTMLButtonElement; value: T }[] = [];
    for (const item of items) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        onPick(item.value);
      });
      group.appendChild(btn);
      buttons.push({ btn, value: item.value });
    }
    row.append(label, group);
    return {
      row,
      sync: () => {
        const cur = getCurrent();
        for (const entry of buttons) {
          const active = entry.value === cur;
          entry.btn.classList.toggle('ark-sp-set-on', active);
          entry.btn.setAttribute('aria-pressed', String(active));
        }
      },
    };
  }

  const settingSyncers: Array<() => void> = [];

  const fontRow = makeChoiceRow<20 | 24 | 28>(
    '字号',
    [
      { value: 20, label: '小 (20)' },
      { value: 24, label: '中 (24)' },
      { value: 28, label: '大 (28)' },
    ],
    () => currentPrefs.fontSize,
    (fontSize) => emitPrefs({ fontSize }),
  );
  const lineSpaceRow = makeChoiceRow<8 | 10 | 15>(
    '行距',
    [
      { value: 8, label: '窄 (8)' },
      { value: 10, label: '中 (10)' },
      { value: 15, label: '宽 (15)' },
    ],
    () => currentPrefs.lineSpace,
    (lineSpace) => emitPrefs({ lineSpace }),
  );
  const alphaRow = makeChoiceRow<25 | 50 | 75 | 100>(
    '暗角不透明度',
    [
      { value: 25, label: '25%' },
      { value: 50, label: '50%' },
      { value: 75, label: '75%' },
      { value: 100, label: '100%' },
    ],
    () => currentPrefs.dialogAlpha,
    (dialogAlpha) => emitPrefs({ dialogAlpha }),
  );
  const speedRow = makeChoiceRow<60 | 40 | 16 | 0>(
    '打字速度',
    [
      { value: 60, label: '慢' },
      { value: 40, label: '标准' },
      { value: 16, label: '快' },
      { value: 0, label: '立即' },
    ],
    () => currentPrefs.typeDelayMs,
    (typeDelayMs) => emitPrefs({ typeDelayMs }),
  );
  const autoRow = makeChoiceRow<0 | 1 | 2>(
    '自动档位',
    [
      { value: 0, label: '1 档' },
      { value: 1, label: '2 档' },
      { value: 2, label: '3 档' },
    ],
    () => currentPrefs.autoSpeedLevel,
    (autoSpeedLevel) => emitPrefs({ autoSpeedLevel }),
  );
  const audioMuteRow = makeChoiceRow<'on' | 'off'>(
    '音频静音',
    [
      { value: 'on', label: '声音开' },
      { value: 'off', label: '静音' },
    ],
    () => (currentPrefs.muted ? 'off' : 'on'),
    (val) => emitPrefs({ muted: val === 'off' }),
  );
  const progressRow = makeChoiceRow<'on' | 'off'>(
    '进度角标',
    [
      { value: 'on', label: '显示' },
      { value: 'off', label: '隐藏' },
    ],
    () => (currentPrefs.showProgress ? 'on' : 'off'),
    (val) => emitPrefs({ showProgress: val === 'on' }),
  );
  const motionRow = makeChoiceRow<'on' | 'off'>(
    '界面动效',
    [
      { value: 'on', label: '开启' },
      { value: 'off', label: '关闭' },
    ],
    () => (currentPrefs.uiMotion ? 'on' : 'off'),
    (val) => emitPrefs({ uiMotion: val === 'on' }),
  );
  const mobileLandscapeRow = makeChoiceRow<'on' | 'off'>(
    '移动端自动横屏',
    [
      { value: 'on', label: '开启' },
      { value: 'off', label: '关闭' },
    ],
    () => (currentPrefs.mobileAutoLandscape ? 'on' : 'off'),
    (val) => emitPrefs({ mobileAutoLandscape: val === 'on' }),
  );

  for (const item of [
    fontRow,
    lineSpaceRow,
    alphaRow,
    speedRow,
    autoRow,
    audioMuteRow,
    progressRow,
    motionRow,
    mobileLandscapeRow,
  ]) {
    playbackPane.appendChild(item.row);
    settingSyncers.push(item.sync);
  }

  function makeVolumeSlider(
    title: string,
    getVal: () => number,
    onChange: (val: number) => void,
  ): void {
    const row = doc.createElement('label');
    row.className = 'ark-sp-set-slider';
    const top = doc.createElement('div');
    top.className = 'ark-sp-set-label';
    const nameSpan = doc.createElement('span');
    nameSpan.textContent = title;
    const valSpan = doc.createElement('span');
    top.append(nameSpan, valSpan);
    const input = doc.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '100';
    input.step = '5';
    input.addEventListener('input', () => {
      onChange(Number(input.value) / 100);
    });
    row.append(top, input);
    playbackPane.appendChild(row);
    settingSyncers.push(() => {
      const pct = Math.round(getVal() * 100);
      input.value = String(pct);
      valSpan.textContent = `${pct}%`;
    });
  }

  makeVolumeSlider(
    'BGM 音量',
    () => currentPrefs.bgmVolume,
    (bgmVolume) => emitPrefs({ bgmVolume }),
  );
  makeVolumeSlider(
    'SFX 音量',
    () => currentPrefs.sfxVolume,
    (sfxVolume) => emitPrefs({ sfxVolume }),
  );

  // ===== AI 导演与酒馆扩展配置 + 运行诊断（收束到播放器设置三 Tab 抽屉内） =====
  let currentExtSettings: SkinExtensionSettings | null =
    options.extensionSettings !== undefined ? { ...options.extensionSettings } : null;
  let currentPortraitOverrides: SkinPortraitOverrides = {
    ...(options.portraitOverrides?.userCustomPortraitId
      ? { userCustomPortraitId: options.portraitOverrides.userCustomPortraitId }
      : {}),
    characterLocks: { ...(options.portraitOverrides?.characterLocks ?? {}) },
  };
  let portraitCatalog: readonly SkinPortraitCharacterOption[] = options.portraitCatalog
    ? [...options.portraitCatalog]
    : [];
  let syncPortraitOverridesUi: (() => void) | null = null;
  let syncPortraitCatalogUi: (() => void) | null = null;
  const extSyncers: Array<() => void> = [];
  let renderDiagnosticsPane: (() => void) | null = null;
  let syncUpdateStateUi: ((state: SkinUpdateState) => void) | null = null;
  let currentUpdateState: SkinUpdateState = {
    status: 'idle',
    currentVersion: '0.0.0-dev',
  };

  function emitExtSettings(patch: Partial<SkinExtensionSettings>): void {
    if (currentExtSettings === null) {
      return;
    }
    currentExtSettings = { ...currentExtSettings, ...patch };
    for (const sync of extSyncers) {
      sync();
    }
    options.onExtensionSettingsChange?.(currentExtSettings);
  }

  if (currentExtSettings !== null) {
    const tabBar = doc.createElement('div');
    tabBar.className = 'ark-sp-set-tabs';
    tabBar.setAttribute('role', 'tablist');

    const playbackTabBtn = doc.createElement('button');
    playbackTabBtn.type = 'button';
    playbackTabBtn.className = 'ark-sp-set-tab ark-sp-set-on';
    playbackTabBtn.dataset.arkSettingsTab = 'playback';
    playbackTabBtn.textContent = '播放设置';

    const directorTabBtn = doc.createElement('button');
    directorTabBtn.type = 'button';
    directorTabBtn.className = 'ark-sp-set-tab';
    directorTabBtn.dataset.arkSettingsTab = 'director';
    directorTabBtn.textContent = 'AI 导演配置';

    const diagTabBtn = doc.createElement('button');
    diagTabBtn.type = 'button';
    diagTabBtn.className = 'ark-sp-set-tab';
    diagTabBtn.dataset.arkSettingsTab = 'diagnostics';
    diagTabBtn.textContent = '运行诊断';

    tabBar.append(playbackTabBtn, directorTabBtn, diagTabBtn);
    settingsPanel.insertBefore(tabBar, settingsBody);

    const extSection = doc.createElement('div');
    extSection.className = 'ark-sp-settings-pane ark-sp-set-section';
    extSection.hidden = true;

    const diagSection = doc.createElement('div');
    diagSection.className = 'ark-sp-settings-pane ark-sp-diag-section';
    diagSection.hidden = true;

    const switchTab = (tab: 'playback' | 'director' | 'diagnostics'): void => {
      playbackPane.hidden = tab !== 'playback';
      extSection.hidden = tab !== 'director';
      diagSection.hidden = tab !== 'diagnostics';
      playbackTabBtn.classList.toggle('ark-sp-set-on', tab === 'playback');
      directorTabBtn.classList.toggle('ark-sp-set-on', tab === 'director');
      diagTabBtn.classList.toggle('ark-sp-set-on', tab === 'diagnostics');
      if (tab === 'diagnostics') {
        renderDiagnosticsPane?.();
      }
    };
    playbackTabBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      switchTab('playback');
    });
    directorTabBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      switchTab('director');
    });
    diagTabBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      switchTab('diagnostics');
    });

    const extHeading = doc.createElement('div');
    extHeading.className = 'ark-sp-set-heading';
    extHeading.textContent = '模型、触发时机与酒馆扩展配置';
    extSection.appendChild(extHeading);

    const triggerRow = makeChoiceRow<'manual' | 'auto_prefetch' | 'auto_play'>(
      '导演触发模式',
      [
        { value: 'manual', label: '手动按需' },
        { value: 'auto_prefetch', label: '后台预导演' },
        { value: 'auto_play', label: '自动全屏' },
      ],
      () => currentExtSettings?.triggerMode ?? 'manual',
      (triggerMode) => emitExtSettings({ triggerMode }),
    );
    const modeRow = makeChoiceRow<'d0' | 'full'>(
      '索引模式',
      [
        { value: 'd0', label: '零字典两阶段 (d0·默认)' },
        { value: 'full', label: '全量直出 (full)' },
      ],
      () => (currentExtSettings?.indexMode === 'full' ? 'full' : 'd0'),
      (indexMode) =>
        emitExtSettings({
          indexMode,
          maxAgentTurns: indexMode === 'full' ? 1 : 30,
        }),
    );
    const modeNote = doc.createElement('div');
    modeNote.className = 'ark-sp-set-hint ark-sp-set-note';
    modeNote.textContent =
      'DeepSeek 官方等按 Token 计费 API 推荐「d0 零字典两阶段」（短楼单阶段直出、长楼自动先探索再清历史写稿，高命中 KV Cache）；按调用次数计额的反代可选「全量直出 (full)」（默认 1 轮直出）。';
    modeRow.row.appendChild(modeNote);
    const prtsWikiRow = makeChoiceRow<'on' | 'off'>(
      'PRTS Wiki 未标素材检索',
      [
        { value: 'on', label: '开启' },
        { value: 'off', label: '关闭' },
      ],
      () => (currentExtSettings?.enablePrtsWikiSearch !== false ? 'on' : 'off'),
      (val) => emitExtSettings({ enablePrtsWikiSearch: val === 'on' }),
    );
    const prtsRow = makeChoiceRow<'on' | 'off'>(
      'PRTS 线上资产',
      [
        { value: 'on', label: '开启' },
        { value: 'off', label: '仅本地/占位' },
      ],
      () => (currentExtSettings?.prtsOnlineAssets !== false ? 'on' : 'off'),
      (val) => emitExtSettings({ prtsOnlineAssets: val === 'on' }),
    );
    const macroRow = makeChoiceRow<'on' | 'off'>(
      '{{user}} 宏绑定',
      [
        { value: 'on', label: '自动绑定' },
        { value: 'off', label: '默认博士' },
      ],
      () => (currentExtSettings?.bindUserMacro !== false ? 'on' : 'off'),
      (val) => emitExtSettings({ bindUserMacro: val === 'on' }),
    );
    const toastRow = makeChoiceRow<'on' | 'off'>(
      '启动提示 Toast',
      [
        { value: 'on', label: '开启' },
        { value: 'off', label: '关闭' },
      ],
      () => (currentExtSettings?.showBootToast !== false ? 'on' : 'off'),
      (val) => emitExtSettings({ showBootToast: val === 'on' }),
    );
    const debugRow = makeChoiceRow<'off' | 'on'>(
      '详细调试日志',
      [
        { value: 'off', label: '标准' },
        { value: 'on', label: '详细 (debug)' },
      ],
      () => (currentExtSettings?.debugLogs === true ? 'on' : 'off'),
      (val) => emitExtSettings({ debugLogs: val === 'on' }),
    );
    const worldbookModeRow = makeChoiceRow<'annotate' | 'lock' | 'off'>(
      '世界书立绘形态联动',
      [
        { value: 'annotate', label: '软标注(默认)' },
        { value: 'lock', label: '直接锁定' },
        { value: 'off', label: '关闭' },
      ],
      () => currentExtSettings?.worldbookPortraitMode ?? 'annotate',
      (val) => emitExtSettings({ worldbookPortraitMode: val }),
    );
    const reasoningEffortRow = makeChoiceRow<'' | 'low' | 'high' | 'max'>(
      '全局思考深度（作用于全会话所有阶段）',
      [
        { value: '', label: '默认(不传)' },
        { value: 'low', label: 'low' },
        { value: 'high', label: 'high' },
        { value: 'max', label: 'max' },
      ],
      () => currentExtSettings?.reasoningEffort ?? '',
      (val) => emitExtSettings({ reasoningEffort: val }),
    );

    const streamingPlaybackRow = makeChoiceRow<'on' | 'off'>(
      '流式边写边播',
      [
        { value: 'on', label: '开启(首批先播)' },
        { value: 'off', label: '关闭(整楼写完再播)' },
      ],
      () => (currentExtSettings?.streamingPlayback !== false ? 'on' : 'off'),
      (val) => emitExtSettings({ streamingPlayback: val === 'on' }),
    );
    const streamingNote = doc.createElement('div');
    streamingNote.className = 'ark-sp-set-hint ark-sp-set-note';
    streamingNote.textContent =
      '开启后长楼阶段二第 1 批出稿即刻开播，后台继续无闪烁追加后续批次；若希望等全楼编完再统一开播可关闭。';
    streamingPlaybackRow.row.appendChild(streamingNote);

    const experimentalLintRow = makeChoiceRow<'off' | 'on'>(
      '实验：演出审查',
      [
        { value: 'off', label: '关闭(默认)' },
        { value: 'on', label: '开启(Warning 返工)' },
      ],
      () => (currentExtSettings?.experimentalStagingLint === true ? 'on' : 'off'),
      (val) => emitExtSettings({ experimentalStagingLint: val === 'on' }),
    );
    const experimentalLintNote = doc.createElement('div');
    experimentalLintNote.className = 'ark-sp-set-hint ark-sp-set-note';
    experimentalLintNote.textContent =
      '实验项（默认关闭）：格式/结构 Error 始终自动修复；开启后在每批进入流式播放前额外检查暗幕/震动/精神冲击未闭合、连续 14 拍画面僵死、漏行、无效预设与未闭合斜体星号，发现问题最多返工 1 轮（不干涉人物站位创意）。';
    experimentalLintRow.row.appendChild(experimentalLintNote);

    for (const item of [
      triggerRow,
      modeRow,
      streamingPlaybackRow,
      experimentalLintRow,
      worldbookModeRow,
      reasoningEffortRow,
      prtsWikiRow,
      prtsRow,
      macroRow,
      toastRow,
      debugRow,
    ]) {
      extSection.appendChild(item.row);
      extSyncers.push(item.sync);
    }

    function makeTextField(
      title: string,
      fieldName: string,
      inputType: 'text' | 'password',
      placeholder: string,
      getVal: () => string,
      onCommit: (val: string) => void,
    ): void {
      const row = doc.createElement('label');
      row.className = 'ark-sp-set-row';
      const label = doc.createElement('div');
      label.className = 'ark-sp-set-label';
      label.textContent = title;
      const input = doc.createElement('input');
      input.type = inputType;
      input.className = 'ark-sp-set-input';
      input.dataset.arkSetting = fieldName;
      input.placeholder = placeholder;
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.addEventListener('click', (event) => event.stopPropagation());
      input.addEventListener('change', () => {
        onCommit(input.value.trim());
      });
      row.append(label, input);
      extSection.appendChild(row);
      extSyncers.push(() => {
        const nextVal = getVal();
        if (input.value !== nextVal) {
          input.value = nextVal;
        }
      });
    }

    makeTextField(
      'API Base URL（直连或代理地址）',
      'apiBase',
      'text',
      'https://api.deepseek.com',
      () => currentExtSettings?.apiBase ?? '',
      (apiBase) => emitExtSettings({ apiBase: apiBase || 'https://api.deepseek.com' }),
    );
    makeTextField(
      '模型名称（Model）',
      'model',
      'text',
      'deepseek-flash',
      () => currentExtSettings?.model ?? '',
      (model) => emitExtSettings({ model: model || 'deepseek-flash' }),
    );
    makeTextField(
      'API Key（写入全局设置时自动混淆存储）',
      'apiKey',
      'password',
      'sk-...（本地代理可留空）',
      () => currentExtSettings?.apiKey ?? '',
      (apiKey) => emitExtSettings({ apiKey }),
    );
    makeTextField(
      '最大 Agent 调用轮次（1–100，默认 30）',
      'maxAgentTurns',
      'text',
      '30',
      () => String(currentExtSettings?.maxAgentTurns ?? 30),
      (raw) => {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed)) {
          emitExtSettings({ maxAgentTurns: Math.min(100, Math.max(1, parsed)) });
        }
      },
    );
    makeTextField(
      '上下文预算上限 Tokens（默认 400000，需不超模型服务端上限）',
      'maxContextTokens',
      'text',
      '400000',
      () => String(currentExtSettings?.maxContextTokens ?? 400000),
      (raw) => {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed)) {
          emitExtSettings({ maxContextTokens: Math.min(1000000, Math.max(8000, parsed)) });
        }
      },
    );
    makeTextField(
      '单次输出上限 max_tokens（留空或 0 = 不限制，默认不传该字段）',
      'maxOutputTokens',
      'text',
      '留空或 0 表示不限制',
      () => {
        const val = currentExtSettings?.maxOutputTokens ?? 0;
        return val > 0 ? String(val) : '';
      },
      (raw) => {
        if (raw.length === 0) {
          emitExtSettings({ maxOutputTokens: 0 });
          return;
        }
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed)) {
          emitExtSettings({
            maxOutputTokens: parsed <= 0 ? 0 : Math.min(384000, Math.max(256, parsed)),
          });
        }
      },
    );
    makeTextField(
      '双阶段起切字数阈值（默认 6000：≤6000 字单阶段直出，>6000 字先探索规划再清历史写稿；0=始终双阶段）',
      'twoStageThresholdChars',
      'text',
      '6000',
      () => String(currentExtSettings?.twoStageThresholdChars ?? 6000),
      (raw) => {
        if (raw.length === 0) {
          emitExtSettings({ twoStageThresholdChars: 6000 });
          return;
        }
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed)) {
          emitExtSettings({
            twoStageThresholdChars: Math.min(100000, Math.max(0, parsed)),
          });
        }
      },
    );

    // ===== 本聊立绘自定义与角色锁定（本地图片上传 + 中文名搜索形态点选 + 高级折叠兜底） =====
    if (options.onPortraitOverridesChange !== undefined) {
      const overrideHeading = doc.createElement('div');
      overrideHeading.className = 'ark-sp-set-heading';
      overrideHeading.textContent = '本聊立绘锁定与主角外观（仅作用于当前聊天）';
      extSection.appendChild(overrideHeading);

      const overrideHint = doc.createElement('div');
      overrideHint.className = 'ark-sp-set-hint';

      let catalogLoading = false;
      let catalogLoaded = portraitCatalog.length > 0;
      let selectedCharacter: SkinPortraitCharacterOption | null = null;
      let pendingUploadTargetChar: string | null = null;

      const isDirectImageUrl = (value: string): boolean =>
        /^(?:https?:\/\/|data:image\/|\/|blob:)/iu.test(value.trim());

      const findCatalogFormMeta = (
        packId: string,
      ): {
        readonly charName: string;
        readonly label: string;
        readonly previewUrl: string | null;
      } | null => {
        const lower = packId.trim().toLowerCase();
        if (lower.length === 0) return null;
        for (const ch of portraitCatalog) {
          for (const form of ch.forms) {
            if (form.packId.toLowerCase() === lower) {
              return { charName: ch.name, label: form.label, previewUrl: form.previewUrl };
            }
          }
        }
        return null;
      };

      const describeBoundPortrait = (
        raw: string,
      ): { readonly text: string; readonly previewUrl: string | null } => {
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
          return { text: '默认：按博士 / 无立绘规则', previewUrl: null };
        }
        if (trimmed.startsWith('/user/files/')) {
          return { text: '本地上传图片（酒馆持久化文件）', previewUrl: trimmed };
        }
        if (trimmed.startsWith('data:image/')) {
          return { text: '本地上传图片（本聊内嵌保存）', previewUrl: trimmed };
        }
        if (isDirectImageUrl(trimmed)) {
          return { text: '自定义图片链接', previewUrl: trimmed };
        }
        const meta = findCatalogFormMeta(trimmed);
        if (meta !== null) {
          return { text: `${meta.charName} · ${meta.label}`, previewUrl: meta.previewUrl };
        }
        return { text: trimmed, previewUrl: null };
      };

      const uploadPortraitFile = async (file: File): Promise<SkinUploadedPortraitResult> => {
        if (options.onUploadUserPortraitFile !== undefined) {
          return await Promise.resolve(options.onUploadUserPortraitFile(file));
        }
        if (typeof FileReader !== 'undefined') {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
                resolve(reader.result);
              } else {
                reject(new Error('所选文件不是有效的图片'));
              }
            };
            reader.onerror = () => reject(new Error('读取本地图片失败'));
            reader.readAsDataURL(file);
          });
          return { url: dataUrl, storage: 'data-url' };
        }
        throw new Error('当前环境不支持读取本地图片');
      };

      const emitPortraitOverrides = (next: SkinPortraitOverrides, tip: string): void => {
        currentPortraitOverrides = {
          ...(next.userCustomPortraitId ? { userCustomPortraitId: next.userCustomPortraitId } : {}),
          characterLocks: { ...next.characterLocks },
        };
        syncPortraitOverridesUi?.();
        void Promise.resolve(options.onPortraitOverridesChange?.(currentPortraitOverrides))
          .then(() => {
            overrideHint.textContent = tip;
          })
          .catch(() => {
            overrideHint.textContent = '保存立绘锁定失败';
          });
      };

      const ensurePortraitCatalogLoaded = (): void => {
        if (catalogLoaded || catalogLoading || options.onLoadPortraitCatalog === undefined) {
          return;
        }
        catalogLoading = true;
        overrideHint.textContent = '正在加载干员/NPC 立绘目录…';
        void Promise.resolve(options.onLoadPortraitCatalog())
          .then((items) => {
            portraitCatalog = [...items];
            catalogLoaded = true;
            catalogLoading = false;
            overrideHint.textContent = '';
            syncPortraitCatalogUi?.();
          })
          .catch(() => {
            catalogLoading = false;
            overrideHint.textContent = '加载立绘目录失败，可展开下方高级栏手动绑定';
          });
      };

      // ----- 1. {{user}} 专属立绘（本地上传持久化 + 缩略图预览） -----
      const userRow = doc.createElement('div');
      userRow.className = 'ark-sp-set-row';
      const userLabel = doc.createElement('div');
      userLabel.className = 'ark-sp-set-label';
      userLabel.textContent = '{{user}} 专属立绘（主角外观）';

      const userCard = doc.createElement('div');
      userCard.className = 'ark-sp-portrait-user-card';

      const userThumb = doc.createElement('div');
      userThumb.className = 'ark-sp-portrait-thumb';
      userThumb.dataset.arkPortraitPreview = 'user';

      const userMetaWrap = doc.createElement('div');
      userMetaWrap.className = 'ark-sp-portrait-user-meta';

      const userStatusText = doc.createElement('div');
      userStatusText.className = 'ark-sp-portrait-user-status';

      const userActions = doc.createElement('div');
      userActions.className = 'ark-sp-portrait-user-actions';

      const userFileInput = doc.createElement('input');
      userFileInput.type = 'file';
      userFileInput.accept = 'image/png,image/webp,image/jpeg,image/gif';
      userFileInput.hidden = true;
      userFileInput.dataset.arkPortraitUpload = 'user';

      const userUploadBtn = doc.createElement('button');
      userUploadBtn.type = 'button';
      userUploadBtn.className = 'ark-sp-set-action';
      userUploadBtn.dataset.arkAction = 'upload-user-portrait';
      userUploadBtn.textContent = '上传本地图片';
      userUploadBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        userFileInput.click();
      });

      const userClearBtn = doc.createElement('button');
      userClearBtn.type = 'button';
      userClearBtn.className = 'ark-sp-override-rm';
      userClearBtn.dataset.arkAction = 'clear-user-portrait';
      userClearBtn.textContent = '恢复默认';
      userClearBtn.hidden = true;
      userClearBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        emitPortraitOverrides(
          {
            characterLocks: { ...currentPortraitOverrides.characterLocks },
          },
          '已恢复 {{user}} 默认立绘规则（重播或下一楼生效）',
        );
      });

      userFileInput.addEventListener('change', () => {
        const file = userFileInput.files?.[0];
        userFileInput.value = '';
        if (!file) return;
        userUploadBtn.disabled = true;
        overrideHint.textContent = '正在处理并保存本地立绘图片…';
        void uploadPortraitFile(file)
          .then((res) => {
            const storageLabel =
              res.storage === 'tavern-files'
                ? '已持久化到酒馆文件目录'
                : '已压缩并内嵌保存到本聊存档';
            emitPortraitOverrides(
              {
                userCustomPortraitId: res.url,
                characterLocks: { ...currentPortraitOverrides.characterLocks },
              },
              `已保存 {{user}} 专属立绘（${storageLabel}，重播或下一楼生效）`,
            );
          })
          .catch((err) => {
            overrideHint.textContent = `上传失败：${err instanceof Error ? err.message : String(err)}`;
          })
          .finally(() => {
            userUploadBtn.disabled = false;
          });
      });

      userActions.append(userUploadBtn, userClearBtn, userFileInput);
      userMetaWrap.append(userStatusText, userActions);
      userCard.append(userThumb, userMetaWrap);

      // 折叠高级兜底：仍保留手动填入 packId / URL，避免普通用户困惑
      const userAdvDetails = doc.createElement('details');
      userAdvDetails.className = 'ark-sp-override-advanced';
      userAdvDetails.addEventListener('click', (event) => event.stopPropagation());
      const userAdvSummary = doc.createElement('summary');
      userAdvSummary.textContent = '高级：手动填写立绘 ID 或外链 URL';
      const userBar = doc.createElement('div');
      userBar.className = 'ark-sp-override-bar';
      const userInput = doc.createElement('input');
      userInput.type = 'text';
      userInput.className = 'ark-sp-set-input';
      userInput.dataset.arkPortraitOverride = 'user';
      userInput.placeholder = '如 avg_npc_048 或 https://.../portrait.png';
      userInput.spellcheck = false;
      userInput.addEventListener('click', (event) => event.stopPropagation());
      const userSaveBtn = doc.createElement('button');
      userSaveBtn.type = 'button';
      userSaveBtn.className = 'ark-sp-set-action';
      userSaveBtn.dataset.arkAction = 'save-user-portrait';
      userSaveBtn.textContent = '保存';
      userSaveBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const val = userInput.value.trim();
        emitPortraitOverrides(
          {
            ...(val.length > 0 ? { userCustomPortraitId: val } : {}),
            characterLocks: { ...currentPortraitOverrides.characterLocks },
          },
          val.length > 0 ? `已保存玩家专属立绘：${val}` : '已清除玩家专属立绘（恢复默认规则）',
        );
      });
      userBar.append(userInput, userSaveBtn);
      userAdvDetails.append(userAdvSummary, userBar);

      userRow.append(userLabel, userCard, userAdvDetails);
      extSection.appendChild(userRow);

      // ----- 2. 角色立绘锁定（中文名搜索 + 缩略图形态卡片点选 + OC 上传/无立绘） -----
      const lockAddRow = doc.createElement('div');
      lockAddRow.className = 'ark-sp-set-row';
      const lockAddLabel = doc.createElement('div');
      lockAddLabel.className = 'ark-sp-set-label';
      lockAddLabel.textContent =
        '角色立绘锁定（按中文名搜索立绘形态，或绑定本地图片 / 强制无立绘）';

      const charSearchInput = doc.createElement('input');
      charSearchInput.type = 'search';
      charSearchInput.className = 'ark-sp-set-input';
      charSearchInput.dataset.arkPortraitLock = 'search';
      charSearchInput.placeholder = '搜索角色名或别称（如 苇草、阿米娅、凯尔希），或输入 OC 名…';
      charSearchInput.autocomplete = 'off';
      charSearchInput.spellcheck = false;
      charSearchInput.addEventListener('click', (event) => event.stopPropagation());

      const charUploadFileInput = doc.createElement('input');
      charUploadFileInput.type = 'file';
      charUploadFileInput.accept = 'image/png,image/webp,image/jpeg,image/gif';
      charUploadFileInput.hidden = true;
      charUploadFileInput.dataset.arkPortraitUpload = 'character';
      charUploadFileInput.addEventListener('change', () => {
        const file = charUploadFileInput.files?.[0];
        const targetChar = pendingUploadTargetChar;
        charUploadFileInput.value = '';
        pendingUploadTargetChar = null;
        if (!file || !targetChar) return;
        overrideHint.textContent = `正在为「${targetChar}」保存本地立绘图片…`;
        void uploadPortraitFile(file)
          .then((res) => {
            const nextLocks: Record<string, SkinPortraitLock> = {
              ...currentPortraitOverrides.characterLocks,
              [targetChar]: { mode: 'bind', packId: res.url },
            };
            selectedCharacter = null;
            charSearchInput.value = '';
            renderCharacterSearchResults();
            renderCharacterFormPicker();
            emitPortraitOverrides(
              {
                ...(currentPortraitOverrides.userCustomPortraitId
                  ? { userCustomPortraitId: currentPortraitOverrides.userCustomPortraitId }
                  : {}),
                characterLocks: nextLocks,
              },
              `已为「${targetChar}」绑定本地上传立绘（重播或下一楼生效）`,
            );
          })
          .catch((err) => {
            overrideHint.textContent = `上传失败：${err instanceof Error ? err.message : String(err)}`;
          });
      });

      const searchResultsBox = doc.createElement('div');
      searchResultsBox.className = 'ark-sp-portrait-search-results';
      searchResultsBox.hidden = true;

      const formPickerBox = doc.createElement('div');
      formPickerBox.className = 'ark-sp-portrait-form-picker';
      formPickerBox.hidden = true;

      const bindCharacterLock = (
        charName: string,
        rule: SkinPortraitLock,
        labelText: string,
      ): void => {
        const nextLocks: Record<string, SkinPortraitLock> = {
          ...currentPortraitOverrides.characterLocks,
          [charName]: rule,
        };
        selectedCharacter = null;
        charSearchInput.value = '';
        renderCharacterSearchResults();
        renderCharacterFormPicker();
        emitPortraitOverrides(
          {
            ...(currentPortraitOverrides.userCustomPortraitId
              ? { userCustomPortraitId: currentPortraitOverrides.userCustomPortraitId }
              : {}),
            characterLocks: nextLocks,
          },
          `已锁定「${charName}」→ ${labelText}（重播或下一楼生效）`,
        );
      };

      const renderThumbContent = (
        container: HTMLElement,
        previewUrl: string | null,
        fallbackText: string,
      ): void => {
        container.replaceChildren();
        if (previewUrl !== null && previewUrl.length > 0) {
          const img = doc.createElement('img');
          img.src = previewUrl;
          img.alt = fallbackText;
          img.loading = 'lazy';
          img.className = 'ark-sp-portrait-thumb-img';
          img.addEventListener('error', () => {
            container.replaceChildren();
            const span = doc.createElement('span');
            span.className = 'ark-sp-portrait-thumb-fallback';
            span.textContent = fallbackText;
            container.appendChild(span);
          });
          container.appendChild(img);
          return;
        }
        const span = doc.createElement('span');
        span.className = 'ark-sp-portrait-thumb-fallback';
        span.textContent = fallbackText;
        container.appendChild(span);
      };

      const renderCharacterFormPicker = (): void => {
        formPickerBox.replaceChildren();
        const ch = selectedCharacter;
        if (ch === null) {
          formPickerBox.hidden = true;
          return;
        }
        formPickerBox.hidden = false;

        const head = doc.createElement('div');
        head.className = 'ark-sp-portrait-picker-head';
        const title = doc.createElement('span');
        title.textContent = `选择「${ch.name}」的立绘形态`;
        const closePickerBtn = doc.createElement('button');
        closePickerBtn.type = 'button';
        closePickerBtn.className = 'ark-sp-override-rm';
        closePickerBtn.textContent = '收起';
        closePickerBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          selectedCharacter = null;
          renderCharacterFormPicker();
        });
        head.append(title, closePickerBtn);

        const grid = doc.createElement('div');
        grid.className = 'ark-sp-portrait-form-grid';
        const existingLock = currentPortraitOverrides.characterLocks[ch.name];

        for (const form of ch.forms) {
          const card = doc.createElement('button');
          card.type = 'button';
          card.className = 'ark-sp-portrait-form-card';
          card.dataset.arkFormPack = form.packId;
          if (existingLock?.mode === 'bind' && existingLock.packId === form.packId) {
            card.classList.add('ark-sp-set-on');
          }
          const thumb = doc.createElement('div');
          thumb.className = 'ark-sp-portrait-form-thumb';
          renderThumbContent(thumb, form.previewUrl, ch.name.slice(0, 2));
          const lbl = doc.createElement('span');
          lbl.className = 'ark-sp-portrait-form-label';
          lbl.textContent = form.label;
          card.append(thumb, lbl);
          card.addEventListener('click', (event) => {
            event.stopPropagation();
            bindCharacterLock(ch.name, { mode: 'bind', packId: form.packId }, form.label);
          });
          grid.appendChild(card);
        }

        const noneCard = doc.createElement('button');
        noneCard.type = 'button';
        noneCard.className = 'ark-sp-portrait-form-card ark-sp-portrait-form-special';
        noneCard.dataset.arkFormMode = 'none';
        if (existingLock?.mode === 'none') {
          noneCard.classList.add('ark-sp-set-on');
        }
        const noneThumb = doc.createElement('div');
        noneThumb.className = 'ark-sp-portrait-form-thumb';
        renderThumbContent(noneThumb, null, '无');
        const noneLbl = doc.createElement('span');
        noneLbl.className = 'ark-sp-portrait-form-label';
        noneLbl.textContent = '强制无立绘';
        noneCard.append(noneThumb, noneLbl);
        noneCard.addEventListener('click', (event) => {
          event.stopPropagation();
          bindCharacterLock(ch.name, { mode: 'none' }, '强制无立绘');
        });
        grid.appendChild(noneCard);

        const uploadCard = doc.createElement('button');
        uploadCard.type = 'button';
        uploadCard.className = 'ark-sp-portrait-form-card ark-sp-portrait-form-special';
        uploadCard.dataset.arkFormMode = 'upload';
        const uploadThumb = doc.createElement('div');
        uploadThumb.className = 'ark-sp-portrait-form-thumb';
        renderThumbContent(uploadThumb, null, '+图');
        const uploadLbl = doc.createElement('span');
        uploadLbl.className = 'ark-sp-portrait-form-label';
        uploadLbl.textContent = '上传本地图';
        uploadCard.append(uploadThumb, uploadLbl);
        uploadCard.addEventListener('click', (event) => {
          event.stopPropagation();
          pendingUploadTargetChar = ch.name;
          charUploadFileInput.click();
        });
        grid.appendChild(uploadCard);

        formPickerBox.append(head, grid);
      };

      const renderCharacterSearchResults = (): void => {
        searchResultsBox.replaceChildren();
        const rawQuery = charSearchInput.value.trim();
        if (rawQuery.length === 0) {
          searchResultsBox.hidden = true;
          return;
        }
        const qLower = rawQuery.toLowerCase();
        const scored: Array<{
          readonly item: SkinPortraitCharacterOption;
          readonly score: number;
        }> = [];
        for (const item of portraitCatalog) {
          const nameLower = item.name.toLowerCase();
          let score = 0;
          if (nameLower === qLower) {
            score = 100;
          } else if (nameLower.startsWith(qLower)) {
            score = 80;
          } else if (nameLower.includes(qLower)) {
            score = 60;
          } else if (item.aliases.some((a) => a.toLowerCase() === qLower)) {
            score = 75;
          } else if (item.aliases.some((a) => a.toLowerCase().includes(qLower))) {
            score = 45;
          } else if (item.forms.some((f) => f.label.toLowerCase().includes(qLower))) {
            score = 30;
          }
          if (score > 0) {
            scored.push({ item, score });
          }
        }
        scored.sort((a, b) => b.score - a.score || b.item.forms.length - a.item.forms.length);
        const topMatches = scored.slice(0, 8);

        for (const { item } of topMatches) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'ark-sp-portrait-search-item';
          btn.dataset.arkPortraitCandidate = item.name;

          const thumb = doc.createElement('div');
          thumb.className = 'ark-sp-portrait-mini-thumb';
          renderThumbContent(thumb, item.forms[0]?.previewUrl ?? null, item.name.slice(0, 1));

          const info = doc.createElement('div');
          info.className = 'ark-sp-portrait-search-info';
          const nameEl = doc.createElement('span');
          nameEl.className = 'ark-sp-portrait-search-name';
          nameEl.textContent = item.name;
          const subEl = doc.createElement('span');
          subEl.className = 'ark-sp-portrait-search-sub';
          const aliasPreview = item.aliases.slice(0, 2).join(' / ');
          subEl.textContent =
            aliasPreview.length > 0
              ? `${item.forms.length} 种形态 · ${aliasPreview}`
              : `${item.forms.length} 种形态`;
          info.append(nameEl, subEl);

          btn.append(thumb, info);
          btn.addEventListener('click', (event) => {
            event.stopPropagation();
            selectedCharacter = item;
            searchResultsBox.hidden = true;
            renderCharacterFormPicker();
          });
          searchResultsBox.appendChild(btn);
        }

        // 无完全同名命中时提供 OC / 自定义角色快捷操作（上传本地图 / 强制无立绘）
        const hasExactNameMatch = topMatches.some(
          (entry) => entry.item.name.toLowerCase() === qLower,
        );
        if (!hasExactNameMatch) {
          const customBar = doc.createElement('div');
          customBar.className = 'ark-sp-portrait-custom-actions';

          const customUploadBtn = doc.createElement('button');
          customUploadBtn.type = 'button';
          customUploadBtn.className = 'ark-sp-set-action';
          customUploadBtn.dataset.arkAction = 'upload-custom-character-portrait';
          customUploadBtn.textContent = `为「${rawQuery}」上传本地立绘`;
          customUploadBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            pendingUploadTargetChar = rawQuery;
            charUploadFileInput.click();
          });

          const customNoneBtn = doc.createElement('button');
          customNoneBtn.type = 'button';
          customNoneBtn.className = 'ark-sp-override-rm';
          customNoneBtn.dataset.arkAction = 'lock-custom-character-none';
          customNoneBtn.textContent = `锁定「${rawQuery}」无立绘`;
          customNoneBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            bindCharacterLock(rawQuery, { mode: 'none' }, '强制无立绘');
          });

          customBar.append(customUploadBtn, customNoneBtn);
          searchResultsBox.appendChild(customBar);
        }

        searchResultsBox.hidden = false;
      };

      charSearchInput.addEventListener('focus', () => {
        ensurePortraitCatalogLoaded();
        if (charSearchInput.value.trim().length > 0) {
          renderCharacterSearchResults();
        }
      });
      charSearchInput.addEventListener('input', () => {
        ensurePortraitCatalogLoaded();
        renderCharacterSearchResults();
      });

      // 折叠高级兜底：保留手动填写角色名 + packId / URL（兼容高阶用户与旧脚本）
      const lockAdvDetails = doc.createElement('details');
      lockAdvDetails.className = 'ark-sp-override-advanced';
      lockAdvDetails.addEventListener('click', (event) => event.stopPropagation());
      const lockAdvSummary = doc.createElement('summary');
      lockAdvSummary.textContent = '高级：手动填写角色名与 packId / URL';

      const lockForm = doc.createElement('div');
      lockForm.className = 'ark-sp-override-form';
      const lockNameInput = doc.createElement('input');
      lockNameInput.type = 'text';
      lockNameInput.className = 'ark-sp-set-input';
      lockNameInput.dataset.arkPortraitLock = 'name';
      lockNameInput.placeholder = '角色名（如 苇草）';
      lockNameInput.addEventListener('click', (event) => event.stopPropagation());

      const lockModeSelect = doc.createElement('select');
      lockModeSelect.className = 'ark-sp-set-select';
      lockModeSelect.dataset.arkPortraitLock = 'mode';
      lockModeSelect.addEventListener('click', (event) => event.stopPropagation());
      const optBind = doc.createElement('option');
      optBind.value = 'bind';
      optBind.textContent = '绑定立绘';
      const optNone = doc.createElement('option');
      optNone.value = 'none';
      optNone.textContent = '无立绘';
      lockModeSelect.append(optBind, optNone);

      const lockPackInput = doc.createElement('input');
      lockPackInput.type = 'text';
      lockPackInput.className = 'ark-sp-set-input';
      lockPackInput.dataset.arkPortraitLock = 'packId';
      lockPackInput.placeholder = 'packId 或 URL';
      lockPackInput.spellcheck = false;
      lockPackInput.addEventListener('click', (event) => event.stopPropagation());

      lockModeSelect.addEventListener('change', () => {
        lockPackInput.disabled = lockModeSelect.value === 'none';
      });

      const lockAddBtn = doc.createElement('button');
      lockAddBtn.type = 'button';
      lockAddBtn.className = 'ark-sp-set-action';
      lockAddBtn.dataset.arkAction = 'add-character-lock';
      lockAddBtn.textContent = '添加';
      lockAddBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const name = lockNameInput.value.trim();
        if (name.length === 0) {
          overrideHint.textContent = '请填写角色名';
          return;
        }
        const mode = lockModeSelect.value === 'none' ? 'none' : 'bind';
        const packId = lockPackInput.value.trim();
        if (mode === 'bind' && packId.length === 0) {
          overrideHint.textContent = '绑定模式需填写 packId 或图片 URL';
          return;
        }
        const nextLocks: Record<string, SkinPortraitLock> = {
          ...currentPortraitOverrides.characterLocks,
          [name]: mode === 'none' ? { mode: 'none' } : { mode: 'bind', packId },
        };
        lockNameInput.value = '';
        lockPackInput.value = '';
        emitPortraitOverrides(
          {
            ...(currentPortraitOverrides.userCustomPortraitId
              ? { userCustomPortraitId: currentPortraitOverrides.userCustomPortraitId }
              : {}),
            characterLocks: nextLocks,
          },
          mode === 'none' ? `已锁定「${name}」为无立绘` : `已锁定「${name}」→ ${packId}`,
        );
      });

      lockForm.append(lockNameInput, lockModeSelect, lockPackInput, lockAddBtn);
      lockAdvDetails.append(lockAdvSummary, lockForm);

      const lockList = doc.createElement('ul');
      lockList.className = 'ark-sp-override-list';
      lockAddRow.append(
        lockAddLabel,
        charSearchInput,
        charUploadFileInput,
        searchResultsBox,
        formPickerBox,
        lockList,
        lockAdvDetails,
        overrideHint,
      );
      extSection.appendChild(lockAddRow);

      syncPortraitOverridesUi = () => {
        const nextUser = currentPortraitOverrides.userCustomPortraitId ?? '';
        if (userInput.value !== nextUser) {
          userInput.value = nextUser;
        }
        const userDesc = describeBoundPortrait(nextUser);
        userStatusText.textContent = userDesc.text;
        renderThumbContent(userThumb, userDesc.previewUrl, nextUser.length > 0 ? '立绘' : '默认');
        userClearBtn.hidden = nextUser.length === 0;

        lockList.replaceChildren();
        const entries = Object.entries(currentPortraitOverrides.characterLocks);
        if (entries.length === 0) {
          const empty = doc.createElement('li');
          empty.className = 'ark-sp-override-empty';
          empty.textContent = '当前聊天未设置角色立绘锁定';
          lockList.appendChild(empty);
          return;
        }
        for (const [charName, rule] of entries) {
          const li = doc.createElement('li');
          li.className = 'ark-sp-override-item';
          li.dataset.arkLockKey = charName;

          const leftWrap = doc.createElement('div');
          leftWrap.className = 'ark-sp-override-item-main';

          if (rule.mode === 'bind') {
            const boundDesc = describeBoundPortrait(rule.packId);
            const miniThumb = doc.createElement('div');
            miniThumb.className = 'ark-sp-portrait-mini-thumb';
            renderThumbContent(miniThumb, boundDesc.previewUrl, charName.slice(0, 1));
            const desc = doc.createElement('span');
            desc.className = 'ark-sp-override-item-label';
            desc.textContent = `${charName} → ${boundDesc.text}`;
            leftWrap.append(miniThumb, desc);
          } else {
            const miniThumb = doc.createElement('div');
            miniThumb.className = 'ark-sp-portrait-mini-thumb';
            renderThumbContent(miniThumb, null, '无');
            const desc = doc.createElement('span');
            desc.className = 'ark-sp-override-item-label';
            desc.textContent = `${charName} → 强制无立绘`;
            leftWrap.append(miniThumb, desc);
          }

          const rmBtn = doc.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'ark-sp-override-rm';
          rmBtn.textContent = '移除';
          rmBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            const nextLocks = { ...currentPortraitOverrides.characterLocks };
            delete nextLocks[charName];
            emitPortraitOverrides(
              {
                ...(currentPortraitOverrides.userCustomPortraitId
                  ? { userCustomPortraitId: currentPortraitOverrides.userCustomPortraitId }
                  : {}),
                characterLocks: nextLocks,
              },
              `已移除「${charName}」的立绘锁定`,
            );
          });
          li.append(leftWrap, rmBtn);
          lockList.appendChild(li);
        }
      };

      syncPortraitCatalogUi = () => {
        syncPortraitOverridesUi?.();
        if (charSearchInput.value.trim().length > 0) {
          renderCharacterSearchResults();
        }
        if (selectedCharacter !== null) {
          const refreshed =
            portraitCatalog.find((c) => c.entityId === selectedCharacter?.entityId) ?? null;
          selectedCharacter = refreshed;
          renderCharacterFormPicker();
        }
      };

      syncPortraitOverridesUi();
    }

    if (options.onClearDirectorCache !== undefined) {
      const cacheRow = doc.createElement('div');
      cacheRow.className = 'ark-sp-set-row';
      const clearBtn = doc.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'ark-sp-set-action';
      clearBtn.dataset.arkAction = 'clear-cache';
      clearBtn.textContent = '清空导演缓存';
      const statusHint = doc.createElement('div');
      statusHint.className = 'ark-sp-set-hint';
      clearBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        clearBtn.disabled = true;
        void Promise.resolve(options.onClearDirectorCache?.())
          .then((cleared) => {
            statusHint.textContent = `已清空 ${cleared ?? 0} 条楼层导演缓存`;
          })
          .catch(() => {
            statusHint.textContent = '清空缓存失败';
          })
          .finally(() => {
            clearBtn.disabled = false;
          });
      });
      cacheRow.append(clearBtn, statusHint);
      extSection.appendChild(cacheRow);
    }

    // ===== 运行诊断 Tab（顶部含版本与更新卡片） =====
    const updateCard = doc.createElement('div');
    updateCard.className = 'ark-sp-update-card';

    const updateHeading = doc.createElement('div');
    updateHeading.className = 'ark-sp-set-heading';
    updateHeading.textContent = '版本与更新';

    const updateMeta = doc.createElement('div');
    updateMeta.className = 'ark-sp-update-meta';

    const updateChangelog = doc.createElement('ul');
    updateChangelog.className = 'ark-sp-update-changelog';
    updateChangelog.hidden = true;

    const autoCheckRow = makeChoiceRow<'on' | 'off'>(
      '启动时静默检查更新',
      [
        { value: 'on', label: '开启' },
        { value: 'off', label: '关闭' },
      ],
      () => (currentExtSettings?.autoCheckUpdates !== false ? 'on' : 'off'),
      (val) => emitExtSettings({ autoCheckUpdates: val === 'on' }),
    );
    extSyncers.push(autoCheckRow.sync);
    autoCheckRow.sync();

    const updateActions = doc.createElement('div');
    updateActions.className = 'ark-sp-update-actions';

    const checkUpdateBtn = doc.createElement('button');
    checkUpdateBtn.type = 'button';
    checkUpdateBtn.className = 'ark-sp-set-action';
    checkUpdateBtn.dataset.arkAction = 'check-updates';
    checkUpdateBtn.textContent = '检查更新';
    checkUpdateBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onCheckUpdates?.();
    });

    const applyUpdateBtn = doc.createElement('button');
    applyUpdateBtn.type = 'button';
    applyUpdateBtn.className = 'ark-sp-set-action ark-sp-update-apply';
    applyUpdateBtn.dataset.arkAction = 'apply-update';
    applyUpdateBtn.textContent = '一键更新并刷新';
    applyUpdateBtn.hidden = true;
    applyUpdateBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onApplyUpdate?.();
    });

    updateActions.append(checkUpdateBtn, applyUpdateBtn);
    updateCard.append(updateHeading, updateMeta, updateChangelog, autoCheckRow.row, updateActions);

    syncUpdateStateUi = (state: SkinUpdateState): void => {
      const hasUpdate = state.status === 'available';
      if (hasUpdate) {
        diagTabBtn.dataset.hasUpdate = 'true';
      } else {
        delete diagTabBtn.dataset.hasUpdate;
      }
      const verLabel = state.currentVersion.startsWith('v')
        ? state.currentVersion
        : `v${state.currentVersion}`;
      const statusText =
        state.message && state.message.trim().length > 0
          ? state.message.trim()
          : state.status === 'checking'
            ? '正在检查更新…'
            : state.status === 'up-to-date'
              ? '当前已是最新版本'
              : state.status === 'available'
                ? `发现新版本 v${state.latestVersion ?? ''}`
                : state.status === 'updating'
                  ? '正在更新，请勿关闭页面…'
                  : '点击「检查更新」获取最新版本';
      updateMeta.textContent = `当前版本 ${verLabel} · ${statusText}`;
      updateMeta.dataset.updateStatus = state.status;

      const items = (state.changelog ?? []).slice(0, 6);
      updateChangelog.replaceChildren();
      if (state.status === 'available' && items.length > 0) {
        for (const item of items) {
          const li = doc.createElement('li');
          li.textContent = item;
          updateChangelog.appendChild(li);
        }
        updateChangelog.hidden = false;
      } else {
        updateChangelog.hidden = true;
      }

      const busy = state.status === 'checking' || state.status === 'updating';
      checkUpdateBtn.disabled = busy;
      checkUpdateBtn.textContent = state.status === 'checking' ? '检查中…' : '检查更新';
      applyUpdateBtn.hidden = state.status !== 'available' && state.status !== 'updating';
      applyUpdateBtn.disabled = busy;
      applyUpdateBtn.textContent = state.status === 'updating' ? '更新中…' : '一键更新并刷新';
    };
    syncUpdateStateUi(currentUpdateState);

    const diagHeading = doc.createElement('div');
    diagHeading.className = 'ark-sp-set-heading';
    diagHeading.textContent = '运行环境体检与实时脱敏日志';

    const diagActionBar = doc.createElement('div');
    diagActionBar.className = 'ark-sp-diag-actions';

    const diagRefreshBtn = doc.createElement('button');
    diagRefreshBtn.type = 'button';
    diagRefreshBtn.className = 'ark-sp-set-action';
    diagRefreshBtn.dataset.arkAction = 'refresh-diagnostics';
    diagRefreshBtn.textContent = '刷新体检';

    const diagRescanBtn = doc.createElement('button');
    diagRescanBtn.type = 'button';
    diagRescanBtn.className = 'ark-sp-set-action';
    diagRescanBtn.dataset.arkAction = 'rescan-floor-button';
    diagRescanBtn.textContent = '重扫楼层入口';

    const diagCopyBtn = doc.createElement('button');
    diagCopyBtn.type = 'button';
    diagCopyBtn.className = 'ark-sp-set-action';
    diagCopyBtn.dataset.arkAction = 'copy-diagnostics';
    diagCopyBtn.textContent = '复制脱敏报告';

    const diagStatusHint = doc.createElement('div');
    diagStatusHint.className = 'ark-sp-set-hint';

    diagActionBar.append(diagRefreshBtn, diagRescanBtn, diagCopyBtn);

    if (options.onExportSidecarArchive !== undefined) {
      const exportArchiveBtn = doc.createElement('button');
      exportArchiveBtn.type = 'button';
      exportArchiveBtn.className = 'ark-sp-set-action';
      exportArchiveBtn.dataset.arkAction = 'export-sidecar-archive';
      exportArchiveBtn.textContent = '导出本聊归档 (.json)';
      exportArchiveBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        void Promise.resolve(options.onExportSidecarArchive?.())
          .then((jsonText) => {
            if (!jsonText) {
              diagStatusHint.textContent = '当前聊天无可导出的归档数据';
              return;
            }
            try {
              const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const link = doc.createElement('a');
              link.href = url;
              link.download = `ark_stage_archive_${Date.now()}.json`;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              diagStatusHint.textContent = `已导出本聊独立归档 JSON（${Math.round(jsonText.length / 1024)} KB）`;
            } catch {
              diagStatusHint.textContent = '已生成归档 JSON，但当前环境限制自动下载';
            }
          })
          .catch((err) => {
            diagStatusHint.textContent = `导出归档失败：${err instanceof Error ? err.message : String(err)}`;
          });
      });
      diagActionBar.appendChild(exportArchiveBtn);
    }

    if (options.onImportSidecarArchive !== undefined) {
      const importInput = doc.createElement('input');
      importInput.type = 'file';
      importInput.accept = '.json,application/json';
      importInput.hidden = true;
      importInput.dataset.arkAction = 'import-sidecar-file-input';
      importInput.addEventListener('change', () => {
        const file = importInput.files?.[0];
        importInput.value = '';
        if (!file) return;
        void file
          .text()
          .then((raw) => options.onImportSidecarArchive?.(raw))
          .then((res) => {
            diagStatusHint.textContent = `导入成功：已恢复 ${res?.hydratedCount ?? 0} 个楼层缓存与立绘锁定`;
            renderDiagnosticsPane?.();
          })
          .catch((err) => {
            diagStatusHint.textContent = `导入归档失败：${err instanceof Error ? err.message : String(err)}`;
          });
      });
      const importArchiveBtn = doc.createElement('button');
      importArchiveBtn.type = 'button';
      importArchiveBtn.className = 'ark-sp-set-action';
      importArchiveBtn.dataset.arkAction = 'import-sidecar-archive';
      importArchiveBtn.textContent = '导入本聊归档 (.json)';
      importArchiveBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        importInput.click();
      });
      diagActionBar.append(importArchiveBtn, importInput);
    }

    const diagCards = doc.createElement('div');
    diagCards.className = 'ark-sp-diag-cards';

    // 日志分级筛选栏（全部 / INFO+ / WARN+ / DEBUG）
    let activeLogFilter: 'all' | 'info' | 'warn' | 'debug' = 'all';
    const diagFilterBar = doc.createElement('div');
    diagFilterBar.className = 'ark-sp-diag-filters';
    const filterButtons: Array<{
      readonly key: 'all' | 'info' | 'warn' | 'debug';
      readonly btn: HTMLButtonElement;
    }> = [];
    for (const spec of [
      { key: 'all' as const, label: '全部' },
      { key: 'info' as const, label: 'INFO+' },
      { key: 'warn' as const, label: 'WARN+' },
      { key: 'debug' as const, label: 'DEBUG' },
    ]) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `ark-sp-diag-filter-btn${spec.key === 'all' ? ' ark-sp-set-on' : ''}`;
      btn.dataset.arkLogFilter = spec.key;
      btn.textContent = spec.label;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        activeLogFilter = spec.key;
        for (const item of filterButtons) {
          item.btn.classList.toggle('ark-sp-set-on', item.key === activeLogFilter);
        }
        renderDiagnosticsPane?.();
      });
      diagFilterBar.appendChild(btn);
      filterButtons.push({ key: spec.key, btn });
    }

    const diagTraceBox = doc.createElement('div');
    diagTraceBox.className = 'ark-sp-diag-traces';

    const diagLogList = doc.createElement('ul');
    diagLogList.className = 'ark-sp-diag-logs';
    diagLogList.setAttribute('aria-label', '运行日志流');

    diagSection.append(
      updateCard,
      diagHeading,
      diagActionBar,
      diagStatusHint,
      diagCards,
      diagTraceBox,
      diagFilterBar,
      diagLogList,
    );

    let lastReportText = '';

    function matchesLogFilter(level: SkinDiagnosticLogLine['level']): boolean {
      if (activeLogFilter === 'all') return true;
      if (activeLogFilter === 'debug') return level === 'debug';
      if (activeLogFilter === 'warn') return level === 'warn' || level === 'error';
      return level !== 'debug';
    }

    function appendMetricGroup(title: string, metrics: readonly SkinDiagnosticMetric[]): void {
      if (metrics.length === 0) return;
      const card = doc.createElement('div');
      card.className = 'ark-sp-diag-card';
      const head = doc.createElement('div');
      head.className = 'ark-sp-diag-card-title';
      head.textContent = title;
      card.appendChild(head);
      for (const metric of metrics) {
        const row = doc.createElement('div');
        row.className = 'ark-sp-diag-row';
        const k = doc.createElement('span');
        k.textContent = metric.label;
        const v = doc.createElement('code');
        v.textContent = metric.value;
        row.append(k, v);
        card.appendChild(row);
      }
      diagCards.appendChild(card);
    }

    renderDiagnosticsPane = () => {
      if (options.onGetDiagnostics === undefined) {
        diagCards.replaceChildren();
        diagTraceBox.replaceChildren();
        diagLogList.replaceChildren();
        diagStatusHint.textContent = '当前环境未挂载诊断数据源';
        return;
      }
      void Promise.resolve(options.onGetDiagnostics())
        .then((snap) => {
          lastReportText = snap.reportText;
          diagCards.replaceChildren();
          appendMetricGroup('宿主与运行环境', snap.environment);
          appendMetricGroup('目录与资产覆盖', snap.catalogs);
          if (snap.assetCoverage && snap.assetCoverage.domains.length > 0) {
            const covCard = doc.createElement('div');
            covCard.className = 'ark-sp-diag-card ark-sp-diag-coverage-card';
            const covHead = doc.createElement('div');
            covHead.className = 'ark-sp-diag-card-title';
            covHead.textContent = '三阶段数据底座自检（构建期自动统计）';
            covCard.appendChild(covHead);

            const table = doc.createElement('table');
            table.className = 'ark-sp-cov-table';
            const thead = doc.createElement('thead');
            const headTr = doc.createElement('tr');
            for (const h of ['资产域', '无语义', 'Agent', '人工核验', '语义率']) {
              const th = doc.createElement('th');
              th.textContent = h;
              headTr.appendChild(th);
            }
            thead.appendChild(headTr);
            const tbody = doc.createElement('tbody');
            for (const d of snap.assetCoverage.domains) {
              const tr = doc.createElement('tr');
              tr.dataset.arkCovDomain = d.id;
              const cells = [
                `${d.label}(${d.total})`,
                String(d.untagged),
                String(d.agentTagged),
                String(d.verified),
                `${d.semanticCoveragePct}%`,
              ];
              for (const text of cells) {
                const td = doc.createElement('td');
                td.textContent = text;
                tr.appendChild(td);
              }
              tbody.appendChild(tr);
            }
            table.append(thead, tbody);
            covCard.appendChild(table);
            diagCards.appendChild(covCard);
          }
          appendMetricGroup('最近导演调度', snap.director);

          diagTraceBox.replaceChildren();
          const traces = snap.traces ?? [];
          if (traces.length > 0) {
            const card = doc.createElement('div');
            card.className = 'ark-sp-diag-card';
            const head = doc.createElement('div');
            head.className = 'ark-sp-diag-card-title';
            head.textContent = `最近 Agent 轨迹（最多保留 5 次 · 当前 ${traces.length} 次）`;
            card.appendChild(head);
            for (const tr of [...traces].reverse()) {
              const row = doc.createElement('div');
              row.className = 'ark-sp-diag-row';
              const toolsText =
                tr.toolSummary.length > 0 ? tr.toolSummary.join(', ') : '零工具直出';
              const k = doc.createElement('span');
              k.textContent = `#${tr.mesId ?? '?'} · ${tr.modelTurns}轮/${tr.toolCallCount}工具`;
              const v = doc.createElement('code');
              v.textContent = `${toolsText} · ${tr.latencyMs}ms`;
              row.append(k, v);
              card.appendChild(row);
            }
            diagTraceBox.appendChild(card);
          }

          diagLogList.replaceChildren();
          const recent = snap.logs
            .filter((item) => matchesLogFilter(item.level))
            .slice(-80)
            .reverse();
          if (recent.length === 0) {
            const li = doc.createElement('li');
            li.className = 'ark-sp-diag-log-item';
            li.textContent = '当前筛选级别暂无日志记录';
            diagLogList.appendChild(li);
          } else {
            for (const item of recent) {
              const li = doc.createElement('li');
              li.className = 'ark-sp-diag-log-item';
              li.dataset.level = item.level;
              li.textContent = `${item.ts.slice(11, 19)} [${item.level.toUpperCase()}][${item.stage}] ${item.text}`;
              diagLogList.appendChild(li);
            }
          }
        })
        .catch(() => {
          diagStatusHint.textContent = '读取诊断快照失败';
        });
    };

    diagRefreshBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      renderDiagnosticsPane?.();
      diagStatusHint.textContent = '已刷新运行诊断快照';
    });
    diagRescanBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const attached = options.onRefreshFloorButton?.() ?? null;
      diagStatusHint.textContent =
        attached === null
          ? '当前未找到可挂载的最新 AI 楼层'
          : `已挂载最新 AI 楼层 #${attached} 快捷入口`;
      renderDiagnosticsPane?.();
    });
    diagCopyBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const clip = doc.defaultView?.navigator?.clipboard;
      if (clip && typeof clip.writeText === 'function' && lastReportText.length > 0) {
        void clip
          .writeText(lastReportText)
          .then(() => {
            diagStatusHint.textContent = '脱敏诊断报告已复制到剪贴板';
          })
          .catch(() => {
            diagStatusHint.textContent = '剪贴板写入受限，请从脚本日志查看';
          });
      } else {
        diagStatusHint.textContent = '当前环境不支持一键复制，请从脚本日志面板查看';
      }
    });

    settingsBody.append(extSection, diagSection);
  }

  function syncSettingsControls(): void {
    for (const sync of settingSyncers) {
      sync();
    }
    for (const sync of extSyncers) {
      sync();
    }
  }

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
    renderDiagnosticsPane?.();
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
      renderDiagnosticsPane?.();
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
    currentPrefs = { ...prefs };
    applyPreferenceStyles(currentPrefs);
    syncSettingsControls();
  }

  function setExtensionSettings(next: SkinExtensionSettings): void {
    currentExtSettings = { ...next };
    for (const sync of extSyncers) {
      sync();
    }
  }

  function setPortraitOverrides(next: SkinPortraitOverrides): void {
    currentPortraitOverrides = {
      ...(next.userCustomPortraitId ? { userCustomPortraitId: next.userCustomPortraitId } : {}),
      characterLocks: { ...next.characterLocks },
    };
    syncPortraitOverridesUi?.();
  }

  function setPortraitCatalog(items: readonly SkinPortraitCharacterOption[]): void {
    portraitCatalog = [...items];
    syncPortraitCatalogUi?.();
  }

  function setUpdateState(state: SkinUpdateState): void {
    currentUpdateState = state;
    if (settingsHudBtn !== null) {
      if (state.status === 'available') {
        settingsHudBtn.dataset.hasUpdate = 'true';
      } else {
        delete settingsHudBtn.dataset.hasUpdate;
      }
    }
    syncUpdateStateUi?.(state);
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
