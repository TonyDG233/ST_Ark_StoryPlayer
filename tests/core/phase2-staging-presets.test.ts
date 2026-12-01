import { describe, expect, it } from 'vitest';
import {
  compileFromAnnotations,
  STAGING_DEFAULT_TIMINGS,
  STAGING_PRESET_REGISTRY,
} from '../../src/core/compile/from-annotations';
import { DEFAULT_DIRECTOR_PROMPTS } from '../../src/core/director/default-prompts';
import { StageOpSchema } from '../../src/core/ir/schema';

const ALLOWED = {
  backgrounds: ['bg_room', 'bg_corridor', 'bg_ruins'],
  portraits: ['char_002_amiya_1', 'avg_003_kalts_1', 'char_010_chen_1'],
  bgms: ['m_sys_tech', 'm_bat_fight'],
  sfx: ['p_imp_sword_n', 'd_gen_walk_n'],
};

function compile(
  lines: readonly Record<string, unknown>[],
  extra?: { initialBackground?: string },
) {
  return compileFromAnnotations({
    jsonl: lines.map((line) => JSON.stringify(line)).join('\n'),
    allowedAssets: ALLOWED,
    ...extra,
  });
}

describe('Phase 2 · 7 大语义预设族、温和默认兜底与提示词闭环', () => {
  it('注册表涵盖全部 7 大语义族（35 项预设），且每项展开的 StageOp 100% 通过严格 Zod 校验', () => {
    expect(STAGING_PRESET_REGISTRY.size).toBe(35);
    const categories = new Set([...STAGING_PRESET_REGISTRY.values()].map((e) => e.category));
    expect([...categories].sort()).toEqual([
      'actor',
      'audio',
      'camera',
      'impact',
      'monologue',
      'react',
      'transition',
    ]);

    for (const entry of STAGING_PRESET_REGISTRY.values()) {
      const exp = entry.expand({});
      for (const op of [...(exp.preOps ?? []), ...(exp.postOps ?? [])]) {
        expect(() => StageOpSchema.parse(op)).not.toThrow();
      }
    }
  });

  it('温和切场默认：首场不冗余黑幕渐出；跨地点 stage.set 默认走官剧中位数 scene.black_cut (2000/1500ms)；显式 transition 100% 覆写', () => {
    const res = compile([
      {
        op: 'stage.set',
        background: 'bg_room',
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
        text: '开场首镜。',
      },
      {
        op: 'stage.set',
        background: 'bg_corridor',
        text: '默认黑幕切场至走廊。',
      },
      {
        op: 'stage.set',
        transition: 'cut',
        background: 'bg_ruins',
        text: '显式硬切至废墟。',
      },
      {
        op: 'stage.patch',
        background: 'bg_room',
        text: '同地微变默认 350ms 叠化。',
      },
    ]);

    expect(res.structuralErrors).toEqual([]);

    const s1 = res.script.ops.slice(res.sliceToOpRange[1]?.start, res.sliceToOpRange[1]?.end);
    expect(s1.some((op) => op.op === 'screen.fade')).toBe(false);
    expect(s1).toContainEqual({
      op: 'actor.enter',
      slot: 1,
      portraitId: 'char_002_amiya_1',
      fadeMs: STAGING_DEFAULT_TIMINGS.actorEnterFadeMs,
    });

    // Slice 2: 自动 scene.black_cut（藏框 → 2000ms 黑幕出 → 清旧立绘 → 0ms 幕后换图 → 1500ms 黑幕入 → 台词）
    const s2 = res.script.ops.slice(res.sliceToOpRange[2]?.start, res.sliceToOpRange[2]?.end);
    const hideIdx = s2.findIndex((op) => op.op === 'ui.dialog' && op.visible === false);
    const fadeOutIdx = s2.findIndex(
      (op) => op.op === 'screen.fade' && op.direction === 'out' && op.durationMs === 2000,
    );
    const bgIdx = s2.findIndex(
      (op) => op.op === 'stage.background' && op.id === 'bg_corridor' && op.fadeMs === 0,
    );
    const fadeInIdx = s2.findIndex(
      (op) => op.op === 'screen.fade' && op.direction === 'in' && op.durationMs === 1500,
    );
    expect(hideIdx).toBeGreaterThanOrEqual(0);
    expect(fadeOutIdx).toBeGreaterThan(hideIdx);
    expect(bgIdx).toBeGreaterThan(fadeOutIdx);
    expect(fadeInIdx).toBeGreaterThan(bgIdx);

    // Slice 3: 显式 transition: "cut" 100% 跳过黑幕并设 fadeMs: 0
    const s3 = res.script.ops.slice(res.sliceToOpRange[3]?.start, res.sliceToOpRange[3]?.end);
    expect(s3.some((op) => op.op === 'screen.fade')).toBe(false);
    expect(s3).toContainEqual({ op: 'stage.background', id: 'bg_ruins', fadeMs: 0 });

    // Slice 4: stage.patch 换图默认 350ms 叠化
    const s4 = res.script.ops.slice(res.sliceToOpRange[4]?.start, res.sliceToOpRange[4]?.end);
    expect(s4).toContainEqual({
      op: 'stage.background',
      id: 'bg_room',
      fadeMs: STAGING_DEFAULT_TIMINGS.patchBackgroundFadeMs,
    });
  });

  it('enter / exit 显式传 fadeMs: 0 时 100% 瞬现/瞬退，不被默认值覆盖', () => {
    const res = compile([
      {
        op: 'stage.set',
        background: 'bg_room',
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1', fadeMs: 0 }],
      },
      {
        actors: [{ action: 'exit', slot: 1, fadeMs: 0 }],
      },
    ]);
    expect(res.script.ops).toContainEqual({
      op: 'actor.enter',
      slot: 1,
      portraitId: 'char_002_amiya_1',
      fadeMs: 0,
    });
    expect(res.script.ops).toContainEqual({ op: 'actor.exit', slot: 1, fadeMs: 0 });
  });

  it('人物进退、走位归位、瞬时弹性反应与战斗多预设组合正确展开', () => {
    const res = compile([
      {
        op: 'stage.set',
        background: 'bg_corridor',
        presets: [
          { name: 'actor.slide_enter', slot: 0, direction: 'left', distance: 'mid', speed: 'fast' },
          {
            name: 'actor.slide_enter',
            slot: 2,
            direction: 'right',
            distance: 'far',
            speed: 'slow',
          },
        ],
        actors: [
          { action: 'enter', slot: 0, portraitId: 'char_010_chen_1' },
          { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
        ],
      },
      {
        presets: [
          { name: 'actor.lunge', slot: 0, direction: 'right', intensity: 'heavy' },
          { name: 'impact.slash', intensity: 'heavy' },
          { name: 'actor.shiver', slot: 2, intensity: 'mid' },
        ],
        sfx: 'p_imp_sword_n',
        text: '刀光斩落！',
      },
      {
        presets: [
          { name: 'actor.slide_exit', slot: 2, direction: 'right', distance: 'mid', speed: 'fast' },
          { name: 'actor.reset_pos', slot: 0, speed: 'fast' },
        ],
        actors: [{ action: 'exit', slot: 2 }],
      },
    ]);

    expect(res.structuralErrors).toEqual([]);
    const s1 = res.script.ops.slice(res.sliceToOpRange[1]?.start, res.sliceToOpRange[1]?.end);
    expect(s1).toContainEqual({
      op: 'actor.enter',
      slot: 0,
      portraitId: 'char_010_chen_1',
      fromX: -170,
      alphaFrom: 0,
      fadeMs: 260,
    });
    expect(s1).toContainEqual({
      op: 'actor.enter',
      slot: 2,
      portraitId: 'avg_003_kalts_1',
      fromX: 260,
      alphaFrom: 0,
      fadeMs: 850,
    });

    const s2 = res.script.ops.slice(res.sliceToOpRange[2]?.start, res.sliceToOpRange[2]?.end);
    expect(s2.some((op) => op.op === 'actor.action' && op.action === 'move' && op.x === 165)).toBe(
      true,
    );
    expect(s2.some((op) => op.op === 'actor.action' && op.action === 'move' && op.x === 0)).toBe(
      true,
    );
    expect(s2.some((op) => op.op === 'stage.effect' && op.name === 'avg_slash')).toBe(true);
    expect(s2.some((op) => op.op === 'camera.shake' && op.amplitude === 32)).toBe(true);
    expect(
      s2.some((op) => op.op === 'actor.action' && op.slot === 2 && op.action === 'shake'),
    ).toBe(true);

    const s3 = res.script.ops.slice(res.sliceToOpRange[3]?.start, res.sliceToOpRange[3]?.end);
    expect(
      s3.some(
        (op) =>
          op.op === 'actor.action' &&
          op.slot === 2 &&
          op.action === 'exit' &&
          op.direction === 'right',
      ),
    ).toBe(true);
    expect(
      s3.some(
        (op) =>
          op.op === 'actor.action' &&
          op.slot === 0 &&
          op.action === 'move' &&
          op.x === 0 &&
          op.scale === 1,
      ),
    ).toBe(true);
  });

  it('回忆灰度、暗幕多行独白（居中/左对齐）、电影黑条、景深虚化与下次 stage.set 自动回收完整闭环', () => {
    const res = compile([
      {
        op: 'stage.set',
        preset: { name: 'scene.flashback_in', speed: 'fast' },
        background: 'bg_corridor',
        text: '回忆开始。',
      },
      {
        presets: [
          { name: 'monologue.dim_open', dim: 'mid', speed: 'fast' },
          { name: 'monologue.sticker_line', align: 'left' },
        ],
        sticker: '档案首行',
      },
      {
        preset: { name: 'monologue.sticker_line', align: 'left' },
        sticker: '\n\n档案续行',
      },
      {
        presets: [
          { name: 'monologue.dim_close', speed: 'fast' },
          { name: 'camera.cinema_bars', on: true, level: 'subtle', speed: 'fast' },
          { name: 'camera.blur_bg', on: true, level: 'subtle', speed: 'fast' },
          { name: 'audio.bgm_dip', level: 'low', speed: 'fast' },
        ],
        text: '压低 BGM 并开启宽屏黑条与景深虚化。',
      },
      {
        op: 'stage.set',
        transition: 'cut',
        background: 'bg_room',
        text: '硬切场自动回收灰度、宽屏黑条与景深虚化。',
      },
    ]);

    expect(res.structuralErrors).toEqual([]);
    const s2 = res.script.ops.slice(res.sliceToOpRange[2]?.start, res.sliceToOpRange[2]?.end);
    expect(
      s2.some(
        (op) =>
          op.op === 'text.sticker' &&
          op.alignment === 'left' &&
          op.multi === true &&
          op.block === true &&
          op.x === 260,
      ),
    ).toBe(true);

    // Slice 3 续行不应触发自动 stickerClear
    const s3 = res.script.ops.slice(res.sliceToOpRange[3]?.start, res.sliceToOpRange[3]?.end);
    expect(s3.some((op) => op.op === 'text.stickerClear')).toBe(false);

    // Slice 5 硬切场必须自动清退由预设激活的 grayscale + curtain + focusout
    const s5 = res.script.ops.slice(res.sliceToOpRange[5]?.start, res.sliceToOpRange[5]?.end);
    expect(
      s5.some((op) => op.op === 'camera.effect' && op.effect === 'grayscale' && op.amount === 0),
    ).toBe(true);
    expect(s5.some((op) => op.op === 'screen.curtain' && op.direction === -1)).toBe(true);
    expect(s5.some((op) => op.op === 'camera.focusout' && op.to === 0)).toBe(true);
  });

  it('default-prompts.json 全面升级为语义预设优先与场景化指导，不向 AI 暴露原始像素/毫秒参数清单', () => {
    const protocol = DEFAULT_DIRECTOR_PROMPTS.system.protocol.join('\n');
    const compact = DEFAULT_DIRECTOR_PROMPTS.playbooks.compact.join('\n');
    const fullMd = DEFAULT_DIRECTOR_PROMPTS.playbooks.fullMarkdown.join('\n');

    expect(protocol).toContain('preset / presets');
    expect(protocol).toContain('单人居中铁律');
    expect(protocol).not.toContain('xScaleFrom');
    expect(protocol).not.toContain('vibrato');

    for (const id of [
      'scene.black_cut',
      'scene.flashback_in',
      'actor.slide_enter',
      'actor.reset_pos',
      'actor.lunge',
      'impact.slash',
      'monologue.dim_open',
      'monologue.sticker_line',
      'camera.cinema_bars',
      'audio.bgm_dip',
    ]) {
      expect(compact).toContain(id);
      expect(fullMd).toContain(id);
    }
  });
});
