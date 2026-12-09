/**
 * 舞台渲染器：把 IR 顺序映射到 DOM/音频状态。
 * 严格遵循客户端 `LayerGraph` 相机内外分层：
 * - 相机内（`.ark-sp-camera`）：双层背景 → 立绘四槽（m→l→r）→ 前景 CG；
 * - 相机外（`.ark-sp-stage` 顶层）：遮罩（Blocker/fade/flash）→ 全舞台暗角渐变 → 对白/通讯/输入阻断。
 * 单条指令失败只沉淀为 warning，继续执行后续指令；不读取画布像素。
 */

import type { PortraitLayoutTable } from '../core/data/catalogs';
import type { StageOp, StageScript } from '../core/ir/schema';
import type { StageState } from '../core/stage/stage-at';
import { expandStoryMacros, type MacroContext } from '../core/text/macros';
import { type AssetLoader, domainOf } from './asset-loader';
import { AudioController } from './audio';
import { type CameraController, createCamera } from './camera';
import { type CurtainLayer, createCurtainLayer } from './curtain';
import { createEffectsLayer, type EffectsLayer } from './effects';
import { createTimerClock, type TimerClock } from './internal/clock';
import { prefersReducedMotion } from './internal/motion';
import { createLocationBannerLayer, type LocationBannerLayer } from './location-banner';
import { createOverlayTextLayer, type OverlayTextLayer } from './overlay-text';
import { renderRichText } from './rich-text-dom';
import { createShowItemLayer, type ShowItemLayer } from './show-item';
import {
  type CanvasFactory,
  type CustomPortraitMeta,
  createSpriteLayer,
  type SlotIndex,
  type SpriteLayer,
  type SpriteMeta,
} from './sprites';
import { createStageExtrasLayer, type StageExtrasLayer } from './stage-extras';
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
  onOverlayTypingComplete?: () => void;
  dialogMode?: DialogMode;
  macros?: MacroContext;
}

export interface StageRenderResult {
  readonly warnings: readonly string[];
  readonly applied: number;
}

export interface StageRenderer {
  readonly root: HTMLElement;
  render(script: StageScript, options?: { slice?: number }): Promise<StageRenderResult>;
  applyOp(op: StageOp, options?: { instant?: boolean }): Promise<readonly string[]>;
  applySnapshot(state: StageState): Promise<readonly string[]>;
  setMacros(next?: MacroContext): void;
  setMarkdownEmphasis?(enabled: boolean): void;
  setPortraitLayouts(next?: PortraitLayoutTable): void;
  setCustomPortraitMeta(meta: CustomPortraitMeta): void;
  setVignetteVisible(visible: boolean): void;
  setVignetteAlpha(alphaPercent: number): void;
  cancelPendingWaits(options?: { keepBanner?: boolean }): void;
  reset(): void;
  getSprites(): SpriteLayer;
  getCamera(): CameraController;
  getAudio(): AudioController;
  getEffects(): EffectsLayer;
  getOverlayText(): OverlayTextLayer;
  getLocationBanner(): LocationBannerLayer;
  dispose(): void;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatImageTransform(op: {
  x?: number;
  y?: number;
  xScale?: number;
  yScale?: number;
}): string {
  const x = op.x ?? 0;
  const y = op.y ?? 0;
  const xs = op.xScale ?? 1;
  const ys = op.yScale ?? 1;
  if (x === 0 && y === 0 && xs === 1 && ys === 1) {
    return '';
  }
  return `translate3d(${x}px, ${-y}px, 0) scale(${xs}, ${ys})`;
}

export function createStageRenderer(options: StageRendererOptions): StageRenderer {
  const { container, assetLoader } = options;
  const doc = options.doc ?? container.ownerDocument;
  const clock = options.clock ?? createTimerClock(doc);
  const defaultInstant = options.instant ?? false;
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);

  const root = doc.createElement('div');
  root.className = 'ark-sp-stage';
  if (defaultInstant || reduced) {
    root.dataset.noMotion = 'true';
  }

  // 相机内场景层：震屏与镜头缩放仅作用于背景、立绘与前景 CG，绝不晃动对话框与 HUD。
  const cameraHost = doc.createElement('div');
  cameraHost.className = 'ark-sp-camera';

  const bgA = doc.createElement('div');
  bgA.className = 'ark-sp-bg-a';
  const bgB = doc.createElement('div');
  bgB.className = 'ark-sp-bg-b';

  const spriteLayer = createSpriteLayer({
    doc,
    loader: assetLoader,
    clock,
    instant: defaultInstant || reduced,
    ...(options.canvasFactory === undefined ? {} : { canvasFactory: options.canvasFactory }),
    ...(options.spriteMeta === undefined ? {} : { spriteMeta: options.spriteMeta }),
    ...(options.portraitLayouts === undefined ? {} : { portraitLayouts: options.portraitLayouts }),
  });

  const cg = doc.createElement('div');
  cg.className = 'ark-sp-cg';

  const showItemLayer: ShowItemLayer = createShowItemLayer({
    doc,
    loader: assetLoader,
    clock,
    reducedMotion: reduced,
  });

  const extras: StageExtrasLayer = createStageExtrasLayer({
    doc,
    loader: assetLoader,
    clock,
    reducedMotion: reduced,
    ...(options.portraitLayouts === undefined ? {} : { portraitLayouts: options.portraitLayouts }),
  });

  const effects: EffectsLayer = createEffectsLayer({
    doc,
    reducedMotion: reduced,
  });

  cameraHost.append(
    bgA,
    bgB,
    extras.largeBgEl,
    effects.bgCanvas,
    spriteLayer.element,
    effects.fgCanvas,
    cg,
    showItemLayer.element,
    extras.cgItemsEl,
    extras.interludesEl,
    extras.cutinsEl,
  );

  // 相机外覆盖层：Blocker → 动态铭文 → 八向幕布 → 全舞台暗角渐变 → 字幕/贴纸/弹窗通讯 → 内部回退对白/通讯 → 输入阻断。
  const overlay = doc.createElement('div');
  overlay.className = 'ark-sp-overlay';

  const curtainLayer: CurtainLayer = createCurtainLayer({
    doc,
    clock,
    reducedMotion: reduced,
  });

  const vignette = doc.createElement('div');
  vignette.className = 'ark-sp-vignette';
  vignette.setAttribute('aria-hidden', 'true');

  const overlayTextLayer: OverlayTextLayer = createOverlayTextLayer(doc, {
    clock,
    reducedMotion: reduced,
    ...(options.onOverlayTypingComplete === undefined
      ? {}
      : { onTypingComplete: options.onOverlayTypingComplete }),
  });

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

  const locationBannerLayer = createLocationBannerLayer(doc, {
    clock,
    reducedMotion: reduced,
  });

  const blocker = doc.createElement('div');
  blocker.className = 'ark-sp-blocker';

  root.append(
    cameraHost,
    overlay,
    extras.animTextEl,
    curtainLayer.element,
    vignette,
    overlayTextLayer.element,
    locationBannerLayer.element,
    dialog,
    comm,
    blocker,
  );
  container.appendChild(root);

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
    onCorsBlocked: (url) => {
      const host = domainOf(url);
      if (host.length > 0) {
        assetLoader.setCapability(host, 'blocked');
      }
    },
    clock,
  });

  const timers = new Set<unknown>();
  const pendingWaitResolvers = new Set<() => void>();
  let activeMacros: MacroContext | undefined = options.macros;
  let blockerListener: (() => void) | null = null;
  let dialogVariant: 'normal' | 'comm' | 'banner' = 'normal';
  let disposed = false;
  const dialogMode: DialogMode = options.dialogMode ?? 'internal';
  let dialogSpeaker: string | null = null;
  let dialogTextValue = '';
  let dialogVisible = false;
  let dialogDone = false;
  let bgToken = 0;
  let cgToken = 0;
  let markdownEmphasis = false;
  let cgTransform = { x: 0, y: 0, xScale: 1, yScale: 1, rotate: 0 };

  function formatCgTransform(t: typeof cgTransform): string {
    const base = formatImageTransform(t);
    const rot = t.rotate !== 0 ? `rotate(${t.rotate}deg)` : '';
    return [base, rot].filter((part) => part.length > 0).join(' ');
  }

  const focusoutTargets = {
    bg: [bgA, bgB, extras.largeBgEl] as readonly HTMLElement[],
    char: spriteLayer.element,
    cg,
    cgitem: extras.cgItemsEl,
  };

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

  function wait(ms: number, instantMode: boolean): Promise<void> {
    if (instantMode || ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = (): void => {
        pendingWaitResolvers.delete(done);
        resolve();
      };
      pendingWaitResolvers.add(done);
      schedule(done, ms);
    });
  }

  function cancelPendingWaits(cancelOptions?: { keepBanner?: boolean }): void {
    for (const handle of timers) {
      clock.clearTimeout(handle);
    }
    timers.clear();
    for (const done of [...pendingWaitResolvers]) {
      done();
    }
    pendingWaitResolvers.clear();
    transitions.cancelPending();
    if (cancelOptions?.keepBanner !== true) {
      locationBannerLayer.clear();
    }
  }

  function expandText(raw: string): string {
    return expandStoryMacros(raw, activeMacros);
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
    const resolvedSpeaker = speaker === null ? null : expandText(speaker);
    const resolvedText = expandText(text);
    dialogSpeaker = resolvedSpeaker;
    dialogTextValue = resolvedText;
    dialogVisible = true;
    dialogDone = true;
    const target = dialogVariant === 'comm' ? commText : dialogText;
    renderRichText(doc, target, resolvedText, undefined, { markdownEmphasis });
    if (dialogVariant === 'comm') {
      comm.classList.add('ark-sp-visible');
      emitDialog();
      return;
    }
    dialogName.textContent = resolvedSpeaker ?? '';
    dialog.classList.add('ark-sp-visible');
    emitDialog();
  }

  async function applyCgImage(
    op: Extract<StageOp, { op: 'stage.image' }>,
    warnings: string[],
    instantMode: boolean,
  ): Promise<void> {
    cgToken += 1;
    const token = cgToken;
    const fadeMs = instantMode || reduced ? 0 : (op.fadeMs ?? 0);
    if (op.id === null) {
      cg.style.transition = fadeMs === 0 ? 'none' : `opacity ${fadeMs}ms linear`;
      cg.classList.remove('ark-sp-visible');
      if (fadeMs > 0 && op.block === true) {
        await wait(fadeMs, instantMode);
      }
      if (token === cgToken) {
        cg.replaceChildren();
      }
      return;
    }

    let img: HTMLImageElement;
    try {
      img = await assetLoader.loadImage(op.id, 'cg');
    } catch (error) {
      warnings.push(`前景 CG 不可用：${op.id}（${describeError(error)}）`);
      return;
    }
    if (disposed || token !== cgToken) {
      return;
    }
    img.className = 'ark-sp-cg-img';
    cgTransform = {
      x: op.x ?? 0,
      y: op.y ?? 0,
      xScale: op.xScale ?? 1,
      yScale: op.yScale ?? 1,
      rotate: 0,
    };
    img.style.transform = formatCgTransform(cgTransform);
    cg.replaceChildren(img);
    if (fadeMs > 0) {
      cg.style.transition = 'none';
      cg.classList.remove('ark-sp-visible');
      void cg.offsetWidth;
      cg.style.transition = `opacity ${fadeMs}ms linear`;
      cg.classList.add('ark-sp-visible');
    } else {
      cg.style.transition = 'none';
      cg.classList.add('ark-sp-visible');
    }
    if (fadeMs > 0 && op.block === true) {
      await wait(fadeMs, instantMode);
    }
  }

  async function applyCgTween(
    op: Extract<StageOp, { op: 'stage.imageTween' }>,
    instantMode: boolean,
  ): Promise<void> {
    const img = cg.querySelector<HTMLElement>('.ark-sp-cg-img');
    const from = {
      x: op.xFrom ?? cgTransform.x,
      y: op.yFrom ?? cgTransform.y,
      xScale: op.xScaleFrom ?? cgTransform.xScale,
      yScale: op.yScaleFrom ?? cgTransform.yScale,
      rotate: cgTransform.rotate,
    };
    const to = {
      x: op.xTo ?? from.x,
      y: op.yTo ?? from.y,
      xScale: op.xScaleTo ?? from.xScale,
      yScale: op.yScaleTo ?? from.yScale,
      rotate: cgTransform.rotate,
    };
    cgTransform = to;
    if (img === null) {
      return;
    }
    const ms = instantMode || reduced ? 0 : Math.max(0, op.durationMs);
    if (ms > 0) {
      img.style.transition = 'none';
      img.style.transform = formatCgTransform(from);
      void img.offsetWidth;
      img.style.transition = `transform ${ms}ms linear`;
      img.style.transform = formatCgTransform(to);
      if (op.block === true) {
        await wait(ms, instantMode);
      }
    } else {
      img.style.transition = 'none';
      img.style.transform = formatCgTransform(to);
    }
  }

  async function executeOp(op: StageOp, warnings: string[], instantMode: boolean): Promise<void> {
    switch (op.op) {
      case 'stage.background': {
        bgToken += 1;
        const token = bgToken;
        if (op.id === null || op.id === 'bg_black') {
          await transitions.clearBackground(instantMode ? 0 : (op.fadeMs ?? 0));
          return;
        }
        const url = assetLoader.resolveUrl(op.id, 'background');
        if (url === null) {
          warnings.push(`背景不可用：${op.id}`);
          return;
        }
        // 先用独立 <img> 预载验证背景可用性：遇到 404/网络失败时保留当前画面并输出明确告警，绝不切出黑屏空白。
        try {
          await assetLoader.loadImage(op.id, 'background');
        } catch (error) {
          warnings.push(`背景加载失败（保持当前画面）：${op.id}（${describeError(error)}）`);
          return;
        }
        if (disposed || token !== bgToken) {
          return;
        }
        const transform = {
          ...(op.x === undefined ? {} : { x: op.x }),
          ...(op.y === undefined ? {} : { y: op.y }),
          ...(op.xScale === undefined ? {} : { xScale: op.xScale }),
          ...(op.yScale === undefined ? {} : { yScale: op.yScale }),
        };
        const p = transitions.crossfadeBackground(url, {
          durationMs: instantMode ? 0 : (op.fadeMs ?? 0),
          transform,
        });
        if (instantMode || op.block !== false) {
          await p;
        }
        return;
      }
      case 'stage.backgroundTween': {
        const p = transitions.tweenBackground({
          ...(op.xFrom === undefined ? {} : { xFrom: op.xFrom }),
          ...(op.xTo === undefined ? {} : { xTo: op.xTo }),
          ...(op.yFrom === undefined ? {} : { yFrom: op.yFrom }),
          ...(op.yTo === undefined ? {} : { yTo: op.yTo }),
          ...(op.xScaleFrom === undefined ? {} : { xScaleFrom: op.xScaleFrom }),
          ...(op.xScaleTo === undefined ? {} : { xScaleTo: op.xScaleTo }),
          ...(op.yScaleFrom === undefined ? {} : { yScaleFrom: op.yScaleFrom }),
          ...(op.yScaleTo === undefined ? {} : { yScaleTo: op.yScaleTo }),
          durationMs: instantMode ? 0 : op.durationMs,
          ...(op.ease === undefined ? {} : { ease: op.ease }),
        });
        if (instantMode || op.block === true) {
          await p;
        }
        return;
      }
      case 'stage.largeBg': {
        await extras.applyLargeBg(op, instantMode);
        return;
      }
      case 'stage.largeBgTween': {
        await extras.applyLargeBgTween(op, instantMode);
        return;
      }
      case 'stage.image': {
        await applyCgImage(op, warnings, instantMode);
        return;
      }
      case 'stage.imageTween': {
        await applyCgTween(op, instantMode);
        return;
      }
      case 'stage.imageRotate': {
        const img = cg.querySelector<HTMLElement>('.ark-sp-cg-img');
        cgTransform = { ...cgTransform, rotate: op.angle };
        if (img !== null) {
          const ms = instantMode || reduced ? 0 : Math.max(0, op.fadeMs);
          img.style.transition = ms > 0 ? `transform ${ms}ms ease-out` : 'none';
          img.style.transform = formatCgTransform(cgTransform);
          if (ms > 0 && op.block === true) {
            await wait(ms, instantMode);
          }
        }
        return;
      }
      case 'stage.cgItem': {
        await extras.applyCgItem(op, warnings, instantMode);
        return;
      }
      case 'stage.cutin': {
        await extras.applyCutin(op, warnings, instantMode);
        return;
      }
      case 'stage.interlude': {
        await extras.applyInterlude(op, warnings, instantMode);
        return;
      }
      case 'stage.itemShow': {
        const warn = await showItemLayer.show(
          {
            image: op.image,
            ...(op.fadeStyle === undefined ? {} : { fadeStyle: op.fadeStyle }),
            fadeMs: instantMode ? 0 : op.fadeMs,
            ...(op.offsetX === undefined ? {} : { offsetX: op.offsetX }),
            ...(op.offsetY === undefined ? {} : { offsetY: op.offsetY }),
            ...(op.width === undefined ? {} : { width: op.width }),
          },
          instantMode,
        );
        if (warn !== null) {
          warnings.push(warn);
        }
        return;
      }
      case 'stage.itemHide': {
        await showItemLayer.hide(op.fadeMs, instantMode);
        return;
      }
      case 'stage.bgEffect': {
        const info = effects.applyBgEffect(op, instantMode);
        if (info !== null) {
          warnings.push(info);
        }
        return;
      }
      case 'stage.effect': {
        const info = effects.applyEffect(op, instantMode);
        if (info !== null) {
          warnings.push(info);
        }
        return;
      }
      case 'actor.enter':
      case 'actor.pose':
      case 'actor.action':
      case 'actor.exit':
      case 'actor.focus': {
        const result = await spriteLayer.apply([op], { instant: instantMode });
        warnings.push(...result.warnings);
        return;
      }
      case 'camera.shake': {
        if (instantMode) {
          return;
        }
        camera.shake({
          amplitude: op.amplitude,
          durationMs: op.durationMs,
          ...(op.xStrength === undefined ? {} : { xStrength: op.xStrength }),
          ...(op.yStrength === undefined ? {} : { yStrength: op.yStrength }),
          ...(op.vibrato === undefined ? {} : { vibrato: op.vibrato }),
          ...(op.randomness === undefined ? {} : { randomness: op.randomness }),
          ...(op.fadeOut === undefined ? {} : { fadeOut: op.fadeOut }),
          ...(op.stop === undefined ? {} : { stop: op.stop }),
        });
        if (op.block === true && op.stop !== true && op.durationMs > 0) {
          await wait(op.durationMs, instantMode);
        }
        return;
      }
      case 'camera.zoom': {
        camera.zoom({ scale: op.scale, durationMs: instantMode ? 0 : op.durationMs });
        return;
      }
      case 'camera.effect': {
        const p = camera.setEffect({
          effect: op.effect,
          amount: op.amount,
          ...(op.initAmount === undefined ? {} : { initAmount: op.initAmount }),
          durationMs: instantMode ? 0 : op.durationMs,
          ...(op.keep === undefined ? {} : { keep: op.keep }),
        });
        if (instantMode || op.block === true) {
          await p;
        }
        return;
      }
      case 'camera.focusout': {
        await extras.applyFocusout(op, focusoutTargets, instantMode);
        return;
      }
      case 'screen.fade': {
        await transitions.fade({
          direction: op.direction,
          ...(op.color === undefined ? {} : { color: op.color }),
          durationMs: instantMode ? 0 : op.durationMs,
        });
        return;
      }
      case 'screen.flash': {
        await transitions.flash({
          color: op.color,
          durationMs: instantMode ? 0 : op.durationMs,
        });
        return;
      }
      case 'screen.blocker': {
        const durationMs = instantMode ? 0 : op.durationMs;
        const p = transitions.setBlocker({
          r: op.r,
          g: op.g,
          b: op.b,
          a: op.a,
          ...(op.aFrom === undefined ? {} : { aFrom: op.aFrom }),
          durationMs,
        });
        if (instantMode || op.block === true) {
          await p;
        }
        return;
      }
      case 'screen.curtain': {
        const p = curtainLayer.apply(
          {
            direction: op.direction,
            ...(op.fillFrom === undefined ? {} : { fillFrom: op.fillFrom }),
            ...(op.fillTo === undefined ? {} : { fillTo: op.fillTo }),
            ...(op.alpha === undefined ? {} : { alpha: op.alpha }),
            ...(op.alphaFrom === undefined ? {} : { alphaFrom: op.alphaFrom }),
            fadeMs: op.fadeMs,
            ...(op.grad === undefined ? {} : { grad: op.grad }),
            ...(op.delayMs === undefined ? {} : { delayMs: op.delayMs }),
          },
          instantMode,
        );
        if (instantMode || op.block === true) {
          await p;
        }
        return;
      }
      case 'text.say': {
        overlayTextLayer.setPopup(null);
        setDialogText(op.speaker, op.text);
        return;
      }
      case 'text.narrate': {
        overlayTextLayer.setPopup(null);
        setDialogText(null, op.text);
        return;
      }
      case 'text.multiline': {
        overlayTextLayer.setPopup(null);
        setDialogText(op.speaker ?? null, op.text);
        return;
      }
      case 'text.subtitle': {
        if (op.text === null) {
          overlayTextLayer.setSubtitle(null, instantMode);
        } else {
          overlayTextLayer.setSubtitle(
            {
              text: expandText(op.text),
              ...(op.x === undefined ? {} : { x: op.x }),
              ...(op.y === undefined ? {} : { y: op.y }),
              ...(op.width === undefined ? {} : { width: op.width }),
              ...(op.size === undefined ? {} : { size: op.size }),
              ...(op.alignment === undefined ? {} : { alignment: op.alignment }),
              ...(op.delayMs === undefined ? {} : { delayMs: op.delayMs }),
              markdownEmphasis,
            },
            instantMode,
          );
        }
        return;
      }
      case 'text.sticker': {
        if (op.text === null) {
          overlayTextLayer.setSticker(op.id, null, instantMode);
        } else {
          overlayTextLayer.setSticker(
            op.id,
            {
              id: op.id,
              text: expandText(op.text),
              ...(op.x === undefined ? {} : { x: op.x }),
              ...(op.y === undefined ? {} : { y: op.y }),
              ...(op.width === undefined ? {} : { width: op.width }),
              ...(op.size === undefined ? {} : { size: op.size }),
              ...(op.alignment === undefined ? {} : { alignment: op.alignment }),
              ...(op.color === undefined ? {} : { color: op.color }),
              ...(op.delayMs === undefined ? {} : { delayMs: op.delayMs }),
              ...(op.multi === undefined ? {} : { multi: op.multi }),
              ...(op.durationMs === undefined ? {} : { durationMs: op.durationMs }),
              markdownEmphasis,
            },
            instantMode,
          );
        }
        return;
      }
      case 'text.stickerClear': {
        overlayTextLayer.clearStickers();
        return;
      }
      case 'text.anim': {
        if (op.text === null) {
          extras.applyAnimText(op);
          locationBannerLayer.clear();
          return;
        }
        // 官剧全量 249 处地点铭牌均通过 animtext(name="group_location_stamp", style="avg_both|avg_only_medium|avg_only_heavy") 触发：
        // 直接走原版 1:1 罗盘指针 LocationBanner（非阻塞播放），消除旧版黄边占位框。
        if (
          typeof op.style === 'string' &&
          /^(?:group_location_stamp|avg_both|avg_only_medium|avg_only_heavy|avg_only_small)$/iu.test(
            op.style.trim(),
          )
        ) {
          const cleaned = expandText(op.text).replace(/<\/>/gu, '');
          const parts = cleaned
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          const title = parts[0];
          if (title !== undefined) {
            const subtitle = parts.length > 1 ? parts.slice(1).join(' · ') : undefined;
            void locationBannerLayer.show(
              {
                title,
                ...(subtitle === undefined ? {} : { subtitle }),
              },
              { instant: instantMode },
            );
            return;
          }
        }
        extras.applyAnimText({ ...op, text: expandText(op.text) });
        return;
      }
      case 'ui.popup': {
        const avatarUrl = op.head !== undefined ? assetLoader.resolveUrl(op.head, 'avatar') : null;
        overlayTextLayer.setPopup({
          ...(op.head === undefined ? {} : { head: op.head }),
          avatarUrl,
          text: expandText(op.text),
          ...(op.x === undefined ? {} : { x: op.x }),
          ...(op.y === undefined ? {} : { y: op.y }),
          ...(op.style === undefined ? {} : { style: op.style }),
          markdownEmphasis,
        });
        return;
      }
      case 'ui.location': {
        if (op.title === null) {
          locationBannerLayer.clear();
          return;
        }
        await locationBannerLayer.show(
          {
            title: expandText(op.title),
            ...(op.subtitle === undefined ? {} : { subtitle: expandText(op.subtitle) }),
            ...(op.durationMs === undefined ? {} : { durationMs: op.durationMs }),
          },
          { instant: instantMode },
        );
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
        const loopUrl = assetLoader.resolveUrl(op.key, 'bgm');
        const introUrl =
          op.intro !== undefined
            ? (assetLoader.resolveUrl(op.intro, 'bgm') ?? undefined)
            : undefined;
        if (loopUrl === null && introUrl === undefined) {
          warnings.push(`BGM 不可用：${op.key}`);
        }
        audio.playBgm(op.key, loopUrl, {
          ...(introUrl === undefined ? {} : { introUrl }),
          ...(loopUrl === null ? {} : { loopUrl }),
          fadeMs: instantMode ? 0 : (op.fadeMs ?? 0),
          ...(op.volume === undefined ? {} : { volume: op.volume }),
          ...(op.delayMs === undefined ? {} : { delayMs: instantMode ? 0 : op.delayMs }),
        });
        return;
      }
      case 'audio.bgmVolume': {
        audio.setScriptBgmVolume(op.volume, instantMode ? 0 : op.fadeMs);
        return;
      }
      case 'audio.stopBgm': {
        audio.stopBgm(instantMode ? 0 : (op.fadeMs ?? 0));
        return;
      }
      case 'audio.sfx': {
        const url = assetLoader.resolveUrl(op.key, 'sfx');
        if (url === null) {
          warnings.push(`音效不可用：${op.key}`);
        }
        audio.playSfx(op.key, url, {
          ...(op.channel === undefined ? {} : { channel: op.channel }),
          ...(op.volume === undefined ? {} : { volume: op.volume }),
          ...(op.loop === undefined ? {} : { loop: op.loop }),
          ...(op.delayMs === undefined ? {} : { delayMs: instantMode ? 0 : op.delayMs }),
          ...(op.durationMs === undefined || instantMode ? {} : { durationMs: op.durationMs }),
        });
        return;
      }
      case 'audio.stopSfx': {
        audio.stopSfx(op.channel, instantMode ? 0 : (op.fadeMs ?? 0));
        return;
      }
      case 'audio.sfxVolume': {
        audio.setSfxChannelVolume(op.channel, op.volume, instantMode ? 0 : op.fadeMs);
        return;
      }
      case 'ctrl.delay': {
        await wait(op.ms, instantMode);
        return;
      }
      case 'ctrl.block': {
        showBlocker(true);
        removeBlockerListener();
        if (op.until === 'timer') {
          const ms = instantMode ? 0 : (op.ms ?? 0);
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
      case 'flow.decision':
      case 'flow.predicate':
      case 'flow.theater':
      case 'flow.label':
      case 'flow.warp': {
        // 流程与剧场控制由上层播放状态机控制，纯渲染器安全跳过。
        return;
      }
      default: {
        const exhaustive: never = op;
        warnings.push(`未支持的指令：${String(exhaustive)}`);
      }
    }
  }

  function resetStage(options?: { keepBgm?: boolean }): void {
    removeBlockerListener();
    showBlocker(false);
    for (const handle of timers) {
      clock.clearTimeout(handle);
    }
    timers.clear();
    // 重播/重导/切换楼层时必须立即停止全部 SFX 与 BGM，防止上一轮循环音效残留叠播；
    // 回退「上一句」/ LOG 跳转且目标快照仍有 BGM 时保留在播音轨，交由 AudioController.IsSameAudio 同曲无缝续播。
    audio.stopSfx(undefined, 0);
    if (options?.keepBgm !== true) {
      audio.stopBgm(0);
    }
    camera.reset();
    transitions.clearBlocker();
    void transitions.clearBackground(0);
    curtainLayer.clearAll();
    showItemLayer.clear();
    extras.reset(focusoutTargets);
    effects.clearAll();
    overlayTextLayer.clearAll();
    locationBannerLayer.clear();
    spriteLayer.clearAll();
    bgToken += 1;
    cgToken += 1;
    cg.classList.remove('ark-sp-visible');
    cg.replaceChildren();
    dialogSpeaker = null;
    dialogTextValue = '';
    dialogVisible = false;
    dialogDone = false;
    dialog.classList.remove('ark-sp-visible');
    comm.classList.remove('ark-sp-visible');
  }

  const renderer: StageRenderer = {
    root,
    async render(script, renderOptions) {
      markdownEmphasis = script.source === 'annotations';
      const warnings: string[] = [];
      let applied = 0;
      if (renderOptions?.slice !== undefined) {
        warnings.push('slice 参数不会裁剪 IR；调用方需先按 slice 裁好 ops');
      }
      for (const op of script.ops) {
        try {
          await executeOp(op, warnings, defaultInstant);
          applied += 1;
        } catch (error) {
          warnings.push(`指令 ${op.op} 执行失败：${describeError(error)}`);
        }
      }
      return { warnings, applied };
    },
    async applyOp(op, applyOptions) {
      const warnings: string[] = [];
      const instantMode = applyOptions?.instant ?? defaultInstant;
      try {
        await executeOp(op, warnings, instantMode);
      } catch (error) {
        warnings.push(`指令 ${op.op} 执行失败：${describeError(error)}`);
      }
      return warnings;
    },
    async applySnapshot(state) {
      const warnings: string[] = [];
      const prevNoMotion = root.dataset.noMotion;
      root.dataset.noMotion = 'true';
      try {
        resetStage({ keepBgm: state.audio.bgm !== null });
        if (state.background !== null) {
          await executeOp(
            {
              op: 'stage.background',
              id: state.background,
              fadeMs: 0,
              ...(state.backgroundTransform ?? {}),
            },
            warnings,
            true,
          );
        }
        if (state.largeBg !== undefined && state.largeBg !== null) {
          await executeOp(
            {
              op: 'stage.largeBg',
              images: state.largeBg.images,
              layout: state.largeBg.layout,
              ...(state.largeBg.solidWidths === undefined
                ? {}
                : { solidWidths: state.largeBg.solidWidths }),
              ...(state.largeBg.solidHeights === undefined
                ? {}
                : { solidHeights: state.largeBg.solidHeights }),
              ...(state.largeBg.initPosMode === undefined
                ? {}
                : { initPosMode: state.largeBg.initPosMode }),
              x: state.largeBg.x,
              y: state.largeBg.y,
              xScale: state.largeBg.xScale,
              yScale: state.largeBg.yScale,
              fadeMs: 0,
            },
            warnings,
            true,
          );
        }
        if (state.image !== null) {
          await executeOp(
            {
              op: 'stage.image',
              id: state.image,
              fadeMs: 0,
              ...(state.imageTransform === undefined
                ? {}
                : {
                    x: state.imageTransform.x,
                    y: state.imageTransform.y,
                    xScale: state.imageTransform.xScale,
                    yScale: state.imageTransform.yScale,
                  }),
            },
            warnings,
            true,
          );
          if (state.imageTransform?.rotate !== undefined && state.imageTransform.rotate !== 0) {
            await executeOp(
              { op: 'stage.imageRotate', angle: state.imageTransform.rotate, fadeMs: 0 },
              warnings,
              true,
            );
          }
        }
        const focusedSlots: SlotIndex[] = [];
        let hasDimmed = false;
        for (const actor of state.actors) {
          if (actor === null) {
            continue;
          }
          const slot = actor.slot as SlotIndex;
          await executeOp(
            {
              op: 'actor.enter',
              slot,
              portraitId: actor.portraitId,
              ...(actor.expr === undefined ? {} : { expr: actor.expr }),
              ...(actor.x === undefined ? {} : { x: actor.x }),
              ...(actor.y === undefined ? {} : { y: actor.y }),
              ...(actor.scale === undefined ? {} : { scale: actor.scale }),
              fadeMs: 0,
            },
            warnings,
            true,
          );
          if (actor.focused) {
            focusedSlots.push(slot);
          }
          if (actor.dimmed) {
            hasDimmed = true;
          }
        }
        if (focusedSlots.length > 0 || hasDimmed) {
          spriteLayer.focus(focusedSlots, hasDimmed);
        }
        if (state.screen.blocker !== null) {
          await transitions.setBlocker({
            ...state.screen.blocker,
            durationMs: 0,
          });
        }
        if (state.screen.curtains !== undefined) {
          for (const curtain of Object.values(state.screen.curtains)) {
            await curtainLayer.apply(
              {
                direction: curtain.direction,
                fillTo: curtain.fill,
                alpha: curtain.alpha,
                grad: curtain.grad,
                fadeMs: 0,
              },
              true,
            );
          }
        }
        if (state.item !== undefined && state.item !== null) {
          await executeOp({ op: 'stage.itemShow', ...state.item, fadeMs: 0 }, warnings, true);
        }
        if (state.cgItems !== undefined) {
          for (const item of state.cgItems) {
            await executeOp({ op: 'stage.cgItem', ...item, fadeMs: 0 }, warnings, true);
          }
        }
        if (state.cutins !== undefined) {
          for (const cutin of Object.values(state.cutins)) {
            await executeOp({ op: 'stage.cutin', ...cutin, fadeMs: 0 }, warnings, true);
          }
        }
        if (state.interludes !== undefined) {
          for (const interlude of Object.values(state.interludes)) {
            await executeOp({ op: 'stage.interlude', ...interlude, fadeMs: 0 }, warnings, true);
          }
        }
        if (state.animTexts !== undefined) {
          for (const anim of Object.values(state.animTexts)) {
            await executeOp({ op: 'text.anim', ...anim }, warnings, true);
          }
        }
        if (state.bgEffects !== undefined) {
          for (const fx of Object.values(state.bgEffects)) {
            effects.applyBgEffect(fx, true);
          }
        }
        if (state.subtitle !== undefined && state.subtitle !== null) {
          overlayTextLayer.setSubtitle(
            { ...state.subtitle, text: expandText(state.subtitle.text) },
            true,
          );
        }
        if (state.stickers !== undefined) {
          for (const [id, st] of Object.entries(state.stickers)) {
            overlayTextLayer.setSticker(
              id,
              { id, ...st, text: expandText(st.text), multi: true },
              true,
            );
          }
        }
        if (state.popup !== undefined && state.popup !== null) {
          await executeOp({ op: 'ui.popup', ...state.popup }, warnings, true);
        }
        if (state.camera.zoom !== 1) {
          camera.zoom({ scale: state.camera.zoom, durationMs: 0 });
        }
        if (state.camera.focusout !== undefined) {
          for (const target of ['bg', 'char', 'cg', 'cgitem'] as const) {
            const amount = state.camera.focusout[target];
            if (amount > 0) {
              await extras.applyFocusout(
                { op: 'camera.focusout', target, to: amount, durationMs: 0 },
                focusoutTargets,
                true,
              );
            }
          }
        }
        if (state.camera.effect !== undefined) {
          if (state.camera.effect.grayscale > 0) {
            await camera.setEffect({
              effect: 'grayscale',
              amount: state.camera.effect.grayscale,
              durationMs: 0,
              keep: true,
            });
          }
          if (state.camera.effect.inverse > 0) {
            await camera.setEffect({
              effect: 'colorinverse',
              amount: state.camera.effect.inverse,
              durationMs: 0,
              keep: true,
            });
          }
          if (state.camera.effect.chaos > 0) {
            await camera.setEffect({
              effect: 'chaos',
              amount: state.camera.effect.chaos,
              durationMs: 0,
              keep: true,
            });
          }
        }
        audio.stopSfx(undefined, 0);
        if (state.audio.bgm !== null) {
          await executeOp(
            {
              op: 'audio.bgm',
              key: state.audio.bgm,
              ...(state.audio.bgmIntro ? { intro: state.audio.bgmIntro } : {}),
              ...(state.audio.bgmVolume !== undefined ? { volume: state.audio.bgmVolume } : {}),
              fadeMs: 0,
            },
            warnings,
            true,
          );
        } else {
          audio.stopBgm(0);
        }
      } finally {
        if (prevNoMotion === undefined) {
          delete root.dataset.noMotion;
        } else {
          root.dataset.noMotion = prevNoMotion;
        }
      }
      return warnings;
    },
    setMacros(next) {
      activeMacros = next;
    },
    setMarkdownEmphasis(enabled) {
      markdownEmphasis = enabled;
    },
    setPortraitLayouts(next) {
      spriteLayer.setPortraitLayouts(next);
      extras.setPortraitLayouts(next);
    },
    setCustomPortraitMeta(meta) {
      spriteLayer.setCustomPortraitMeta(meta);
    },
    setVignetteVisible(visible) {
      vignette.hidden = !visible;
    },
    setVignetteAlpha(alphaPercent) {
      const clamped = Math.max(0, Math.min(100, alphaPercent)) / 100;
      root.style.setProperty('--ark-sp-vignette-alpha', clamped.toFixed(2));
    },
    cancelPendingWaits,
    reset: resetStage,
    getSprites() {
      return spriteLayer;
    },
    getCamera() {
      return camera;
    },
    getAudio() {
      return audio;
    },
    getEffects() {
      return effects;
    },
    getOverlayText() {
      return overlayTextLayer;
    },
    getLocationBanner() {
      return locationBannerLayer;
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
      curtainLayer.dispose();
      showItemLayer.dispose();
      extras.dispose();
      effects.dispose();
      overlayTextLayer.dispose();
      locationBannerLayer.dispose();
      spriteLayer.dispose();
      root.remove();
    },
  };

  return renderer;
}
