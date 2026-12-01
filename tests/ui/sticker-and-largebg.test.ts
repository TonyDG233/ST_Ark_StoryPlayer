// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createStoryPlayerController } from '../../src/app/player-controller';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import { compileFromDsl } from '../../src/core/compile/from-dsl';
import { AssetLoader } from '../../src/ui/asset-loader';
import type { TimerClock } from '../../src/ui/internal/clock';
import { createOverlayTextLayer } from '../../src/ui/overlay-text';
import { createStageExtrasLayer } from '../../src/ui/stage-extras';

function createFakeClock(): TimerClock & { advance(ms: number): void } {
  let now = 0;
  let nextId = 1;
  const queue = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout(cb, ms) {
      const id = nextId;
      nextId += 1;
      queue.set(id, { at: now + Math.max(0, ms), fn: cb });
      return id;
    },
    clearTimeout(handle) {
      queue.delete(Number(handle));
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let pick: { id: number; at: number; fn: () => void } | null = null;
        for (const [id, item] of queue.entries()) {
          if (item.at <= target && (pick === null || item.at < pick.at)) {
            pick = { id, ...item };
          }
        }
        if (pick === null) {
          break;
        }
        queue.delete(pick.id);
        now = pick.at;
        pick.fn();
      }
      now = target;
    },
  };
}

describe('OverlayTextLayer Sticker 多行追加、坐标继承与逐字打字机', () => {
  it('同 id + multi=true 保留首次坐标/样式并仅对追加片段逐字打字', () => {
    const clock = createFakeClock();
    const layer = createOverlayTextLayer(document, { clock, reducedMotion: false });
    document.body.appendChild(layer.element);

    layer.setSticker(
      'st1',
      {
        id: 'st1',
        multi: true,
        text: '首行',
        x: 300,
        y: 230,
        width: 700,
        size: 24,
        alignment: 'center',
        delayMs: 20,
      },
      false,
    );
    expect(layer.isTyping()).toBe(true);
    clock.advance(40);
    expect(layer.isTyping()).toBe(false);

    // 追加第二行（无 x/y/width/size/alignment/delayMs），应继承原坐标、样式与 delayMs=20 且不覆盖首行
    layer.setSticker(
      'st1',
      {
        id: 'st1',
        multi: true,
        text: '\n\n次行',
      },
      false,
    );
    const node = layer.element.querySelector<HTMLElement>('.ark-sp-sticker');
    expect(node?.style.left).toBe('300px');
    expect(node?.style.top).toBe('230px');
    expect(node?.style.width).toBe('700px');
    expect(layer.isTyping()).toBe(true);
    expect(node?.textContent).toBe('首行');

    // 推进 3 步（\n, \n, 次，每步继承 20ms）
    clock.advance(60);
    expect(node?.textContent).toBe('首行\n\n次');

    // 点击补全剩余打字
    expect(layer.finishTyping()).toBe(true);
    expect(node?.textContent).toBe('首行\n\n次行');
    expect(layer.getStickerText('st1')).toBe('首行\n\n次行');

    // 空 text 清除贴纸
    layer.setSticker('st1', null);
    expect(layer.getStickerIds()).toEqual([]);
    layer.dispose();
  });

  it('Sticker 首次未传 delayMs 时默认 40ms/字，且自然打完后触发 onTypingComplete', () => {
    const clock = createFakeClock();
    let completed = 0;
    const layer = createOverlayTextLayer(document, {
      clock,
      reducedMotion: false,
      onTypingComplete: () => {
        completed += 1;
      },
    });
    document.body.appendChild(layer.element);

    layer.setSticker('st2', { id: 'st2', multi: true, text: '一二' }, false);
    expect(layer.isTyping()).toBe(true);
    clock.advance(40);
    expect(layer.isTyping()).toBe(true);
    expect(completed).toBe(0);
    clock.advance(40);
    expect(layer.isTyping()).toBe(false);
    expect(completed).toBe(1);
    layer.dispose();
  });
});

describe('StageExtrasLayer verticalbg 客户端真源拼图几何', () => {
  it('四图 verticalbg 按纵向堆叠且 y=1200 → y=0 严格映射到 top=-1200px → 0px', async () => {
    const loader = new AssetLoader({
      doc: document,
      resolver: { resolve: (id) => `/mock/${id}.png` },
    });
    const extras = createStageExtrasLayer({ doc: document, loader, reducedMotion: true });
    await extras.applyLargeBg(
      {
        op: 'stage.largeBg',
        images: ['66_i18_4', '66_i18_3', '66_i18_2', '66_i18_1'],
        layout: 'vertical',
        solidWidths: [1280],
        solidHeights: [720, 720, 720, 720],
        y: 1200,
        fadeMs: 0,
      },
      true,
    );

    const strip = extras.largeBgEl.querySelector<HTMLElement>('.ark-sp-large-bg-strip');
    const tiles = extras.largeBgEl.querySelectorAll<HTMLElement>('.ark-sp-large-bg-tile');
    expect(tiles).toHaveLength(4);
    expect(tiles[0]?.style.top).toBe('0px');
    expect(tiles[1]?.style.top).toBe('720px');
    expect(tiles[2]?.style.top).toBe('1440px');
    expect(tiles[3]?.style.top).toBe('2160px');
    // 内接缝出血 2px 消除亚像素黑缝，末块不外扩，滚屏变换坐标严格不变
    expect(tiles[0]?.style.height).toBe('722px');
    expect(tiles[1]?.style.height).toBe('722px');
    expect(tiles[2]?.style.height).toBe('722px');
    expect(tiles[3]?.style.height).toBe('720px');
    expect(strip?.style.transform).toBe('translate3d(0px, -1200px, 0)');

    await extras.applyLargeBgTween(
      { op: 'stage.largeBgTween', yFrom: 1200, yTo: 0, durationMs: 0 },
      true,
    );
    expect(strip?.style.transform).toBe('translate3d(0px, 0px, 0)');

    // 横向与 2x2 网格拼图同样在内接缝边施加 2px 出血，外边界不膨胀
    await extras.applyLargeBg(
      {
        op: 'stage.largeBg',
        images: ['g0', 'g1', 'g2', 'g3'],
        layout: 'grid',
        solidWidths: [640, 640],
        solidHeights: [360, 360],
        fadeMs: 0,
      },
      true,
    );
    const gridTiles = extras.largeBgEl.querySelectorAll<HTMLElement>('.ark-sp-large-bg-tile');
    expect(gridTiles).toHaveLength(4);
    expect(gridTiles[0]?.style.width).toBe('642px');
    expect(gridTiles[0]?.style.height).toBe('362px');
    expect(gridTiles[1]?.style.width).toBe('640px');
    expect(gridTiles[1]?.style.height).toBe('362px');
    expect(gridTiles[2]?.style.width).toBe('642px');
    expect(gridTiles[2]?.style.height).toBe('360px');
    expect(gridTiles[3]?.style.width).toBe('640px');
    expect(gridTiles[3]?.style.height).toBe('360px');
    extras.dispose();
  });
});

describe('StoryPlayerController 宏展开、富文本安全打字与纯过场中断', () => {
  it('主对白展开 {@nickname}、打字中途不暴露 XML 标签且可随时跳过纯过场蒙太奇', async () => {
    const clock = createFakeClock();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const loader = new AssetLoader({
      doc: document,
      resolver: { resolve: () => null },
      clock,
    });
    const ctrl = createStoryPlayerController({
      doc: document,
      container,
      assetLoader: loader,
      clock,
      instant: false,
      reducedMotion: false,
      preferences: { typeDelayMs: 16 },
      macros: { nickname: '博士', char: '阿米娅' },
      storage: null,
    });

    const dsl = [
      '[Delay(time=10)]',
      '[name="{{char}}"]Dr.{@nickname}，<color=#d41f1f>警报</color>！',
      '[name="阿米娅"]收尾。',
    ].join('\n');
    const compiled = compileFromDsl(dsl);

    // 启动后停在 10s Delay 纯过场中；立刻调用 skip() 应能瞬间中断等待到达终态
    const loadPromise = ctrl.load(compiled.script, { startImmediately: true });
    await ctrl.skip();
    await loadPromise;
    expect(ctrl.getSnapshot().phase).toBe('ended');
    expect(container.querySelector('.ark-sp-text')?.textContent).toBe('收尾。');

    // 跳回第一句，确认宏展开与富文本安全渲染且无原始标签源码
    await ctrl.jumpToHistory(0);
    const textEl = container.querySelector('.ark-sp-text');
    expect(textEl?.textContent).toBe('Dr.博士，警报！');
    expect(textEl?.textContent).not.toContain('<color');
    expect(textEl?.querySelector('span')?.textContent).toBe('警报');
    expect(container.querySelector('.ark-sp-speaker')?.textContent).toBe('阿米娅');

    ctrl.dispose();
    container.remove();
  });

  it('多行 Sticker(block=true) 与 Subtitle：手动点击进入后续行保留逐字打字，开启自动播放不卡停', async () => {
    const clock = createFakeClock();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const loader = new AssetLoader({
      doc: document,
      resolver: { resolve: () => null },
      clock,
    });
    const ctrl = createStoryPlayerController({
      doc: document,
      container,
      assetLoader: loader,
      clock,
      instant: false,
      reducedMotion: false,
      preferences: { typeDelayMs: 16, autoSpeedLevel: 2 },
      storage: null,
    });

    const dsl = [
      '[Sticker(id="st1", multi = true, text="第一行", x=300, y=230, delay=0.04, width=700, block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n第二行", block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n第三行", block = true)]',
      '[Sticker(id="st1")]',
      '[Subtitle(text="黑屏字幕", x=300, y=340, delay=0.04, width=680)]',
      '[Subtitle]',
      '[name="阿米娅"]诗歌与字幕全部播完。',
    ].join('\n');
    const compiled = compileFromDsl(dsl);
    await ctrl.load(compiled.script, { startImmediately: true });

    // 第 1 行正在逐字打字（3 字 × 40ms = 120ms）
    expect(ctrl.getSnapshot().typing).toBe(true);
    clock.advance(120);
    expect(ctrl.getSnapshot().typing).toBe(false);

    // 手动点击进入第 2 行：必须保留逐字打字，不被同次点击误杀！
    await ctrl.advance();
    expect(ctrl.getSnapshot().typing).toBe(true);
    expect(container.querySelector('.ark-sp-sticker')?.textContent).toBe('第一行');
    clock.advance(120);
    expect(container.querySelector('.ark-sp-sticker')?.textContent).toBe('第一行\n\n第');
    clock.advance(80);
    expect(ctrl.getSnapshot().typing).toBe(false);
    expect(container.querySelector('.ark-sp-sticker')?.textContent).toBe('第一行\n\n第二行');

    // 开启自动播放：应自动跨越第 2 行 → 第 3 行 → 清除 → Subtitle → 最终对白！
    ctrl.setAuto(true);
    for (let step = 0; step < 30; step += 1) {
      clock.advance(500);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(container.querySelector('.ark-sp-text')?.textContent).toBe('诗歌与字幕全部播完。');
    expect(ctrl.getSnapshot().speaker).toBe('阿米娅');

    ctrl.dispose();
    container.remove();
  });

  it('AI 旁路标注 monologue.sticker_line 续拍自动补双换行且渲染 *斜体*（官剧 DSL 保持原样不解析星号）', async () => {
    const compiled = compileFromAnnotations({
      jsonl: [
        JSON.stringify({
          op: 'stage.set',
          background: 'bg_room',
          presets: [
            { name: 'monologue.dim_open', dim: 'light' },
            { name: 'monologue.sticker_line' },
          ],
          sticker: '*第一句独白。*',
        }),
        JSON.stringify({
          presets: [{ name: 'monologue.sticker_line' }],
          sticker: '*第二句忘了写前导换行。*',
        }),
        JSON.stringify({
          presets: [{ name: 'monologue.sticker_line' }],
          sticker: '\n\n*第三句已自带换行。*',
        }),
        JSON.stringify({
          presets: [{ name: 'monologue.clear_text' }, { name: 'monologue.sticker_line' }],
          sticker: '*换页后新首句不应多出前导空行。*',
        }),
        JSON.stringify({
          text: '切回底部旁白后，中央贴字必须自动退场。',
        }),
      ].join('\n'),
      allowedAssets: {
        backgrounds: ['bg_room'],
        portraits: [],
        bgms: [],
        sfx: [],
      },
    });

    const stickerOps = compiled.script.ops.filter((op) => op.op === 'text.sticker');
    expect(stickerOps).toHaveLength(4);
    expect(stickerOps[0]?.op === 'text.sticker' ? stickerOps[0].text : '').toBe('*第一句独白。*');
    expect(stickerOps[1]?.op === 'text.sticker' ? stickerOps[1].text : '').toBe(
      '\n\n*第二句忘了写前导换行。*',
    );
    expect(stickerOps[2]?.op === 'text.sticker' ? stickerOps[2].text : '').toBe(
      '\n\n*第三句已自带换行。*',
    );
    expect(stickerOps[3]?.op === 'text.sticker' ? stickerOps[3].text : '').toBe(
      '*换页后新首句不应多出前导空行。*',
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const ctrl = createStoryPlayerController({
      container,
      doc: document,
      assetLoader: new AssetLoader({
        doc: document,
        resolver: { resolve: () => null },
      }),
      instant: true,
      storage: null,
    });

    await ctrl.load(compiled.script, { startImmediately: true });
    await ctrl.advance();
    await ctrl.advance();

    const stickerEl = container.querySelector<HTMLElement>('.ark-sp-sticker');
    expect(stickerEl?.textContent).toBe(
      '第一句独白。\n\n第二句忘了写前导换行。\n\n第三句已自带换行。',
    );
    expect(stickerEl?.textContent).not.toContain('*');
    const italicSpans = Array.from(stickerEl?.querySelectorAll('span') ?? []).filter(
      (s) => s.style.fontStyle === 'italic',
    );
    expect(italicSpans.length).toBeGreaterThanOrEqual(3);

    // 推进到换页新贴字，再推进到切回底部旁白：中央贴字必须自动退场清空
    await ctrl.advance();
    expect(container.querySelector('.ark-sp-sticker')?.textContent).toBe(
      '换页后新首句不应多出前导空行。',
    );
    await ctrl.advance();
    expect(container.querySelector('.ark-sp-sticker')).toBeNull();
    expect(container.querySelector('.ark-sp-text')?.textContent).toBe(
      '切回底部旁白后，中央贴字必须自动退场。',
    );

    // 官剧原版 DSL 必须保持 100% 零干预：星号原样输出，不误判斜体
    const dslCompiled = compileFromDsl('[Sticker(id="st1", text="*官剧原样星号*", block=true)]');
    await ctrl.load(dslCompiled.script, { startImmediately: true });
    const dslSticker = container.querySelector<HTMLElement>('.ark-sp-sticker');
    expect(dslSticker?.textContent).toBe('*官剧原样星号*');

    ctrl.dispose();
    container.remove();
  });
});
