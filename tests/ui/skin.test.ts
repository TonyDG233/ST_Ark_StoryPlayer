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
    const flushUi = () => new Promise((r) => setTimeout(r, 0));
    const searchInput = skin.element.querySelector<HTMLInputElement>(
      'input[data-ark-portrait-lock="search"]',
    );
    expect(searchInput).not.toBeNull();
    if (searchInput) {
      searchInput.value = '苇草';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await flushUi();
    const candidateBtn = skin.element.querySelector<HTMLButtonElement>(
      'button[data-ark-portrait-candidate="苇草"]',
    );
    expect(candidateBtn).not.toBeNull();
    candidateBtn?.click();
    await flushUi();

    const alterCard = skin.element.querySelector<HTMLButtonElement>(
      'button[data-ark-form-pack="avg_1020_reed2_1"]',
    );
    expect(alterCard).not.toBeNull();
    alterCard?.click();
    await flushUi();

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
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await flushUi();
    const ocNoneBtn = skin.element.querySelector<HTMLButtonElement>(
      'button[data-ark-action="lock-custom-character-none"]',
    );
    expect(ocNoneBtn).not.toBeNull();
    ocNoneBtn?.click();
    await flushUi();
    expect(onOverrides).toHaveBeenLastCalledWith({
      userCustomPortraitId: '/user/files/ark_user_portrait_abc123.webp',
      characterLocks: {
        苇草: { mode: 'bind', packId: 'avg_1020_reed2_1' },
        艾瑟恩: { mode: 'none' },
      },
    });

    skin.dispose();
  });

  it('LOG 酒馆原文与侧栏均支持显示未渲染楼层，确认渲染后关闭浮层并触发跳转渲染回调', () => {
    const onJump = vi.fn();
    const skin = createAvgSkin({
      doc: document,
      onPrev: vi.fn(),
      onAuto: vi.fn(),
      onSkip: vi.fn(),
      onToggle: vi.fn(),
      onJumpToRenderedFloor: onJump,
    });
    document.body.appendChild(skin.element);

    skin.setChatLogContext({
      activeMesId: 3,
      tavernMessages: [
        {
          mesId: 1,
          swipeId: 0,
          isUser: false,
          isSystem: true,
          speaker: '阿米娅',
          text: '博士，我们该出发了。',
          cached: false,
          current: false,
        },
        {
          mesId: 2,
          swipeId: 0,
          isUser: true,
          isSystem: false,
          speaker: '博士',
          text: '走吧。',
          cached: false,
          current: false,
        },
        {
          mesId: 3,
          swipeId: 0,
          isUser: false,
          isSystem: false,
          speaker: '阿米娅',
          text: '抵达切尔诺伯格。',
          cached: true,
          current: true,
        },
      ],
      renderedFloors: [
        {
          mesId: 1,
          swipeId: 0,
          speaker: '阿米娅',
          preview: '博士，我们该出发了。',
          current: false,
          cached: false,
        },
        {
          mesId: 3,
          swipeId: 0,
          speaker: '阿米娅',
          preview: '抵达切尔诺伯格。',
          current: true,
          cached: true,
        },
      ],
    });
    skin.setOverlay('history');

    // 侧栏展示未渲染楼层 #1 且带有 data-uncached
    const railBtn1 = skin.element.querySelector<HTMLButtonElement>(
      '.ark-sp-floor-rail-btn[data-ark-mesid="1"]',
    );
    expect(railBtn1).not.toBeNull();
    expect(railBtn1?.hasAttribute('data-uncached')).toBe(true);

    // 酒馆原文 #1 带「未渲染 · 渲染」按钮，用户楼 #2 不带渲染按钮
    const renderBtn1 = skin.element.querySelector<HTMLButtonElement>(
      '.ark-sp-tavern-item[data-ark-mesid="1"] .ark-sp-tavern-tag-render',
    );
    expect(renderBtn1?.textContent).toBe('未渲染 · 渲染');
    expect(
      skin.element.querySelector(
        '.ark-sp-tavern-item[data-ark-mesid="2"] .ark-sp-tavern-tag-render',
      ),
    ).toBeNull();

    // 点击侧栏 #1 -> 弹出确认渲染提示条；点击确认渲染 -> 关闭 LOG 并回调 onJump(1)
    railBtn1?.click();
    const confirmBar = skin.element.querySelector<HTMLElement>('.ark-sp-rail-confirm');
    const confirmText = skin.element.querySelector<HTMLElement>('.ark-sp-rail-confirm-text');
    const confirmOk = skin.element.querySelector<HTMLButtonElement>('.ark-sp-rail-confirm-ok');
    expect(confirmBar?.hidden).toBe(false);
    expect(confirmText?.textContent).toContain('确认渲染并播放第 #1 楼');
    expect(confirmOk?.textContent).toBe('确认渲染');

    confirmOk?.click();
    expect(skin.getOverlay()).toBe('none');
    expect(onJump).toHaveBeenCalledWith(1);

    skin.dispose();
  });

  it('打字机增量更新就地复用已有文本节点，终态回复选项默认精简 3 项且可展开其余项', () => {
    const skin = createAvgSkin({
      doc: document,
      onPrev: () => {},
      onAuto: () => {},
      onSkip: () => {},
      onToggle: () => {},
      onSendReply: vi.fn(),
    });
    document.body.appendChild(skin.element);
    skin.setInlineComposerEnabled(true);

    // 1) 增量就地更新不重建 TextNode / <span>
    skin.setRichRuns([{ text: '你', color: null, bold: false, italic: false, size: null }]);
    const textEl = skin.element.querySelector<HTMLElement>('.ark-sp-text');
    const firstNode = textEl?.firstChild;
    skin.setRichRuns(
      [{ text: '你好，博士', color: null, bold: false, italic: false, size: null }],
      {
        incremental: true,
      },
    );
    expect(textEl?.firstChild).toBe(firstNode);
    expect(textEl?.textContent).toBe('你好，博士');

    // 2) 终态选项超过 3 项时默认仅显示前 3 项 + 展开按钮，避免滚动条
    skin.setDecision({
      options: ['选项一', '选项二', '选项三', '选项四', '选项五'],
      values: ['1', '2', '3', '4', '5'],
      terminal: true,
    });
    expect(skin.element.querySelectorAll('.ark-sp-choice')).toHaveLength(3);
    const moreBtn = skin.element.querySelector<HTMLButtonElement>('.ark-sp-choice-more');
    expect(moreBtn?.textContent).toContain('展开其余 2 项');
    moreBtn?.click();
    expect(skin.element.querySelectorAll('.ark-sp-choice')).toHaveLength(5);
    expect(skin.element.querySelector('.ark-sp-choice-more')).toBeNull();

    skin.dispose();
  });

  it('LOG 右侧渲染楼层纵栏点击楼层时保持纵栏停留原位，不弹回底部最新楼层', () => {
    const skin = createAvgSkin({
      doc: document,
      onPrev: () => {},
      onAuto: () => {},
      onSkip: () => {},
      onToggle: () => {},
    });
    document.body.appendChild(skin.element);

    const renderedFloors = Array.from({ length: 20 }, (_, i) => ({
      mesId: i + 1,
      swipeId: 0,
      speaker: `角色${i + 1}`,
      preview: `第 ${i + 1} 楼内容`,
      current: i === 19,
      cached: true,
    }));
    const tavernMessages = renderedFloors.map((f) => ({
      mesId: f.mesId,
      swipeId: 0,
      isUser: false,
      isSystem: false,
      speaker: f.speaker,
      text: f.preview,
      cached: true,
      current: f.current,
    }));

    skin.setChatLogContext({
      activeMesId: 20,
      tavernMessages,
      renderedFloors,
    });
    skin.setOverlay('history');
    // 切换至酒馆原消息页签
    skin.element.querySelector<HTMLButtonElement>('.ark-sp-log-tab:last-of-type')?.click();

    const railList = skin.element.querySelector<HTMLElement>('.ark-sp-floor-rail-list');
    expect(railList).not.toBeNull();
    const currentBtn = skin.element.querySelector<HTMLButtonElement>(
      '.ark-sp-floor-rail-btn[data-current]',
    );
    const currentScrollSpy = vi.fn();
    if (currentBtn !== null) {
      currentBtn.scrollIntoView = currentScrollSpy;
    }

    // 模拟用户将右侧纵栏向上滚到顶部并点击 #2 楼
    if (railList !== null) {
      railList.scrollTop = 12;
    }
    const btn2 = skin.element.querySelector<HTMLButtonElement>(
      '.ark-sp-floor-rail-btn[data-ark-mesid="2"]',
    );
    btn2?.click();

    expect(railList?.scrollTop).toBe(12);
    expect(currentScrollSpy).not.toHaveBeenCalled();

    skin.dispose();
  });
});
