import { ARK_PLAYER_ROOT_ID } from '../types/domain';
import { createStageFrame } from '../ui/skin/frame';
import { createAvgSkin } from '../ui/skin/skin';

/**
 * 组合根挂载：创建（或复用）播放器根容器，并在其中装配 1280×720 舞台框与正式皮肤。
 * 只搭骨架、不写业务内容；默认整体隐藏，由播放器状态机显式展开。
 */
export function mountStage(doc: Document = document, version = '0.0.0-dev'): HTMLElement {
  const existing = doc.getElementById(ARK_PLAYER_ROOT_ID);
  if (existing !== null) {
    return existing;
  }

  const root = doc.createElement('div');
  root.id = ARK_PLAYER_ROOT_ID;
  root.className = 'ark-player';
  root.dataset.arkVersion = version;
  root.hidden = true;
  doc.body.appendChild(root);

  const frame = createStageFrame({ doc, container: root });
  const skin = createAvgSkin({
    doc,
    onPrev() {},
    onAuto() {},
    onSkip() {},
    onToggle() {},
  });
  skin.setVisible(false);
  frame.element.appendChild(skin.element);

  return root;
}
