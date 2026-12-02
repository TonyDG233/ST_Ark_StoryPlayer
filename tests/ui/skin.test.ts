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

  it('立绘绑定支持本地图片上传持久化、中文名搜索选形态与 OC 快捷操作（零 packId 输入）', async () => {
    const onOverrides = vi.fn();
    const onUpload = vi.fn(async () => ({
      url: '/user/files/ark_user_portrait_abc123.webp',
      storage: 'tavern-files' as const,
    }));
    const skin = createAvgSkin({
      doc: document,
      onPrev: () => {},
      onAuto: () => {},
      onSkip: () => {},
      onToggle: () => {},
      extensionSettings: {
        apiBase: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'd0',
        maxToolTurns: 3,
        prtsOnlineAssets: true,
        bindUserMacro: true,
      },
      onPortraitOverridesChange: onOverrides,
      onUploadUserPortraitFile: onUpload,
      portraitCatalog: [
        {
          entityId: 'char_reed',
          name: '苇草',
          aliases: ['拉芙希妮', '焰影苇草'],
          forms: [
            {
              packId: 'char_261_sddrag_1',
              label: '常规·白黑外套',
              previewUrl: 'https://example.invalid/reed_base.png',
            },
            {
              packId: 'avg_1020_reed2_1',
              label: '异格·焰影苇草',
              previewUrl: 'https://example.invalid/reed_alter.png',
            },
          ],
        },
      ],
    });
    document.body.appendChild(skin.element);

    // 1. {{user}} 上传本地图片
    const uploadInput = skin.element.querySelector<HTMLInputElement>(
      'input[data-ark-portrait-upload="user"]',
    );
    expect(uploadInput).not.toBeNull();
    const imgFile = new File([new Uint8Array([1, 2, 3])], 'me.png', { type: 'image/png' });
    Object.defineProperty(uploadInput, 'files', { value: [imgFile], configurable: true });
    uploadInput?.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 10));

    expect(onUpload).toHaveBeenCalledTimes(1);
    expect(onOverrides).toHaveBeenLastCalledWith({
      userCustomPortraitId: '/user/files/ark_user_portrait_abc123.webp',
      characterLocks: {},
    });

    // 2. 中文名搜索「苇草」→ 点选形态卡片「异格·焰影苇草」
    const searchInput = skin.element.querySelector<HTMLInputElement>(
      'input[data-ark-portrait-lock="search"]',
    );
    expect(searchInput).not.toBeNull();
    if (searchInput) {
      searchInput.value = '苇草';
      searchInput.dispatchEvent(new Event('input'));
    }
    const candidateBtn = skin.element.querySelector<HTMLButtonElement>(
      'button[data-ark-portrait-candidate="苇草"]',
    );
    expect(candidateBtn).not.toBeNull();
    candidateBtn?.click();

    const alterCard = skin.element.querySelector<HTMLButtonElement>(
      'button[data-ark-form-pack="avg_1020_reed2_1"]',
    );
    expect(alterCard).not.toBeNull();
    alterCard?.click();

    expect(onOverrides).toHaveBeenLastCalledWith({
      userCustomPortraitId: '/user/files/ark_user_portrait_abc123.webp',
      characterLocks: {
        苇草: { mode: 'bind', packId: 'avg_1020_reed2_1' },
      },
    });
    expect(skin.element.querySelector('.ark-sp-override-item')?.textContent).toContain(
      '异格·焰影苇草',
    );

    // 3. 搜索未收录的 OC 名字「艾瑟恩」→ 一键锁定无立绘
    if (searchInput) {
      searchInput.value = '艾瑟恩';
      searchInput.dispatchEvent(new Event('input'));
    }
    const ocNoneBtn = skin.element.querySelector<HTMLButtonElement>(
      'button[data-ark-action="lock-custom-character-none"]',
    );
    expect(ocNoneBtn).not.toBeNull();
    ocNoneBtn?.click();
    expect(onOverrides).toHaveBeenLastCalledWith({
      userCustomPortraitId: '/user/files/ark_user_portrait_abc123.webp',
      characterLocks: {
        苇草: { mode: 'bind', packId: 'avg_1020_reed2_1' },
        艾瑟恩: { mode: 'none' },
      },
    });

    skin.dispose();
  });
});
