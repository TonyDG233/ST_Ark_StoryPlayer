import { describe, expect, it } from 'vitest';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import { parseStageScript, serializeStageScript } from '../../src/core/ir/schema';
import {
  ALL_THIRTEEN_EMOTIONS,
  COMPILE_ALLOWED_ASSETS,
  COMPILE_EMOTION_MAP,
  makeAllRejectedJsonl,
  makeCompileAnnotationsJsonl,
  makeEmotionCascadeJsonl,
  toJsonlLine,
} from '../fixtures/synthetic/compile-annotations';

function compileMixed() {
  return compileFromAnnotations({
    jsonl: makeCompileAnnotationsJsonl(),
    allowedAssets: COMPILE_ALLOWED_ASSETS,
    emotionMap: COMPILE_EMOTION_MAP,
  });
}

function compileSingle(
  payload: Record<string, unknown>,
  op: 'stage.set' | 'stage.patch' = 'stage.set',
  options: { withMap?: boolean } = {},
) {
  return compileFromAnnotations({
    jsonl: toJsonlLine({ slice: 1, op, payload }),
    allowedAssets: COMPILE_ALLOWED_ASSETS,
    ...(options.withMap === false ? {} : { emotionMap: COMPILE_EMOTION_MAP }),
  });
}

describe('compileFromAnnotations', () => {
  it('混合夹具统计精确：17 行 / 20 op / 5 降级', () => {
    const result = compileMixed();

    expect(result.stats).toEqual({ lines: 17, accepted: 17, rejected: 0, degraded: 5 });
    expect(result.script.ops).toHaveLength(20);
    expect(result.script.irVersion).toBe(1);
    expect(result.script.source).toBe('annotations');
  });

  it('混合夹具全序列逐条精确（含顺序）', () => {
    const result = compileMixed();

    expect(result.script.ops).toEqual([
      { op: 'stage.background', id: 'bg-01' },
      { op: 'audio.bgm', key: 'bgm-01' },
      { op: 'text.narrate', text: '旁白一。' },
      { op: 'text.say', speaker: '角色A', text: '对白一。' },
      { op: 'audio.sfx', key: 'sfx-01' },
      { op: 'actor.enter', slot: 0, portraitId: 'p-01', expr: 'happy', fadeMs: 350 },
      { op: 'actor.enter', slot: 1, portraitId: 'p-02', expr: 'calm', fadeMs: 350 },
      { op: 'actor.pose', slot: 0, portraitId: 'p-01', expr: 'angry' },
      { op: 'actor.exit', slot: 2, fadeMs: 350 },
      { op: 'camera.shake', amplitude: 20, durationMs: 200 },
      { op: 'screen.flash', color: '#ffffff', durationMs: 100 },
      { op: 'screen.fade', direction: 'out', color: '#000000', durationMs: 150 },
      { op: 'actor.enter', slot: 3, portraitId: 'p-03', expr: 'worry', fadeMs: 350 },
      { op: 'actor.enter', slot: 0, portraitId: 'p-02', fadeMs: 350 },
      { op: 'actor.exit', slot: 0 },
      { op: 'actor.exit', slot: 1 },
      { op: 'actor.exit', slot: 2 },
      { op: 'actor.exit', slot: 3 },
      { op: 'screen.fade', direction: 'out', durationMs: 0 },
      { op: 'stage.background', id: 'bg-02' },
    ]);
  });

  it('sliceToOpRange 与每个 slice 的 op 区间精确对齐', () => {
    const result = compileMixed();

    expect(result.sliceToOpRange).toEqual({
      1: { start: 0, end: 2 },
      2: { start: 2, end: 3 },
      3: { start: 3, end: 4 },
      4: { start: 4, end: 5 },
      5: { start: 5, end: 7 },
      6: { start: 7, end: 8 },
      7: { start: 8, end: 9 },
      8: { start: 9, end: 10 },
      9: { start: 10, end: 11 },
      10: { start: 11, end: 12 },
      14: { start: 12, end: 14 },
      16: { start: 14, end: 19 },
      17: { start: 19, end: 20 },
    });
  });

  it('无 op 的 slice 不出现在 sliceToOpRange', () => {
    const result = compileMixed();

    expect(result.sliceToOpRange[11]).toBeUndefined();
    expect(result.sliceToOpRange[12]).toBeUndefined();
    expect(result.sliceToOpRange[13]).toBeUndefined();
    expect(result.sliceToOpRange[15]).toBeUndefined();
  });

  it('background 映射并受白名单约束', () => {
    const result = compileSingle({ background: 'bg-01' });

    expect(result.script.ops).toEqual([{ op: 'stage.background', id: 'bg-01' }]);
    expect(result.stats.degraded).toBe(0);
  });

  it('bgm 映射并受白名单约束', () => {
    const result = compileSingle({ bgm: 'bgm-01' });

    expect(result.script.ops).toEqual([{ op: 'audio.bgm', key: 'bgm-01' }]);
  });

  it('sfx 映射（无白名单约束）', () => {
    const result = compileSingle({ sfx: 'sfx-custom' });

    expect(result.script.ops).toEqual([{ op: 'audio.sfx', key: 'sfx-custom' }]);
    expect(result.stats.degraded).toBe(0);
  });

  it('无 speaker 的 text → text.narrate', () => {
    const result = compileSingle({ text: '旁白。' });

    expect(result.script.ops).toEqual([{ op: 'text.narrate', text: '旁白。' }]);
  });

  it('含 speaker 的 text → text.say', () => {
    const result = compileSingle({ speaker: '角色A', text: '对白。' });

    expect(result.script.ops).toEqual([{ op: 'text.say', speaker: '角色A', text: '对白。' }]);
  });

  it('actors enter 逐元素映射并解析情绪差分', () => {
    const result = compileSingle({
      actors: [
        { action: 'enter', slot: 0, portraitId: 'p-01', emotion: '微笑' },
        { action: 'enter', slot: 1, portraitId: 'p-03', emotion: '严肃' },
      ],
    });

    expect(result.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-01', expr: 'smile', fadeMs: 350 },
      { op: 'actor.enter', slot: 1, portraitId: 'p-03', expr: 'serious', fadeMs: 350 },
    ]);
  });

  it('actors pose 映射为 actor.pose', () => {
    const result = compileSingle(
      { actors: [{ action: 'pose', slot: 0, portraitId: 'p-01', emotion: '惊讶' }] },
      'stage.patch',
    );

    expect(result.script.ops).toEqual([
      { op: 'actor.pose', slot: 0, portraitId: 'p-01', expr: 'surprise' },
    ]);
  });

  it('actors exit 映射为 actor.exit', () => {
    const result = compileSingle({ actors: [{ action: 'exit', slot: 3 }] });

    expect(result.script.ops).toEqual([{ op: 'actor.exit', slot: 3, fadeMs: 350 }]);
  });

  it('cameraShake → camera.shake', () => {
    const result = compileSingle({ cameraShake: { amplitude: 25, durationMs: 300 } });

    expect(result.script.ops).toEqual([{ op: 'camera.shake', amplitude: 25, durationMs: 300 }]);
  });

  it('flash → screen.flash，缺 color 用安全默认 #ffffff', () => {
    const result = compileSingle({ flash: { durationMs: 100 } });

    expect(result.script.ops).toEqual([{ op: 'screen.flash', color: '#ffffff', durationMs: 100 }]);
  });

  it('fade → screen.fade，缺 direction 用安全默认 out', () => {
    const result = compileSingle({ fade: { durationMs: 150 } });

    expect(result.script.ops).toEqual([{ op: 'screen.fade', direction: 'out', durationMs: 150 }]);
  });

  it('同一 payload 多字段按固定顺序生成多条 op', () => {
    const result = compileSingle({ sfx: 'sfx-01', bgm: 'bgm-01', background: 'bg-02' });

    expect(result.script.ops).toEqual([
      { op: 'stage.background', id: 'bg-02' },
      { op: 'audio.bgm', key: 'bgm-01' },
      { op: 'audio.sfx', key: 'sfx-01' },
    ]);
  });

  it('stage.clear 生成 4 条 actor.exit + 1 条 screen.fade(out)', () => {
    const result = compileSingle({}, 'stage.set');

    const clear = compileFromAnnotations({
      jsonl: toJsonlLine({ slice: 1, op: 'stage.clear', payload: {} }),
      allowedAssets: COMPILE_ALLOWED_ASSETS,
    });

    expect(result.script.ops).toEqual([]);
    expect(clear.script.ops).toEqual([
      { op: 'actor.exit', slot: 0 },
      { op: 'actor.exit', slot: 1 },
      { op: 'actor.exit', slot: 2 },
      { op: 'actor.exit', slot: 3 },
      { op: 'screen.fade', direction: 'out', durationMs: 0 },
    ]);
    expect(clear.sliceToOpRange).toEqual({ 1: { start: 0, end: 5 } });
  });

  it('meta.set 不产生 IR，计入 degraded 并 warning', () => {
    const result = compileFromAnnotations({
      jsonl: toJsonlLine({ slice: 1, op: 'meta.set', payload: { id: 'scene-01' } }),
      allowedAssets: COMPILE_ALLOWED_ASSETS,
    });

    expect(result.script.ops).toEqual([]);
    expect(result.sliceToOpRange).toEqual({});
    expect(result.stats).toEqual({ lines: 1, accepted: 1, rejected: 0, degraded: 1 });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.includes('meta.set')).toBe(true);
  });

  it('幻觉 background 被丢弃但不丢整行', () => {
    const result = compileSingle({ background: 'bg-hallucinated', bgm: 'bgm-01' });

    expect(result.script.ops).toEqual([{ op: 'audio.bgm', key: 'bgm-01' }]);
    expect(result.stats.degraded).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.includes('bg-hallucinated')).toBe(true);
  });

  it('幻觉 bgm 被丢弃且继续处理同 payload 其他字段', () => {
    const result = compileSingle({ bgm: 'bgm-hallucinated', sfx: 'sfx-01' });

    expect(result.script.ops).toEqual([{ op: 'audio.sfx', key: 'sfx-01' }]);
    expect(result.stats.degraded).toBe(1);
  });

  it('幻觉 portraitId 的 enter 被丢弃', () => {
    const result = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-hallucinated', emotion: '开心' }],
    });

    expect(result.script.ops).toEqual([]);
    expect(result.stats.degraded).toBe(1);
    expect(result.warnings).toHaveLength(1);
  });

  it('pose 的幻觉 portraitId 只丢该值，op 仍保留', () => {
    const result = compileSingle({
      actors: [{ action: 'pose', slot: 0, portraitId: 'p-hallucinated', emotion: '开心' }],
    });

    expect(result.script.ops).toEqual([{ op: 'actor.pose', slot: 0 }]);
    expect(result.stats.degraded).toBe(1);
    expect(result.warnings).toHaveLength(1);
  });

  it('13 核心情绪全部命中差分键且顺序固定', () => {
    const result = compileFromAnnotations({
      jsonl: makeEmotionCascadeJsonl(),
      allowedAssets: COMPILE_ALLOWED_ASSETS,
      emotionMap: COMPILE_EMOTION_MAP,
    });

    expect(result.script.ops).toHaveLength(13);
    for (let index = 0; index < ALL_THIRTEEN_EMOTIONS.length; index += 1) {
      const op = result.script.ops[index];
      expect(op?.op).toBe('actor.enter');
      if (op?.op === 'actor.enter') {
        expect(op.portraitId).toBe('p-01');
      }
    }
    expect(result.script.ops.map((op) => (op.op === 'actor.enter' ? op.expr : undefined))).toEqual([
      'smile',
      'happy',
      'shy',
      'calm',
      'think',
      'confused',
      'serious',
      'angry',
      'surprise',
      'worry',
      'helpless',
      'sad',
      'pain',
    ]);
    expect(result.stats.degraded).toBe(0);
  });

  it('情绪未直接命中时按确定性回退链降级并记警告', () => {
    // p-02 仅含「平静」，请求「开心」→ 确定性回退至「平静」(calm)
    const fallbackToCalm = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-02', emotion: '开心' }],
    });
    expect(fallbackToCalm.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-02', expr: 'calm', fadeMs: 350 },
    ]);
    expect(fallbackToCalm.stats.degraded).toBe(1);
    expect(fallbackToCalm.warnings[0]?.includes('回退至 "平静"')).toBe(true);

    // p-04 仅含「严肃」，请求「痛苦」→ 确定性回退至「严肃」(serious)；请求「微笑」无近邻命中 → 无 expr
    const fallbackToSerious = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-04', emotion: '痛苦' }],
    });
    expect(fallbackToSerious.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-04', expr: 'serious', fadeMs: 350 },
    ]);
    expect(fallbackToSerious.stats.degraded).toBe(1);

    const noFallbackHit = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-04', emotion: '微笑' }],
    });
    expect(noFallbackHit.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-04', fadeMs: 350 },
    ]);
    expect(noFallbackHit.stats.degraded).toBe(1);
  });

  it('无 emotionMap 时 13 情绪全部降级但不抛错', () => {
    const result = compileFromAnnotations({
      jsonl: makeEmotionCascadeJsonl(),
      allowedAssets: COMPILE_ALLOWED_ASSETS,
    });

    expect(result.script.ops).toHaveLength(13);
    expect(result.script.ops.every((op) => op.op === 'actor.enter' && op.expr === undefined)).toBe(
      true,
    );
    expect(result.stats.degraded).toBe(13);
    expect(result.warnings).toHaveLength(13);
  });

  it('非 13 核心情绪白名单值不查表且降级', () => {
    const result = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-01', emotion: '狂喜' }],
    });

    expect(result.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-01', fadeMs: 350 },
    ]);
    expect(result.stats.degraded).toBe(1);
    expect(result.warnings[0]?.includes('狂喜')).toBe(true);
  });

  it('未知 payload 键只 warning 不计 degraded', () => {
    const result = compileSingle({ background: 'bg-01', bogus: true });

    expect(result.script.ops).toEqual([{ op: 'stage.background', id: 'bg-01' }]);
    expect(result.stats.degraded).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.includes('bogus')).toBe(true);
  });

  it('非法 actor action 整元素丢弃且不计入 op', () => {
    const result = compileSingle({
      actors: [{ action: 'dance', slot: 0, portraitId: 'p-01' }],
    });

    expect(result.script.ops).toEqual([]);
    expect(result.stats.degraded).toBe(1);
    expect(result.warnings).toHaveLength(1);
  });

  it('startSlice 偏移只加到 slice 键上', () => {
    const result = compileFromAnnotations({
      jsonl: makeCompileAnnotationsJsonl(),
      allowedAssets: COMPILE_ALLOWED_ASSETS,
      emotionMap: COMPILE_EMOTION_MAP,
      startSlice: 100,
    });

    expect(result.sliceToOpRange[101]).toEqual({ start: 0, end: 2 });
    expect(result.sliceToOpRange[117]).toEqual({ start: 19, end: 20 });
    expect(result.sliceToOpRange[1]).toBeUndefined();
    expect(result.script.ops).toHaveLength(20);
  });

  it('accepted > 0 时 repairHint 为 null', () => {
    const result = compileMixed();

    expect(result.repairHint).toBeNull();
  });

  it('0 有效行且存在 rejected 时生成确定性中文 repairHint', () => {
    const result = compileFromAnnotations({
      jsonl: makeAllRejectedJsonl(),
      allowedAssets: COMPILE_ALLOWED_ASSETS,
    });

    expect(result.stats).toEqual({ lines: 2, accepted: 0, rejected: 2, degraded: 0 });
    expect(result.repairHint).toBe(
      '未收到任何有效标注（2 行被拒绝）。请只输出 JSONL：每行一个 JSON 对象，包含整数 slice 与 op。背景样例：bg-01、bg-02、bg-03；立绘样例：p-01、p-02、p-03。',
    );
  });

  it('空输入不生成 repairHint', () => {
    const result = compileFromAnnotations({
      jsonl: '',
      allowedAssets: COMPILE_ALLOWED_ASSETS,
    });

    expect(result.stats).toEqual({ lines: 0, accepted: 0, rejected: 0, degraded: 0 });
    expect(result.repairHint).toBeNull();
    expect(result.script.ops).toEqual([]);
  });

  it('输出能通过 parseStageScript 自校验', () => {
    const result = compileMixed();

    expect(parseStageScript(result.script)).toEqual(result.script);
  });

  it('同一输入两次编译序列化逐字节相同', () => {
    const first = compileMixed();
    const second = compileMixed();

    expect(serializeStageScript(first.script)).toBe(serializeStageScript(second.script));
    expect(first.sliceToOpRange).toEqual(second.sliceToOpRange);
  });

  it('非核心情绪与超范围 cameraShake 降级为 warning + 钳位，不写入阻断性 structuralErrors', () => {
    const res = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-01', emotion: '狂笑不止' }],
      cameraShake: { amplitude: 240, durationMs: -50 },
    });

    expect(res.structuralErrors).toEqual([]);
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);
    expect(res.script.ops).toContainEqual({
      op: 'actor.enter',
      slot: 0,
      portraitId: 'p-01',
      fadeMs: 350,
    });
    expect(res.script.ops).toContainEqual({ op: 'camera.shake', amplitude: 100, durationMs: 0 });
  });
});
