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
const panelToggleBtn = document.getElementById('panel-toggle');
const dslInput = document.getElementById('dsl-input');
const dslRunBtn = document.getElementById('dsl-run');
const dslStepBtn = document.getElementById('dsl-step');
const jsonlInput = document.getElementById('jsonl-input');
const jsonlRunBtn = document.getElementById('jsonl-run');

let showcaseItems = [];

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

panelToggleBtn.addEventListener('click', () => {
  hostMain.classList.toggle('panel-open');
  frame.fit();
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
  getController: () => controller,
  getSnapshot: () => (controller ? controller.getSnapshot() : null),
  getDiagnostics: () => lastDiagnostics,
  getLayoutMetrics,
  version: player.VERSION,
};

async function boot() {
  try {
    await initCatalogs();
    await Promise.all([initShowcaseList(), refreshStories()]);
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
