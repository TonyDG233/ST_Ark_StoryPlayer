const state = {
  data: null,
  packId: null,
  index: null,
  zoom: 100,
  edits: new Map(),
  filters: { low: false, unreviewed: false, text: '' },
};

const byId = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function status(message, kind = 'info') {
  const node = byId('status');
  node.textContent = message;
  node.dataset.kind = kind;
}

function currentPack() {
  return state.data?.packs.find((pack) => pack.packId === state.packId) ?? null;
}

function editsFor(packId) {
  let map = state.edits.get(packId);
  if (!map) {
    map = new Map();
    state.edits.set(packId, map);
  }
  return map;
}

function emotionFor(pack, cell) {
  const edited = state.edits.get(pack.packId)?.get(cell.index);
  return edited ?? cell.override?.emotion ?? cell.ai?.emotion ?? '平静';
}

function filteredPacks() {
  const packs = state.data?.packs ?? [];
  return packs.filter((pack) => {
    if (state.filters.low && pack.lowConfidence === 0) {
      return false;
    }
    if (state.filters.unreviewed && pack.reviewed) {
      return false;
    }
    if (state.filters.text) {
      const needle = state.filters.text.toLowerCase();
      const haystack = `${pack.packId} ${pack.displayName}`.toLowerCase();
      if (!haystack.includes(needle)) {
        return false;
      }
    }
    return true;
  });
}

function renderPackList() {
  const list = byId('pack-list');
  list.replaceChildren();
  const packs = filteredPacks();
  if (packs.length === 0) {
    list.append(el('p', 'empty', '没有匹配的角色包。'));
    return;
  }
  for (const pack of packs) {
    const item = el('button', 'pack-item');
    item.type = 'button';
    item.dataset.pack = pack.packId;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(pack.packId === state.packId));
    if (pack.packId === state.packId) {
      item.classList.add('active');
    }
    const name = el('span', 'pack-name', pack.displayName);
    const meta = el(
      'span',
      'pack-meta',
      `热度 ${pack.heat} · 低置信 ${pack.lowConfidence}${pack.reviewed ? ' · 已校对' : ''}`,
    );
    item.append(name, meta);
    item.addEventListener('click', () => selectPack(pack.packId));
    list.append(item);
  }
}

function selectPack(packId) {
  state.packId = packId;
  const pack = currentPack();
  state.index = pack?.cells[0]?.index ?? null;
  renderPackList();
  renderViewer();
  renderDetail();
}

function applyZoom() {
  const pack = currentPack();
  const stack = document.querySelector('.sheet-stack');
  if (!pack || !stack || !pack.image) {
    return;
  }
  stack.style.width = `${(pack.image.width * state.zoom) / 100}px`;
  stack.style.height = `${(pack.image.height * state.zoom) / 100}px`;
  byId('zoom-value').textContent = `${state.zoom}%`;
}

function renderViewer() {
  const viewer = byId('viewer');
  viewer.replaceChildren();
  const pack = currentPack();
  if (!pack) {
    viewer.append(el('p', 'empty', '选择角色包后显示拼图。'));
    byId('pack-title').textContent = '请选择左侧角色包';
    byId('pack-stats').textContent = '';
    return;
  }
  byId('pack-title').textContent = `${pack.displayName}（${pack.packId}）`;
  byId('pack-stats').textContent = `${pack.cells.length} 格 · ${pack.cols} 列 · 热度 ${pack.heat}`;
  if (!pack.image) {
    viewer.append(el('p', 'empty', '该包没有有效格子。'));
    return;
  }

  const stack = el('div', 'sheet-stack');
  const image = el('img', 'sheet');
  image.src = pack.sheetUrl;
  image.alt = `${pack.displayName} 拼图`;
  image.draggable = false;
  const grid = el('div', 'cell-grid');
  grid.style.gridTemplateColumns = `repeat(${pack.cols}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${pack.rows}, 1fr)`;

  const editMap = state.edits.get(pack.packId);
  for (const cell of pack.cells) {
    const button = el('button', 'cell-hit');
    button.type = 'button';
    button.dataset.index = String(cell.index);
    button.title = `#${cell.index} ${cell.sprite}`;
    if (cell.index === state.index) {
      button.classList.add('current');
    }
    if (cell.reviewed || editMap?.has(cell.index)) {
      button.classList.add('reviewed');
    }
    if (cell.lowConfidence) {
      button.classList.add('low');
    }
    button.addEventListener('click', () => {
      state.index = cell.index;
      renderViewer();
      renderDetail();
    });
    grid.append(button);
  }
  stack.append(image, grid);
  viewer.append(stack);
  applyZoom();
  image.addEventListener('load', applyZoom, { once: true });
}

function renderDetail() {
  const detail = byId('detail');
  detail.replaceChildren();
  const pack = currentPack();
  const cell = pack?.cells.find((item) => item.index === state.index);
  if (!pack || !cell) {
    detail.append(el('p', 'empty', '选中格子后显示 AI 情绪与先验。'));
    return;
  }

  const head = el('div', 'detail-head');
  head.append(el('strong', null, `#${cell.index}`), el('span', 'muted', cell.sprite));
  detail.append(head);

  const prior = el('div', 'row');
  prior.append(el('span', 'label', '先验'));
  const chips = el('div', 'chips');
  if (cell.emotionPrior.length === 0) {
    chips.append(el('span', 'muted', '无'));
  } else {
    for (const emotion of cell.emotionPrior) {
      chips.append(el('span', 'chip', emotion));
    }
  }
  prior.append(chips);
  detail.append(prior);

  const ai = el('div', 'row');
  ai.append(el('span', 'label', 'AI'));
  if (cell.ai) {
    const confidence = cell.ai.confidence === null ? 'n/a' : cell.ai.confidence.toFixed(2);
    ai.append(el('span', null, `${cell.ai.emotion} · 置信度 ${confidence}`));
  } else {
    ai.append(el('span', 'muted', '无结果'));
  }
  detail.append(ai);

  if (cell.ai?.appearance) {
    const appearance = el('div', 'row');
    appearance.append(el('span', 'label', '外观'), el('span', null, cell.ai.appearance));
    detail.append(appearance);
  }

  const current = el('div', 'row');
  current.append(
    el('span', 'label', '当前'),
    el('span', 'current-emotion', emotionFor(pack, cell)),
  );
  detail.append(current);

  const choices = el('div', 'emotion-grid');
  state.data.emotionEnum.forEach((emotion, position) => {
    const button = el('button', 'emotion-button', `${position + 1} ${emotion}`);
    button.type = 'button';
    if (emotion === emotionFor(pack, cell)) {
      button.classList.add('selected');
    }
    button.addEventListener('click', () => setEmotion(position));
    choices.append(button);
  });
  detail.append(choices);

  const list = el('div', 'cell-list');
  for (const item of pack.cells) {
    const row = el('button', 'cell-row');
    row.type = 'button';
    if (item.index === state.index) {
      row.classList.add('active');
    }
    row.append(
      el('span', 'cell-index', `#${item.index}`),
      el('span', 'cell-ai', item.ai ? item.ai.emotion : '—'),
      el(
        'span',
        'cell-confidence',
        item.ai && item.ai.confidence !== null ? item.ai.confidence.toFixed(2) : '—',
      ),
      el('span', 'cell-current', emotionFor(pack, item)),
    );
    row.addEventListener('click', () => {
      state.index = item.index;
      renderViewer();
      renderDetail();
    });
    list.append(row);
  }
  detail.append(list);
}

function setEmotion(position) {
  const pack = currentPack();
  const cell = pack?.cells.find((item) => item.index === state.index);
  const emotion = state.data?.emotionEnum[position];
  if (!pack || !cell || !emotion) {
    return;
  }
  editsFor(pack.packId).set(cell.index, emotion);
  status(`#${cell.index} → ${emotion}（未保存）`, 'warn');
  renderViewer();
  renderDetail();
}

function moveRow(direction) {
  const pack = currentPack();
  if (!pack || state.index === null) {
    return;
  }
  const position = pack.cells.findIndex((cell) => cell.index === state.index);
  const next = position + direction * pack.cols;
  const target = pack.cells[next];
  if (!target) {
    return;
  }
  state.index = target.index;
  renderViewer();
  renderDetail();
}

async function saveOverride() {
  const pack = currentPack();
  if (!pack) {
    return;
  }
  const cells = pack.cells.map((cell) => ({
    index: cell.index,
    emotion: emotionFor(pack, cell),
    confidence: cell.ai?.confidence ?? 1,
  }));
  try {
    const response = await fetch('/api/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packId: pack.packId, cells }),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error ?? `HTTP ${response.status}`);
    }
    status(`已保存 ${payload.cells} 格；请重跑 verify_index 合并 data/overrides`, 'ok');
    await reloadState();
  } catch (error) {
    status(`保存失败：${error.message}`, 'error');
  }
}

function downloadOverride() {
  const pack = currentPack();
  if (!pack) {
    return;
  }
  const cells = pack.cells.map((cell) => ({
    index: cell.index,
    emotion: emotionFor(pack, cell),
    confidence: cell.ai?.confidence ?? 1,
  }));
  const blob = new Blob(
    [JSON.stringify({ schemaVersion: 1, packId: pack.packId, cells }, null, 2)],
    { type: 'application/json' },
  );
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${pack.packId}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  status(`已下载 ${pack.packId}.json`, 'ok');
}

async function reloadState() {
  const response = await fetch('/api/state', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`GET /api/state ${response.status}`);
  }
  state.data = await response.json();
  state.edits.clear();
  if (!state.data.packs.some((pack) => pack.packId === state.packId)) {
    state.packId = state.data.packs[0]?.packId ?? null;
    state.index = currentPack()?.cells[0]?.index ?? null;
  }
  renderPackList();
  renderViewer();
  renderDetail();
}

function bindControls() {
  byId('zoom').addEventListener('input', (event) => {
    state.zoom = Number(event.target.value);
    applyZoom();
  });
  byId('filter-low').addEventListener('change', (event) => {
    state.filters.low = event.target.checked;
    renderPackList();
  });
  byId('filter-unreviewed').addEventListener('change', (event) => {
    state.filters.unreviewed = event.target.checked;
    renderPackList();
  });
  byId('filter-text').addEventListener('input', (event) => {
    state.filters.text = event.target.value.trim();
    renderPackList();
  });
  document.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target instanceof HTMLElement) {
      const tag = target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        return;
      }
    }
    if (/^[1-8]$/.test(event.key)) {
      event.preventDefault();
      setEmotion(Number(event.key) - 1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveRow(-1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveRow(1);
      return;
    }
    if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveOverride();
      return;
    }
    if (event.key.toLowerCase() === 'd') {
      event.preventDefault();
      downloadOverride();
    }
  });
}

async function boot() {
  bindControls();
  try {
    await reloadState();
    status(`已载入 ${state.data.packs.length} 个角色包`, 'ok');
  } catch (error) {
    status(`载入失败：${error.message}`, 'error');
  }
}

boot();
