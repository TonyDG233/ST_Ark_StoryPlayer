/* ARK 全资产本地人工审查台前端（零框架、纯原生 DOM + Canvas RGB/Alpha 实时合成） */

const ARCHETYPE_PRESETS = [
  '罗德岛干员',
  '雇佣兵',
  '士兵',
  '警卫',
  '村民',
  '市民',
  '感染者',
  '黑帮',
  '贵族',
  '商人',
  '学者',
  '工人',
  '孩童',
  '长者',
];

const REGION_PRESETS = [
  '罗德岛',
  '龙门',
  '维多利亚',
  '乌萨斯',
  '卡西米尔',
  '拉特兰',
  '叙拉古',
  '炎国',
  '谢拉格',
  '萨尔贡',
  '哥伦比亚',
  '伊比利亚',
  '莱塔尼亚',
  '卡兹戴尔',
  '东国',
  '萨米',
  '汐斯塔',
  '雷姆必拓',
  '米诺斯',
  '玻利瓦尔',
];

const state = {
  tab: 'names',
  overview: null,
  listData: null,
  selectedIndex: 0,
  filters: {
    names: { scope: 'unmapped', sort: 'confidence_asc', onlyAuto: true, onlyUnreviewed: true, q: '', offset: 0, limit: 50 },
    states: { mode: 'entities', onlyUnreviewed: true, hideDuplicates: true, q: '', offset: 0, limit: 30 },
    faces: { batch: 'b3_s2', onlyUnreviewed: true, onlyWeak: false, q: '', offset: 0, limit: 50 },
    media: { domain: 'bg', onlyUnreviewed: true, onlyTagged: false, q: '', offset: 0, limit: 50 },
  },
  // 本地表单草稿引用（给快捷键 Ctrl+S / V 使用）
  activeSaveFn: null,
  activeQuickVerifyFn: null,
};

const byId = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function setStatus(message, kind = 'info') {
  const node = byId('status');
  node.textContent = message;
  node.dataset.kind = kind;
}

async function apiGet(url) {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`图片加载失败: ${url}`));
    img.src = url;
  });
}

/**
 * 浏览器端实时 RGB + [alpha] 透明去背渲染，可选 faceRect / 头部 ROI 紧裁。
 */
async function renderPortraitCanvas(media, { cropFace = false, maxW = 460, maxH = 520 } = {}) {
  const canvas = el('canvas');
  if (!media?.imageUrl) {
    canvas.width = 240;
    canvas.height = 120;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#8b99b0';
    ctx.font = '14px sans-serif';
    ctx.fillText('无可用贴图', 75, 65);
    return canvas;
  }

  try {
    const [rgbImg, alphaImg] = await Promise.all([
      loadImage(media.imageUrl),
      media.alphaUrl ? loadImage(media.alphaUrl).catch(() => null) : Promise.resolve(null),
    ]);

    const sw = rgbImg.naturalWidth;
    const sh = rgbImg.naturalHeight;

    // 合成全图 RGBA
    const full = document.createElement('canvas');
    full.width = sw;
    full.height = sh;
    const fctx = full.getContext('2d');
    fctx.drawImage(rgbImg, 0, 0);

    if (alphaImg) {
      const aCanvas = document.createElement('canvas');
      aCanvas.width = sw;
      aCanvas.height = sh;
      const actx = aCanvas.getContext('2d');
      actx.drawImage(alphaImg, 0, 0, sw, sh);
      try {
        const rgbData = fctx.getImageData(0, 0, sw, sh);
        const aData = actx.getImageData(0, 0, sw, sh);
        const d = rgbData.data;
        const ad = aData.data;
        for (let i = 0; i < d.length; i += 4) {
          d[i + 3] = ad[i];
        }
        fctx.putImageData(rgbData, 0, 0);
      } catch {
        // 跨域在线图无法 getImageData 时退化为原图显示
      }
    }

    let sx = 0;
    let sy = 0;
    let cw = sw;
    let ch = sh;

    if (cropFace) {
      if (Array.isArray(media.face) && media.face.length === 4) {
        const [x0, y0, x1, y1] = media.face;
        const side = Math.max(180, Math.min(x1 - x0, y1 - y0) * 2.1);
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        sx = Math.max(0, Math.min(sw - side, cx - side / 2));
        sy = Math.max(0, Math.min(sh - side, cy - side / 2));
        cw = Math.min(sw, side);
        ch = Math.min(sh, side);
      } else if (Array.isArray(media.bbox) && media.bbox.length === 4) {
        const [bx0, by0, bx1, by1] = media.bbox;
        const bw = bx1 - bx0;
        const bh = by1 - by0;
        const side = Math.min(sw, sh, Math.max(200, Math.min(bw, bh) * 0.48));
        sx = Math.max(0, Math.min(sw - side, bx0 + bw * 0.5 - side / 2));
        sy = Math.max(0, Math.min(sh - side, by0 + bh * 0.04));
        cw = side;
        ch = side;
      } else {
        const side = Math.min(sw, sh) * 0.45;
        sx = (sw - side) / 2;
        sy = sh * 0.06;
        cw = side;
        ch = side;
      }
    } else if (Array.isArray(media.bbox) && media.bbox.length === 4) {
      const [bx0, by0, bx1, by1] = media.bbox;
      const pad = 20;
      sx = Math.max(0, bx0 - pad);
      sy = Math.max(0, by0 - pad);
      cw = Math.min(sw - sx, bx1 - bx0 + pad * 2);
      ch = Math.min(sh - sy, by1 - by0 + pad * 2);
    }

    const scale = Math.min(maxW / cw, maxH / ch, cropFace ? 2.0 : 1.0);
    canvas.width = Math.max(1, Math.round(cw * scale));
    canvas.height = Math.max(1, Math.round(ch * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
  } catch (err) {
    canvas.width = 280;
    canvas.height = 120;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f06a6a';
    ctx.font = '13px sans-serif';
    ctx.fillText(err.message.slice(0, 36), 12, 60);
  }
  return canvas;
}

/**
 * 从 1280x384 表情页 PNG 裁切出目标格或 BASE 格（0 = BASE，1..3 = DIFF）。
 */
async function renderPageCellCanvas(pageUrl, cellIndex, cellCount) {
  const canvas = el('canvas');
  canvas.width = 320;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  try {
    const img = await loadImage(pageUrl);
    const startX = Math.floor((1280 - 320 * cellCount) / 2);
    const sx = startX + cellIndex * 320;
    ctx.drawImage(img, sx, 0, 320, 320, 0, 0, 320, 320);
  } catch {
    ctx.fillStyle = '#8b99b0';
    ctx.font = '14px sans-serif';
    ctx.fillText('页面图未加载', 100, 160);
  }
  return canvas;
}

function updateBadges() {
  const c = state.overview?.counts;
  if (!c) return;
  byId('badge-names').textContent = `${c.namesReviewed}/${c.namesUnmapped}`;
  byId('badge-states').textContent = `${c.statesReviewed}/${c.multiPackEntities}`;
  byId('badge-faces').textContent = `${c.facesReviewed}`;
  byId('badge-media').textContent = `${c.bgReviewed}/${c.bgTagged || c.bgNonSolid}`;
}

function renderFilterBar() {
  const bar = byId('filter-bar');
  bar.replaceChildren();
  const f = state.filters[state.tab];

  if (state.tab === 'names') {
    const row1 = el('div', 'filter-row');
    const sel = el('select');
    for (const [val, txt] of [
      ['unmapped', '全部未映射 (486)'],
      ['low_conf', '低置信度 (<0.75 优先)'],
      ['class_a', 'A 类：强线索 / PRTS 候选'],
      ['top100', '优先队列：Top-100 高频'],
      ['top200', '优先队列：Top-200 高频'],
      ['class_b', 'B 类：通用原型 / 非人'],
      ['overridden', '全部已写入覆盖'],
      ['all', '全部角色包'],
    ]) {
      const opt = el('option', null, txt);
      opt.value = val;
      if (f.scope === val) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => {
      f.scope = sel.value;
      f.offset = 0;
      loadCurrentList();
    });
    const sortSel = el('select');
    for (const [val, txt] of [
      ['confidence_asc', '置信度从低到高 (优先复核)'],
      ['freq_desc', '频次从高到低'],
    ]) {
      const opt = el('option', null, txt);
      opt.value = val;
      if (f.sort === val) opt.selected = true;
      sortSel.append(opt);
    }
    sortSel.addEventListener('change', () => {
      f.sort = sortSel.value;
      f.offset = 0;
      loadCurrentList();
    });
    row1.append(sel);
    const row2 = el('div', 'filter-row');
    const chkAuto = checkbox('仅看 auto 未人工复核', f.onlyAuto, (v) => {
      f.onlyAuto = v;
      f.onlyUnreviewed = v;
      f.offset = 0;
      loadCurrentList();
    });
    row2.append(sortSel, chkAuto);
    bar.append(row1, row2, searchBox(f.q, '搜索 packId / 候选说话人 / 标签', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  } else if (state.tab === 'states') {
    const row1 = el('div', 'filter-row');
    const sel = el('select');
    for (const [val, txt] of [
      ['entities', '多包实体 (跨 pack 形态)'],
      ['groups', '同包多组 ($1/$2 4D 状态)'],
    ]) {
      const opt = el('option', null, txt);
      opt.value = val;
      if (f.mode === val) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => {
      f.mode = sel.value;
      f.offset = 0;
      loadCurrentList();
    });
    const chk = checkbox('仅看未审', f.onlyUnreviewed, (v) => {
      f.onlyUnreviewed = v;
      f.offset = 0;
      loadCurrentList();
    });
    const hideDupChk = checkbox('隐藏同图冗余包', f.hideDuplicates, (v) => {
      f.hideDuplicates = v;
      renderSelectedItem();
    });
    row1.append(sel, chk, hideDupChk);
    bar.append(row1, searchBox(f.q, '搜索角色名 / entityId / packId', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  } else if (state.tab === 'faces') {
    const row1 = el('div', 'filter-row');
    const sel = el('select');
    const batches = ['all', ...(state.overview?.faceBatches || [])];
    for (const b of batches) {
      const opt = el('option', null, b === 'all' ? '全部批次' : b);
      opt.value = b;
      if (f.batch === b) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => {
      f.batch = sel.value;
      f.offset = 0;
      loadCurrentList();
    });
    row1.append(sel);
    const row2 = el('div', 'filter-row');
    row2.append(
      checkbox('仅未审', f.onlyUnreviewed, (v) => {
        f.onlyUnreviewed = v;
        f.offset = 0;
        loadCurrentList();
      }),
      checkbox('仅弱证据 (visual+ref)', f.onlyWeak, (v) => {
        f.onlyWeak = v;
        f.offset = 0;
        loadCurrentList();
      }),
    );
    bar.append(row1, row2, searchBox(f.q, '搜索角色名 / packId / 情绪', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  } else {
    const row1 = el('div', 'filter-row');
    const sel = el('select');
    for (const [val, txt] of [
      ['bg', '背景 BG'],
      ['cg', '插图 CG'],
      ['bgm', '音乐 BGM'],
      ['sfx', '音效 SFX'],
      ['generic_npc', '通用 NPC'],
    ]) {
      const opt = el('option', null, txt);
      opt.value = val;
      if (f.domain === val) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => {
      f.domain = sel.value;
      f.offset = 0;
      loadCurrentList();
    });
    row1.append(sel);
    const row2 = el('div', 'filter-row');
    row2.append(
      checkbox('仅未审', f.onlyUnreviewed, (v) => {
        f.onlyUnreviewed = v;
        f.offset = 0;
        loadCurrentList();
      }),
      checkbox('仅已有语义', f.onlyTagged, (v) => {
        f.onlyTagged = v;
        f.offset = 0;
        loadCurrentList();
      }),
    );
    bar.append(row1, row2, searchBox(f.q, '搜索 ID / 地域 / 关键词', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  }
}

function checkbox(labelText, checked, onChange) {
  const lab = el('label');
  const inp = el('input');
  inp.type = 'checkbox';
  inp.checked = checked;
  inp.addEventListener('change', () => onChange(inp.checked));
  lab.append(inp, document.createTextNode(labelText));
  return lab;
}

function searchBox(value, placeholder, onSubmit) {
  const inp = el('input');
  inp.type = 'search';
  inp.value = value;
  inp.placeholder = placeholder;
  let timer = null;
  inp.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => onSubmit(inp.value.trim()), 220);
  });
  return inp;
}

function buildListQueryUrl() {
  const f = state.filters[state.tab];
  const params = new URLSearchParams();
  params.set('offset', String(f.offset));
  params.set('limit', String(f.limit));
  if (f.q) params.set('q', f.q);
  if (f.onlyUnreviewed) params.set('onlyUnreviewed', '1');

  if (state.tab === 'names') {
    params.set('scope', f.scope);
    params.set('sort', f.sort || 'confidence_asc');
    if (f.onlyAuto) params.set('onlyAuto', '1');
    return `/api/names?${params}`;
  }
  if (state.tab === 'states') {
    params.set('mode', f.mode);
    return `/api/states?${params}`;
  }
  if (state.tab === 'faces') {
    params.set('batch', f.batch);
    if (f.onlyWeak) params.set('onlyWeak', '1');
    return `/api/faces?${params}`;
  }
  params.set('domain', f.domain);
  if (f.onlyTagged) params.set('onlyTagged', '1');
  return `/api/media?${params}`;
}

async function loadOverview() {
  state.overview = await apiGet('/api/overview');
  updateBadges();
}

async function loadCurrentList(keepIndex = false) {
  setStatus('加载队列…', 'info');
  try {
    state.listData = await apiGet(buildListQueryUrl());
    const items = state.listData.items || [];
    if (!keepIndex || state.selectedIndex >= items.length) {
      state.selectedIndex = 0;
    }
    renderQueue();
    await renderSelectedItem();
    setStatus(`已载入 ${items.length} / 共 ${state.listData.total} 条`, 'ok');
  } catch (err) {
    setStatus(`加载失败：${err.message}`, 'error');
  }
}

function renderQueue() {
  const data = state.listData;
  const items = data?.items || [];
  const f = state.filters[state.tab];

  const sum = byId('queue-summary');
  const reviewedCount = data?.reviewedTotal ?? 0;
  const total = data?.total ?? 0;
  const extra = data?.taggedTotal !== undefined ? ` · 已标 ${data.taggedTotal}` : '';
  sum.textContent = `匹配 ${total} 条 · 已审 ${reviewedCount}${extra}`;

  const page = Math.floor(f.offset / f.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / f.limit));
  byId('pager-info').textContent = `${page} / ${totalPages}`;
  byId('btn-prev-page').disabled = f.offset <= 0;
  byId('btn-next-page').disabled = f.offset + f.limit >= total;

  const list = byId('item-list');
  list.replaceChildren();
  if (items.length === 0) {
    list.append(el('p', 'empty', '当前筛选条件下没有待审条目。'));
    return;
  }

  items.forEach((item, idx) => {
    const btn = el('button', 'queue-item');
    btn.type = 'button';
    if (idx === state.selectedIndex) btn.classList.add('active');

    const top = el('div', 'queue-item-top');
    let title = '';
    let sub = '';
    let pillTxt = item.reviewed ? '已审' : '待审';
    let pillCls = item.reviewed ? 'pill ok' : 'pill';

    if (state.tab === 'names') {
      const hint = item.reviewHint;
      const rankPrefix = hint?.rank ? `#${hint.rank} ` : '';
      title = `${rankPrefix}${item.packId}`;
      const confNum = Number(item.confidenceScore ?? 0).toFixed(2);
      const draftLbl = item.override?.name
        ? `具名:${item.override.name}`
        : item.override?.generic
          ? `通用:${(item.override.archetypeTags || []).slice(0, 2).join('/')}`
          : item.override?.nonCharacter
            ? `非人:${item.override.assetKind}`
            : '无初稿';
      sub = `频次 ${item.frequency} · ${draftLbl}`;
      if (item.reviewStatus === 'verified') {
        pillTxt = 'verified';
        pillCls = 'pill ok';
      } else if (item.reviewStatus === 'auto') {
        pillTxt = `auto ${confNum}`;
        pillCls = item.confidenceScore < 0.75 ? 'pill warn' : 'pill accent';
      }
    } else if (state.tab === 'states') {
      title = item.title;
      const cnt =
        item.mode === 'entities'
          ? `${item.uniquePackCount ?? item.packs.length} 形态${item.duplicateCount ? ` (+${item.duplicateCount} 冗余)` : ''}`
          : `${item.groups.length} 组`;
      sub = `${cnt} · 频次 ${item.frequency}`;
    } else if (state.tab === 'faces') {
      title = `${item.charName} · ${item.sprite}`;
      sub = `${item.batch} | ${item.coreEmotion || '遮面'} | ${Number(item.confidence).toFixed(2)}`;
      if (item.weak && !item.reviewed) {
        pillTxt = '弱证据';
        pillCls = 'pill warn';
      }
    } else {
      title = item.id;
      const semLabel =
        item.domain === 'generic_npc'
          ? item.semantic?.visualBrief
            ? `${item.semantic.region || '-'}/${item.semantic.role || '-'} · ${item.semantic.visualBrief}`
            : '未标语义'
          : item.domain === 'sfx' && item.semantic?.nameZh
            ? `[${item.semantic.category || '-'}/${item.semantic.intensity || '-'}${item.semantic.isLoopable ? '/循环' : ''}] ${item.semantic.nameZh}`
            : item.semantic?.label ||
              item.displayName ||
              (item.semantic?.moods ? item.semantic.moods.join('/') : '') ||
              '未标语义';
      sub = `频次 ${item.frequency} · ${semLabel}`;
      if (item.tagged && !item.reviewed) {
        pillTxt = '已初标';
        pillCls = 'pill accent';
      }
    }

    top.append(el('span', 'queue-item-title', title), el('span', pillCls, pillTxt));
    btn.append(top, el('span', 'queue-item-sub', sub));
    btn.addEventListener('click', () => {
      state.selectedIndex = idx;
      renderQueue();
      renderSelectedItem();
    });
    list.append(btn);
  });
}

async function renderSelectedItem() {
  state.activeSaveFn = null;
  state.activeQuickVerifyFn = null;
  const items = state.listData?.items || [];
  const item = items[state.selectedIndex];
  const stageBody = byId('stage-body');
  const editorBody = byId('editor-body');
  stageBody.replaceChildren();
  editorBody.replaceChildren();

  if (!item) {
    byId('stage-title').textContent = '无选中条目';
    byId('stage-meta').textContent = '';
    stageBody.append(el('p', 'empty', '请调整左侧筛选条件或切换 Tab。'));
    editorBody.append(el('p', 'empty', '暂无可编辑内容。'));
    return;
  }

  if (state.tab === 'names') await renderNameItem(item, stageBody, editorBody);
  else if (state.tab === 'states') await renderStateItem(item, stageBody, editorBody);
  else if (state.tab === 'faces') await renderFaceItem(item, stageBody, editorBody);
  else await renderMediaItem(item, stageBody, editorBody);
}

/* ==================== Tab 1: 人名与初始立绘 (§1.6) ==================== */
async function renderNameItem(item, stageBody, editorBody) {
  byId('stage-title').textContent = `${item.packId}（${item.reviewStatus || item.nameStatus} · 置信度 ${Number(item.confidenceScore ?? 0).toFixed(2)}）`;
  byId('stage-meta').textContent = `频次 ${item.frequency} · ${item.chaptersCount} 章 · ${item.spriteCount} 贴图 · 档位 ${item.confidenceTier || '-'}`;

  const vgrid = el('div', 'name-visual-grid');
  const fullCard = el('div', 'visual-card');
  const fullBox = el('div', 'checker-box');
  fullBox.append(await renderPortraitCanvas(item.media, { cropFace: false, maxW: 480, maxH: 520 }));
  fullCard.append(el('span', 'muted', `完整全身立绘 (${item.media?.sprite || '-'})`), fullBox);

  const faceCard = el('div', 'visual-card');
  const faceBox = el('div', 'checker-box');
  faceBox.append(await renderPortraitCanvas(item.media, { cropFace: true, maxW: 360, maxH: 360 }));
  faceCard.append(el('span', 'muted', '紧裁面部放大（核验身份）'), faceBox);
  vgrid.append(fullCard, faceCard);
  stageBody.append(vgrid);

  const ev = el('div', 'evidence-box');
  ev.append(el('strong', null, '§1.6 归属证据清单（点击候选名可一键填入右侧）'));
  const spkWrap = el('div', 'speaker-list');
  if ((item.observedSpeakers || []).length === 0) {
    spkWrap.append(el('span', 'muted', '无观察说话人记录'));
  } else {
    for (const o of item.observedSpeakers) {
      const chip = el('button', 'speaker-chip', `${o.name} (${o.count})`);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        const nameInput = editorBody.querySelector('[data-field="name"]');
        if (nameInput) nameInput.value = o.name;
      });
      spkWrap.append(chip);
    }
  }
  ev.append(spkWrap);
  const hint = item.reviewHint;
  if (hint) {
    const hLine = el(
      'div',
      'muted',
      `[${hint.candidateClass}] 排名 #${hint.rank} (${hint.priorityTier}) · 剧情：${(hint.topStories || []).join(' / ') || '无'} · ${hint.evidenceNote || ''}`,
    );
    ev.append(hLine);
    if (hint.prtsUrl) {
      const link = el('a', 'tag-chip', `PRTS 核验参考 → ${hint.suggestedName || ''}`);
      link.href = hint.prtsUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      ev.append(link);
    }
  }
  ev.append(el('div', 'muted', `出场章节样例：${(item.chaptersSample || []).join(' , ') || '无'}`));
  ev.append(el('div', 'muted', `差分命名样例：${(item.spriteSample || []).join(' , ') || '无'}`));
  stageBody.append(ev);

  // 右侧三选一终审表单
  const ov = item.override || {};
  let decision = ov.nonCharacter ? 'non_character' : ov.generic ? 'generic' : 'named';

  const radioWrap = el('div', 'radio-group');
  const decisionBtns = new Map();
  for (const [val, label] of [
    ['named', '具名入表'],
    ['generic', '通用原型'],
    ['non_character', '非立绘'],
  ]) {
    const b = el('button', 'radio-pill', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      decision = val;
      syncDecisionUI();
    });
    decisionBtns.set(val, b);
    radioWrap.append(b);
  }
  editorBody.append(fieldBox('终审口径（三选一）', radioWrap));

  const nameInput = textInput(ov.name || item.canonicalName || item.name || '', '例如：宁辞秋 / 米格鲁');
  nameInput.dataset.field = 'name';
  const aliasesInput = textInput((ov.extraAliases || []).join(', '), '逗号分隔，如：宁小姐, 老大');
  const entityInput = textInput(ov.entityId || '', '可选：并入已有实体 ID（如 char_122_beagle）');
  const roleSel = selectInput(state.overview.enums.packRoles, ov.packRole || item.packRole || 'story_default');
  const stateLabelInput = textInput(ov.stateLabel || item.stateLabel || '', '可选形态短标：常规 / 成年 / 礼服');
  const archetypeInput = textInput((ov.archetypeTags || item.archetypeTags || []).join(', '), '例如：罗德岛干员, 外勤人员');
  const assetKindSel = selectInput(state.overview.enums.assetKinds, ov.assetKind || 'cg_or_bg');
  const noteInput = textInput(ov.note || '', '可选人工备注（绝不抄写台词）');

  const namedSection = el('div');
  namedSection.style.display = 'grid';
  namedSection.style.gap = '10px';
  namedSection.append(
    fieldBox('规范中文名 *', nameInput),
    fieldBox('额外别称', aliasesInput),
    fieldBox('并入已有实体 ID（可选）', entityInput),
    fieldBox('packRole', roleSel),
    fieldBox('stateLabel（可选）', stateLabelInput),
  );

  const genericSection = el('div');
  genericSection.style.display = 'grid';
  genericSection.style.gap = '10px';
  const presetCloud = el('div', 'tag-cloud');
  for (const tag of ARCHETYPE_PRESETS) {
    const chip = el('button', 'tag-chip', `+ ${tag}`);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      const cur = archetypeInput.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      if (!cur.includes(tag)) cur.push(tag);
      archetypeInput.value = cur.join(', ');
    });
    presetCloud.append(chip);
  }
  genericSection.append(
    fieldBox('archetypeTags *（逗号分隔）', archetypeInput),
    fieldBox('快捷通用原型标签', presetCloud),
  );

  const nonCharSection = el('div');
  nonCharSection.append(fieldBox('非立绘类别 assetKind *', assetKindSel));

  editorBody.append(namedSection, genericSection, nonCharSection, fieldBox('备注（可选）', noteInput));

  function syncDecisionUI() {
    for (const [k, btn] of decisionBtns) {
      btn.classList.toggle('active', k === decision);
    }
    namedSection.style.display = decision === 'named' ? 'grid' : 'none';
    genericSection.style.display = decision === 'generic' ? 'grid' : 'none';
    nonCharSection.style.display = decision === 'non_character' ? 'block' : 'none';
  }
  syncDecisionUI();

  const saveFn = async () => {
    const payload = {
      packId: item.packId,
      decision,
      name: nameInput.value.trim(),
      aliases: aliasesInput.value.trim(),
      mergeIntoEntity: entityInput.value.trim(),
      packRole: roleSel.value,
      stateLabel: stateLabelInput.value.trim(),
      archetypeTags: archetypeInput.value.trim(),
      assetKind: assetKindSel.value,
      note: noteInput.value.trim(),
    };
    try {
      await apiPost('/api/names/override', payload);
      setStatus(`已保存 ${item.packId} → character_names.json`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveFn;

  const actions = el('div', 'actions-row');
  if (hint && hint.candidateClass !== 'already_overridden') {
    const applyBtn = el('button', 'btn', '一键填入候选建议（仍需人工核图保存）');
    applyBtn.type = 'button';
    applyBtn.addEventListener('click', () => {
      decision = hint.suggestedDecision || 'named';
      if (hint.suggestedName) nameInput.value = hint.suggestedName;
      if (Array.isArray(hint.suggestedAliases) && hint.suggestedAliases.length > 0) {
        aliasesInput.value = hint.suggestedAliases.join(', ');
      }
      if (hint.suggestedEntityId) entityInput.value = hint.suggestedEntityId;
      if (hint.suggestedPackRole) roleSel.value = hint.suggestedPackRole;
      if (hint.suggestedStateLabel) stateLabelInput.value = hint.suggestedStateLabel;
      if (Array.isArray(hint.suggestedArchetypeTags) && hint.suggestedArchetypeTags.length > 0) {
        archetypeInput.value = hint.suggestedArchetypeTags.join(', ');
      }
      if (hint.suggestedAssetKind) assetKindSel.value = hint.suggestedAssetKind;
      syncDecisionUI();
      setStatus(`已将候选建议填入表单（${hint.candidateClass}），请核验立绘后保存`, 'info');
    });
    actions.append(applyBtn);
  }
  const quickVerifyBtn = el('button', 'btn btn-ok', '确认无误 (verified)');
  quickVerifyBtn.type = 'button';
  quickVerifyBtn.addEventListener('click', saveFn);
  const saveBtn = el('button', 'btn btn-primary', '保存微调并标 verified (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(quickVerifyBtn, saveBtn);
  editorBody.append(actions);
}

/* ==================== Tab 2: 多形态 / 4D 状态 ==================== */
async function renderStateItem(item, stageBody, editorBody) {
  byId('stage-title').textContent = item.title;
  byId('stage-meta').textContent =
    item.mode === 'entities'
      ? `实体 ${item.entityId} · ${item.packs.length} 个立绘包`
      : `包 ${item.packId} · ${item.groups.length} 个形态 group`;

  const grid = el('div', 'compare-grid');
  const editors = [];

  if (item.mode === 'entities') {
    const hideDup = Boolean(state.filters.states.hideDuplicates);
    const hiddenPacks = [];
    for (const p of item.packs) {
      if (hideDup && p.visualDuplicateOf) {
        hiddenPacks.push(p);
        continue;
      }
      const card = el('div', p.visualDuplicateOf ? 'compare-card is-dup' : 'compare-card');
      const box = el('div', 'checker-box');
      box.append(await renderPortraitCanvas(p.media, { cropFace: false, maxW: 250, maxH: 300 }));
      const head = el('div', 'queue-item-top');
      head.append(el('strong', null, p.packId));
      if (p.visualDuplicateOf) {
        head.append(el('span', 'pill dup', `同图冗余 → ${p.visualDuplicateOf}`));
      }
      card.append(
        head,
        el('span', 'muted', `频次 ${p.frequency} · ${p.chaptersCount} 章 · 现役 ${p.catalogPackRole}`),
        box,
      );
      grid.append(card);

      const roleSel = selectInput(state.overview.enums.packRoles, p.packRole);
      const labelInp = textInput(p.stateLabel || '', '中文短标签：常规 / 异格 / 礼服 / 战损 / 幼年');
      const block = el('div', 'evidence-box');
      const bHead = el('div', 'queue-item-top');
      bHead.append(el('strong', null, p.packId));
      if (p.visualDuplicateOf) {
        bHead.append(el('span', 'pill dup', `同图冗余 → ${p.visualDuplicateOf}`));
      }
      block.append(bHead, fieldBox('packRole', roleSel), fieldBox('stateLabel', labelInp));
      editorBody.append(block);
      editors.push({ packId: p.packId, roleSel, labelInp, visualDuplicateOf: p.visualDuplicateOf || null });
    }
    if (hiddenPacks.length > 0) {
      const note = el(
        'div',
        'evidence-box',
        `已隐藏 ${hiddenPacks.length} 个视觉同图冗余包（${hiddenPacks.map((h) => `${h.packId} → ${h.visualDuplicateOf}`).join('，')}）；取消勾选左侧「隐藏同图冗余包」可展开核查。`,
      );
      stageBody.append(note);
      for (const h of hiddenPacks) {
        editors.push({
          packId: h.packId,
          roleSel: { value: h.packRole },
          labelInp: { value: h.stateLabel || '常规' },
          visualDuplicateOf: h.visualDuplicateOf,
        });
      }
    }
  } else {
    for (const g of item.groups) {
      const card = el('div', 'compare-card');
      const box = el('div', 'checker-box');
      box.append(await renderPortraitCanvas(g.media, { cropFace: false, maxW: 250, maxH: 300 }));
      card.append(
        el('strong', null, `group ${g.groupIndex} (${g.spriteCount} 贴图)`),
        el('span', 'muted', `base: ${g.media?.sprite || '-'}`),
        box,
      );
      grid.append(card);

      const outfitInp = textInput(g.outfit || '', '首位必填：如 常规制服 / 披风 / 战损装');
      const propInp = textInput(g.prop || '无', '手持/随身道具，无则填 无');
      const poseInp = textInput(g.pose || '', '如 持杖侧身站立 / 双手抱臂');
      const usageInp = textInput(g.sceneUsage || '', '如 常规对话 / 战斗施术 / 潜行');
      const shortInp = textInput(g.shortLabel || '', '下拉短标：如 常规 / 披风持杖');

      const block = el('div', 'evidence-box');
      block.append(
        el('strong', null, `g${g.groupIndex} 四维状态（outfit 首位）`),
        fieldBox('1. outfit（服装/外观）*', outfitInp),
        fieldBox('2. prop（道具）*', propInp),
        fieldBox('3. pose（姿态）*', poseInp),
        fieldBox('4. sceneUsage（场景用途）*', usageInp),
        fieldBox('5. shortLabel（短标签）*', shortInp),
      );
      editorBody.append(block);
      editors.push({ groupIndex: g.groupIndex, outfitInp, propInp, poseInp, usageInp, shortInp });
    }
  }
  stageBody.append(grid);

  const saveFn = async () => {
    try {
      if (item.mode === 'entities') {
        await apiPost('/api/states/override', {
          mode: 'entities',
          entityId: item.entityId,
          packs: editors.map((e) => ({
            packId: e.packId,
            packRole: e.roleSel.value,
            stateLabel: e.labelInp.value.trim(),
            ...(e.visualDuplicateOf ? { visualDuplicateOf: e.visualDuplicateOf } : {}),
          })),
        });
      } else {
        await apiPost('/api/states/override', {
          mode: 'groups',
          packId: item.packId,
          groups: editors.map((e) => ({
            groupIndex: e.groupIndex,
            outfit: e.outfitInp.value.trim(),
            prop: e.propInp.value.trim() || '无',
            pose: e.poseInp.value.trim(),
            sceneUsage: e.usageInp.value.trim(),
            shortLabel: e.shortInp.value.trim(),
          })),
        });
      }
      setStatus(`已保存 ${item.title} → character_states.json`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveFn;

  const actions = el('div', 'actions-row');
  const saveBtn = el('button', 'btn btn-primary', '保存全部形态并标 verified (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(saveBtn);
  editorBody.append(actions);
}

/* ==================== Tab 3: 表情差分抽检与纠偏 ==================== */
async function renderFaceItem(item, stageBody, editorBody) {
  byId('stage-title').textContent = `${item.charName} (${item.pack}) | g${item.groupIndex} | ${item.sprite}`;
  byId('stage-meta').textContent = `${item.batch} · ${item.evidenceSource} · conf ${Number(item.confidence).toFixed(2)}${item.inheritedFromGroup !== null && item.inheritedFromGroup !== undefined ? ` · 继承自 g${item.inheritedFromGroup}` : ''}`;

  const compare = el('div', 'face-compare');
  const diffCard = el('div', 'visual-card');
  const diffBox = el('div', 'checker-box');
  const baseCard = el('div', 'visual-card');
  const baseBox = el('div', 'checker-box');

  if (item.pageImage && item.pageCellIndex !== null) {
    diffBox.append(await renderPageCellCanvas(item.pageImage, item.pageCellIndex, item.pageCellCount));
    baseBox.append(await renderPageCellCanvas(item.pageImage, 0, item.pageCellCount));
  } else {
    diffBox.append(el('span', 'muted', '继承组（同号复用 g0 表情）'));
    baseBox.append(await renderPortraitCanvas(item.baseMedia, { cropFace: true, maxW: 320, maxH: 320 }));
  }
  diffCard.append(el('span', 'muted', `目标差分：${item.sprite}`), diffBox);
  baseCard.append(el('span', 'muted', `同组 BASE 锚点 (g${item.groupIndex})`), baseBox);
  compare.append(diffCard, baseCard);
  stageBody.append(compare);

  const infoBox = el('div', 'evidence-box');
  infoBox.append(
    el('div', null, `当前状态：${item.reviewStatus} ${item.overridden ? '(已人工覆盖)' : ''} ${item.weak ? '· 弱证据' : ''}`),
    el('div', 'muted', `visualCue：${item.visualCue}`),
    el('div', 'muted', `usageContexts：${(item.usageContexts || []).join(' ； ')}`),
  );
  stageBody.append(infoBox);

  // 右侧 13 情绪纠偏面板
  let selectedEmotion = item.coreEmotion || '平静';
  let occluded = Boolean(item.faceOccluded);

  const occChk = checkbox('面部全遮挡（faceOccluded=true，coreEmotion=null）', occluded, (v) => {
    occluded = v;
    emGrid.style.opacity = occluded ? '0.4' : '1';
  });
  editorBody.append(occChk);

  const emGrid = el('div', 'emotion-grid');
  const emBtns = new Map();
  for (const em of state.overview.enums.coreEmotions) {
    const b = el('button', 'emotion-btn', em);
    b.type = 'button';
    if (!occluded && em === selectedEmotion) b.classList.add('active');
    b.addEventListener('click', () => {
      occluded = false;
      occChk.querySelector('input').checked = false;
      emGrid.style.opacity = '1';
      selectedEmotion = em;
      for (const [k, btn] of emBtns) btn.classList.toggle('active', k === em);
    });
    emBtns.set(em, b);
    emGrid.append(b);
  }
  if (occluded) emGrid.style.opacity = '0.4';
  editorBody.append(fieldBox('核心情绪（13 锁死词）', emGrid));

  const eyesSel = selectInput(state.overview.enums.eyes, item.eyes || 'open');
  const mouthSel = selectInput(state.overview.enums.mouth, item.mouth || 'closed');
  const nuanceInp = textInput((item.nuanceTags || []).join(', '), '2-4 个神态/语气词，禁五官词');
  const usageInp = textInput((item.usageContexts || []).join(' ; '), '1-2 条抽象可复用 RP 情景');
  const cueArea = textArea(item.visualCue || '', 3, '仅写五官物理变化，禁抄台词');

  const rowEM = el('div', 'filter-row');
  rowEM.append(fieldBox('eyes', eyesSel), fieldBox('mouth', mouthSel));
  editorBody.append(
    rowEM,
    fieldBox('nuanceTags（2-4 条，逗号分隔）', nuanceInp),
    fieldBox('usageContexts（1-2 条，分号分隔）', usageInp),
    fieldBox('visualCue（五官物理变化）', cueArea),
  );

  const saveFn = async () => {
    try {
      await apiPost('/api/faces/override', {
        id: item.id,
        coreEmotion: occluded ? null : selectedEmotion,
        faceOccluded: occluded,
        eyes: eyesSel.value,
        mouth: mouthSel.value,
        nuanceTags: nuanceInp.value,
        usageContexts: usageInp.value.split(/[;；\n]+/).map((s) => s.trim()).filter(Boolean),
        visualCue: cueArea.value.trim(),
        confidence: 0.95,
      });
      setStatus(`已确认 ${item.id} → face_emotions.override.json (verified)`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveFn;
  state.activeQuickVerifyFn = saveFn;

  const actions = el('div', 'actions-row');
  const verifyBtn = el('button', 'btn btn-ok', '确认无误标 verified (V)');
  verifyBtn.type = 'button';
  verifyBtn.addEventListener('click', saveFn);
  const saveBtn = el('button', 'btn btn-primary', '保存纠偏 (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(verifyBtn, saveBtn);
  editorBody.append(actions);
}

/* ==================== Tab 4: BG / CG / BGM / SFX ==================== */
async function renderMediaItem(item, stageBody, editorBody) {
  byId('stage-title').textContent = `[${item.domain.toUpperCase()}] ${item.id}`;
  byId('stage-meta').textContent = `频次 ${item.frequency} · ${item.availability || '-'}`;

  if (item.domain === 'generic_npc') {
    const box = el('div', 'checker-box');
    box.append(await renderPortraitCanvas(item.media, { maxW: 360, maxH: 460 }));
    stageBody.append(box);
  } else if (item.domain === 'bg' || item.domain === 'cg') {
    if (item.mediaUrl) {
      const img = el('img', 'media-preview-img');
      img.src = item.mediaUrl;
      img.alt = item.id;
      stageBody.append(img);
    } else {
      stageBody.append(el('p', 'empty', '本地与线上均无预览图。'));
    }
  } else {
    const card = el('div', 'audio-card');
    card.append(el('strong', null, item.displayName || item.id));
    if (item.bank) card.append(el('div', 'muted', `bank: ${item.bank}`));
    if (item.durationMs) card.append(el('div', 'muted', `时长: ${(item.durationMs / 1000).toFixed(2)}s`));
    if (item.audioUrl) {
      const audio = el('audio');
      audio.controls = true;
      audio.src = item.audioUrl;
      card.append(audio);
    } else {
      card.append(el('span', 'muted', '无可用音频预览地址'));
    }
    stageBody.append(card);
  }

  const ev = el('div', 'evidence-box');
  ev.append(el('div', 'muted', `出场章节样例：${(item.chaptersSample || []).join(' , ') || '无'}`));
  if (item.nearbyCharacters?.length) {
    ev.append(el('div', 'muted', `近邻角色：${item.nearbyCharacters.join(', ')}`));
  }
  if (item.observedSpeakers?.length) {
    const spkTxt = item.observedSpeakers.map((s) => `${s.name}(${s.count})`).join(' / ');
    ev.append(el('div', 'muted', `高频说话人：${spkTxt}`));
  }
  stageBody.append(ev);

  const sem = item.semantic || {};
  const regionInp = textInput(sem.region || '', '泰拉地域（如 罗德岛 / 维多利亚 / 通用）');
  const regCloud = el('div', 'tag-cloud');
  for (const r of [...REGION_PRESETS, '通用']) {
    const chip = el('button', 'tag-chip', r);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      regionInp.value = r;
    });
    regCloud.append(chip);
  }
  const kwInp = textInput((sem.keywords || []).join(', '), '逗号分隔检索关键词（3-6 个）');

  if (item.domain === 'generic_npc') {
    const roleSel = selectInput(state.overview.enums.genericNpcRoles || [], sem.role || '平民');
    const genderSel = selectInput(state.overview.enums.genericNpcGenders || ['male', 'female', 'unknown'], sem.gender || 'unknown');
    const ageSel = selectInput(state.overview.enums.genericNpcAgeGroups || ['child', 'youth', 'adult', 'elder', 'unknown'], sem.ageGroup || 'adult');
    const briefInp = textInput(sem.visualBrief || '', '15-30 字中文核心外观锚点，禁引号');
    const r2 = el('div', 'filter-row');
    r2.append(fieldBox('职业/身份 role *', roleSel), fieldBox('性别 gender', genderSel), fieldBox('年龄段 ageGroup', ageSel));
    editorBody.append(
      fieldBox('地域 region *', regionInp),
      fieldBox('快捷地域选择', regCloud),
      r2,
      fieldBox('外观短描 visualBrief (15-30字) *', briefInp),
      fieldBox('检索关键词 keywords (3-6个)', kwInp),
    );
    const saveFn = async () => {
      try {
        await apiPost('/api/media/override', {
          domain: 'generic_npc',
          id: item.id,
          region: regionInp.value.trim(),
          role: roleSel.value,
          gender: genderSel.value,
          ageGroup: ageSel.value,
          visualBrief: briefInp.value.trim(),
          keywords: kwInp.value,
        });
        setStatus(`已保存 ${item.id} → generic_npc_semantics.override.json`, 'ok');
        await loadOverview();
        await loadCurrentList(true);
      } catch (err) {
        setStatus(`保存失败：${err.message}`, 'error');
      }
    };
    state.activeSaveFn = saveFn;
    const actions = el('div', 'actions-row');
    const saveBtn = el('button', 'btn btn-primary', '保存通用 NPC 语义并标 verified (Ctrl+S)');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', saveFn);
    actions.append(saveBtn);
    editorBody.append(actions);
    return;
  }

  const labelInp = textInput(sem.label || '', '简洁高信息密度中文短标签（如 龙门·贫民窟街道·夜）');
  const settingSel = selectInput(['', ...state.overview.enums.settings], sem.setting || (sem.indoor === true ? 'indoor' : sem.indoor === false ? 'outdoor' : ''));
  const todSel = selectInput(['', ...state.overview.enums.timeOfDay], sem.timeOfDay || '');
  const moodInp = textInput((sem.mood || sem.moods || []).join(', '), '逗号分隔氛围词（如 战斗, 紧张, 悲伤）');
  const intensitySel = selectInput(['', '1', '2', '3'], sem.intensity ? String(sem.intensity) : '');
  const usageInp = textInput(sem.sceneUsage || sem.summary || '', '适用情景摘要');

  editorBody.append(
    fieldBox(item.domain === 'bg' ? '中文短标签 label *' : '中文标签 label', labelInp),
    fieldBox('地域 region', regionInp),
    fieldBox('快捷地域选择', regCloud),
  );
  if (item.domain === 'bg' || item.domain === 'cg') {
    const r2 = el('div', 'filter-row');
    r2.append(fieldBox('室内/室外 setting', settingSel), fieldBox('时段 timeOfDay', todSel));
    editorBody.append(r2);
  } else {
    const r2 = el('div', 'filter-row');
    r2.append(fieldBox('氛围 mood', moodInp), fieldBox('强度 intensity (1-3)', intensitySel));
    editorBody.append(r2);
  }
  editorBody.append(
    fieldBox('检索关键词 keywords', kwInp),
    fieldBox('场景摘要 / 用途 summary', usageInp),
  );

  const saveFn = async () => {
    try {
      await apiPost('/api/media/override', {
        domain: item.domain,
        id: item.id,
        label: labelInp.value.trim(),
        region: regionInp.value.trim(),
        setting: settingSel.value,
        timeOfDay: todSel.value,
        keywords: kwInp.value,
        mood: moodInp.value,
        intensity: intensitySel.value ? Number(intensitySel.value) : null,
        summary: usageInp.value.trim(),
        sceneUsage: usageInp.value.trim(),
      });
      setStatus(`已保存 ${item.id} → ${item.domain}_semantics.override.json`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveFn;

  const actions = el('div', 'actions-row');
  const saveBtn = el('button', 'btn btn-primary', '保存语义并标 verified (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(saveBtn);
  editorBody.append(actions);
}

/* ==================== 表单组件辅助 ==================== */
function fieldBox(labelText, control) {
  const wrap = el('div', 'field');
  wrap.append(el('label', null, labelText), control);
  return wrap;
}

function textInput(value, placeholder) {
  const inp = el('input');
  inp.type = 'text';
  inp.value = value ?? '';
  if (placeholder) inp.placeholder = placeholder;
  return inp;
}

function textArea(value, rows, placeholder) {
  const area = el('textarea');
  area.rows = rows;
  area.value = value ?? '';
  if (placeholder) area.placeholder = placeholder;
  return area;
}

function selectInput(options, current) {
  const sel = el('select');
  for (const optVal of options) {
    const o = el('option', null, optVal === '' ? '（未设）' : optVal);
    o.value = optVal;
    if (String(optVal) === String(current ?? '')) o.selected = true;
    sel.append(o);
  }
  return sel;
}

function switchTab(tab) {
  state.tab = tab;
  state.selectedIndex = 0;
  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  }
  renderFilterBar();
  loadCurrentList();
}

function stepItem(delta) {
  const items = state.listData?.items || [];
  if (!items.length) return;
  const next = Math.max(0, Math.min(items.length - 1, state.selectedIndex + delta));
  if (next !== state.selectedIndex) {
    state.selectedIndex = next;
    renderQueue();
    renderSelectedItem();
  }
}

function bindGlobalEvents() {
  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }
  byId('btn-prev-page').addEventListener('click', () => {
    const f = state.filters[state.tab];
    f.offset = Math.max(0, f.offset - f.limit);
    loadCurrentList();
  });
  byId('btn-next-page').addEventListener('click', () => {
    const f = state.filters[state.tab];
    f.offset += f.limit;
    loadCurrentList();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      if (state.activeSaveFn) {
        e.preventDefault();
        state.activeSaveFn();
      }
      return;
    }
    if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      switchTab(['names', 'states', 'faces', 'media'][Number(e.key) - 1]);
      return;
    }
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if (e.key.toLowerCase() === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      stepItem(1);
    } else if (e.key.toLowerCase() === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      stepItem(-1);
    } else if (e.key.toLowerCase() === 'v' && state.activeQuickVerifyFn) {
      e.preventDefault();
      state.activeQuickVerifyFn();
    }
  });
}

async function boot() {
  bindGlobalEvents();
  try {
    await loadOverview();
    renderFilterBar();
    await loadCurrentList();
  } catch (err) {
    setStatus(`启动失败：${err.message}`, 'error');
  }
}

boot();
