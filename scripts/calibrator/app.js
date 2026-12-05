/* ARK 全资产本地人工审查台 v2 前端（零框架、纯原生 DOM + Canvas RGB/Alpha 实时合成） */

const TABS = ['names', 'states', 'faces', 'generic_npc', 'bg', 'cg', 'bgm', 'sfx'];

const ARCHETYPE_PRESETS = [
  '罗德岛干员', '雇佣兵', '士兵', '警卫', '村民', '市民', '感染者',
  '黑帮', '贵族', '商人', '学者', '工人', '孩童', '长者',
];

const REGION_PRESETS = [
  '罗德岛', '龙门', '维多利亚', '乌萨斯', '卡西米尔', '拉特兰', '叙拉古',
  '炎国', '谢拉格', '萨尔贡', '哥伦比亚', '伊比利亚', '莱塔尼亚', '卡兹戴尔',
  '东国', '萨米', '汐斯塔', '雷姆必拓', '米诺斯', '玻利瓦尔', '通用',
];

const GROUP_4D_PRESETS = [
  { label: '持武器', outfit: '', prop: '手持武器', pose: '持械戒备站立', sceneUsage: '战斗对峙或出击前', shortLabel: '持械戒备' },
  { label: '亮刃发光', outfit: '', prop: '发光充能武器', pose: '全盛战斗姿态', sceneUsage: '高光战斗或全力施术', shortLabel: '光刃全盛' },
  { label: '战损', outfit: '战损破损装束', prop: '无', pose: '带伤坚持站立', sceneUsage: '激战受伤或危急时刻', shortLabel: '战损状态' },
  { label: '披风/兜帽', outfit: '披风兜帽装', prop: '无', pose: '隐蔽或远行站姿', sceneUsage: '潜行、伪装或野外远行', shortLabel: '披风兜帽' },
  { label: '脱外套/摘帽', outfit: '轻便内衬常服', prop: '无', pose: '放松日常站姿', sceneUsage: '室内休整或私下交谈', shortLabel: '轻装常服' },
];

const BODY_CONDITION_FALLBACK = {
  injured: '受伤/战损',
  armed_or_prop: '持械/道具',
  silhouette: '剪影/暗影',
  special_form: '特殊异态',
  battle_damaged: '战损',
  severe_injury: '重伤',
  dying: '濒死',
};

const BODY_NOTE_PRESETS = [
  '焦黑血衣濒死',
  '战损破衣',
  '重伤染血',
  '背武器箱',
  '持械戒备',
  '暗影遮面',
];

const state = {
  tab: 'faces',
  overview: null,
  listData: null,
  selectedIndex: 0,
  faceViewMode: 'full', // 'full' | 'crop' | 'dual'
  faceSelectedGroupIdx: 0,
  faceSelectedItemIdx: 0,
  filters: {
    names: { scope: 'all', sort: 'freq_desc', onlyAuto: false, onlyUnreviewed: false, q: '', offset: 0, limit: 50 },
    states: { mode: 'entities', groupFill: 'all', onlyUnreviewed: false, hideDuplicates: true, q: '', offset: 0, limit: 30 },
    faces: { scope: 'all', sort: 'freq_desc', q: '', offset: 0, limit: 40 },
    generic_npc: { onlyUnreviewed: false, onlyTagged: false, onlyMultiSprite: false, q: '', offset: 0, limit: 50 },
    bg: { onlyUnreviewed: false, onlyTagged: false, q: '', offset: 0, limit: 50 },
    cg: { onlyUnreviewed: false, onlyTagged: false, q: '', offset: 0, limit: 50 },
    bgm: { onlyUnreviewed: false, onlyTagged: false, q: '', offset: 0, limit: 50 },
    sfx: { onlyUnreviewed: false, onlyTagged: false, q: '', offset: 0, limit: 50 },
  },
  activeSaveFn: null,
  activeQuickVerifyFn: null,
  activeFaceStepFn: null,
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

const _imgCache = new Map();
function loadImage(url) {
  if (_imgCache.has(url)) return _imgCache.get(url);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      _imgCache.delete(url);
      reject(new Error(`图片加载失败: ${url}`));
    };
    img.src = url;
  });
  _imgCache.set(url, p);
  return p;
}

/**
 * 浏览器端实时 RGB + [alpha] 透明去背渲染，支持完整全身与面部紧裁。
 */
async function renderPortraitCanvas(media, { cropFace = false, maxW = 460, maxH = 520 } = {}) {
  const canvas = el('canvas');
  if (!media?.imageUrl) {
    canvas.width = 200;
    canvas.height = 100;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#8b99b0';
    ctx.font = '13px sans-serif';
    ctx.fillText('无可用贴图', 60, 55);
    return canvas;
  }

  try {
    const [rgbImg, alphaImg] = await Promise.all([
      loadImage(media.imageUrl),
      media.alphaUrl ? loadImage(media.alphaUrl).catch(() => null) : Promise.resolve(null),
    ]);

    const sw = rgbImg.naturalWidth;
    const sh = rgbImg.naturalHeight;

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
        // 跨域线上图降级为原图
      }
    }

    let sx = 0;
    let sy = 0;
    let cw = sw;
    let ch = sh;

    if (cropFace) {
      if (sw <= 320 && sh <= 320) {
        // 本身已是小脸部贴片，直接展示全片
        sx = 0;
        sy = 0;
        cw = sw;
        ch = sh;
      } else if (Array.isArray(media.face) && media.face.length === 4) {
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
    } else if (Array.isArray(media.bbox) && media.bbox.length === 4 && sw >= 500) {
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
    canvas.width = 220;
    canvas.height = 100;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f06a6a';
    ctx.font = '12px sans-serif';
    ctx.fillText(String(err.message || err).slice(0, 32), 10, 52);
  }
  return canvas;
}

/**
 * 若 diffMedia 是小脸部贴片（<500px），在「完整全身」模式下把它合成贴到 baseMedia 全身图上预览。
 */
async function renderComposedFullBodyCanvas(baseMedia, diffMedia, { maxW = 300, maxH = 320 } = {}) {
  if (!diffMedia?.imageUrl) return renderPortraitCanvas(baseMedia, { cropFace: false, maxW, maxH });
  const isSmallPatch =
    (Number(diffMedia.rawWidth || 0) > 0 && Number(diffMedia.rawWidth) < 500) ||
    !baseMedia?.imageUrl ||
    diffMedia.imageUrl === baseMedia.imageUrl;
  if (!isSmallPatch || diffMedia.imageUrl === baseMedia?.imageUrl) {
    return renderPortraitCanvas(diffMedia, { cropFace: false, maxW, maxH });
  }
  // 小贴片直接叠到全身图 faceRect 位置（若无 faceRect 则展示贴片本身）
  const face = baseMedia?.face || diffMedia?.face;
  if (!Array.isArray(face) || face.length !== 4) {
    return renderPortraitCanvas(diffMedia, { cropFace: false, maxW, maxH });
  }
  try {
    const [bRgb, bAlpha, pRgb, pAlpha] = await Promise.all([
      loadImage(baseMedia.imageUrl),
      baseMedia.alphaUrl ? loadImage(baseMedia.alphaUrl).catch(() => null) : Promise.resolve(null),
      loadImage(diffMedia.imageUrl),
      diffMedia.alphaUrl ? loadImage(diffMedia.alphaUrl).catch(() => null) : Promise.resolve(null),
    ]);
    const sw = bRgb.naturalWidth;
    const sh = bRgb.naturalHeight;
    const full = document.createElement('canvas');
    full.width = sw;
    full.height = sh;
    const fctx = full.getContext('2d');
    fctx.drawImage(bRgb, 0, 0);
    if (bAlpha) {
      const ac = document.createElement('canvas');
      ac.width = sw;
      ac.height = sh;
      ac.getContext('2d').drawImage(bAlpha, 0, 0, sw, sh);
      try {
        const rd = fctx.getImageData(0, 0, sw, sh);
        const ad = ac.getContext('2d').getImageData(0, 0, sw, sh);
        for (let i = 0; i < rd.data.length; i += 4) rd.data[i + 3] = ad.data[i];
        fctx.putImageData(rd, 0, 0);
      } catch { /* ignore */ }
    }
    const patch = document.createElement('canvas');
    patch.width = pRgb.naturalWidth;
    patch.height = pRgb.naturalHeight;
    const pctx = patch.getContext('2d');
    pctx.drawImage(pRgb, 0, 0);
    if (pAlpha) {
      const pac = document.createElement('canvas');
      pac.width = patch.width;
      pac.height = patch.height;
      pac.getContext('2d').drawImage(pAlpha, 0, 0, patch.width, patch.height);
      try {
        const prd = pctx.getImageData(0, 0, patch.width, patch.height);
        const pad = pac.getContext('2d').getImageData(0, 0, patch.width, patch.height);
        for (let i = 0; i < prd.data.length; i += 4) prd.data[i + 3] = pad.data[i];
        pctx.putImageData(prd, 0, 0);
      } catch { /* ignore */ }
    }
    const [fx0, fy0, fx1, fy1] = face;
    fctx.drawImage(patch, fx0, fy0, fx1 - fx0, fy1 - fy0);

    let sx = 0;
    let sy = 0;
    let cw = sw;
    let ch = sh;
    if (Array.isArray(baseMedia.bbox) && baseMedia.bbox.length === 4) {
      const [bx0, by0, bx1, by1] = baseMedia.bbox;
      sx = Math.max(0, bx0 - 20);
      sy = Math.max(0, by0 - 20);
      cw = Math.min(sw - sx, bx1 - bx0 + 40);
      ch = Math.min(sh - sy, by1 - by0 + 40);
    }
    const scale = Math.min(maxW / cw, maxH / ch, 1.0);
    const out = el('canvas');
    out.width = Math.max(1, Math.round(cw * scale));
    out.height = Math.max(1, Math.round(ch * scale));
    out.getContext('2d').drawImage(full, sx, sy, cw, ch, 0, 0, out.width, out.height);
    return out;
  } catch {
    return renderPortraitCanvas(diffMedia, { cropFace: false, maxW, maxH });
  }
}

function renderEffectiveBanner(title, chips, statusText, statusKind = 'accent') {
  const box = el('div', 'effective-banner');
  const head = el('div', 'effective-banner-head');
  head.append(el('strong', null, title), el('span', `pill ${statusKind}`, statusText));
  const row = el('div', 'effective-chips');
  for (const ch of chips) {
    if (!ch) continue;
    const kv = el('span', `eff-kv ${ch.cls || ''}`);
    const b = el('b', null, `${ch.k}:`);
    kv.append(b, document.createTextNode(ch.v || '（未填）'));
    row.append(kv);
  }
  box.append(head, row);
  return box;
}

function updateBadges() {
  const c = state.overview?.counts;
  if (!c) return;
  byId('badge-names').textContent = `${c.namesReviewed}/${c.namesUnmapped}`;
  byId('badge-states').textContent = `4D ${c.multiGroupGroupsCovered}/${c.multiGroupGroupsTotal}`;
  byId('badge-faces').textContent = `${c.facePacksTotal}包${c.bodyDiffHigh ? `·⚠${c.bodyDiffHigh}` : ''}`;
  byId('badge-generic_npc').textContent = `${c.genericNpcTagged}`;
  byId('badge-bg').textContent = `${c.bgTagged}/${c.bgNonSolid}`;
  byId('badge-cg').textContent = `${c.cgTagged}/${c.cgTotal}`;
  byId('badge-bgm').textContent = `${c.bgmTagged}/${c.bgmTotal}`;
  byId('badge-sfx').textContent = `${c.sfxTagged}/${c.sfxTotal}`;
  renderTodoBar();
}

function renderTodoBar() {
  const bar = byId('todo-bar');
  const c = state.overview?.counts;
  if (!bar || !c) return;
  bar.replaceChildren();
  bar.append(el('span', 'todo-label', '待办校对入口：'));

  const tasks = [
    {
      title: '① 核查体态异态（高像素差异优先）',
      pill: `${c.bodyDiffHighPacks || 0}包 / ${c.bodyDiffHigh || 0}条`,
      cls: 'pill danger',
      run: () => {
        state.filters.faces.scope = 'body_high';
        state.filters.faces.sort = 'body_diff_desc';
        state.filters.faces.q = '';
        state.filters.faces.offset = 0;
        switchTab('faces');
      },
    },
    {
      title: '② 复核多差分通用NPC（筛查误归类）',
      pill: `${c.genericNpcMultiPacks || 0}包`,
      cls: 'pill warn',
      run: () => {
        state.filters.generic_npc.onlyMultiSprite = true;
        state.filters.generic_npc.q = '';
        state.filters.generic_npc.offset = 0;
        switchTab('generic_npc');
      },
    },
    {
      title: '③ 核查AI低置信度人名',
      pill: `${c.lowConfAutoNames || 0}包`,
      cls: 'pill warn',
      run: () => {
        state.filters.names.scope = 'low_conf';
        state.filters.names.sort = 'confidence_asc';
        state.filters.names.q = '';
        state.filters.names.offset = 0;
        switchTab('names');
      },
    },
    {
      title: '④ 补齐同包多组 4D 状态（激活 @gN）',
      pill: `${c.multiGroupPacksEmpty || 0}包`,
      cls: 'pill accent',
      run: () => {
        state.filters.states.mode = 'groups';
        state.filters.states.groupFill = 'empty';
        state.filters.states.q = '';
        state.filters.states.offset = 0;
        switchTab('states');
      },
    },
  ];
  for (const t of tasks) {
    const btn = el('button', 'todo-chip');
    btn.type = 'button';
    btn.append(document.createTextNode(t.title), el('span', t.cls, t.pill));
    btn.addEventListener('click', t.run);
    bar.append(btn);
  }
}

/* ==================== 全局高清图片灯箱 ==================== */
let _lightboxZoom = 'fit';
let _lightboxContent = null;

function applyLightboxZoom() {
  if (!_lightboxContent) return;
  const elNode = _lightboxContent;
  const baseW = Number(elNode.dataset.natW || elNode.naturalWidth || elNode.width || 800);
  const baseH = Number(elNode.dataset.natH || elNode.naturalHeight || elNode.height || 800);
  if (_lightboxZoom === 'fit') {
    elNode.style.width = 'auto';
    elNode.style.height = 'auto';
    elNode.style.maxWidth = '92vw';
    elNode.style.maxHeight = '84vh';
  } else {
    const scale = Number(_lightboxZoom) || 1;
    elNode.style.maxWidth = 'none';
    elNode.style.maxHeight = 'none';
    elNode.style.width = `${Math.round(baseW * scale)}px`;
    elNode.style.height = `${Math.round(baseH * scale)}px`;
  }
}

async function openLightbox(title, renderHiResFn) {
  const modal = byId('lightbox');
  const vp = byId('lightbox-viewport');
  if (!modal || !vp) return;
  byId('lightbox-title').textContent = title || '高清图片检视';
  vp.replaceChildren(el('span', 'muted', '高清图像合成中…'));
  modal.classList.remove('hidden');
  _lightboxZoom = 'fit';
  try {
    const node = await renderHiResFn();
    _lightboxContent = node;
    vp.replaceChildren(node);
    applyLightboxZoom();
  } catch (err) {
    vp.replaceChildren(el('span', 'muted', `加载失败：${err.message}`));
  }
}

function closeLightbox() {
  const modal = byId('lightbox');
  if (modal) modal.classList.add('hidden');
  _lightboxContent = null;
}

function makeZoomable(node, title, renderHiResFn) {
  node.classList.add('zoomable');
  node.title = `点击高清放大检视：${title}`;
  node.addEventListener('click', (e) => {
    e.stopPropagation();
    openLightbox(title, renderHiResFn);
  });
  return node;
}

function jumpToPack(tab, query, extra = {}) {
  const f = state.filters[tab];
  if (!f) return;
  if (tab === 'names') {
    f.scope = extra.scope || 'all';
    f.onlyAuto = false;
    f.onlyUnreviewed = false;
  } else if (tab === 'states') {
    f.mode = extra.mode || 'entities';
    f.groupFill = extra.groupFill || 'all';
    f.onlyUnreviewed = false;
  } else if (tab === 'faces') {
    f.scope = extra.scope || 'all';
  } else if (tab === 'generic_npc') {
    f.onlyMultiSprite = Boolean(extra.onlyMultiSprite);
    f.onlyUnreviewed = false;
  }
  f.q = query || '';
  f.offset = 0;
  switchTab(tab);
}

function setStageActions(buttons) {
  const box = byId('stage-actions');
  if (!box) return;
  box.replaceChildren();
  for (const cfg of buttons) {
    if (!cfg) continue;
    const b = el('button', `btn btn-sm ${cfg.cls || ''}`, cfg.label);
    b.type = 'button';
    b.addEventListener('click', cfg.onClick);
    box.append(b);
  }
}

function renderFilterBar() {
  const bar = byId('filter-bar');
  bar.replaceChildren();
  const f = state.filters[state.tab];

  if (state.tab === 'names') {
    const row1 = el('div', 'filter-row');
    const sel = makeSelect(
      [
        ['all', '全部角色包（含已映射）'],
        ['unmapped', '仅原始未映射 (486)'],
        ['overridden', '已写入 character_names 覆盖'],
        ['low_conf', '低置信度 (<0.75)'],
        ['class_a', 'A 类：强线索 / PRTS'],
        ['class_b', 'B 类：通用原型 / 非人'],
      ],
      f.scope,
      (v) => {
        f.scope = v;
        f.offset = 0;
        loadCurrentList();
      },
    );
    const sortSel = makeSelect(
      [
        ['freq_desc', '频次降序'],
        ['confidence_asc', '置信度从低到高'],
      ],
      f.sort,
      (v) => {
        f.sort = v;
        f.offset = 0;
        loadCurrentList();
      },
    );
    row1.append(sel);
    const row2 = el('div', 'filter-row');
    row2.append(
      sortSel,
      checkbox('仅 auto 未复核', f.onlyAuto, (v) => {
        f.onlyAuto = v;
        f.onlyUnreviewed = v;
        f.offset = 0;
        loadCurrentList();
      }),
    );
    bar.append(row1, row2, searchBox(f.q, '搜索角色名 / packId / 说话人', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  } else if (state.tab === 'states') {
    const row1 = el('div', 'filter-row');
    row1.append(
      makeSelect(
        [
          ['entities', '多包实体（含跨名 & 内联4D）'],
          ['groups', '全部同包 4D 多组（194包）'],
        ],
        f.mode,
        (v) => {
          f.mode = v;
          f.offset = 0;
          loadCurrentList();
        },
      ),
    );
    const row2 = el('div', 'filter-row');
    row2.append(
      makeSelect(
        [
          ['all', '4D: 全部'],
          ['empty', '4D: 仅含空白未标'],
          ['filled', '4D: 仅已标真实短签'],
        ],
        f.groupFill,
        (v) => {
          f.groupFill = v;
          f.offset = 0;
          loadCurrentList();
        },
      ),
      checkbox('仅未审', f.onlyUnreviewed, (v) => {
        f.onlyUnreviewed = v;
        f.offset = 0;
        loadCurrentList();
      }),
      checkbox('隐冗余', f.hideDuplicates, (v) => {
        f.hideDuplicates = v;
        renderSelectedItem();
      }),
    );
    bar.append(row1, row2, searchBox(f.q, '搜索角色名（如 阿米娅）/ packId / 状态', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  } else if (state.tab === 'faces') {
    const bd = state.overview?.counts || {};
    const row1 = el('div', 'filter-row');
    row1.append(
      makeSelect(
        [
          ['all', `全部已标立绘包 (${bd.facePacksTotal || 0})`],
          ['body_candidates', `⚠ 身体变化初筛 (${bd.bodyDiffPacks || 0}包 · 像素+词)`],
          ['body_high', `🔴 高身体差异 >=8% (${bd.bodyDiffHigh || 0}条)`],
          ['body_tagged', '已标体态备注 (bodyNote)'],
          ['generic_multi', `通用NPC多差分 (${bd.genericNpcMultiPacks || 0}包 · 可直接打表情)`],
          ['multi_group', '同包多组 4D 包'],
          ['unreviewed', '含未人工确认'],
          ['weak', '含弱证据 (visual+ref)'],
        ],
        f.scope,
        (v) => {
          f.scope = v;
          if (v === 'body_candidates' || v === 'body_high') f.sort = 'body_diff_desc';
          f.offset = 0;
          loadCurrentList();
        },
      ),
    );
    const row2 = el('div', 'filter-row');
    row2.append(
      makeSelect(
        [
          ['freq_desc', '排序：出场频次降序'],
          ['body_diff_desc', '排序：身体差异率降序'],
          ['unreviewed_desc', '排序：未确认数降序'],
        ],
        f.sort,
        (v) => {
          f.sort = v;
          f.offset = 0;
          loadCurrentList();
        },
      ),
    );
    bar.append(row1, row2, searchBox(f.q, '搜索角色名（如 阿丽娜）/ packId / 情绪 / 备注', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  } else {
    const row1 = el('div', 'filter-row');
    row1.append(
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
    if (state.tab === 'generic_npc') {
      row1.append(
        checkbox('仅多差分 (复验86包)', f.onlyMultiSprite, (v) => {
          f.onlyMultiSprite = v;
          f.offset = 0;
          loadCurrentList();
        }),
      );
    }
    const phMap = {
      generic_npc: '搜索 packId / 地域 / 职业 / 外观 / 说话人',
      bg: '搜索背景 ID / 中文标签 / 地域 / 关键词',
      cg: '搜索 CG ID / 标签 / 关键词',
      bgm: '搜索 BGM ID / 官译曲名 / 活动 / 情绪 / 乐器',
      sfx: '搜索 SFX ID / 中文名 / 分类 / 场景 / 关键词',
    };
    bar.append(row1, searchBox(f.q, phMap[state.tab] || '搜索', (v) => {
      f.q = v;
      f.offset = 0;
      loadCurrentList();
    }));
  }
}

function makeSelect(options, current, onChange) {
  const sel = el('select');
  for (const [val, txt] of options) {
    const opt = el('option', null, txt);
    opt.value = val;
    if (val === current) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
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
    timer = setTimeout(() => onSubmit(inp.value.trim()), 200);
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
    params.set('sort', f.sort);
    if (f.onlyAuto) params.set('onlyAuto', '1');
    return `/api/names?${params}`;
  }
  if (state.tab === 'states') {
    params.set('mode', f.mode);
    params.set('groupFill', f.groupFill);
    return `/api/states?${params}`;
  }
  if (state.tab === 'faces') {
    params.set('scope', f.scope);
    params.set('sort', f.sort);
    return `/api/face-packs?${params}`;
  }
  params.set('domain', state.tab);
  if (f.onlyTagged) params.set('onlyTagged', '1');
  if (state.tab === 'generic_npc' && f.onlyMultiSprite) params.set('onlyMultiSprite', '1');
  return `/api/media?${params}`;
}

async function loadOverview() {
  state.overview = await apiGet('/api/overview');
  updateBadges();
}

async function loadCurrentList(keepIndex = false, keepFaceSubIdx = false) {
  setStatus('加载队列…', 'info');
  try {
    state.listData = await apiGet(buildListQueryUrl());
    const items = state.listData.items || [];
    if (!keepIndex || state.selectedIndex >= items.length) {
      state.selectedIndex = 0;
    }
    if (!keepFaceSubIdx) {
      state.faceSelectedGroupIdx = 0;
      state.faceSelectedItemIdx = 0;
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
  const extra =
    data?.totalItems !== undefined
      ? ` · 共 ${data.totalItems} 差分`
      : data?.taggedTotal !== undefined
        ? ` · 已标 ${data.taggedTotal}`
        : '';
  sum.textContent = `匹配 ${total} 条 · 已审 ${reviewedCount}${extra}`;

  const page = Math.floor(f.offset / f.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / f.limit));
  byId('pager-info').textContent = `${page} / ${totalPages}`;
  byId('btn-prev-page').disabled = f.offset <= 0;
  byId('btn-next-page').disabled = f.offset + f.limit >= total;

  const list = byId('item-list');
  list.replaceChildren();
  if (items.length === 0) {
    list.append(el('p', 'empty', '当前筛选条件下没有匹配条目。'));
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
      const eff = item.effective || {};
      title = `${eff.name || item.packId} (${item.packId})`;
      const stPart = eff.stateLabel ? ` · ${eff.stateLabel}` : '';
      sub = `频次 ${item.frequency} · ${eff.decision}${stPart}`;
      if (item.reviewStatus === 'verified') {
        pillTxt = 'verified';
        pillCls = 'pill ok';
      } else if (item.reviewStatus === 'auto') {
        pillTxt = `auto ${Number(item.confidenceScore ?? 0).toFixed(2)}`;
        pillCls = item.confidenceScore < 0.75 ? 'pill warn' : 'pill accent';
      }
    } else if (state.tab === 'states') {
      title = item.title;
      if (item.mode === 'entities') {
        const gWarn = item.hasEmpty4D ? ' · 含空4D' : '';
        sub = `${item.uniquePackCount ?? item.packs.length} 形态${item.duplicateCount ? ` (+${item.duplicateCount}冗余)` : ''}${gWarn} · 频次 ${item.frequency}`;
        if (item.hasEmpty4D && !item.reviewed) {
          pillTxt = '含空4D';
          pillCls = 'pill warn';
        }
      } else {
        sub = `已填 ${item.filledCount}/${item.groups.length} 组 · 频次 ${item.frequency}`;
        pillTxt = item.emptyCount === 0 ? '4D满' : `缺${item.emptyCount}组`;
        pillCls = item.emptyCount === 0 ? 'pill ok' : 'pill warn';
      }
    } else if (state.tab === 'faces') {
      title = `${item.charName} (${item.pack})`;
      const bdTxt = item.bodyHighCount
        ? `⚠高变${item.bodyHighCount} (${item.maxBodyDiffPct}%)`
        : item.bodyCandidateCount
          ? `初筛${item.bodyCandidateCount}`
          : '';
      const tagTxt = item.bodyTaggedCount ? `体态${item.bodyTaggedCount}` : '';
      sub = `${item.groupCount}组/${item.itemCount}差分 · ${[bdTxt, tagTxt].filter(Boolean).join(' · ') || item.emotionsSummary.slice(0, 4).join('/')}`;
      if (item.bodyHighCount > 0) {
        pillTxt = `⚠ ${item.maxBodyDiffPct ?? ''}%`;
        pillCls = 'pill danger';
      } else if (item.bodyTaggedCount > 0) {
        pillTxt = `已标体态`;
        pillCls = 'pill blue';
      } else if (item.reviewed) {
        pillTxt = '全审';
        pillCls = 'pill ok';
      } else {
        pillTxt = `${item.reviewedCount}/${item.itemCount}`;
        pillCls = 'pill';
      }
    } else {
      title = item.id;
      const sem = item.semantic || {};
      let semLabel = '未标语义';
      if (state.tab === 'generic_npc') {
        semLabel = `${item.spriteCount || 1}图 · ${sem.region || '-'}/${sem.role || '-'} · ${sem.visualBrief || '未标'}`;
        if ((item.spriteCount || 1) > 1) {
          pillTxt = `${item.spriteCount}差分`;
          pillCls = 'pill warn';
        }
      } else if (state.tab === 'sfx') {
        semLabel = sem.nameZh ? `[${sem.category || '-'}/${sem.intensity || '-'}${sem.isLoopable ? '/循环' : ''}] ${sem.nameZh}` : '未标语义';
      } else if (state.tab === 'bgm') {
        semLabel = `${sem.titleZh || item.displayName || ''} [${sem.intensity || '-'}] ${(sem.moods || []).slice(0, 3).join('/')}`;
      } else {
        semLabel = sem.label || sem.summary || '未标语义';
      }
      sub = `频次 ${item.frequency} · ${semLabel}`;
      if (item.tagged && !item.reviewed && pillCls === 'pill') {
        pillTxt = '已初标';
        pillCls = 'pill accent';
      }
    }

    top.append(el('span', 'queue-item-title', title), el('span', pillCls, pillTxt));
    btn.append(top, el('span', 'queue-item-sub', sub));
    btn.addEventListener('click', () => {
      state.selectedIndex = idx;
      state.faceSelectedGroupIdx = 0;
      state.faceSelectedItemIdx = 0;
      renderQueue();
      renderSelectedItem();
    });
    list.append(btn);
  });
}

async function renderSelectedItem() {
  state.activeSaveFn = null;
  state.activeQuickVerifyFn = null;
  state.activeFaceStepFn = null;
  const items = state.listData?.items || [];
  const item = items[state.selectedIndex];
  const stageBody = byId('stage-body');
  const editorBody = byId('editor-body');
  stageBody.replaceChildren();
  editorBody.replaceChildren();

  if (!item) {
    byId('stage-title').textContent = '无选中条目';
    byId('stage-meta').textContent = '';
    setStageActions([]);
    stageBody.append(el('p', 'empty', '请调整左侧筛选条件或切换顶部 Tab。'));
    editorBody.append(el('p', 'empty', '暂无可编辑内容。'));
    return;
  }
  setStageActions([]);

  if (state.tab === 'names') await renderNameItem(item, stageBody, editorBody);
  else if (state.tab === 'states') await renderStateItem(item, stageBody, editorBody);
  else if (state.tab === 'faces') await renderFacePackItem(item, stageBody, editorBody);
  else await renderMediaItem(item, stageBody, editorBody);
}

/* ==================== Tab 1: 人名与归并 ==================== */
async function renderNameItem(item, stageBody, editorBody) {
  const eff = item.effective || {};
  byId('stage-title').textContent = `${eff.name || item.packId} (${item.packId})`;
  byId('stage-meta').textContent = `频次 ${item.frequency} · ${item.chaptersCount} 章 · ${item.spriteCount} 贴图`;
  setStageActions([
    item.hasFaceEmotions
      ? { label: '去微表情 →', onClick: () => jumpToPack('faces', item.packId) }
      : null,
    eff.entityId && !eff.entityId.startsWith('pack:')
      ? { label: '去多形态 →', onClick: () => jumpToPack('states', eff.name || eff.entityId, { mode: 'entities' }) }
      : item.groupCount >= 2
        ? { label: '去 4D 多组 →', onClick: () => jumpToPack('states', item.packId, { mode: 'groups' }) }
        : null,
    eff.decision === 'generic'
      ? { label: '去通用NPC →', onClick: () => jumpToPack('generic_npc', item.packId) }
      : null,
  ]);

  stageBody.append(
    renderEffectiveBanner(
      '当前生效标签（已内存合流 catalog + overrides）',
      [
        { k: '口径', v: eff.decision },
        { k: '生效名', v: eff.name || '未命名' },
        { k: '形态类别', v: eff.packRole },
        { k: '形态短签', v: eff.stateLabel || '（无）' },
        eff.visualDuplicateOf ? { k: '视觉同图冗余', v: eff.visualDuplicateOf, cls: 'is-warn' } : null,
      ],
      item.reviewStatus === 'verified' ? 'verified' : eff.hasNameOverride ? 'auto 覆盖' : item.nameStatus,
      item.reviewStatus === 'verified' ? 'ok' : 'accent',
    ),
  );

  const vgrid = el('div', 'name-visual-grid');
  const fullCard = el('div', 'visual-card');
  const fullBox = el('div', 'checker-box');
  fullBox.append(await renderPortraitCanvas(item.media, { cropFace: false, maxW: 460, maxH: 500 }));
  makeZoomable(fullBox, `${eff.name || item.packId} 全身 (${item.media?.sprite || item.packId})`, () =>
    renderPortraitCanvas(item.media, { cropFace: false, maxW: 1400, maxH: 1400 }),
  );
  fullCard.append(el('span', 'muted', `完整全身立绘 (${item.media?.sprite || '-'}) · 点击放大`), fullBox);

  const faceCard = el('div', 'visual-card');
  const faceBox = el('div', 'checker-box');
  faceBox.append(await renderPortraitCanvas(item.media, { cropFace: true, maxW: 340, maxH: 340 }));
  makeZoomable(faceBox, `${eff.name || item.packId} 面部放大`, () =>
    renderPortraitCanvas(item.media, { cropFace: true, maxW: 900, maxH: 900 }),
  );
  faceCard.append(el('span', 'muted', '紧裁面部放大 · 点击放大'), faceBox);
  vgrid.append(fullCard, faceCard);
  stageBody.append(vgrid);

  const ev = el('div', 'evidence-box');
  ev.append(el('strong', null, '归属证据（点击候选名一键填入右侧）'));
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
  ev.append(el('div', 'muted', `出场章节：${(item.chaptersReadable || item.chaptersSample || []).join(' ｜ ') || '无'}`));
  ev.append(el('div', 'muted', `差分样例：${(item.spriteSample || []).join(' , ') || '无'}`));
  stageBody.append(ev);

  const ov = item.override || {};
  let decision = eff.decision || (ov.nonCharacter ? 'non_character' : ov.generic ? 'generic' : 'named');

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

  const nameInput = textInput(ov.name || eff.name || '', '例如：阿米娅 / 希尔达 / 塞雷娅');
  nameInput.dataset.field = 'name';
  const aliasesInput = textInput((ov.extraAliases || []).join(', '), '逗号分隔，如：炉芯终曲阿米娅, 魔王阿米娅');
  const roleSel = selectInput(state.overview.enums.packRoles, eff.packRole || 'story_default');
  const stateLabelInput = textInput(eff.stateLabel || '', '形态短签（如：狱警皮肤 / 炉芯终曲·白纱黑冠态）');
  const archetypeInput = textInput((ov.archetypeTags || item.archetypeTags || []).join(', '), '例如：罗德岛干员, 市民');
  const assetKindSel = selectInput(state.overview.enums.assetKinds, ov.assetKind || 'cg_or_bg');
  const noteInput = textInput(ov.note || '', '可选备注（禁止抄台词）');

  // 中文角色归并选择器（彻底隐藏裸 entityId，按中文角色名搜索并直接看到对方已有立绘包）
  let selectedEntityId = eff.entityId && !eff.entityId.startsWith('pack:') ? eff.entityId : '';
  let selectedEntityInfo = null;
  const entityPicker = el('div', 'entity-picker');
  const pickedCard = el('div', 'entity-picked-card');
  const entitySearchInp = textInput('', '输入中文角色名搜索归并目标（如：塞雷娅 / 阿米娅 / 狮蝎）');
  const entityResults = el('div', 'entity-results');
  const clearEntityBtn = el('button', 'btn btn-sm', '独立为新角色（不并入他人）');
  clearEntityBtn.type = 'button';

  function renderPickedEntityCard() {
    pickedCard.replaceChildren();
    if (!selectedEntityId) {
      pickedCard.append(el('span', 'muted', '当前状态：独立角色（保存后不会并入其他角色名下）'));
      return;
    }
    const title = selectedEntityInfo
      ? `归并到角色：${selectedEntityInfo.canonicalName}（名下已有 ${selectedEntityInfo.packCount} 个立绘包）`
      : `当前归属角色（底层键：${selectedEntityId}）`;
    pickedCard.append(el('strong', null, title));
    if (selectedEntityInfo?.packs?.length) {
      const pTxt = selectedEntityInfo.packs
        .map((p) => `${p.stateLabel || '常规'} (${p.packId})`)
        .join(' ｜ ');
      pickedCard.append(el('div', 'muted', `已有形态：${pTxt}`));
    }
    const adv = el('details');
    adv.append(el('summary', 'muted', '查看底层归属键（仅调试用，无需手填）'), el('div', 'muted', selectedEntityId));
    pickedCard.append(adv);
  }

  let _entSearchTimer = null;
  async function runEntitySearch(qStr) {
    try {
      const data = await apiGet(`/api/entities?q=${encodeURIComponent(qStr)}&limit=15`);
      entityResults.replaceChildren();
      if (!data.items.length) {
        entityResults.append(el('span', 'muted', '未找到匹配角色，可直接留作独立角色保存。'));
        return;
      }
      for (const ent of data.items) {
        const opt = el('button', 'entity-opt');
        opt.type = 'button';
        const top = el('div', 'queue-item-top');
        top.append(
          el('strong', null, `${ent.canonicalName}${ent.aliases?.length ? ` (${ent.aliases.slice(0, 2).join('/')})` : ''}`),
          el('span', 'pill accent', `${ent.packCount} 包`),
        );
        const packPreview = (ent.packs || []).map((p) => `${p.stateLabel || '常规'}[${p.packId}]`).join(' · ');
        opt.append(top, el('span', 'entity-opt-packs', packPreview || '暂无其他包'));
        opt.addEventListener('click', () => {
          selectedEntityId = ent.entityId;
          selectedEntityInfo = ent;
          if (!nameInput.value.trim()) nameInput.value = ent.canonicalName;
          renderPickedEntityCard();
          entityResults.replaceChildren();
        });
        entityResults.append(opt);
      }
    } catch (err) {
      entityResults.replaceChildren(el('span', 'muted', `检索失败：${err.message}`));
    }
  }

  entitySearchInp.addEventListener('input', () => {
    clearTimeout(_entSearchTimer);
    const val = entitySearchInp.value.trim();
    if (!val) {
      entityResults.replaceChildren();
      return;
    }
    _entSearchTimer = setTimeout(() => runEntitySearch(val), 180);
  });
  clearEntityBtn.addEventListener('click', () => {
    selectedEntityId = '';
    selectedEntityInfo = null;
    renderPickedEntityCard();
  });

  // 如果已有归属实体，自动静默拉取其中文名与已有包列表供展示
  if (selectedEntityId) {
    apiGet(`/api/entities?q=${encodeURIComponent(selectedEntityId)}&limit=5`)
      .then((res) => {
        const hit = (res.items || []).find((x) => x.entityId === selectedEntityId);
        if (hit) {
          selectedEntityInfo = hit;
          renderPickedEntityCard();
        }
      })
      .catch(() => {});
  }
  renderPickedEntityCard();
  entityPicker.append(pickedCard, entitySearchInp, entityResults, clearEntityBtn);

  const namedSection = el('div');
  namedSection.style.display = 'grid';
  namedSection.style.gap = '10px';
  namedSection.append(
    fieldBox('规范中文名 *', nameInput),
    fieldBox('额外别称', aliasesInput),
    fieldBox('归属角色（同角色多立绘归并，按中文名搜选）', entityPicker),
    fieldBox('形态类别 packRole', roleSel),
    fieldBox('形态短签 stateLabel', stateLabelInput),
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
  genericSection.append(fieldBox('archetypeTags *', archetypeInput), fieldBox('快捷标签', presetCloud));

  const nonCharSection = el('div');
  nonCharSection.append(fieldBox('非立绘类别 assetKind *', assetKindSel));

  editorBody.append(namedSection, genericSection, nonCharSection, fieldBox('备注（可选）', noteInput));

  function syncDecisionUI() {
    for (const [k, btn] of decisionBtns) btn.classList.toggle('active', k === decision);
    namedSection.style.display = decision === 'named' ? 'grid' : 'none';
    genericSection.style.display = decision === 'generic' ? 'grid' : 'none';
    nonCharSection.style.display = decision === 'non_character' ? 'block' : 'none';
  }
  syncDecisionUI();

  const saveFn = async () => {
    try {
      await apiPost('/api/names/override', {
        packId: item.packId,
        decision,
        name: nameInput.value.trim(),
        aliases: aliasesInput.value.trim(),
        mergeIntoEntity: selectedEntityId,
        packRole: roleSel.value,
        stateLabel: stateLabelInput.value.trim(),
        archetypeTags: archetypeInput.value.trim(),
        assetKind: assetKindSel.value,
        note: noteInput.value.trim(),
      });
      setStatus(`已保存 ${item.packId} → overrides`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveFn;
  const actions = el('div', 'actions-row');
  const saveBtn = el('button', 'btn btn-primary', '保存并标 verified (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(saveBtn);
  editorBody.append(actions);
}

/* ==================== Tab 2: 人物形态 / 4D 状态 ==================== */
async function renderStateItem(item, stageBody, editorBody) {
  byId('stage-title').textContent = item.title;
  byId('stage-meta').textContent =
    item.mode === 'entities'
      ? `实体 ${item.entityId} · ${item.packs.length} 个立绘包（已合并跨名归并）`
      : `包 ${item.packId} · ${item.groups.length} 个 4D 分组（已填 ${item.filledCount}/${item.groups.length}）`;

  if (item.mode === 'entities') {
    stageBody.append(
      renderEffectiveBanner(
        `实体 ${item.title} 当前生效形态总览`,
        item.packs
          .filter((p) => !p.visualDuplicateOf)
          .map((p) => ({
            k: p.packId,
            v: `${p.stateLabel || '未设短签'} [${p.packRole}]`,
            cls: p.reviewStatus === 'verified' ? '' : 'is-warn',
          })),
        item.reviewed ? '已全审' : '含待人工确认',
        item.reviewed ? 'ok' : 'accent',
      ),
    );

    const grid = el('div', 'compare-grid');
    const editors = [];
    const hideDup = Boolean(state.filters.states.hideDuplicates);
    const hiddenPacks = [];

    for (const p of item.packs) {
      if (hideDup && p.visualDuplicateOf) {
        hiddenPacks.push(p);
        continue;
      }
      const card = el('div', p.visualDuplicateOf ? 'compare-card is-dup' : 'compare-card');
      const box = el('div', 'checker-box');
      box.append(await renderPortraitCanvas(p.media, { cropFace: false, maxW: 250, maxH: 290 }));
      makeZoomable(box, `${item.title} · ${p.packId} (${p.stateLabel || '常规'})`, () =>
        renderPortraitCanvas(p.media, { cropFace: false, maxW: 1400, maxH: 1400 }),
      );
      const head = el('div', 'queue-item-top');
      head.append(
        el('strong', null, p.packId),
        el('span', p.reviewStatus === 'verified' ? 'pill ok' : 'pill accent', p.stateLabel || '（无短签）'),
      );
      if (p.visualDuplicateOf) {
        head.append(el('span', 'pill dup', `冗余 → ${p.visualDuplicateOf}`));
      }
      const cardBtns = el('div', 'card-actions');
      const zoomB = el('button', 'btn btn-sm', '放大看图');
      zoomB.type = 'button';
      zoomB.addEventListener('click', () =>
        openLightbox(`${item.title} · ${p.packId}`, () =>
          renderPortraitCanvas(p.media, { cropFace: false, maxW: 1400, maxH: 1400 }),
        ),
      );
      const nameB = el('button', 'btn btn-sm', '去人名/归并');
      nameB.type = 'button';
      nameB.addEventListener('click', () => jumpToPack('names', p.packId));
      cardBtns.append(zoomB, nameB);
      if (p.hasFaceEmotions) {
        const faceB = el('button', 'btn btn-sm', '去微表情 →');
        faceB.type = 'button';
        faceB.addEventListener('click', () => jumpToPack('faces', p.packId));
        cardBtns.append(faceB);
      }
      card.append(
        head,
        el('span', 'muted', `频次 ${p.frequency} · 角色Role: ${p.packRole} · 章节: ${(p.chaptersReadable || []).slice(0, 2).join(' / ') || '-'}`),
        box,
        cardBtns,
      );

      // 若该包本身有 >=2 个 4D groupIndex，直接在卡片内展示状态与跳转入口
      if (p.groups && p.groups.length >= 2) {
        const det = el('details', 'inline-groups-details');
        const filled = p.groups.filter((g) => !g.isPlaceholder).length;
        const sum = el('summary', null, `同包 4D 多组（已标 ${filled}/${p.groups.length} 组）`);
        det.append(sum);
        for (const g of p.groups) {
          const line = el('div', 'face-tile-meta');
          line.append(
            el('span', null, `g${g.groupIndex}: ${g.shortLabel || '（空占位）'}`),
            el(
              'span',
              g.groupIndex === 0 ? 'pill' : g.willActivateAtGN ? 'pill ok' : 'pill warn',
              g.groupIndex === 0 ? '基准组' : g.willActivateAtGN ? `@g${g.groupIndex} 激活` : '占位未激活',
            ),
          );
          det.append(line);
        }
        const jumpBtn = el('button', 'btn', `编辑 ${p.packId} 的 4D 多组 →`);
        jumpBtn.type = 'button';
        jumpBtn.style.marginTop = '6px';
        jumpBtn.addEventListener('click', () => {
          state.filters.states.mode = 'groups';
          state.filters.states.q = p.packId;
          state.filters.states.offset = 0;
          renderFilterBar();
          loadCurrentList();
        });
        det.append(jumpBtn);
        card.append(det);
      }

      grid.append(card);

      const roleSel = selectInput(state.overview.enums.packRoles, p.packRole);
      const labelInp = textInput(p.stateLabel || '', '中文短标签：炉芯终曲·白纱黑冠态 / 战损 / 礼服');
      const block = el('div', 'evidence-box');
      const bHead = el('div', 'queue-item-top');
      bHead.append(
        el('strong', null, p.packId),
        el('span', p.reviewStatus === 'verified' ? 'pill ok' : 'pill', p.reviewStatus),
      );
      block.append(bHead, fieldBox('packRole', roleSel), fieldBox('stateLabel', labelInp));
      editorBody.append(block);
      editors.push({ packId: p.packId, roleSel, labelInp, visualDuplicateOf: p.visualDuplicateOf || null });
    }
    if (hiddenPacks.length > 0) {
      stageBody.append(
        el(
          'div',
          'evidence-box',
          `已折叠 ${hiddenPacks.length} 个视觉同图冗余包（${hiddenPacks.map((h) => `${h.packId} → ${h.visualDuplicateOf}`).join('，')}）；取消勾选「隐冗余」可查看。`,
        ),
      );
      for (const h of hiddenPacks) {
        editors.push({
          packId: h.packId,
          roleSel: { value: h.packRole },
          labelInp: { value: h.stateLabel || '常规' },
          visualDuplicateOf: h.visualDuplicateOf,
        });
      }
    }
    stageBody.append(grid);

    const saveFn = async () => {
      try {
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
        setStatus(`已保存 ${item.title} → character_states.json`, 'ok');
        await loadOverview();
        await loadCurrentList(true);
      } catch (err) {
        setStatus(`保存失败：${err.message}`, 'error');
      }
    };
    state.activeSaveFn = saveFn;
    const actions = el('div', 'actions-row');
    const saveBtn = el('button', 'btn btn-primary', '保存全部跨包形态 (Ctrl+S)');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', saveFn);
    actions.append(saveBtn);
    editorBody.append(actions);
    return;
  }

  // 同包 4D 多组视图（不再把 15 个空白框全摊开糊脸！）
  setStageActions([
    item.hasFaceEmotions
      ? { label: '去微表情 →', onClick: () => jumpToPack('faces', item.packId) }
      : null,
    { label: '去人名/归并 →', onClick: () => jumpToPack('names', item.packId) },
  ]);
  stageBody.append(
    renderEffectiveBanner(
      `${item.title} 同包 4D 多组（非基准组填真实 shortLabel 后主线自动激活 @gN）`,
      item.groups.map((g) => ({
        k: `g${g.groupIndex}`,
        v: g.shortLabel
          ? `${g.shortLabel}${g.willActivateAtGN ? ' (@g' + g.groupIndex + ' 激活)' : ''}`
          : '未填（占位）',
        cls: g.isPlaceholder ? 'is-warn' : '',
      })),
      `已填 ${item.filledCount}/${item.groups.length} 组`,
      item.emptyCount === 0 ? 'ok' : 'warn',
    ),
  );

  const grid = el('div', 'compare-grid');
  const editors = [];

  for (const g of item.groups) {
    const card = el('div', 'compare-card');
    const box = el('div', 'checker-box');
    box.append(await renderPortraitCanvas(g.media, { cropFace: false, maxW: 250, maxH: 290 }));
    makeZoomable(box, `${item.title} g${g.groupIndex} (${g.media?.sprite || '-'})`, () =>
      renderPortraitCanvas(g.media, { cropFace: false, maxW: 1400, maxH: 1400 }),
    );
    const head = el('div', 'queue-item-top');
    head.append(
      el('strong', null, `group ${g.groupIndex} (${g.spriteCount} 贴图)`),
      el(
        'span',
        g.groupIndex === 0 ? 'pill' : g.willActivateAtGN ? 'pill ok' : 'pill warn',
        g.groupIndex === 0 ? '基准组' : g.willActivateAtGN ? `@g${g.groupIndex} 激活` : '待补 shortLabel',
      ),
    );
    card.append(head, el('span', 'muted', `base: ${g.media?.sprite || '-'} · 点击图片可放大`), box);
    grid.append(card);

    const det = el('details', 'group-edit-details');
    // 已填项或 g0/g1 默认展开，其余空组折叠不刷屏
    if (!g.isPlaceholder || g.groupIndex <= 1) det.open = true;
    const sum = el('summary');
    sum.append(
      el('span', null, `g${g.groupIndex} · ${g.shortLabel || '待补 4D（点击展开）'}`),
      el('span', g.isPlaceholder ? 'pill warn' : 'pill ok', g.isPlaceholder ? '空' : '已标'),
    );
    det.append(sum);

    const body = el('div', 'group-edit-body');
    const shortInp = textInput(g.shortLabel || '', '≤10字区分短签（激活 @gN 关键）：如 光刃燃枪 / 披风持剑');
    const usageInp = textInput(g.sceneUsage || '', '≤20字适用场景：如 全盛战斗、破暗冲锋');
    const outfitInp = textInput(g.outfit || '', '服装/外观（留空将自动沿用 shortLabel）');
    const propInp = textInput(g.prop || '无', '手持道具，无则填 无');
    const poseInp = textInput(g.pose || '', '姿态（留空将自动填 正面立绘）');

    const presetRow = el('div', 'tag-cloud');
    for (const pr of GROUP_4D_PRESETS) {
      const chip = el('button', 'tag-chip', `+ ${pr.label}`);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        if (!shortInp.value.trim()) shortInp.value = pr.shortLabel;
        if (!usageInp.value.trim()) usageInp.value = pr.sceneUsage;
        if (!outfitInp.value.trim() && pr.outfit) outfitInp.value = pr.outfit;
        propInp.value = pr.prop;
        if (!poseInp.value.trim()) poseInp.value = pr.pose;
      });
      presetRow.append(chip);
    }

    const saveOneBtn = el('button', 'btn btn-ok', `仅保存 g${g.groupIndex}`);
    saveOneBtn.type = 'button';
    saveOneBtn.addEventListener('click', async () => {
      try {
        await apiPost('/api/states/override', {
          mode: 'groups',
          packId: item.packId,
          groups: [
            {
              groupIndex: g.groupIndex,
              outfit: outfitInp.value.trim(),
              prop: propInp.value.trim() || '无',
              pose: poseInp.value.trim(),
              sceneUsage: usageInp.value.trim(),
              shortLabel: shortInp.value.trim(),
            },
          ],
        });
        setStatus(`已保存 ${item.packId}|g${g.groupIndex} → character_states.json`, 'ok');
        await loadOverview();
        await loadCurrentList(true);
      } catch (err) {
        setStatus(`保存失败：${err.message}`, 'error');
      }
    });

    body.append(
      fieldBox('快捷模板（点击自动填）', presetRow),
      fieldBox('shortLabel（区分短签，激活 @gN）*', shortInp),
      fieldBox('sceneUsage（适用场景）*', usageInp),
      fieldBox('outfit（服装，留空自动用短签）', outfitInp),
      fieldBox('prop（道具）', propInp),
      fieldBox('pose（姿态，留空自动填正面立绘）', poseInp),
      saveOneBtn,
    );
    det.append(body);
    editorBody.append(det);
    editors.push({ groupIndex: g.groupIndex, outfitInp, propInp, poseInp, usageInp, shortInp });
  }
  stageBody.append(grid);
  if (item.chaptersReadable?.length) {
    stageBody.append(el('div', 'evidence-box', `出场章节：${item.chaptersReadable.join(' ｜ ')}`));
  }

  const saveAllFn = async () => {
    const filledPayload = editors
      .filter((e) => e.shortInp.value.trim() || e.usageInp.value.trim())
      .map((e) => ({
        groupIndex: e.groupIndex,
        outfit: e.outfitInp.value.trim(),
        prop: e.propInp.value.trim() || '无',
        pose: e.poseInp.value.trim(),
        sceneUsage: e.usageInp.value.trim(),
        shortLabel: e.shortInp.value.trim(),
      }));
    if (filledPayload.length === 0) {
      setStatus('请至少填写一个分组的 shortLabel 和 sceneUsage', 'warn');
      return;
    }
    try {
      await apiPost('/api/states/override', {
        mode: 'groups',
        packId: item.packId,
        groups: filledPayload,
      });
      setStatus(`已保存 ${item.packId}（${filledPayload.length} 组）→ character_states.json`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveAllFn;
  const actions = el('div', 'actions-row');
  const saveBtn = el('button', 'btn btn-primary', '保存所有已填分组 (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveAllFn);
  actions.append(saveBtn);
  editorBody.append(actions);
}

/* ==================== Tab 3: 表情工作台（整包矩阵 + 全身/面部切换 + 体态备注） ==================== */
async function renderFacePackItem(packItem, stageBody, editorBody) {
  const groups = packItem.groups || [];
  if (state.faceSelectedGroupIdx >= groups.length) state.faceSelectedGroupIdx = 0;
  const activeGroup = groups[state.faceSelectedGroupIdx] || groups[0];
  const groupItems = activeGroup?.items || [];
  if (state.faceSelectedItemIdx >= groupItems.length) state.faceSelectedItemIdx = 0;
  const activeDiff = groupItems[state.faceSelectedItemIdx] || null;

  byId('stage-title').textContent = `${packItem.charName} (${packItem.pack})${packItem.stateLabel ? ` · ${packItem.stateLabel}` : ''}`;
  byId('stage-meta').textContent = `频次 ${packItem.frequency} · ${packItem.groupCount} 组 / ${packItem.itemCount} 差分 · 已审 ${packItem.reviewedCount}/${packItem.itemCount}`;
  setStageActions([
    activeDiff
      ? {
          label: '放大当前选中图',
          onClick: () =>
            openLightbox(`${packItem.charName} · ${activeDiff.sprite}`, () =>
              renderComposedFullBodyCanvas(activeGroup.baseMedia, activeDiff.diffMedia, { maxW: 1400, maxH: 1400 }),
            ),
        }
      : null,
    { label: '去人名/归并 →', onClick: () => jumpToPack('names', packItem.pack) },
    packItem.groupCount >= 2
      ? { label: '去 4D 多组 →', onClick: () => jumpToPack('states', packItem.pack, { mode: 'groups' }) }
      : { label: '去多形态 →', onClick: () => jumpToPack('states', packItem.charName || packItem.pack, { mode: 'entities' }) },
  ]);

  // 顶部生效总览条
  const directorText = formatDirectorEmotionPreview(
    activeDiff?.coreEmotion,
    activeDiff?.faceOccluded,
    activeDiff?.bodyCondition,
    activeDiff?.bodyNote,
  );
  const activeHasBodyTag = Boolean(
    (activeDiff?.bodyNote || '').trim() ||
      (activeDiff?.bodyCondition && activeDiff.bodyCondition !== 'normal'),
  );
  stageBody.append(
    renderEffectiveBanner(
      activeDiff
        ? `当前选中差分：${activeDiff.sprite}（g${activeGroup.groupIndex}）`
        : `当前包：${packItem.pack}`,
      activeDiff
        ? [
            { k: '核心情绪', v: activeDiff.faceOccluded ? '遮面(null)' : activeDiff.coreEmotion },
            { k: '眼/嘴', v: `${activeDiff.eyes} / ${activeDiff.mouth}` },
            {
              k: '全身视觉体态',
              v:
                (activeDiff.bodyNote || '').trim() ||
                (activeDiff.bodyCondition && activeDiff.bodyCondition !== 'normal'
                  ? BODY_CONDITION_FALLBACK[activeDiff.bodyCondition] || activeDiff.bodyCondition
                  : '常规体态（留空）'),
              cls: activeHasBodyTag ? 'is-danger' : '',
            },
            { k: '导演看到', v: directorText, cls: directorText.includes('(') ? 'is-warn' : '' },
            activeDiff.bodyDiff
              ? {
                  k: '像素初筛',
                  v: `${activeDiff.bodyDiff.bodyDiffPct !== null ? `身体变化 ${activeDiff.bodyDiff.bodyDiffPct}%` : ''}${activeDiff.bodyDiff.bodyDarkShift !== null ? ` 亮度${activeDiff.bodyDiff.bodyDarkShift > 0 ? '+' : ''}${activeDiff.bodyDiff.bodyDarkShift}` : ''}${activeDiff.bodyDiff.textKeywords?.length ? ` 词:${activeDiff.bodyDiff.textKeywords.join('/')}` : ''}`,
                  cls: activeDiff.bodyDiff.tier === 'high' ? 'is-danger' : 'is-warn',
                }
              : null,
          ]
        : [],
      activeDiff?.overridden ? '人工覆写 verified' : activeDiff?.reviewed ? '已确认' : 'AI 初标 auto',
      activeDiff?.reviewed ? 'ok' : 'accent',
    ),
  );

  // 工具栏：group 切换 + 视图切换（完整全身 / 面部紧裁 / 双图并排）+ 整组确认
  const toolbar = el('div', 'stage-toolbar');
  const gSeg = el('div', 'seg-group');
  groups.forEach((g, idx) => {
    const sl = g.state?.shortLabel ? ` · ${g.state.shortLabel}` : '';
    const b = el('button', `seg-btn${idx === state.faceSelectedGroupIdx ? ' active' : ''}`, `g${g.groupIndex}${sl} (${g.items.length})`);
    b.type = 'button';
    b.addEventListener('click', () => {
      state.faceSelectedGroupIdx = idx;
      state.faceSelectedItemIdx = 0;
      renderSelectedItem();
    });
    gSeg.append(b);
  });

  const vSeg = el('div', 'seg-group');
  for (const [mode, label] of [
    ['full', '完整全身'],
    ['crop', '面部紧裁'],
    ['dual', '全身+面部双图'],
  ]) {
    const b = el('button', `seg-btn${state.faceViewMode === mode ? ' active' : ''}`, label);
    b.type = 'button';
    b.addEventListener('click', () => {
      state.faceViewMode = mode;
      renderSelectedItem();
    });
    vSeg.append(b);
  }

  const verifiableItems = groupItems.filter((it) => !it.isOmittedBase);
  const batchVerBtn = el('button', 'btn btn-ok', `确认本组全部已入表项 verified (${verifiableItems.length})`);
  batchVerBtn.type = 'button';
  batchVerBtn.addEventListener('click', async () => {
    try {
      await apiPost('/api/faces/verify-group', { ids: verifiableItems.map((it) => it.id) });
      setStatus(`已批量确认 ${packItem.pack} g${activeGroup.groupIndex}（${verifiableItems.length} 条）`, 'ok');
      await loadOverview();
      await loadCurrentList(true, true);
    } catch (err) {
      setStatus(`批量确认失败：${err.message}`, 'error');
    }
  });

  toolbar.append(gSeg, vSeg, batchVerBtn);
  stageBody.append(toolbar);

  // 若选中了差分且处于 dual 模式，顶部展示选中差分的「完整全身 + 面部放大 + BASE 全身」三联高清预览
  if (activeDiff && state.faceViewMode === 'dual') {
    const dual = el('div', 'face-dual-preview');
    const c1 = el('div', 'visual-card');
    const b1 = el('div', 'checker-box');
    b1.append(await renderComposedFullBodyCanvas(activeGroup.baseMedia, activeDiff.diffMedia, { maxW: 320, maxH: 292 }));
    makeZoomable(b1, `目标全身：${activeDiff.sprite}`, () =>
      renderComposedFullBodyCanvas(activeGroup.baseMedia, activeDiff.diffMedia, { maxW: 1400, maxH: 1400 }),
    );
    c1.append(el('span', 'muted', `目标全身：${activeDiff.sprite} · 点击放大`), b1);

    const c2 = el('div', 'visual-card');
    const b2 = el('div', 'checker-box');
    b2.append(await renderPortraitCanvas(activeDiff.diffMedia, { cropFace: true, maxW: 260, maxH: 292 }));
    makeZoomable(b2, `目标面部：${activeDiff.sprite}`, () =>
      renderPortraitCanvas(activeDiff.diffMedia, { cropFace: true, maxW: 900, maxH: 900 }),
    );
    c2.append(el('span', 'muted', '目标面部放大 · 点击放大'), b2);

    const c3 = el('div', 'visual-card');
    const b3 = el('div', 'checker-box');
    b3.append(await renderPortraitCanvas(activeGroup.baseMedia, { cropFace: false, maxW: 260, maxH: 292 }));
    makeZoomable(b3, `BASE：${activeGroup.baseMedia?.sprite || '-'}`, () =>
      renderPortraitCanvas(activeGroup.baseMedia, { cropFace: false, maxW: 1400, maxH: 1400 }),
    );
    c3.append(el('span', 'muted', `本组 BASE (${activeGroup.baseMedia?.sprite || '-'}) · 点击放大`), b3);

    dual.append(c1, c2, c3);
    stageBody.append(dual);
  }

  // 全包矩阵墙：现代拼脸包显示只读 BASE 底图参照卡；早期整身替换包的 BASE 已前置为可点选卡片，不重复展示死格
  const matrix = el('div', 'face-pack-grid');
  const tileCrop = state.faceViewMode === 'crop';
  const baseAlreadyEditable = groupItems.some((it) => it.isWholeBodyBase);

  if (!baseAlreadyEditable) {
    const baseTile = el('div', 'face-tile is-base');
    const baseTop = el('div', 'face-tile-meta');
    baseTop.append(el('strong', null, 'BASE 底图'), el('span', 'pill', activeGroup.baseMedia?.sprite || '-'));
    const baseBox = el('div', 'checker-box');
    baseBox.append(await renderPortraitCanvas(activeGroup.baseMedia, { cropFace: tileCrop, maxW: 185, maxH: 188 }));
    makeZoomable(baseBox, `BASE 底图 (${activeGroup.baseMedia?.sprite || '-'})`, () =>
      renderPortraitCanvas(activeGroup.baseMedia, { cropFace: false, maxW: 1400, maxH: 1400 }),
    );
    baseTile.append(baseTop, baseBox, el('div', 'face-tile-meta', '拼脸包身体底图 · 点击放大'));
    matrix.append(baseTile);
  }

  // 全部差分卡（含早期整身包可点选 BASE 卡；纯 bodyNote 与 bodyCondition 均一致亮标；双击卡片灯箱高清放大）
  for (let i = 0; i < groupItems.length; i += 1) {
    const it = groupItems[i];
    const hasBodyTag = Boolean((it.bodyNote || '').trim() || (it.bodyCondition && it.bodyCondition !== 'normal'));
    const hasFlag = Boolean(it.bodyDiff?.tier === 'high' || hasBodyTag);
    const tile = el(
      'button',
      `face-tile${i === state.faceSelectedItemIdx ? ' active' : ''}${hasFlag ? ' has-body-flag' : ''}`,
    );
    tile.type = 'button';

    const top = el('div', 'face-tile-meta');
    const emTxt = it.isOmittedBase ? '待补录' : it.faceOccluded ? '遮面' : it.coreEmotion || '-';
    const titleLabel = it.isWholeBodyBase ? `BASE · ${it.sprite}` : it.sprite;
    top.append(
      el('strong', null, titleLabel),
      el('span', it.isOmittedBase ? 'pill warn' : it.reviewed ? 'pill ok' : 'pill accent', emTxt),
    );

    const box = el('div', 'checker-box');
    if (tileCrop) {
      box.append(await renderPortraitCanvas(it.diffMedia, { cropFace: true, maxW: 185, maxH: 188 }));
    } else {
      box.append(await renderComposedFullBodyCanvas(activeGroup.baseMedia, it.diffMedia, { maxW: 185, maxH: 188 }));
    }

    const foot = el('div', 'face-tile-meta');
    const leftTxt = `${it.eyes}/${it.mouth}`;
    let rightPill = null;
    if (hasBodyTag) {
      rightPill = el(
        'span',
        'pill danger',
        (it.bodyNote || '').trim() || BODY_CONDITION_FALLBACK[it.bodyCondition] || it.bodyCondition,
      );
    } else if (it.bodyDiff?.bodyDiffPct !== null && it.bodyDiff?.bodyDiffPct !== undefined) {
      rightPill = el('span', it.bodyDiff.tier === 'high' ? 'pill danger' : 'pill warn', `体变${it.bodyDiff.bodyDiffPct}%`);
    } else if (it.bodyDiff?.textKeywords?.length) {
      rightPill = el('span', 'pill warn', `词:${it.bodyDiff.textKeywords[0]}`);
    } else {
      rightPill = el('span', 'muted', Number(it.confidence).toFixed(2));
    }
    foot.append(el('span', 'muted', leftTxt), rightPill);

    tile.append(top, box, foot);
    tile.title = '单击选中编辑；双击高清放大查看全身细节';
    tile.addEventListener('click', () => {
      state.faceSelectedItemIdx = i;
      renderSelectedItem();
    });
    tile.addEventListener('dblclick', (e) => {
      e.preventDefault();
      openLightbox(`${packItem.charName} · ${it.sprite}`, () =>
        renderComposedFullBodyCanvas(activeGroup.baseMedia, it.diffMedia, { maxW: 1400, maxH: 1400 }),
      );
    });
    matrix.append(tile);
  }
  stageBody.append(matrix);

  // 键盘左右切格
  state.activeFaceStepFn = (delta) => {
    if (!groupItems.length) return;
    const next = Math.max(0, Math.min(groupItems.length - 1, state.faceSelectedItemIdx + delta));
    if (next !== state.faceSelectedItemIdx) {
      state.faceSelectedItemIdx = next;
      renderSelectedItem();
    }
  };

  if (!activeDiff) {
    editorBody.append(el('p', 'empty', '本组暂无差分条目。'));
    return;
  }

  // 右侧编辑器（对齐主线 fad2f51：bodyNote 为唯一主生效字段，bodyCondition 降格为可选折叠兜底 5 分类）
  let selectedEmotion = activeDiff.coreEmotion || '平静';
  let occluded = Boolean(activeDiff.faceOccluded);
  let selectedBodyCond = activeDiff.bodyCondition || 'normal';

  const directorPreview = el('div', 'director-preview-box');
  const bodyNoteInp = textInput(
    activeDiff.bodyNote || '',
    '留空=常规体态；填任意简短描述即生效（如 背武器箱 / 持电锯 / 焦黑血衣濒死 / 暗影遮面）',
  );

  function syncDirectorPreview() {
    directorPreview.textContent = `导演通告单透出预览：${formatDirectorEmotionPreview(
      selectedEmotion,
      occluded,
      selectedBodyCond,
      bodyNoteInp.value.trim(),
    )}`;
  }

  const bodyNoteBox = el('div', 'body-note-primary');
  const notePresets = el('div', 'tag-cloud');
  for (const preset of BODY_NOTE_PRESETS) {
    const chip = el('button', 'tag-chip', preset);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      bodyNoteInp.value = preset;
      syncDirectorPreview();
    });
    notePresets.append(chip);
  }
  const clearNoteBtn = el('button', 'tag-chip', '清空（恢复常规）');
  clearNoteBtn.type = 'button';
  clearNoteBtn.addEventListener('click', () => {
    bodyNoteInp.value = '';
    selectedBodyCond = 'normal';
    for (const [k, btn] of bodyCondBtns) btn.classList.toggle('active', k === 'normal');
    syncDirectorPreview();
  });
  notePresets.append(clearNoteBtn);
  bodyNoteBox.append(
    fieldBox('全身视觉体态 bodyNote（主生效字段 · 留空=常规，填词即透出括号）', bodyNoteInp),
    notePresets,
  );

  // 可选兜底分类（仅 5 精简分类，折叠在下方；仅未填 bodyNote 且已有非 normal 分类时自动展开）
  const condLabels = state.overview.enums.bodyConditionLabels || {};
  const primaryConds = state.overview.enums.bodyConditionPrimary || [
    'normal',
    'injured',
    'armed_or_prop',
    'silhouette',
    'special_form',
  ];
  const condFallbackDet = el('details', 'cond-fallback');
  if (selectedBodyCond && selectedBodyCond !== 'normal' && !(activeDiff.bodyNote || '').trim()) {
    condFallbackDet.open = true;
  }
  condFallbackDet.append(
    el(
      'summary',
      null,
      `可选兜底分类 bodyCondition（仅上方文字留空时生效 · 当前：${condLabels[selectedBodyCond] || selectedBodyCond}）`,
    ),
  );
  const bodyCondGrid = el('div', 'body-cond-grid');
  const bodyCondBtns = new Map();
  for (const cond of primaryConds) {
    const b = el('button', 'body-cond-btn', condLabels[cond] || cond);
    b.type = 'button';
    b.dataset.cond = cond;
    if (cond === selectedBodyCond) b.classList.add('active');
    b.addEventListener('click', () => {
      selectedBodyCond = cond;
      for (const [k, btn] of bodyCondBtns) btn.classList.toggle('active', k === cond);
      syncDirectorPreview();
    });
    bodyCondBtns.set(cond, b);
    bodyCondGrid.append(b);
  }
  condFallbackDet.append(bodyCondGrid);

  const occChk = checkbox('面部全遮挡（faceOccluded=true，coreEmotion=null）', occluded, (v) => {
    occluded = v;
    emGrid.style.opacity = occluded ? '0.4' : '1';
    syncDirectorPreview();
  });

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
      syncDirectorPreview();
    });
    emBtns.set(em, b);
    emGrid.append(b);
  }
  if (occluded) emGrid.style.opacity = '0.4';

  bodyNoteInp.addEventListener('input', syncDirectorPreview);
  syncDirectorPreview();

  const eyesSel = selectInput(state.overview.enums.eyes, activeDiff.eyes || 'open');
  const mouthSel = selectInput(state.overview.enums.mouth, activeDiff.mouth || 'closed');
  const nuanceInp = textInput((activeDiff.nuanceTags || []).join(', '), '2-4 个情绪/神态微调词');
  const usageInp = textInput((activeDiff.usageContexts || []).join(' ; '), '1-2 条可复用 RP 情景');
  const cueArea = textArea(activeDiff.visualCue || '', 3, '仅描述客观视觉变化');

  const rowEM = el('div', 'filter-row');
  rowEM.append(fieldBox('eyes', eyesSel), fieldBox('mouth', mouthSel));

  editorBody.append(
    el('strong', null, `正在编辑：${activeDiff.sprite}（g${activeGroup.groupIndex}）`),
    directorPreview,
    bodyNoteBox,
    condFallbackDet,
    occChk,
    fieldBox('核心情绪（13 锁死词）', emGrid),
    rowEM,
    fieldBox('nuanceTags（2-4 个，逗号分隔）', nuanceInp),
    fieldBox('usageContexts（1-2 条，分号分隔）', usageInp),
    fieldBox('visualCue（视觉物理变化）', cueArea),
  );

  const saveFn = async () => {
    try {
      await apiPost('/api/faces/override', {
        id: activeDiff.id,
        coreEmotion: occluded ? null : selectedEmotion,
        faceOccluded: occluded,
        eyes: eyesSel.value,
        mouth: mouthSel.value,
        bodyCondition: selectedBodyCond,
        bodyNote: bodyNoteInp.value.trim(),
        nuanceTags: nuanceInp.value,
        usageContexts: usageInp.value.split(/[;；\n]+/).map((s) => s.trim()).filter(Boolean),
        visualCue: cueArea.value.trim(),
        confidence: 0.95,
      });
      setStatus(`已保存 ${activeDiff.id} → face_emotions.override.json (verified)`, 'ok');
      await loadOverview();
      await loadCurrentList(true, true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  state.activeSaveFn = saveFn;
  state.activeQuickVerifyFn = saveFn;

  const actions = el('div', 'actions-row');
  const verifyBtn = el('button', 'btn btn-ok', '确认并保存 (V)');
  verifyBtn.type = 'button';
  verifyBtn.addEventListener('click', saveFn);
  const saveBtn = el('button', 'btn btn-primary', '保存覆盖 (Ctrl+S)');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(verifyBtn, saveBtn);
  editorBody.append(actions);
}

function formatDirectorEmotionPreview(coreEmotion, occluded, bodyCondition, bodyNote) {
  if (occluded || !coreEmotion) return '遮面（不进常规 13 情绪映射）';
  const note = (bodyNote || '').trim();
  const cond = bodyCondition && bodyCondition !== 'normal' ? bodyCondition : '';
  if (note) return `${coreEmotion}(${note})`;
  if (cond) return `${coreEmotion}(${BODY_CONDITION_FALLBACK[cond] || cond})`;
  return coreEmotion;
}

/* ==================== Tab 4-8: 通用NPC / BG / CG / BGM / SFX 独立专属工作区 ==================== */
async function renderMediaItem(item, stageBody, editorBody) {
  const domain = item.domain;
  const sem = item.semantic || {};
  byId('stage-title').textContent = `[${domain.toUpperCase()}] ${item.id}`;
  byId('stage-meta').textContent = `频次 ${item.frequency} · ${item.availability || '-'}${item.spriteCount ? ` · ${item.spriteCount} 张贴图` : ''}`;

  // 顶部生效标签总览条（每个域精准显示自己的真实字段）
  const effChips = [];
  if (domain === 'generic_npc') {
    effChips.push(
      { k: '地域', v: sem.region },
      { k: '职业role', v: sem.role },
      { k: '性别/年龄', v: `${sem.gender || '-'} / ${sem.ageGroup || '-'}` },
      { k: '外观短描', v: sem.visualBrief },
    );
  } else if (domain === 'bg') {
    effChips.push(
      { k: '标签', v: sem.label },
      { k: '地域', v: sem.region },
      { k: '室内外', v: sem.setting || (sem.indoor === true ? 'indoor' : sem.indoor === false ? 'outdoor' : '') },
      { k: '时段', v: sem.timeOfDay },
      { k: '关键词', v: (sem.keywords || []).join(', ') },
    );
  } else if (domain === 'cg') {
    effChips.push(
      { k: '状态', v: '本轮暂停（待冻结专属 §19 CG Schema，当前只读预览）', cls: 'is-warn' },
      { k: '资源可用性', v: item.availability || '-' },
      { k: '出场频次', v: String(item.frequency ?? 0) },
    );
  } else if (domain === 'bgm') {
    effChips.push(
      { k: '官译曲名', v: sem.titleZh || item.displayName || '（无）' },
      { k: '活动', v: sem.activity || '（通用）' },
      { k: '地域', v: sem.region || '（通用）' },
      { k: '强度', v: sem.intensity },
      { k: '情绪', v: (sem.moods || sem.mood || []).join(', ') },
    );
  } else if (domain === 'sfx') {
    effChips.push(
      { k: '中文名', v: sem.nameZh },
      { k: '分类', v: sem.category },
      { k: '强度', v: sem.intensity },
      { k: '可循环', v: sem.isLoopable ? '是 (loop)' : '否 (once)' },
      { k: '场景', v: (sem.scenes || []).join(', ') },
    );
  }
  stageBody.append(
    renderEffectiveBanner(
      '当前生效语义标签',
      effChips,
      item.reviewed ? 'verified' : item.tagged ? '已初标' : '未标',
      item.reviewed ? 'ok' : item.tagged ? 'accent' : 'warn',
    ),
  );

  // 主舞台预览
  if (domain === 'generic_npc') {
    setStageActions([
      item.spriteCount >= 2
        ? {
            label: `为这 ${item.spriteCount} 张差分打表情 →`,
            cls: 'btn-ok',
            onClick: () => jumpToPack('faces', item.id, { scope: 'generic_multi' }),
          }
        : null,
      { label: '疑似具名？去人名页晋升 →', cls: 'btn-primary', onClick: () => jumpToPack('names', item.id) },
    ]);
    let currentMedia = item.media;
    const mainTitle = el('div', 'muted', `当前预览：${currentMedia?.sprite || item.id}（点击大图高清放大，点击下方任意差分切换）`);
    const mainBox = el('div', 'checker-box');
    const renderMainGnpc = async (mediaObj) => {
      currentMedia = mediaObj;
      mainTitle.textContent = `当前预览：${mediaObj?.sprite || item.id}（点击大图高清放大，点击下方任意差分切换）`;
      mainBox.replaceChildren(
        await renderComposedFullBodyCanvas(item.media, mediaObj, { maxW: 420, maxH: 460 }),
      );
    };
    await renderMainGnpc(item.media);
    makeZoomable(mainBox, `${item.id} 高清预览`, () =>
      renderComposedFullBodyCanvas(item.media, currentMedia, { maxW: 1400, maxH: 1400 }),
    );
    stageBody.append(mainTitle, mainBox);
    if ((item.allSpritesMedia || []).length > 1) {
      stageBody.append(
        el(
          'div',
          'muted',
          `本包共有 ${item.spriteCount} 张差分贴图（展示前 ${item.allSpritesMedia.length} 张；单击切换上方大图，双击高清放大）：`,
        ),
      );
      const strip = el('div', 'gnpc-strip');
      const thumbBtns = [];
      for (let si = 0; si < item.allSpritesMedia.length; si += 1) {
        const sm = item.allSpritesMedia[si];
        const tb = el('button', `gnpc-thumb${si === 0 ? ' active' : ''}`);
        tb.type = 'button';
        const c = el('div', 'checker-box');
        c.append(await renderPortraitCanvas(sm, { cropFace: false, maxW: 120, maxH: 132 }));
        tb.append(c, el('span', 'gnpc-thumb-name', sm.sprite || `#${si + 1}`));
        tb.addEventListener('click', () => {
          thumbBtns.forEach((x, idx) => x.classList.toggle('active', idx === si));
          renderMainGnpc(sm);
        });
        tb.addEventListener('dblclick', (e) => {
          e.preventDefault();
          openLightbox(`${item.id} · ${sm.sprite || `#${si + 1}`}`, () =>
            renderComposedFullBodyCanvas(item.media, sm, { maxW: 1400, maxH: 1400 }),
          );
        });
        thumbBtns.push(tb);
        strip.append(tb);
      }
      stageBody.append(strip);
    }
  } else if (domain === 'bg' || domain === 'cg') {
    if (item.mediaUrl) {
      const img = el('img', 'media-preview-img');
      img.src = item.mediaUrl;
      img.alt = item.id;
      makeZoomable(img, `[${domain.toUpperCase()}] ${item.id}`, async () => {
        const hi = el('img');
        hi.src = item.mediaUrl;
        hi.alt = item.id;
        return hi;
      });
      stageBody.append(el('div', 'muted', '点击图片可高清放大检视'), img);
    } else {
      stageBody.append(el('p', 'empty', '本地与线上均无预览图。'));
    }
  } else {
    const card = el('div', 'audio-card');
    card.append(el('strong', null, sem.titleZh || sem.nameZh || item.displayName || item.id));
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
  ev.append(el('div', 'muted', `出场章节：${(item.chaptersReadable || item.chaptersSample || []).join(' ｜ ') || '无'}`));
  if (item.nearbyCharacters?.length) {
    ev.append(el('div', 'muted', `近邻角色：${item.nearbyCharacters.join(', ')}`));
  }
  if (item.observedSpeakers?.length) {
    ev.append(el('div', 'muted', `高频说话人：${item.observedSpeakers.map((s) => `${s.name}(${s.count})`).join(' / ')}`));
  }
  stageBody.append(ev);

  // 各域独立专属表单（100% 对齐真实 Schema，零空白错位！）
  const regionCloud = (targetInp) => {
    const cloud = el('div', 'tag-cloud');
    for (const r of REGION_PRESETS) {
      const chip = el('button', 'tag-chip', r);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        targetInp.value = r;
      });
      cloud.append(chip);
    }
    return cloud;
  };

  if (domain === 'generic_npc') {
    const regionInp = textInput(sem.region || '', '泰拉地域（如 维多利亚 / 通用）');
    const roleSel = selectInput(state.overview.enums.genericNpcRoles || [], sem.role || '平民');
    const genderSel = selectInput(state.overview.enums.genericNpcGenders || ['male', 'female', 'unknown'], sem.gender || 'unknown');
    const ageSel = selectInput(state.overview.enums.genericNpcAgeGroups || ['child', 'youth', 'adult', 'elder', 'unknown'], sem.ageGroup || 'adult');
    const briefInp = textInput(sem.visualBrief || '', '15-30 字中文核心外观锚点');
    const kwInp = textInput((sem.keywords || []).join(', '), '逗号分隔检索关键词');
    const r2 = el('div', 'filter-row');
    r2.append(fieldBox('职业 role *', roleSel), fieldBox('性别', genderSel), fieldBox('年龄段', ageSel));

    const promoteBtn = el('button', 'btn', '疑似具名角色？切到「1. 人名」页晋升 →');
    promoteBtn.type = 'button';
    promoteBtn.addEventListener('click', () => jumpToPack('names', item.id));

    const tagDiffBtn =
      item.spriteCount >= 2
        ? el('button', 'btn btn-ok', `不晋升，直接为这 ${item.spriteCount} 张差分打表情 →`)
        : null;
    if (tagDiffBtn) {
      tagDiffBtn.type = 'button';
      tagDiffBtn.addEventListener('click', () => jumpToPack('faces', item.id, { scope: 'generic_multi' }));
    }

    editorBody.append(
      fieldBox('地域 region *', regionInp),
      fieldBox('快捷地域', regionCloud(regionInp)),
      r2,
      fieldBox('外观短描 visualBrief *', briefInp),
      fieldBox('检索关键词 keywords', kwInp),
      ...(tagDiffBtn ? [tagDiffBtn] : []),
      promoteBtn,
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
    attachSaveButton(editorBody, saveFn, '保存通用 NPC 语义 (Ctrl+S)');
    return;
  }

  if (domain === 'bgm') {
    const titleInp = textInput(sem.titleZh || item.displayName || '', '官译曲名（可空）');
    const actInp = textInput(sem.activity || '', '所属活动/章节名（可空）');
    const regionInp = textInput(sem.region || '', '地域（如 维多利亚 / 通用）');
    const intensitySel = selectInput(['', ...(state.overview.enums.bgmIntensities || ['calm', 'mid', 'intense'])], sem.intensity || '');
    const moodsInp = textInput((sem.moods || sem.mood || []).join(', '), '逗号分隔氛围词');
    const scenesInp = textInput((sem.scenes || []).join(', '), '逗号分隔适用场景');
    const kwInp = textInput((sem.keywords || []).join(', '), '逗号分隔乐器/风格关键词');
    const summaryArea = textArea(sem.summary || '', 3, '听感与适用/忌用于说明');
    const contrastInp = textInput(sem.contrastUse || '', '可选：反差配乐建议');

    const r2 = el('div', 'filter-row');
    r2.append(fieldBox('强度 intensity (calm/mid/intense)', intensitySel), fieldBox('地域 region', regionInp));
    editorBody.append(
      fieldBox('官译曲名 titleZh', titleInp),
      fieldBox('所属活动 activity', actInp),
      r2,
      fieldBox('快捷地域', regionCloud(regionInp)),
      fieldBox('情绪 moods（逗号分隔）', moodsInp),
      fieldBox('适用场景 scenes（逗号分隔）', scenesInp),
      fieldBox('检索关键词 keywords', kwInp),
      fieldBox('完整听感与忌用于 summary', summaryArea),
      fieldBox('反差用法 contrastUse（可选）', contrastInp),
    );
    const saveFn = async () => {
      try {
        await apiPost('/api/media/override', {
          domain: 'bgm',
          id: item.id,
          titleZh: titleInp.value.trim(),
          activity: actInp.value.trim(),
          region: regionInp.value.trim(),
          intensity: intensitySel.value,
          moods: moodsInp.value,
          scenes: scenesInp.value,
          keywords: kwInp.value,
          summary: summaryArea.value.trim(),
          contrastUse: contrastInp.value.trim(),
        });
        setStatus(`已保存 ${item.id} → bgm_semantics.override.json`, 'ok');
        await loadOverview();
        await loadCurrentList(true);
      } catch (err) {
        setStatus(`保存失败：${err.message}`, 'error');
      }
    };
    attachSaveButton(editorBody, saveFn, '保存 BGM 语义 (Ctrl+S)');
    return;
  }

  if (domain === 'sfx') {
    const nameInp = textInput(sem.nameZh || '', '简洁中文音效名（如 暴雨雷鸣）*');
    const catSel = selectInput(['', ...(state.overview.enums.sfxCategories || [])], sem.category || '');
    const intensitySel = selectInput(['', ...(state.overview.enums.sfxIntensities || ['calm', 'mid', 'intense'])], sem.intensity || '');
    let isLoop = Boolean(sem.isLoopable);
    const loopChk = checkbox('允许循环播放 (isLoopable=true)', isLoop, (v) => {
      isLoop = v;
    });
    const scenesInp = textInput((sem.scenes || []).join(', '), '逗号分隔适用情景');
    const kwInp = textInput((sem.keywords || []).join(', '), '逗号分隔检索关键词');
    const r2 = el('div', 'filter-row');
    r2.append(fieldBox('分类 category', catSel), fieldBox('强度 intensity', intensitySel));

    editorBody.append(
      fieldBox('中文音效名 nameZh *', nameInp),
      r2,
      loopChk,
      fieldBox('适用情景 scenes（逗号分隔）', scenesInp),
      fieldBox('检索关键词 keywords', kwInp),
    );
    const saveFn = async () => {
      try {
        await apiPost('/api/media/override', {
          domain: 'sfx',
          id: item.id,
          nameZh: nameInp.value.trim(),
          category: catSel.value,
          intensity: intensitySel.value,
          isLoopable: isLoop,
          scenes: scenesInp.value,
          keywords: kwInp.value,
        });
        setStatus(`已保存 ${item.id} → sfx_semantics.override.json`, 'ok');
        await loadOverview();
        await loadCurrentList(true);
      } catch (err) {
        setStatus(`保存失败：${err.message}`, 'error');
      }
    };
    attachSaveButton(editorBody, saveFn, '保存 SFX 语义 (Ctrl+S)');
    return;
  }

  // CG 本轮暂停：明确只读待定稿，禁止挪用背景表单写表
  if (domain === 'cg') {
    const box = el(
      'div',
      'readonly-notice',
      'CG 语义表（cg_semantics.json）本轮暂停、Schema 待单独冻结；为避免套用背景（BG）字段造成错表，本页当前保持只读浏览。\n\n• 点击左侧大图可高清放大检视；\n• 底部可查看出场章节与近邻角色。',
    );
    box.style.whiteSpace = 'pre-line';
    editorBody.append(box);
    return;
  }

  // BG 专属表单
  const labelInp = textInput(sem.label || '', '简洁中文短标签（如 龙门·贫民窟街道·夜）');
  const regionInp = textInput(sem.region || '', '泰拉地域（如 罗德岛 / 通用）');
  const settingSel = selectInput(
    ['', ...state.overview.enums.settings],
    sem.setting || (sem.indoor === true ? 'indoor' : sem.indoor === false ? 'outdoor' : ''),
  );
  const todSel = selectInput(['', ...state.overview.enums.timeOfDay], sem.timeOfDay || '');
  const kwInp = textInput((sem.keywords || []).join(', '), '逗号分隔检索关键词');
  const usageArea = textArea(sem.sceneUsage || sem.summary || '', 3, '适用情景摘要');

  const r2 = el('div', 'filter-row');
  r2.append(fieldBox('室内/室外 setting', settingSel), fieldBox('时段 timeOfDay', todSel));
  editorBody.append(
    fieldBox(domain === 'bg' ? '中文短标签 label *' : '中文标签 label', labelInp),
    fieldBox('地域 region', regionInp),
    fieldBox('快捷地域', regionCloud(regionInp)),
    r2,
    fieldBox('检索关键词 keywords', kwInp),
    fieldBox('场景摘要 summary', usageArea),
  );
  const saveFn = async () => {
    try {
      await apiPost('/api/media/override', {
        domain,
        id: item.id,
        label: labelInp.value.trim(),
        region: regionInp.value.trim(),
        setting: settingSel.value,
        timeOfDay: todSel.value,
        keywords: kwInp.value,
        summary: usageArea.value.trim(),
        sceneUsage: usageArea.value.trim(),
      });
      setStatus(`已保存 ${item.id} → ${domain}_semantics.override.json`, 'ok');
      await loadOverview();
      await loadCurrentList(true);
    } catch (err) {
      setStatus(`保存失败：${err.message}`, 'error');
    }
  };
  attachSaveButton(editorBody, saveFn, `保存 ${domain.toUpperCase()} 语义 (Ctrl+S)`);
}

function attachSaveButton(editorBody, saveFn, text) {
  state.activeSaveFn = saveFn;
  const actions = el('div', 'actions-row');
  const saveBtn = el('button', 'btn btn-primary', text);
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', saveFn);
  actions.append(saveBtn);
  editorBody.append(actions);
}

/* ==================== 表单组件与导航 ==================== */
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
  state.faceSelectedGroupIdx = 0;
  state.faceSelectedItemIdx = 0;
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
    state.faceSelectedGroupIdx = 0;
    state.faceSelectedItemIdx = 0;
    renderQueue();
    renderSelectedItem();
  }
}

function initSidebarResizer() {
  const resizer = byId('sidebar-resizer');
  if (!resizer) return;
  try {
    const saved = Number(localStorage.getItem('ark_cal_sidebar_w'));
    if (saved >= 260 && saved <= 580) {
      document.documentElement.style.setProperty('--sidebar-w', `${saved}px`);
    }
  } catch {}
  let dragging = false;
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    resizer.classList.add('dragging');
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const w = Math.max(260, Math.min(580, Math.round(e.clientX)));
    document.documentElement.style.setProperty('--sidebar-w', `${w}px`);
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
    try {
      const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'), 10);
      if (cur >= 260 && cur <= 580) localStorage.setItem('ark_cal_sidebar_w', String(cur));
    } catch {}
  });
}

function bindGlobalEvents() {
  initSidebarResizer();

  const toggleTodo = byId('btn-toggle-todo');
  const todoBar = byId('todo-bar');
  if (toggleTodo && todoBar) {
    toggleTodo.addEventListener('click', () => todoBar.classList.toggle('hidden'));
  }

  const lbClose = byId('lightbox-close');
  const lbModal = byId('lightbox');
  const lbVp = byId('lightbox-viewport');
  if (lbClose) lbClose.addEventListener('click', closeLightbox);
  if (lbVp) {
    lbVp.addEventListener('click', (e) => {
      if (e.target === lbVp) closeLightbox();
    });
  }
  for (const zbtn of document.querySelectorAll('#lightbox [data-zoom]')) {
    zbtn.addEventListener('click', () => {
      _lightboxZoom = zbtn.dataset.zoom;
      applyLightboxZoom();
    });
  }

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
    if (e.key === 'Escape' && lbModal && !lbModal.classList.contains('hidden')) {
      e.preventDefault();
      closeLightbox();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      if (state.activeSaveFn) {
        e.preventDefault();
        state.activeSaveFn();
      }
      return;
    }
    if (e.altKey && ['1', '2', '3', '4', '5', '6', '7', '8'].includes(e.key)) {
      e.preventDefault();
      const target = TABS[Number(e.key) - 1];
      if (target) switchTab(target);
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
    } else if (e.key === 'ArrowRight' && state.activeFaceStepFn) {
      e.preventDefault();
      state.activeFaceStepFn(1);
    } else if (e.key === 'ArrowLeft' && state.activeFaceStepFn) {
      e.preventDefault();
      state.activeFaceStepFn(-1);
    } else if (e.key.toLowerCase() === 'v' && state.activeQuickVerifyFn) {
      e.preventDefault();
      state.activeQuickVerifyFn();
    }
  });
}

async function boot() {
  bindGlobalEvents();
  // 默认激活第 3 个 Tab（表情工作台）或按 HTML active 同步
  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  }
  try {
    await loadOverview();
    renderFilterBar();
    await loadCurrentList();
  } catch (err) {
    setStatus(`启动失败：${err.message}`, 'error');
  }
}

boot();
