/**
 * 正式 AVG 皮肤：顶部极简 HUD + 底部黑渐变对白栏。
 * 纯 DOM 结构，不持有业务状态；所有按钮只调用注入的回调。
 */

export interface AvgSkinOptions {
  readonly doc: Document;
  readonly onPrev: () => void;
  readonly onAuto: () => void;
  readonly onSkip: () => void;
  readonly onToggle: () => void;
}

export interface AvgSkin {
  readonly element: HTMLElement;
  setSpeaker(speaker: string | null): void;
  setText(text: string): void;
  setAdvance(done: boolean): void;
  setAuto(on: boolean): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

interface HudButtonSpec {
  readonly className: string;
  readonly icon: string;
  readonly label: string;
  readonly onClick: () => void;
}

export function createAvgSkin(options: AvgSkinOptions): AvgSkin {
  const { doc } = options;

  const element = doc.createElement('div');
  element.className = 'ark-sp-skin';

  const hud = doc.createElement('div');
  hud.className = 'ark-sp-hud';

  const hudLeft = doc.createElement('div');
  hudLeft.className = 'ark-sp-hud-left';

  const hudActions = doc.createElement('div');
  hudActions.className = 'ark-sp-hud-actions';

  const iconButtons: readonly HudButtonSpec[] = [
    { className: 'ark-sp-hud-btn', icon: 'setting', label: '设置', onClick: options.onToggle },
    { className: 'ark-sp-hud-btn', icon: 'exit', label: '退出', onClick: options.onToggle },
    { className: 'ark-sp-hud-btn', icon: 'hide', label: '隐藏', onClick: options.onToggle },
  ];

  for (const spec of iconButtons) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = spec.className;
    button.dataset.icon = spec.icon;
    button.setAttribute('aria-label', spec.label);
    button.title = spec.label;
    button.addEventListener('click', () => {
      spec.onClick();
    });
    hudLeft.appendChild(button);
  }

  const prev = doc.createElement('button');
  prev.type = 'button';
  prev.className = 'ark-sp-prev';
  prev.textContent = '上一句';
  prev.setAttribute('aria-label', '上一句');
  prev.addEventListener('click', () => {
    options.onPrev();
  });

  const auto = doc.createElement('button');
  auto.type = 'button';
  auto.className = 'ark-sp-auto';
  auto.textContent = '自动';
  auto.setAttribute('aria-label', '自动播放');
  auto.setAttribute('aria-pressed', 'false');
  auto.addEventListener('click', () => {
    options.onAuto();
  });

  const skip = doc.createElement('button');
  skip.type = 'button';
  skip.className = 'ark-sp-skip';
  skip.textContent = '跳过';
  skip.setAttribute('aria-label', '跳过');
  skip.addEventListener('click', () => {
    options.onSkip();
  });

  hudActions.append(prev, auto, skip);
  hud.append(hudLeft, hudActions);

  const caption = doc.createElement('div');
  caption.className = 'ark-sp-caption';

  const speaker = doc.createElement('div');
  speaker.className = 'ark-sp-speaker';

  const text = doc.createElement('div');
  text.className = 'ark-sp-text';

  const advance = doc.createElement('span');
  advance.className = 'ark-sp-advance';
  advance.setAttribute('aria-hidden', 'true');

  caption.append(speaker, text, advance);
  element.append(hud, caption);

  function setSpeaker(value: string | null): void {
    if (value === null || value.trim().length === 0) {
      speaker.textContent = '';
      speaker.setAttribute('data-narrator', '');
      return;
    }
    speaker.textContent = value;
    speaker.removeAttribute('data-narrator');
  }

  function setText(value: string): void {
    text.textContent = value;
    text.scrollTop = 0;
  }

  function setAdvance(done: boolean): void {
    if (done) {
      caption.setAttribute('data-done', '');
      advance.setAttribute('data-done', '');
    } else {
      caption.removeAttribute('data-done');
      advance.removeAttribute('data-done');
    }
  }

  function setAuto(on: boolean): void {
    auto.setAttribute('aria-pressed', String(on));
    auto.textContent = on ? '自动 ▶▶▶' : '自动';
  }

  function setVisible(visible: boolean): void {
    element.hidden = !visible;
  }

  function dispose(): void {
    element.remove();
  }

  setSpeaker(null);
  setAdvance(false);

  return { element, setSpeaker, setText, setAdvance, setAuto, setVisible, dispose };
}
