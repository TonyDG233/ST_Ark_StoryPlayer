/**
 * 舞台渲染器：把 IR 顺序映射到 DOM/音频状态。
 * 单条指令失败只沉淀为 warning，继续执行后续指令；不读取画布像素。
 */

import type { PortraitLayoutTable } from '../core/data/catalogs';
import type { StageOp, StageScript } from '../core/ir/schema';
import type { AssetLoader } from './asset-loader';
import { AudioController } from './audio';
import { type CameraController, createCamera } from './camera';
import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';
import {
  type CanvasFactory,
  createSpriteLayer,
  type SpriteLayer,
  type SpriteMeta,
} from './sprites';
import { createTransitions, type TransitionController } from './transitions';

export interface DialogState {
  readonly speaker: string | null;
  readonly text: string;
  readonly visible: boolean;
  readonly done: boolean;
}

export type DialogMode = 'internal' | 'external';

export interface StageRendererOptions {
  doc?: Document;
  container: HTMLElement;
  assetLoader: AssetLoader;
  spriteMeta?: SpriteMeta;
  portraitLayouts?: PortraitLayoutTable;
  canvasFactory?: CanvasFactory;
  clock?: TimerClock;
  instant?: boolean;
  reducedMotion?: boolean;
  onDialog?: (state: DialogState) => void;
  dialogMode?: DialogMode;
}

export interface StageRenderResult {
  readonly warnings: readonly string[];
  readonly applied: number;
}

export interface StageRenderer {
  readonly root: HTMLElement;
  render(script: StageScript, options?: { slice?: number }): Promise<StageRenderResult>;
  getSprites(): SpriteLayer;
  getCamera(): CameraController;
  getAudio(): AudioController;
  dispose(): void;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createStageRenderer(options: StageRendererOptions): StageRenderer {
  const { container, assetLoader } = options;
  const doc = options.doc ?? container.ownerDocument;
  const clock = options.clock ?? createTimerClock(doc);
  const instant = options.instant ?? false;
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);

  const cameraHost = doc.createElement('div');
  cameraHost.className = 'ark-sp-camera';
  const root = doc.createElement('div');
  root.className = 'ark-sp-stage';
  if (instant || reduced) {
    root.dataset.noMotion = 'true';
  }

  const bgA = doc.createElement('div');
  bgA.className = 'ark-sp-bg-a';
  const bgB = doc.createElement('div');
  bgB.className = 'ark-sp-bg-b';

  const spriteLayer = createSpriteLayer({
    doc,
    loader: assetLoader,
    ...(options.canvasFactory === undefined ? {} : { canvasFactory: options.canvasFactory }),
    ...(options.spriteMeta === undefined ? {} : { spriteMeta: options.spriteMeta }),
    ...(options.portraitLayouts === undefined ? {} : { portraitLayouts: options.portraitLayouts }),
  });

  const cg = doc.createElement('div');
  cg.className = 'ark-sp-cg';

  const dialog = doc.createElement('div');
  dialog.className = 'ark-sp-dialog';
  const dialogName = doc.createElement('div');
  dialogName.className = 'ark-sp-dialog-name';
  const dialogText = doc.createElement('div');
  dialogText.className = 'ark-sp-dialog-text';
  dialog.append(dialogName, dialogText);

  const comm = doc.createElement('div');
  comm.className = 'ark-sp-comm';
  const commText = doc.createElement('div');
  commText.className = 'ark-sp-comm-text';
  comm.appendChild(commText);

  const overlay = doc.createElement('div');
  overlay.className = 'ark-sp-overlay';

  const blocker = doc.createElement('div');
  blocker.className = 'ark-sp-blocker';

  root.append(...[bgA, bgB, spriteLayer.element, cg, dialog, comm, overlay, blocker]);
  cameraHost.appendChild(root);
  container.appendChild(cameraHost);

  const camera = createCamera(cameraHost, { doc, reducedMotion: reduced, clock });
  const transitions: TransitionController = createTransitions({
    doc,
    overlay,
    backgrounds: { a: bgA, b: bgB },
    clock,
    reducedMotion: reduced,
  });
  const audio = new AudioController({
    doc,
    capability: (url) => assetLoader.getCapabilityForUrl(url),
    clock,
  });

  const timers = new Set<unknown>();
  let blockerListener: (() => void) | null = null;
  let dialogVariant: 'normal' | 'comm' | 'banner' = 'normal';
  let disposed = false;
  const dialogMode: DialogMode = options.dialogMode ?? 'internal';
  let dialogSpeaker: string | null = null;
  let dialogTextValue = '';
  let dialogVisible = false;
  let dialogDone = false;

  if (dialogMode === 'external') {
    dialog.dataset.external = 'true';
    comm.dataset.external = 'true';
  }

  function emitDialog(): void {
    if (options.onDialog === undefined) {
      return;
    }
    try {
      options.onDialog({
        speaker: dialogSpeaker,
        text: dialogTextValue,
        visible: dialogVisible,
        done: dialogDone,
      });
    } catch {
      // 外部皮肤异常不得中断演出。
    }
  }

  function schedule(callback: () => void, ms: number): void {
    const handle = clock.setTimeout(() => {
      timers.delete(handle);
      callback();
    }, ms);
    timers.add(handle);
  }

  function wait(ms: number): Promise<void> {
    if (instant || ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      schedule(resolve, ms);
    });
  }

  function showBlocker(visible: boolean): void {
    blocker.classList.toggle('ark-sp-visible', visible);
  }

  function removeBlockerListener(): void {
    if (blockerListener !== null) {
      blocker.removeEventListener('click', blockerListener);
      blockerListener = null;
    }
  }

  function setDialogText(speaker: string | null, text: string): void {
    dialogSpeaker = speaker;
    dialogTextValue = text;
    dialogVisible = true;
    dialogDone = true;
    const target = dialogVariant === 'comm' ? commText : dialogText;
    target.textContent = text;
    if (dialogVariant === 'comm') {
      comm.classList.add('ark-sp-visible');
      emitDialog();
      return;
    }
    dialogName.textContent = speaker ?? '';
    dialog.classList.add('ark-sp-visible');
    emitDialog();
  }

  async function applyOp(op: StageOp, warnings: string[]): Promise<void> {
    switch (op.op) {
      case 'stage.background': {
        const url = assetLoader.resolveUrl(op.id, 'background');
        if (url === null) {
          warnings.push(`背景不可用：${op.id}`);
          return;
        }
        await transitions.crossfadeBackground(url, {
          durationMs: instant ? 0 : (op.fadeMs ?? 300),
        });
        return;
      }
      case 'actor.enter':
      case 'actor.pose':
      case 'actor.exit':
      case 'actor.focus': {
        const result = await spriteLayer.apply([op]);
        warnings.push(...result.warnings);
        return;
      }
      case 'camera.shake': {
        camera.shake({ amplitude: op.amplitude, durationMs: instant ? 0 : op.durationMs });
        return;
      }
      case 'camera.zoom': {
        camera.zoom({ scale: op.scale, durationMs: instant ? 0 : op.durationMs });
        return;
      }
      case 'screen.fade': {
        await transitions.fade({
          direction: op.direction,
          ...(op.color === undefined ? {} : { color: op.color }),
          durationMs: instant ? 0 : op.durationMs,
        });
        return;
      }
      case 'screen.flash': {
        await transitions.flash({
          color: op.color,
          durationMs: instant ? 0 : op.durationMs,
        });
        return;
      }
      case 'text.say': {
        setDialogText(op.speaker, op.text);
        return;
      }
      case 'text.narrate': {
        setDialogText(null, op.text);
        return;
      }
      case 'ui.dialog': {
        dialogVisible = op.visible;
        if (op.variant === 'banner') {
          root.classList.toggle('ark-sp-banner', op.visible);
          emitDialog();
          return;
        }
        dialogVariant = op.variant;
        const target = op.variant === 'comm' ? comm : dialog;
        target.classList.toggle('ark-sp-visible', op.visible);
        emitDialog();
        return;
      }
      case 'audio.bgm': {
        const url = assetLoader.resolveUrl(op.key, 'bgm');
        if (url === null) {
          warnings.push(`BGM 不可用：${op.key}`);
        }
        audio.playBgm(op.key, url, { fadeMs: op.fadeMs ?? 0 });
        return;
      }
      case 'audio.stopBgm': {
        audio.stopBgm(op.fadeMs ?? 0);
        return;
      }
      case 'audio.sfx': {
        const url = assetLoader.resolveUrl(op.key, 'sfx');
        if (url === null) {
          warnings.push(`音效不可用：${op.key}`);
        }
        audio.playSfx(op.key, url);
        return;
      }
      case 'ctrl.delay': {
        await wait(op.ms);
        return;
      }
      case 'ctrl.block': {
        showBlocker(true);
        removeBlockerListener();
        if (op.until === 'timer') {
          const ms = instant ? 0 : (op.ms ?? 0);
          if (ms === 0) {
            showBlocker(false);
          } else {
            schedule(() => {
              showBlocker(false);
            }, ms);
          }
          return;
        }
        blockerListener = () => {
          removeBlockerListener();
          showBlocker(false);
        };
        blocker.addEventListener('click', blockerListener);
        return;
      }
      default: {
        const exhaustive: never = op;
        warnings.push(`未支持的指令：${String(exhaustive)}`);
      }
    }
  }

  const renderer: StageRenderer = {
    root,
    async render(script, renderOptions) {
      const warnings: string[] = [];
      let applied = 0;
      if (renderOptions?.slice !== undefined) {
        warnings.push('slice 参数不会裁剪 IR；调用方需先按 slice 裁好 ops');
      }
      for (const op of script.ops) {
        try {
          await applyOp(op, warnings);
          applied += 1;
        } catch (error) {
          warnings.push(`指令 ${op.op} 执行失败：${describeError(error)}`);
        }
      }
      return { warnings, applied };
    },
    getSprites() {
      return spriteLayer;
    },
    getCamera() {
      return camera;
    },
    getAudio() {
      return audio;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      removeBlockerListener();
      for (const handle of timers) {
        clock.clearTimeout(handle);
      }
      timers.clear();
      audio.dispose();
      camera.dispose();
      transitions.dispose();
      spriteLayer.dispose();
      cameraHost.remove();
    },
  };

  return renderer;
}
