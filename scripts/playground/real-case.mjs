/**
 * 本地真实素材案例解析（只读 reference/game_assets，不复制素材）。
 * 基名索引只遍历一次并缓存到 reference/tagging_tasks/asset_paths.json（gitignore），
 * 后续直接读缓存；缓存缺失时才重建一次。
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ASSETS_ROOT = path.join(ROOT_DIR, 'reference', 'game_assets');
const VISUAL_ROOT = path.join(ASSETS_ROOT, '4_visual_assets');
// 本地派生缓存/索引（tagging_tasks 为活动隔离根；历史数据见 _deprecated_tagging_work_202611）
const TAGGING_ROOT = path.join(ROOT_DIR, 'reference', 'tagging_tasks');
const CACHE_FILE = path.join(TAGGING_ROOT, 'asset_paths.json');
const CHARACTERS_INDEX = path.join(TAGGING_ROOT, 'index', 'characters.json');
const AVG_CONTAINER_INDEX = path.join(ASSETS_ROOT, '2_mappings', 'avg_container_index.json');
const SPRITE_HUBS = path.join(ASSETS_ROOT, '3_ui_and_specs', 'char_sprite_hubs.json');
const BG_LOCATION_QUERY = path.join(TAGGING_ROOT, 'stats', 'bg_location_query.json');
const BACKGROUNDS_INDEX = path.join(TAGGING_ROOT, 'index', 'backgrounds.json');

const AMIYA_ID = 'char_002_amiya_1';
const AMIYA_SPRITE_KEY = `t_${AMIYA_ID}`;
/**
 * 4_visual_assets/characters/char_002_amiya_1/T_char_002_amiya_1.png 是白底烤条版：
 * 透明信息在同目录 [alpha] 灰度蒙版里，直接渲染会露出一大块白色和右侧界面竖条。
 * 0_demo_player 自带同源合成好的透明立绘（1024×1024、四角 alpha=0、
 * 非透明 bbox (317,60)-(754,942)），实测与 base×mask 合成逐像素一致，故优先复用。
 */
const AMIYA_PORTRAIT_OVERRIDE = '0_demo_player/demo/assets/char/char_002_amiya_1.png';
const BACKGROUND_QUERY_PRIMARY = '切尔诺伯格';
const BACKGROUND_QUERY_SECONDARY = '切城';
const BACKGROUND_NOTE = '切城/切尔诺伯格 文本共现匹配';
const BACKGROUND_KEYWORDS = [/chernobog/, /qiecheng/, /切城/, /cb_/];
/** 文本共现解析失败时，按★城市/街道★优先级回退。 */
const FALLBACK_BACKGROUND_KEYS = [
  's_29_g6_mainstreet',
  's_41_g1_siestacommercialstreet_d',
  's_21_g3_victoria_street_d',
  's_25_g01_yanstreet_d',
];

function toPosix(value) {
  return value.split(path.sep).join('/');
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

/** 一次性遍历 4_visual_assets，生成 basename(小写,去扩展名) → 相对路径[] 索引。 */
async function buildAssetIndex() {
  const index = {};
  const walk = async (directory) => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      const base = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
      const relative = toPosix(path.relative(ASSETS_ROOT, absolute));
      const bucket = index[base];
      if (bucket === undefined) {
        index[base] = [relative];
      } else {
        bucket.push(relative);
      }
    }
  };
  await walk(VISUAL_ROOT);
  await mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(index, null, 1), 'utf8');
  return index;
}

async function loadAssetIndex() {
  try {
    const index = await readJson(CACHE_FILE);
    if (index !== null && typeof index === 'object' && Object.keys(index).length > 0) {
      return index;
    }
  } catch {
    // 缓存缺失 ⇒ 重建一次。
  }
  return buildAssetIndex();
}

/**
 * 立绘解析：优先用已验证的透明合成版；否则退回 4_visual_assets 整身图（白底烤条，alpha=false）。
 * candidates 里混有 [alpha] 蒙版，绝不能当作立绘直接渲染，先剔除。
 */
async function pickPortrait(index) {
  if (await fileExists(AMIYA_PORTRAIT_OVERRIDE)) {
    return { relative: AMIYA_PORTRAIT_OVERRIDE, alpha: true };
  }
  const raw = index[AMIYA_SPRITE_KEY];
  const candidates = Array.isArray(raw)
    ? raw.filter((relative) => !relative.includes('[alpha]'))
    : [];
  if (candidates.length === 0) {
    return null;
  }
  const fullBody = candidates.find((relative) => relative.includes('/characters/'));
  const relative = fullBody ?? candidates[0];
  return relative === undefined ? null : { relative, alpha: false };
}

async function fileExists(relative) {
  try {
    await stat(path.join(ASSETS_ROOT, relative));
    return true;
  } catch {
    return false;
  }
}

/** 背景位置共现查询：切尔诺伯格 top1 优先，为空时取切城 top1，再解析成真实 path。 */
async function resolveTextBackground() {
  let queryDoc;
  try {
    queryDoc = await readJson(BG_LOCATION_QUERY);
  } catch {
    return null;
  }
  const queries = Array.isArray(queryDoc?.queries) ? queryDoc.queries : [];
  const pickTop1 = (queryName) => {
    const entry = queries.find((item) => item?.query === queryName);
    const top = Array.isArray(entry?.top5) ? entry.top5[0] : undefined;
    return typeof top?.bgId === 'string' ? top.bgId : null;
  };
  const backgroundId = pickTop1(BACKGROUND_QUERY_PRIMARY) ?? pickTop1(BACKGROUND_QUERY_SECONDARY);
  if (backgroundId === null) {
    return null;
  }

  let doc;
  try {
    doc = await readJson(BACKGROUNDS_INDEX);
  } catch {
    return null;
  }
  const list = Array.isArray(doc?.backgrounds) ? doc.backgrounds : [];
  const entry = list.find((item) => item?.id === backgroundId);
  const relative = typeof entry?.path === 'string' ? entry.path : null;
  if (relative === null || !(await fileExists(relative))) {
    return null;
  }
  return { relative, id: backgroundId };
}

async function findBackground(index) {
  const textBackground = await resolveTextBackground();
  if (textBackground !== null) {
    return {
      relative: textBackground.relative,
      key: textBackground.id,
      id: textBackground.id,
      fallback: false,
      textMatched: true,
    };
  }
  for (const keyword of BACKGROUND_KEYWORDS) {
    const key = Object.keys(index).find((candidate) => keyword.test(candidate));
    if (key !== undefined) {
      const match = index[key]?.[0];
      if (match !== undefined) {
        return { relative: match, key, id: key, fallback: false };
      }
    }
  }
  for (const key of FALLBACK_BACKGROUND_KEYS) {
    const match = index[key]?.[0];
    if (match !== undefined) {
      return { relative: match, key, id: key, fallback: true };
    }
  }
  return null;
}

async function countAvgContainerMatches() {
  try {
    const container = await readJson(AVG_CONTAINER_INDEX);
    return Object.keys(container).filter((key) => /chernobog/i.test(key)).length;
  } catch {
    return 0;
  }
}

/** characters.json 中阿米娅立绘包的 sprite 数量（应为 11）。 */
async function countAmiyaSprites() {
  try {
    const doc = await readJson(CHARACTERS_INDEX);
    const list = Array.isArray(doc?.characters) ? doc.characters : [];
    const entry = list.find((item) => item?.id === AMIYA_ID);
    const items = entry?.packs?.[0]?.items;
    return Array.isArray(items) ? items.length : 0;
  } catch {
    return 0;
  }
}

/** faceSize 为 0×0 或 facePos 为 -1 时视为「无面部矩形」，UI 退回整身 <img>。 */
async function resolveFace() {
  try {
    const hubs = await readJson(SPRITE_HUBS);
    const entry = hubs[AMIYA_ID];
    const group = entry?.groups?.[0];
    const size = group?.faceSize;
    const pos = group?.facePos;
    const width = typeof size?.x === 'number' ? size.x : 0;
    const height = typeof size?.y === 'number' ? size.y : 0;
    if (width <= 0 || height <= 0) {
      return null;
    }
    return {
      x: typeof pos?.x === 'number' ? pos.x : 0,
      y: typeof pos?.y === 'number' ? pos.y : 0,
      width,
      height,
    };
  } catch {
    return null;
  }
}

function encodeRealPath(relative) {
  return `/real/${relative
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
}

async function sizeOf(relative) {
  try {
    return (await stat(path.join(ASSETS_ROOT, relative))).size;
  } catch {
    return 0;
  }
}

/**
 * 解析本案例：阿米娅默认立绘 + 切城背景（缺失则城市街道回退）。
 * 返回 UI 与主控共用的 JSON；解析不到任一必需资源时返回 null。
 */
export async function resolveRealCase() {
  const index = await loadAssetIndex();
  const portrait = await pickPortrait(index);
  const background = await findBackground(index);
  if (portrait === null || background === null) {
    return null;
  }
  const portraitRelative = portrait.relative;

  const faceSize = await resolveFace();
  const [portraitBytes, backgroundBytes, avgMatches, spriteCount] = await Promise.all([
    sizeOf(portraitRelative),
    sizeOf(background.relative),
    countAvgContainerMatches(),
    countAmiyaSprites(),
  ]);

  const note = background.fallback
    ? `reference 中无 chernobog/切城背景（avg_container_index 命中 ${avgMatches} 条），回退城市街道背景 ${background.key}`
    : background.textMatched === true
      ? BACKGROUND_NOTE
      : `命中切城背景关键词：${background.key}`;

  return {
    spriteName: 'amiya',
    portraitLogicalId: 'amiya',
    backgroundLogicalId: 'bg',
    portraitRelative,
    backgroundRelative: background.relative,
    portraitUrl: encodeRealPath(portraitRelative),
    backgroundUrl: encodeRealPath(background.relative),
    portraitAlpha: portrait.alpha,
    portraitBytes,
    backgroundBytes,
    faceSize,
    spriteCount,
    backgroundFallback: background.fallback,
    backgroundId: background.id,
    backgroundKey: background.key,
    avgContainerMatches: avgMatches,
    note,
  };
}
