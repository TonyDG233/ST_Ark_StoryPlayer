import { describe, expect, it } from 'vitest';
import {
  compileFromAnnotations,
  isCustomPortraitUrl,
  normalizeCustomPortraitUrl,
  USER_CUSTOM_PORTRAIT_TOKEN,
  USER_NO_PORTRAIT_PLACEHOLDER,
} from '../../src/core/compile/from-annotations';
import {
  formatValidatedAssetSheetMarkdown,
  parseAndValidateAssetSheet,
} from '../../src/core/director/director-engine';
import { expandRuntimeCatalogPackage } from '../../src/core/director/runtime-catalog';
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
  it('混合夹具统计精确：17 行 / 21 op / 5 降级', () => {
    const result = compileMixed();

    expect(result.stats).toEqual({ lines: 17, accepted: 17, rejected: 0, degraded: 5 });
    expect(result.script.ops).toHaveLength(21);
    expect(result.script.irVersion).toBe(1);
    expect(result.script.source).toBe('annotations');
  });

  it('混合夹具全序列逐条精确（含顺序）', () => {
    const result = compileMixed();

    expect(result.script.ops).toEqual([
      { op: 'stage.background', id: 'bg-01' },
      { op: 'audio.bgm', key: 'bgm-01', fadeMs: 1200 },
      { op: 'text.narrate', text: '旁白一。' },
      { op: 'text.say', speaker: '角色A', text: '对白一。' },
      { op: 'audio.sfx', key: 'sfx-01' },
      { op: 'actor.enter', slot: 0, portraitId: 'p-01', expr: 'happy', fadeMs: 700 },
      { op: 'actor.enter', slot: 1, portraitId: 'p-02', expr: 'calm', fadeMs: 700 },
      { op: 'actor.pose', slot: 0, portraitId: 'p-01', expr: 'angry' },
      { op: 'actor.exit', slot: 2, fadeMs: 700 },
      { op: 'camera.shake', amplitude: 20, durationMs: 200 },
      { op: 'screen.flash', color: '#ffffff', durationMs: 100 },
      { op: 'screen.fade', direction: 'out', color: '#000000', durationMs: 150 },
      { op: 'actor.enter', slot: 3, portraitId: 'p-03', expr: 'worry', fadeMs: 700 },
      { op: 'actor.exit', slot: 1, fadeMs: 0 },
      { op: 'actor.enter', slot: 0, portraitId: 'p-02', fadeMs: 700 },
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
      14: { start: 12, end: 15 },
      16: { start: 15, end: 20 },
      17: { start: 20, end: 21 },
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

    expect(result.script.ops).toEqual([{ op: 'audio.bgm', key: 'bgm-01', fadeMs: 1200 }]);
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
      { op: 'actor.enter', slot: 0, portraitId: 'p-01', expr: 'smile', fadeMs: 700 },
      { op: 'actor.enter', slot: 1, portraitId: 'p-03', expr: 'serious', fadeMs: 700 },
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

    expect(result.script.ops).toEqual([{ op: 'actor.exit', slot: 3, fadeMs: 700 }]);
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
      { op: 'audio.bgm', key: 'bgm-01', fadeMs: 1200 },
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

    expect(result.script.ops).toEqual([{ op: 'audio.bgm', key: 'bgm-01', fadeMs: 1200 }]);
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
      { op: 'actor.enter', slot: 0, portraitId: 'p-02', expr: 'calm', fadeMs: 700 },
    ]);
    expect(fallbackToCalm.stats.degraded).toBe(1);
    expect(fallbackToCalm.warnings[0]?.includes('回退至 "平静"')).toBe(true);

    // p-04 仅含「严肃」，请求「痛苦」→ 确定性回退至「严肃」(serious)；请求「微笑」无近邻命中 → 无 expr
    const fallbackToSerious = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-04', emotion: '痛苦' }],
    });
    expect(fallbackToSerious.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-04', expr: 'serious', fadeMs: 700 },
    ]);
    expect(fallbackToSerious.stats.degraded).toBe(1);

    const noFallbackHit = compileSingle({
      actors: [{ action: 'enter', slot: 0, portraitId: 'p-04', emotion: '微笑' }],
    });
    expect(noFallbackHit.script.ops).toEqual([
      { op: 'actor.enter', slot: 0, portraitId: 'p-04', fadeMs: 700 },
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
      { op: 'actor.enter', slot: 0, portraitId: 'p-01', fadeMs: 700 },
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
    expect(result.sliceToOpRange[117]).toEqual({ start: 20, end: 21 });
    expect(result.sliceToOpRange[1]).toBeUndefined();
    expect(result.script.ops).toHaveLength(21);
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
      fadeMs: 700,
    });
    expect(res.script.ops).toContainEqual({ op: 'camera.shake', amplitude: 100, durationMs: 0 });
  });

  it('loopableSfx 门禁：非循环(once)音效传 loop:true 自动降级为单次播放，可循环音效保留 loop:true', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.patch',
        payload: { sfx: { key: 'sfx_once_bang', loop: true, channel: 'env' } },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: { sfx: { key: 'sfx_env_engine', loop: true, channel: 'env' } },
      }),
    ].join('\n');
    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: {
        ...COMPILE_ALLOWED_ASSETS,
        sfx: ['sfx_once_bang', 'sfx_env_engine'],
        loopableSfx: ['sfx_env_engine'],
      },
    });
    expect(res.script.ops).toEqual([
      { op: 'audio.sfx', key: 'sfx_once_bang', channel: 'env', loop: false },
      { op: 'audio.sfx', key: 'sfx_env_engine', channel: 'env', loop: true },
    ]);
    expect(res.warnings.some((w) => w.includes('非循环音效') && w.includes('sfx_once_bang'))).toBe(
      true,
    );
    expect(res.structuralErrors).toEqual([]);
  });

  it('转场与 BGM 平滑护栏：BGM 显式 0ms 保留硬切；stage.patch 换新背景+新 location 自动走黑幕并在黑幕渐入前淡出旧 BGM，旅途蒙太奇无 location 保持 600ms 叠化', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: { background: 'bg-01', bgm: 'bgm-01', text: '启程。' },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: { background: 'bg-02', text: '游历山川，旋律悠扬。' },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.patch',
        payload: {
          background: 'bg-01',
          location: { title: '皇宫 · 大殿' },
          bgm: 'bgm-02',
          text: '回到皇宫。',
        },
      }),
      toJsonlLine({
        slice: 4,
        op: 'stage.patch',
        payload: { bgm: null },
      }),
      toJsonlLine({
        slice: 5,
        op: 'stage.patch',
        payload: { bgm: 'bgm-01', bgmFadeMs: 0 },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: { ...COMPILE_ALLOWED_ASSETS, bgms: ['bgm-01', 'bgm-02'] },
    });

    // Slice 2（无 location 的旅途蒙太奇）：平滑 600ms 非阻塞叠化且无黑幕
    const s2 = res.sliceToOpRange[2];
    expect(s2).toBeDefined();
    const s2Ops = res.script.ops.slice(s2?.start, s2?.end);
    expect(s2Ops).toEqual([
      { op: 'stage.background', id: 'bg-02', fadeMs: 600, block: false },
      { op: 'text.narrate', text: '游历山川，旋律悠扬。' },
    ]);

    // Slice 3（新背景 + 新 location + 切新 BGM）：先 stopBgm(1600) → 黑幕淡出 → 幕后换背景与淡入新 BGM → 黑幕淡入
    const s3 = res.sliceToOpRange[3];
    expect(s3).toBeDefined();
    const s3Ops = res.script.ops.slice(s3?.start, s3?.end);
    const stopIdx = s3Ops.findIndex((o) => o.op === 'audio.stopBgm');
    const fadeOutIdx = s3Ops.findIndex((o) => o.op === 'screen.fade' && o.direction === 'out');
    const bgIdx = s3Ops.findIndex((o) => o.op === 'stage.background');
    const bgmIdx = s3Ops.findIndex((o) => o.op === 'audio.bgm' && o.key === 'bgm-02');
    const fadeInIdx = s3Ops.findIndex((o) => o.op === 'screen.fade' && o.direction === 'in');
    expect(stopIdx).toBeGreaterThanOrEqual(0);
    expect(fadeOutIdx).toBeGreaterThan(stopIdx);
    expect(bgIdx).toBeGreaterThan(fadeOutIdx);
    expect(bgmIdx).toBeGreaterThan(bgIdx);
    expect(fadeInIdx).toBeGreaterThan(bgmIdx);

    // Slice 4（bgm: null）：默认 1600ms 淡出
    const s4 = res.sliceToOpRange[4];
    expect(res.script.ops.slice(s4?.start, s4?.end)).toEqual([
      { op: 'audio.stopBgm', fadeMs: 1600 },
    ]);

    // Slice 5（显式 bgmFadeMs: 0）：100% 尊重硬切
    const s5 = res.sliceToOpRange[5];
    expect(res.script.ops.slice(s5?.start, s5?.end)).toEqual([
      { op: 'audio.bgm', key: 'bgm-01', fadeMs: 0 },
    ]);
  });

  it('循环 SFX 温和兜底与 keepSfx 覆写：换新背景自动 800ms 淡出，传 keepSfx:true 可显式延续', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: { background: 'bg-01', sfx: { key: 'sfx_rain', loop: true, channel: 'env' } },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: { background: 'bg-02', keepSfx: true, text: '雨中继续前行。' },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.patch',
        payload: { background: 'bg-01', text: '推门进屋。' },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: {
        ...COMPILE_ALLOWED_ASSETS,
        sfx: ['sfx_rain'],
        loopableSfx: ['sfx_rain'],
      },
    });
    const s2 = res.sliceToOpRange[2];
    const s3 = res.sliceToOpRange[3];
    expect(res.script.ops.slice(s2?.start, s2?.end).some((o) => o.op === 'audio.stopSfx')).toBe(
      false,
    );
    expect(res.script.ops.slice(s3?.start, s3?.end)).toContainEqual({
      op: 'audio.stopSfx',
      fadeMs: 800,
    });
  });

  it('state.cutin_show 防同人分身护栏：已在场角色拦截重复竖条并降级焦点+表情，场外角色放行并携带 expr', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg-01',
          actors: [{ action: 'enter', slot: 1, portraitId: 'p-01' }],
        },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: {
          preset: { name: 'state.cutin_show', portraitId: 'p-01', side: 'right', emotion: '生气' },
          text: '她的眼神骤然一冷。',
        },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.patch',
        payload: {
          preset: { name: 'state.cutin_show', portraitId: 'p-02', side: 'left', emotion: '严肃' },
          text: '远处的暗影低声回应。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: COMPILE_ALLOWED_ASSETS,
      emotionMap: COMPILE_EMOTION_MAP,
    });

    // Slice 2：p-01 已在 slot 1 在场 -> 拦截 stage.cutin，降级为 pose(angry) + focus([1])
    const s2 = res.sliceToOpRange[2];
    const s2Ops = res.script.ops.slice(s2?.start, s2?.end);
    expect(s2Ops.some((o) => o.op === 'stage.cutin')).toBe(false);
    expect(s2Ops).toContainEqual({ op: 'actor.pose', slot: 1, expr: 'angry' });
    expect(s2Ops).toContainEqual({ op: 'actor.focus', slots: [1], dimOthers: true });
    expect(res.warnings.some((w) => w.includes('拦截重复 state.cutin_show 分身'))).toBe(true);

    // Slice 3：p-02 不在场 -> 正常放行 stage.cutin 且带入解析后的 expr
    const s3 = res.sliceToOpRange[3];
    const s3Ops = res.script.ops.slice(s3?.start, s3?.end);
    expect(s3Ops).toContainEqual(
      expect.objectContaining({
        op: 'stage.cutin',
        portraitId: 'p-02',
        expr: 'calm',
      }),
    );
  });

  it('循环 SFX 声道对齐 + audio.sfx_fade_out 全声道淡出 + beats/durationMs 可控止停', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg-01',
          sfx: { key: 'sfx_heartbeat', loop: true, beats: 2 },
          text: '心跳骤然加速。',
        },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: { text: '她屏住了呼吸。' },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.patch',
        payload: { text: '紧张感终于散去。' },
      }),
      toJsonlLine({
        slice: 4,
        op: 'stage.patch',
        payload: {
          sfx: { key: 'sfx_rain', loop: true, durationMs: 4500 },
          text: '窗外下起了雨。',
        },
      }),
      toJsonlLine({
        slice: 5,
        op: 'stage.patch',
        payload: {
          preset: 'audio.sfx_fade_out',
          text: '关上窗，世界安静下来。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: {
        ...COMPILE_ALLOWED_ASSETS,
        sfx: ['sfx_heartbeat', 'sfx_rain'],
        loopableSfx: ['sfx_heartbeat', 'sfx_rain'],
      },
    });

    // Slice 1: 未写 channel 的 loop SFX 自动归入 "env"
    const s1 = res.sliceToOpRange[1];
    expect(res.script.ops.slice(s1?.start, s1?.end)).toContainEqual({
      op: 'audio.sfx',
      key: 'sfx_heartbeat',
      channel: 'env',
      loop: true,
    });

    // Slice 2: beats 剩余 1，尚未停播
    const s2 = res.sliceToOpRange[2];
    expect(res.script.ops.slice(s2?.start, s2?.end).some((o) => o.op === 'audio.stopSfx')).toBe(
      false,
    );

    // Slice 3: 满 2 拍，自动在 "env" 声道淡出 800ms
    const s3 = res.sliceToOpRange[3];
    expect(res.script.ops.slice(s3?.start, s3?.end)).toContainEqual({
      op: 'audio.stopSfx',
      channel: 'env',
      fadeMs: 800,
    });

    // Slice 4: durationMs 透传至 audio.sfx
    const s4 = res.sliceToOpRange[4];
    expect(res.script.ops.slice(s4?.start, s4?.end)).toContainEqual({
      op: 'audio.sfx',
      key: 'sfx_rain',
      channel: 'env',
      loop: true,
      durationMs: 4500,
    });

    // Slice 5: 未指定 channel 的 audio.sfx_fade_out 省略 channel，淡出全部活跃 SFX
    const s5 = res.sliceToOpRange[5];
    expect(res.script.ops.slice(s5?.start, s5?.end)).toContainEqual({
      op: 'audio.stopSfx',
      fadeMs: 2000,
    });
  });

  it('同一具名角色跨槽位迁移自动清理原槽位防复制人且不误触发三人外扩，同时保留泛化路人双槽位', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg-01',
          actors: [{ action: 'enter', slot: 1, portraitId: 'p-02' }],
          speaker: '德克萨斯',
          text: '单人居中开场。',
        },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: {
          actors: [
            { action: 'enter', slot: 0, portraitId: 'p-01' },
            { action: 'enter', slot: 2, portraitId: 'p-02' },
          ],
          speaker: '能天使',
          text: '看来新人身手不错嘛！',
        },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.set',
        payload: {
          background: 'bg-02',
          actors: [
            { action: 'enter', slot: 0, portraitId: 'p-04' },
            { action: 'enter', slot: 2, portraitId: 'p-04' },
          ],
          text: '两名同款龙门路人同时入场。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: COMPILE_ALLOWED_ASSETS,
      isGenericNpcPortrait: (pid) => pid === 'p-04',
    });

    const s2 = res.sliceToOpRange[2];
    const s2Ops = res.script.ops.slice(s2?.start, s2?.end);
    // 德克萨斯从 slot 1 迁往 slot 2 时必须先清理 slot 1，避免双德克萨斯残留与误触三人外扩
    expect(s2Ops).toContainEqual({ op: 'actor.exit', slot: 1, fadeMs: 0 });
    const enter0 = s2Ops.find((o) => o.op === 'actor.enter' && o.slot === 0);
    const enter2 = s2Ops.find((o) => o.op === 'actor.enter' && o.slot === 2);
    expect(enter0 && 'x' in enter0 ? enter0.x : undefined).toBeUndefined();
    expect(enter2 && 'x' in enter2 ? enter2.x : undefined).toBeUndefined();

    // 泛化路人同拍双槽入场保留双位
    const s3 = res.sliceToOpRange[3];
    const s3Ops = res.script.ops.slice(s3?.start, s3?.end);
    expect(s3Ops.filter((o) => o.op === 'actor.enter' && o.portraitId === 'p-04')).toHaveLength(2);
  });

  it('actor.lean_in 放大态自动回收护栏：焦点移给他人、扩至三人同屏或满 3 拍自动回正 scale=1', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg-01',
          actors: [
            { action: 'enter', slot: 0, portraitId: 'p-01' },
            { action: 'enter', slot: 2, portraitId: 'p-02' },
          ],
          preset: { name: 'actor.lean_in', slot: 2, level: 'strong' },
          focus: 2,
          speaker: '德克萨斯',
          text: '靠近压迫。',
        },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: {
          focus: 0,
          speaker: '能天使',
          text: '焦点切回能天使，德克萨斯应自动收回放大态。',
        },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.patch',
        payload: {
          preset: { name: 'actor.lean_in', slot: 2, level: 'subtle' },
          focus: 2,
          text: '再次贴近。',
        },
      }),
      toJsonlLine({
        slice: 4,
        op: 'stage.patch',
        payload: {
          actors: [{ action: 'enter', slot: 1, portraitId: 'p-03' }],
          text: '大帝居中入场扩至三人同屏，德克萨斯自动回正比例。',
        },
      }),
      toJsonlLine({
        slice: 5,
        op: 'stage.set',
        payload: {
          background: 'bg-02',
          actors: [{ action: 'enter', slot: 1, portraitId: 'p-02' }],
          preset: { name: 'actor.lean_in', slot: 1, level: 'strong' },
          text: '单人特写第 1 拍。',
        },
      }),
      toJsonlLine({ slice: 6, op: 'stage.patch', payload: { text: '保持第 2 拍。' } }),
      toJsonlLine({ slice: 7, op: 'stage.patch', payload: { text: '保持第 3 拍。' } }),
      toJsonlLine({
        slice: 8,
        op: 'stage.patch',
        payload: { text: '第 4 拍满 3 拍上限自动回正。' },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: COMPILE_ALLOWED_ASSETS,
    });

    const sliceOps = (n: number) => {
      const r = res.sliceToOpRange[n];
      return res.script.ops.slice(r?.start, r?.end);
    };

    // Slice 2: 焦点移给 slot 0 → slot 2 自动回正 scale: 1
    expect(sliceOps(2)).toContainEqual(
      expect.objectContaining({ op: 'actor.action', slot: 2, action: 'zoom', scale: 1 }),
    );
    // Slice 4: 扩至三人同屏 → slot 2 自动回正 scale: 1
    expect(sliceOps(4)).toContainEqual(
      expect.objectContaining({ op: 'actor.action', slot: 2, action: 'zoom', scale: 1 }),
    );
    // Slice 6 & 7: 仍在安全期内不回正；Slice 8 满 3 拍自动回正 scale: 1
    expect(sliceOps(6).some((o) => o.op === 'actor.action' && o.slot === 1 && o.scale === 1)).toBe(
      false,
    );
    expect(sliceOps(7).some((o) => o.op === 'actor.action' && o.slot === 1 && o.scale === 1)).toBe(
      false,
    );
    expect(sliceOps(8)).toContainEqual(
      expect.objectContaining({ op: 'actor.action', slot: 1, action: 'zoom', scale: 1 }),
    );
  });

  it('玩家无立绘占位符 __USER_NO_PORTRAIT__：静默忽略全部立绘侧指令、零告警零降级、完整保留对白文本且不阻断真角色复用该槽位', () => {
    const jsonl = [
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg-01',
          actors: [
            { action: 'enter', slot: 0, portraitId: USER_NO_PORTRAIT_PLACEHOLDER },
            { action: 'enter', slot: 2, portraitId: 'p-01' },
          ],
          speaker: '{{user}}',
          text: '我们走吧。',
        },
      }),
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: {
          actors: [{ action: 'pose', slot: 0, emotion: '微笑' }],
          preset: { name: 'actor.nod', slot: 0 },
          focus: 0,
          speaker: '{{user}}',
          text: '这次交给我来掩护。',
        },
      }),
      toJsonlLine({
        slice: 3,
        op: 'stage.patch',
        payload: {
          preset: {
            name: 'state.cutin_show',
            portraitId: USER_NO_PORTRAIT_PLACEHOLDER,
            side: 'left',
          },
          actors: [{ action: 'exit', slot: 0 }],
          speaker: '{{user}}',
          text: '出发！',
        },
      }),
      toJsonlLine({
        slice: 4,
        op: 'stage.patch',
        payload: {
          actors: [{ action: 'enter', slot: 0, portraitId: 'p-02' }],
          speaker: '德克萨斯',
          text: '别掉队。',
        },
      }),
      toJsonlLine({
        slice: 5,
        op: 'stage.set',
        payload: {
          background: 'bg-02',
          actors: [{ action: 'enter', slot: 0, portraitId: USER_NO_PORTRAIT_PLACEHOLDER }],
          speaker: '{{user}}',
          text: '切场后旧槽位仍应正常清退。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: COMPILE_ALLOWED_ASSETS,
      emotionMap: COMPILE_EMOTION_MAP,
    });

    expect(res.stats.degraded).toBe(0);
    expect(res.warnings).toEqual([]);
    expect(res.structuralErrors).toEqual([]);

    const sliceOps = (n: number) => {
      const r = res.sliceToOpRange[n];
      return res.script.ops.slice(r?.start, r?.end);
    };

    // Slice 1: slot 0 占位符静默忽略，仅 p-01 在 slot 2 入场，且对话文本正常输出
    expect(sliceOps(1).filter((o) => o.op === 'actor.enter')).toEqual([
      expect.objectContaining({ op: 'actor.enter', slot: 2, portraitId: 'p-01' }),
    ]);
    expect(sliceOps(1)).toContainEqual({ op: 'text.say', speaker: '{{user}}', text: '我们走吧。' });

    // Slice 2: 占位符槽位上的 pose / actor.nod / focus 全部静默忽略，focus 降为全员变暗
    expect(sliceOps(2).some((o) => o.op === 'actor.pose' || o.op === 'actor.action')).toBe(false);
    expect(sliceOps(2)).toContainEqual({ op: 'actor.focus', slots: [], dimOthers: true });
    expect(sliceOps(2)).toContainEqual({
      op: 'text.say',
      speaker: '{{user}}',
      text: '这次交给我来掩护。',
    });

    // Slice 3: state.cutin_show 与 exit 占位符均静默忽略，仅保留台词
    expect(sliceOps(3).some((o) => o.op === 'stage.cutin' || o.op === 'actor.exit')).toBe(false);
    expect(sliceOps(3)).toContainEqual({ op: 'text.say', speaker: '{{user}}', text: '出发！' });

    // Slice 4: 真实角色 p-02 后续可正常入场占用 slot 0
    expect(sliceOps(4)).toContainEqual(
      expect.objectContaining({ op: 'actor.enter', slot: 0, portraitId: 'p-02' }),
    );

    // Slice 5: stage.set 硬切场传占位符到旧占用槽 slot 0 时，旧角色 p-02 仍被清退，占位符不入场
    expect(sliceOps(5)).toContainEqual(expect.objectContaining({ op: 'actor.exit', slot: 0 }));
    expect(sliceOps(5).some((o) => o.op === 'actor.enter')).toBe(false);
    expect(sliceOps(5)).toContainEqual({
      op: 'text.say',
      speaker: '{{user}}',
      text: '切场后旧槽位仍应正常清退。',
    });
  });

  it('自定义立绘 URL 规范化：兼容 /user/files、无前导斜杠 user/files、https 与 data:image', () => {
    expect(isCustomPortraitUrl('/user/files/ark_user_portrait_abc.webp')).toBe(true);
    expect(isCustomPortraitUrl('user/files/ark_user_portrait_abc.webp')).toBe(true);
    expect(isCustomPortraitUrl('https://cdn.example.test/hero.png')).toBe(true);
    expect(isCustomPortraitUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isCustomPortraitUrl('avg_npc_048')).toBe(false);

    expect(normalizeCustomPortraitUrl('  user/files/ark_user_portrait_abc.webp  ')).toBe(
      '/user/files/ark_user_portrait_abc.webp',
    );
    expect(normalizeCustomPortraitUrl(' /user/files/ark_user_portrait_abc.webp ')).toBe(
      '/user/files/ark_user_portrait_abc.webp',
    );
    expect(normalizeCustomPortraitUrl(' https://cdn.example.test/hero.png ')).toBe(
      'https://cdn.example.test/hero.png',
    );
  });

  it('已绑定 {{user}} 专属立绘时：替换 __USER_CUSTOM_PORTRAIT__ 与 __USER_NO_PORTRAIT__，且旧缓存仅含 speaker 无 actors 时自动入场并聚焦', () => {
    const customUrl = '/user/files/ark_user_portrait_hero.webp';
    const jsonl = [
      // Slice 1: 旧缓存楼层 —— 无任何主角 actor.enter，仅 p-01 在场且 {{user}} 开口
      toJsonlLine({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg-01',
          actors: [{ action: 'enter', slot: 2, portraitId: 'p-01' }],
          speaker: '{{user}}',
          text: '初次见面，我来接手指挥。',
        },
      }),
      // Slice 2: 玩家使用真实用户名发言且主角已在场，自动聚焦到主角所在槽位（不压暗）
      toJsonlLine({
        slice: 2,
        op: 'stage.patch',
        payload: {
          speaker: '艾瑟恩',
          text: '请汇报当前战线状态。',
        },
      }),
      // Slice 3: 切场后导演显式使用 __USER_CUSTOM_PORTRAIT__ 与 __USER_NO_PORTRAIT__ 均映射为真实 URL
      toJsonlLine({
        slice: 3,
        op: 'stage.set',
        payload: {
          background: 'bg-02',
          actors: [{ action: 'enter', slot: 1, portraitId: USER_CUSTOM_PORTRAIT_TOKEN }],
          speaker: '{{user}}',
          text: '换个会议室继续。',
        },
      }),
      toJsonlLine({
        slice: 4,
        op: 'stage.patch',
        payload: {
          actors: [{ action: 'pose', slot: 1, portraitId: USER_NO_PORTRAIT_PLACEHOLDER }],
          speaker: '{{user}}',
          text: '哪怕旧脚本写了占位符也应正确显示。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: COMPILE_ALLOWED_ASSETS,
      emotionMap: COMPILE_EMOTION_MAP,
      playerNames: ['{{user}}', '艾瑟恩'],
      userCustomPortraitId: 'user/files/ark_user_portrait_hero.webp',
      matchSpeakerToPortrait: () => false,
    });

    expect(res.stats.degraded).toBe(0);
    expect(res.warnings).toEqual([]);

    const sliceOps = (n: number) => {
      const r = res.sliceToOpRange[n];
      return res.script.ops.slice(r?.start, r?.end);
    };

    // Slice 1: slot 2 已有 p-01，自动在空槽 slot 0 注入主角入场，并自动聚焦 slot 0
    expect(sliceOps(1)).toContainEqual(
      expect.objectContaining({ op: 'actor.enter', slot: 0, portraitId: customUrl }),
    );
    expect(sliceOps(1)).toContainEqual({ op: 'actor.focus', slots: [0], dimOthers: true });

    // Slice 2: 不会重复入场，且仍保持聚焦在主角槽位（绝不发射 slots: [] 全员压暗）
    expect(sliceOps(2).some((o) => o.op === 'actor.enter')).toBe(false);
    expect(sliceOps(2).some((o) => o.op === 'actor.focus' && o.slots.length === 0)).toBe(false);

    // Slice 3 & 4: 短别名与旧占位符均映射为规范化后的 /user/files/... URL
    expect(sliceOps(3)).toContainEqual(
      expect.objectContaining({ op: 'actor.enter', slot: 1, portraitId: customUrl }),
    );
    expect(sliceOps(4)).toContainEqual(
      expect.objectContaining({ op: 'actor.pose', slot: 1, portraitId: customUrl }),
    );
  });

  it('阶段一素材通告单校验不丢弃 /user/files/... 且使用 __USER_CUSTOM_PORTRAIT__ 短别名', () => {
    const expanded = expandRuntimeCatalogPackage({
      schemaVersion: 1,
      version: '0.1.0-test',
      layoutScaleK: 0.5625,
      onlineRules: {
        portraitTemplate: 'https://example.test/p/{path}',
        backgroundTemplate: 'https://example.test/bg/{path}',
        bgmTemplate: 'https://example.test/bgm/{path}',
        sfxTemplate: 'https://example.test/sfx/{path}',
      },
      characters: [],
      portraits: {},
      backgrounds: [{ id: 'bg_rhodesroom', freq: 10 }],
      bgms: [{ k: 'm_sys_tech', freq: 10 }],
    });
    const sheet = parseAndValidateAssetSheet(
      JSON.stringify({
        scenes: [{ lines: 'L001-L005', background: 'bg_rhodesroom', bgm: 'm_sys_tech' }],
        characters: [{ name: '{{user}}', portraitId: USER_CUSTOM_PORTRAIT_TOKEN, form: '主角' }],
      }),
      expanded.bundle,
      { userCustomPortraitId: '/user/files/ark_user_portrait_local.webp' },
    );
    expect(sheet.rejectedIds).toEqual([]);
    expect(sheet.characters).toContainEqual(
      expect.objectContaining({ portraitId: USER_CUSTOM_PORTRAIT_TOKEN, name: '{{user}}' }),
    );
    const md = formatValidatedAssetSheetMarkdown(sheet, {
      userCustomPortraitId: '/user/files/ark_user_portrait_local.webp',
    });
    expect(md).toContain(`玩家专属立绘=${USER_CUSTOM_PORTRAIT_TOKEN}`);
    expect(md).toContain('[玩家专属立绘规则]');
    expect(md).not.toContain('/user/files/ark_user_portrait_local.webp');
  });
});
