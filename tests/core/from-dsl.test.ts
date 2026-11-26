import { describe, expect, it } from 'vitest';
import { compileFromDsl, DSL_COMMAND_MAP } from '../../src/core/compile/from-dsl';
import { parseStageScript, STAGE_OP_NAMES, serializeStageScript } from '../../src/core/ir/schema';
import { COMPILE_DSL_LINES, makeCompileDsl } from '../fixtures/synthetic/compile-dsl';

describe('compileFromDsl', () => {
  it('混合夹具统计精确：23 精确 / 4 近似 / 1 未映射', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.stats.mappedCount).toBe(23);
    expect(result.stats.approxCount).toBe(4);
    expect(result.stats.unmappedCount).toBe(1);
  });

  it('unmappedOps 去重且保持首次出现顺序', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.stats.unmappedOps).toEqual(['video']);
  });

  it('产出来源与版本正确，且共 27 条 op', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.irVersion).toBe(1);
    expect(result.script.source).toBe('dsl');
    expect(result.script.ops).toHaveLength(27);
    expect(COMPILE_DSL_LINES.length).toBe(33);
  });

  it('输出能通过 parseStageScript 自校验', () => {
    const result = compileFromDsl(makeCompileDsl());
    const parsed = parseStageScript(result.script);

    expect(parsed).toEqual(result.script);
  });

  it('background → stage.background（含 fadeMs）', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[0]).toEqual({ op: 'stage.background', id: 'bg-01', fadeMs: 300 });
  });

  it('character 显式 slot 映射为 actor.enter', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[1]).toEqual({
      op: 'actor.enter',
      slot: 0,
      portraitId: 'char-a',
      expr: 'normal',
    });
  });

  it('character 缺 slot 默认居中（slot 1）', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[2]).toEqual({
      op: 'actor.enter',
      slot: 1,
      portraitId: 'char-b',
      expr: 'smile',
    });
    expect(result.script.ops[3]).toEqual({ op: 'actor.enter', slot: 1, portraitId: 'char-c' });
  });

  it('characterAction → actor.pose', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[4]).toEqual({ op: 'actor.pose', slot: 1, expr: 'angry' });
  });

  it('characterExit / exit → actor.exit', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[5]).toEqual({ op: 'actor.exit', slot: 2, fadeMs: 200 });
    expect(result.script.ops[6]).toEqual({ op: 'actor.exit', slot: 3 });
  });

  it('dialog → ui.dialog（variant / visible）', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[7]).toEqual({ op: 'ui.dialog', variant: 'comm', visible: true });
  });

  it('name 上下文 + text → text.say', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[8]).toEqual({
      op: 'text.say',
      speaker: '角色A',
      text: '占位对白，含逗号',
    });
  });

  it('无 name 上下文时 text → text.narrate', () => {
    const result = compileFromDsl('[text(text="无说话人旁白")]');

    expect(result.script.ops).toEqual([{ op: 'text.narrate', text: '无说话人旁白' }]);
    expect(result.stats.mappedCount).toBe(1);
  });

  it('delay → ctrl.delay', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[9]).toEqual({ op: 'ctrl.delay', ms: 120 });
  });

  it('block 与笔误 blok 都 → ctrl.block（默认 until=click）', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[10]).toEqual({ op: 'ctrl.block', until: 'click' });
    expect(result.script.ops[11]).toEqual({ op: 'ctrl.block', until: 'click' });
    expect(result.stats.mappedCount).toBe(23);
  });

  it('cameraShake → camera.shake', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[12]).toEqual({ op: 'camera.shake', amplitude: 30, durationMs: 200 });
  });

  it('cameraZoom → camera.zoom', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[13]).toEqual({ op: 'camera.zoom', scale: 1.5, durationMs: 300 });
  });

  it('playMusic / stopMusic / playSound → audio 原语', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[14]).toEqual({ op: 'audio.bgm', key: 'bgm-01', fadeMs: 400 });
    expect(result.script.ops[15]).toEqual({ op: 'audio.stopBgm', fadeMs: 150 });
    expect(result.script.ops[16]).toEqual({ op: 'audio.sfx', key: 'sfx-01' });
  });

  it('blackStart / blackEnd 近似为 screen.fade(out/in)', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[17]).toEqual({
      op: 'screen.fade',
      direction: 'out',
      color: '#000000',
      durationMs: 0,
    });
    expect(result.script.ops[18]).toEqual({
      op: 'screen.fade',
      direction: 'in',
      color: '#000000',
      durationMs: 0,
    });
  });

  it('flash 近似为 screen.flash', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[19]).toEqual({
      op: 'screen.flash',
      color: '#ffffff',
      durationMs: 80,
    });
  });

  it('focusOut 近似为 actor.focus 并丢弃参数', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[20]).toEqual({ op: 'actor.focus', slots: [], dimOthers: true });
  });

  it('负时长指令被丢弃并带行号 warning', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第29行'))).toBe(true);
    expect(result.stats.mappedCount).toBe(23);
    expect(result.script.ops).toHaveLength(27);
  });

  it('slot 越界指令被丢弃并带行号 warning', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第30行'))).toBe(true);
  });

  it('scale 非法指令被丢弃并带行号 warning', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第31行'))).toBe(true);
  });

  it('缺少必填 key 的 playMusic 被丢弃并带行号 warning；空 Background 清空背景', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第32行'))).toBe(true);
    expect(result.script.ops.at(-1)).toEqual({ op: 'stage.background', id: null });
  });

  it('非法参数共产生 4 条 warning，且每条都带行号', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings).toHaveLength(4);
    for (const line of [29, 30, 31, 32]) {
      expect(result.warnings.some((warning) => warning.includes(`第${line}行`))).toBe(true);
    }
  });

  it('未知命令计为未映射而非报错', () => {
    const result = compileFromDsl('[dance(foo=bar)]');

    expect(result.stats.unmappedCount).toBe(1);
    expect(result.stats.unmappedOps).toEqual(['dance']);
    expect(result.stats.mappedCount).toBe(0);
    expect(result.script.ops).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('同一文本两次编译序列化逐字节相同', () => {
    const first = compileFromDsl(makeCompileDsl());
    const second = compileFromDsl(makeCompileDsl());

    expect(serializeStageScript(first.script)).toBe(serializeStageScript(second.script));
  });

  it('空输入产出空脚本且统计全零', () => {
    const result = compileFromDsl('');

    expect(result.script).toEqual({ irVersion: 1, source: 'dsl', ops: [] });
    expect(result.stats).toEqual({
      mappedCount: 0,
      approxCount: 0,
      unmappedCount: 0,
      unmappedOps: [],
    });
    expect(result.warnings).toEqual([]);
  });

  it('解析器 warning 会被透传（未闭合方括号）', () => {
    const result = compileFromDsl('[background(id=bg-x)');

    expect(result.warnings.some((warning) => warning.includes('未闭合'))).toBe(true);
    expect(result.script.ops).toEqual([{ op: 'stage.background', id: 'bg-x' }]);
  });
});

describe('DSL_COMMAND_MAP', () => {
  it('至少 45 条命令、去重后至少 26 个原语', () => {
    const entries = Object.values(DSL_COMMAND_MAP);

    expect(Object.keys(DSL_COMMAND_MAP).length).toBeGreaterThanOrEqual(45);
    expect(new Set(entries.map((entry) => entry.primitive)).size).toBeGreaterThanOrEqual(26);
  });

  it('所有非 null 的 ir 都是真实 IR op', () => {
    const opNames = new Set<string>(STAGE_OP_NAMES);
    for (const [name, entry] of Object.entries(DSL_COMMAND_MAP)) {
      if (entry.ir === null) {
        continue;
      }
      expect(opNames.has(entry.ir), `${name} → ${entry.ir}`).toBe(true);
    }
  });

  it('quality 分布：exact 51 / approx 4 / unsupported 16', () => {
    const entries = Object.values(DSL_COMMAND_MAP);
    const count = (quality: string): number =>
      entries.filter((entry) => entry.quality === quality).length;

    expect(count('exact')).toBe(51);
    expect(count('approx')).toBe(4);
    expect(count('unsupported')).toBe(16);
  });

  it('approx 条目数与专门夹具的 approxCount 一致', () => {
    const approxEntries = Object.entries(DSL_COMMAND_MAP).filter(
      ([, entry]) => entry.quality === 'approx',
    );
    const result = compileFromDsl(
      ['[blackStart]', '[blackEnd]', '[flash(color=#ffffff,durationMs=10)]', '[focusOut]'].join(
        '\n',
      ),
    );

    expect(result.stats.approxCount).toBe(approxEntries.length);
    expect(result.stats.mappedCount).toBe(0);
    expect(result.stats.unmappedCount).toBe(0);
    expect(result.script.ops).toHaveLength(approxEntries.length);
  });
});

describe('charslot / focus / 位置参数', () => {
  it('charslot 按 l/m/r 映射到 0/1/2', () => {
    const left = compileFromDsl('[charslot(slot=l,name=char-a)]');
    const middle = compileFromDsl('[charslot(slot=m,name=char-b)]');
    const right = compileFromDsl('[charslot(slot=r,name=char-c)]');

    expect(left.script.ops).toEqual([{ op: 'actor.enter', slot: 0, portraitId: 'char-a' }]);
    expect(middle.script.ops).toEqual([{ op: 'actor.enter', slot: 1, portraitId: 'char-b' }]);
    expect(right.script.ops).toEqual([{ op: 'actor.enter', slot: 2, portraitId: 'char-c' }]);
    expect(left.stats.mappedCount).toBe(1);
  });

  it('charslot 数字槽位兼容', () => {
    const result = compileFromDsl('[charslot(slot=2,name=char-c)]');
    expect(result.script.ops).toEqual([{ op: 'actor.enter', slot: 2, portraitId: 'char-c' }]);
  });

  it('charslot 的 name+name2 发 l+r 两条 enter', () => {
    const result = compileFromDsl('[charslot(name=char-a,name2=char-b)]');
    expect(result.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'char-a' },
      { op: 'actor.enter', slot: 2, portraitId: 'char-b' },
    ]);
    expect(result.stats.mappedCount).toBe(2);
  });

  it('无 name 的 charslot 对 0..3 发 exit 清场', () => {
    const result = compileFromDsl('[charslot()]');
    expect(result.script.ops).toEqual([
      { op: 'actor.exit', slot: 0 },
      { op: 'actor.exit', slot: 1 },
      { op: 'actor.exit', slot: 2 },
      { op: 'actor.exit', slot: 3 },
    ]);
    expect(result.stats.mappedCount).toBe(4);
  });

  it('Character 的 name+name2 清 m 并发 l+r 两条 enter', () => {
    const result = compileFromDsl('[character(name=char-a,name2=char-b,expr=normal)]');
    expect(result.script.ops).toEqual([
      { op: 'actor.exit', slot: 1 },
      { op: 'actor.enter', slot: 0, portraitId: 'char-a', expr: 'normal' },
      { op: 'actor.enter', slot: 2, portraitId: 'char-b', expr: 'normal' },
    ]);
  });

  it('posto 优先于 posfrom 并保留轨迹起点 fromX/fromY，xpos/ypos 覆盖单轴，scale/power 写入缩放', () => {
    const result = compileFromDsl(
      '[character(slot=1,name=char-a,posfrom="1,2",posto="3,4",xpos=5,scale=2)]',
    );
    expect(result.script.ops).toEqual([
      {
        op: 'actor.enter',
        slot: 1,
        portraitId: 'char-a',
        x: 5,
        y: 4,
        fromX: 1,
        fromY: 2,
        scale: 2,
      },
    ]);

    const power = compileFromDsl('[character(slot=1,name=char-a,power=1.5)]');
    expect(power.script.ops).toEqual([
      { op: 'actor.enter', slot: 1, portraitId: 'char-a', scale: 1.5 },
    ]);
  });

  it('非法位置/缩放参数丢弃该指令并带行号 warning', () => {
    const result = compileFromDsl(
      '[character(name=char-a,scale=0)]\n[character(name=char-b,posto="x,y")]',
    );
    expect(result.script.ops).toEqual([]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('第1行');
    expect(result.warnings[1]).toContain('第2行');
  });

  it('focus 选择单槽并压暗其余；n 取消压暗', () => {
    const result = compileFromDsl('[focus(focus=l)]\n[focus(focus=n)]');
    expect(result.script.ops).toEqual([
      { op: 'actor.focus', slots: [0], dimOthers: true },
      { op: 'actor.focus', slots: [], dimOthers: false },
    ]);
    expect(result.stats.mappedCount).toBe(2);
  });

  it('focus=m/r 映射到 1/2', () => {
    const middle = compileFromDsl('[focus(focus=m)]');
    const right = compileFromDsl('[focus(focus=r)]');
    expect(middle.script.ops).toEqual([{ op: 'actor.focus', slots: [1], dimOthers: true }]);
    expect(right.script.ops).toEqual([{ op: 'actor.focus', slots: [2], dimOthers: true }]);
  });

  it('focus 非法目标丢弃并记 warning', () => {
    const result = compileFromDsl('[focus(focus=z)]');
    expect(result.script.ops).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes('focus'))).toBe(true);
  });

  it('focusout 仍为全压暗且不受 focus 影响', () => {
    const result = compileFromDsl('[focusOut]');
    expect(result.script.ops).toEqual([{ op: 'actor.focus', slots: [], dimOthers: true }]);
  });

  it('原版 Background(image=...) 也能映射背景', () => {
    const result = compileFromDsl('[Background(image="bg_cher_1",screenadapt="coverall")]');
    expect(result.script.ops).toEqual([{ op: 'stage.background', id: 'bg_cher_1' }]);
    expect(result.stats.mappedCount).toBe(1);
  });

  it('[name="X"]对白正文 按行号编译为 text.say，且顺序与命令一致', () => {
    const result = compileFromDsl(
      '[Background(image="bg-1")]\n[charslot(slot="m",name="char-a")]\n[name="甲"]第一句。\n[name="甲"]第二句。',
    );
    expect(result.script.ops).toEqual([
      { op: 'stage.background', id: 'bg-1' },
      { op: 'actor.enter', slot: 1, portraitId: 'char-a' },
      { op: 'text.say', speaker: '甲', text: '第一句。' },
      { op: 'text.say', speaker: '甲', text: '第二句。' },
    ]);
    expect(result.stats.mappedCount).toBe(4);
  });

  it('无说话人的独立正文行编译为 text.narrate', () => {
    const result = compileFromDsl('[Background(image="bg-1")]\n旁白一句。');
    expect(result.script.ops).toEqual([
      { op: 'stage.background', id: 'bg-1' },
      { op: 'text.narrate', text: '旁白一句。' },
    ]);
  });

  it('Character(name,name2,focus=2) 清 m、产出 l/r 两条 enter 后追加右侧 focus', () => {
    const result = compileFromDsl(
      '[Character(name="char_002_amiya_1#1",name2="char_010_chen_1#1",focus=2)]',
    );
    expect(result.script.ops).toEqual([
      { op: 'actor.exit', slot: 1 },
      { op: 'actor.enter', slot: 0, portraitId: 'char_002_amiya_1#1' },
      { op: 'actor.enter', slot: 2, portraitId: 'char_010_chen_1#1' },
      { op: 'actor.focus', slots: [2], dimOthers: true },
    ]);
    expect(result.stats.mappedCount).toBe(4);
  });

  it('Character focus=-1 全压暗、focus=0 全亮、focus=3 映射到中位、空 [Character] 清三槽', () => {
    const all = compileFromDsl('[Character(name="char-a",focus=-1)]');
    expect(all.script.ops.at(-1)).toEqual({ op: 'actor.focus', slots: [], dimOthers: true });

    const lit = compileFromDsl('[Character(name="char-a",focus=0)]');
    expect(lit.script.ops.at(-1)).toEqual({
      op: 'actor.focus',
      slots: [0, 1, 2],
      dimOthers: false,
    });

    const middle = compileFromDsl('[Character(name="char-a",focus=3)]');
    expect(middle.script.ops.at(-1)).toEqual({ op: 'actor.focus', slots: [1], dimOthers: true });

    const left = compileFromDsl('[Character(name="char-a",focus=1)]');
    expect(left.script.ops.at(-1)).toEqual({ op: 'actor.focus', slots: [0, 1], dimOthers: true });

    const clear = compileFromDsl('[Character(fadetime=0.5)]');
    expect(clear.script.ops).toEqual([
      { op: 'actor.exit', slot: 0, fadeMs: 500 },
      { op: 'actor.exit', slot: 1, fadeMs: 500 },
      { op: 'actor.exit', slot: 2, fadeMs: 500 },
    ]);
  });

  it('真实高频 DSL 修正：left/right/middle、无 name 不误清场、秒转毫秒、空 Dialog、Blocker/Image/Decision/Predicate', () => {
    const dsl = [
      '// 注释行必须忽略',
      '[HEADER(key="test", is_skippable=true)]',
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.5, block=true)]',
      '[Background(image="bg_room", fadetime=1.2)]',
      '[Image(image="cg_01", fadetime=0.8)]',
      '[Image(fadetime=0.4)]',
      '[charslot(slot="left", name="char_a", duration=0.3)]',
      '[charslot(slot="right", name="char_b", focus="left,right")]',
      '[charslot(slot="right", focus="right")]',
      '[charslot(slot="middle", focus="n")]',
      '[Delay(time=1.5)]',
      '[CameraShake(duration=0.6, xstrength=20, ystrength=15, vibrato=30, randomness=90, fadeout=true, block=true)]',
      '[Dialog]',
      '[Decision(options="甲;乙", values="1;2")]',
      '[Predicate(references="1;2")]',
      '[Predicate]',
    ].join('\n');

    const result = compileFromDsl(dsl);
    expect(result.warnings).toEqual([]);
    expect(result.script.ops).toEqual([
      { op: 'screen.blocker', r: 0, g: 0, b: 0, a: 1, durationMs: 500, block: true },
      { op: 'stage.background', id: 'bg_room', fadeMs: 1200 },
      { op: 'stage.image', id: 'cg_01', fadeMs: 800 },
      { op: 'stage.image', id: null, fadeMs: 400 },
      { op: 'actor.enter', slot: 0, portraitId: 'char_a', fadeMs: 300 },
      { op: 'actor.enter', slot: 2, portraitId: 'char_b' },
      { op: 'actor.focus', slots: [0, 2], dimOthers: true },
      { op: 'actor.focus', slots: [2], dimOthers: true },
      { op: 'actor.focus', slots: [], dimOthers: true },
      { op: 'ctrl.delay', ms: 1500 },
      {
        op: 'camera.shake',
        amplitude: 20,
        durationMs: 600,
        xStrength: 20,
        yStrength: 15,
        vibrato: 30,
        randomness: 90,
        fadeOut: true,
        block: true,
      },
      { op: 'ui.dialog', variant: 'normal', visible: false },
      { op: 'flow.decision', options: ['甲', '乙'], values: ['1', '2'] },
      { op: 'flow.predicate', references: ['1', '2'] },
      { op: 'flow.predicate', references: null },
    ]);
  });

  it('Batch 4.1 补间、动作、相机滤镜与音频音量/停声指令编译准确', () => {
    const dsl = [
      '[BackgroundTween(xFrom=0, xTo=40, xScaleFrom=1, xScaleTo=1.2, duration=0.5, ease="OutQuad", block=true)]',
      '[ImageTween(yFrom=0, yTo=-20, yScaleFrom=1, yScaleTo=1.1, duration=0.4)]',
      '[charslot(slot="l", name="char_a", afrom=0, ato=1, duration=0.3, action="shake", power=12)]',
      '[charslot(slot="l", posfrom="0,0", posto="-80,10", duration=0.5)]',
      '[CharacterAction(name="right", type="jump", power=20, times=2, fadetime=0.6, isblock=true)]',
      '[CameraEffect(effect="Grayscale", amount=0.8, initamount=0, fadetime=0.4, keep=true, block=true)]',
      '[MusicVolume(volume=0.35, fadetime=0.5)]',
      '[StopSound(channel="rain", fadetime=0.25)]',
      '[SoundVolume(channel="wind", volume=0.6, fadetime=0.3)]',
    ].join('\n');

    const result = compileFromDsl(dsl);
    expect(result.warnings).toEqual([]);
    expect(result.script.ops).toEqual([
      {
        op: 'stage.backgroundTween',
        xFrom: 0,
        xTo: 40,
        xScaleFrom: 1,
        xScaleTo: 1.2,
        durationMs: 500,
        ease: 'OutQuad',
        block: true,
      },
      {
        op: 'stage.imageTween',
        yFrom: 0,
        yTo: -20,
        yScaleFrom: 1,
        yScaleTo: 1.1,
        durationMs: 400,
      },
      {
        op: 'actor.enter',
        slot: 0,
        portraitId: 'char_a',
        alphaFrom: 0,
        alpha: 1,
        fadeMs: 300,
      },
      {
        op: 'actor.action',
        slot: 0,
        action: 'shake',
        power: 12,
        durationMs: 300,
      },
      {
        op: 'actor.action',
        slot: 0,
        action: 'move',
        fromX: 0,
        fromY: 0,
        x: -80,
        y: 10,
        durationMs: 500,
      },
      {
        op: 'actor.action',
        slot: 2,
        action: 'jump',
        power: 20,
        times: 2,
        durationMs: 600,
        block: true,
      },
      {
        op: 'camera.effect',
        effect: 'grayscale',
        amount: 0.8,
        initAmount: 0,
        durationMs: 400,
        keep: true,
        block: true,
      },
      { op: 'audio.bgmVolume', volume: 0.35, fadeMs: 500 },
      { op: 'audio.stopSfx', channel: 'rain', fadeMs: 250 },
      { op: 'audio.sfxVolume', channel: 'wind', volume: 0.6, fadeMs: 300 },
    ]);
  });

  it('Batch 4.2 字幕、贴字、电影黑边、道具相框、续写与通讯弹窗编译准确', () => {
    const dsl = [
      '[Curtain(direction=0, fillfrom=0, fillto=0.15, fadetime=0.4, grad=true)]',
      '[Subtitle(text="居中字幕", x=300, y=360, width=680, size=24, alignment="center")]',
      '[subtitle]',
      '[Sticker(id="st1", text="贴字A", x=300, y=320, width=700, size=24, multi=true, block=false)]',
      '[StickerClear]',
      '[ShowItem(image="item_36_eu1", fadestyle="horiz_expand_center", fadetime=0.3)]',
      '[HideItem(fadetime=0.2)]',
      '[multiline(name="甲")]前半句，',
      '[multiline(name="甲", end=true)]后半句。',
      '[PopupDialog(dialogHead="$avatar_amiya")]通讯正文',
      '[Dialog(head="npc_01", style="other")]对话正文',
    ].join('\n');

    const result = compileFromDsl(dsl);
    expect(result.warnings).toEqual([]);
    expect(result.script.ops).toEqual([
      { op: 'screen.curtain', direction: 0, fillFrom: 0, fillTo: 0.15, fadeMs: 400, grad: true },
      {
        op: 'text.subtitle',
        text: '居中字幕',
        x: 300,
        y: 360,
        width: 680,
        size: 24,
        alignment: 'center',
      },
      { op: 'text.subtitle', text: null },
      {
        op: 'text.sticker',
        id: 'st1',
        text: '贴字A',
        x: 300,
        y: 320,
        width: 700,
        size: 24,
        multi: true,
        block: false,
      },
      { op: 'text.stickerClear' },
      {
        op: 'stage.itemShow',
        image: 'item_36_eu1',
        fadeStyle: 'horiz_expand_center',
        fadeMs: 300,
      },
      { op: 'stage.itemHide', fadeMs: 200 },
      { op: 'text.multiline', speaker: '甲', text: '前半句，', end: false },
      { op: 'text.multiline', speaker: '甲', text: '后半句。', end: true },
      { op: 'ui.popup', head: '$avatar_amiya', text: '通讯正文' },
      { op: 'ui.dialog', variant: 'comm', visible: true, head: 'npc_01', style: 'other' },
      { op: 'text.narrate', text: '对话正文' },
    ]);
  });

  it('Batch 4.3 长尾演出特效与静默跳过战斗/笔误指令编译准确', () => {
    const dsl = [
      '[focusout(type="bg", from=0, to=0.8, duration=1.5, block=true)]',
      '[CharacterCutin(widgetID="1", name="char_a", width=200, offsetx=-300, fadetime=0.5)]',
      '[interlude(channel=3, size="290,760", offset="0,0", name="char_b", duration=0.2)]',
      '[cgitem(image="cgitem_01", layer=2, pfrom="0,-95", pto="0,-95", aduration=1)]',
      '[hidecgitem(fadetime=0.5)]',
      '[ImageRotate(angle=15, fadetime=0.4)]',
      '[LargeBg(imagegroup="bg1/bg2", x=0, y=0, fadetime=0.5)]',
      '[LargeBgTween(duration=2, xFrom=0, xTo=-640)]',
      '[animtext(id="at1", pos="-400,-200")]罗德岛舰桥',
      '[animtextclean]',
      '[Theater(mode=true)]',
      '[label(id="end_point")]',
      '[warp(target="end_point")]',
      '[battle.pause]',
      '[delat(time=1)]',
    ].join('\n');

    const result = compileFromDsl(dsl);
    expect(result.warnings).toEqual([]);
    expect(result.stats.unmappedCount).toBe(0);
    expect(result.script.ops).toEqual([
      { op: 'camera.focusout', target: 'bg', from: 0, to: 0.8, durationMs: 1500, block: true },
      {
        op: 'stage.cutin',
        widgetId: '1',
        portraitId: 'char_a',
        width: 200,
        offsetX: -300,
        fadeMs: 500,
      },
      {
        op: 'stage.interlude',
        channel: 3,
        sizeW: 290,
        sizeH: 760,
        offsetX: 0,
        offsetY: 0,
        portraitId: 'char_b',
        fadeMs: 200,
      },
      {
        op: 'stage.cgItem',
        image: 'cgitem_01',
        layer: 2,
        x: 0,
        y: -95,
        fromX: 0,
        fromY: -95,
        fadeMs: 1000,
      },
      { op: 'stage.cgItem', image: null, fadeMs: 500 },
      { op: 'stage.imageRotate', angle: 15, fadeMs: 400 },
      { op: 'stage.largeBg', images: ['bg1', 'bg2'], layout: 'large', x: 0, y: 0, fadeMs: 500 },
      { op: 'stage.largeBgTween', xFrom: 0, xTo: -640, durationMs: 2000 },
      { op: 'text.anim', id: 'at1', text: '罗德岛舰桥', x: -400, y: -200 },
      { op: 'text.anim', text: null },
      { op: 'flow.theater', enabled: true },
      { op: 'flow.label', id: 'end_point' },
      { op: 'flow.warp', target: 'end_point' },
    ]);
  });

  it('Batch 4.4 bgeffect 与 effect 编译支持具名启用、参数提取与空参清除', () => {
    const dsl = [
      '[bgeffect(name="$eb_rain", layer=1, fadetime=0.4)]',
      '[Effect(name="$e_bladeline_01_large", x=80, y=40, roz=-25, layer=2)]',
      '[bgeffect(layer=1)]',
      '[bgeffect]',
    ].join('\n');

    const result = compileFromDsl(dsl);
    expect(result.warnings).toEqual([]);
    expect(result.script.ops).toEqual([
      { op: 'stage.bgEffect', name: '$eb_rain', layer: 1, fadeMs: 400 },
      { op: 'stage.effect', name: '$e_bladeline_01_large', x: 80, y: 40, roz: -25, layer: 2 },
      { op: 'stage.bgEffect', name: null, layer: 1 },
      { op: 'stage.bgEffect', name: null },
    ]);
  });
});
