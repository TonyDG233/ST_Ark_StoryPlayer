import { describe, expect, it } from 'vitest';
import { parseTavernText, type TextSpan } from '../../src/core/story/parse-story';
import {
  makeFuzzSeed,
  makeTavernText,
  makeTavernTextCrlf,
} from '../fixtures/synthetic/tavern-text';

function assertContiguousCoverage(input: string, spans: readonly TextSpan[]): void {
  let cursor = 0;
  for (const span of spans) {
    expect(span.start).toBe(cursor);
    expect(span.end).toBeGreaterThan(span.start);
    expect(span.raw).toBe(input.slice(span.start, span.end));
    cursor = span.end;
  }
  expect(cursor).toBe(input.length);
  expect(spans.map((span) => span.raw).join('')).toBe(input);
}

function assertFolded(spans: readonly TextSpan[]): void {
  for (let index = 1; index < spans.length; index += 1) {
    const previous = spans[index - 1];
    const current = spans[index];
    if (previous === undefined || current === undefined) {
      continue;
    }
    const sameKind = previous.kind === current.kind;
    const sameTag = previous.tag === current.tag;
    expect(sameKind && sameTag).toBe(false);
  }
}

describe('parseTavernText', () => {
  it('空输入返回空结果', () => {
    const result = parseTavernText('');

    expect(result.spans).toEqual([]);
    expect(result.fragments).toEqual([]);
    expect(result.proseText).toBe('');
    expect(result.tracks).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('spans 从 0 连续覆盖且逐字符拼回原文', () => {
    const input = makeTavernText();
    const result = parseTavernText(input);

    assertContiguousCoverage(input, result.spans);
  });

  it('fragments 与 proseText 严格一致', () => {
    const input = makeTavernText();
    const result = parseTavernText(input);

    expect(result.proseText).toBe(result.fragments.map((fragment) => fragment.text).join(''));
    for (const fragment of result.fragments) {
      expect(input.slice(fragment.start, fragment.end)).toBe(fragment.text);
    }
  });

  it('输出中不存在相邻同 kind 同 tag 的 span', () => {
    const result = parseTavernText(makeTavernText());

    assertFolded(result.spans);
  });

  it('thinking 注释与 thinking 标签被归类', () => {
    const result = parseTavernText('A<thinking>x</thinking>B<!--y-->C');
    const thinking = result.spans.filter((span) => span.kind === 'thinking');

    expect(thinking.map((span) => span.raw)).toEqual(['<thinking>x</thinking>', '<!--y-->']);
    expect(result.proseText).toBe('ABC');
  });

  it('thought 标签大小写不敏感', () => {
    const result = parseTavernText('<ThOuGhT>推理</tHoUgHt>');
    const thinking = result.spans.filter((span) => span.kind === 'thinking');

    expect(thinking).toHaveLength(1);
    expect(thinking[0]?.raw).toBe('<ThOuGhT>推理</tHoUgHt>');
  });

  it('代码围栏归类为 code', () => {
    const input = '前\n```ts\nconst value = 1;\n```\n后';
    const result = parseTavernText(input);
    const code = result.spans.filter((span) => span.kind === 'code');

    expect(code.map((span) => span.raw)).toEqual(['```ts\nconst value = 1;\n```']);
    expect(result.proseText).toBe('前\n\n后');
  });

  it('jsonl 围栏归类为 annotation', () => {
    const input = '```jsonl\n{"slice":1,"op":"stage.clear","payload":{}}\n```';
    const result = parseTavernText(input);

    expect(result.spans).toHaveLength(1);
    expect(result.spans[0]?.kind).toBe('annotation');
    expect(result.spans[0]?.raw).toBe(input);
  });

  it('ark: 前缀标签块归类为 annotation 并保留 tag', () => {
    const input = '<ark:annotations>{"slice":1}</ark:annotations>';
    const result = parseTavernText(input);
    const annotation = result.spans.filter((span) => span.kind === 'annotation');

    expect(annotation).toHaveLength(1);
    expect(annotation[0]?.tag).toBe('ark:annotations');
    expect(annotation[0]?.raw).toBe(input);
  });

  it('story 块生成 narrative 轨道', () => {
    const result = parseTavernText('<story speaker="A">故事正文</story>');
    const track = result.tracks.find((item) => item.tag === 'story');

    expect(track?.kind).toBe('narrative');
    expect(track?.spans.map((span) => span.raw).join('')).toBe('故事正文');
  });

  it('xuan 块生成 state 轨道', () => {
    const result = parseTavernText('<xuan>选项正文</xuan>');
    const track = result.tracks.find((item) => item.tag === 'xuan');

    expect(track?.kind).toBe('state');
    expect(track?.spans.map((span) => span.raw).join('')).toBe('选项正文');
  });

  it('状态与状态栏各自生成独立 state 轨道', () => {
    const result = parseTavernText('<状态>甲</状态><状态栏>乙</状态栏>');
    const state = result.tracks.find((item) => item.tag === '状态');
    const statusBar = result.tracks.find((item) => item.tag === '状态栏');

    expect(state?.kind).toBe('state');
    expect(statusBar?.kind).toBe('state');
    expect(state?.spans.map((span) => span.raw).join('')).toBe('甲');
    expect(statusBar?.spans.map((span) => span.raw).join('')).toBe('乙');
  });

  it('三条轨道互不污染且块内 prose 可被切分', () => {
    const input =
      '<story>叙述</story><xuan>选项</xuan><状态>状态</状态><ark:annotations>{"x":1}</ark:annotations>';
    const result = parseTavernText(input);
    const tags = result.tracks.map((track) => track.tag);

    expect(tags).toEqual(['story', 'xuan', '状态']);
    for (const track of result.tracks) {
      expect(track.spans.every((span) => span.kind === 'prose')).toBe(true);
    }
    assertContiguousCoverage(input, result.spans);
  });

  it('控制标签大小写不敏感且 tag 折叠为小写', () => {
    const result = parseTavernText('<STORY>正文</StOrY>');
    const track = result.tracks.find((item) => item.tag === 'story');

    expect(track?.kind).toBe('narrative');
    expect(result.spans[0]?.kind).toBe('control');
  });

  it('未闭合围栏延伸到文本末尾并产生 warning', () => {
    const input = '前\n```\n未闭合围栏';
    const result = parseTavernText(input);
    const code = result.spans.filter((span) => span.kind === 'code');

    expect(code).toHaveLength(1);
    expect(code[0]?.end).toBe(input.length);
    expect(result.warnings.some((warning) => warning.includes('围栏'))).toBe(true);
    assertContiguousCoverage(input, result.spans);
  });

  it('未闭合 thinking 标签延伸到末尾并产生 warning', () => {
    const input = '<thinking>还没有结束';
    const result = parseTavernText(input);

    expect(result.spans).toHaveLength(1);
    expect(result.spans[0]?.kind).toBe('thinking');
    expect(result.spans[0]?.end).toBe(input.length);
    expect(result.warnings.some((warning) => warning.includes('thinking'))).toBe(true);
  });

  it('BOM 原样保留为 prose', () => {
    const result = parseTavernText('\uFEFF旁白');

    expect(result.spans).toHaveLength(1);
    expect(result.spans[0]?.kind).toBe('prose');
    expect(result.spans[0]?.raw).toBe('\uFEFF旁白');
  });

  it('CRLF 版本逐字符保真', () => {
    const input = makeTavernTextCrlf();
    const result = parseTavernText(input);

    expect(input).toContain('\r\n');
    assertContiguousCoverage(input, result.spans);
    expect(result.proseText).toContain('\r\n');
  });

  it('相邻同 kind 同 tag 的 span 被合并', () => {
    const input = '<thinking>甲</thinking><thinking>乙</thinking><!--丙-->';
    const result = parseTavernText(input);

    expect(result.spans).toHaveLength(1);
    expect(result.spans[0]?.kind).toBe('thinking');
    expect(result.spans[0]?.raw).toBe(input);
  });

  it('fuzz：100 个固定种子文本满足覆盖/还原/折叠不变式', () => {
    const seeds = 100;
    for (let seed = 1; seed <= seeds; seed += 1) {
      const input = makeFuzzSeed(seed);
      const result = parseTavernText(input);

      let cursor = 0;
      for (const span of result.spans) {
        expect(span.start, `seed ${seed} span.start`).toBe(cursor);
        expect(span.end, `seed ${seed} span.end`).toBeGreaterThan(span.start);
        cursor = span.end;
      }
      expect(cursor, `seed ${seed} coverage`).toBe(input.length);

      let rebuilt = '';
      for (const span of result.spans) {
        rebuilt += span.raw;
      }
      expect(rebuilt, `seed ${seed} concat`).toBe(input);

      for (let index = 1; index < result.spans.length; index += 1) {
        const previous = result.spans[index - 1];
        const current = result.spans[index];
        const merged =
          previous !== undefined &&
          current !== undefined &&
          previous.kind === current.kind &&
          previous.tag === current.tag;
        expect(merged, `seed ${seed} folded pair ${index}`).toBe(false);
      }
    }
  });
});
