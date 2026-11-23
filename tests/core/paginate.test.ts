import { describe, expect, it } from 'vitest';
import { paginate } from '../../src/core/text/paginate';

const CLOSING = new Set(['”', '」', '』', '）', ')', '"', "'"]);

function countNewlines(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) {
      count += 1;
    }
  }
  return count;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function assertNoSplitPair(text: string, end: number): void {
  if (end <= 0 || end >= text.length) {
    return;
  }
  expect(isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))).toBe(
    false,
  );
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKENS = [
  '甲',
  '乙',
  '丙',
  '。',
  '，',
  '！',
  '？',
  '…',
  '：',
  ' ',
  '\n',
  'a',
  'b',
  '”',
  '」',
  '）',
  '"',
  "'",
  '😀',
  '🧪',
  '👩',
];

describe('paginate', () => {
  it('空文本返回空数组', () => {
    expect(paginate('', { maxChars: 10 })).toEqual([]);
  });

  it('maxChars <= 0 抛 RangeError', () => {
    expect(() => paginate('占位', { maxChars: 0 })).toThrow(RangeError);
    expect(() => paginate('占位', { maxChars: -3 })).toThrow(RangeError);
  });

  it('只产偏移：每页 text === slice，拼回逐字符等于原文', () => {
    const text = '第一行。\n第二行，还是占位；第三行！';
    const pages = paginate(text, { maxChars: 6 });

    expect(pages.map((page) => page.text).join('')).toBe(text);
    pages.forEach((page, index) => {
      expect(page.index).toBe(index);
      expect(page.text).toBe(text.slice(page.start, page.end));
    });
  });

  it('50 组随机种子：偏移连续、拼回完整、长度不无故超限', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const random = mulberry32(seed);
      const length = 1 + Math.floor(random() * 120);
      let text = '';
      for (let index = 0; index < length; index += 1) {
        const token = TOKENS[Math.floor(random() * TOKENS.length)];
        expect(token).toBeDefined();
        text += token ?? '';
      }

      const maxChars = 1 + Math.floor(random() * 20);
      const maxLines = random() < 0.5 ? undefined : 1 + Math.floor(random() * 4);
      const pages = paginate(text, maxLines === undefined ? { maxChars } : { maxChars, maxLines });

      expect(pages.length).toBeGreaterThan(0);
      let cursor = 0;
      let joined = '';
      for (const page of pages) {
        expect(page.start).toBe(cursor);
        expect(page.end).toBeGreaterThan(page.start);
        expect(page.text).toBe(text.slice(page.start, page.end));
        expect(page.text.length).toBeLessThanOrEqual(maxChars + 2);
        assertNoSplitPair(text, page.end);
        if (maxLines !== undefined) {
          expect(countNewlines(page.text)).toBeLessThanOrEqual(maxLines);
        }
        cursor = page.end;
        joined += page.text;
      }
      expect(cursor).toBe(text.length);
      expect(joined).toBe(text);
    }
  });

  it('不切断 UTF-16 代理对（允许超出 maxChars 一个 code unit）', () => {
    const text = '😀😀😀😀😀';
    for (let maxChars = 1; maxChars <= 5; maxChars += 1) {
      const pages = paginate(text, { maxChars });
      expect(pages.map((page) => page.text).join('')).toBe(text);
      for (const page of pages) {
        assertNoSplitPair(text, page.end);
        expect(page.text.startsWith('\udc00')).toBe(false);
      }
    }
  });

  it('不以闭引号 / 闭括号开头', () => {
    const text = 'alpha”beta」gamma）delta"epsilon\'zeta』eta';
    for (const maxChars of [6, 7, 8, 10, 12]) {
      const pages = paginate(text, { maxChars });
      expect(pages.map((page) => page.text).join('')).toBe(text);
      pages.forEach((page, index) => {
        if (index === 0 || page.text.length === 0) {
          return;
        }
        const first = page.text[0];
        expect(first).toBeDefined();
        expect(CLOSING.has(first ?? '')).toBe(false);
      });
    }
  });

  it('极小页长下句末闭引号不落到下一页页首', () => {
    const text = '。」下一句。';
    const pages = paginate(text, { maxChars: 2 });

    expect(pages.map((page) => page.text).join('')).toBe(text);
    expect(pages[0]?.text).toBe('。」');
    pages.forEach((page, index) => {
      expect(page.text).toBe(text.slice(page.start, page.end));
      if (index > 0) {
        expect(CLOSING.has(page.text[0] ?? '')).toBe(false);
      }
    });
  });

  it('连续多个闭引号整体并入前页，不在页首出现闭引号', () => {
    const text = '。』」』下一句。';
    for (const maxChars of [3, 4, 5]) {
      const pages = paginate(text, { maxChars });

      expect(pages.map((page) => page.text).join('')).toBe(text);
      for (const page of pages) {
        expect(page.text).toBe(text.slice(page.start, page.end));
        expect(page.text.length).toBeLessThanOrEqual(maxChars + 2);
      }
      pages.forEach((page, index) => {
        if (index > 0) {
          expect(CLOSING.has(page.text[0] ?? '')).toBe(false);
        }
      });
    }
  });

  it('闭引号紧邻句末时回退边界，不让闭引号成为页首', () => {
    const text = '甲乙。」丙丁。';
    for (const maxChars of [2, 3, 4]) {
      const pages = paginate(text, { maxChars });

      expect(pages.map((page) => page.text).join('')).toBe(text);
      pages.forEach((page, index) => {
        expect(page.text).toBe(text.slice(page.start, page.end));
        assertNoSplitPair(text, page.end);
        if (index > 0) {
          expect(CLOSING.has(page.text[0] ?? '')).toBe(false);
        }
      });
    }
  });

  it('maxLines 限制页内换行数', () => {
    const text = 'l1\nl2\nl3\nl4\nl5\nl6';
    const pages = paginate(text, { maxChars: 100, maxLines: 2 });
    expect(pages.map((page) => page.text).join('')).toBe(text);
    for (const page of pages) {
      expect(countNewlines(page.text)).toBeLessThanOrEqual(2);
    }
    expect(pages.length).toBeGreaterThan(1);
  });

  it('句末标点断点优先', () => {
    const text = '一二三。四五六。七八九。';
    const pages = paginate(text, { maxChars: 10 });
    expect(pages[0]?.text.endsWith('。')).toBe(true);
    expect(pages[0]?.text).toBe('一二三。四五六。');
  });

  it('无句末时用逗号 / 分号 / 冒号断点', () => {
    const text = '一二三，四五六，七八九，';
    const pages = paginate(text, { maxChars: 10 });
    expect(pages[0]?.text.endsWith('，')).toBe(true);
  });

  it('无标点时优先空白断点', () => {
    const text = 'aaa bbb ccc ddd';
    const pages = paginate(text, { maxChars: 8 });
    expect(pages[0]?.text).toBe('aaa bbb ');
    expect(pages.map((page) => page.text).join('')).toBe(text);
  });

  it('无任何断点则硬切', () => {
    const text = 'abcdefghijklmnop';
    const pages = paginate(text, { maxChars: 5 });
    expect(pages.map((page) => page.text)).toEqual(['abcde', 'fghij', 'klmno', 'p']);
  });
});
