import { describe, expect, it } from 'vitest';
import {
  queryContext,
  runTool,
  searchBackgrounds,
  searchBgm,
  searchCg,
  searchCharacters,
} from '../../src/core/director/tools';
import type { DirectorIndex } from '../../src/core/director/types';
import { makeDirectorContext, makeDirectorIndex } from '../fixtures/synthetic/director';

const INDEX = makeDirectorIndex();
const CONTEXT = makeDirectorContext();

function ids<T extends { id: string }>(hits: readonly T[]): string[] {
  return hits.map((hit) => hit.id);
}

describe('searchCharacters', () => {
  it('精确名得分 3，优先于别名与子串命中', () => {
    const hits = searchCharacters({ query: '贝塔' }, INDEX);
    expect(hits).toEqual([{ id: 'char-b', name: '贝塔', form: '术师', emotions: ['normal'] }]);
  });

  it('别名展开：共享同一别名的条目一并命中，并按 id 字典序并列', () => {
    const hits = searchCharacters({ query: 'Alpha' }, INDEX);
    expect(ids(hits)).toEqual(['char-a', 'char-d']);
    expect(hits[0]?.emotions).toEqual(['normal', 'smile']);
    expect(hits[1]?.form).toBe('重装');
  });

  it('查询先 trim 并小写，别名大小写不敏感', () => {
    expect(searchCharacters({ query: '  ALPHA  ' }, INDEX)).toEqual(
      searchCharacters({ query: 'Alpha' }, INDEX),
    );
  });

  it('子串命中 name/id/form/aliases 任一即可', () => {
    expect(ids(searchCharacters({ query: '尔' }, INDEX))).toEqual(['char-a', 'char-d']);
    expect(ids(searchCharacters({ query: 'GAM' }, INDEX))).toEqual(['char-c']);
    const single: DirectorIndex = makeDirectorIndex({
      characters: [{ id: 'char-only', name: '甲', form: '近卫', aliases: [], emotions: [] }],
      backgrounds: [],
      bgms: [],
      cgs: [],
    });
    expect(ids(searchCharacters({ query: '近卫' }, single))).toEqual(['char-only']);
  });

  it('精确名 3 分排在子串 1 分之前', () => {
    const index: DirectorIndex = makeDirectorIndex({
      characters: [
        { id: 'char-sub', name: '甲', form: '目标形态', aliases: [], emotions: [] },
        { id: 'char-exact', name: '目标', aliases: [], emotions: [] },
      ],
    });
    expect(ids(searchCharacters({ query: '目标' }, index))).toEqual(['char-exact', 'char-sub']);
  });

  it('超过 12 个同分候选时按 id 字典序取前 12', () => {
    const characters = Array.from({ length: 15 }, (_, position) => ({
      id: `char-t${String(position + 1).padStart(2, '0')}`,
      name: `重复${position + 1}`,
      aliases: ['dup'],
      emotions: [],
    }));
    const hits = searchCharacters(
      { query: 'Dup' },
      makeDirectorIndex({ characters, backgrounds: [], bgms: [], cgs: [] }),
    );
    expect(hits).toHaveLength(12);
    expect(ids(hits)).toEqual(
      Array.from({ length: 12 }, (_, idx) => `char-t${String(idx + 1).padStart(2, '0')}`),
    );
  });

  it('无命中返回空数组，空查询同样返回空数组', () => {
    expect(searchCharacters({ query: '不存在' }, INDEX)).toEqual([]);
    expect(searchCharacters({ query: '   ' }, INDEX)).toEqual([]);
  });

  it('结果与索引顺序无关且两次调用深相等', () => {
    const shuffled = makeDirectorIndex({
      characters: [...INDEX.characters].reverse(),
    });
    const first = searchCharacters({ query: 'Alpha' }, INDEX);
    const second = searchCharacters({ query: 'Alpha' }, INDEX);
    expect(second).toEqual(first);
    expect(searchCharacters({ query: 'Alpha' }, shuffled)).toEqual(first);
  });
});

describe('searchBackgrounds', () => {
  it('无 region / setting / 关键词时返回空', () => {
    expect(searchBackgrounds({}, INDEX)).toEqual([]);
    expect(searchBackgrounds({ keywords: [] }, INDEX)).toEqual([]);
    expect(searchBackgrounds({ region: '   ' }, INDEX)).toEqual([]);
  });

  it('region 子串命中 +2，未命中 region 的候选不计分', () => {
    const hits = searchBackgrounds({ region: '城邦' }, INDEX);
    expect(ids(hits)).toEqual(['bg-city-day', 'bg-city-night', 'bg-room']);
    expect(hits.map((hit) => hit.score)).toEqual([2, 2, 2]);
  });

  it('关键词每个命中 +1，与 region 分数累加后降序', () => {
    const hits = searchBackgrounds({ region: '城邦', keywords: ['街道'] }, INDEX);
    expect(ids(hits)).toEqual(['bg-city-day', 'bg-city-night', 'bg-room']);
    expect(hits.map((hit) => hit.score)).toEqual([3, 3, 2]);
  });

  it('setting=indoor 只认 indoor===true，并叠加关键词分', () => {
    const hits = searchBackgrounds({ setting: 'indoor', keywords: ['房间'] }, INDEX);
    expect(hits).toEqual([
      {
        id: 'bg-room',
        region: '城邦',
        indoor: true,
        timeOfDay: 'night',
        score: 3,
      },
    ]);
  });

  it('setting=outdoor 匹配 indoor===false', () => {
    const hits = searchBackgrounds({ setting: 'outdoor', keywords: ['树'] }, INDEX);
    expect(ids(hits)).toEqual(['bg-forest', 'bg-city-day', 'bg-city-night']);
    expect(hits.map((hit) => hit.score)).toEqual([3, 2, 2]);
  });

  it('过滤 id 中含 black 的候选（含 blacktop）', () => {
    expect(searchBackgrounds({ keywords: ['黑'] }, INDEX)).toEqual([]);
  });

  it('Top 15：同分候选按 id 字典序截断', () => {
    const backgrounds = Array.from({ length: 18 }, (_, position) => ({
      id: `bg-m${String(position + 1).padStart(2, '0')}`,
      indoor: false,
      keywords: ['多'],
    }));
    const hits = searchBackgrounds(
      { keywords: ['多'] },
      makeDirectorIndex({ backgrounds, characters: [], bgms: [], cgs: [] }),
    );
    expect(hits).toHaveLength(15);
    expect(ids(hits)).toEqual(
      Array.from({ length: 15 }, (_, idx) => `bg-m${String(idx + 1).padStart(2, '0')}`),
    );
  });

  it('重复关键词只计一次，结果确定性', () => {
    const args = { region: '城邦', keywords: ['街道', '街道'] };
    const first = searchBackgrounds(args, INDEX);
    expect(first.map((hit) => hit.score)).toEqual([3, 3, 2]);
    expect(searchBackgrounds(args, INDEX)).toEqual(first);
  });
});

describe('searchBgm', () => {
  it('mood 未命中返回空，mood 命中可子串匹配', () => {
    expect(searchBgm({ mood: 'epic' }, INDEX)).toEqual([]);
    expect(searchBgm({ mood: 'batt' }, INDEX).map((hit) => hit.key)).toEqual(['bgm-battle']);
  });

  it('mood +3、region +2、intensity 相等 +2、相邻 +1 累加', () => {
    const hits = searchBgm({ mood: 'calm', region: '城邦', intensity: 2 }, INDEX);
    expect(hits.map((hit) => hit.key)).toEqual(['bgm-city', 'bgm-forest']);
    expect(hits.map((hit) => hit.score)).toEqual([6, 5]);
  });

  it('intensity 相差 2 不加分，但 mood 命中仍保留候选', () => {
    const hits = searchBgm({ mood: 'calm', intensity: 3 }, INDEX);
    expect(hits.map((hit) => hit.key)).toEqual(['bgm-forest', 'bgm-city']);
    expect(hits.map((hit) => hit.score)).toEqual([4, 3]);
  });

  it('Top 15：同分按 key 字典序截断', () => {
    const bgms = Array.from({ length: 18 }, (_, position) => ({
      key: `bgm-x${String(position + 1).padStart(2, '0')}`,
      mood: ['dup'],
      intensity: 2 as const,
    }));
    const hits = searchBgm(
      { mood: 'dup' },
      makeDirectorIndex({ bgms, characters: [], backgrounds: [], cgs: [] }),
    );
    expect(hits).toHaveLength(15);
    expect(hits.map((hit) => hit.key)).toEqual(
      Array.from({ length: 15 }, (_, idx) => `bgm-x${String(idx + 1).padStart(2, '0')}`),
    );
  });

  it('两次调用深相等', () => {
    const args = { mood: 'calm', region: '城邦', intensity: 1 as const };
    expect(searchBgm(args, INDEX)).toEqual(searchBgm(args, INDEX));
  });
});

describe('searchCg', () => {
  it('关键词命中数优先，其次角色交集数，最后 id 字典序', () => {
    const hits = searchCg({ keywords: ['黎明', '广场'], characters: ['char-b'] }, INDEX);
    expect(ids(hits)).toEqual(['cg-dawn', 'cg-dawn-solo', 'cg-night']);
    expect(hits.map((hit) => hit.keywordHits)).toEqual([2, 1, 0]);
    expect(hits.map((hit) => hit.characterHits)).toEqual([1, 0, 1]);
  });

  it('仅给 characters 时按交集命中，关键词全 0', () => {
    const hits = searchCg({ keywords: [], characters: ['char-a'] }, INDEX);
    expect(ids(hits)).toEqual(['cg-alone', 'cg-dawn', 'cg-dawn-solo']);
    expect(hits.map((hit) => hit.keywordHits)).toEqual([0, 0, 0]);
  });

  it('仅给 keywords 时不返回零关键词零角色的条目', () => {
    expect(ids(searchCg({ keywords: ['黎明'] }, INDEX))).toEqual(['cg-dawn', 'cg-dawn-solo']);
  });

  it('关键词无交集且未给 characters 时返回空', () => {
    expect(searchCg({ keywords: ['不存在'] }, INDEX)).toEqual([]);
  });

  it('Top 5：同分按 id 字典序截断', () => {
    const cgs = Array.from({ length: 7 }, (_, position) => ({
      id: `cg-x${position + 1}`,
      keywords: ['k'],
      characters: [],
    }));
    const hits = searchCg(
      { keywords: ['k'] },
      makeDirectorIndex({ cgs, characters: [], backgrounds: [], bgms: [] }),
    );
    expect(ids(hits)).toEqual(['cg-x1', 'cg-x2', 'cg-x3', 'cg-x4', 'cg-x5']);
  });

  it('结果确定性', () => {
    const args = { keywords: ['黎明'], characters: ['char-a'] };
    expect(searchCg(args, INDEX)).toEqual(searchCg(args, INDEX));
  });
});

describe('queryContext', () => {
  it('scope 决定来源，all 按 history → memory 顺序拼接', () => {
    expect(queryContext({ scope: 'history' }, CONTEXT)).toHaveLength(3);
    expect(queryContext({ scope: 'memory' }, CONTEXT)).toHaveLength(2);
    expect(queryContext({ scope: 'all' }, CONTEXT)).toEqual([
      '合成历史：阿尔法出场。',
      '合成历史：贝塔离开。',
      '合成历史：无关占位行。',
      '合成记忆：伽马。',
      '合成记忆：无关占位行。',
    ]);
  });

  it('query 做小写子串过滤，不跨行拼接', () => {
    expect(queryContext({ scope: 'all', query: '阿尔法' }, CONTEXT)).toEqual([
      '合成历史：阿尔法出场。',
    ]);
    expect(queryContext({ scope: 'all', query: '无关' }, CONTEXT)).toEqual([
      '合成历史：无关占位行。',
      '合成记忆：无关占位行。',
    ]);
  });

  it('最多返回 5 行', () => {
    const context = makeDirectorContext({
      history: ['一', '二', '三', '四'],
      memory: ['五', '六', '七', '八'],
    });
    expect(queryContext({ scope: 'all' }, context)).toEqual(['一', '二', '三', '四', '五']);
  });

  it('单行截断到 200 字符，且不改写未超长行', () => {
    const long = '甲'.repeat(250);
    const context = makeDirectorContext({ history: ['  保留空格  ', long], memory: [] });
    const lines = queryContext({ scope: 'history' }, context);
    expect(lines[0]).toBe('  保留空格  ');
    expect(lines[1]).toHaveLength(200);
    expect(lines[1]).toBe('甲'.repeat(200));
  });

  it('空查询等价于不过滤，结果确定性', () => {
    const args = { scope: 'all' as const };
    const first = queryContext(args, CONTEXT);
    expect(queryContext(args, CONTEXT)).toEqual(first);
    expect(queryContext({ scope: 'all', query: '   ' }, CONTEXT)).toEqual(first);
  });
});

describe('runTool', () => {
  const deps = { index: INDEX, context: CONTEXT };

  it('非法参数返回带字段原因的 invalid_args 错误', () => {
    const cases = [
      runTool('search_characters', {}, deps),
      runTool('search_characters', { query: 42 }, deps),
      runTool('search_characters', { query: 'a', extra: 1 }, deps),
      runTool('query_context', { scope: 'world' }, deps),
      runTool('search_bgm', { mood: 'calm', intensity: 4 }, deps),
    ];
    for (const outcome of cases) {
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error.startsWith('invalid_args')).toBe(true);
        expect(outcome.error.length).toBeGreaterThan('invalid_args'.length);
      }
    }
  });

  it('合法参数返回 ok 与对应工具结果', () => {
    const characters = runTool('search_characters', { query: '贝塔' }, deps);
    expect(characters).toEqual({
      ok: true,
      result: [{ id: 'char-b', name: '贝塔', form: '术师', emotions: ['normal'] }],
    });

    expect(runTool('search_backgrounds', {}, deps)).toEqual({ ok: true, result: [] });
    expect(runTool('search_cg', { keywords: ['黎明'] }, deps).ok).toBe(true);
    expect(runTool('query_context', { scope: 'memory' }, deps)).toEqual({
      ok: true,
      result: ['合成记忆：伽马。', '合成记忆：无关占位行。'],
    });
  });

  it('相同入参两次调用结果深相等', () => {
    const args = { region: '城邦', keywords: ['街道'] };
    expect(runTool('search_backgrounds', args, deps)).toEqual(
      runTool('search_backgrounds', args, deps),
    );
  });
});
