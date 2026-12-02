// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PortraitLayoutTable } from '../../src/core/data/catalogs';
import type { StageOp } from '../../src/core/ir/schema';
import { AssetLoader } from '../../src/ui/asset-loader';
import { createStageRenderer } from '../../src/ui/stage-renderer';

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

function createLoader(map: Record<string, string | null>): AssetLoader {
  return new AssetLoader({
    doc: document,
    resolver: { resolve: (logicalId) => map[logicalId] ?? null },
    timeoutMs: 500,
  });
}

function createContainer(): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

describe('StageRenderer', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    autoLoadImages();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('构建舞台结构：背景双层、四槽立绘、CG、对话与通讯层', () => {
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({}),
      instant: true,
    });

    expect(renderer.root.className).toBe('ark-sp-stage');
    expect(renderer.root.querySelector('.ark-sp-bg-a')).not.toBeNull();
    expect(renderer.root.querySelector('.ark-sp-bg-b')).not.toBeNull();
    expect(renderer.root.querySelectorAll('.ark-sp-sprite')).toHaveLength(4);
    expect(renderer.root.querySelector('.ark-sp-cg')).not.toBeNull();
    expect(renderer.root.querySelector('.ark-sp-dialog')).not.toBeNull();
    expect(renderer.root.querySelector('.ark-sp-comm')).not.toBeNull();
    renderer.dispose();
  });

  it('portraitLayouts 注入：立绘槽位使用二进制真源 640±200（440/640/840）定位，且相机层不包裹对白与遮罩', async () => {
    const portraitLayouts: PortraitLayoutTable = {
      hero: {
        bodySprite: 'hero',
        geometrySource: 'prts-pos-size',
        width: 1090,
        height: 1090,
        left: -545,
        top: -28,
        size: { x: 1090, y: 1090 },
        pos: { x: 0, y: 203 },
        onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/hero/',
        sprites: [
          {
            name: 'hero',
            onlineName: 'hero',
            alias: '',
            availability: 'local+online',
            alpha: null,
            isBody: true,
            isWholeBody: false,
            geometrySource: 'prts-pos-size',
            rawWidth: 1024,
            rawHeight: 1024,
            groupIndex: 0,
          },
        ],
      },
    };
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({ 'hero/hero': 'https://cdn.test/hero.png' }),
      portraitLayouts,
      instant: true,
    });

    await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [{ op: 'actor.enter', slot: 2, portraitId: 'hero', scale: 1 }],
    });

    const slot = renderer.root.querySelector('[data-slot="2"]') as HTMLElement | null;
    // r 槽中心 840（640+200），宽 1090 -> left = 840 - 545 = 295
    expect(Number.parseFloat(slot?.style.left ?? '0')).toBeCloseTo(295, 4);
    expect(slot?.style.top).toBe('-28px');
    expect(slot?.style.width).toBe('1090px');
    expect(slot?.style.height).toBe('1090px');
    expect(slot?.style.zIndex).toBe('3');
    expect(slot?.querySelector('img')).not.toBeNull();

    const cameraEl = renderer.root.querySelector('.ark-sp-camera');
    const dialogEl = renderer.root.querySelector('.ark-sp-dialog');
    const overlayEl = renderer.root.querySelector('.ark-sp-overlay');
    const vignetteEl = renderer.root.querySelector('.ark-sp-vignette');
    expect(cameraEl?.contains(slot)).toBe(true);
    expect(cameraEl?.contains(dialogEl)).toBe(false);
    expect(cameraEl?.contains(overlayEl)).toBe(false);
    expect(cameraEl?.contains(vignetteEl)).toBe(false);
    renderer.dispose();
  });

  it('按 IR 顺序驱动背景/立绘/文本/弹窗', async () => {
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({
        'bg-1': 'https://cdn.test/bg-1.png',
        hero: 'https://cdn.test/hero.png',
      }),
      instant: true,
    });

    const ops: StageOp[] = [
      { op: 'stage.background', id: 'bg-1' },
      { op: 'actor.enter', slot: 0, portraitId: 'hero', expr: 'normal' },
      { op: 'ui.dialog', variant: 'normal', visible: true },
      { op: 'text.say', speaker: '角色A', text: '占位台词。' },
      { op: 'audio.stopBgm' },
    ];
    const result = await renderer.render({ irVersion: 1, source: 'annotations', ops });

    expect(result.applied).toBe(5);
    expect(result.warnings).toHaveLength(0);
    const background = renderer.root.querySelector('.ark-sp-bg-a');
    expect(background?.getAttribute('style')).toContain('bg-1.png');
    expect(renderer.root.querySelector('[data-slot="0"] img')).not.toBeNull();
    expect(renderer.root.querySelector('.ark-sp-dialog-name')?.textContent).toBe('角色A');
    expect(renderer.root.querySelector('.ark-sp-dialog-text')?.textContent).toBe('占位台词。');
    expect(
      renderer.root.querySelector('.ark-sp-dialog')?.classList.contains('ark-sp-visible'),
    ).toBe(true);
    renderer.dispose();
  });

  it('单条指令失败只记警告，后续指令继续执行', async () => {
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({}),
      instant: true,
    });

    const result = await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'stage.background', id: 'missing-bg' },
        { op: 'actor.enter', slot: 1, portraitId: 'missing-hero' },
        { op: 'text.narrate', text: '旁白仍然显示。' },
      ],
    });

    expect(result.applied).toBe(3);
    expect(result.warnings.some((warning) => warning.includes('背景不可用'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('剪影'))).toBe(true);
    expect(renderer.root.querySelector('.ark-sp-dialog-text')?.textContent).toBe('旁白仍然显示。');
    expect(renderer.root.querySelector('.ark-sp-sprite-static')?.textContent).toBe('missing-hero');
    renderer.dispose();
  });

  it('通讯层与 blocker：点击后解除阻挡', async () => {
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({}),
      instant: true,
    });

    await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'ui.dialog', variant: 'comm', visible: true },
        { op: 'text.say', speaker: '角色B', text: '通讯内容。' },
        { op: 'ctrl.block', until: 'click' },
      ],
    });

    const comm = renderer.root.querySelector('.ark-sp-comm');
    expect(comm?.classList.contains('ark-sp-visible')).toBe(true);
    expect(renderer.root.querySelector('.ark-sp-comm-text')?.textContent).toBe('通讯内容。');

    const blocker = renderer.root.querySelector('.ark-sp-blocker');
    expect(blocker?.classList.contains('ark-sp-visible')).toBe(true);
    blocker?.dispatchEvent(new Event('click'));
    expect(blocker?.classList.contains('ark-sp-visible')).toBe(false);
    renderer.dispose();
  });

  it('onDialog 同步 say/narrate/显隐状态，旁白 speaker 为 null', async () => {
    const states: { speaker: string | null; text: string; visible: boolean; done: boolean }[] = [];
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({}),
      instant: true,
      onDialog: (state) => {
        states.push({ ...state });
      },
    });

    await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'text.narrate', text: '旁白一句。' },
        { op: 'text.say', speaker: '角色A', text: '对白一句。' },
        { op: 'ui.dialog', variant: 'normal', visible: false },
      ],
    });

    expect(states[0]).toEqual({
      speaker: null,
      text: '旁白一句。',
      visible: true,
      done: true,
    });
    expect(states[1]).toEqual({
      speaker: '角色A',
      text: '对白一句。',
      visible: true,
      done: true,
    });
    expect(states[2]).toEqual({
      speaker: '角色A',
      text: '对白一句。',
      visible: false,
      done: true,
    });
    expect(states).toHaveLength(3);
    renderer.dispose();
  });

  it('external 模式给内部对白/通讯层加 data-external 且不改点击阻断', async () => {
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({}),
      instant: true,
      dialogMode: 'external',
    });

    expect(renderer.root.querySelector('.ark-sp-dialog')?.getAttribute('data-external')).toBe(
      'true',
    );
    expect(renderer.root.querySelector('.ark-sp-comm')?.getAttribute('data-external')).toBe('true');

    await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'text.say', speaker: '角色A', text: '外部皮肤接管。' },
        { op: 'ctrl.block', until: 'click' },
      ],
    });

    const blocker = renderer.root.querySelector('.ark-sp-blocker');
    expect(blocker?.classList.contains('ark-sp-visible')).toBe(true);
    blocker?.dispatchEvent(new Event('click'));
    expect(blocker?.classList.contains('ark-sp-visible')).toBe(false);
    renderer.dispose();
  });

  it('internal 模式不写 data-external', () => {
    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({}),
      instant: true,
    });

    expect(renderer.root.querySelector('.ark-sp-dialog')?.hasAttribute('data-external')).toBe(
      false,
    );
    expect(renderer.root.querySelector('.ark-sp-comm')?.hasAttribute('data-external')).toBe(false);
    renderer.dispose();
  });

  it('slice 参数不裁剪并提示调用方；dispose 移除舞台', async () => {
    const container = createContainer();
    const renderer = createStageRenderer({
      doc: document,
      container,
      assetLoader: createLoader({}),
      instant: true,
    });

    const result = await renderer.render(
      {
        irVersion: 1,
        source: 'annotations',
        ops: [{ op: 'audio.stopBgm' }],
      },
      { slice: 2 },
    );

    expect(result.applied).toBe(1);
    expect(result.warnings.some((warning) => warning.includes('slice'))).toBe(true);
    expect(container.contains(renderer.root)).toBe(true);

    renderer.dispose();
    expect(container.contains(renderer.root)).toBe(false);
    expect(renderer.getAudio().getState()).toEqual({ bgm: null, sfx: [], muted: false });
  });

  it('背景图 404 加载失败时输出明确告警并保留上一张背景，不切出黑屏空白', async () => {
    vi.restoreAllMocks();
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((
      tagName: string,
      options?: ElementCreationOptions,
    ) => {
      const el = options === undefined ? originalCreate(tagName) : originalCreate(tagName, options);
      if (tagName.toLowerCase() === 'img') {
        const img = el as HTMLImageElement;
        const origDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        Object.defineProperty(img, 'src', {
          configurable: true,
          get() {
            return origDesc?.get?.call(this) ?? '';
          },
          set(val: string) {
            origDesc?.set?.call(this, val);
            queueMicrotask(() => {
              img.dispatchEvent(new Event(val.includes('404') ? 'error' : 'load'));
            });
          },
        });
      }
      return el;
    }) as typeof document.createElement);

    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({
        'bg-ok': 'https://cdn.test/bg-ok.png',
        'bg-broken': 'https://cdn.test/bg-404.png',
      }),
      instant: true,
    });

    const okRes = await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [{ op: 'stage.background', id: 'bg-ok' }],
    });
    expect(okRes.warnings).toEqual([]);
    const bgA = renderer.root.querySelector('.ark-sp-bg-a') as HTMLElement;
    const bgB = renderer.root.querySelector('.ark-sp-bg-b') as HTMLElement;
    expect(bgA.style.backgroundImage).toContain('bg-ok.png');
    expect(bgA.style.opacity).toBe('1');

    // 切换到 404 背景：保留 bg-ok 画面且不切 opacity，仅输出明确告警
    const failRes = await renderer.render({
      irVersion: 1,
      source: 'annotations',
      ops: [{ op: 'stage.background', id: 'bg-broken' }],
    });
    expect(
      failRes.warnings.some((w) => w.includes('bg-broken') && w.includes('保持当前画面')),
    ).toBe(true);
    expect(bgA.style.backgroundImage).toContain('bg-ok.png');
    expect(bgA.style.opacity).toBe('1');
    expect(bgB.style.opacity).toBe('0');
    renderer.dispose();
  });

  it('applySnapshot 回退上一句时同曲 BGM 无缝续播不重播，切曲与停曲正常生效', async () => {
    vi.restoreAllMocks();
    const playMock = vi.fn(() => Promise.resolve());
    const pauseMock = vi.fn();
    const createdAudios: HTMLAudioElement[] = [];
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((
      tagName: string,
      options?: ElementCreationOptions,
    ) => {
      const el = options === undefined ? originalCreate(tagName) : originalCreate(tagName, options);
      if (tagName.toLowerCase() === 'audio') {
        const audioEl = el as HTMLAudioElement;
        audioEl.play = playMock;
        audioEl.pause = pauseMock;
        createdAudios.push(audioEl);
      } else if (tagName.toLowerCase() === 'img') {
        queueMicrotask(() => {
          (el as HTMLImageElement).dispatchEvent(new Event('load'));
        });
      }
      return el;
    }) as typeof document.createElement);

    const renderer = createStageRenderer({
      doc: document,
      container: createContainer(),
      assetLoader: createLoader({
        bgm_bar: 'https://cdn.test/bgm_bar.mp3',
        bgm_street: 'https://cdn.test/bgm_street.mp3',
      }),
      instant: true,
    });

    await renderer.applyOp({ op: 'audio.bgm', key: 'bgm_bar', fadeMs: 0 });
    expect(createdAudios).toHaveLength(1);
    expect(playMock).toHaveBeenCalledTimes(1);

    // 连续两次 applySnapshot 回到同曲 BGM 拍：不新建音频元素也不重新 play()
    const sameBgmState = {
      background: null,
      image: null,
      actors: [null, null, null, null] as [null, null, null, null],
      camera: { zoom: 1, shake: null },
      screen: { fade: 'none' as const, flash: 0, blocker: null },
      audio: { bgm: 'bgm_bar', sfx: [] },
      lastText: null,
      dialogVisible: true,
    };
    await renderer.applySnapshot(sameBgmState);
    await renderer.applySnapshot(sameBgmState);
    expect(createdAudios).toHaveLength(1);
    expect(playMock).toHaveBeenCalledTimes(1);

    // applySnapshot 切到不同 BGM：正常切曲
    await renderer.applySnapshot({ ...sameBgmState, audio: { bgm: 'bgm_street', sfx: [] } });
    expect(createdAudios).toHaveLength(2);
    expect(playMock).toHaveBeenCalledTimes(2);

    // applySnapshot 回到无 BGM 拍：正常停曲
    await renderer.applySnapshot({ ...sameBgmState, audio: { bgm: null, sfx: [] } });
    expect(pauseMock).toHaveBeenCalled();
    renderer.dispose();
  });
});
