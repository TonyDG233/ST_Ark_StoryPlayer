import { describe, expect, it } from 'vitest';
import {
  computeLineage,
  fnv1a64Hex,
  type HashFn,
  isAncestorCompatible,
  type LineageInput,
  type LineageSnapshot,
} from '../../src/core/continuity/lineage';

const BASE_TEXT = '占位对白：<thinking>先观察。</thinking>「你好。」\n第二行。';

interface InputOptions {
  text?: string;
  prev?: LineageSnapshot | null;
  packId?: string;
  revision?: number;
  playerId?: string;
  correctionsDigest?: string;
}

function makeInput(options: InputOptions = {}): LineageInput {
  return {
    prev: options.prev ?? null,
    message: { role: 'assistant', text: options.text ?? BASE_TEXT, swipeId: 0 },
    packId: options.packId ?? 'synthetic.pack-01',
    revision: options.revision ?? 1,
    playerId: options.playerId ?? 'player-a',
    correctionsDigest: options.correctionsDigest ?? 'corrections:0',
  };
}

function snapshotOf(input: LineageInput): LineageSnapshot {
  const result = computeLineage(input);
  return {
    lineageHash: result.lineageHash,
    fullHash: result.fullHash,
    proseHash: result.proseHash,
    storyLineageHash: result.storyLineageHash,
  };
}

describe('computeLineage', () => {
  it('同文同参输出稳定', () => {
    const first = computeLineage(makeInput());
    const second = computeLineage(makeInput());
    expect(first).toEqual(second);
    expect(first.parentMatched).toBe(true);
  });

  it('改一个正文字符 → fullHash 与 proseHash 均变化', () => {
    const base = computeLineage(makeInput());
    const changed = computeLineage(
      makeInput({ text: '占位对白：<thinking>先观察。</thinking>「你好。」\n第二行！' }),
    );
    expect(changed.fullHash).not.toBe(base.fullHash);
    expect(changed.proseHash).not.toBe(base.proseHash);
  });

  it('只改思维链 → full 变、prose 不变、storyLineageHash 不变、parentMatched=false', () => {
    const original = computeLineage(makeInput());
    const prev = snapshotOf(makeInput());
    const changed = computeLineage(
      makeInput({
        text: '占位对白：<thinking>换一个念头。</thinking>「你好。」\n第二行。',
        prev,
      }),
    );

    expect(changed.fullHash).not.toBe(original.fullHash);
    expect(changed.proseHash).toBe(original.proseHash);
    expect(changed.storyLineageHash).toBe(original.storyLineageHash);
    expect(changed.parentMatched).toBe(false);
    expect(changed.lineageHash).not.toBe(original.lineageHash);
  });

  it('只改 HTML 注释 → prose 不变、full 变', () => {
    const original = computeLineage(makeInput());
    const changed = computeLineage(
      makeInput({ text: BASE_TEXT.replace('占位对白：', '占位对白：<!-- 备注 -->') }),
    );
    expect(changed.fullHash).not.toBe(original.fullHash);
    expect(changed.proseHash).toBe(original.proseHash);
  });

  it('纯空白折叠为单空格但保留标点与顺序', () => {
    const compact = computeLineage(makeInput({ text: '甲， 乙。 丙' }));
    const spaced = computeLineage(makeInput({ text: '甲，  乙。\n\n丙' }));
    expect(spaced.proseHash).toBe(compact.proseHash);
    expect(spaced.fullHash).not.toBe(compact.fullHash);
  });

  it('pack / revision 变化 → lineage 与 storyLineage 变，prose 不变', () => {
    const base = computeLineage(makeInput());
    const packChanged = computeLineage(makeInput({ packId: 'synthetic.pack-02' }));
    const revisionChanged = computeLineage(makeInput({ revision: 2 }));

    for (const changed of [packChanged, revisionChanged]) {
      expect(changed.proseHash).toBe(base.proseHash);
      expect(changed.lineageHash).not.toBe(base.lineageHash);
      expect(changed.storyLineageHash).not.toBe(base.storyLineageHash);
    }
  });

  it('player / corrections 变化 → lineage 变，storyLineage 不变', () => {
    const base = computeLineage(makeInput());
    const playerChanged = computeLineage(makeInput({ playerId: 'player-b' }));
    const correctionsChanged = computeLineage(makeInput({ correctionsDigest: 'corrections:1' }));

    for (const changed of [playerChanged, correctionsChanged]) {
      expect(changed.fullHash).toBe(base.fullHash);
      expect(changed.storyLineageHash).toBe(base.storyLineageHash);
      expect(changed.lineageHash).not.toBe(base.lineageHash);
    }
  });

  it('parentMatched：prev 为 null 为 true；完全匹配为 true；不匹配为 false', () => {
    const original = computeLineage(makeInput());
    const matching = computeLineage(makeInput({ prev: snapshotOf(makeInput()) }));
    const mismatching = computeLineage(
      makeInput({ prev: snapshotOf(makeInput({ text: '另一段占位文本。' })) }),
    );

    expect(original.parentMatched).toBe(true);
    expect(matching.parentMatched).toBe(true);
    expect(mismatching.parentMatched).toBe(false);
  });

  it('lineageHash 链接上游：同文本不同 prev.lineageHash 得到不同结果', () => {
    const prevA: LineageSnapshot = {
      ...snapshotOf(makeInput()),
      lineageHash: 'aaaaaaaaaaaaaaaa',
    };
    const prevB: LineageSnapshot = {
      ...snapshotOf(makeInput()),
      lineageHash: 'bbbbbbbbbbbbbbbb',
    };
    const fromA = computeLineage(makeInput({ prev: prevA }));
    const fromB = computeLineage(makeInput({ prev: prevB }));
    expect(fromA.lineageHash).not.toBe(fromB.lineageHash);
  });

  it('HashFn 可注入', () => {
    const custom: HashFn = (text) => `h:${text.length}`;
    const result = computeLineage(makeInput(), custom);
    expect(result.fullHash.startsWith('h:')).toBe(true);
    expect(result.proseHash.startsWith('h:')).toBe(true);
    expect(result.lineageHash.startsWith('h:')).toBe(true);
    expect(result.storyLineageHash.startsWith('h:')).toBe(true);
  });
});

describe('isAncestorCompatible', () => {
  it('四值全等才兼容，任一不同即不兼容', () => {
    const value = snapshotOf(makeInput());
    expect(isAncestorCompatible(value, { ...value })).toBe(true);

    const mutations: Array<keyof LineageSnapshot> = [
      'lineageHash',
      'fullHash',
      'proseHash',
      'storyLineageHash',
    ];
    for (const key of mutations) {
      const next = { ...value, [key]: `${value[key]}-changed` };
      expect(isAncestorCompatible(value, next)).toBe(false);
    }
  });

  it('任一侧为 null 时不兼容', () => {
    const value = snapshotOf(makeInput());
    expect(isAncestorCompatible(null, value)).toBe(false);
    expect(isAncestorCompatible(value, null)).toBe(false);
  });
});

describe('fnv1a64Hex', () => {
  it('输出固定 16 位小写十六进制', () => {
    for (const text of ['', 'a', '中文占位', '😀', '混合 abc 中文 😀']) {
      expect(fnv1a64Hex(text)).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it('标准向量与可重复性', () => {
    expect(fnv1a64Hex('a')).toBe('af63dc4c8601ec8c');
    expect(fnv1a64Hex('中文占位')).toBe(fnv1a64Hex('中文占位'));
    expect(fnv1a64Hex('😀')).toBe(fnv1a64Hex('😀'));
  });

  it('不同文本得到不同哈希', () => {
    const seen = new Set(['', 'a', 'b', '中文', '😀', '😁'].map((text) => fnv1a64Hex(text)));
    expect(seen.size).toBe(6);
  });
});
