// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
