/**
 * 合成编译夹具：覆盖精确映射、近似映射、未映射与非法参数的方括号 DSL。
 * 全部为占位内容，不含任何官方剧情或资源。
 */

const COMPILE_DSL_LINES: readonly string[] = [
  '[Background(id=bg-01,fadeMs=300)]',
  '[character(slot=0,portraitId=char-a,expr=normal)]',
  '[char(portraitId=char-b,expr=smile)]',
  '[char(portraitId=char-c)]',
  '[characterAction(slot=1,expr=angry)]',
  '[characterExit(slot=2,fadeMs=200)]',
  '[exit(slot=3)]',
  '[dialog(variant=comm,visible=true)]',
  '[name="角色A"]',
  '[text(text="占位对白，含逗号")]',
  '[delay(ms=120)]',
  '[block(until=click)]',
  '[blok]',
  '[cameraShake(amplitude=30,durationMs=200)]',
  '[cameraZoom(scale=1.5,durationMs=300)]',
  '[playMusic(key=bgm-01,fadeMs=400)]',
  '[stopMusic(fadeMs=150)]',
  '[playSound(key=sfx-01)]',
  '[blackStart]',
  '[blackEnd]',
  '[flash(color=#ffffff,durationMs=80)]',
  '[focusOut(slots=0)]',
  '[video(src=placeholder)]',
  '[curtain(action=open)]',
  '[effect(name=placeholder)]',
  '[subtitle(text=placeholder)]',
  '[decision(options=placeholder)]',
  '[image(id=cg-01)]',
  '[delay(ms=-5)]',
  '[character(slot=9,portraitId=char-d)]',
  '[cameraZoom(scale=0,durationMs=100)]',
  '[playMusic()]',
  '[Background()]',
];

export function makeCompileDsl(lineEnding: string = '\n'): string {
  return COMPILE_DSL_LINES.join(lineEnding);
}

export { COMPILE_DSL_LINES };
