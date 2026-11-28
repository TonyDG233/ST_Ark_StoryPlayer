/**
 * 导演层 5 个只读内存检索工具：纯函数、线性扫描、确定性排序。
 * 不访问宿主状态，不联网；同一入参与索引多次调用结果深相等。
 */

import { type ZodType, z } from 'zod';
import type {
  BackgroundEntry,
  BgmEntry,
  CgEntry,
  CharacterEntry,
  DirectorContextSnapshot,
  DirectorIndex,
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
const CG_LIMIT = 5;
const CONTEXT_LIMIT = 5;
const CONTEXT_LINE_CHARS = 200;

function normalize(value: string): string {
  return value.trim().toLowerCase();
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
  return hit;
}

export function searchCharacters(args: { query: string }, index: DirectorIndex): CharacterHit[] {
  const query = normalize(args.query);
  if (query.length === 0) {
    return [];
  }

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
  return hit;
}

export function searchBgm(
  args: { mood: string; region?: string; intensity?: 1 | 2 | 3 },
  index: DirectorIndex,
): BgmHit[] {
  const mood = normalize(args.mood);
  if (mood.length === 0) {
    return [];
  }
  const region = normalize(args.region ?? '');

  const scored: { entry: BgmEntry; score: number }[] = [];
  for (const entry of index.bgms) {
    const moodHit = entry.mood.some((item) => normalize(item).includes(mood));
    if (!moodHit) {
      continue;
    }
    let score = 0;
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
  deps: { index: DirectorIndex; context: DirectorContextSnapshot },
): ToolRunResult {
  switch (name) {
    case 'search_characters': {
      const parsed = SearchCharactersArgsSchema.safeParse(rawArgs);
      return parsed.success
        ? { ok: true, result: searchCharacters(parsed.data, deps.index) }
        : formatZodInvalidArgs(parsed.error);
    }
    case 'search_backgrounds': {
      const parsed = SearchBackgroundsArgsSchema.safeParse(rawArgs);
      return parsed.success
        ? { ok: true, result: searchBackgrounds(parsed.data, deps.index) }
        : formatZodInvalidArgs(parsed.error);
    }
    case 'search_bgm': {
      const parsed = SearchBgmArgsSchema.safeParse(rawArgs);
      return parsed.success
        ? { ok: true, result: searchBgm(parsed.data, deps.index) }
        : formatZodInvalidArgs(parsed.error);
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
