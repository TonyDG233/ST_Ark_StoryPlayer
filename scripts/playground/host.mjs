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
const directorIndexBadgeEl = document.getElementById('director-index-badge');
const localChatFileEl = document.getElementById('local-chat-file');
const localChatFloorEl = document.getElementById('local-chat-floor');
const localChatLoadBtn = document.getElementById('local-chat-load');
const directorProseEl = document.getElementById('director-prose');
const directorRunBtn = document.getElementById('director-run');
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
    hitPerMillion: num(priceCacheHitEl, 0.2),
    missPerMillion: num(priceCacheMissEl, 2.0),
    outputPerMillion: num(priceOutputEl, 3.0),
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
        apiBase: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: '',
        indexMode: 'tiered',
        maxToolTurns: 3,
        maxAgentTurns: 15,
        maxContextTokens: 400000,
        enablePrtsWikiSearch: true,
        prtsOnlineAssets: true,
        bindUserMacro: true,
      };
const localDirectorCache =
  typeof player.createFloorDirectorCache === 'function' ? player.createFloorDirectorCache() : null;

function syncDirectorPanelFromExtSettings() {
  if (directorModeEl && directorModeEl.value !== extSettings.indexMode) {
    directorModeEl.value = extSettings.indexMode;
    updateDirectorIndexBadge();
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
    onStateChange(snapshot) {
      updateDiagnosticsFromSnapshot(snapshot);
    },
  });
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
  await ctrl.load(script, { startImmediately: true });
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
  placeholder.textContent = '🎬 全景演出演示集（10 场景巡检）…';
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
  const mode = directorModeEl?.value === 'tiered' ? 'tiered' : 'full';
  const idx = directorMeta.indexStats?.[mode];
  const cat = directorMeta.catalogStats;
  if (!idx || !cat) {
    return;
  }
  const envHint = directorMeta.hasEnvApiKey
    ? '密钥：.env.local 已就绪'
    : '密钥：请在上方输入或配置 .env.local';
  directorIndexBadgeEl.textContent =
    `[${mode}] 估算 System ≈ ${idx.estimatedSystemTokens} tok（角色 ${idx.characterEntities} 实体/${idx.characterPacks} 包 · 背景 ${idx.backgrounds} · BGM ${idx.bgms}）\n` +
    `全库：已标表情 ${cat.faceTaggedPacks}/${cat.characterPacks} 包 · 背景语义 ${cat.semanticTaggedBackgrounds}/${cat.sceneBackgrounds} · ${envHint}`;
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

async function selectLocalChatFile(fileName) {
  loadedLocalChatDoc = null;
  loadedLocalRecentFloors = [];
  if (!localChatFloorEl) return;
  localChatFloorEl.replaceChildren();
  if (!fileName) return;
  const resp = await fetch(`/api/local-chats/read?file=${encodeURIComponent(fileName)}`, {
    cache: 'no-store',
  });
  if (!resp.ok) return;
  loadedLocalChatDoc = await resp.json();
  const floors = Array.isArray(loadedLocalChatDoc?.floors) ? loadedLocalChatDoc.floors : [];
  for (const f of floors) {
    const opt = document.createElement('option');
    opt.value = `floor:${f.mesId}`;
    opt.textContent = `#${f.mesId} ${f.isUser ? '[用户]' : '[AI]'} ${f.name || ''} (${String(f.mes ?? '').length}字)`;
    localChatFloorEl.appendChild(opt);
  }
  const swipes = Array.isArray(loadedLocalChatDoc?.openingSwipes)
    ? loadedLocalChatDoc.openingSwipes
    : [];
  for (const sw of swipes) {
    const opt = document.createElement('option');
    opt.value = `swipe:${sw.swipeId}`;
    opt.textContent = `[开局 Swipe #${sw.swipeId}] (${String(sw.mes ?? '').length}字)`;
    localChatFloorEl.appendChild(opt);
  }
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
      loadedLocalRecentFloors = floors
        .filter((f) => f.mesId < mesId)
        .map((f) => ({
          mesId: f.mesId,
          isUser: Boolean(f.isUser),
          speaker: f.name || (f.isUser ? '博士' : '角色'),
          text: String(f.mes ?? ''),
        }));
      setStatus(
        `已载入本地楼层 #${mesId}（附带 ${loadedLocalRecentFloors.length} 层前文供 VFS 检索）`,
      );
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
    if (directorApiBaseEl && !directorApiBaseEl.value) {
      directorApiBaseEl.value = directorMeta.defaultApiBase ?? 'https://api.deepseek.com/v1';
    }
    if (directorModelEl && !directorModelEl.value) {
      directorModelEl.value = directorMeta.defaultModel ?? 'deepseek-chat';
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
    return directorMeta;
  } catch {
    return null;
  }
}

async function runDirector(payload = {}, options = {}) {
  const mode = payload.mode ?? (directorModeEl?.value === 'tiered' ? 'tiered' : 'full');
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

  setStatus(`AI 导演调度中（${mode}）…`);
  if (directorRunBtn) directorRunBtn.disabled = true;
  try {
    const resp = await fetch('/api/director/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        prose,
        previousStage,
        apiBase,
        model,
        ...(apiKey ? { apiKey } : {}),
        ...(loadedLocalRecentFloors.length > 0 ? { recentFloors: loadedLocalRecentFloors } : {}),
        ...(typeof payload.maxAgentTurns === 'number'
          ? { maxAgentTurns: payload.maxAgentTurns }
          : {}),
        ...(typeof payload.maxToolTurns === 'number' ? { maxToolTurns: payload.maxToolTurns } : {}),
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error ?? `HTTP ${resp.status}`);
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
        `模式=${data.mode} · 耗时=${data.latencyMs}ms · 轮次=${data.modelTurns}${data.repaired ? '(含1次自修)' : ''} · ops=${data.script?.ops?.length ?? 0}\n` +
        `Prompt=${u.promptTokens ?? 0} tok（KV 缓存命中 ${u.cacheHitTokens ?? 0} / ${u.cacheHitRate ?? 0}%）· 输出=${u.completionTokens ?? 0} tok\n` +
        `warnings=${data.warnings?.length ?? 0} · infos=${data.infos?.length ?? 0}`;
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
    if (directorTraceEl) {
      directorTraceEl.textContent = JSON.stringify(
        {
          modelTurns: data.modelTurns,
          toolCallCount: data.toolCallCount ?? 0,
          trace: data.trace,
          warnings: data.warnings,
          infos: data.infos,
          nextStageSnapshot: data.nextStageSnapshot,
          userPromptPreview:
            typeof data.userPrompt === 'string' ? data.userPrompt.slice(0, 1400) : '',
        },
        null,
        2,
      );
    }

    const scriptToPlay = data.playableScript ?? data.script;
    if (options.autoPlay !== false && scriptToPlay && Array.isArray(scriptToPlay.ops)) {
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
    }
    return data;
  } finally {
    if (directorRunBtn) directorRunBtn.disabled = false;
  }
}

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
  const nextMode = directorModeEl.value === 'full' ? 'full' : 'tiered';
  extSettings = {
    ...extSettings,
    indexMode: nextMode,
    maxAgentTurns: nextMode === 'full' ? 1 : 15,
  };
  if (typeof player.writeStExtensionSettings === 'function') {
    extSettings = player.writeStExtensionSettings(extSettings, window);
  }
  controller?.setExtensionSettings(extSettings);
  updateDirectorIndexBadge();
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
