// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStoryPlayerController } from '../../src/app/player-controller';
import { compileFromDsl } from '../../src/core/compile/from-dsl';
import { AssetLoader } from '../../src/ui/asset-loader';
import type { TimerClock } from '../../src/ui/internal/clock';

function createFakeClock(): {
  clock: TimerClock;
  advanceBy: (ms: number) => void;
  pendingCount: () => number;
} {
  let now = 0;
  let nextId = 1;
  const tasks = new Map<number, { due: number; fn: () => void }>();

  const clock: TimerClock = {
    setTimeout(callback, ms) {
      const id = nextId;
      nextId += 1;
      tasks.set(id, { due: now + Math.max(0, ms), fn: callback });
      return id;
    },
    clearTimeout(handle) {
      tasks.delete(handle as number);
    },
  };

  function advanceBy(ms: number): void {
    const target = now + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestDue = Number.POSITIVE_INFINITY;
      for (const [id, task] of tasks) {
        if (task.due <= target && task.due < earliestDue) {
          earliestDue = task.due;
          earliestId = id;
        }
      }
      if (earliestId === null) {
        break;
      }
      const task = tasks.get(earliestId);
      tasks.delete(earliestId);
      now = earliestDue;
      task?.fn();
    }
    now = target;
  }

  return { clock, advanceBy, pendingCount: () => tasks.size };
}

function autoLoadImages(): void {
  const original = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    const element = options === undefined ? original(tagName) : original(tagName, options);
    if (tagName.toLowerCase() === 'img') {
      queueMicrotask(() => {
        (element as HTMLImageElement).dispatchEvent(new Event('load'));
      });
    }
    return element;
  }) as typeof document.createElement);
}

const SAMPLE_DSL = [
  '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.1, block=true)]',
  '[Background(image="bg_room")]',
  '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.2, block=true)]',
  '[charslot(slot="m", name="char_a")]',
  '[name="甲"]第一句对白。',
  '[charslot(slot="l", name="char_a")]',
  '[charslot(slot="r", name="char_b", focus="r")]',
  '[name="乙"]第二句对白。',
  '[Decision(options="走路线A;走路线B", values="1;2")]',
  '[Predicate(references="1")]',
  '[charslot(slot="l", focus="l")]',
  '[name="甲"]分支A内容。',
  '[Predicate(references="2")]',
  '[name="乙"]分支B内容。',
  '[Predicate]',
  '[name="甲"]汇合终句。',
].join('\n');

describe('StoryPlayerController', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    autoLoadImages();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(instant = false) {
    const fake = createFakeClock();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const assetLoader = new AssetLoader({
      doc: document,
      resolver: { resolve: (id) => `https://cdn.test/${id}.png` },
    });
    const controller = createStoryPlayerController({
      doc: document,
      container,
      assetLoader,
      clock: fake.clock,
      instant,
      reducedMotion: false,
      storage: null,
      preferences: { typeDelayMs: 40 },
    });
    return { controller, fake, container };
  }

  async function loadWithFakeClock(
    controller: ReturnType<typeof createStoryPlayerController>,
    fake: ReturnType<typeof createFakeClock>,
    script: ReturnType<typeof compileFromDsl>['script'],
  ): Promise<void> {
    let done = false;
    const promise = controller.load(script).then(() => {
      done = true;
    });
    for (let step = 0; step < 20 && !done; step += 1) {
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }
      if (!done) {
        fake.advanceBy(100);
      }
    }
    await promise;
  }

  it('自动 OFF 时绝不误推进：打字完成后静置 60 秒仍停留第一句', async () => {
    const { controller, fake } = setup(false);
    const { script } = compileFromDsl(SAMPLE_DSL);
    await loadWithFakeClock(controller, fake, script);

    expect(controller.getSnapshot().auto).toBe(false);
    expect(controller.getSnapshot().typing).toBe(true);
    expect(controller.getSnapshot().dialogueIndex).toBe(0);

    fake.advanceBy(60_000);
    await Promise.resolve();

    expect(controller.getSnapshot().typing).toBe(false);
    expect(controller.getSnapshot().dialogueIndex).toBe(0);
    expect(controller.getSnapshot().text).toBe('第一句对白。');
    expect(fake.pendingCount()).toBe(0);
    controller.dispose();
  });

  it('打字中点击先补全全文，再点击推进下一句；自动 ON 按字数推进且手动点击取消自动', async () => {
    const { controller, fake } = setup(false);
    const { script } = compileFromDsl(SAMPLE_DSL);
    await loadWithFakeClock(controller, fake, script);

    // 打字中首次推进 → 立即补全不跳句
    expect(controller.getSnapshot().typing).toBe(true);
    await controller.advance();
    expect(controller.getSnapshot().typing).toBe(false);
    expect(controller.getSnapshot().dialogueIndex).toBe(0);

    // 开启自动 → 1500 + 30*6 = 1680ms 后自动推进到第二句
    controller.setAuto(true);
    expect(controller.getSnapshot().auto).toBe(true);
    fake.advanceBy(2000);
    await vi.waitFor(() => {
      expect(controller.getSnapshot().dialogueIndex).toBe(1);
    });

    // 手动推进取消自动
    await controller.advance();
    expect(controller.getSnapshot().auto).toBe(false);
    controller.dispose();
  });

  it('跳过遇到未选 Decision 停靠，选定分支后 Predicate 正确过滤并可跳至终态', async () => {
    const { controller } = setup(true);
    const { script } = compileFromDsl(SAMPLE_DSL);
    await controller.load(script);

    await controller.skip();
    expect(controller.getSnapshot().phase).toBe('waiting_decision');
    expect(controller.getSnapshot().decisionOptions).toEqual(['走路线A', '走路线B']);

    await controller.choose(0);
    expect(controller.getSnapshot().phase).toBe('waiting_input');
    expect(controller.getSnapshot().text).toBe('分支A内容。');
    expect(controller.getSnapshot().speaker).toBe('甲');

    // 下一句应跳过分支B直达汇合终句
    await controller.advance();
    expect(controller.getSnapshot().text).toBe('汇合终句。');

    // 再次跳过进入终态收尾条
    await controller.skip();
    expect(controller.getSnapshot().phase).toBe('ended');
    controller.dispose();
  });

  it('上一句与 LOG 回跳正确还原历史舞台快照', async () => {
    const { controller } = setup(true);
    const { script } = compileFromDsl(SAMPLE_DSL);
    await controller.load(script);

    await controller.advance();
    expect(controller.getSnapshot().dialogueIndex).toBe(1);
    expect(controller.renderer.getSprites().getSlots()[2]?.portraitId).toBe('char_b');

    await controller.prev();
    expect(controller.getSnapshot().dialogueIndex).toBe(0);
    expect(controller.getSnapshot().text).toBe('第一句对白。');
    expect(controller.renderer.getSprites().getSlots()[1]?.portraitId).toBe('char_a');
    expect(controller.renderer.getSprites().getSlots()[2]?.portraitId).toBeNull();

    // 切回第二句再走 LOG 回跳第 0 句
    await controller.advance();
    expect(controller.getSnapshot().dialogueIndex).toBe(1);
    controller.setOverlay('history');
    expect(controller.getSnapshot().overlay).toBe('history');
    await controller.jumpToHistory(0);
    expect(controller.getSnapshot().overlay).toBe('none');
    expect(controller.getSnapshot().dialogueIndex).toBe(0);
    controller.dispose();
  });

  it('纯画面隐藏同步隐藏暗角渐变与 UI，恢复后还原', async () => {
    const { controller } = setup(true);
    const { script } = compileFromDsl(SAMPLE_DSL);
    await controller.load(script);

    const vignette = controller.renderer.root.querySelector<HTMLElement>('.ark-sp-vignette');
    expect(vignette?.hidden).toBe(false);

    controller.setHiddenUi(true);
    expect(controller.getSnapshot().hiddenUi).toBe(true);
    expect(vignette?.hidden).toBe(true);
    expect(controller.skin.element.hasAttribute('data-ui-hidden')).toBe(true);

    controller.setHiddenUi(false);
    expect(controller.getSnapshot().hiddenUi).toBe(false);
    expect(vignette?.hidden).toBe(false);
    controller.dispose();
  });

  it('单批全文已覆盖（allLinesCovered=true）时提前隐藏进度 `+` 号并显示中性校验文案，真正分批未覆盖时保留 `+`', async () => {
    const { controller } = setup(true);
    const progressEl = controller.skin.element.querySelector<HTMLElement>('.ark-sp-progress');

    await controller.load(
      {
        irVersion: 1,
        source: 'annotations',
        ops: [{ op: 'text.narrate', text: '第一句。' }],
      },
      {
        startImmediately: true,
        streaming: true,
        allLinesCovered: false,
        streamStatusLabel: '正在继续编排后续演出…',
      },
    );
    expect(progressEl?.textContent).toBe('1 / 1+');
    expect(controller.getSnapshot().streamStatusLabel).toBe('正在继续编排后续演出…');

    // 追加完剩余行且标记 allLinesCovered=true（尚待 finish_script）-> 立即隐藏 `+`
    await controller.appendOps([{ op: 'text.narrate', text: '第二句。' }], {
      isFinal: false,
      allLinesCovered: true,
    });
    expect(progressEl?.textContent).toBe('1 / 2');
    expect(controller.getSnapshot().streamStatusLabel).toBe('正在校验收尾…');

    await controller.appendOps([], { isFinal: true });
    expect(progressEl?.textContent).toBe('1 / 2');
    expect(controller.getSnapshot().streamStatusLabel).toBeNull();
    controller.dispose();
  });

  it('playing 阻塞等待期间主动点击立刻快进收尾并出本拍台词（不吞点击）', async () => {
    const { controller } = setup(false);
    const loadPromise = controller.load(
      {
        irVersion: 1,
        source: 'annotations',
        ops: [
          { op: 'ctrl.delay', ms: 5000 },
          { op: 'text.narrate', text: '快进后立刻出现的句子。' },
        ],
      },
      { startImmediately: true },
    );

    expect(controller.getSnapshot().phase).toBe('playing');
    await controller.advance();
    await loadPromise;

    expect(controller.getSnapshot().phase).toBe('waiting_input');
    expect(controller.getSnapshot().text).toBe('快进后立刻出现的句子。');
    controller.dispose();
  });

  it('replay() 优先调用 onReplay 回调重编译最新立绘覆盖后再开播', async () => {
    const fake = createFakeClock();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const customUrl = '/user/files/ark_user_portrait_new.webp';
    const assetLoader = new AssetLoader({
      doc: document,
      resolver: { resolve: (id) => (id.startsWith('/') ? id : `https://cdn.test/${id}.png`) },
    });
    let recompiled = false;
    const controller = createStoryPlayerController({
      doc: document,
      container,
      assetLoader,
      clock: fake.clock,
      instant: true,
      reducedMotion: false,
      storage: null,
      onReplay: async () => {
        recompiled = true;
        await controller.load(
          {
            irVersion: 1,
            source: 'annotations',
            ops: [
              { op: 'actor.enter', slot: 1, portraitId: customUrl },
              { op: 'text.say', speaker: '{{user}}', text: '重播后已显示专属立绘。' },
            ],
          },
          { startImmediately: true },
        );
        return true;
      },
    });

    await controller.load(
      {
        irVersion: 1,
        source: 'annotations',
        ops: [{ op: 'text.say', speaker: '{{user}}', text: '旧缓存无立绘。' }],
      },
      { startImmediately: true },
    );
    expect(controller.getSnapshot().text).toBe('旧缓存无立绘。');

    await controller.replay();
    expect(recompiled).toBe(true);
    expect(controller.getSnapshot().text).toBe('重播后已显示专属立绘。');
    expect(container.querySelector('.ark-sp-sprite-img')).not.toBeNull();
    controller.dispose();
  });
});
