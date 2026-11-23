import { describe, expect, it } from 'vitest';
import {
  type BackgroundCandidate,
  type BackgroundContext,
  chooseBackground,
} from '../../src/core/stage/background-policy';

const INDOOR: BackgroundContext = { indoor: true };
const UNKNOWN: BackgroundContext = { indoor: null };

function candidate(
  id: string,
  score: number,
  extra: Partial<BackgroundCandidate> = {},
): BackgroundCandidate {
  return { id, score, ...extra };
}

describe('chooseBackground', () => {
  it('过滤 isBlack、空 id 与 black 命名，保留 blackboard 这类非分隔命名', () => {
    const decision = chooseBackground(
      [
        candidate('avg_bg_black', 100),
        candidate('bg_black_night', 90),
        candidate('', 80),
        candidate('bg-white', 70, { isBlack: true }),
        candidate('blackboard', 20),
        candidate('bg-normal', 5),
      ],
      UNKNOWN,
    );

    expect(decision.chosen).toBe('blackboard');
    expect(decision.level).toBe('exact');
    expect(decision.ranked).toEqual(['blackboard', 'bg-normal']);
  });

  it('室内匹配 +20、相反 -30、未知不加不减', () => {
    const decision = chooseBackground(
      [
        candidate('bg-indoor', 10, { indoor: true }),
        candidate('bg-outdoor', 40, { indoor: false }),
        candidate('bg-unknown', 25),
      ],
      INDOOR,
    );

    expect(decision.ranked).toEqual(['bg-indoor', 'bg-unknown', 'bg-outdoor']);
    expect(decision.chosen).toBe('bg-indoor');
    expect(decision.level).toBe('exact');
  });

  it('室内相反惩罚可把最高分压到负值 → generic', () => {
    const decision = chooseBackground([candidate('bg-indoor', 10, { indoor: true })], {
      indoor: false,
      genericFallback: 'bg-generic',
    });
    expect(decision.chosen).toBe('bg-generic');
    expect(decision.level).toBe('generic');
  });

  it('并列时按基础分降序再按 id 字典序', () => {
    const decision = chooseBackground(
      [
        candidate('bg-zeta', 15),
        candidate('bg-alpha', 15),
        candidate('bg-beta', 20),
        candidate('bg-other', 20),
      ],
      UNKNOWN,
    );
    expect(decision.ranked.slice(0, 2)).toEqual(['bg-beta', 'bg-other']);
    expect(decision.chosen).toBe('bg-beta');
  });

  it('无候选：有 fallback 用 generic，否则 none', () => {
    const generic = chooseBackground([], { indoor: null, genericFallback: 'bg-generic' });
    expect(generic).toMatchObject({
      chosen: 'bg-generic',
      level: 'generic',
      ranked: ['bg-generic'],
    });

    const none = chooseBackground([], UNKNOWN);
    expect(none).toMatchObject({ chosen: null, level: 'none', ranked: [] });
  });

  it('全被过滤时也走 generic / none', () => {
    expect(
      chooseBackground([candidate('bg_black', 100), candidate('', 50)], {
        indoor: null,
        genericFallback: 'bg-generic',
      }).level,
    ).toBe('generic');
    expect(chooseBackground([candidate('bg_black', 100)], UNKNOWN).level).toBe('none');
  });

  it('最高分 ≥ 阈值（默认 10）为 exact，否则 approx', () => {
    expect(chooseBackground([candidate('bg-a', 10)], UNKNOWN).level).toBe('exact');
    expect(chooseBackground([candidate('bg-a', 9.99)], UNKNOWN).level).toBe('approx');
    expect(chooseBackground([candidate('bg-a', 9.99)], UNKNOWN, { threshold: 5 }).level).toBe(
      'exact',
    );
    expect(chooseBackground([candidate('bg-a', 4)], UNKNOWN, { threshold: 5 }).level).toBe(
      'approx',
    );
  });

  it('ranked 只返回前 5 个且含最终入选', () => {
    const candidates = Array.from({ length: 8 }, (_, index) =>
      candidate(`bg-${String.fromCharCode(97 + index)}`, 100 - index),
    );
    const decision = chooseBackground(candidates, UNKNOWN);
    expect(decision.ranked).toHaveLength(5);
    expect(decision.ranked[0]).toBe(decision.chosen);
    expect(decision.ranked).toEqual(['bg-a', 'bg-b', 'bg-c', 'bg-d', 'bg-e']);
  });

  it('输入数组不被排序或修改', () => {
    const candidates = [candidate('bg-z', 1), candidate('bg-a', 2)];
    const before = candidates.map((entry) => entry.id);
    chooseBackground(candidates, UNKNOWN);
    expect(candidates.map((entry) => entry.id)).toEqual(before);
  });
});
