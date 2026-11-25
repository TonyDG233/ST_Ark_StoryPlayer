import { describe, expect, it } from 'vitest';
import {
  IrValidationError,
  parseStageScript,
  STAGE_OP_NAMES,
  StageOpSchema,
  type StageScript,
  StageScriptSchema,
  serializeStageScript,
} from '../../src/core/ir/schema';
import { makeStageOp, makeStageScript } from '../fixtures/synthetic';

describe('StageOpSchema', () => {
  for (const name of STAGE_OP_NAMES) {
    it(`接受 ${name}`, () => {
      const result = StageOpSchema.safeParse(makeStageOp(name));
      expect(result.success).toBe(true);
    });
  }

  it('拒绝未知 op', () => {
    const result = StageOpSchema.safeParse({ op: 'stage.unknown' });
    expect(result.success).toBe(false);
  });

  it('拒绝多余字段', () => {
    const result = StageOpSchema.safeParse({ ...makeStageOp('ctrl.delay'), extra: true });
    expect(result.success).toBe(false);
  });

  it('拒绝越界 slot', () => {
    const result = StageOpSchema.safeParse({ ...makeStageOp('actor.enter'), slot: 4 });
    expect(result.success).toBe(false);
  });

  it('拒绝越界 amplitude', () => {
    const result = StageOpSchema.safeParse({ ...makeStageOp('camera.shake'), amplitude: 101 });
    expect(result.success).toBe(false);
  });

  it('拒绝非正 scale 与过大的 scale', () => {
    expect(StageOpSchema.safeParse({ ...makeStageOp('camera.zoom'), scale: 0 }).success).toBe(
      false,
    );
    expect(StageOpSchema.safeParse({ ...makeStageOp('camera.zoom'), scale: 10.1 }).success).toBe(
      false,
    );
  });

  it('拒绝负 durationMs / ms', () => {
    expect(
      StageOpSchema.safeParse({ ...makeStageOp('screen.flash'), durationMs: -1 }).success,
    ).toBe(false);
    expect(StageOpSchema.safeParse({ ...makeStageOp('ctrl.delay'), ms: -1 }).success).toBe(false);
  });

  it('拒绝空字符串 id', () => {
    const result = StageOpSchema.safeParse({ ...makeStageOp('stage.background'), id: '' });
    expect(result.success).toBe(false);
  });

  it('拒绝纯空白标识字段，但保留正文内空格', () => {
    expect(StageOpSchema.safeParse({ ...makeStageOp('stage.background'), id: '   ' }).success).toBe(
      false,
    );
    expect(StageOpSchema.safeParse({ ...makeStageOp('audio.sfx'), key: '   ' }).success).toBe(
      false,
    );
    expect(StageOpSchema.safeParse({ ...makeStageOp('text.say'), speaker: '   ' }).success).toBe(
      false,
    );
    expect(
      StageOpSchema.safeParse({ ...makeStageOp('text.say'), text: ' 保留 内部空格 ' }).success,
    ).toBe(true);
  });
});

describe('StageScriptSchema / parseStageScript', () => {
  it('接受全部已注册 op 组成的脚本', () => {
    const script = makeStageScript();
    expect(script.ops).toHaveLength(STAGE_OP_NAMES.length);

    const result = StageScriptSchema.safeParse(script);
    expect(result.success).toBe(true);
  });

  it('拒绝 irVersion: 2', () => {
    const result = StageScriptSchema.safeParse({
      irVersion: 2,
      source: 'annotations',
      ops: [],
    });
    expect(result.success).toBe(false);
  });

  it('拒绝脚本级多余字段', () => {
    const result = StageScriptSchema.safeParse({ ...makeStageScript(), extra: 1 });
    expect(result.success).toBe(false);
  });

  it('parseStageScript 校验失败时抛 IrValidationError 并携带 issues', () => {
    let caught: unknown;
    try {
      parseStageScript({ irVersion: 1, source: 'annotations', ops: [{ op: 'stage.unknown' }] });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(IrValidationError);
    if (caught instanceof IrValidationError) {
      expect(caught.issues.length).toBeGreaterThan(0);
      expect(caught.issues[0]?.path).toEqual(['ops', 0, 'op']);
    }
  });
});

describe('serializeStageScript', () => {
  it('对键顺序不敏感', () => {
    const first: StageScript = {
      irVersion: 1,
      source: 'annotations',
      ops: [{ op: 'text.say', speaker: '角色A', text: '占位对白。' }],
    };
    const second: StageScript = {
      source: 'annotations',
      ops: [{ text: '占位对白。', op: 'text.say', speaker: '角色A' }],
      irVersion: 1,
    };

    expect(serializeStageScript(first)).toBe(serializeStageScript(second));
  });

  it('同一脚本两次序列化逐字节相同', () => {
    const script = makeStageScript();
    expect(serializeStageScript(script)).toBe(serializeStageScript(script));
  });

  it('序列化再解析后与原脚本相等', () => {
    const script = makeStageScript();
    const reparsed = parseStageScript(JSON.parse(serializeStageScript(script)));
    expect(reparsed).toEqual(script);
  });

  it('序列化确定性：无换行、可往返、键序无关且保留字符串内空格', () => {
    const first: StageScript = {
      irVersion: 1,
      source: 'annotations',
      ops: [{ op: 'text.say', speaker: '角色A', text: '占位 对白 with space' }],
    };
    const reordered: StageScript = {
      source: 'annotations',
      ops: [{ text: '占位 对白 with space', op: 'text.say', speaker: '角色A' }],
      irVersion: 1,
    };

    const serialized = serializeStageScript(first);
    expect(serialized).not.toContain('\n');
    expect(serializeStageScript(reordered)).toBe(serialized);
    expect(parseStageScript(JSON.parse(serialized))).toEqual(first);
  });
});
