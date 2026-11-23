import { describe, expect, it } from 'vitest';
import { compileFromDsl, DSL_COMMAND_MAP } from '../../src/core/compile/from-dsl';
import { parseStageScript, STAGE_OP_NAMES, serializeStageScript } from '../../src/core/ir/schema';
import { COMPILE_DSL_LINES, makeCompileDsl } from '../fixtures/synthetic/compile-dsl';

describe('compileFromDsl', () => {
  it('混合夹具统计精确：17 精确 / 4 近似 / 6 未映射', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.stats.mappedCount).toBe(17);
    expect(result.stats.approxCount).toBe(4);
    expect(result.stats.unmappedCount).toBe(6);
  });

  it('unmappedOps 去重且保持首次出现顺序', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.stats.unmappedOps).toEqual([
      'video',
      'curtain',
      'effect',
      'subtitle',
      'decision',
      'image',
    ]);
  });

  it('产出来源与版本正确，且共 21 条 op', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.irVersion).toBe(1);
    expect(result.script.source).toBe('dsl');
    expect(result.script.ops).toHaveLength(21);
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

  it('character 缺 slot 按出现顺序补 0、1', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.script.ops[2]).toEqual({
      op: 'actor.enter',
      slot: 0,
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
    expect(result.stats.mappedCount).toBe(17);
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
    expect(result.stats.mappedCount).toBe(17);
    expect(result.script.ops).toHaveLength(21);
  });

  it('slot 越界指令被丢弃并带行号 warning', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第30行'))).toBe(true);
  });

  it('scale 非法指令被丢弃并带行号 warning', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第31行'))).toBe(true);
  });

  it('缺少必填 id / key 的指令被丢弃并带行号 warning', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings.some((warning) => warning.includes('第32行'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('第33行'))).toBe(true);
  });

  it('非法参数共产生 5 条 warning，且每条都带行号', () => {
    const result = compileFromDsl(makeCompileDsl());

    expect(result.warnings).toHaveLength(5);
    for (const line of [29, 30, 31, 32, 33]) {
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

  it('quality 分布：exact 15 / approx 4 / unsupported 28', () => {
    const entries = Object.values(DSL_COMMAND_MAP);
    const count = (quality: string): number =>
      entries.filter((entry) => entry.quality === quality).length;

    expect(count('exact')).toBe(15);
    expect(count('approx')).toBe(4);
    expect(count('unsupported')).toBe(28);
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
