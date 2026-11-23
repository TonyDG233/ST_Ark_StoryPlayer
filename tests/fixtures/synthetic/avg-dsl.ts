/**
 * 合成方括号 DSL：≥ 30 行，覆盖大小写混写、官方笔误、引号内逗号、
 * 多指令同行、未闭合方括号与未闭合引号。全部为占位内容。
 */

import type { TavernLineEnding } from './tavern-text';

const AVG_DSL_LINES: readonly string[] = [
  '[Background(id=bg-synthetic-01,fadeMs=500)]',
  '[background(id=bg-synthetic-02, fadeMs=250)]开场旁白占位。',
  '[Character(slot=0,portraitId=char-a,expr=normal)]',
  '[name="角色A"]占位对白一。',
  '[NameAge="角色B"]占位对白二。',
  '[nameAge="角色C"]占位对白三。',
  '[blocker]',
  '[blok]',
  '[Blok]',
  '[text(text="含逗号,的参数")]',
  '[characterAction(slot=0,expr=smile)]',
  '[ActorFocus(slots="0,1",dimOthers=true)]',
  '[cameraShake(amplitude=20,durationMs=250)]',
  '[CameraZoom(scale=1.5,durationMs=300)]',
  '[screenFade(direction=out,color=#000000,durationMs=200)]',
  '[ScreenFlash(color=#ffffff,durationMs=120)]',
  '[playMusic(key=bgm-synthetic,fadeMs=500)]',
  '[musicVolume(value=0.8)]',
  '[playSound(key=sfx-synthetic)]',
  '[soundVolume(value=0.6)]',
  '[stopSound]',
  '[delay(ms=100)]',
  '[background(id=bg-synthetic-03)][character(slot=1,portraitId=char-b)]多指令同行对白。',
  '[Character(slot=1,portraitId=char-b,expr=angry)][name="角色D"]同行对白四。',
  '[unknownCommand(foo=bar)]未知指令对白。',
  '[uiDialog(variant=normal,visible=false)]',
  '[header(text=占位标题)]',
  '[predicate(name=占位条件)]',
  '[label(name=占位标签)]',
  '[warp(label=占位标签)]',
  '[skipnode]',
  '[skiptoend]',
  '[decision(options=占位选项)]',
  '[background(id=bg-synthetic-04)',
  '[name="角色E"]未闭合方括号对白。',
  '[text(text="未闭合引号对白)]',
  '',
  '[stopMusic(fadeMs=300)]',
  '[image(id=cg-synthetic-01,fadeMs=200)]',
];

export function makeAvgDsl(lineEnding: TavernLineEnding = '\n'): string {
  return AVG_DSL_LINES.join(lineEnding);
}

export { AVG_DSL_LINES };
