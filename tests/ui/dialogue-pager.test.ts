// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paginate } from '../../src/core/text/paginate';
import { createDialoguePager } from '../../src/ui/dialogue-pager';
import type { TimerClock } from '../../src/ui/internal/clock';

interface FakeClock {
  readonly clock: TimerClock;
  advance(ms: number): void;
  pending(): number;
}

function createFakeClock(): FakeClock {
  let nextId = 1;
  let now = 0;
  const tasks = new Map<number, { at: number; handler: () => void }>();
  return {
    clock: {
      setTimeout(handler, ms) {
        const id = nextId;
        nextId += 1;
        tasks.set(id, { at: now + ms, handler });
        return id;
      },
      clearTimeout(handle) {
        tasks.delete(handle as number);
      },
    },
    advance(ms) {
      now += ms;
      for (const [id, task] of [...tasks]) {
        if (task.at <= now) {
          tasks.delete(id);
          task.handler();
        }
      }
    },
    pending() {
      return tasks.size;
    },
  };
}

const TEXT = '第一句。第二句。第三句。';
const PAGES = paginate(TEXT, { maxChars: 4 });

function createContainer(): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

describe('DialoguePager', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it('打字机逐字显示，点击补全当前句', () => {
    const fake = createFakeClock();
    const pager = createDialoguePager({
      doc: document,
      container: createContainer(),
      clock: fake.clock,
      cps: 10,
      maxChars: 100,
    });

    pager.setText('你好世界');
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe('');

    fake.advance(100);
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe('你');
    fake.advance(100);
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe('你好');

    pager.element.dispatchEvent(new Event('click'));
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe('你好世界');
    expect(pager.getState()).toMatchObject({ pageIndex: 0, pages: 1, revealed: 4, done: true });
    pager.dispose();
  });

  it('点击顺序：先补全，再进入下一句', () => {
    const fake = createFakeClock();
    const pager = createDialoguePager({
      doc: document,
      container: createContainer(),
      clock: fake.clock,
      cps: 10,
      maxChars: 4,
    });

    pager.setText(TEXT);
    expect(pager.getState().pages).toBe(PAGES.length);

    pager.element.dispatchEvent(new Event('click'));
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(PAGES[0]?.text);

    pager.element.dispatchEvent(new Event('click'));
    expect(pager.getState().pageIndex).toBe(1);
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe('');

    fake.advance(100);
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(
      PAGES[1]?.text.slice(0, 1),
    );
    pager.dispose();
  });

  it('next/prev 按偏移滑动且不改写原文', () => {
    const onAdvance = vi.fn();
    const pager = createDialoguePager({
      doc: document,
      container: createContainer(),
      instant: true,
      maxChars: 4,
      onAdvance,
    });

    pager.setText(TEXT, '角色A');
    expect(pager.element.querySelector('.ark-sp-pager-name')?.textContent).toBe('角色A');
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(PAGES[0]?.text);

    pager.next();
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(PAGES[1]?.text);
    expect(onAdvance).toHaveBeenLastCalledWith(PAGES[1]);

    pager.prev();
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(PAGES[0]?.text);
    expect(onAdvance).toHaveBeenLastCalledWith(PAGES[0]);
    pager.dispose();
  });

  it('autoPlay 使用注入时钟逐页推进并在末页停止', () => {
    const fake = createFakeClock();
    const onAdvance = vi.fn();
    const pager = createDialoguePager({
      doc: document,
      container: createContainer(),
      clock: fake.clock,
      instant: true,
      maxChars: 4,
      onAdvance,
    });

    pager.setText(TEXT);
    pager.autoPlay(50);
    expect(fake.pending()).toBe(1);

    fake.advance(50);
    expect(pager.getState().pageIndex).toBe(1);
    fake.advance(50);
    expect(pager.getState().pageIndex).toBe(2);
    fake.advance(50);

    expect(pager.getState().pageIndex).toBe(2);
    expect(fake.pending()).toBe(0);
    expect(onAdvance).toHaveBeenCalledTimes(2);
    pager.dispose();
  });

  it('skip 跳到末页完整显示并清除计时器', () => {
    const fake = createFakeClock();
    const pager = createDialoguePager({
      doc: document,
      container: createContainer(),
      clock: fake.clock,
      cps: 10,
      maxChars: 4,
    });

    pager.setText(TEXT);
    pager.skip();

    expect(pager.getState()).toMatchObject({
      pageIndex: PAGES.length - 1,
      done: true,
    });
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(
      PAGES[PAGES.length - 1]?.text,
    );
    expect(fake.pending()).toBe(0);
    pager.dispose();
  });

  it('setPlainText 无损显示原文（四级回退）', () => {
    const raw = '  原样\n保留  标点！  ';
    const pager = createDialoguePager({
      doc: document,
      container: createContainer(),
      instant: false,
    });

    pager.setPlainText(raw);
    expect(pager.element.querySelector('.ark-sp-pager-text')?.textContent).toBe(raw);
    expect(pager.getState()).toMatchObject({ plain: true, done: true, pages: 0 });
    pager.dispose();
  });

  it('dispose 移除元素并注销点击', () => {
    const container = createContainer();
    const pager = createDialoguePager({ doc: document, container, instant: true });
    pager.setText('残留文本');
    const element = pager.element;

    pager.dispose();

    expect(container.contains(element)).toBe(false);
    expect(() => {
      element.dispatchEvent(new Event('click'));
    }).not.toThrow();
  });
});
