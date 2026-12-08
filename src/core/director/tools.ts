/**
 * 导演层 5 个只读内存检索工具：纯函数、线性扫描、确定性排序。
 * 不访问宿主状态，不联网；同一入参与索引多次调用结果深相等。
 * `runTool()` 统一输出无 JSON 键壳、无 score 的紧凑单行 `|` 分隔格式以大幅压缩工具返回 Token。
 */

import { type ZodType, z } from 'zod';
import { GENERIC_NPC_RACE_FALLBACKS, GENERIC_NPC_RACES, GENERIC_NPC_ROLES } from '../data/catalogs';
import type {
  BackgroundEntry,
  BgmEntry,
  CharacterEntry,
  DirectorContextSnapshot,
  DirectorIndex,
  GenericNpcEntry,
  SfxEntry,
  ToolName,
} from './types';

export interface CharacterHit {
  id: string;
  name: string;
  form?: string;
  chapterHint?: string;
  emotions: string[];
}

export interface BackgroundHit {
  id: string;
  label?: string;
  region?: string;
  indoor?: boolean;
  timeOfDay?: BackgroundEntry['timeOfDay'];
  score: number;
}

export interface BgmHit {
  key: string;
  mood: string[];
  region?: string;
  intensity?: BgmEntry['intensity'];
  titleZh?: string;
  scenes?: string[];
  summary?: string;
  score: number;
}

export interface GenericNpcHit {
  packId: string;
  region: string;
  role: string;
  gender: string;
  ageGroup: string;
  race?: string;
  visualBrief: string;
  emotions?: string[];
  score: number;
}

export interface SfxHit {
  key: string;
  category: SfxEntry['category'];
  intensity?: SfxEntry['intensity'];
  isLoop: boolean;
  durationMs: number;
  nameZh?: string;
  scenes?: string[];
  score: number;
}

export type ToolRunResult = { ok: true; result: unknown } | { ok: false; error: string };

const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 15;
const FUZZY_SUGGESTION_LIMIT = 5;

const SFX_CATEGORIES: readonly SfxEntry['category'][] = [
  'env',
  'move',
  'door_obj',
  'combat',
  'alert_fx',
  'other',
];

const APRIL_FOOLS_QUERY_RE = /愚人节|整活|大头|april/iu;
const BLACK_BG_QUERY_RE = /黑|暗|空|虚空|漆黑|全黑|black|dark|void/iu;

function resolveSearchLimit(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_SEARCH_LIMIT;
  }
  return Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.trunc(raw)));
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function sanitizePipeField(value: string | undefined, fallback = '-'): string {
  if (value === undefined) return fallback;
  const clean = value.replace(/\|/gu, '/').replace(/\s+/gu, ' ').trim();
  return clean.length > 0 ? clean : fallback;
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function dedupeNormalized(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values ?? []) {
    const normalized = normalize(value);
    if (normalized.length === 0 || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    deduped.push(normalized);
  }
  return deduped;
}

function toBigrams(text: string): Set<string> {
  const clean = text.replace(/\s+/gu, '');
  const set = new Set<string>();
  if (clean.length === 0) return set;
  if (clean.length === 1) {
    set.add(clean);
    return set;
  }
  for (let i = 0; i < clean.length - 1; i += 1) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const maxLen = 40;
  const left = a.length > maxLen ? a.slice(0, maxLen) : a;
  const right = b.length > maxLen ? b.slice(0, maxLen) : b;
  let prev = new Array<number>(right.length + 1);
  let curr = new Array<number>(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) {
    prev[j] = j;
  }
  for (let i = 1; i <= left.length; i += 1) {
    curr[0] = i;
    const chA = left[i - 1];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = chA === right[j - 1] ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[right.length] ?? maxLen;
}

/** 计算查询词与单个候选字符串之间的模糊相似度（0..1，兼顾中文双字切片与英文编辑距离）。 */
export function computeFuzzySimilarity(rawQuery: string, rawCandidate: string): number {
  const query = normalize(rawQuery);
  const candidate = normalize(rawCandidate);
  if (query.length === 0 || candidate.length === 0) return 0;
  if (query === candidate) return 1;
  if (candidate.includes(query) || query.includes(candidate)) {
    const ratio =
      Math.min(query.length, candidate.length) / Math.max(query.length, candidate.length);
    return 0.72 + ratio * 0.25;
  }

  let charOverlap = 0;
  const candCharSet = new Set(candidate);
  const queryChars = [...new Set(query.replace(/\s+/gu, ''))];
  for (const ch of queryChars) {
    if (candCharSet.has(ch)) charOverlap += 1;
  }
  const charScore = queryChars.length > 0 ? charOverlap / queryChars.length : 0;

  const qBi = toBigrams(query);
  const cBi = toBigrams(candidate);
  let biHits = 0;
  for (const bi of qBi) {
    if (cBi.has(bi)) biHits += 1;
  }
  const diceScore = qBi.size + cBi.size > 0 ? (2 * biHits) / (qBi.size + cBi.size) : 0;

  const maxLen = Math.max(query.length, candidate.length);
  const levScore =
    maxLen > 0 && maxLen <= 40
      ? Math.max(0, 1 - levenshteinDistance(query, candidate) / maxLen)
      : 0;

  return Math.max(diceScore * 0.9, levScore * 0.85, charScore * 0.55);
}

function bestFieldSimilarity(queries: readonly string[], fields: readonly string[]): number {
  let best = 0;
  for (const q of queries) {
    if (q.length === 0) continue;
    for (const f of fields) {
      if (f.length === 0) continue;
      const score = computeFuzzySimilarity(q, f);
      if (score > best) best = score;
    }
  }
  return best;
}

/** 紧凑单行格式化：`id | name | form | emotions` */
export function formatCharacterHitCompact(hit: CharacterHit, worldbookBadge?: string): string {
  const baseFormText =
    worldbookBadge && worldbookBadge.length > 0
      ? hit.form
        ? `${worldbookBadge} ${hit.form}`
        : worldbookBadge
      : (hit.form ?? '常规');
  const formText =
    hit.chapterHint && hit.chapterHint.length > 0 && !baseFormText.includes(hit.chapterHint)
      ? `${baseFormText} (${hit.chapterHint})`
      : baseFormText;
  const emotionsText = hit.emotions.length > 0 ? hit.emotions.join(',') : '-';
  return `${sanitizePipeField(hit.id)} | ${sanitizePipeField(hit.name)} | ${sanitizePipeField(formText)} | ${sanitizePipeField(emotionsText)}`;
}

/** 紧凑单行格式化：`id | region | indoor/outdoor | timeOfDay | label` */
export function formatBackgroundHitCompact(hit: Omit<BackgroundHit, 'score'>): string {
  const setting = hit.indoor === true ? 'indoor' : hit.indoor === false ? 'outdoor' : '-';
  return [
    sanitizePipeField(hit.id),
    sanitizePipeField(hit.region),
    setting,
    sanitizePipeField(hit.timeOfDay),
    sanitizePipeField(hit.label),
  ].join(' | ');
}

/** 紧凑单行格式化：`key | region | intensity | moods | scenes | summary` */
export function formatBgmHitCompact(hit: Omit<BgmHit, 'score'>): string {
  const intensity = hit.intensity !== undefined ? String(hit.intensity) : '-';
  const moods = hit.mood.length > 0 ? hit.mood.join(',') : '-';
  const scenes = hit.scenes && hit.scenes.length > 0 ? hit.scenes.join('/') : '-';
  return [
    sanitizePipeField(hit.key),
    sanitizePipeField(hit.region),
    intensity,
    sanitizePipeField(moods),
    sanitizePipeField(scenes),
    sanitizePipeField(hit.summary),
  ].join(' | ');
}

/** 紧凑单行格式化：`packId | region | role | gender | race | visualBrief[ | 表情:...]` */
export function formatGenericNpcHitCompact(hit: Omit<GenericNpcHit, 'score'>): string {
  const parts = [
    sanitizePipeField(hit.packId),
    sanitizePipeField(hit.region),
    sanitizePipeField(hit.role),
    sanitizePipeField(hit.gender),
    sanitizePipeField(hit.race),
    sanitizePipeField(hit.visualBrief),
  ];
  if (hit.emotions !== undefined && hit.emotions.length > 0) {
    parts.push(`表情:${hit.emotions.join(',')}`);
  }
  return parts.join(' | ');
}

/** 紧凑单行格式化：`key | category | intensity | loop/once | nameZh | scenes` */
export function formatSfxHitCompact(hit: Omit<SfxHit, 'score'>): string {
  const scenes = hit.scenes && hit.scenes.length > 0 ? hit.scenes.join('/') : '-';
  return [
    sanitizePipeField(hit.key),
    sanitizePipeField(hit.category),
    sanitizePipeField(hit.intensity),
    hit.isLoop ? 'loop' : 'once',
    sanitizePipeField(hit.nameZh),
    sanitizePipeField(scenes),
  ].join(' | ');
}

function isAprilFoolsEntry(entry: CharacterEntry): boolean {
  return (
    entry.specialTags?.includes('april_fools') === true ||
    entry.form?.includes('愚人节整活') === true
  );
}

function isBlackBackgroundEntry(entry: BackgroundEntry): boolean {
  return normalize(entry.id).includes('black');
}

function scoreCharacter(entry: CharacterEntry, query: string): number {
  if (normalize(entry.name) === query) {
    return 3;
  }
  if (entry.aliases.some((alias) => normalize(alias) === query)) {
    return 2;
  }
  const fields = [entry.id, entry.name, entry.form ?? '', ...entry.aliases];
  return fields.some((field) => normalize(field).includes(query)) ? 1 : 0;
}

function toCharacterHit(entry: CharacterEntry): CharacterHit {
  const hit: CharacterHit = { id: entry.id, name: entry.name, emotions: [...entry.emotions] };
  if (entry.form !== undefined) {
    hit.form = entry.form;
  }
  if (entry.chapterHint !== undefined) {
    hit.chapterHint = entry.chapterHint;
  }
  return hit;
}

export function searchCharacters(
  args: { query: string; limit?: number },
  index: DirectorIndex,
): CharacterHit[] {
  const query = normalize(args.query);
  if (query.length === 0) {
    return [];
  }
  const limit = resolveSearchLimit(args.limit);
  const allowAprilFoolsBoost = APRIL_FOOLS_QUERY_RE.test(query);

  const scores = new Map<string, number>();
  const entriesById = new Map<string, CharacterEntry>();
  const matchedAliases = new Set<string>();

  for (const entry of index.characters) {
    entriesById.set(entry.id, entry);
    const score = scoreCharacter(entry, query);
    if (score > 0) {
      scores.set(entry.id, score);
      if (score >= 2) {
        matchedAliases.add(normalize(entry.name));
      }
      for (const alias of entry.aliases) {
        matchedAliases.add(normalize(alias));
      }
    }
  }

  if (matchedAliases.size > 0) {
    for (const entry of index.characters) {
      if (scores.has(entry.id)) {
        continue;
      }
      const expanded =
        entry.aliases.some((alias) => matchedAliases.has(normalize(alias))) ||
        matchedAliases.has(normalize(entry.name));
      if (expanded) {
        scores.set(entry.id, 2);
      }
    }
  }

  // 保留愚人节整活包的正常命中分与标签，仅在同分时次级靠后，不再粗暴降权到 0.5
  const ranked = [...scores.entries()]
    .map(([id, score]) => {
      const entry = entriesById.get(id);
      const aprilPenalty =
        !allowAprilFoolsBoost &&
        entry !== undefined &&
        isAprilFoolsEntry(entry) &&
        normalize(entry.id) !== query
          ? 1
          : 0;
      return { id, score, aprilPenalty };
    })
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      if (left.aprilPenalty !== right.aprilPenalty) return left.aprilPenalty - right.aprilPenalty;
      return compareIds(left.id, right.id);
    })
    .slice(0, limit);

  const hits: CharacterHit[] = [];
  for (const item of ranked) {
    const source = entriesById.get(item.id);
    if (source !== undefined) {
      hits.push(toCharacterHit(source));
    }
  }
  return hits;
}

function toBackgroundHit(entry: BackgroundEntry, score: number): BackgroundHit {
  const hit: BackgroundHit = { id: entry.id, score };
  if (entry.label !== undefined) {
    hit.label = entry.label;
  }
  if (entry.region !== undefined) {
    hit.region = entry.region;
  }
  if (entry.indoor !== undefined) {
    hit.indoor = entry.indoor;
  }
  if (entry.timeOfDay !== undefined) {
    hit.timeOfDay = entry.timeOfDay;
  }
  return hit;
}

export function searchBackgrounds(
  args: { region?: string; setting?: 'indoor' | 'outdoor'; keywords?: string[]; limit?: number },
  index: DirectorIndex,
): BackgroundHit[] {
  const region = normalize(args.region ?? '');
  const setting = args.setting;
  const keywords = dedupeNormalized(args.keywords);
  if (region.length === 0 && setting === undefined && keywords.length === 0) {
    return [];
  }
  const limit = resolveSearchLimit(args.limit);
  const queryMentionsDark = BLACK_BG_QUERY_RE.test([region, ...keywords].join(' '));
  const hasKeywords = keywords.length > 0;

  const scored: { entry: BackgroundEntry; score: number; darkPenalty: number }[] = [];
  for (const entry of index.backgrounds) {
    let kwHits = 0;
    if (hasKeywords) {
      const idNorm = normalize(entry.id);
      const labelNorm = normalize(entry.label ?? '');
      for (const keyword of keywords) {
        const matched =
          labelNorm.includes(keyword) ||
          idNorm.includes(keyword) ||
          entry.keywords.some((item) => normalize(item).includes(keyword));
        if (matched) {
          kwHits += 1;
        }
      }
      // 传入 keywords 时必须至少命中 1 个关键词，杜绝靠 setting/region 混分占满结果并掩盖零命中纠偏
      if (kwHits === 0) {
        continue;
      }
    }

    let score = kwHits * 4;
    const filterWeight = hasKeywords ? 1 : 2;
    if (region.length > 0 && entry.region !== undefined) {
      if (normalize(entry.region).includes(region)) {
        score += filterWeight;
      }
    }
    if (setting === 'indoor' && entry.indoor === true) {
      score += filterWeight;
    }
    if (setting === 'outdoor' && entry.indoor === false) {
      score += filterWeight;
    }
    if (score > 0) {
      const darkPenalty = !queryMentionsDark && isBlackBackgroundEntry(entry) ? 1 : 0;
      scored.push({ entry, score, darkPenalty });
    }
  }

  return scored
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      if (left.darkPenalty !== right.darkPenalty) return left.darkPenalty - right.darkPenalty;
      return compareIds(left.entry.id, right.entry.id);
    })
    .slice(0, limit)
    .map((item) => toBackgroundHit(item.entry, item.score));
}

function toBgmHit(entry: BgmEntry, score: number): BgmHit {
  const hit: BgmHit = { key: entry.key, mood: [...entry.mood], score };
  if (entry.region !== undefined) {
    hit.region = entry.region;
  }
  if (entry.intensity !== undefined) {
    hit.intensity = entry.intensity;
  }
  if (entry.titleZh !== undefined) {
    hit.titleZh = entry.titleZh;
  }
  if (entry.scenes !== undefined && entry.scenes.length > 0) {
    hit.scenes = [...entry.scenes];
  }
  if (entry.summary !== undefined) {
    hit.summary = entry.summary;
  }
  return hit;
}

const BGM_SUMMARY_FORBIDDEN_RE =
  /(?:[；;。]\s*)?(?:忌用于|不适合|勿用于|避免用于|切忌用于|不宜用于)/u;

/** 拆分 BGM summary 的正向描述与“忌用于…”反面警示，避免检索正向命中禁忌词。 */
export function splitBgmSummary(summary?: string): { positive: string; forbidden: string } {
  if (summary === undefined || summary.length === 0) {
    return { positive: '', forbidden: '' };
  }
  const match = BGM_SUMMARY_FORBIDDEN_RE.exec(summary);
  if (match === null || match.index === undefined) {
    return { positive: summary, forbidden: '' };
  }
  return {
    positive: summary.slice(0, match.index),
    forbidden: summary.slice(match.index),
  };
}

/** 常用中文氛围检索词 → bgm_semantics.json 实际高频标签的轻量同义词扩展表。 */
const BGM_MOOD_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  平静: ['舒缓', '安宁', '静谧', '平和', '柔和', '松弛'],
  日常: ['惬意', '轻松', '松弛', '明快', '欢快', '生活'],
  轻松: ['惬意', '松弛', '欢快', '轻快', '明快'],
  悲伤: ['哀婉', '凄美', '忧郁', '悲壮', '伤感', '苍凉', '落寞', '凄凉'],
  悲剧: ['悲壮', '哀婉', '凄美', '沉重', '沧桑', '绝望', '凄惨'],
  绝望: ['悲壮', '压迫', '末日', '沉重', '窒息', '惨烈'],
  紧张: ['紧迫', '压迫', '危机', '悬疑', '肃杀', '急促'],
  悬疑: ['神秘', '潜伏', '暗涌', '诡谲', '侦探', '探查'],
  潜行: ['潜伏', '悬疑', '暗涌', '紧迫', '低沉'],
  温馨: ['温暖', '温情', '柔和', '治愈', '深情', '怀旧', '惬意'],
  喜剧: ['欢快', '轻松', '俏皮', '诙谐', '明快', '轻快'],
  浪漫: ['深情', '优雅', '温柔', '抒情', '唯美'],
  战斗: ['激战', '激昂', '史诗', '狂暴', '冲锋', '交火', '爆发'],
  压抑: ['压迫', '沉重', '阴郁', '暗黑', '低沉', '肃穆'],
  神秘: ['空灵', '奇幻', '诡谲', '玄奥', '悬疑'],
  严肃: ['肃穆', '庄重', '沉重', '冷峻', '庄严'],
  抒情: ['深情', '怀旧', '悠远', '温暖', '哀婉'],
};

function expandBgmMoodSynonyms(tokens: readonly string[]): readonly string[] {
  const seen = new Set(tokens);
  const expanded: string[] = [];
  for (const token of tokens) {
    const syns = BGM_MOOD_SYNONYMS[token];
    if (syns === undefined) continue;
    for (const syn of syns) {
      const norm = normalize(syn);
      if (norm.length > 0 && !seen.has(norm)) {
        seen.add(norm);
        expanded.push(norm);
      }
    }
  }
  return expanded;
}

export function searchBgm(
  args: { mood: string; region?: string; intensity?: 1 | 2 | 3; limit?: number },
  index: DirectorIndex,
): BgmHit[] {
  const moodTokens = dedupeNormalized(args.mood.split(/\s+/u));
  if (moodTokens.length === 0) {
    return [];
  }
  const synonymTokens = expandBgmMoodSynonyms(moodTokens);
  const region = normalize(args.region ?? '');
  const limit = resolveSearchLimit(args.limit);

  const scored: { entry: BgmEntry; score: number }[] = [];
  for (const entry of index.bgms) {
    // 严格零 titleZh 权重偏置：仅按 moods / scenes / keywords / summary正向段 + region + intensity 打分
    const { positive: positiveSummary, forbidden: forbiddenSummary } = splitBgmSummary(
      entry.summary,
    );
    const positiveSummaryNorm = normalize(positiveSummary);
    const forbiddenSummaryNorm = normalize(forbiddenSummary);

    let exactScore = 0;
    let synonymScore = 0;
    let hitsForbidden = false;

    for (const token of moodTokens) {
      if (forbiddenSummaryNorm.length > 0 && forbiddenSummaryNorm.includes(token)) {
        hitsForbidden = true;
      }
      if (entry.mood.some((item) => normalize(item).includes(token))) {
        exactScore += 3;
      } else if (entry.scenes?.some((item) => normalize(item).includes(token))) {
        exactScore += 2;
      } else if (entry.keywords?.some((item) => normalize(item).includes(token))) {
        exactScore += 2;
      } else if (positiveSummaryNorm.length > 0 && positiveSummaryNorm.includes(token)) {
        exactScore += 1.5;
      }
    }

    for (const syn of synonymTokens) {
      if (entry.mood.some((item) => normalize(item).includes(syn))) {
        synonymScore = Math.max(synonymScore, 2);
      } else if (entry.scenes?.some((item) => normalize(item).includes(syn))) {
        synonymScore = Math.max(synonymScore, 1.5);
      } else if (entry.keywords?.some((item) => normalize(item).includes(syn))) {
        synonymScore = Math.max(synonymScore, 1.5);
      } else if (positiveSummaryNorm.length > 0 && positiveSummaryNorm.includes(syn)) {
        synonymScore = Math.max(synonymScore, 1);
      }
    }

    const semanticScore = exactScore + synonymScore;
    if (semanticScore === 0) {
      continue;
    }
    // 命中“忌用于…”反面警示且无直接正向词匹配时，直接过滤，杜绝把战歌/末日曲当日常/平静/喜剧曲返回
    if (hitsForbidden && exactScore < 2) {
      continue;
    }

    let score = semanticScore - (hitsForbidden ? 3 : 0);
    if (region.length > 0 && entry.region !== undefined) {
      if (normalize(entry.region).includes(region)) {
        score += 2;
      }
    }
    if (args.intensity !== undefined && entry.intensity !== undefined) {
      const distance = Math.abs(entry.intensity - args.intensity);
      if (distance === 0) {
        score += 2;
      } else if (distance === 1) {
        score += 1;
      }
    }
    if (score <= 0) {
      continue;
    }
    scored.push({ entry, score });
  }

  return scored
    .sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : compareIds(left.entry.key, right.entry.key),
    )
    .slice(0, limit)
    .map((item) => toBgmHit(item.entry, item.score));
}

function normalizeGenderFilter(raw?: string): string {
  const clean = normalize(raw ?? '');
  if (clean === '男' || clean === '男性' || clean === 'm' || clean === 'male') return 'male';
  if (clean === '女' || clean === '女性' || clean === 'f' || clean === 'female') return 'female';
  if (clean === '未知' || clean === '中性' || clean === '蒙面' || clean === 'unknown') {
    return 'unknown';
  }
  return clean;
}

const GENERIC_NPC_RACE_SYNONYM_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['菲林', ['feline', '猫', '猫耳', '猫科', '豹', '虎', '猞猁']],
  ['黎博利', ['liberi', '鸟', '鸟人', '羽人', '飞禽', '鹰', '鸮', '鹤', '鸦', '企鹅', '鸟翼']],
  ['萨卡兹', ['sarkaz', '恶魔', '魔族', '血魔', '吸血鬼', '温迪戈', '独眼巨人', '恶魔角']],
  ['佩洛', ['perro', '狗', '犬', '狗耳', '犬耳', '小狗']],
  ['沃尔珀', ['vulpo', '狐', '狐狸', '狐耳']],
  ['阿戈尔', ['aegir', 'ægir', '海族', '海洋', '海洋生物', '鱼', '鲨', '鲸', '章鱼', '水母']],
  ['库兰塔', ['kuranta', '马', '马耳', '斑马', '骑士马']],
  ['鲁珀', ['lupo', '狼', '狼耳']],
  ['乌萨斯', ['ursus', '熊', '熊耳', '棕熊', '北极熊']],
  ['卡特斯', ['cautus', '兔', '兔子', '兔耳', '长兔耳']],
  ['卡普里尼', ['caprinae', '羊', '羊角', '山羊', '绵羊', '羚羊']],
  ['札拉克', ['zalak', '扎拉克', '鼠', '鼠耳', '松鼠', '啮齿', '仓鼠', '豪猪']],
  ['萨科塔', ['sankta', '天使', '光环', '光翼']],
  ['斐迪亚', ['pythia', '蛇', '蛇尾', '鳞尾']],
  ['丰蹄', ['forte', '牛', '牛角', '水牛', '牦牛', '骆驼']],
  ['埃拉菲亚', ['elafia', '鹿', '鹿角', '驯鹿', '麋鹿']],
  ['瓦伊凡', ['vouivre', '双足飞龙', '翼龙', '飞龙']],
  ['萨弗拉', ['savra', '蜥蜴', '壁虎', '变色龙', '蝾螈']],
  ['鬼', ['oni', '鬼族', '鬼角']],
  ['阿纳缇', ['anaty', '阿纳提', '鼬', '水獭', '浣熊', '白鼬']],
  ['杜林', ['durin', '矮人', '侏儒']],
  ['龙', ['lung', '东方龙', '中国龙', '炎龙']],
  ['阿达克利斯', ['archosauria', '鳄鱼', '鳄', '鳄尾', '恐龙']],
  ['德拉克', ['draco', '西方龙', '火龙']],
  ['瑞柏巴', ['reproba', '鬣狗', '斑鬣狗']],
  ['麒麟', ['kirin', '麒麟角']],
  ['阿斯兰', ['aslan', '狮', '狮子', '狮耳']],
  ['精灵', ['elf', '精灵耳']],
  ['阿纳萨', ['anasa']],
  ['塞拉托', ['cerato', '犀牛', '犀牛角']],
  ['曼提柯', ['manticore', '蝎狮', '蝎尾']],
  ['皮洛萨', ['pilosa', '树懒']],
  ['安努拉', ['anura', '蛙', '青蛙', '蟾蜍']],
  ['匹特拉姆', ['petram', '龟', '乌龟', '陆龟']],
  ['依特拉', ['itela', 'itra', '麝鹿', '獐']],
  ['奇美拉', ['chimera', '嵌合体']],
  ['无显著特征', ['人耳', '无兽耳', '普通人']],
  ['蒙面遮挡', ['蒙面', '头盔', '面具', '防毒面具', '遮面', '兜帽']],
  ['兽耳未细分', ['兽耳']],
  ['非人形', ['机械', '无人机', '动物', '野兽', '海嗣', '灵体', '怪物']],
];

const GENERIC_NPC_RACE_ALIAS_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const canonical of GENERIC_NPC_RACES) {
    map.set(normalize(canonical), canonical);
  }
  for (const [canonical, aliases] of GENERIC_NPC_RACE_SYNONYM_GROUPS) {
    map.set(normalize(canonical), canonical);
    for (const alias of aliases) {
      map.set(normalize(alias), canonical);
    }
  }
  return map;
})();

const KNOWN_GENERIC_NPC_RACES = new Set<string>(GENERIC_NPC_RACES);
const GENERIC_NPC_FALLBACK_SET = new Set<string>(GENERIC_NPC_RACE_FALLBACKS);

/** 上半身通常无显眼兽耳/角、与 `无显著特征` 高度安全兼容的种族集合。 */
const LOW_FEATURE_COMPATIBLE_RACES = new Set<string>([
  '黎博利',
  '阿戈尔',
  '杜林',
  '萨弗拉',
  '阿达克利斯',
  '斐迪亚',
  '安努拉',
  '阿纳萨',
  '匹特拉姆',
  '依特拉',
  '皮洛萨',
  '奇美拉',
]);

/** 明显兽耳系（短/中兽耳，不含高辨识长兔耳 `卡特斯`）与 `兽耳未细分` 兼容集合。 */
const FURRY_EAR_COMPATIBLE_RACES = new Set<string>([
  '菲林',
  '佩洛',
  '鲁珀',
  '沃尔珀',
  '阿斯兰',
  '札拉克',
  '库兰塔',
  '乌萨斯',
  '阿纳缇',
  '瑞柏巴',
]);

/** 既是国家/地域名也是种族名的重名词集：避免按地域查路人时误过滤。 */
const REGION_RACE_OVERLAP_SET = new Set<string>(['乌萨斯', '阿戈尔']);
const NON_HUMANOID_ROLES = new Set<string>(['动物生物', '机械无人机', '灵体异类']);

/** 将种族入参（含 PRTS 英文名、常见中文俗称/特征词及常见错字）规范化为标准泰拉种族名或安全兜底值。 */
export function normalizeGenericNpcRace(raw?: string): string {
  const clean = normalize(raw ?? '');
  if (clean.length === 0) return '';
  const direct = GENERIC_NPC_RACE_ALIAS_MAP.get(clean);
  if (direct !== undefined) return direct;
  if (clean.endsWith('族') && clean.length >= 2) {
    const stripped = GENERIC_NPC_RACE_ALIAS_MAP.get(clean.slice(0, -1));
    if (stripped !== undefined) return stripped;
  }
  return clean;
}

function isNonHumanoidRoleQuery(roleNorm: string): boolean {
  if (roleNorm.length === 0) return false;
  if (NON_HUMANOID_ROLES.has(roleNorm)) return true;
  return /动物|生物|机械|无人机|灵体|异类/u.test(roleNorm);
}

function resolveEffectiveGenericNpcRace(args: { race?: string; keywords?: string[] }): string {
  const explicit = normalizeGenericNpcRace(args.race);
  if (explicit.length > 0) {
    return explicit;
  }
  const keywords = dedupeNormalized(args.keywords);
  for (const kw of keywords) {
    if (REGION_RACE_OVERLAP_SET.has(kw)) {
      continue;
    }
    const mapped = normalizeGenericNpcRace(kw);
    // 仅从 keywords 自动推断具体泰拉种族，不劫持「兜帽/头盔/防毒面具/机械」等服装道具词为严格兜底过滤
    if (KNOWN_GENERIC_NPC_RACES.has(mapped) && !GENERIC_NPC_FALLBACK_SET.has(mapped)) {
      return mapped;
    }
  }
  return '';
}

function toGenericNpcHit(entry: GenericNpcEntry, score: number): GenericNpcHit {
  return {
    packId: entry.packId,
    region: entry.region,
    role: entry.role,
    gender: entry.gender,
    ageGroup: entry.ageGroup,
    ...(entry.race !== undefined ? { race: entry.race } : {}),
    visualBrief: entry.visualBrief,
    ...(entry.emotions !== undefined && entry.emotions.length > 0
      ? { emotions: [...entry.emotions] }
      : {}),
    score,
  };
}

export function searchGenericNpcs(
  args: {
    region?: string;
    role?: string;
    gender?: string;
    race?: string;
    keywords?: string[];
    limit?: number;
  },
  index: DirectorIndex,
): GenericNpcHit[] {
  const pool = index.genericNpcs ?? [];
  const region = normalize(args.region ?? '');
  const role = normalize(args.role ?? '');
  const gender = normalizeGenderFilter(args.gender);
  const effectiveRace = resolveEffectiveGenericNpcRace(args);
  const keywords = dedupeNormalized(args.keywords);
  if (
    region.length === 0 &&
    role.length === 0 &&
    gender.length === 0 &&
    effectiveRace.length === 0 &&
    keywords.length === 0
  ) {
    return [];
  }
  const limit = resolveSearchLimit(args.limit);
  const queryIsExplicitHumanoidRole = role.length > 0 && !isNonHumanoidRoleQuery(role);

  const scored: { entry: GenericNpcEntry; score: number }[] = [];
  for (const entry of pool) {
    const entryRace = entry.race !== undefined ? normalizeGenericNpcRace(entry.race) : '';
    const isEntryNonHumanoid = entryRace === '非人形' || NON_HUMANOID_ROLES.has(entry.role);

    let score = 0;
    let roleMatched = false;
    let regionMatched = false;
    let raceMatched = false;

    // 双向隔离 `非人形` + 具体人形种族硬过滤防穿帮
    if (effectiveRace === '非人形') {
      if (!isEntryNonHumanoid) {
        continue;
      }
      score += 12;
      raceMatched = true;
    } else if (effectiveRace.length > 0) {
      if (isEntryNonHumanoid) {
        continue;
      }
      if (GENERIC_NPC_FALLBACK_SET.has(effectiveRace)) {
        if (entryRace === effectiveRace) {
          score += 12;
          raceMatched = true;
        } else {
          continue;
        }
      } else if (entryRace.length > 0) {
        if (entryRace === effectiveRace) {
          score += 12;
          raceMatched = true;
        } else if (entryRace === '无显著特征') {
          score += LOW_FEATURE_COMPATIBLE_RACES.has(effectiveRace) ? 6 : 2;
          raceMatched = true;
        } else if (entryRace === '蒙面遮挡') {
          score += effectiveRace === '萨科塔' ? 4 : 5;
          raceMatched = true;
        } else if (entryRace === '兽耳未细分') {
          if (FURRY_EAR_COMPATIBLE_RACES.has(effectiveRace)) {
            score += 4;
            raceMatched = true;
          } else {
            continue;
          }
        } else {
          // 明确异族硬冲突，直接排除
          continue;
        }
      } else {
        // 旧数据未标 race：向后兼容，低优先级保留
        score += 1;
        raceMatched = true;
      }
    } else if (queryIsExplicitHumanoidRole && isEntryNonHumanoid) {
      continue;
    }

    if (region.length > 0 && normalize(entry.region).includes(region)) {
      score += 3;
      regionMatched = true;
    }
    if (role.length > 0) {
      const entryRole = normalize(entry.role);
      if (entryRole === role) {
        score += 4;
        roleMatched = true;
      } else if (entryRole.includes(role) || role.includes(entryRole)) {
        score += 2;
        roleMatched = true;
      }
    }
    if (gender.length > 0 && normalizeGenderFilter(entry.gender) === gender) {
      score += 2;
    }
    let kwHits = 0;
    for (const kw of keywords) {
      const hit =
        normalize(entry.visualBrief).includes(kw) ||
        normalize(entry.role).includes(kw) ||
        normalize(entry.region).includes(kw) ||
        normalize(entry.race ?? '').includes(kw) ||
        entry.keywords.some((item) => normalize(item).includes(kw));
      if (hit) {
        score += 2;
        kwHits += 1;
      }
    }

    // 仅性别命中而所有实质筛选词（region/role/race/keywords）全部失配时不返回噪声结果
    const hasContentFilter =
      region.length > 0 || role.length > 0 || effectiveRace.length > 0 || keywords.length > 0;
    if (hasContentFilter && !regionMatched && !roleMatched && !raceMatched && kwHits === 0) {
      continue;
    }
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  return scored
    .sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : compareIds(left.entry.packId, right.entry.packId),
    )
    .slice(0, limit)
    .map((item) => toGenericNpcHit(item.entry, item.score));
}

function normalizeSfxCategoryFilter(raw?: string): SfxEntry['category'] | '' {
  const clean = normalize(raw ?? '');
  if (clean.length === 0) return '';
  if (
    clean === 'env' ||
    clean === 'move' ||
    clean === 'door_obj' ||
    clean === 'combat' ||
    clean === 'alert_fx' ||
    clean === 'other'
  ) {
    return clean;
  }
  if (/环境|氛围|天气|雨|风|自然/u.test(clean)) return 'env';
  if (/脚步|动作|走|跑|移动/u.test(clean)) return 'move';
  if (/门|窗|物件|通讯|开关|机械/u.test(clean)) return 'door_obj';
  if (/战斗|武器|爆炸|枪|刀|击/u.test(clean)) return 'combat';
  if (/警报|心跳|转场|提示|信号/u.test(clean)) return 'alert_fx';
  if (/其他/u.test(clean)) return 'other';
  return '';
}

function normalizeSfxIntensityFilter(raw?: string | number): SfxEntry['intensity'] | undefined {
  if (raw === undefined) return undefined;
  const clean = normalize(String(raw));
  if (clean === 'calm' || clean === '1' || clean === '轻' || clean === '弱' || clean === '舒缓') {
    return 'calm';
  }
  if (clean === 'mid' || clean === 'medium' || clean === '2' || clean === '中') {
    return 'mid';
  }
  if (
    clean === 'intense' ||
    clean === 'high' ||
    clean === '3' ||
    clean === '强' ||
    clean === '重' ||
    clean === '激烈'
  ) {
    return 'intense';
  }
  return undefined;
}

const SFX_INTENSITY_RANK: Readonly<Record<NonNullable<SfxEntry['intensity']>, number>> = {
  calm: 1,
  mid: 2,
  intense: 3,
};

function toSfxHit(entry: SfxEntry, score: number): SfxHit {
  const hit: SfxHit = {
    key: entry.key,
    category: entry.category,
    isLoop: entry.isLoop,
    durationMs: entry.durationMs,
    score,
  };
  if (entry.intensity !== undefined) {
    hit.intensity = entry.intensity;
  }
  if (entry.nameZh !== undefined) {
    hit.nameZh = entry.nameZh;
  }
  if (entry.scenes !== undefined && entry.scenes.length > 0) {
    hit.scenes = [...entry.scenes];
  }
  return hit;
}

export function searchSfx(
  args: {
    query?: string;
    category?: string;
    intensity?: 'calm' | 'mid' | 'intense' | 1 | 2 | 3 | string;
    isLoopable?: boolean;
    limit?: number;
  },
  index: DirectorIndex,
): SfxHit[] {
  const pool = index.sfx ?? [];
  const queryTokens = dedupeNormalized((args.query ?? '').split(/\s+/u));
  const category = normalizeSfxCategoryFilter(args.category);
  const intensity = normalizeSfxIntensityFilter(args.intensity);
  const isLoopable = args.isLoopable;

  if (
    queryTokens.length === 0 &&
    category.length === 0 &&
    intensity === undefined &&
    isLoopable === undefined
  ) {
    return [];
  }
  const limit = resolveSearchLimit(args.limit);
  const hasQuery = queryTokens.length > 0;

  const scored: { entry: SfxEntry; score: number }[] = [];
  for (const entry of pool) {
    if (category.length > 0 && entry.category !== category) {
      continue;
    }
    if (isLoopable !== undefined && entry.isLoop !== isLoopable) {
      continue;
    }

    let kwScore = 0;
    let kwHits = 0;
    if (hasQuery) {
      const nameZhNorm = normalize(entry.nameZh ?? '');
      const keyNorm = normalize(entry.key);
      for (const token of queryTokens) {
        let tokenScore = 0;
        if (nameZhNorm.length > 0) {
          if (nameZhNorm === token) tokenScore = Math.max(tokenScore, 6);
          else if (nameZhNorm.includes(token)) tokenScore = Math.max(tokenScore, 4);
        }
        if (entry.scenes !== undefined) {
          for (const scene of entry.scenes) {
            const sNorm = normalize(scene);
            if (sNorm === token) tokenScore = Math.max(tokenScore, 4);
            else if (sNorm.includes(token)) tokenScore = Math.max(tokenScore, 3);
          }
        }
        if (entry.keywords !== undefined) {
          for (const kw of entry.keywords) {
            const kNorm = normalize(kw);
            if (kNorm === token) tokenScore = Math.max(tokenScore, 4);
            else if (kNorm.includes(token)) tokenScore = Math.max(tokenScore, 3);
          }
        }
        if (keyNorm.includes(token)) {
          tokenScore = Math.max(tokenScore, 2);
        }
        if (tokenScore > 0) {
          kwScore += tokenScore;
          kwHits += 1;
        }
      }
      if (kwHits === 0) {
        continue;
      }
    }

    let score = kwScore;
    if (category.length > 0) {
      score += hasQuery ? 1 : 2;
    }
    if (isLoopable !== undefined) {
      score += 1;
    }
    if (intensity !== undefined && entry.intensity !== undefined) {
      const entryRank = SFX_INTENSITY_RANK[entry.intensity];
      const targetRank = SFX_INTENSITY_RANK[intensity];
      if (entryRank !== undefined && targetRank !== undefined) {
        const dist = Math.abs(entryRank - targetRank);
        if (dist === 0) score += 2;
        else if (dist === 1) score += 1;
      }
    }

    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  return scored
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      const freqDiff = (right.entry.frequency ?? 0) - (left.entry.frequency ?? 0);
      if (freqDiff !== 0) return freqDiff;
      return compareIds(left.entry.key, right.entry.key);
    })
    .slice(0, limit)
    .map((item) => toSfxHit(item.entry, item.score));
}

function buildCharacterZeroHitFallback(
  query: string,
  index: DirectorIndex,
): Record<string, unknown> {
  const queries = query
    .split(/\s+/u)
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const ranked = index.characters
    .map((entry) => ({
      entry,
      score: bestFieldSimilarity(queries, [entry.name, entry.id, ...entry.aliases]),
    }))
    .filter((item) => item.score >= 0.5)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : compareIds(a.entry.id, b.entry.id)))
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  return {
    hits: [],
    searchedScope: `characters(${index.characters.length})`,
    suggestions: ranked.map((item) => formatCharacterHitCompact(toCharacterHit(item.entry))),
    hint:
      ranked.length > 0
        ? '精确检索未命中；仅当确属拼写相近的官方同一角色时才参考以上候选。若该角色为原创角色(OC)、机械体/非人形/终端语音或官方无对应形态的角色，严禁借用其他具名干员顶包，请保持无立绘纯对白（仅无名士兵/市民等泛化路人可调用 search_generic_npcs）。'
        : '精确检索未命中官方具名角色。若该角色为原创角色(OC)、机械体/非人形/终端语音或官方无对应形态的角色，请直接保持无立绘纯对白（并在阶段一通告单将 portraitId 设为 null），严禁借用无关具名干员立绘顶包；仅无名士兵/市民等泛化路人可调用 search_generic_npcs。',
  };
}

function buildBackgroundZeroHitFallback(
  args: { region?: string; setting?: 'indoor' | 'outdoor'; keywords?: string[] },
  index: DirectorIndex,
): Record<string, unknown> {
  const queries = [args.region ?? '', ...(args.keywords ?? [])]
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const queryMentionsDark = BLACK_BG_QUERY_RE.test(queries.join(' '));

  const ranked = index.backgrounds
    .map((entry) => {
      let score = bestFieldSimilarity(queries, [
        entry.label ?? '',
        ...entry.keywords,
        entry.id,
        entry.region ?? '',
      ]);
      if (args.setting === 'indoor' && entry.indoor === true) score += 0.1;
      if (args.setting === 'outdoor' && entry.indoor === false) score += 0.1;
      const darkPenalty = !queryMentionsDark && isBlackBackgroundEntry(entry) ? 1 : 0;
      return { entry, score, darkPenalty };
    })
    .filter((item) => item.score >= 0.2)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.darkPenalty !== b.darkPenalty) return a.darkPenalty - b.darkPenalty;
      return compareIds(a.entry.id, b.entry.id);
    })
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  const regionCounts = new Map<string, number>();
  for (const bg of index.backgrounds) {
    if (bg.region && bg.region.trim().length > 0) {
      regionCounts.set(bg.region, (regionCounts.get(bg.region) ?? 0) + 1);
    }
  }
  const availableRegions = [...regionCounts.entries()]
    .sort((a, b) => b[1] - a[1] || compareIds(a[0], b[0]))
    .slice(0, 12)
    .map(([r]) => r);

  return {
    hits: [],
    searchedScope: `backgrounds(${index.backgrounds.length})`,
    suggestions: ranked.map((item) => formatBackgroundHitCompact(toBackgroundHit(item.entry, 0))),
    ...(availableRegions.length > 0 ? { availableRegions } : {}),
    hint: '精确检索未命中；可改用上方相近候选/常见地区名、换近义词或调用 vfs_grep("/catalog/backgrounds.tsv", ...)。',
  };
}

function buildBgmZeroHitFallback(
  args: { mood: string; region?: string; intensity?: 1 | 2 | 3 },
  index: DirectorIndex,
): Record<string, unknown> {
  const queries = [args.mood, args.region ?? '']
    .flatMap((t) => t.split(/\s+/u))
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const ranked = index.bgms
    .map((entry) => ({
      entry,
      // 严禁按 titleZh 计分，保持对无官方中文名曲目的零偏置
      score: bestFieldSimilarity(queries, [
        entry.key,
        entry.region ?? '',
        ...entry.mood,
        ...(entry.scenes ?? []),
        ...(entry.keywords ?? []),
        splitBgmSummary(entry.summary).positive,
      ]),
    }))
    .filter((item) => item.score >= 0.15)
    .sort((a, b) =>
      b.score !== a.score ? b.score - a.score : compareIds(a.entry.key, b.entry.key),
    )
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  const moodSet = new Set<string>();
  for (const bgm of index.bgms) {
    for (const m of bgm.mood) {
      if (m.trim().length > 0) moodSet.add(m.trim());
    }
  }
  const availableMoods = [...moodSet].sort(compareIds).slice(0, 16);

  return {
    hits: [],
    searchedScope: `bgms(${index.bgms.length})`,
    suggestions: ranked.map((item) => formatBgmHitCompact(toBgmHit(item.entry, 0))),
    ...(availableMoods.length > 0 ? { availableMoods } : {}),
    hint: '精确情绪标签未命中；请改用上方可用情绪词或调用 vfs_grep("/catalog/bgm.tsv", ...)。',
  };
}

function buildGenericNpcZeroHitFallback(
  args: { region?: string; role?: string; gender?: string; race?: string; keywords?: string[] },
  index: DirectorIndex,
): Record<string, unknown> {
  const pool = index.genericNpcs ?? [];
  const effectiveRace = resolveEffectiveGenericNpcRace(args);
  const safePool =
    effectiveRace.length === 0
      ? pool
      : effectiveRace === '非人形'
        ? pool.filter((entry) => {
            const entryRace = entry.race !== undefined ? normalizeGenericNpcRace(entry.race) : '';
            return entryRace === '非人形' || NON_HUMANOID_ROLES.has(entry.role);
          })
        : pool.filter((entry) => {
            const entryRace = entry.race !== undefined ? normalizeGenericNpcRace(entry.race) : '';
            return (
              entryRace.length === 0 ||
              entryRace === effectiveRace ||
              entryRace === '蒙面遮挡' ||
              entryRace === '无显著特征'
            );
          });

  const queries = [args.region ?? '', args.role ?? '', args.race ?? '', ...(args.keywords ?? [])]
    .flatMap((t) => t.split(/\s+/u))
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const ranked = safePool
    .map((entry) => ({
      entry,
      score: bestFieldSimilarity(queries, [
        entry.region,
        entry.role,
        entry.race ?? '',
        entry.visualBrief,
        ...entry.keywords,
      ]),
    }))
    .filter((item) => item.score >= 0.18)
    .sort((a, b) =>
      b.score !== a.score ? b.score - a.score : compareIds(a.entry.packId, b.entry.packId),
    )
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  return {
    hits: [],
    searchedScope: `generic_npcs(${pool.length})`,
    suggestions: ranked.map((item) => formatGenericNpcHitCompact(toGenericNpcHit(item.entry, 0))),
    availableRoles: [...GENERIC_NPC_ROLES],
    hint:
      effectiveRace.length > 0
        ? '未命中精确路人包；为防种族穿帮，以上仅保留同族或安全兜底候选。可改用蒙面遮挡/无显著特征立绘、放宽地域/性别条件，或保持 portraitId: null（无立绘纯对白），亦可调用 vfs_grep("/catalog/generic_npcs.tsv", ...)。'
        : '未命中精确路人包；可放宽地域/性别条件、参考 availableRoles，或调用 vfs_grep("/catalog/generic_npcs.tsv", ...)。',
  };
}

function buildSfxZeroHitFallback(
  queries: readonly string[],
  index: DirectorIndex,
): Record<string, unknown> {
  const pool = index.sfx ?? [];
  const tokens = queries
    .flatMap((q) => q.split(/\s+/u))
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const ranked = pool
    .map((entry) => ({
      entry,
      score: bestFieldSimilarity(tokens, [
        entry.nameZh ?? '',
        ...(entry.scenes ?? []),
        ...(entry.keywords ?? []),
        entry.key,
        entry.category,
      ]),
    }))
    .filter((item) => item.score >= 0.18)
    .sort((a, b) =>
      b.score !== a.score ? b.score - a.score : compareIds(a.entry.key, b.entry.key),
    )
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  return {
    hits: [],
    searchedScope: `sfx(${pool.length})`,
    suggestions: ranked.map((item) => formatSfxHitCompact(toSfxHit(item.entry, 0))),
    availableCategories: [...SFX_CATEGORIES],
    hint: '精确音效检索未命中；可参考上方相近候选、按 availableCategories 筛选或调用 vfs_grep("/catalog/sfx.tsv", ...)。',
  };
}

const OptionalLimitSchema = z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional();

const SearchCharactersArgsSchema = z
  .object({
    query: z.string(),
    limit: OptionalLimitSchema,
  })
  .strip();

const SearchBackgroundsArgsSchema = z
  .object({
    region: z.string().optional(),
    setting: z.enum(['indoor', 'outdoor']).optional(),
    keywords: z.array(z.string()).optional(),
    limit: OptionalLimitSchema,
  })
  .strip();

const IntensitySchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const SearchBgmArgsSchema = z
  .object({
    mood: z.string(),
    region: z.string().optional(),
    intensity: IntensitySchema.optional(),
    limit: OptionalLimitSchema,
  })
  .strip();

const SearchGenericNpcsArgsSchema = z
  .object({
    region: z.string().optional(),
    role: z.string().optional(),
    gender: z.string().optional(),
    race: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    limit: OptionalLimitSchema,
  })
  .strip();

const SearchSfxArgsSchema = z
  .object({
    query: z.string().optional(),
    queries: z.array(z.string()).optional(),
    category: z.string().optional(),
    intensity: z
      .union([z.enum(['calm', 'mid', 'intense']), IntensitySchema, z.string()])
      .optional(),
    isLoopable: z.boolean().optional(),
    limit: OptionalLimitSchema,
  })
  .strip();

export const ToolArgsSchemas: Record<ToolName, ZodType> = {
  search_characters: SearchCharactersArgsSchema,
  search_backgrounds: SearchBackgroundsArgsSchema,
  search_bgm: SearchBgmArgsSchema,
  search_generic_npcs: SearchGenericNpcsArgsSchema,
  search_sfx: SearchSfxArgsSchema,
};

function formatZodInvalidArgs(error: z.ZodError): ToolRunResult {
  const details = error.issues
    .slice(0, 4)
    .map((issue) => {
      const pathStr = issue.path.length > 0 ? issue.path.join('.') : 'args';
      return `${pathStr}: ${issue.message}`;
    })
    .join('; ');
  return {
    ok: false,
    error: details.length > 0 ? `invalid_args: ${details}` : 'invalid_args',
  };
}

function parseStrippedArgs<T extends z.ZodRawShape>(
  schema: z.ZodObject<T>,
  rawArgs: unknown,
):
  | { ok: true; data: z.infer<z.ZodObject<T>>; ignoredFields: string[] }
  | { ok: false; result: ToolRunResult } {
  const ignoredFields: string[] = [];
  if (rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    const allowedKeys = new Set(Object.keys(schema.shape));
    for (const key of Object.keys(rawArgs as Record<string, unknown>)) {
      if (!allowedKeys.has(key)) {
        ignoredFields.push(key);
      }
    }
    ignoredFields.sort(compareIds);
  }
  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    return { ok: false, result: formatZodInvalidArgs(parsed.error) };
  }
  return { ok: true, data: parsed.data, ignoredFields };
}

function attachIgnoredFields(payload: unknown, ignoredFields: readonly string[]): unknown {
  if (ignoredFields.length === 0) {
    return payload;
  }
  if (Array.isArray(payload)) {
    return { hits: payload, ignoredFields: [...ignoredFields] };
  }
  if (payload !== null && typeof payload === 'object') {
    return { ...(payload as Record<string, unknown>), ignoredFields: [...ignoredFields] };
  }
  return payload;
}

/**
 * 执行导演只读检索工具：
 * - 未知字段静默忽略并在返回体附 `ignoredFields` 提示；
 * - 命中条目以紧凑单行 `|` 分隔格式输出（去掉 JSON 键壳与 score）。
 */
export function runTool(
  name: ToolName,
  rawArgs: unknown,
  deps: {
    index: DirectorIndex;
    context: DirectorContextSnapshot;
    worldbookPackLabels?: Readonly<Record<string, string>>;
  },
): ToolRunResult {
  switch (name) {
    case 'search_characters': {
      const parsed = parseStrippedArgs(SearchCharactersArgsSchema, rawArgs);
      if (!parsed.ok) return parsed.result;
      const hits = searchCharacters(parsed.data, deps.index);
      if (hits.length === 0 && parsed.data.query.trim().length > 0) {
        return {
          ok: true,
          result: attachIgnoredFields(
            buildCharacterZeroHitFallback(parsed.data.query, deps.index),
            parsed.ignoredFields,
          ),
        };
      }
      const wbLabels = deps.worldbookPackLabels;
      const compact = hits.map((hit) => formatCharacterHitCompact(hit, wbLabels?.[hit.id]));
      return { ok: true, result: attachIgnoredFields(compact, parsed.ignoredFields) };
    }
    case 'search_backgrounds': {
      const parsed = parseStrippedArgs(SearchBackgroundsArgsSchema, rawArgs);
      if (!parsed.ok) return parsed.result;
      const hits = searchBackgrounds(parsed.data, deps.index);
      const hasNonEmptyFilter =
        (parsed.data.region?.trim().length ?? 0) > 0 ||
        parsed.data.setting !== undefined ||
        (parsed.data.keywords?.some((k) => k.trim().length > 0) ?? false);
      if (hits.length === 0 && hasNonEmptyFilter) {
        return {
          ok: true,
          result: attachIgnoredFields(
            buildBackgroundZeroHitFallback(parsed.data, deps.index),
            parsed.ignoredFields,
          ),
        };
      }
      const compact = hits.map((hit) => formatBackgroundHitCompact(hit));
      return { ok: true, result: attachIgnoredFields(compact, parsed.ignoredFields) };
    }
    case 'search_bgm': {
      const parsed = parseStrippedArgs(SearchBgmArgsSchema, rawArgs);
      if (!parsed.ok) return parsed.result;
      const hits = searchBgm(parsed.data, deps.index);
      if (hits.length === 0 && parsed.data.mood.trim().length > 0) {
        return {
          ok: true,
          result: attachIgnoredFields(
            buildBgmZeroHitFallback(parsed.data, deps.index),
            parsed.ignoredFields,
          ),
        };
      }
      const compact = hits.map((hit) => formatBgmHitCompact(hit));
      return { ok: true, result: attachIgnoredFields(compact, parsed.ignoredFields) };
    }
    case 'search_generic_npcs': {
      const parsed = parseStrippedArgs(SearchGenericNpcsArgsSchema, rawArgs);
      if (!parsed.ok) return parsed.result;
      const hits = searchGenericNpcs(parsed.data, deps.index);
      const hasFilter =
        (parsed.data.region?.trim().length ?? 0) > 0 ||
        (parsed.data.role?.trim().length ?? 0) > 0 ||
        (parsed.data.gender?.trim().length ?? 0) > 0 ||
        (parsed.data.race?.trim().length ?? 0) > 0 ||
        (parsed.data.keywords?.some((k) => k.trim().length > 0) ?? false);
      if (hits.length === 0 && hasFilter) {
        return {
          ok: true,
          result: attachIgnoredFields(
            buildGenericNpcZeroHitFallback(parsed.data, deps.index),
            parsed.ignoredFields,
          ),
        };
      }
      const compact = hits.map((hit) => formatGenericNpcHitCompact(hit));
      return { ok: true, result: attachIgnoredFields(compact, parsed.ignoredFields) };
    }
    case 'search_sfx': {
      const parsed = parseStrippedArgs(SearchSfxArgsSchema, rawArgs);
      if (!parsed.ok) return parsed.result;
      const { query, queries, category, intensity, isLoopable, limit } = parsed.data;
      const batchQueries: string[] = [];
      const seenBatch = new Set<string>();
      for (const rawQ of [...(queries ?? []), ...(query !== undefined ? [query] : [])]) {
        const trimmed = rawQ.trim();
        const key = trimmed.toLowerCase();
        if (trimmed.length === 0 || seenBatch.has(key)) continue;
        seenBatch.add(key);
        batchQueries.push(trimmed);
      }

      if (batchQueries.length >= 2) {
        const resolvedLimit = resolveSearchLimit(limit);
        const perQueryLimit = Math.max(
          3,
          Math.min(8, Math.ceil(resolvedLimit / batchQueries.length)),
        );
        const results: Record<string, string[]> = {};
        const zeroHitQueries: string[] = [];
        let totalHits = 0;
        for (const q of batchQueries) {
          const hits = searchSfx(
            { query: q, category, intensity, isLoopable, limit: perQueryLimit },
            deps.index,
          );
          const compact = hits.map((hit) => formatSfxHitCompact(hit));
          results[q] = compact;
          totalHits += compact.length;
          if (compact.length === 0) {
            zeroHitQueries.push(q);
          }
        }
        if (totalHits === 0) {
          return {
            ok: true,
            result: attachIgnoredFields(
              buildSfxZeroHitFallback(batchQueries, deps.index),
              parsed.ignoredFields,
            ),
          };
        }
        const payload: Record<string, unknown> = { results };
        if (zeroHitQueries.length > 0) {
          const fb = buildSfxZeroHitFallback(zeroHitQueries, deps.index);
          payload.zeroHitQueries = zeroHitQueries;
          payload.suggestions = fb.suggestions;
          payload.availableCategories = fb.availableCategories;
        }
        return { ok: true, result: attachIgnoredFields(payload, parsed.ignoredFields) };
      }

      const singleQuery = batchQueries[0];
      const hits = searchSfx(
        { query: singleQuery, category, intensity, isLoopable, limit },
        deps.index,
      );
      const hasFilter =
        singleQuery !== undefined ||
        (category?.trim().length ?? 0) > 0 ||
        intensity !== undefined ||
        isLoopable !== undefined;
      if (hits.length === 0 && hasFilter) {
        return {
          ok: true,
          result: attachIgnoredFields(
            buildSfxZeroHitFallback(
              singleQuery !== undefined ? [singleQuery] : [category ?? ''],
              deps.index,
            ),
            parsed.ignoredFields,
          ),
        };
      }
      const compact = hits.map((hit) => formatSfxHitCompact(hit));
      return { ok: true, result: attachIgnoredFields(compact, parsed.ignoredFields) };
    }
    default:
      return { ok: false, error: 'unknown_tool' };
  }
}
