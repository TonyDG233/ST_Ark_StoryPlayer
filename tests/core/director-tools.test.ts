import { describe, expect, it } from 'vitest';
import {
  runTool,
  searchBackgrounds,
  searchBgm,
  searchCharacters,
  searchSfx,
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

  it('默认截断至 10 条，支持 limit 参数最高至 15 条', () => {
    const characters = Array.from({ length: 18 }, (_, position) => ({
      id: `char-t${String(position + 1).padStart(2, '0')}`,
      name: `重复${position + 1}`,
      aliases: ['dup'],
      emotions: [],
    }));
    const idx = makeDirectorIndex({ characters, backgrounds: [], bgms: [] });
    const defaultHits = searchCharacters({ query: 'Dup' }, idx);
    expect(defaultHits).toHaveLength(10);
    expect(ids(defaultHits)).toEqual(
      Array.from({ length: 10 }, (_, i) => `char-t${String(i + 1).padStart(2, '0')}`),
    );
    expect(searchCharacters({ query: 'Dup', limit: 15 }, idx)).toHaveLength(15);
    expect(searchCharacters({ query: 'Dup', limit: 99 }, idx)).toHaveLength(15);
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

  it('无 keywords 时仅凭 region 子串命中 +2', () => {
    const hits = searchBackgrounds({ region: '城邦' }, INDEX);
    expect(ids(hits)).toEqual(['bg-city-day', 'bg-city-night', 'bg-room']);
    expect(hits.map((hit) => hit.score)).toEqual([2, 2, 2]);
  });

  it('传入 keywords 时关键词权重（+4）压过 region/setting（+1），且关键词 0 命中必须剔除防污染', () => {
    const hits = searchBackgrounds({ region: '城邦', keywords: ['街道'] }, INDEX);
    expect(ids(hits)).toEqual(['bg-city-day', 'bg-city-night']);
    expect(hits.map((hit) => hit.score)).toEqual([5, 5]);

    // 传入 setting=outdoor + 0 命中关键词 "山丘"：不得靠 outdoor 混分返回噪声，必须返回空以触发零命中纠偏
    expect(searchBackgrounds({ setting: 'outdoor', keywords: ['山丘'] }, INDEX)).toEqual([]);
  });

  it('setting=indoor 与 keywords 叠加计分（关键词 +4 + indoor +1 = 5）', () => {
    const hits = searchBackgrounds({ setting: 'indoor', keywords: ['房间'] }, INDEX);
    expect(hits).toEqual([
      {
        id: 'bg-room',
        region: '城邦',
        indoor: true,
        timeOfDay: 'night',
        score: 5,
      },
    ]);
  });

  it('setting=outdoor 与 keywords 叠加计分（只返回真正命中关键词的场景）', () => {
    const hits = searchBackgrounds({ setting: 'outdoor', keywords: ['树'] }, INDEX);
    expect(ids(hits)).toEqual(['bg-forest']);
    expect(hits.map((hit) => hit.score)).toEqual([5]);
  });

  it('不再硬过滤 black 背景：显式搜黑/暗可命中，常规搜索仅作次级靠后', () => {
    const darkHits = searchBackgrounds({ keywords: ['黑'] }, INDEX);
    expect(darkHits.some((h) => h.id.includes('black'))).toBe(true);
  });

  it('默认截断至 10 条，支持 limit 参数最高 15 条', () => {
    const backgrounds = Array.from({ length: 18 }, (_, position) => ({
      id: `bg-m${String(position + 1).padStart(2, '0')}`,
      indoor: false,
      keywords: ['多'],
    }));
    const idx = makeDirectorIndex({ backgrounds, characters: [], bgms: [] });
    const hits = searchBackgrounds({ keywords: ['多'] }, idx);
    expect(hits).toHaveLength(10);
    expect(searchBackgrounds({ keywords: ['多'], limit: 15 }, idx)).toHaveLength(15);
  });

  it('重复关键词只计一次，结果确定性', () => {
    const args = { region: '城邦', keywords: ['街道', '街道'] };
    const first = searchBackgrounds(args, INDEX);
    expect(first.map((hit) => hit.score)).toEqual([5, 5]);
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

  it('默认 Top 10，支持 limit 最高 15：同分按 key 字典序截断', () => {
    const bgms = Array.from({ length: 18 }, (_, position) => ({
      key: `bgm-x${String(position + 1).padStart(2, '0')}`,
      mood: ['dup'],
      intensity: 2 as const,
    }));
    const idx = makeDirectorIndex({ bgms, characters: [], backgrounds: [] });
    expect(searchBgm({ mood: 'dup' }, idx)).toHaveLength(10);
    expect(searchBgm({ mood: 'dup', limit: 15 }, idx)).toHaveLength(15);
  });

  it('两次调用深相等', () => {
    const args = { mood: 'calm', region: '城邦', intensity: 1 as const };
    expect(searchBgm(args, INDEX)).toEqual(searchBgm(args, INDEX));
  });

  it('过滤 summary 末尾“忌用于…”反面命中，并支持常见中文氛围同义词扩展', () => {
    const bgmIdx = makeDirectorIndex({
      bgms: [
        {
          key: 'bgm-battle-fierce',
          mood: ['压迫', '激战'],
          intensity: 3,
          summary: '高能重鼓与电子低音轰鸣，适合惨烈交锋；忌用于平静日常或轻松喜剧。',
        },
        {
          key: 'bgm-peaceful-garden',
          mood: ['舒缓', '静谧'],
          intensity: 1,
          summary: '轻柔钢琴与弦乐铺陈，适合安宁闲谈；忌用于血腥交火。',
        },
        {
          key: 'bgm-melancholy',
          mood: ['哀婉', '凄美'],
          intensity: 1,
          summary: '独奏大提琴与低回木管，适合离别追忆；忌用于欢脱喜剧。',
        },
      ],
      characters: [],
      backgrounds: [],
    });

    const calmHits = searchBgm({ mood: '平静', intensity: 1 }, bgmIdx);
    expect(calmHits.map((h) => h.key)).toEqual(['bgm-peaceful-garden']);

    const sadHits = searchBgm({ mood: '悲伤' }, bgmIdx);
    expect(sadHits.map((h) => h.key)).toEqual(['bgm-melancholy']);

    const comedyHits = searchBgm({ mood: '喜剧' }, bgmIdx);
    expect(comedyHits).toEqual([]);
  });
});

describe('searchSfx', () => {
  const sfxIndex: DirectorIndex = makeDirectorIndex({
    sfx: [
      {
        key: 'p_imp_explode_h',
        category: 'combat',
        intensity: 'intense',
        isLoop: false,
        durationMs: 1800,
        nameZh: '剧烈爆炸',
        scenes: ['爆炸', '炮击'],
        keywords: ['爆破', '轰鸣'],
      },
      {
        key: 'd_gen_walk_n',
        category: 'move',
        intensity: 'calm',
        isLoop: false,
        durationMs: 1200,
        nameZh: '常规脚步声',
        scenes: ['走路', '脚步'],
        keywords: ['步行'],
      },
      {
        key: 'd_amb_rain',
        category: 'env',
        intensity: 'calm',
        isLoop: true,
        durationMs: 14000,
        nameZh: '持续雨声',
        scenes: ['雨夜', '户外'],
        keywords: ['下雨'],
      },
    ],
  });

  it('支持单关键词、分类、强度与循环筛选', () => {
    const exp = searchSfx({ query: '爆炸' }, sfxIndex);
    expect(exp.map((h) => h.key)).toEqual(['p_imp_explode_h']);
    const loopEnv = searchSfx({ category: 'env', isLoopable: true }, sfxIndex);
    expect(loopEnv.map((h) => h.key)).toEqual(['d_amb_rain']);
  });

  it('runTool 支持 queries 批量检索并输出紧凑单行 | 格式', () => {
    const res = runTool(
      'search_sfx',
      { queries: ['爆炸', '脚步'] },
      { index: sfxIndex, context: CONTEXT },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      const payload = res.result as { results: Record<string, string[]> };
      expect(payload.results['爆炸']?.[0]).toBe(
        'p_imp_explode_h | combat | intense | once | 剧烈爆炸 | 爆炸/炮击',
      );
      expect(payload.results['脚步']?.[0]).toBe(
        'd_gen_walk_n | move | calm | once | 常规脚步声 | 走路/脚步',
      );
    }
  });
});

describe('runTool', () => {
  const deps = { index: INDEX, context: CONTEXT };

  it('真正类型非法参数返回带字段原因的 invalid_args 错误；未知多余参数 .strip() 静默忽略并附 ignoredFields', () => {
    const badCases = [
      runTool('search_characters', {}, deps),
      runTool('search_characters', { query: 42 }, deps),
      runTool('search_bgm', { mood: 'calm', intensity: 4 }, deps),
    ];
    for (const outcome of badCases) {
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error.startsWith('invalid_args')).toBe(true);
        expect(outcome.error.length).toBeGreaterThan('invalid_args'.length);
      }
    }

    // 多余未知参数不再整次报错，返回 hits + ignoredFields
    const stripped = runTool('search_characters', { query: '贝塔', extra: 1, foo: 'bar' }, deps);
    expect(stripped).toEqual({
      ok: true,
      result: {
        hits: ['char-b | 贝塔 | 术师 | normal'],
        ignoredFields: ['extra', 'foo'],
      },
    });
  });

  it('合法参数返回 ok 与紧凑单行 | 分隔结果（无 JSON 键壳、无 score）', () => {
    const characters = runTool('search_characters', { query: '贝塔' }, deps);
    expect(characters).toEqual({
      ok: true,
      result: ['char-b | 贝塔 | 术师 | normal'],
    });

    expect(runTool('search_backgrounds', {}, deps)).toEqual({ ok: true, result: [] });
    const bgRes = runTool('search_backgrounds', { region: '城邦', keywords: ['街道'] }, deps);
    expect(bgRes.ok).toBe(true);
    if (bgRes.ok) {
      expect(bgRes.result).toEqual([
        'bg-city-day | 城邦 | outdoor | day | -',
        'bg-city-night | 城邦 | outdoor | night | -',
      ]);
    }
  });

  it('相同入参两次调用结果深相等', () => {
    const args = { region: '城邦', keywords: ['街道'] };
    expect(runTool('search_backgrounds', args, deps)).toEqual(
      runTool('search_backgrounds', args, deps),
    );
  });
});
