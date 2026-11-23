import { describe, expect, it } from 'vitest';
import { normalizeCard } from '../../src/core/card/normalize-card';
import { makeSyntheticCard } from '../fixtures/build-synthetic-card';

describe('normalizeCard', () => {
  it('V1 扁平字段可归一化', () => {
    const card = normalizeCard({
      name: 'V1 卡',
      description: '描述',
      first_mes: '开场',
      creator: 'me',
      character_version: '1.0',
    });

    expect(card.name).toBe('V1 卡');
    expect(card.firstMessage).toBe('开场');
    expect(card.characterBook).toBeNull();
    expect(card.raw).toBeDefined();
  });

  it('V3 {spec,data} 可归一化', () => {
    const card = normalizeCard(makeSyntheticCard());

    expect(card.name).toBe('合成干员');
    expect(card.firstMessage).toBe('博士，测试开始。');
    expect(card.alternateGreetings).toEqual(['备用开场一', '备用开场二']);
    expect(card.worldbookName).toBe('测试世界书');
    expect(card.creatorNotes).toBe('仅用于测试。');
    expect(card.characterVersion).toBe('0.0.1');
  });

  it('character_book.entries 为对象时转成数组', () => {
    const card = normalizeCard(makeSyntheticCard());

    expect(card.characterBook).not.toBeNull();
    expect(card.characterBook?.entries).toHaveLength(2);
    expect(card.characterBook?.entries[0]?.keys).toEqual(['博士']);
    expect(card.characterBook?.entries[1]?.enabled).toBe(false);
  });

  it('tavern_helper.scripts 的 folder 会被递归展平', () => {
    const card = normalizeCard(makeSyntheticCard());

    expect(card.helperScripts.map((script) => script.id)).toEqual(['s1', 's2', 's3']);
    expect(card.helperScripts[0]?.content).toBe('console.log(1);');
    expect(card.helperScripts[1]?.enabled).toBe(false);
  });

  it('坏输入不抛异常并保留 raw', () => {
    for (const bad of [null, undefined, 42, 'not a card', [], { data: 123 }]) {
      const card = normalizeCard(bad);
      expect(card.name).toBe('');
      expect(card.firstMessage).toBe('');
      expect(card.alternateGreetings).toEqual([]);
      expect(card.helperScripts).toEqual([]);
      expect(card.raw).toBe(bad);
    }
  });

  it('TavernHelper_scripts 仅作为旧卡回退', () => {
    const card = normalizeCard({
      data: {
        name: '旧卡',
        extensions: {
          TavernHelper_scripts: [{ id: 'legacy', name: '旧脚本', content: 'x();' }],
        },
      },
    });

    expect(card.helperScripts).toHaveLength(1);
    expect(card.helperScripts[0]?.id).toBe('legacy');
  });

  describe('regex_scripts 脚本名键名兼容', () => {
    it('同时存在时优先 scriptName', () => {
      const card = normalizeCard({
        data: {
          extensions: {
            regex_scripts: [{ id: 'r1', scriptName: '现代名', script_name: '旧名' }],
          },
        },
      });

      expect(card.regexScripts[0]?.scriptName).toBe('现代名');
    });

    it('仅存在 script_name 时回退取值', () => {
      const card = normalizeCard({
        data: {
          extensions: {
            regex_scripts: [{ id: 'r2', script_name: '旧名' }],
          },
        },
      });

      expect(card.regexScripts[0]?.scriptName).toBe('旧名');
    });

    it('两者都缺失时为 null', () => {
      const card = normalizeCard({
        data: {
          extensions: {
            regex_scripts: [{ id: 'r3' }],
          },
        },
      });

      expect(card.regexScripts[0]?.scriptName).toBeNull();
    });

    it('scriptName 为纯空白时回退 script_name', () => {
      const card = normalizeCard({
        data: {
          extensions: {
            regex_scripts: [{ id: 'r4', scriptName: '   ', script_name: 'X' }],
          },
        },
      });

      expect(card.regexScripts[0]?.scriptName).toBe('X');
    });

    it('两个键均为纯空白时为 null', () => {
      const card = normalizeCard({
        data: {
          extensions: {
            regex_scripts: [{ id: 'r5', scriptName: '   ', script_name: '  ' }],
          },
        },
      });

      expect(card.regexScripts[0]?.scriptName).toBeNull();
    });
  });
});
