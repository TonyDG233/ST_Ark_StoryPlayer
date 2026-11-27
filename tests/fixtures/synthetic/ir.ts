/**
 * 合成 IR 夹具：仅用于测试，全部为占位 id / 占位文本，不含任何官方剧情。
 * 纯函数、无 IO、无随机，保证每次生成逐字段一致。
 */

import {
  STAGE_OP_NAMES,
  type StageOp,
  type StageOpName,
  type StageScript,
} from '../../../src/core/ir/schema';

/** 与 IR schema 的 op 名单保持同一来源，避免夹具漂移。 */
const SYNTHETIC_OPS: readonly StageOpName[] = STAGE_OP_NAMES;

/** 单条 op 的合成样例；参数名只用于区分类型，不代表真实资源。 */
export function makeStageOp(name: StageOpName): StageOp {
  switch (name) {
    case 'stage.background':
      return { op: name, id: 'bg-synthetic-01', fadeMs: 200 };
    case 'stage.backgroundTween':
      return { op: name, xFrom: 0, xTo: 60, xScaleFrom: 1, xScaleTo: 1.1, durationMs: 400 };
    case 'stage.largeBg':
      return { op: name, images: ['bg-a', 'bg-b'], x: 0, y: 0, fadeMs: 300 };
    case 'stage.largeBgTween':
      return { op: name, xFrom: 0, xTo: -320, durationMs: 600 };
    case 'stage.image':
      return { op: name, id: 'cg-synthetic-01', fadeMs: 200 };
    case 'stage.imageTween':
      return { op: name, yFrom: 0, yTo: -40, xScaleFrom: 1, xScaleTo: 1.15, durationMs: 400 };
    case 'stage.imageRotate':
      return { op: name, angle: 12, fadeMs: 300 };
    case 'stage.cgItem':
      return { op: name, image: 'cgitem-synthetic-01', layer: 1, fadeMs: 300 };
    case 'stage.cutin':
      return {
        op: name,
        widgetId: '1',
        portraitId: 'char-a',
        width: 220,
        offsetX: -260,
        fadeMs: 300,
      };
    case 'stage.interlude':
      return {
        op: name,
        channel: 1,
        portraitId: 'char-a',
        sizeW: 290,
        sizeH: 520,
        offsetX: 0,
        offsetY: 0,
      };
    case 'stage.itemShow':
      return { op: name, image: 'item-synthetic-01', fadeMs: 300 };
    case 'stage.itemHide':
      return { op: name, fadeMs: 250 };
    case 'stage.bgEffect':
      return { op: name, name: '$eb_rain', layer: 1, fadeMs: 300 };
    case 'stage.effect':
      return { op: name, name: '$e_spark_01_mid', layer: 2, x: 0, y: 0, roz: 30 };
    case 'actor.enter':
      return {
        op: name,
        slot: 0,
        portraitId: 'char-a',
        expr: 'normal',
        x: 512,
        y: 768,
        scale: 1,
      };
    case 'actor.pose':
      return { op: name, slot: 0, portraitId: 'char-a', expr: 'smile' };
    case 'actor.action':
      return { op: name, slot: 0, action: 'jump', power: 10, times: 2, durationMs: 500 };
    case 'actor.exit':
      return { op: name, slot: 1, fadeMs: 200 };
    case 'actor.focus':
      return { op: name, slots: [0, 2], dimOthers: true };
    case 'camera.shake':
      return { op: name, amplitude: 25, durationMs: 300 };
    case 'camera.zoom':
      return { op: name, scale: 1.5, durationMs: 400 };
    case 'camera.effect':
      return { op: name, effect: 'grayscale', amount: 1, durationMs: 400, keep: true };
    case 'camera.focusout':
      return { op: name, target: 'bg', from: 0, to: 1, durationMs: 400 };
    case 'screen.fade':
      return { op: name, direction: 'out', color: '#000000', durationMs: 250 };
    case 'screen.flash':
      return { op: name, color: '#ffffff', durationMs: 120 };
    case 'screen.blocker':
      return { op: name, r: 0, g: 0, b: 0, a: 1, durationMs: 400 };
    case 'screen.curtain':
      return { op: name, direction: 0, fillFrom: 0, fillTo: 0.15, fadeMs: 400, grad: true };
    case 'text.say':
      return { op: name, speaker: '角色A', text: '占位对白。', expr: 'normal' };
    case 'text.narrate':
      return { op: name, text: '占位旁白。' };
    case 'text.multiline':
      return { op: name, speaker: '角色A', text: '续写片段。', end: true };
    case 'text.subtitle':
      return {
        op: name,
        text: '居中字幕。',
        x: 300,
        y: 360,
        width: 680,
        size: 24,
        alignment: 'center',
      };
    case 'text.sticker':
      return {
        op: name,
        id: 'st1',
        text: '屏幕贴字。',
        x: 300,
        y: 320,
        width: 680,
        size: 24,
        alignment: 'center',
      };
    case 'text.stickerClear':
      return { op: name };
    case 'text.anim':
      return { op: name, id: 'at1', text: '罗德岛舰桥', x: -320, y: -180 };
    case 'ui.dialog':
      return { op: name, variant: 'normal', visible: true };
    case 'ui.popup':
      return { op: name, head: 'avatar_amiya', text: '弹窗通讯。' };
    case 'ui.location':
      return { op: name, title: '罗德岛本舰', subtitle: '核心控制室' };
    case 'audio.bgm':
      return { op: name, key: 'bgm-synthetic', fadeMs: 500 };
    case 'audio.bgmVolume':
      return { op: name, volume: 0.5, fadeMs: 300 };
    case 'audio.stopBgm':
      return { op: name, fadeMs: 300 };
    case 'audio.sfx':
      return { op: name, key: 'sfx-synthetic' };
    case 'audio.stopSfx':
      return { op: name, channel: 'sfx-synthetic', fadeMs: 200 };
    case 'audio.sfxVolume':
      return { op: name, channel: 'sfx-synthetic', volume: 0.6, fadeMs: 200 };
    case 'ctrl.delay':
      return { op: name, ms: 100 };
    case 'ctrl.block':
      return { op: name, until: 'click' };
    case 'flow.decision':
      return { op: name, options: ['选项一', '选项二'], values: ['1', '2'] };
    case 'flow.predicate':
      return { op: name, references: ['1'] };
    case 'flow.theater':
      return { op: name, enabled: true };
    case 'flow.label':
      return { op: name, id: 'branch_end' };
    case 'flow.warp':
      return { op: name, target: 'branch_end' };
    default: {
      const exhaustive: never = name;
      throw new Error(`未覆盖的 op: ${String(exhaustive)}`);
    }
  }
}

/** 17 种 op 各一条，顺序固定。 */
export function makeAllOps(): StageOp[] {
  return SYNTHETIC_OPS.map((name) => makeStageOp(name));
}

/** 完整合成脚本；默认 annotations 来源，可局部覆盖。 */
export function makeStageScript(overrides: Partial<StageScript> = {}): StageScript {
  return {
    irVersion: overrides.irVersion ?? 1,
    source: overrides.source ?? 'annotations',
    ops: overrides.ops ?? makeAllOps(),
  };
}

export { SYNTHETIC_OPS };
