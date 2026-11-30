/**
 * 导演层 5 个只读内存检索工具：纯函数、线性扫描、确定性排序。
 * 不访问宿主状态，不联网；同一入参与索引多次调用结果深相等。
 */

import { type ZodType, z } from 'zod';
import { GENERIC_NPC_ROLES } from '../data/catalogs';
import type {
  BackgroundEntry,
  BgmEntry,
  CgEntry,
  CharacterEntry,
  DirectorContextSnapshot,
  DirectorIndex,
  GenericNpcEntry,
  ToolName,
} from './types';

export interface CharacterHit {
  id: string;
  name: string;
  form?: string;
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
  visualBrief: string;
  score: number;
}

export interface CgHit {
  id: string;
  keywords: string[];
  characters: string[];
  keywordHits: number;
  characterHits: number;
}

export type ToolRunResult = { ok: true; result: unknown } | { ok: false; error: string };

const CHARACTER_LIMIT = 12;
const BACKGROUND_LIMIT = 15;
const BGM_LIMIT = 15;
const GENERIC_NPC_LIMIT = 15;
const CG_LIMIT = 5;
const CONTEXT_LIMIT = 5;
const CONTEXT_LINE_CHARS = 200;
const FUZZY_SUGGESTION_LIMIT = 5;

function normalize(value: string): string {
  return value.trim().toLowerCase();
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
      score: bestFieldSimilarity(queries, [
        entry.name,
        entry.id,
        entry.form ?? '',
        ...entry.aliases,
      ]),
    }))
    .filter((item) => item.score >= 0.2)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : compareIds(a.entry.id, b.entry.id)))
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  return {
    hits: [],
    searchedScope: `characters(${index.characters.length})`,
    suggestions: ranked.map((item) => ({
      id: item.entry.id,
      name: item.entry.name,
      ...(item.entry.form !== undefined ? { form: item.entry.form } : {}),
    })),
    hint: '精确检索未命中；以上为最相近候选。若要检索别称/泛化人群/NPC 包，可缩短关键词或调用 vfs_grep("/catalog/characters.tsv", ...)。',
  };
}

function buildBackgroundZeroHitFallback(
  args: { region?: string; setting?: 'indoor' | 'outdoor'; keywords?: string[] },
  index: DirectorIndex,
): Record<string, unknown> {
  const queries = [args.region ?? '', ...(args.keywords ?? [])]
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const nonBlack = index.backgrounds.filter((entry) => !normalize(entry.id).includes('black'));
  const ranked = nonBlack
    .map((entry) => {
      let score = bestFieldSimilarity(queries, [
        entry.id,
        entry.label ?? '',
        entry.region ?? '',
        ...entry.keywords,
      ]);
      if (args.setting === 'indoor' && entry.indoor === true) score += 0.15;
      if (args.setting === 'outdoor' && entry.indoor === false) score += 0.15;
      return { entry, score };
    })
    .filter((item) => item.score >= 0.2)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : compareIds(a.entry.id, b.entry.id)))
    .slice(0, FUZZY_SUGGESTION_LIMIT);

  const regionCounts = new Map<string, number>();
  for (const bg of nonBlack) {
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
    searchedScope: `backgrounds(${nonBlack.length})`,
    suggestions: ranked.map((item) => ({
      id: item.entry.id,
      ...(item.entry.label !== undefined ? { label: item.entry.label } : {}),
      ...(item.entry.region !== undefined ? { region: item.entry.region } : {}),
    })),
    ...(availableRegions.length > 0 ? { availableRegions } : {}),
    hint: '精确检索未命中；可改用上方常见地区名、放宽关键词或调用 vfs_grep("/catalog/backgrounds.tsv", ...)。',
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
        entry.summary ?? '',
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
    suggestions: ranked.map((item) => ({
      key: item.entry.key,
      mood: [...item.entry.mood],
      ...(item.entry.region !== undefined ? { region: item.entry.region } : {}),
      ...(item.entry.scenes !== undefined ? { scenes: [...item.entry.scenes] } : {}),
    })),
    ...(availableMoods.length > 0 ? { availableMoods } : {}),
    hint: '精确情绪标签未命中；请改用上方可用情绪词或调用 vfs_grep("/catalog/bgm.tsv", ...)。',
  };
}

function buildGenericNpcZeroHitFallback(
  args: { region?: string; role?: string; gender?: string; keywords?: string[] },
  index: DirectorIndex,
): Record<string, unknown> {
  const pool = index.genericNpcs ?? [];
  const queries = [args.region ?? '', args.role ?? '', ...(args.keywords ?? [])]
    .flatMap((t) => t.split(/\s+/u))
    .map((t) => normalize(t))
    .filter((t) => t.length > 0);
  const ranked = pool
    .map((entry) => ({
      entry,
      score: bestFieldSimilarity(queries, [
        entry.region,
        entry.role,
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
    suggestions: ranked.map((item) => ({
      packId: item.entry.packId,
      region: item.entry.region,
      role: item.entry.role,
      gender: item.entry.gender,
      visualBrief: item.entry.visualBrief,
    })),
    availableRoles: [...GENERIC_NPC_ROLES],
    hint: '未命中精确路人包；可放宽地域/性别条件、参考 availableRoles，或调用 vfs_grep("/catalog/generic_npcs.tsv", ...)。',
  };
}

function compareIds(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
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

const APRIL_FOOLS_QUERY_RE = /愚人节|整活|大头|april/iu;

function isAprilFoolsEntry(entry: CharacterEntry): boolean {
  return (
    entry.specialTags?.includes('april_fools') === true ||
    entry.form?.includes('愚人节整活') === true
  );
}

function scoreCharacter(entry: CharacterEntry, query: string): number {
  let baseScore = 0;
  if (normalize(entry.name) === query) {
    baseScore = 3;
  } else if (entry.aliases.some((alias) => normalize(alias) === query)) {
    baseScore = 2;
  } else {
    const fields = [entry.id, entry.name, entry.form ?? '', ...entry.aliases];
    baseScore = fields.some((field) => normalize(field).includes(query)) ? 1 : 0;
  }
  if (baseScore === 0) return 0;
  if (
    isAprilFoolsEntry(entry) &&
    !APRIL_FOOLS_QUERY_RE.test(query) &&
    normalize(entry.id) !== query
  ) {
    return 0.5;
  }
  return baseScore;
}

function toCharacterHit(entry: CharacterEntry): CharacterHit {
  const hit: CharacterHit = { id: entry.id, name: entry.name, emotions: [...entry.emotions] };
  if (entry.form !== undefined) {
    hit.form = entry.form;
  }
  return hit;
}

export function searchCharacters(args: { query: string }, index: DirectorIndex): CharacterHit[] {
  const query = normalize(args.query);
  if (query.length === 0) {
    return [];
  }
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
        const demoted = isAprilFoolsEntry(entry) && !allowAprilFoolsBoost;
        scores.set(entry.id, demoted ? 0.5 : 2);
      }
    }
  }

  const ranked = [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((left, right) =>
      right.score !== left.score ? right.score - left.score : compareIds(left.id, right.id),
    )
    .slice(0, CHARACTER_LIMIT);

  const hits: CharacterHit[] = [];
  for (const entry of ranked) {
    const source = entriesById.get(entry.id);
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
  args: { region?: string; setting?: 'indoor' | 'outdoor'; keywords?: string[] },
  index: DirectorIndex,
): BackgroundHit[] {
  const region = normalize(args.region ?? '');
  const setting = args.setting;
  const keywords = dedupeNormalized(args.keywords);
  if (region.length === 0 && setting === undefined && keywords.length === 0) {
    return [];
  }

  const scored: { entry: BackgroundEntry; score: number }[] = [];
  for (const entry of index.backgrounds) {
    if (normalize(entry.id).includes('black')) {
      continue;
    }
    let score = 0;
    if (region.length > 0 && entry.region !== undefined) {
      if (normalize(entry.region).includes(region)) {
        score += 2;
      }
    }
    if (setting === 'indoor' && entry.indoor === true) {
      score += 2;
    }
    if (setting === 'outdoor' && entry.indoor === false) {
      score += 2;
    }
    for (const keyword of keywords) {
      if (entry.keywords.some((item) => normalize(item).includes(keyword))) {
        score += 1;
      }
    }
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  return scored
    .sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : compareIds(left.entry.id, right.entry.id),
    )
    .slice(0, BACKGROUND_LIMIT)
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

export function searchBgm(
  args: { mood: string; region?: string; intensity?: 1 | 2 | 3 },
  index: DirectorIndex,
): BgmHit[] {
  const moodTokens = dedupeNormalized(args.mood.split(/\s+/u));
  if (moodTokens.length === 0) {
    return [];
  }
  const region = normalize(args.region ?? '');

  const scored: { entry: BgmEntry; score: number }[] = [];
  for (const entry of index.bgms) {
    // 严格零 titleZh 权重偏置：仅按 moods / scenes / keywords / summary + region + intensity 打分
    let semanticScore = 0;
    for (const token of moodTokens) {
      if (entry.mood.some((item) => normalize(item).includes(token))) {
        semanticScore += 3;
      } else if (entry.scenes?.some((item) => normalize(item).includes(token))) {
        semanticScore += 2;
      } else if (entry.keywords?.some((item) => normalize(item).includes(token))) {
        semanticScore += 2;
      } else if (entry.summary !== undefined && normalize(entry.summary).includes(token)) {
        semanticScore += 1;
      }
    }
    if (semanticScore === 0) {
      continue;
    }
    let score = semanticScore;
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
    scored.push({ entry, score });
  }

  return scored
    .sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : compareIds(left.entry.key, right.entry.key),
    )
    .slice(0, BGM_LIMIT)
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

function toGenericNpcHit(entry: GenericNpcEntry, score: number): GenericNpcHit {
  return {
    packId: entry.packId,
    region: entry.region,
    role: entry.role,
    gender: entry.gender,
    ageGroup: entry.ageGroup,
    visualBrief: entry.visualBrief,
    score,
  };
}

export function searchGenericNpcs(
  args: { region?: string; role?: string; gender?: string; keywords?: string[] },
  index: DirectorIndex,
): GenericNpcHit[] {
  const pool = index.genericNpcs ?? [];
  const region = normalize(args.region ?? '');
  const role = normalize(args.role ?? '');
  const gender = normalizeGenderFilter(args.gender);
  const keywords = dedupeNormalized(args.keywords);
  if (region.length === 0 && role.length === 0 && gender.length === 0 && keywords.length === 0) {
    return [];
  }

  const scored: { entry: GenericNpcEntry; score: number }[] = [];
  for (const entry of pool) {
    let score = 0;
    let roleMatched = false;
    let regionMatched = false;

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
        entry.keywords.some((item) => normalize(item).includes(kw));
      if (hit) {
        score += 2;
        kwHits += 1;
      }
    }

    // 仅性别命中而所有实质筛选词（region/role/keywords）全部失配时不返回噪声结果
    const hasContentFilter = region.length > 0 || role.length > 0 || keywords.length > 0;
    if (hasContentFilter && !regionMatched && !roleMatched && kwHits === 0) {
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
    .slice(0, GENERIC_NPC_LIMIT)
    .map((item) => toGenericNpcHit(item.entry, item.score));
}

function toCgHit(entry: CgEntry, keywordHits: number, characterHits: number): CgHit {
  return {
    id: entry.id,
    keywords: [...entry.keywords],
    characters: [...entry.characters],
    keywordHits,
    characterHits,
  };
}

export function searchCg(
  args: { keywords: string[]; characters?: string[] },
  index: DirectorIndex,
): CgHit[] {
  const keywords = dedupeNormalized(args.keywords);
  const characters = dedupeNormalized(args.characters);

  const scored: { entry: CgEntry; keywordHits: number; characterHits: number }[] = [];
  for (const entry of index.cgs) {
    const keywordHits = keywords.filter((keyword) =>
      entry.keywords.some((item) => normalize(item).includes(keyword)),
    ).length;
    const characterHits = characters.filter((character) =>
      entry.characters.some((item) => normalize(item) === character),
    ).length;
    if (keywordHits === 0 && characterHits === 0) {
      continue;
    }
    scored.push({ entry, keywordHits, characterHits });
  }

  return scored
    .sort((left, right) => {
      if (right.keywordHits !== left.keywordHits) {
        return right.keywordHits - left.keywordHits;
      }
      if (right.characterHits !== left.characterHits) {
        return right.characterHits - left.characterHits;
      }
      return compareIds(left.entry.id, right.entry.id);
    })
    .slice(0, CG_LIMIT)
    .map((item) => toCgHit(item.entry, item.keywordHits, item.characterHits));
}

export function queryContext(
  args: { scope: 'history' | 'memory' | 'all'; query?: string },
  ctx: DirectorContextSnapshot,
): string[] {
  const source =
    args.scope === 'history'
      ? ctx.history
      : args.scope === 'memory'
        ? ctx.memory
        : [...ctx.history, ...ctx.memory];
  const query = normalize(args.query ?? '');
  const filtered =
    query.length === 0 ? source : source.filter((line) => normalize(line).includes(query));
  return filtered
    .slice(0, CONTEXT_LIMIT)
    .map((line) => (line.length > CONTEXT_LINE_CHARS ? line.slice(0, CONTEXT_LINE_CHARS) : line));
}

const SearchCharactersArgsSchema = z.object({ query: z.string() }).strict();
const SearchBackgroundsArgsSchema = z
  .object({
    region: z.string().optional(),
    setting: z.enum(['indoor', 'outdoor']).optional(),
    keywords: z.array(z.string()).optional(),
  })
  .strict();
const IntensitySchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const SearchBgmArgsSchema = z
  .object({
    mood: z.string(),
    region: z.string().optional(),
    intensity: IntensitySchema.optional(),
  })
  .strict();
const SearchGenericNpcsArgsSchema = z
  .object({
    region: z.string().optional(),
    role: z.string().optional(),
    gender: z.string().optional(),
    keywords: z.array(z.string()).optional(),
  })
  .strict();
const SearchCgArgsSchema = z
  .object({
    keywords: z.array(z.string()),
    characters: z.array(z.string()).optional(),
  })
  .strict();
const QueryContextArgsSchema = z
  .object({
    scope: z.enum(['history', 'memory', 'all']),
    query: z.string().optional(),
  })
  .strict();

export const ToolArgsSchemas: Record<ToolName, ZodType> = {
  search_characters: SearchCharactersArgsSchema,
  search_backgrounds: SearchBackgroundsArgsSchema,
  search_bgm: SearchBgmArgsSchema,
  search_generic_npcs: SearchGenericNpcsArgsSchema,
  search_cg: SearchCgArgsSchema,
  query_context: QueryContextArgsSchema,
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

/** zod 校验失败返回带字段级原因的可读错误（`invalid_args: ...`），便于模型自纠参数。 */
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
      const parsed = SearchCharactersArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return formatZodInvalidArgs(parsed.error);
      const hits = searchCharacters(parsed.data, deps.index);
      if (hits.length === 0 && parsed.data.query.trim().length > 0) {
        return { ok: true, result: buildCharacterZeroHitFallback(parsed.data.query, deps.index) };
      }
      const wbLabels = deps.worldbookPackLabels;
      if (wbLabels !== undefined) {
        const annotated = hits.map((hit) => {
          const badge = wbLabels[hit.id];
          if (!badge) return hit;
          return {
            ...hit,
            form: hit.form ? `${badge} ${hit.form}` : badge,
          };
        });
        return { ok: true, result: annotated };
      }
      return { ok: true, result: hits };
    }
    case 'search_backgrounds': {
      const parsed = SearchBackgroundsArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return formatZodInvalidArgs(parsed.error);
      const hits = searchBackgrounds(parsed.data, deps.index);
      const hasNonEmptyFilter =
        (parsed.data.region?.trim().length ?? 0) > 0 ||
        parsed.data.setting !== undefined ||
        (parsed.data.keywords?.some((k) => k.trim().length > 0) ?? false);
      if (hits.length === 0 && hasNonEmptyFilter) {
        return { ok: true, result: buildBackgroundZeroHitFallback(parsed.data, deps.index) };
      }
      return { ok: true, result: hits };
    }
    case 'search_bgm': {
      const parsed = SearchBgmArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return formatZodInvalidArgs(parsed.error);
      const hits = searchBgm(parsed.data, deps.index);
      if (hits.length === 0 && parsed.data.mood.trim().length > 0) {
        return { ok: true, result: buildBgmZeroHitFallback(parsed.data, deps.index) };
      }
      return { ok: true, result: hits };
    }
    case 'search_generic_npcs': {
      const parsed = SearchGenericNpcsArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return formatZodInvalidArgs(parsed.error);
      const hits = searchGenericNpcs(parsed.data, deps.index);
      const hasFilter =
        (parsed.data.region?.trim().length ?? 0) > 0 ||
        (parsed.data.role?.trim().length ?? 0) > 0 ||
        (parsed.data.gender?.trim().length ?? 0) > 0 ||
        (parsed.data.keywords?.some((k) => k.trim().length > 0) ?? false);
      if (hits.length === 0 && hasFilter) {
        return { ok: true, result: buildGenericNpcZeroHitFallback(parsed.data, deps.index) };
      }
      return { ok: true, result: hits };
    }
    case 'search_cg': {
      const parsed = SearchCgArgsSchema.safeParse(rawArgs);
      return parsed.success
        ? { ok: true, result: searchCg(parsed.data, deps.index) }
        : formatZodInvalidArgs(parsed.error);
    }
    case 'query_context': {
      const parsed = QueryContextArgsSchema.safeParse(rawArgs);
      return parsed.success
        ? { ok: true, result: queryContext(parsed.data, deps.context) }
        : formatZodInvalidArgs(parsed.error);
    }
    default:
      return { ok: false, error: 'unknown_tool' };
  }
}
