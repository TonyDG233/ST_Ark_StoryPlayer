import { ARK_PLAYER_ROOT_ID } from '../types/domain';

/** 挂载（或复用）播放器根容器；不写入任何业务内容。 */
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
  return root;
}
