/**
 * 合成方括号 DSL 文本：用于解析器容错测试。
 * 全部为占位 id / 占位对白，不含任何官方剧情；行数固定为 40。
 */

const STORY_DSL_LINES: readonly string[] = [
  '[Background(id=bg-synthetic-01,fadeMs=500)]',
  '',
  '[BackGround(id=bg-synthetic-02)]',
  '[Character(slot=0,portraitId=char-a,expr=normal)]',
  '[character(slot=1,portraitId=char-b,expr=smile)]',
  '[name="角色A"]占位对白一。',
  '[NameAge="角色B"]占位对白二。',
  '[characterAction(slot=0,expr=smile)]',
  '[ActorFocus(slots=0,1,dimOthers=true)]',
  '[cameraShake(amplitude=20,durationMs=250)]',
  '[CameraZoom(scale=1.5,durationMs=300)]',
  '[screenFade(direction=out,color=#000000,durationMs=200)]',
  '[ScreenFlash(color=#ffffff,durationMs=120)]',
  '[playMusic(key=bgm-synthetic,fadeMs=500)]',
  '[musicVolume(value=0.8)]',
  '[playSound(key=sfx-synthetic)]',
  '[stopSound]',
  '[delay(ms=100)]',
  '[blocker]',
  '[blok]',
  '',
  '[uiDialog(variant=normal,visible=true)]',
  '[Character(slot=1,portraitId=char-b,expr=angry)]',
  '[name="角色B"]占位对白三。',
  '[screenFade(direction=in,color=#000000,durationMs=200)]',
  '[stopMusic(fadeMs=300)]',
  '[text(text=占位旁白)]',
  '[header(text=占位标题)]',
  '[Character(slot=0,portraitId=char-a,expr=calm)]',
  '',
  '[name="角色A"]占位对白四。',
  '[unknownCommand(foo=bar)]',
  '[predicate(name=占位条件)]',
  '[label(name=占位标签)]',
  '[warp(label=占位标签)]',
  '[skipnode]',
  '[skiptoend]',
  '[decision(options=占位选项)]',
  '',
  '[background(id=bg-synthetic-03)]',
];

/** 返回约 40 行合成 DSL；大小写混写与 `blok` / `nameage` 笔误均保留。 */
export function makeStoryDsl(): string {
  return STORY_DSL_LINES.join('\n');
}

export { STORY_DSL_LINES };
