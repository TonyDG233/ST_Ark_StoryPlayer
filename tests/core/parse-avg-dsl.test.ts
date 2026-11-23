import { describe, expect, it } from 'vitest';
import { type DslCommand, parseAvgDsl } from '../../src/core/story/parse-story';
import { AVG_DSL_LINES, makeAvgDsl } from '../fixtures/synthetic/avg-dsl';

function findCommandByRawName(
  commands: readonly DslCommand[],
  rawName: string,
): DslCommand | undefined {
  return commands.find((command) => command.rawName === rawName);
}

describe('parseAvgDsl', () => {
  it('解析合成 DSL 的全部指令（≥ 30 行）', () => {
    const parsed = parseAvgDsl(makeAvgDsl());

    expect(AVG_DSL_LINES.length).toBeGreaterThanOrEqual(30);
    expect(parsed.commands.length).toBeGreaterThan(30);
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it('指令名折叠为小写且 rawName 保留原文', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const background = findCommandByRawName(parsed.commands, 'Background');
    const zoom = findCommandByRawName(parsed.commands, 'CameraZoom');

    expect(background?.name).toBe('background');
    expect(zoom?.name).toBe('camerazoom');
    expect(zoom?.known).toBe(true);
  });

  it('blok 笔误修正为 block 且 rawName 保留', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const lower = findCommandByRawName(parsed.commands, 'blok');
    const upper = findCommandByRawName(parsed.commands, 'Blok');

    expect(lower?.name).toBe('block');
    expect(upper?.name).toBe('block');
    expect(parsed.commands.find((command) => command.rawName === 'blocker')?.name).toBe('blocker');
  });

  it('nameage 笔误修正为 name 且 rawName 保留', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const mixed = findCommandByRawName(parsed.commands, 'NameAge');
    const lower = findCommandByRawName(parsed.commands, 'nameAge');

    expect(mixed?.name).toBe('name');
    expect(lower?.name).toBe('name');
    expect(mixed?.args).toMatchObject({ NameAge: '角色B' });
  });

  it('name= 与 nameage= 提取同行说话人', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const first = parsed.dialogue.find((line) => line.text === '占位对白一。');
    const second = parsed.dialogue.find((line) => line.text === '占位对白二。');
    const third = parsed.dialogue.find((line) => line.text === '占位对白三。');

    expect(first?.speaker).toBe('角色A');
    expect(second?.speaker).toBe('角色B');
    expect(third?.speaker).toBe('角色C');
  });

  it('引号内的逗号不切分参数', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const command = parsed.commands.find((item) => item.name === 'text');

    expect(command?.args.text).toBe('含逗号,的参数');
  });

  it('多指令同行且对白归属整行', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const dialogue = parsed.dialogue.find((line) => line.text === '多指令同行对白。');
    const backgroundLine = AVG_DSL_LINES.indexOf(
      '[background(id=bg-synthetic-03)][character(slot=1,portraitId=char-b)]多指令同行对白。',
    );

    expect(dialogue?.line).toBe(backgroundLine + 1);
    expect(dialogue?.speaker).toBeNull();
    const lineCommands = parsed.commands.filter((command) => command.line === backgroundLine + 1);
    expect(lineCommands.map((command) => command.name)).toEqual(['background', 'character']);
  });

  it('同一行多个指令时仍取 name 作为说话人', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const dialogue = parsed.dialogue.find((line) => line.text === '同行对白四。');
    const line = AVG_DSL_LINES.indexOf(
      '[Character(slot=1,portraitId=char-b,expr=angry)][name="角色D"]同行对白四。',
    );

    expect(dialogue?.speaker).toBe('角色D');
    expect(parsed.commands.filter((command) => command.line === line + 1)).toHaveLength(2);
  });

  it('未知指令标记 known:false 而不抛错', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const unknown = parsed.commands.find((command) => command.name === 'unknowncommand');

    expect(unknown?.known).toBe(false);
    expect(unknown?.args).toMatchObject({ foo: 'bar' });
  });

  it('数字与布尔参数按类型转换', () => {
    const parsed = parseAvgDsl(makeAvgDsl());
    const volume = parsed.commands.find((command) => command.name === 'musicvolume');
    const focus = parsed.commands.find((command) => command.name === 'actorfocus');
    const dialog = parsed.commands.find((command) => command.name === 'uidialog');

    expect(volume?.args.value).toBe(0.8);
    expect(typeof volume?.args.value).toBe('number');
    expect(focus?.args.dimOthers).toBe(true);
    expect(dialog?.args.visible).toBe(false);
  });

  it('无 = 的参数进入 positional', () => {
    const parsed = parseAvgDsl('[foo(alpha,beta=1,gamma)]');
    const command = parsed.commands[0];

    expect(command?.name).toBe('foo');
    expect(command?.known).toBe(false);
    expect(command?.args).toEqual({ beta: 1 });
    expect(command?.positional).toEqual(['alpha', 'gamma']);
  });

  it('畸形行产生带行号的 warning 且继续解析后续行', () => {
    const parsed = parseAvgDsl(makeAvgDsl());

    expect(parsed.warnings.some((warning) => /第\d+行/u.test(warning))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes('未闭合'))).toBe(true);
    expect(parsed.commands.some((command) => command.name === 'stopmusic')).toBe(true);
  });

  it('CRLF 与 LF 解析结果完全一致', () => {
    const lf = parseAvgDsl(makeAvgDsl());
    const crlf = parseAvgDsl(makeAvgDsl('\r\n'));

    expect(crlf).toEqual(lf);
  });

  it('空行被静默跳过', () => {
    const parsed = parseAvgDsl('\n \r\n\t\n');

    expect(parsed.commands).toEqual([]);
    expect(parsed.dialogue).toEqual([]);
    expect(parsed.warnings).toEqual([]);
  });

  it('纯对白行 speaker 为 null 且保留内部空白', () => {
    const parsed = parseAvgDsl('  只是  旁白。  ');

    expect(parsed.dialogue).toEqual([{ line: 1, speaker: null, text: '只是  旁白。' }]);
  });

  it('行号从 1 开始并跳过空行计数', () => {
    const parsed = parseAvgDsl('[stopSound]\n\n[stopSound]');

    expect(parsed.commands.map((command) => command.line)).toEqual([1, 3]);
  });

  it('行首 BOM 不影响解析', () => {
    const parsed = parseAvgDsl('\uFEFF[name="甲"]对白');

    expect(parsed.commands[0]?.name).toBe('name');
    expect(parsed.dialogue[0]?.speaker).toBe('甲');
  });
});
