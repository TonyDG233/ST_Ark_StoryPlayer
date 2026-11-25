/**
 * 极薄本地宿主壳：直接消费 `dist/index.js` 暴露的 `window.ArkStoryPlayer` 生产本体，
 * 通过本地只读资产代理 `/api/assets/*` 与 `/data/generated/*` 驱动真实渲染。
 * 暴露 `window.__ARK_LOCAL_HOST__` 供 Playwright 与 agent-browser 精准断言。
 */

const player = window.ArkStoryPlayer;
if (!player) {
  throw new Error('window.ArkStoryPlayer 未加载：请先执行 pnpm build 生成 dist/index.js');
}

const stageHost = document.getElementById('stage-host');
const hostMain = document.getElementById('host-main');
const statusEl = document.getElementById('host-status');
const diagEl = document.getElementById('host-diag');
const storyFilter = document.getElementById('story-filter');
const storySelect = document.getElementById('story-select');
const storyLoadBtn = document.getElementById('story-load');
const panelToggleBtn = document.getElementById('panel-toggle');
const dslInput = document.getElementById('dsl-input');
const dslRunBtn = document.getElementById('dsl-run');
const dslStepBtn = document.getElementById('dsl-step');
const jsonlInput = document.getElementById('jsonl-input');
const jsonlRunBtn = document.getElementById('jsonl-run');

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
let activeRenderer = null;
let lastDiagnostics = {
  ready: false,
  source: null,
  warnings: [],
  applied: 0,
  stats: {},
};

const frame = player.createStageFrame({ doc: document, container: stageHost });
const stageCanvas = document.createElement('div');
stageCanvas.style.position = 'absolute';
stageCanvas.style.inset = '0';
frame.element.appendChild(stageCanvas);

const skin = player.createAvgSkin({
  doc: document,
  onPrev() {},
  onAuto() {},
  onSkip() {},
  onToggle() {},
});
skin.setVisible(true);
frame.element.appendChild(skin.element);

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

function resetRenderer() {
  if (activeRenderer !== null) {
    activeRenderer.dispose();
    activeRenderer = null;
  }
  stageCanvas.replaceChildren();
  skin.setSpeaker(null);
  skin.setText('');
  skin.setAdvance(false);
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

async function renderScript(script, meta) {
  if (portraitLayouts === null) {
    await initCatalogs();
  }
  resetRenderer();
  const renderer = player.createStageRenderer({
    doc: document,
    container: stageCanvas,
    assetLoader,
    portraitLayouts,
    instant: true,
    reducedMotion: true,
    dialogMode: 'external',
    onDialog(state) {
      if (!state.visible) {
        skin.setAdvance(false);
        return;
      }
      skin.setSpeaker(state.speaker);
      skin.setText(state.text);
      skin.setAdvance(state.done);
    },
  });
  activeRenderer = renderer;
  const result = await renderer.render(script);
  lastDiagnostics = {
    ready: true,
    source: meta.source,
    warnings: [...(meta.compileWarnings ?? []), ...result.warnings],
    applied: result.applied,
    stats: meta.stats ?? {},
    slots: renderer.getSprites().getSlots(),
  };
  renderDiag();
  setStatus(`${meta.label} · ops=${result.applied} · warnings=${lastDiagnostics.warnings.length}`);
  return lastDiagnostics;
}

async function playDsl(dslText, label = 'DSL', maxOps = undefined) {
  dslInput.value = dslText;
  const compiled = player.compileFromDsl(dslText);
  const ops =
    typeof maxOps === 'number' && maxOps > 0
      ? compiled.script.ops.slice(0, maxOps)
      : compiled.script.ops;
  return renderScript(
    { irVersion: 1, source: 'dsl', ops },
    {
      source: 'dsl',
      label,
      compileWarnings: compiled.warnings,
      stats: { ...compiled.stats, totalOps: compiled.script.ops.length, renderedOps: ops.length },
    },
  );
}

async function playAnnotations(jsonlText, allowedAssets, emotionMap) {
  jsonlInput.value = jsonlText;
  const compiled = player.compileFromAnnotations({
    jsonl: jsonlText,
    allowedAssets: allowedAssets ?? { backgrounds: [], portraits: [], bgms: [] },
    ...(emotionMap ? { emotionMap } : {}),
  });
  return renderScript(compiled.script, {
    source: 'annotations',
    label: 'JSONL',
    compileWarnings: compiled.warnings,
    stats: compiled.stats,
  });
}

async function loadPreset(name) {
  setStatus(`加载预设 ${name}…`);
  const resp = await fetch(`/api/presets/${encodeURIComponent(name)}`, { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`预设 ${name} 加载失败：HTTP ${resp.status}`);
  }
  const preset = await resp.json();
  return playDsl(preset.dsl, preset.title);
}

async function refreshStories(query = '') {
  const resp = await fetch(`/api/stories/list?q=${encodeURIComponent(query)}&limit=80`, {
    cache: 'no-store',
  });
  if (!resp.ok) {
    return;
  }
  const data = await resp.json();
  storySelect.replaceChildren();
  for (const item of data.items ?? []) {
    const option = document.createElement('option');
    option.value = item.path;
    option.textContent = `${item.path} (${Math.ceil(item.bytes / 1024)} KB)`;
    storySelect.appendChild(option);
  }
}

async function loadStory(relPath, maxOps = 40) {
  setStatus(`读取真实剧本 ${relPath}…`);
  const resp = await fetch(`/api/stories/read?path=${encodeURIComponent(relPath)}`, {
    cache: 'no-store',
  });
  if (!resp.ok) {
    throw new Error(`读取剧本失败：${relPath} (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  return playDsl(data.dsl, relPath, maxOps);
}

function getLayoutMetrics() {
  const frameRect = frame.element.getBoundingClientRect();
  const slots = Array.from(stageCanvas.querySelectorAll('.ark-sp-sprite')).map((el) => {
    const media = el.querySelector('img, canvas');
    const style = el.style;
    return {
      slot: Number(el.dataset.slot),
      active: el.classList.contains('ark-sp-active'),
      focused: el.classList.contains('ark-sp-focus'),
      dimmed: el.classList.contains('ark-sp-dim'),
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
  return {
    frame: { width: frameRect.width, height: frameRect.height },
    slots,
    speaker: document.querySelector('.ark-sp-speaker')?.textContent ?? '',
    text: document.querySelector('.ark-sp-text')?.textContent ?? '',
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
  const lines = dslInput.value.split(/\r?\n/);
  const nextCount = Math.min(lines.length, (lastDiagnostics.stats?.renderedOps ?? 0) + 5);
  void playDsl(dslInput.value, '步进 DSL', nextCount).catch((error) => {
    setStatus(`错误：${error.message}`);
  });
});

jsonlRunBtn.addEventListener('click', () => {
  void playAnnotations(jsonlInput.value).catch((error) => {
    setStatus(`错误：${error.message}`);
  });
});

const readyPromise = Promise.all([initCatalogs(), refreshStories()]).catch((error) => {
  setStatus(`初始化失败：${error instanceof Error ? error.message : String(error)}`);
  throw error;
});

window.__ARK_LOCAL_HOST__ = {
  ready: readyPromise,
  loadPreset,
  loadStory,
  playDsl,
  playAnnotations,
  getDiagnostics: () => lastDiagnostics,
  getLayoutMetrics,
  getSourceVersion: () => sourceVersion,
};
