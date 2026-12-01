/**
 * 极薄本地宿主壳：舞台内部 100% 运行正式产物 `dist/index.js` 的 `createStoryPlayerController` 本体，
 * 舞台外开发顶条仅负责切换预设/真实剧本与查看诊断快照。
 * 暴露 `window.__ARK_LOCAL_HOST__` 供 Playwright 与 agent-browser 精准断言。
 */

const player = window.ArkStoryPlayer;
if (!player) {
  throw new Error('window.ArkStoryPlayer 未加载：请先执行 pnpm build 生成 dist/index.js');
}

const stageHost = document.getElementById('stage-host');
const hostMain = document.getElementById('host-main');
const statusEl = document.getElementById('host-status');
const expectedEl = document.getElementById('host-expected');
const diagEl = document.getElementById('host-diag');
const showcaseSelect = document.getElementById('showcase-select');
const showcasePrevBtn = document.getElementById('showcase-prev');
const showcaseNextBtn = document.getElementById('showcase-next');
const storyFilter = document.getElementById('story-filter');
const storySelect = document.getElementById('story-select');
const storyLoadBtn = document.getElementById('story-load');
const directorToggleBtn = document.getElementById('director-toggle');
const panelToggleBtn = document.getElementById('panel-toggle');
const tabBtnDirector = document.getElementById('tab-btn-director');
const tabBtnDebug = document.getElementById('tab-btn-debug');
const tabPaneDirector = document.getElementById('tab-pane-director');
const tabPaneDebug = document.getElementById('tab-pane-debug');
const directorModeEl = document.getElementById('director-mode');
const directorApiBaseEl = document.getElementById('director-api-base');
const directorModelEl = document.getElementById('director-model');
const directorApiKeyEl = document.getElementById('director-api-key');
const directorUserNameEl = document.getElementById('director-user-name');
const directorMaxTurnsEl = document.getElementById('director-max-agent-turns');
const directorMaxOutputEl = document.getElementById('director-max-output');
const directorReasoningEffortEl = document.getElementById('director-reasoning-effort');
const directorPersonaEl = document.getElementById('director-persona');
const directorIndexBadgeEl = document.getElementById('director-index-badge');
const directorCoverageBadgeEl = document.getElementById('director-coverage-badge');
const abRunFileEl = document.getElementById('ab-run-file');
const abRunRefreshBtn = document.getElementById('ab-run-refresh');
const abRunLoadBtn = document.getElementById('ab-run-load');
const localChatBoxEl = document.getElementById('director-local-chat-box');
const localChatImportBtn = document.getElementById('local-chat-import-btn');
const localChatImportInput = document.getElementById('local-chat-import');
const localChatFileEl = document.getElementById('local-chat-file');
const localChatFloorEl = document.getElementById('local-chat-floor');
const localChatLoadBtn = document.getElementById('local-chat-load');
const directorProseEl = document.getElementById('director-prose');
const directorRunBtn = document.getElementById('director-run');
const directorPretagPreviewBtn = document.getElementById('director-pretag-preview');
const directorSampleBtn = document.getElementById('director-sample');
const directorClearSnapBtn = document.getElementById('director-clear-snap');
const directorPrevStageEl = document.getElementById('director-prev-stage');
const directorMetricsEl = document.getElementById('director-metrics');
const directorCostSummaryEl = document.getElementById('director-cost-summary');
const directorCostResetBtn = document.getElementById('director-cost-reset');
const priceCacheHitEl = document.getElementById('price-cache-hit');
const priceCacheMissEl = document.getElementById('price-cache-miss');
const priceOutputEl = document.getElementById('price-output');
const directorJsonlOutEl = document.getElementById('director-jsonl-out');
const directorReplayJsonlBtn = document.getElementById('director-replay-jsonl');
const directorLogCopyBtn = document.getElementById('director-log-copy');
const directorLogExportBtn = document.getElementById('director-log-export');
const directorLogExportMdBtn = document.getElementById('director-log-export-md');
const directorLogSaveDiskBtn = document.getElementById('director-log-save-disk');
const directorLogClearBtn = document.getElementById('director-log-clear');
const directorLogTabsEl = document.getElementById('director-log-tabs');
const directorTraceEl = document.getElementById('director-trace');
const dslInput = document.getElementById('dsl-input');
const dslRunBtn = document.getElementById('dsl-run');
const dslStepBtn = document.getElementById('dsl-step');
const jsonlInput = document.getElementById('jsonl-input');
const jsonlRunBtn = document.getElementById('jsonl-run');

let showcaseItems = [];
let directorMeta = null;
let activePanelTab = 'debug';
let lastDirectorResult = null;
let loadedLocalChatDoc = null;
let loadedLocalRecentFloors = [];
const directorCostSession = {
  runs: 0,
  promptTokens: 0,
  cacheHitTokens: 0,
  cacheMissTokens: 0,
  completionTokens: 0,
  totalCostCny: 0,
  lastCostCny: 0,
  lastUsageEstimated: false,
};

function readDirectorUnitPrices() {
  const num = (el, fallback) => {
    const v = Number(el?.value);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    hitPerMillion: num(priceCacheHitEl, 0.02),
    missPerMillion: num(priceCacheMissEl, 1.0),
    outputPerMillion: num(priceOutputEl, 4.0),
  };
}

function computeRunCostCny(usage) {
  const prices = readDirectorUnitPrices();
  const hit = Number(usage?.cacheHitTokens ?? 0);
  const miss = Number(
    usage?.cacheMissTokens ?? Math.max(0, Number(usage?.promptTokens ?? 0) - hit),
  );
  const out = Number(usage?.completionTokens ?? 0);
  return (
    (hit * prices.hitPerMillion + miss * prices.missPerMillion + out * prices.outputPerMillion) /
    1_000_000
  );
}

function renderDirectorCostSummary(lastUsage = null) {
  if (!directorCostSummaryEl) return;
  const hitRate =
    directorCostSession.promptTokens > 0
      ? ((directorCostSession.cacheHitTokens / directorCostSession.promptTokens) * 100).toFixed(1)
      : '0.0';
  const lastNote = directorCostSession.lastUsageEstimated ? '(估算)' : '';
  const lastLine = lastUsage
    ? `本次${lastNote}：¥${directorCostSession.lastCostCny.toFixed(5)}（命中 ${lastUsage.cacheHitTokens ?? 0} / 未中 ${lastUsage.cacheMissTokens ?? 0} / 输出 ${lastUsage.completionTokens ?? 0}）`
    : `本次：¥${directorCostSession.lastCostCny.toFixed(5)}`;
  const totalLine =
    `会话累计（${directorCostSession.runs} 次）：¥${directorCostSession.totalCostCny.toFixed(5)} ` +
    `| 命中率 ${hitRate}%（Prompt ${directorCostSession.promptTokens} / 输出 ${directorCostSession.completionTokens}）`;
  directorCostSummaryEl.textContent = `${lastLine}\n${totalLine}`;
}
const DIRECTOR_SAMPLE_PROSE =
  '罗德岛舰桥的灯光微微偏冷。凯尔希站在战术屏幕前审阅最新的源石活性曲线，眉头微蹙。“前线的监测数据已经传回来了，博士。”\n' +
  '阿米娅快步走近，眼神坚定却带着一丝担忧：“博士，如果这次的异常波动和维多利亚前线有关，我们必须尽早做好部署。”\n' +
  '凯尔希缓缓合上终端，低声补充道：“先不要急着下结论。让我听听你的判断。”';

function createLocalAssetResolver() {
  return {
    resolve(logicalId, kind) {
      if (kind === 'portrait') {
        const slash = logicalId.indexOf('/');
        if (slash <= 0 || slash === logicalId.length - 1) {
          return null;
        }
        const pack = encodeURIComponent(logicalId.slice(0, slash));
        const sprite = encodeURIComponent(logicalId.slice(slash + 1));
        return `/api/assets/portrait/${pack}/${sprite}`;
      }
      if (kind === 'background') {
        return `/api/assets/background/${encodeURIComponent(logicalId)}`;
      }
      if (kind === 'cg') {
        return `/api/assets/cg/${encodeURIComponent(logicalId)}`;
      }
      if (kind === 'item') {
        return `/api/assets/item/${encodeURIComponent(logicalId)}`;
      }
      if (kind === 'avatar') {
        return `/api/assets/avatar/${encodeURIComponent(logicalId)}`;
      }
      if (kind === 'bgm') {
        return `/api/assets/bgm/${encodeURIComponent(logicalId)}`;
      }
      if (kind === 'sfx') {
        return `/api/assets/sfx/${encodeURIComponent(logicalId)}`;
      }
      return null;
    },
  };
}

let portraitLayouts = null;
let sourceVersion = null;
let controller = null;
let lastMeta = {
  source: null,
  label: '',
  compileWarnings: [],
  stats: {},
};
let lastDiagnostics = {
  ready: false,
  source: null,
  warnings: [],
  applied: 0,
  stats: {},
};

const frame = player.createStageFrame({ doc: document, container: stageHost });
const assetLoader = new player.AssetLoader({
  doc: document,
  resolver: createLocalAssetResolver(),
  probeCors: async () => 'ok',
});

function setStatus(text) {
  statusEl.textContent = text;
}

function renderDiag() {
  diagEl.textContent = JSON.stringify(lastDiagnostics, null, 2);
}

function updateDiagnosticsFromSnapshot(snapshot) {
  lastDiagnostics = {
    ready: true,
    source: lastMeta.source,
    warnings: [...(lastMeta.compileWarnings ?? []), ...(snapshot.warnings ?? [])],
    applied: snapshot.opIndex + 1,
    stats: lastMeta.stats ?? {},
    snapshot,
    slots: controller ? controller.renderer.getSprites().getSlots() : [],
  };
  renderDiag();
  setStatus(
    `${lastMeta.label} · ${snapshot.phase} · ${Math.max(0, snapshot.dialogueIndex + 1)}/${snapshot.totalDialogues} · warnings=${lastDiagnostics.warnings.length}`,
  );
}

let extSettings =
  typeof player.readStExtensionSettings === 'function'
    ? player.readStExtensionSettings(window)
    : {
        apiBase: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'd0',
        maxToolTurns: 3,
        maxAgentTurns: 30,
        maxContextTokens: 400000,
        maxOutputTokens: 0,
        reasoningEffort: '',
        twoStageThresholdChars: 0,
        stage2BatchMaxChars: 3200,
        stage2BatchMaxLines: 48,
        enablePrtsWikiSearch: true,
        prtsOnlineAssets: true,
        bindUserMacro: true,
      };
const localDirectorCache =
  typeof player.createFloorDirectorCache === 'function' ? player.createFloorDirectorCache() : null;

// 防旧 localStorage 脏配置把非 full 模式误锁死在 1 轮或 15 轮（与 CLI eval-floor 漂移根因）
if (extSettings.indexMode !== 'full' && Number(extSettings.maxAgentTurns ?? 0) < 30) {
  extSettings = { ...extSettings, maxAgentTurns: 30 };
}

function syncDirectorPanelFromExtSettings() {
  if (directorModeEl && directorModeEl.value !== extSettings.indexMode) {
    directorModeEl.value = extSettings.indexMode;
    updateDirectorIndexBadge();
  }
  if (directorMaxTurnsEl) {
    const desired =
      typeof extSettings.maxAgentTurns === 'number' && extSettings.maxAgentTurns > 0
        ? extSettings.maxAgentTurns
        : extSettings.indexMode === 'full'
          ? 1
          : 30;
    if (String(desired) !== directorMaxTurnsEl.value) {
      directorMaxTurnsEl.value = String(desired);
    }
  }
  if (directorApiBaseEl && extSettings.apiBase && directorApiBaseEl.value !== extSettings.apiBase) {
    directorApiBaseEl.value = extSettings.apiBase;
  }
  if (directorModelEl && extSettings.model && directorModelEl.value !== extSettings.model) {
    directorModelEl.value = extSettings.model;
  }
  if (directorApiKeyEl && extSettings.apiKey && directorApiKeyEl.value !== extSettings.apiKey) {
    directorApiKeyEl.value = extSettings.apiKey;
  }
}

function syncLocalChatLogToPlayer() {
  if (!controller?.skin?.setChatLogContext) {
    return;
  }
  if (!loadedLocalChatDoc || !Array.isArray(loadedLocalChatDoc.floors)) {
    controller.skin.setChatLogContext(null);
    return;
  }
  const floors = loadedLocalChatDoc.floors;
  const activeId =
    typeof loadedLocalMesId === 'number'
      ? loadedLocalMesId
      : floors.length > 0
        ? floors[floors.length - 1].mesId
        : null;
  const tavernMessages = floors.map((f) => ({
    mesId: f.mesId,
    swipeId: 0,
    isUser: Boolean(f.isUser),
    isSystem: Boolean(f.isSystem),
    speaker: f.name || (f.isUser ? '博士' : '角色'),
    text: String(f.mes ?? ''),
    cached: !f.isUser && !f.isSystem,
    current: activeId !== null && f.mesId === activeId,
  }));
  const renderedFloors = floors
    .filter((f) => !f.isUser && !f.isSystem)
    .map((f) => ({
      mesId: f.mesId,
      swipeId: 0,
      speaker: f.name || '角色',
      preview: String(f.mes ?? '')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 24),
      current: activeId !== null && f.mesId === activeId,
    }));
  controller.skin.setChatLogContext({
    activeMesId: activeId,
    tavernMessages,
    renderedFloors,
  });
}

function ensureController(instant = false) {
  if (controller !== null) {
    controller.dispose();
    controller = null;
  }
  frame.element.replaceChildren();
  controller = player.createStoryPlayerController({
    doc: document,
    container: frame.element,
    assetLoader,
    portraitLayouts,
    instant,
    reducedMotion: instant,
    extensionSettings: extSettings,
    onExtensionSettingsChange(next) {
      extSettings =
        typeof player.writeStExtensionSettings === 'function'
          ? player.writeStExtensionSettings(next, window)
          : { ...next };
      syncDirectorPanelFromExtSettings();
    },
    onClearDirectorCache: async () => (localDirectorCache ? localDirectorCache.clearAll() : 0),
    onJumpToRenderedFloor(mesId) {
      if (localChatFloorEl) {
        localChatFloorEl.value = `floor:${mesId}`;
        loadSelectedLocalChatFloor();
      }
    },
    onStateChange(snapshot) {
      updateDiagnosticsFromSnapshot(snapshot);
    },
  });
  syncLocalChatLogToPlayer();
  return controller;
}

async function initCatalogs() {
  setStatus('加载正式索引…');
  const [layoutsResp, svResp] = await Promise.all([
    fetch('/data/generated/portrait_layouts.json', { cache: 'no-store' }),
    fetch('/data/generated/source-version.json', { cache: 'no-store' }),
  ]);
  if (!layoutsResp.ok) {
    throw new Error(`portrait_layouts.json 返回 ${layoutsResp.status}`);
  }
  if (!svResp.ok) {
    throw new Error(`source-version.json 返回 ${svResp.status}`);
  }
  const layoutsFile = player.parsePortraitLayoutsFile(await layoutsResp.json());
  sourceVersion = player.parseGeneratedSourceVersionFile(await svResp.json());
  portraitLayouts = layoutsFile.portraits;
  lastDiagnostics = {
    ready: true,
    source: 'catalogs-loaded',
    warnings: [],
    applied: 0,
    stats: {
      portraitPacks: Object.keys(portraitLayouts).length,
      resVersion: sourceVersion.prts.resVersion,
      counts: sourceVersion.counts,
    },
  };
  renderDiag();
  setStatus(`就绪 · 立绘包 ${Object.keys(portraitLayouts).length}`);
}

async function loadScriptIntoPlayer(script, meta, options = {}) {
  if (portraitLayouts === null) {
    await initCatalogs();
  }
  lastMeta = meta;
  const ctrl = ensureController(Boolean(options.instant));
  await ctrl.load(script, {
    startImmediately: true,
    ...(typeof options.streaming === 'boolean' ? { streaming: options.streaming } : {}),
    ...(options.streamStatusLabel !== undefined
      ? { streamStatusLabel: options.streamStatusLabel }
      : {}),
  });
  return lastDiagnostics;
}

function setExpectedBanner(title, expected) {
  if (!expectedEl) {
    return;
  }
  if (!expected) {
    expectedEl.hidden = true;
    expectedEl.replaceChildren();
    frame.fit();
    return;
  }
  expectedEl.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = title ? `【${title}】` : '【预期效果】';
  const span = document.createElement('span');
  span.textContent = expected;
  expectedEl.append(strong, span);
  expectedEl.hidden = false;
  frame.fit();
}

async function playDsl(dslText, label = 'DSL', options = {}) {
  const cleanedDsl =
    typeof player.stripPrtsWikitextWrapper === 'function'
      ? player.stripPrtsWikitextWrapper(dslText)
      : dslText;
  dslInput.value = cleanedDsl;
  if (!options.keepExpected) {
    setExpectedBanner('', '');
  }
  const compiled = player.compileFromDsl(cleanedDsl);
  const maxOps = typeof options === 'number' ? options : options.maxOps;
  const instant =
    typeof options === 'object' && options !== null ? Boolean(options.instant) : false;
  const ops =
    typeof maxOps === 'number' && maxOps > 0
      ? compiled.script.ops.slice(0, maxOps)
      : compiled.script.ops;
  return loadScriptIntoPlayer(
    { irVersion: 1, source: 'dsl', ops },
    {
      source: 'dsl',
      label,
      compileWarnings: compiled.warnings,
      stats: { ...compiled.stats, totalOps: compiled.script.ops.length, renderedOps: ops.length },
    },
    { instant },
  );
}

async function playAnnotations(jsonlText, allowedAssets, emotionMap, options = {}) {
  jsonlInput.value = jsonlText;
  const compiled = player.compileFromAnnotations({
    jsonl: jsonlText,
    allowedAssets: allowedAssets ?? { backgrounds: [], portraits: [], bgms: [] },
    ...(emotionMap ? { emotionMap } : {}),
  });
  return loadScriptIntoPlayer(
    compiled.script,
    {
      source: 'annotations',
      label: 'JSONL',
      compileWarnings: compiled.warnings,
      stats: compiled.stats,
    },
    options,
  );
}

async function loadPreset(name, options = {}) {
  setStatus(`加载预设 ${name}…`);
  const resp = await fetch(`/api/presets/${encodeURIComponent(name)}`, { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`预设 ${name} 加载失败：HTTP ${resp.status}`);
  }
  const preset = await resp.json();
  if (typeof preset.expected === 'string' && preset.expected.length > 0) {
    setExpectedBanner(preset.title, preset.expected);
    if (showcaseSelect && showcaseItems.some((item) => item.id === preset.name)) {
      showcaseSelect.value = preset.name;
    }
  } else {
    setExpectedBanner('', '');
  }
  if (typeof preset.jsonl === 'string' && preset.jsonl.length > 0) {
    return playAnnotations(preset.jsonl, preset.allowedAssets, preset.emotionMap, {
      ...(typeof options === 'object' && options !== null ? options : {}),
      keepExpected: Boolean(preset.expected),
    });
  }
  return playDsl(preset.dsl, preset.title, {
    ...(typeof options === 'object' && options !== null ? options : {}),
    keepExpected: Boolean(preset.expected),
  });
}

async function initShowcaseList() {
  if (!showcaseSelect) {
    return;
  }
  const resp = await fetch('/api/showcase/list', { cache: 'no-store' });
  if (!resp.ok) {
    return;
  }
  const data = await resp.json();
  showcaseItems = data.items ?? [];
  showcaseSelect.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = `🎬 全景演出演示集（${showcaseItems.length} 场景巡检）…`;
  showcaseSelect.appendChild(placeholder);

  const byGroup = new Map();
  for (const item of showcaseItems) {
    const groupName = item.group ?? '演示场景';
    let list = byGroup.get(groupName);
    if (!list) {
      list = [];
      byGroup.set(groupName, list);
    }
    list.push(item);
  }
  for (const [groupName, items] of byGroup.entries()) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = groupName;
    for (const item of items) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.title;
      optgroup.appendChild(option);
    }
    showcaseSelect.appendChild(optgroup);
  }
}

async function refreshStories(query = '') {
  const resp = await fetch(`/api/stories/list?q=${encodeURIComponent(query)}&limit=160`, {
    cache: 'no-store',
  });
  if (!resp.ok) {
    return;
  }
  const data = await resp.json();
  storySelect.replaceChildren();
  const byGroup = new Map();
  for (const item of data.items ?? []) {
    const label = item.groupLabel ?? '其他剧情';
    let list = byGroup.get(label);
    if (!list) {
      list = [];
      byGroup.set(label, list);
    }
    list.push(item);
  }
  for (const [label, items] of byGroup.entries()) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = `${label} (${items.length})`;
    for (const item of items) {
      const option = document.createElement('option');
      option.value = item.path;
      option.textContent = `${item.path} (${Math.ceil(item.bytes / 1024)} KB)`;
      optgroup.appendChild(option);
    }
    storySelect.appendChild(optgroup);
  }
}

async function loadStory(relPath, options = {}) {
  setStatus(`读取真实剧本 ${relPath}…`);
  const resp = await fetch(`/api/stories/read?path=${encodeURIComponent(relPath)}`, {
    cache: 'no-store',
  });
  if (!resp.ok) {
    throw new Error(`读取剧本失败：${relPath} (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  return playDsl(data.dsl, relPath, options);
}

function getLayoutMetrics() {
  const frameRect = frame.element.getBoundingClientRect();
  const slots = Array.from(frame.element.querySelectorAll('.ark-sp-sprite')).map((el) => {
    const media = el.querySelector('img, canvas');
    const style = el.style;
    const computed = getComputedStyle(el);
    return {
      slot: Number(el.dataset.slot),
      active: el.classList.contains('ark-sp-active'),
      focused: el.classList.contains('ark-sp-focus'),
      dimmed: el.classList.contains('ark-sp-dim'),
      zIndex: Number.parseInt(style.zIndex || '0', 10),
      filter: computed.filter,
      left: Number.parseFloat(style.left || '0'),
      top: Number.parseFloat(style.top || '0'),
      width: Number.parseFloat(style.width || '0'),
      height: Number.parseFloat(style.height || '0'),
      centerX: Number.parseFloat(style.left || '0') + Number.parseFloat(style.width || '0') / 2,
      mediaTag: media ? media.tagName.toLowerCase() : null,
      mediaClass: media ? media.className : null,
      mediaSrc: media && media.tagName.toLowerCase() === 'img' ? media.src : null,
      canvasSize:
        media && media.tagName.toLowerCase() === 'canvas'
          ? { width: media.width, height: media.height }
          : null,
    };
  });
  const cameraEl = frame.element.querySelector('.ark-sp-camera');
  const skinEl = frame.element.querySelector('.ark-sp-skin');
  const captionEl = frame.element.querySelector('.ark-sp-caption');
  const activeBg = Array.from(frame.element.querySelectorAll('.ark-sp-bg-a, .ark-sp-bg-b')).find(
    (el) => Number.parseFloat(getComputedStyle(el).opacity || '0') > 0.5,
  );
  const spritesHost = frame.element.querySelector('.ark-sp-sprites');
  const cgImg = frame.element.querySelector('.ark-sp-cg-img');
  const cutinCount = frame.element.querySelectorAll('.ark-sp-cutin').length;
  const interludeCount = frame.element.querySelectorAll('.ark-sp-interlude').length;
  const cgItemCount = frame.element.querySelectorAll('.ark-sp-cgitem-entry').length;
  const animTexts = Array.from(frame.element.querySelectorAll('.ark-sp-animtext')).map(
    (el) => el.textContent ?? '',
  );
  const theaterMode = Boolean(skinEl?.hasAttribute('data-theater'));
  const curtains = Array.from(frame.element.querySelectorAll('.ark-sp-curtain')).map((el) => ({
    direction: Number(el.dataset.direction),
    width: Number.parseFloat(el.style.width || '0'),
    height: Number.parseFloat(el.style.height || '0'),
  }));
  const subtitleEl = frame.element.querySelector('.ark-sp-subtitle');
  const stickers = Array.from(frame.element.querySelectorAll('.ark-sp-sticker')).map((el) => ({
    id: el.dataset.stickerId ?? '',
    text: el.textContent ?? '',
    left: Number.parseFloat(el.style.left || '0'),
    top: Number.parseFloat(el.style.top || '0'),
    width: Number.parseFloat(el.style.width || '0'),
    fontSize: Number.parseFloat(el.style.fontSize || '0'),
  }));
  const largeBgEl = frame.element.querySelector('.ark-sp-large-bg');
  const largeBgStrip = frame.element.querySelector('.ark-sp-large-bg-strip');
  const largeBgTiles = Array.from(frame.element.querySelectorAll('.ark-sp-large-bg-tile')).map(
    (el) => ({
      id: el.dataset.tileId ?? '',
      left: Number.parseFloat(el.style.left || '0'),
      top: Number.parseFloat(el.style.top || '0'),
      width: Number.parseFloat(el.style.width || '0'),
      height: Number.parseFloat(el.style.height || '0'),
      rect: el.getBoundingClientRect(),
    }),
  );
  const overlayEl = frame.element.querySelector('.ark-sp-overlay');
  const overlayRect = overlayEl ? overlayEl.getBoundingClientRect() : null;
  const cgEl = frame.element.querySelector('.ark-sp-cg');
  const cgRect = cgEl ? cgEl.getBoundingClientRect() : null;
  const textEl = frame.element.querySelector('.ark-sp-text');
  const richSpans = textEl
    ? Array.from(textEl.querySelectorAll('span')).map((el) => ({
        text: el.textContent ?? '',
        color: el.style.color || '',
        fontWeight: el.style.fontWeight || '',
        fontStyle: el.style.fontStyle || '',
        fontSize: el.style.fontSize || '',
      }))
    : [];
  const itemBox = frame.element.querySelector('.ark-sp-item-photo, .ark-sp-item-cutin');
  const itemImg = frame.element.querySelector('.ark-sp-item-img');
  const popupEl = frame.element.querySelector('.ark-sp-popup');
  const hudBtns = Array.from(frame.element.querySelectorAll('.ark-sp-hud-btn')).map((btn) => ({
    icon: btn.dataset.icon,
    hasSvg: btn.querySelector('svg') !== null,
    rect: btn.getBoundingClientRect(),
  }));
  return {
    frame: { width: frameRect.width, height: frameRect.height },
    slots,
    cameraContainsCaption: Boolean(cameraEl && captionEl && cameraEl.contains(captionEl)),
    cameraFilter: cameraEl ? getComputedStyle(cameraEl).filter : 'none',
    skinFilter: skinEl ? getComputedStyle(skinEl).filter : 'none',
    bgTransform: activeBg ? activeBg.style.transform : '',
    bgFilter: activeBg ? getComputedStyle(activeBg).filter : 'none',
    spriteFilter: spritesHost ? getComputedStyle(spritesHost).filter : 'none',
    cgTransform: cgImg ? cgImg.style.transform : '',
    cutinCount,
    interludeCount,
    cgItemCount,
    animTexts,
    theaterMode,
    curtains,
    subtitle: subtitleEl && !subtitleEl.hidden ? (subtitleEl.textContent ?? '') : '',
    stickers,
    largeBg: {
      visible: Boolean(largeBgEl && !largeBgEl.hidden),
      layout: largeBgEl?.dataset.layout ?? null,
      transform: largeBgStrip?.style.transform ?? '',
      tiles: largeBgTiles,
    },
    overlayRect: overlayRect
      ? {
          top: overlayRect.top,
          right: overlayRect.right,
          bottom: overlayRect.bottom,
          left: overlayRect.left,
          opacity: overlayEl ? Number.parseFloat(getComputedStyle(overlayEl).opacity || '0') : 0,
        }
      : null,
    cgRect: cgRect
      ? {
          top: cgRect.top,
          right: cgRect.right,
          bottom: cgRect.bottom,
          left: cgRect.left,
        }
      : null,
    richSpans,
    item:
      itemBox && itemImg
        ? {
            boxWidth: itemBox.offsetWidth,
            boxHeight: itemBox.offsetHeight,
            imgWidth: itemImg.offsetWidth,
            imgHeight: itemImg.offsetHeight,
            naturalWidth: itemImg.naturalWidth,
          }
        : null,
    popupText:
      popupEl && !popupEl.hidden
        ? (popupEl.querySelector('.ark-sp-popup-body')?.textContent ?? '')
        : '',
    effects: controller ? controller.renderer.getEffects().getDiagnostics() : null,
    audio: controller ? controller.renderer.getAudio().getDiagnostics() : null,
    hudBtns,
    speaker: frame.element.querySelector('.ark-sp-speaker')?.textContent ?? '',
    text: frame.element.querySelector('.ark-sp-text')?.textContent ?? '',
    progress: frame.element.querySelector('.ark-sp-progress')?.textContent ?? '',
    snapshot: controller ? controller.getSnapshot() : null,
  };
}

for (const btn of document.querySelectorAll('[data-preset]')) {
  btn.addEventListener('click', () => {
    const name = btn.getAttribute('data-preset');
    if (name) {
      void loadPreset(name).catch((error) => {
        setStatus(`错误：${error.message}`);
      });
    }
  });
}

if (showcaseSelect) {
  showcaseSelect.addEventListener('change', () => {
    if (showcaseSelect.value) {
      void loadPreset(showcaseSelect.value).catch((error) => {
        setStatus(`错误：${error.message}`);
      });
    }
  });
}

function stepShowcase(delta) {
  if (showcaseItems.length === 0) {
    return;
  }
  const currentIdx = showcaseItems.findIndex((item) => item.id === showcaseSelect?.value);
  const nextIdx =
    currentIdx < 0
      ? delta >= 0
        ? 0
        : showcaseItems.length - 1
      : (currentIdx + delta + showcaseItems.length) % showcaseItems.length;
  const target = showcaseItems[nextIdx];
  if (target) {
    void loadPreset(target.id).catch((error) => {
      setStatus(`错误：${error.message}`);
    });
  }
}

showcasePrevBtn?.addEventListener('click', () => stepShowcase(-1));
showcaseNextBtn?.addEventListener('click', () => stepShowcase(1));

function setActiveTab(tab) {
  activePanelTab = tab === 'director' ? 'director' : 'debug';
  if (tabPaneDirector) tabPaneDirector.hidden = activePanelTab !== 'director';
  if (tabPaneDebug) tabPaneDebug.hidden = activePanelTab !== 'debug';
  tabBtnDirector?.classList.toggle('active', activePanelTab === 'director');
  tabBtnDebug?.classList.toggle('active', activePanelTab === 'debug');
}

function updateDirectorIndexBadge() {
  if (!directorIndexBadgeEl || !directorMeta) {
    return;
  }
  const mode =
    directorModeEl?.value === 'full'
      ? 'full'
      : directorModeEl?.value === 'tiered'
        ? 'tiered'
        : 'd0';
  const idx = directorMeta.indexStats?.[mode];
  const cat = directorMeta.catalogStats;
  if (!idx || !cat) {
    return;
  }
  const envHint = directorMeta.hasEnvApiKey
    ? '密钥：.env.local 已就绪'
    : '密钥：请在上方输入或配置 .env.local';
  directorIndexBadgeEl.textContent =
    `[${mode}] 估算 System ≈ ${idx.estimatedSystemTokens} tok（角色 ${idx.characterEntities} 实体/${idx.characterPacks} 包 · 背景 ${idx.backgrounds} · BGM ${idx.bgms} · SFX ${idx.sfx ?? 0}）\n` +
    `全库：表情 ${cat.faceTaggedPacks}/${cat.characterPacks} · 通用NPC ${cat.genericNpcPacks ?? 0} · 背景语义 ${cat.semanticTaggedBackgrounds}/${cat.sceneBackgrounds} · BGM语义 ${cat.semanticTaggedBgms ?? 0}/${cat.bgmTracks ?? 0} · SFX语义 ${cat.semanticTaggedSfx ?? 0}/${cat.sfxTracks ?? 0} · ${envHint}`;
}

function updateDirectorCoverageBadge() {
  if (!directorCoverageBadgeEl) return;
  const domains = directorMeta?.coverageStats?.domains;
  if (!Array.isArray(domains) || domains.length === 0) {
    directorCoverageBadgeEl.textContent =
      '三阶段数据底座自检：尚未生成 coverageStats（请运行 pnpm build）';
    return;
  }
  const lines = ['三阶段数据底座自检（无语义 / Agent打标 / 人工校对）'];
  for (const d of domains) {
    lines.push(
      `• ${d.label}(${d.total})：无语义 ${d.untagged} · Agent ${d.agentTagged} · 人工 ${d.verified}（语义 ${d.semanticCoveragePct}%）`,
    );
  }
  directorCoverageBadgeEl.textContent = lines.join('\n');
}

async function refreshAbRunsList() {
  if (!abRunFileEl) return;
  try {
    const resp = await fetch('/api/ab-runs/list', { cache: 'no-store' });
    if (!resp.ok) return;
    const data = await resp.json();
    const items = Array.isArray(data.items) ? data.items : [];
    abRunFileEl.replaceChildren();
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent =
      items.length > 0
        ? `选择实验回放脚本 (${items.length})…`
        : '暂无导出脚本 (playground_exports/**/*.json)';
    abRunFileEl.appendChild(ph);
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = item.file;
      opt.textContent = `${item.file} (${item.sizeKB}KB)`;
      abRunFileEl.appendChild(opt);
    }
  } catch {
    // 忽略读取异常
  }
}

function unwrapReplayExportJson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const hasPlayableOps = (obj) =>
    Boolean(
      obj &&
        typeof obj === 'object' &&
        (Array.isArray(obj.playableScript?.ops) || Array.isArray(obj.script?.ops)),
    );
  if (hasPlayableOps(raw)) return raw;
  if (hasPlayableOps(raw.latest)) {
    return {
      ...raw.latest,
      meta: raw.meta ?? raw.latest.meta ?? {},
      exportedAt: raw.meta?.exportedAt ?? raw.exportedAt ?? raw.latest.at,
      variant: raw.variant ?? raw.meta?.tag ?? raw.latest.pipelineMode ?? raw.latest.mode,
      abMetrics: raw.abMetrics ?? raw.latest.abMetrics ?? null,
      qualityMetrics: raw.qualityMetrics ?? raw.latest.qualityMetrics ?? null,
    };
  }
  if (hasPlayableOps(raw.result)) {
    return {
      ...raw.result,
      meta: raw.meta ?? raw.result.meta ?? {},
      exportedAt: raw.meta?.exportedAt ?? raw.exportedAt ?? raw.result.at,
      variant: raw.variant ?? raw.meta?.tag ?? raw.result.pipelineMode ?? raw.result.mode,
      abMetrics: raw.abMetrics ?? raw.result.abMetrics ?? null,
      qualityMetrics: raw.qualityMetrics ?? raw.result.qualityMetrics ?? null,
    };
  }
  return null;
}

async function loadSelectedAbRun() {
  const file = abRunFileEl?.value?.trim() ?? '';
  if (!file) return;
  const resp = await fetch(`/api/ab-runs/read?file=${encodeURIComponent(file)}`, {
    cache: 'no-store',
  });
  if (!resp.ok) {
    setStatus(`读取实验回放失败（HTTP ${resp.status}）`);
    return;
  }
  const raw = await resp.json();
  const data = unwrapReplayExportJson(raw);
  const scriptToPlay = data?.playableScript ?? data?.script ?? null;
  if (!data || !scriptToPlay || !Array.isArray(scriptToPlay.ops)) {
    setStatus(`文件 ${file} 不含可播放 script.ops`);
    return;
  }
  lastDirectorResult = data;
  if (directorJsonlOutEl && typeof data.jsonl === 'string') {
    directorJsonlOutEl.value = data.jsonl;
  }
  if (jsonlInput && typeof data.jsonl === 'string') {
    jsonlInput.value = data.jsonl;
  }
  if (directorMetricsEl) {
    const u = data.usage ?? {};
    const cacheHitRate =
      typeof u.cacheHitRate === 'number'
        ? u.cacheHitRate
        : u.promptTokens > 0
          ? Number((((u.cacheHitTokens ?? 0) / u.promptTokens) * 100).toFixed(1))
          : 0;
    const q = data.qualityMetrics ?? null;
    const ab = data.abMetrics ?? null;
    const qLine =
      q && typeof q.p50BeatChars === 'number'
        ? `\n体验指标：字长P50=${q.p50BeatChars} / P90=${q.p90BeatChars} / >80字=${q.over80CharsCount} · 引语旁白泄漏=${q.speechTagLeakCount} · 最大静止连击=${q.maxStaticDialogueStreak}`
        : ab && typeof ab.charRecall === 'number'
          ? `\n压测指标：行覆盖=${ab.coveredLines ?? '-'}/${ab.proseLines ?? '-'} · charRecall=${ab.charRecall}% · 4-gram=${ab.fourGramRecall ?? '-'}% · 费用=¥${ab.costCny ?? '-'}`
          : '';
    directorMetricsEl.textContent =
      `[回放] ${file} · 变体=${data.variant ?? 'baseline'} · 模式=${data.mode ?? '-'} · 轮次=${data.modelTurns ?? '-'} · ops=${scriptToPlay.ops.length}\n` +
      `Prompt=${u.promptTokens ?? 0} tok（KV ${cacheHitRate}%）· 输出=${u.completionTokens ?? 0} · warnings=${data.warnings?.length ?? 0}${qLine}`;
  }
  lastDirectorDebugRecord = {
    at: data.exportedAt ?? new Date().toISOString(),
    ok: true,
    mode: data.mode ?? 'tiered',
    model: data.model ?? '-',
    latencyMs: data.latencyMs ?? 0,
    modelTurns: data.modelTurns ?? 0,
    toolCallCount: data.toolCallCount ?? 0,
    repaired: Boolean(data.repaired),
    truncated: Boolean(data.truncated),
    finishReasons: data.finishReasons ?? [],
    playerPortraitBlockedCount: data.playerPortraitBlockedCount ?? 0,
    requestMeta: data.meta ?? {},
    script: data.script ?? null,
    usage: data.usage ?? null,
    stats: data.stats ?? null,
    pretag: data.pretag ?? null,
    vfsSummary: data.vfsSummary ?? null,
    trace: data.trace ?? [],
    warnings: data.warnings ?? [],
    infos: data.infos ?? [],
    scratchpadNote: data.scratchpadNote ?? null,
    nextStageSnapshot: data.nextStageSnapshot ?? null,
    userPrompt: data.userPrompt ?? '',
    jsonl: data.jsonl ?? '',
  };
  renderDirectorDebugLog();
  setExpectedBanner(
    `实验回放 · ${file}`,
    `variant=${data.variant ?? 'baseline'} · ops=${scriptToPlay.ops.length}`,
  );
  await loadScriptIntoPlayer(
    scriptToPlay,
    {
      source: 'ab-replay',
      label: `回放(${data.variant ?? file})`,
      compileWarnings: data.warnings ?? [],
      stats: data.stats ?? {},
    },
    { instant: false },
  );
  setStatus(`已载入实验回放：${file}`);
}

async function refreshLocalChatsList() {
  if (!localChatFileEl) return;
  try {
    const resp = await fetch('/api/local-chats/list', { cache: 'no-store' });
    if (!resp.ok) return;
    const data = await resp.json();
    const items = Array.isArray(data.items) ? data.items : [];
    localChatFileEl.replaceChildren();
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent =
      items.length > 0
        ? `选择本地真实会话 (${items.length})…`
        : '暂无本地导出会话 (pnpm st:live:dump)';
    localChatFileEl.appendChild(ph);
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = item.file;
      opt.textContent = `${item.file} (${item.floorCount}楼)`;
      localChatFileEl.appendChild(opt);
    }
  } catch {
    // 忽略本地会话列表读取异常
  }
}

let loadedLocalVariables = null;
let loadedLocalMesId = null;

function populateLocalChatDoc(doc, label = '') {
  loadedLocalChatDoc = doc;
  loadedLocalRecentFloors = [];
  loadedLocalVariables = null;
  loadedLocalMesId = null;
  if (directorPrevStageEl) {
    directorPrevStageEl.value = '';
  }
  if (directorUserNameEl && typeof doc?.userName === 'string' && doc.userName.trim().length > 0) {
    directorUserNameEl.value = doc.userName.trim();
  }
  if (!localChatFloorEl) return;
  localChatFloorEl.replaceChildren();
  const floors = Array.isArray(doc?.floors) ? doc.floors : [];
  for (const f of floors) {
    const opt = document.createElement('option');
    opt.value = `floor:${f.mesId}`;
    const roleTag = f.isSystem ? '[系统]' : f.isUser ? '[用户]' : '[AI]';
    opt.textContent = `#${f.mesId} ${roleTag} ${f.name || ''} (${String(f.mes ?? '').length}字)`;
    localChatFloorEl.appendChild(opt);
  }
  const swipes = Array.isArray(doc?.openingSwipes) ? doc.openingSwipes : [];
  for (const sw of swipes) {
    const opt = document.createElement('option');
    opt.value = `swipe:${sw.swipeId}`;
    opt.textContent = `[开局 Swipe #${sw.swipeId}] (${String(sw.mes ?? '').length}字)`;
    localChatFloorEl.appendChild(opt);
  }
  if (label) {
    setStatus(`已载入会话 ${label}（共 ${floors.length} 楼）`);
  }
  syncLocalChatLogToPlayer();
}

function parseBrowserUploadedChat(rawText, fileName) {
  if (fileName.toLowerCase().endsWith('.jsonl')) {
    const lines = rawText.split(/\r?\n/u).filter((l) => l.trim().length > 0);
    let header = {};
    let startIdx = 0;
    if (lines.length > 0) {
      const first = JSON.parse(lines[0]);
      if (
        first &&
        typeof first === 'object' &&
        typeof first.mes !== 'string' &&
        ('user_name' in first || 'character_name' in first || 'chat_metadata' in first)
      ) {
        header = first;
        startIdx = 1;
      }
    }
    const floors = [];
    const openingSwipes = [];
    for (let i = startIdx; i < lines.length; i += 1) {
      let msg = null;
      try {
        msg = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== 'object') continue;
      const mesId = floors.length;
      const isUser = Boolean(msg.is_user);
      const isSystem = Boolean(msg.is_system);
      const rawVars = msg.variables;
      const swipeIdx = Number.isInteger(msg.swipe_id) && msg.swipe_id >= 0 ? msg.swipe_id : 0;
      const variables = Array.isArray(rawVars)
        ? (rawVars[swipeIdx] ?? rawVars.find((v) => v && typeof v === 'object') ?? null)
        : rawVars && typeof rawVars === 'object'
          ? rawVars
          : null;
      floors.push({
        mesId,
        name: String(msg.name ?? (isUser ? header.user_name : header.character_name) ?? '').trim(),
        isUser,
        isSystem,
        mes: typeof msg.mes === 'string' ? msg.mes : '',
        ...(variables === null ? {} : { variables }),
      });
      if (mesId === 0 && Array.isArray(msg.swipes) && msg.swipes.length > 1) {
        msg.swipes.forEach((sw, idx) => {
          if (typeof sw === 'string' && sw.trim().length > 0) {
            openingSwipes.push({ swipeId: idx, mes: sw });
          }
        });
      }
    }
    return {
      format: 'st-jsonl',
      characterName: String(header.character_name ?? ''),
      userName: String(header.user_name ?? ''),
      chatId: fileName.replace(/\.jsonl$/iu, ''),
      floors,
      openingSwipes,
    };
  }
  return JSON.parse(rawText);
}

async function handleImportedChatFile(file) {
  if (!file) return;
  const text = await file.text();
  const parsed = parseBrowserUploadedChat(text, file.name);
  populateLocalChatDoc(parsed, file.name);
}

async function selectLocalChatFile(fileName) {
  loadedLocalChatDoc = null;
  loadedLocalRecentFloors = [];
  loadedLocalVariables = null;
  loadedLocalMesId = null;
  if (!localChatFloorEl) return;
  localChatFloorEl.replaceChildren();
  if (!fileName) return;
  const resp = await fetch(`/api/local-chats/read?file=${encodeURIComponent(fileName)}`, {
    cache: 'no-store',
  });
  if (!resp.ok) return;
  const doc = await resp.json();
  populateLocalChatDoc(doc, fileName);
}

function loadSelectedLocalChatFloor() {
  if (!loadedLocalChatDoc || !localChatFloorEl || !directorProseEl) return;
  const val = localChatFloorEl.value;
  if (val.startsWith('swipe:')) {
    const sid = Number(val.slice('swipe:'.length));
    const sw = (loadedLocalChatDoc.openingSwipes ?? []).find((s) => s.swipeId === sid);
    if (sw) {
      directorProseEl.value = sw.mes ?? '';
      loadedLocalRecentFloors = [];
      loadedLocalVariables = null;
      loadedLocalMesId = 0;
      setStatus(`已载入本地开局 Swipe #${sid}（${String(sw.mes ?? '').length} 字）`);
    }
    return;
  }
  if (val.startsWith('floor:')) {
    const mesId = Number(val.slice('floor:'.length));
    const floors = Array.isArray(loadedLocalChatDoc.floors) ? loadedLocalChatDoc.floors : [];
    const target = floors.find((f) => f.mesId === mesId);
    if (target) {
      directorProseEl.value = target.mes ?? '';
      const prevMesId = loadedLocalMesId;
      loadedLocalVariables = target.variables ?? null;
      loadedLocalMesId = mesId;
      // 跨楼跳跃或换独立楼层测试时自动清空上一楼舞台快照，防止旧楼背景/立绘污染（与 CLI 一致）
      if (directorPrevStageEl && (prevMesId === null || mesId !== prevMesId + 1)) {
        directorPrevStageEl.value = '';
      }
      loadedLocalRecentFloors = floors
        .filter((f) => f.mesId < mesId && !f.isSystem)
        .map((f) => ({
          mesId: f.mesId,
          isUser: Boolean(f.isUser),
          speaker: f.name || (f.isUser ? '博士' : '角色'),
          text: String(f.mes ?? ''),
        }));
      const varHint = loadedLocalVariables ? '，含 MVU 变量线索' : '';
      setStatus(
        `已载入本地楼层 #${mesId}（附带最近 ${loadedLocalRecentFloors.length} 层前文供 VFS 检索${varHint}）`,
      );
      syncLocalChatLogToPlayer();
    }
  }
}

async function initDirectorMeta() {
  try {
    const resp = await fetch('/api/director/meta', { cache: 'no-store' });
    if (!resp.ok) {
      return null;
    }
    directorMeta = await resp.json();
    syncDirectorPanelFromExtSettings();
    if (directorApiBaseEl && !directorApiBaseEl.value) {
      directorApiBaseEl.value = directorMeta.defaultApiBase ?? 'https://api.deepseek.com';
    }
    if (
      directorModelEl &&
      (!directorModelEl.value || directorModelEl.value === 'deepseek-chat') &&
      directorMeta.defaultModel
    ) {
      directorModelEl.value = directorMeta.defaultModel;
    }
    if (directorApiKeyEl && !directorApiKeyEl.value) {
      try {
        const cachedKey = sessionStorage.getItem('ark_director_api_key');
        if (cachedKey) directorApiKeyEl.value = cachedKey;
      } catch {
        // 忽略受限上下文 sessionStorage 异常
      }
      if (directorMeta.hasEnvApiKey) {
        directorApiKeyEl.placeholder = '.env.local 已提供密钥（此处留空即可复用）';
      }
    }
    updateDirectorIndexBadge();
    updateDirectorCoverageBadge();
    return directorMeta;
  } catch {
    return null;
  }
}

let activeDirectorLogTab = 'summary';
let lastDirectorDebugRecord = null;
const directorRunLogHistory = [];

function formatDirectorLogView(record, tab) {
  if (!record) return '等待调度轨迹…';
  if (tab === 'raw') {
    return JSON.stringify(record, null, 2);
  }
  if (tab === 'prompt') {
    return record.userPrompt || '(无 User Prompt，可能请求尚未发出或失败)';
  }
  if (tab === 'pretag') {
    return JSON.stringify(record.pretag ?? { note: '无预标信息' }, null, 2);
  }
  if (tab === 'diag') {
    return JSON.stringify(
      {
        ok: record.ok,
        error: record.error ?? null,
        stats: record.stats ?? null,
        warnings: record.warnings ?? [],
        infos: record.infos ?? [],
        scratchpadNote: record.scratchpadNote ?? null,
        nextStageSnapshot: record.nextStageSnapshot ?? null,
      },
      null,
      2,
    );
  }
  if (tab === 'trace') {
    const steps = Array.isArray(record.trace) ? record.trace : [];
    if (steps.length === 0) return '(无多轮/工具调用轨迹)';
    return steps
      .map((s, idx) => {
        if (s.step === 'tool_call') {
          return (
            `[${idx + 1}] TOOL turn=${s.turn} ${s.name} (${s.durationMs ?? 0}ms) ok=${s.ok}\n` +
            `  args: ${JSON.stringify(s.args)}\n` +
            `  result: ${s.resultFull ?? s.resultPreview ?? ''}`
          );
        }
        return (
          `[${idx + 1}] ${s.step} (${s.durationMs ?? 0}ms) phase=${s.phaseAfter ?? '-'} tools=${s.toolCallCount ?? 0}` +
          `${s.toolNames ? ` [${s.toolNames.join(', ')}]` : ''}` +
          `${s.turnUsage ? `\n  usage: ${JSON.stringify(s.turnUsage)}` : ''}` +
          `${s.outputPreview ? `\n  outputPreview: ${s.outputPreview}` : ''}`
        );
      })
      .join('\n\n');
  }
  // summary
  const lines = [
    `[${record.at}] ok=${record.ok} mode=${record.mode} model=${record.model} turns=${record.modelTurns ?? 0} toolCalls=${record.toolCallCount ?? 0} latency=${record.latencyMs ?? 0}ms${record.truncated ? ' [⚠️ TRUNCATED]' : ''}`,
    `finishReasons=${(record.finishReasons ?? []).join('->') || '-'} | playerPortraitBlocked=${record.playerPortraitBlockedCount ?? 0}`,
    `request: prose=${record.requestMeta?.proseChars ?? 0}字 body=${record.requestMeta?.bodyKB ?? 0}KB recentFloors=${record.requestMeta?.recentFloorsCount ?? 0} hasVars=${Boolean(record.requestMeta?.hasVariables)} maxTurns=${record.requestMeta?.maxAgentTurns ?? '-'}`,
  ];
  if (record.error) {
    lines.push(`ERROR: ${record.error}`);
  }
  if (record.usage) {
    lines.push(
      `usage: prompt=${record.usage.promptTokens ?? 0} (hit=${record.usage.cacheHitTokens ?? 0} / ${record.usage.cacheHitRate ?? 0}%) out=${record.usage.completionTokens ?? 0} (reasoning=${record.usage.reasoningTokens ?? 0})`,
    );
  }
  if (record.vfsSummary) {
    lines.push(
      `vfs: mounted=${record.vfsSummary.mountedFiles?.length ?? 0} toolCalls=${record.vfsSummary.toolCalls ?? 0} chatReads=${record.vfsSummary.chatReadCalls ?? 0} outChars=${record.vfsSummary.totalOutputChars ?? 0}`,
    );
  }
  if (Array.isArray(record.warnings) && record.warnings.length > 0) {
    lines.push(`warnings (${record.warnings.length}):\n  - ${record.warnings.join('\n  - ')}`);
  }
  if (Array.isArray(record.infos) && record.infos.length > 0) {
    lines.push(`infos (${record.infos.length}):\n  - ${record.infos.join('\n  - ')}`);
  }
  if (record.scratchpadNote) {
    lines.push(`scratchpad: ${record.scratchpadNote}`);
  }
  if (Array.isArray(record.trace) && record.trace.length > 0) {
    const toolSummary = record.trace
      .filter((t) => t.step === 'tool_call')
      .map((t) => `T${t.turn}:${t.name}(${JSON.stringify(t.args)})->ok=${t.ok}`)
      .join('\n  ');
    if (toolSummary) {
      lines.push(`toolCalls:\n  ${toolSummary}`);
    }
  }
  return lines.join('\n');
}

function renderDirectorDebugLog() {
  if (!directorTraceEl) return;
  directorTraceEl.textContent = formatDirectorLogView(
    lastDirectorDebugRecord,
    activeDirectorLogTab,
  );
  if (directorLogTabsEl) {
    for (const btn of directorLogTabsEl.querySelectorAll('button[data-log-tab]')) {
      btn.classList.toggle('host-btn-primary', btn.dataset.logTab === activeDirectorLogTab);
    }
  }
}

async function runDirector(payload = {}, options = {}) {
  const mode =
    payload.mode ??
    (directorModeEl?.value === 'full'
      ? 'full'
      : directorModeEl?.value === 'tiered'
        ? 'tiered'
        : 'd0');
  const prose = typeof payload.prose === 'string' ? payload.prose : (directorProseEl?.value ?? '');
  const apiBase =
    typeof payload.apiBase === 'string' ? payload.apiBase : (directorApiBaseEl?.value ?? '');
  const model = typeof payload.model === 'string' ? payload.model : (directorModelEl?.value ?? '');
  const apiKey =
    typeof payload.apiKey === 'string' ? payload.apiKey : (directorApiKeyEl?.value ?? '');

  let previousStage = payload.previousStage ?? null;
  if (previousStage === null && directorPrevStageEl?.value.trim()) {
    try {
      previousStage = JSON.parse(directorPrevStageEl.value.trim());
    } catch {
      throw new Error('上一楼舞台快照 JSON 格式非法');
    }
  }

  if (directorApiKeyEl?.value.trim()) {
    try {
      sessionStorage.setItem('ark_director_api_key', directorApiKeyEl.value.trim());
    } catch {
      // 忽略存储异常
    }
  }

  const userName =
    typeof payload.userName === 'string'
      ? payload.userName.trim()
      : (directorUserNameEl?.value.trim() ?? '');
  const rawMaxOut =
    typeof payload.maxOutputTokens === 'number'
      ? payload.maxOutputTokens
      : Number.parseInt(directorMaxOutputEl?.value ?? '', 10);
  const maxOutputTokens = Number.isFinite(rawMaxOut) && rawMaxOut > 0 ? rawMaxOut : 0;
  const reasoningEffort =
    typeof payload.reasoningEffort === 'string'
      ? payload.reasoningEffort.trim()
      : (directorReasoningEffortEl?.value ?? '');
  const thresholdEl = document.getElementById('director-two-stage-threshold');
  const rawThreshold =
    typeof payload.twoStageThresholdChars === 'number'
      ? payload.twoStageThresholdChars
      : Number.parseInt(thresholdEl?.value ?? '', 10);
  const twoStageThresholdChars =
    Number.isFinite(rawThreshold) && rawThreshold >= 0 ? Math.trunc(rawThreshold) : 0;
  const batchCharsEl = document.getElementById('director-batch-max-chars');
  const rawBatchChars =
    typeof payload.stage2BatchMaxChars === 'number'
      ? payload.stage2BatchMaxChars
      : Number.parseInt(batchCharsEl?.value ?? '', 10);
  const stage2BatchMaxChars =
    Number.isFinite(rawBatchChars) && rawBatchChars >= 800 ? Math.trunc(rawBatchChars) : 3200;
  const batchLinesEl = document.getElementById('director-batch-max-lines');
  const rawBatchLines =
    typeof payload.stage2BatchMaxLines === 'number'
      ? payload.stage2BatchMaxLines
      : Number.parseInt(batchLinesEl?.value ?? '', 10);
  const stage2BatchMaxLines =
    Number.isFinite(rawBatchLines) && rawBatchLines >= 10 ? Math.trunc(rawBatchLines) : 48;
  const experimentalLintEl = document.getElementById('director-experimental-lint');
  const experimentalStagingLint =
    typeof payload.experimentalStagingLint === 'boolean'
      ? payload.experimentalStagingLint
      : Boolean(experimentalLintEl?.checked);
  const userPersona =
    typeof payload.userPersona === 'string'
      ? payload.userPersona.trim()
      : (directorPersonaEl?.value.trim() ?? '');

  setStatus(`AI 导演调度中（${mode}）…`);
  if (directorRunBtn) directorRunBtn.disabled = true;
  const rawMaxTurns =
    typeof payload.maxAgentTurns === 'number'
      ? payload.maxAgentTurns
      : Number.parseInt(directorMaxTurnsEl?.value ?? '', 10);
  const effectiveMaxAgentTurns =
    Number.isFinite(rawMaxTurns) && rawMaxTurns >= 1
      ? Math.min(100, Math.trunc(rawMaxTurns))
      : mode === 'full'
        ? 1
        : 30;
  const reqBodyObj = {
    mode,
    prose,
    previousStage,
    apiBase,
    model,
    ...(apiKey ? { apiKey } : {}),
    ...(userName ? { userName } : {}),
    ...(maxOutputTokens > 0 ? { maxOutputTokens } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    twoStageThresholdChars,
    stage2BatchMaxChars,
    stage2BatchMaxLines,
    ...(experimentalStagingLint ? { experimentalStagingLint: true } : {}),
    ...(userPersona ? { userPersona } : {}),
    ...(payload.worldbookContext ? { worldbookContext: payload.worldbookContext } : {}),
    ...(payload.characterLocks ? { characterLocks: payload.characterLocks } : {}),
    ...(payload.recentAssets ? { recentAssets: payload.recentAssets } : {}),
    ...(loadedLocalRecentFloors.length > 0 ? { recentFloors: loadedLocalRecentFloors } : {}),
    ...(loadedLocalVariables !== null ? { variables: loadedLocalVariables } : {}),
    ...(loadedLocalMesId !== null ? { currentMesId: loadedLocalMesId } : {}),
    maxAgentTurns: effectiveMaxAgentTurns,
    ...(typeof payload.maxToolTurns === 'number' ? { maxToolTurns: payload.maxToolTurns } : {}),
  };
  const reqBodyStr = JSON.stringify(reqBodyObj);
  const requestMeta = {
    proseChars: prose.length,
    bodyKB: Number((new Blob([reqBodyStr]).size / 1024).toFixed(1)),
    recentFloorsCount: loadedLocalRecentFloors.length,
    currentMesId: loadedLocalMesId,
    hasVariables: loadedLocalVariables !== null,
    maxAgentTurns: reqBodyObj.maxAgentTurns ?? null,
    apiBase,
  };
  const streamingEl = document.getElementById('director-streaming');
  const useStream =
    options.autoPlay !== false &&
    (typeof payload.streaming === 'boolean'
      ? payload.streaming
      : streamingEl
        ? Boolean(streamingEl.checked)
        : true);

  let streamLoaded = false;
  let data = null;

  try {
    if (useStream) {
      const resp = await fetch('/api/director/run-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: reqBodyStr,
      });
      if (!resp.ok || !resp.body) {
        let errText = `HTTP ${resp.status}`;
        try {
          const j = await resp.json();
          if (j?.error) errText = j.error;
        } catch {
          // 忽略非 JSON 错误体
        }
        throw new Error(errText);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let sseBuf = '';
      let streamErr = null;

      const handleSseBlock = async (block) => {
        const lines = block.split(/\r?\n/);
        let evName = 'message';
        const dataLines = [];
        for (const line of lines) {
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) return;
        const parsed = JSON.parse(dataLines.join('\n'));
        if (evName === 'progress') {
          if (parsed?.message) setStatus(parsed.message);
          if (
            streamLoaded &&
            controller &&
            (parsed.stage === 'stage2_batch_start' || parsed.stage === 'stage2_batch_done')
          ) {
            const snap = controller.getSnapshot();
            if (snap.streaming && snap.phase !== 'waiting_stream') {
              controller.skin.setStreamStatus(parsed.message, false);
            }
          }
          return;
        }
        if (evName === 'batch') {
          const nextLabel = parsed.isFinal
            ? parsed.partial
              ? `部分完成（至 L${String(parsed.endLine).padStart(3, '0')}）`
              : null
            : `已开播（后台补齐第 ${Math.min(parsed.totalBatches, parsed.batchIndex + 2)}/${parsed.totalBatches} 批）…`;
          if (!streamLoaded) {
            if (!parsed.failed && Array.isArray(parsed.newOps) && parsed.newOps.length > 0) {
              streamLoaded = true;
              setExpectedBanner('', '');
              await loadScriptIntoPlayer(
                {
                  irVersion: 1,
                  source: 'annotations',
                  ops: [...(parsed.seedOps ?? []), ...parsed.newOps],
                },
                {
                  source: 'director',
                  label: `AI 导演(${mode}·流式)`,
                  compileWarnings: parsed.warnings ?? [],
                  stats: {},
                },
                {
                  instant: Boolean(options.instant),
                  streaming: !parsed.isFinal,
                  streamStatusLabel: nextLabel,
                },
              );
            }
          } else if (controller) {
            await controller.appendOps(parsed.newOps ?? [], {
              isFinal: Boolean(parsed.isFinal),
              batchIndex: parsed.batchIndex,
              totalBatches: parsed.totalBatches,
              partial: Boolean(parsed.partial),
              statusLabel: nextLabel,
            });
          }
          return;
        }
        if (evName === 'done') {
          data = parsed;
          return;
        }
        if (evName === 'error') {
          streamErr = parsed?.error ?? '流式导演执行失败';
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        let sepIdx = sseBuf.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = sseBuf.slice(0, sepIdx).trim();
          sseBuf = sseBuf.slice(sepIdx + 2);
          if (block.length > 0) {
            await handleSseBlock(block);
          }
          sepIdx = sseBuf.indexOf('\n\n');
        }
      }
      if (sseBuf.trim().length > 0) {
        await handleSseBlock(sseBuf.trim());
      }
      if (streamErr) {
        throw new Error(streamErr);
      }
      if (!data?.ok) {
        throw new Error(data?.error ?? '流式响应未返回最终结果');
      }
    } else {
      const resp = await fetch('/api/director/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: reqBodyStr,
      });
      data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error ?? `HTTP ${resp.status}`);
      }
    }
    lastDirectorResult = data;

    if (directorJsonlOutEl) {
      directorJsonlOutEl.value = data.jsonl ?? '';
    }
    if (jsonlInput) {
      jsonlInput.value = data.jsonl ?? '';
    }
    if (directorPrevStageEl && data.nextStageSnapshot) {
      directorPrevStageEl.value = JSON.stringify(data.nextStageSnapshot);
    }
    if (directorMetricsEl) {
      const u = data.usage ?? {};
      directorMetricsEl.textContent =
        `模式=${data.mode} · 耗时=${data.latencyMs}ms · 轮次=${data.modelTurns}${data.repaired ? '(含1次自修)' : ''}${data.truncated ? ' [⚠️输出截断]' : ''} · ops=${data.script?.ops?.length ?? 0}\n` +
        `Prompt=${u.promptTokens ?? 0} tok（KV 命中 ${u.cacheHitTokens ?? 0} / ${u.cacheHitRate ?? 0}%）· 输出=${u.completionTokens ?? 0}（思考 ${u.reasoningTokens ?? 0}）\n` +
        `warnings=${data.warnings?.length ?? 0} · infos=${data.infos?.length ?? 0} · 主角拦截=${data.playerPortraitBlockedCount ?? 0}`;
    }
    {
      const rawU = data.usage ?? {};
      const hasExactUsage =
        Number(rawU.promptTokens ?? 0) > 0 || Number(rawU.completionTokens ?? 0) > 0;
      const effectiveUsage = hasExactUsage
        ? {
            promptTokens: Number(rawU.promptTokens ?? 0),
            cacheHitTokens: Number(rawU.cacheHitTokens ?? 0),
            cacheMissTokens: Number(
              rawU.cacheMissTokens ??
                Math.max(0, Number(rawU.promptTokens ?? 0) - Number(rawU.cacheHitTokens ?? 0)),
            ),
            completionTokens: Number(rawU.completionTokens ?? 0),
          }
        : {
            promptTokens:
              Number(rawU.estimatedSystemTokens ?? 0) + Number(rawU.estimatedUserTokens ?? 0),
            cacheHitTokens: 0,
            cacheMissTokens:
              Number(rawU.estimatedSystemTokens ?? 0) + Number(rawU.estimatedUserTokens ?? 0),
            completionTokens:
              typeof player.estimateDeepSeekTokens === 'function'
                ? player.estimateDeepSeekTokens(data.jsonl ?? '')
                : Math.ceil((data.jsonl ?? '').length * 0.6),
          };
      const runCost = computeRunCostCny(effectiveUsage);
      directorCostSession.runs += 1;
      directorCostSession.promptTokens += effectiveUsage.promptTokens;
      directorCostSession.cacheHitTokens += effectiveUsage.cacheHitTokens;
      directorCostSession.cacheMissTokens += effectiveUsage.cacheMissTokens;
      directorCostSession.completionTokens += effectiveUsage.completionTokens;
      directorCostSession.lastCostCny = runCost;
      directorCostSession.totalCostCny += runCost;
      directorCostSession.lastUsageEstimated = !hasExactUsage;
      renderDirectorCostSummary(effectiveUsage);
    }
    lastDirectorDebugRecord = {
      at: new Date().toISOString(),
      ok: true,
      mode: data.mode,
      model: data.model,
      latencyMs: data.latencyMs,
      modelTurns: data.modelTurns,
      toolCallCount: data.toolCallCount ?? 0,
      repaired: Boolean(data.repaired),
      truncated: Boolean(data.truncated),
      finishReasons: data.finishReasons ?? [],
      playerPortraitBlockedCount: data.playerPortraitBlockedCount ?? 0,
      requestMeta,
      script: data.script ?? null,
      usage: data.usage ?? null,
      stats: data.stats ?? null,
      pretag: data.pretag ?? null,
      vfsSummary: data.vfsSummary ?? null,
      trace: data.trace ?? [],
      warnings: data.warnings ?? [],
      infos: data.infos ?? [],
      scratchpadNote: data.scratchpadNote ?? null,
      nextStageSnapshot: data.nextStageSnapshot ?? null,
      userPrompt: data.userPrompt ?? '',
      jsonl: data.jsonl ?? '',
    };
    directorRunLogHistory.push(lastDirectorDebugRecord);
    if (directorRunLogHistory.length > 20) directorRunLogHistory.shift();
    renderDirectorDebugLog();

    const scriptToPlay = data.playableScript ?? data.script;
    if (options.autoPlay !== false && scriptToPlay && Array.isArray(scriptToPlay.ops)) {
      if (!streamLoaded) {
        setExpectedBanner('', '');
        await loadScriptIntoPlayer(
          scriptToPlay,
          {
            source: 'director',
            label: `AI 导演(${data.mode})`,
            compileWarnings: data.warnings ?? [],
            stats: {
              ...(data.stats ?? {}),
              latencyMs: data.latencyMs,
              cacheHitRate: data.usage?.cacheHitRate ?? 0,
              infos: data.infos?.length ?? 0,
            },
          },
          { instant: Boolean(options.instant) },
        );
      } else if (controller?.getSnapshot().streaming) {
        await controller.appendOps([], {
          isFinal: true,
          partial: Boolean(data.partial),
          statusLabel: data.partial ? `部分完成（${data.completedLineRange ?? '前序批次'}）` : null,
        });
      }
    }
    return data;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    lastDirectorDebugRecord = {
      at: new Date().toISOString(),
      ok: false,
      mode,
      model,
      error: errMsg,
      requestMeta,
      trace: [],
      warnings: [],
      infos: [],
    };
    directorRunLogHistory.push(lastDirectorDebugRecord);
    if (directorRunLogHistory.length > 20) directorRunLogHistory.shift();
    renderDirectorDebugLog();
    throw err;
  } finally {
    if (directorRunBtn) directorRunBtn.disabled = false;
  }
}

directorLogTabsEl?.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('button[data-log-tab]');
  if (!btn?.dataset?.logTab) return;
  activeDirectorLogTab = btn.dataset.logTab;
  renderDirectorDebugLog();
});

directorLogCopyBtn?.addEventListener('click', () => {
  const payload = JSON.stringify(
    {
      latest: lastDirectorDebugRecord,
      historyCount: directorRunLogHistory.length,
      history: directorRunLogHistory,
    },
    null,
    2,
  );
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard
      .writeText(payload)
      .then(() => setStatus('已复制完整导演调试日志（JSON）到剪贴板'))
      .catch(() => setStatus('剪贴板复制失败，请使用「导出 .json」'));
  } else {
    setStatus('当前环境不支持剪贴板 API，请使用「导出 .json」');
  }
});

directorLogExportBtn?.addEventListener('click', () => {
  const payload = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      latest: lastDirectorDebugRecord,
      history: directorRunLogHistory,
    },
    null,
    2,
  );
  const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ark-pg-director-log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus('已导出完整导演调试日志 JSON 文件');
});

function buildClientMarkdownReport(record) {
  if (!record) return '# 无可用导演运行记录\n';
  const u = record.usage ?? {};
  const lines = [
    '# AI 导演运行诊断摘要',
    '',
    `- **时间**: ${record.at ?? new Date().toISOString()}`,
    `- **模型 / 模式**: \`${record.model ?? '-'}\` / \`${record.mode ?? '-'}\``,
    `- **耗时 / 轮次 / 工具**: ${record.latencyMs ?? 0} ms / ${record.modelTurns ?? 0} 轮 / ${record.toolCallCount ?? 0} 次 | 截断: ${record.truncated ? '是' : '否'}`,
    `- **finish_reason**: ${(record.finishReasons ?? []).join(' → ') || '-'}`,
    `- **Token**: Prompt ${u.promptTokens ?? 0}（命中 ${u.cacheHitTokens ?? 0} / ${u.cacheHitRate ?? 0}%）| 输出 ${u.completionTokens ?? 0}（思考 ${u.reasoningTokens ?? 0}）`,
    `- **Warnings (${(record.warnings ?? []).length})**: ${(record.warnings ?? []).join(' ; ') || '无'}`,
    `- **主角立绘拦截**: ${record.playerPortraitBlockedCount ?? 0}`,
    '',
    '## 轨迹',
    '```',
    formatDirectorLogView(record, 'trace'),
    '```',
  ];
  return `${lines.join('\n')}\n`;
}

directorLogExportMdBtn?.addEventListener('click', async () => {
  if (!lastDirectorDebugRecord) {
    setStatus('暂无可导出的导演运行日志');
    return;
  }
  let mdText = buildClientMarkdownReport(lastDirectorDebugRecord);
  try {
    const resp = await fetch('/api/playground/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'playground-ui',
        floor: lastDirectorDebugRecord.requestMeta?.currentMesId ?? undefined,
        latest: lastDirectorDebugRecord,
      }),
    });
    if (resp.ok) {
      const saved = await resp.json();
      if (typeof saved.markdown === 'string') mdText = saved.markdown;
    }
  } catch {
    // 离线降级为客户端生成 Markdown
  }
  const blob = new Blob([mdText], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ark-pg-director-report-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus('已导出 Markdown 诊断摘要（.md）');
});

directorLogSaveDiskBtn?.addEventListener('click', async () => {
  if (!lastDirectorDebugRecord) {
    setStatus('暂无可落盘的导演运行日志');
    return;
  }
  try {
    const floorTag =
      lastDirectorDebugRecord.requestMeta?.currentMesId !== null &&
      lastDirectorDebugRecord.requestMeta?.currentMesId !== undefined
        ? `floor${lastDirectorDebugRecord.requestMeta.currentMesId}`
        : 'manual';
    const resp = await fetch('/api/playground/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'playground-ui',
        label: `${floorTag}_${lastDirectorDebugRecord.mode ?? 'run'}`,
        floor: lastDirectorDebugRecord.requestMeta?.currentMesId ?? undefined,
        exportedAt: new Date().toISOString(),
        latest: lastDirectorDebugRecord,
        historyCount: directorRunLogHistory.length,
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error ?? `HTTP ${resp.status}`);
    }
    setStatus(`已脱敏落盘：${data.jsonPath} 与 ${data.mdPath}`);
  } catch (err) {
    setStatus(`落盘失败：${err instanceof Error ? err.message : String(err)}`);
  }
});

directorPretagPreviewBtn?.addEventListener('click', async () => {
  const prose = directorProseEl?.value ?? '';
  if (!prose.trim()) {
    setStatus('请先输入或载入楼层正文再执行预标预览');
    return;
  }
  try {
    const resp = await fetch('/api/director/pretag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prose, variables: loadedLocalVariables }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error ?? `HTTP ${resp.status}`);
    }
    lastDirectorDebugRecord = {
      ...(lastDirectorDebugRecord ?? { at: new Date().toISOString(), ok: true }),
      pretag: data,
    };
    activeDirectorLogTab = 'pretag';
    renderDirectorDebugLog();
    setStatus(
      `预标完成（零 LLM）：原文 ${data.originalChars} 字 → 保留正文 ${data.proseChars} 字 · 折叠非正文 ${data.foldedChars} 字 · 选项 ${data.detectedChoices?.length ?? 0} 条 · 线索 ${data.statusClues?.length ?? 0} 条`,
    );
  } catch (err) {
    setStatus(`预标预览失败：${err instanceof Error ? err.message : String(err)}`);
  }
});

localChatImportBtn?.addEventListener('click', () => {
  localChatImportInput?.click();
});

localChatImportInput?.addEventListener('change', () => {
  const file = localChatImportInput.files?.[0];
  if (file) {
    void handleImportedChatFile(file).catch((err) => {
      setStatus(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }
  localChatImportInput.value = '';
});

if (localChatBoxEl) {
  localChatBoxEl.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  localChatBoxEl.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void handleImportedChatFile(file).catch((err) => {
        setStatus(`拖拽导入失败：${err instanceof Error ? err.message : String(err)}`);
      });
    }
  });
}

directorLogClearBtn?.addEventListener('click', () => {
  lastDirectorDebugRecord = null;
  directorRunLogHistory.length = 0;
  renderDirectorDebugLog();
  setStatus('已清空导演调试日志');
});

tabBtnDirector?.addEventListener('click', () => setActiveTab('director'));
tabBtnDebug?.addEventListener('click', () => setActiveTab('debug'));

directorToggleBtn?.addEventListener('click', () => {
  const isOpen = hostMain.classList.contains('panel-open');
  if (isOpen && activePanelTab === 'director') {
    hostMain.classList.remove('panel-open');
  } else {
    setActiveTab('director');
    hostMain.classList.add('panel-open');
  }
  frame.fit();
});

panelToggleBtn.addEventListener('click', () => {
  const isOpen = hostMain.classList.contains('panel-open');
  if (isOpen && activePanelTab === 'debug') {
    hostMain.classList.remove('panel-open');
  } else {
    setActiveTab('debug');
    hostMain.classList.add('panel-open');
  }
  frame.fit();
});

directorModeEl?.addEventListener('change', () => {
  const nextMode =
    directorModeEl.value === 'full' ? 'full' : directorModeEl.value === 'tiered' ? 'tiered' : 'd0';
  const nextTurns = nextMode === 'full' ? 1 : 30;
  extSettings = {
    ...extSettings,
    indexMode: nextMode,
    maxAgentTurns: nextTurns,
  };
  if (directorMaxTurnsEl) {
    directorMaxTurnsEl.value = String(nextTurns);
  }
  if (typeof player.writeStExtensionSettings === 'function') {
    extSettings = player.writeStExtensionSettings(extSettings, window);
  }
  controller?.skin?.setExtensionSettings?.(extSettings);
  updateDirectorIndexBadge();
});

directorMaxTurnsEl?.addEventListener('change', () => {
  const parsed = Number.parseInt(directorMaxTurnsEl.value, 10);
  if (Number.isFinite(parsed) && parsed >= 1) {
    const clamped = Math.min(100, Math.trunc(parsed));
    directorMaxTurnsEl.value = String(clamped);
    extSettings = { ...extSettings, maxAgentTurns: clamped };
    if (typeof player.writeStExtensionSettings === 'function') {
      extSettings = player.writeStExtensionSettings(extSettings, window);
    }
    controller?.skin?.setExtensionSettings?.(extSettings);
  }
});

abRunRefreshBtn?.addEventListener('click', () => {
  void refreshAbRunsList();
});

abRunLoadBtn?.addEventListener('click', () => {
  void loadSelectedAbRun();
});

localChatFileEl?.addEventListener('change', () => {
  void selectLocalChatFile(localChatFileEl.value);
});

localChatLoadBtn?.addEventListener('click', () => {
  loadSelectedLocalChatFloor();
});

directorCostResetBtn?.addEventListener('click', () => {
  directorCostSession.runs = 0;
  directorCostSession.promptTokens = 0;
  directorCostSession.cacheHitTokens = 0;
  directorCostSession.cacheMissTokens = 0;
  directorCostSession.completionTokens = 0;
  directorCostSession.totalCostCny = 0;
  directorCostSession.lastCostCny = 0;
  directorCostSession.lastUsageEstimated = false;
  renderDirectorCostSummary(null);
});

for (const priceInput of [priceCacheHitEl, priceCacheMissEl, priceOutputEl]) {
  priceInput?.addEventListener('change', () => {
    if (lastDirectorResult?.usage) {
      directorCostSession.lastCostCny = computeRunCostCny(lastDirectorResult.usage);
    }
    renderDirectorCostSummary(lastDirectorResult?.usage ?? null);
  });
}

directorSampleBtn?.addEventListener('click', () => {
  if (directorProseEl) {
    directorProseEl.value = DIRECTOR_SAMPLE_PROSE;
  }
});

directorClearSnapBtn?.addEventListener('click', () => {
  if (directorPrevStageEl) {
    directorPrevStageEl.value = '';
  }
});

directorRunBtn?.addEventListener('click', () => {
  void runDirector().catch((error) => {
    const msg = error instanceof Error ? error.message : String(error);
    if (directorMetricsEl) directorMetricsEl.textContent = `调度失败：${msg}`;
    setStatus(`导演失败：${msg}`);
  });
});

directorReplayJsonlBtn?.addEventListener('click', () => {
  const text = directorJsonlOutEl?.value ?? '';
  if (!text.trim()) return;
  const seed = lastDirectorResult?.seedOps ?? [];
  void (async () => {
    const resp = await fetch('/api/director/meta', { cache: 'no-store' });
    void resp;
    // 用全量白名单通过服务端或本地直接重播（无白名单时直接提取文本中的 ID 放行以便快速手工微调）
    const ids = { backgrounds: new Set(), portraits: new Set(), bgms: new Set() };
    for (const line of text.split(/\r?\n/u)) {
      try {
        const obj = JSON.parse(line);
        const p = obj?.payload ?? {};
        if (typeof p.background === 'string') ids.backgrounds.add(p.background);
        if (typeof p.bgm === 'string') ids.bgms.add(p.bgm);
        if (Array.isArray(p.actors)) {
          for (const a of p.actors) {
            if (typeof a?.portraitId === 'string') ids.portraits.add(a.portraitId);
          }
        }
      } catch {
        // 忽略非法行交由编译器报错
      }
    }
    const compiled = player.compileFromAnnotations({
      jsonl: text,
      allowedAssets: {
        backgrounds: [...ids.backgrounds],
        portraits: [...ids.portraits],
        bgms: [...ids.bgms],
      },
      silentMissingEmotionMap: true,
    });
    await loadScriptIntoPlayer(
      { irVersion: 1, source: 'annotations', ops: [...seed, ...compiled.script.ops] },
      {
        source: 'annotations',
        label: 'JSONL 重播',
        compileWarnings: compiled.warnings,
        stats: compiled.stats,
      },
    );
  })().catch((error) => {
    setStatus(`重播失败：${error instanceof Error ? error.message : String(error)}`);
  });
});

storyFilter.addEventListener('input', () => {
  void refreshStories(storyFilter.value);
});

storyLoadBtn.addEventListener('click', () => {
  if (storySelect.value) {
    void loadStory(storySelect.value).catch((error) => {
      setStatus(`错误：${error.message}`);
    });
  }
});

dslRunBtn.addEventListener('click', () => {
  void playDsl(dslInput.value, '自定义 DSL').catch((error) => {
    setStatus(`错误：${error.message}`);
  });
});

dslStepBtn.addEventListener('click', () => {
  if (controller !== null) {
    void controller.advance();
  }
});

jsonlRunBtn.addEventListener('click', () => {
  void playAnnotations(jsonlInput.value).catch((error) => {
    setStatus(`错误：${error.message}`);
  });
});

let resolveReady;
const readyPromise = new Promise((resolve) => {
  resolveReady = resolve;
});

window.__ARK_LOCAL_HOST__ = {
  ready: readyPromise,
  initCatalogs,
  loadPreset,
  loadStory,
  playDsl,
  playAnnotations,
  runDirector,
  getDirectorMeta: () => directorMeta,
  getController: () => controller,
  getSnapshot: () => (controller ? controller.getSnapshot() : null),
  getDiagnostics: () => lastDiagnostics,
  getLayoutMetrics,
  version: player.VERSION,
};

async function boot() {
  try {
    await initCatalogs();
    await Promise.all([
      initShowcaseList(),
      refreshStories(),
      initDirectorMeta(),
      refreshLocalChatsList(),
      refreshAbRunsList(),
    ]);
    const params = new URLSearchParams(window.location.search);
    const preset = params.get('preset') ?? 'interactive';
    const story = params.get('story');
    const instant = params.get('instant') === '1';
    if (story) {
      await loadStory(story, { instant });
    } else {
      await loadPreset(preset, { instant });
    }
  } catch (error) {
    setStatus(`初始化失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    resolveReady();
  }
}

void boot();
