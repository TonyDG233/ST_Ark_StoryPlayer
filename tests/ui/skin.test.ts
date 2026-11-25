// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAvgSkin } from '../../src/ui/skin/skin';

describe('createAvgSkin', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup() {
    const handlers = {
      onPrev: vi.fn(),
      onAuto: vi.fn(),
      onSkip: vi.fn(),
      onToggle: vi.fn(),
    };
    const skin = createAvgSkin({ doc: document, ...handlers });
    document.body.appendChild(skin.element);
    return { skin, handlers };
  }

  it('构建 HUD 与对白栏骨架：三枚图标按钮 + 上一句/自动/跳过', () => {
    const { skin } = setup();

    expect(skin.element.className).toBe('ark-sp-skin');
    const hud = skin.element.querySelector<HTMLElement>('.ark-sp-hud');
    expect(hud).not.toBeNull();
    const icons = skin.element.querySelectorAll<HTMLButtonElement>('.ark-sp-hud-btn');
    expect(icons).toHaveLength(3);
    expect(Array.from(icons, (button) => button.dataset.icon)).toEqual(['setting', 'exit', 'hide']);
    for (const button of icons) {
      expect(button.type).toBe('button');
      expect(button.getAttribute('aria-label')?.length).toBeGreaterThan(0);
      expect(button.querySelector('svg')).not.toBeNull();
    }
    expect(skin.element.querySelector('.ark-sp-prev')?.textContent).toBe('上一句');
    expect(skin.element.querySelector('.ark-sp-auto')?.textContent).toBe('自动 OFF');
    expect(skin.element.querySelector('.ark-sp-skip')?.textContent).toContain('跳过');
    expect(skin.element.querySelector('.ark-sp-skip svg')).not.toBeNull();
    expect(skin.element.querySelector('.ark-sp-advance')).not.toBeNull();
  });

  it('按钮只调用回调', () => {
    const { skin, handlers } = setup();
    const icons = skin.element.querySelectorAll<HTMLButtonElement>('.ark-sp-hud-btn');
    for (const button of icons) {
      button.click();
    }
    skin.element.querySelector<HTMLButtonElement>('.ark-sp-prev')?.click();
    skin.element.querySelector<HTMLButtonElement>('.ark-sp-auto')?.click();
    skin.element.querySelector<HTMLButtonElement>('.ark-sp-skip')?.click();

    expect(handlers.onToggle).toHaveBeenCalledTimes(3);
    expect(handlers.onPrev).toHaveBeenCalledTimes(1);
    expect(handlers.onAuto).toHaveBeenCalledTimes(1);
    expect(handlers.onSkip).toHaveBeenCalledTimes(1);
  });

  it('旁白（null/空串）时 speaker 加 data-narrator 隐藏', () => {
    const { skin } = setup();
    const speaker = skin.element.querySelector<HTMLElement>('.ark-sp-speaker');

    skin.setSpeaker('阿米娅');
    expect(speaker?.textContent).toBe('阿米娅');
    expect(speaker?.hasAttribute('data-narrator')).toBe(false);

    skin.setSpeaker(null);
    expect(speaker?.textContent).toBe('');
    expect(speaker?.hasAttribute('data-narrator')).toBe(true);

    skin.setSpeaker('凯尔希');
    expect(speaker?.hasAttribute('data-narrator')).toBe(false);
    skin.setSpeaker('');
    expect(speaker?.hasAttribute('data-narrator')).toBe(true);
  });

  it('setText 更新正文并回到顶部；setAdvance 切换 data-done', () => {
    const { skin } = setup();
    const text = skin.element.querySelector<HTMLElement>('.ark-sp-text');
    const caption = skin.element.querySelector<HTMLElement>('.ark-sp-caption');
    const advance = skin.element.querySelector<HTMLElement>('.ark-sp-advance');

    skin.setText('第一行\n第二行');
    expect(text?.textContent).toBe('第一行\n第二行');
    expect(text?.scrollTop).toBe(0);

    skin.setAdvance(true);
    expect(caption?.hasAttribute('data-done')).toBe(true);
    expect(advance?.hasAttribute('data-done')).toBe(true);

    skin.setAdvance(false);
    expect(caption?.hasAttribute('data-done')).toBe(false);
    expect(advance?.hasAttribute('data-done')).toBe(false);
  });

  it('setAuto 反映 aria-pressed；setVisible 切换 hidden；dispose 移除节点', () => {
    const { skin } = setup();
    const auto = skin.element.querySelector<HTMLButtonElement>('.ark-sp-auto');

    skin.setAuto(true);
    expect(auto?.getAttribute('aria-pressed')).toBe('true');
    expect(auto?.textContent).toContain('自动');
    skin.setAuto(false);
    expect(auto?.getAttribute('aria-pressed')).toBe('false');

    skin.setVisible(false);
    expect(skin.element.hidden).toBe(true);
    skin.setVisible(true);
    expect(skin.element.hidden).toBe(false);

    skin.dispose();
    expect(document.body.contains(skin.element)).toBe(false);
  });
});
