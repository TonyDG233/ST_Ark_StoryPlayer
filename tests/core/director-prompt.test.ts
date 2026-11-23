import { describe, expect, it } from 'vitest';
import {
  buildDirectorPrompt,
  buildRepairHint,
  MAX_TOOL_TURNS,
} from '../../src/core/director/prompt';

const ALL_TOOL_NAMES = [
  'search_characters',
  'search_backgrounds',
  'search_bgm',
  'search_cg',
  'query_context',
];

const ALLOWED_ASSETS = {
  backgrounds: ['bg-city-day', 'bg-forest'],
  portraits: ['char-a', 'char-b'],
  bgms: ['bgm-city'],
};

describe('buildDirectorPrompt', () => {
  it('Gear 0 不提供任何工具，并要求仅输出单行 JSONL 标注', () => {
    const prompt = buildDirectorPrompt({ gear: 0, turn: 0, hasToolResults: false });
    expect(prompt.toolNames).toEqual([]);
    expect(prompt.system).toContain('单行 JSONL 标注');
    expect(prompt.userHint).toBeNull();
  });

  it('Gear 1 首轮开放全部 5 个工具，并声明白名单与只读约束', () => {
    const prompt = buildDirectorPrompt({
      gear: 1,
      turn: 0,
      hasToolResults: false,
      allowedAssets: ALLOWED_ASSETS,
    });
    expect(prompt.toolNames).toEqual(ALL_TOOL_NAMES);
    expect(prompt.system).toContain('只允许引用工具返回');
    expect(prompt.system).toContain('bg-forest');
    expect(prompt.system).toContain('char-b');
    expect(prompt.system).toContain('bgm-city');
    expect(prompt.userHint).toBeNull();
    expect(prompt.system).not.toContain('extension_settings');
  });

  it('Gear 1 最后一轮（turn >= MAX_TOOL_TURNS）剥夺工具并给出强制收敛提示', () => {
    const prompt = buildDirectorPrompt({ gear: 1, turn: MAX_TOOL_TURNS, hasToolResults: true });
    expect(prompt.toolNames).toEqual([]);
    expect(prompt.userHint).not.toBeNull();
    expect(prompt.userHint).toContain('收敛');
    expect(prompt.userHint).toContain('修复提示');
    expect(prompt.system).toContain('只允许引用工具返回');
  });

  it('已有工具结果时提示只引用结果内 id', () => {
    const prompt = buildDirectorPrompt({ gear: 1, turn: 1, hasToolResults: true });
    expect(prompt.toolNames).toEqual(ALL_TOOL_NAMES);
    expect(prompt.userHint).toBeNull();
    expect(prompt.system).toContain('工具结果');
  });

  it('提示词不含具体章节名或角色名', () => {
    const inputs = [
      { gear: 0 as const, turn: 0, hasToolResults: false },
      { gear: 1 as const, turn: 0, hasToolResults: false },
      { gear: 1 as const, turn: 1, hasToolResults: true, allowedAssets: ALLOWED_ASSETS },
      { gear: 1 as const, turn: 2, hasToolResults: true },
    ];
    const text = inputs
      .map((input) => {
        const prompt = buildDirectorPrompt(input);
        return `${prompt.system}\n${prompt.userHint ?? ''}`;
      })
      .join('\n');
    for (const forbidden of ['第一章', '序章', '龙门', '阿尔法', '贝塔']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('白名单按字典序输出，结果与输入顺序无关且确定性', () => {
    const first = buildDirectorPrompt({
      gear: 1,
      turn: 0,
      hasToolResults: false,
      allowedAssets: { backgrounds: ['bg-z', 'bg-a'], portraits: [], bgms: [] },
    });
    const second = buildDirectorPrompt({
      gear: 1,
      turn: 0,
      hasToolResults: false,
      allowedAssets: { backgrounds: ['bg-a', 'bg-z'], portraits: [], bgms: [] },
    });
    expect(second).toEqual(first);
    expect(first.system.indexOf('bg-a')).toBeLessThan(first.system.indexOf('bg-z'));
  });
});

describe('buildRepairHint', () => {
  it('attempt 0 返回空串', () => {
    expect(buildRepairHint(0)).toBe('');
    expect(buildRepairHint(0, ['bg-a'])).toBe('');
  });

  it('attempt >= 1 返回确定性中文提示，最多列 3 个 allowed', () => {
    const hint = buildRepairHint(1, ['bg-a', 'bg-b', 'bg-c', 'bg-d']);
    expect(hint).toContain('修复提示');
    expect(hint).toContain('bg-a');
    expect(hint).toContain('bg-c');
    expect(hint).not.toContain('bg-d');
    expect(buildRepairHint(1, ['bg-a', 'bg-b', 'bg-c', 'bg-d'])).toBe(hint);
  });

  it('无 allowed 时不列引用清单', () => {
    const hint = buildRepairHint(2);
    expect(hint).toContain('修复提示');
    expect(hint).not.toContain('允许引用');
  });
});
