/**
 * 正式 AVG 皮肤：顶部极简单顶栏（原创内联 SVG 图标）+ 底部双栏渐变对白栏 +
 * 居中 Decision 选项面板 + 全舞台半透明 LOG 历史层 + 侧边设置抽屉 + 纯画面恢复按钮。
 * 纯 DOM 结构，不持有业务状态；所有操作均通过注入回调通知控制器。
 */

import type { RichRun } from '../../core/text/rich-text';
import { renderRichRuns, renderRichText } from '../rich-text-dom';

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
}

export interface SkinExtensionSettings {
  readonly apiBase: string;
  readonly model: string;
  readonly apiKey: string;
  readonly indexMode: 'tiered' | 'full';
  readonly maxToolTurns: 1 | 2 | 3;
  readonly prtsOnlineAssets: boolean;
  readonly bindUserMacro: boolean;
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
  readonly onPreferencesChange?: (next: SkinPreferences) => void;
  readonly extensionSettings?: SkinExtensionSettings;
  readonly onExtensionSettingsChange?: (next: SkinExtensionSettings) => void;
  readonly onClearDirectorCache?: () => Promise<number> | number;
}

export type SkinOverlayMode = 'none' | 'history' | 'settings';

export interface AvgSkin {
  readonly element: HTMLElement;
  setSpeaker(speaker: string | null): void;
  setText(text: string): void;
  setRichRuns(runs: readonly RichRun[]): void;
  setCaptionVisible(visible: boolean): void;
  setAdvance(done: boolean): void;
  setAuto(on: boolean): void;
  setPrevDisabled(disabled: boolean): void;
  setSkipDisabled(disabled: boolean): void;
  setProgress(label: string): void;
  setDecision(decision: SkinDecisionState | null): void;
  setHistory(items: readonly SkinHistoryItem[]): void;
  setOverlay(mode: SkinOverlayMode): void;
  getOverlay(): SkinOverlayMode;
  setHiddenUi(hidden: boolean): void;
  setEnded(ended: boolean): void;
  setPreferences(prefs: SkinPreferences): void;
  setExtensionSettings(next: SkinExtensionSettings): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createIconSvg(
  doc: Document,
  kind: 'setting' | 'history' | 'hide' | 'skip',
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
  const hitArea = doc.createElement('button');
  hitArea.type = 'button';
  hitArea.className = 'ark-sp-hit';
  hitArea.setAttribute('aria-label', '推进台词');
  hitArea.addEventListener('click', () => {
    if (element.hasAttribute('data-ui-hidden')) {
      (options.onRestore ?? options.onToggle)();
      return;
    }
    options.onAdvance?.();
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
  caption.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onAdvance?.();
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

  // ===== 终态收尾条 =====
  const endBar = doc.createElement('div');
  endBar.className = 'ark-sp-end';
  endBar.hidden = true;
  const endText = doc.createElement('span');
  endText.textContent = '本段已读完';
  const replayBtn = doc.createElement('button');
  replayBtn.type = 'button';
  replayBtn.className = 'ark-sp-end-btn ark-sp-end-primary';
  replayBtn.textContent = '重播';
  replayBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onReplay?.();
  });
  const endLogBtn = doc.createElement('button');
  endLogBtn.type = 'button';
  endLogBtn.className = 'ark-sp-end-btn';
  endLogBtn.textContent = 'LOG 回顾';
  endLogBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onHistory?.();
  });
  endBar.append(endText, replayBtn, endLogBtn);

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

  // ===== 全舞台半透明 LOG 历史层 =====
  const historyPanel = doc.createElement('section');
  historyPanel.className = 'ark-sp-history';
  historyPanel.setAttribute('aria-label', '剧情历史');
  historyPanel.hidden = true;

  const historyHeader = doc.createElement('header');
  historyHeader.className = 'ark-sp-drawer-head';
  const historyTitle = doc.createElement('h2');
  historyTitle.textContent = 'LOG · 剧情回顾';
  const historyTip = doc.createElement('span');
  historyTip.className = 'ark-sp-drawer-tip';
  historyTip.textContent = '点击任意一句立即跳回该帧';
  const historyClose = doc.createElement('button');
  historyClose.type = 'button';
  historyClose.className = 'ark-sp-drawer-close';
  historyClose.textContent = '返回';
  historyClose.addEventListener('click', (event) => {
    event.stopPropagation();
    setOverlay('none');
  });
  historyHeader.append(historyTitle, historyTip, historyClose);

  const historyList = doc.createElement('ol');
  historyList.className = 'ark-sp-history-list';
  historyPanel.append(historyHeader, historyList);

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

  for (const item of [
    fontRow,
    lineSpaceRow,
    alphaRow,
    speedRow,
    autoRow,
    audioMuteRow,
    progressRow,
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

  // ===== AI 导演与酒馆扩展配置（收束到播放器设置抽屉内） =====
  let currentExtSettings: SkinExtensionSettings | null =
    options.extensionSettings !== undefined ? { ...options.extensionSettings } : null;
  const extSyncers: Array<() => void> = [];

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

    tabBar.append(playbackTabBtn, directorTabBtn);
    settingsPanel.insertBefore(tabBar, settingsBody);

    const extSection = doc.createElement('div');
    extSection.className = 'ark-sp-settings-pane ark-sp-set-section';
    extSection.hidden = true;

    const switchTab = (tab: 'playback' | 'director'): void => {
      playbackPane.hidden = tab !== 'playback';
      extSection.hidden = tab !== 'director';
      playbackTabBtn.classList.toggle('ark-sp-set-on', tab === 'playback');
      directorTabBtn.classList.toggle('ark-sp-set-on', tab === 'director');
    };
    playbackTabBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      switchTab('playback');
    });
    directorTabBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      switchTab('director');
    });

    const extHeading = doc.createElement('div');
    extHeading.className = 'ark-sp-set-heading';
    extHeading.textContent = '模型、索引与酒馆扩展配置';
    extSection.appendChild(extHeading);

    const modeRow = makeChoiceRow<'tiered' | 'full'>(
      '索引模式',
      [
        { value: 'tiered', label: '分级+工具 (tiered)' },
        { value: 'full', label: '全量缓存 (full)' },
      ],
      () => currentExtSettings?.indexMode ?? 'tiered',
      (indexMode) => emitExtSettings({ indexMode }),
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

    for (const item of [modeRow, prtsRow, macroRow]) {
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
      'https://api.deepseek.com/v1',
      () => currentExtSettings?.apiBase ?? '',
      (apiBase) => emitExtSettings({ apiBase: apiBase || 'https://api.deepseek.com/v1' }),
    );
    makeTextField(
      '模型名称（Model）',
      'model',
      'text',
      'deepseek-chat',
      () => currentExtSettings?.model ?? '',
      (model) => emitExtSettings({ model: model || 'deepseek-chat' }),
    );
    makeTextField(
      'API Key（仅存轻量配置/内存）',
      'apiKey',
      'password',
      'sk-...（本地代理可留空）',
      () => currentExtSettings?.apiKey ?? '',
      (apiKey) => emitExtSettings({ apiKey }),
    );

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

    settingsBody.appendChild(extSection);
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
  }

  element.append(
    hitArea,
    hud,
    branch,
    caption,
    endBar,
    progress,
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

  function setRichRuns(runs: readonly RichRun[]): void {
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

  function setDecision(decision: SkinDecisionState | null): void {
    choicesWrap.replaceChildren();
    if (decision === null || decision.options.length === 0) {
      branch.hidden = true;
      element.removeAttribute('data-choosing');
      return;
    }
    element.setAttribute('data-choosing', '');
    decision.options.forEach((opt, index) => {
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
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        options.onChoose?.(index, decision.values[index] ?? String(index + 1));
      });
      choicesWrap.appendChild(btn);
    });
    branch.hidden = false;
  }

  function setHistory(items: readonly SkinHistoryItem[]): void {
    historyList.replaceChildren();
    for (const item of items) {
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
      historyList.appendChild(li);
    }
  }

  function setOverlay(mode: SkinOverlayMode): void {
    overlayMode = mode;
    historyPanel.hidden = mode !== 'history';
    settingsPanel.hidden = mode !== 'settings';
    element.dataset.overlay = mode;
    if (mode === 'history') {
      const active = historyList.querySelector('[data-current]') ?? historyList.lastElementChild;
      active?.scrollIntoView?.({ block: 'nearest' });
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
    endBar.hidden = !ended;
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

  function setVisible(visible: boolean): void {
    element.hidden = !visible;
  }

  function dispose(): void {
    element.remove();
  }

  setSpeaker(null);
  setAdvance(false);
  setPreferences(DEFAULT_SKIN_PREFERENCES);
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
    setDecision,
    setHistory,
    setOverlay,
    getOverlay,
    setHiddenUi,
    setEnded,
    setPreferences,
    setExtensionSettings,
    setVisible,
    dispose,
  };
}
