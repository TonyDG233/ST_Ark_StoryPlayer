import { describe, expect, it } from 'vitest';
import {
  compileFromAnnotations,
  DEFAULT_PRESET_SFX_MAP,
  STAGING_DEFAULT_TIMINGS,
  STAGING_PRESET_REGISTRY,
} from '../../src/core/compile/from-annotations';
import { DEFAULT_DIRECTOR_PROMPTS } from '../../src/core/director/default-prompts';
import { StageOpSchema } from '../../src/core/ir/schema';

const ALLOWED = {
  backgrounds: ['bg_room', 'bg_corridor', 'bg_ruins'],
  portraits: ['char_002_amiya_1', 'avg_003_kalts_1', 'char_010_chen_1'],
  bgms: ['m_sys_tech', 'm_bat_fight'],
  sfx: [
    'p_imp_sword_n',
    'd_gen_walk_n',
    'd_avg_inspiration',
    'd_avg_sweatdrop',
    'd_gen_transmissionget',
    'd_gen_transmission',
    'e_skill_skulsrsword',
    'd_gen_explo_n',
  ],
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

describe('Phase 2 · 10 大语义预设族（56 项）、官剧中位数校准与提示词闭环', () => {
  it('注册表涵盖全部 10 大语义族（56 项预设），且每项展开的 StageOp 100% 通过严格 Zod 校验', () => {
    expect(STAGING_PRESET_REGISTRY.size).toBe(56);
    const categories = new Set([...STAGING_PRESET_REGISTRY.values()].map((e) => e.category));
    expect([...categories].sort()).toEqual([
      'actor',
      'audio',
      'camera',
      'comm',
      'env',
      'impact',
      'monologue',
      'react',
      'state',
      'transition',
    ]);

    for (const entry of STAGING_PRESET_REGISTRY.values()) {
      const exp = entry.expand({ portraitId: 'avg_003_kalts_1' });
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

    // Slice 4: stage.patch 换图默认平滑非阻塞叠化
    const s4 = res.script.ops.slice(res.sliceToOpRange[4]?.start, res.sliceToOpRange[4]?.end);
    expect(s4).toContainEqual({
      op: 'stage.background',
      id: 'bg_room',
      fadeMs: STAGING_DEFAULT_TIMINGS.patchBackgroundFadeMs,
      block: false,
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
      fromX: -160,
      alphaFrom: 0,
      fadeMs: 500,
    });
    expect(s1).toContainEqual({
      op: 'actor.enter',
      slot: 2,
      portraitId: 'avg_003_kalts_1',
      fromX: 240,
      alphaFrom: 0,
      fadeMs: 1500,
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

  it('Layer-2 全部新族预设（通讯/特写/剪影/全息/源石技艺/持续震动/染色/光束/环境音包络）展开、白名单校验与切场自动回收', () => {
    const res = compile([
      {
        op: 'stage.set',
        background: 'bg_corridor',
        presets: [
          { name: 'actor.silhouette', slot: 1, on: true },
          { name: 'actor.hologram_ghost', slot: 0, on: true },
          { name: 'env.light_ray', style: 'sunlight_l', on: true },
        ],
        actors: [
          { action: 'enter', slot: 1, portraitId: 'char_010_chen_1' },
          { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
        ],
        text: '黑影与全息同场。',
      },
      {
        presets: [
          { name: 'actor.silhouette', slot: 1, on: false },
          { name: 'actor.emoji', slot: 1, kind: 'question' },
          { name: 'comm.call_open', portraitId: 'avg_003_kalts_1', side: 'right' },
          { name: 'state.cutin_show', portraitId: 'avg_003_kalts_1', side: 'left' },
          { name: 'impact.arts', intensity: 'heavy' },
          { name: 'env.tint', tone: 'red_alert', level: 'subtle' },
          { name: 'camera.rumble_start', intensity: 'mid' },
          { name: 'audio.sfx_volume', channel: 'rain', level: 'low' },
          { name: 'audio.sfx_fade_out', channel: 'rain' },
        ],
        text: '远程连线与战火警报。',
      },
      {
        // 非白名单 portraitId 必须被过滤并记降级警告，绝不透传幻觉 ID
        presets: [
          { name: 'comm.call_open', portraitId: 'hallucinated_npc_999', side: 'right' },
          { name: 'state.cutin_show', portraitId: 'hallucinated_npc_999', side: 'left' },
        ],
        text: '白名单拦截测试。',
      },
      {
        // 硬切场自动清退 interlude / cutin / tint / rumble / bgEffect
        op: 'stage.set',
        transition: 'cut',
        background: 'bg_room',
        text: '切场自动回收全部 Layer-2 持续状态。',
      },
    ]);

    const s1 = res.script.ops.slice(res.sliceToOpRange[1]?.start, res.sliceToOpRange[1]?.end);
    expect(s1).toContainEqual(
      expect.objectContaining({
        op: 'actor.enter',
        slot: 1,
        portraitId: 'char_010_chen_1',
        silhouette: true,
        fadeMs: 900,
      }),
    );
    expect(s1).toContainEqual(
      expect.objectContaining({
        op: 'actor.enter',
        slot: 0,
        portraitId: 'char_002_amiya_1',
        alpha: 0.7,
        fadeMs: 900,
      }),
    );
    // 同拍 enter 已应用 silhouette/alpha 时不应重复发射多余的 pose/action
    expect(s1.some((op) => op.op === 'actor.pose' && op.slot === 1)).toBe(false);
    expect(s1.some((op) => op.op === 'stage.bgEffect' && op.name === 'avg_sunlight_l')).toBe(true);

    const s2 = res.script.ops.slice(res.sliceToOpRange[2]?.start, res.sliceToOpRange[2]?.end);
    expect(s2).toContainEqual({ op: 'actor.pose', slot: 1, silhouette: false });
    expect(
      s2.some((op) => op.op === 'stage.effect' && op.name === 'avg_emoji_question' && op.y === 165),
    ).toBe(true);
    expect(
      s2.some(
        (op) =>
          op.op === 'stage.interlude' && op.portraitId === 'avg_003_kalts_1' && op.offsetX === 390,
      ),
    ).toBe(true);
    expect(
      s2.some(
        (op) =>
          op.op === 'stage.cutin' &&
          op.portraitId === 'avg_003_kalts_1' &&
          op.width === 200 &&
          op.offsetX === -380,
      ),
    ).toBe(true);
    expect(s2.some((op) => op.op === 'stage.effect' && op.name === 'avg_originium_arts')).toBe(
      true,
    );
    expect(s2.some((op) => op.op === 'camera.shake' && op.fadeOut === false)).toBe(true);
    expect(
      s2.some(
        (op) =>
          op.op === 'audio.sfxVolume' &&
          op.channel === 'rain' &&
          op.volume === 0.2 &&
          op.fadeMs === 2000,
      ),
    ).toBe(true);
    expect(
      s2.some((op) => op.op === 'audio.stopSfx' && op.channel === 'rain' && op.fadeMs === 2000),
    ).toBe(true);

    // Slice 3 幻觉 portraitId 被拦截
    const s3 = res.script.ops.slice(res.sliceToOpRange[3]?.start, res.sliceToOpRange[3]?.end);
    expect(
      s3.some(
        (op) =>
          (op.op === 'stage.interlude' || op.op === 'stage.cutin') &&
          op.portraitId === 'hallucinated_npc_999',
      ),
    ).toBe(false);
    expect(res.warnings.some((w) => w.includes('hallucinated_npc_999'))).toBe(true);

    // Slice 4 硬切场必须自动清退 interlude / cutin / rumble / tint / bgEffect
    const s4 = res.script.ops.slice(res.sliceToOpRange[4]?.start, res.sliceToOpRange[4]?.end);
    expect(s4.some((op) => op.op === 'stage.interlude' && op.clear === true)).toBe(true);
    expect(s4.some((op) => op.op === 'stage.cutin' && op.portraitId === null)).toBe(true);
    expect(s4.some((op) => op.op === 'camera.shake' && op.stop === true)).toBe(true);
    expect(s4.some((op) => op.op === 'screen.blocker' && op.a === 0)).toBe(true);
    expect(s4.some((op) => op.op === 'stage.bgEffect' && op.name === null)).toBe(true);
  });

  it('阶段 2-C 回归：env.tint(off) + monologue.dim_open 同拍不回弹；强绑音效自动补发且 100% 可被 AI 覆写/静音', () => {
    const res = compile([
      {
        op: 'stage.set',
        background: 'bg_room',
        preset: { name: 'env.tint', tone: 'warm_sepia' },
        text: '暖阳染色开启。',
      },
      {
        presets: [
          { name: 'env.tint', tone: 'off' },
          { name: 'monologue.dim_open', dim: 'mid' },
          { name: 'monologue.sticker_line', align: 'center' },
        ],
        sticker: '暗幕必须保持 0.66，绝不能被 env.tint(off) 弹亮。',
      },
      {
        // actor.emoji 默认安静弹出（对齐官剧 6/7 无声实证，不触发 d_avg_inspiration）
        preset: { name: 'actor.emoji', slot: 1, kind: 'question' },
        text: '默认安静的问号气泡。',
      },
      {
        // AI 未写 sfx → 自动触发强绑默认音 d_gen_transmissionget
        preset: { name: 'comm.call_open', portraitId: 'avg_003_kalts_1' },
        text: '自动强绑通讯接通音。',
      },
      {
        // AI 显式传 sfx → 100% 覆写默认音（绝不叠加 e_skill_skulsrsword）
        preset: { name: 'impact.slash', intensity: 'heavy' },
        sfx: 'p_imp_sword_n',
        text: 'AI 显式覆盖剑斩音效。',
      },
      {
        // AI 显式传 silent: true → 静音不发默认音
        preset: { name: 'comm.call_open', portraitId: 'avg_003_kalts_1', silent: true },
        text: '静默接通通讯。',
      },
    ]);

    expect(res.structuralErrors).toEqual([]);
    expect(DEFAULT_PRESET_SFX_MAP['comm.call_open']).toBe('d_gen_transmissionget');
    expect('actor.emoji.question' in DEFAULT_PRESET_SFX_MAP).toBe(false);

    // Slice 2: 最终 screen.blocker 必须保持 a=0.66，绝不含清色 a=0
    const s2 = res.script.ops.slice(res.sliceToOpRange[2]?.start, res.sliceToOpRange[2]?.end);
    const blockers = s2.filter((op) => op.op === 'screen.blocker');
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.op === 'screen.blocker' ? blockers[0].a : 0).toBeGreaterThanOrEqual(0.6);

    // Slice 3: actor.emoji 默认静音
    const s3 = res.script.ops.slice(res.sliceToOpRange[3]?.start, res.sliceToOpRange[3]?.end);
    expect(s3.filter((op) => op.op === 'audio.sfx')).toEqual([]);

    // Slice 4: comm.call_open 自动触发强绑默认音 d_gen_transmissionget
    const s4 = res.script.ops.slice(res.sliceToOpRange[4]?.start, res.sliceToOpRange[4]?.end);
    expect(s4.filter((op) => op.op === 'audio.sfx')).toEqual([
      { op: 'audio.sfx', key: 'd_gen_transmissionget' },
    ]);

    // Slice 5: AI 覆写 p_imp_sword_n，只有 1 条 audio.sfx
    const s5 = res.script.ops.slice(res.sliceToOpRange[5]?.start, res.sliceToOpRange[5]?.end);
    expect(s5.filter((op) => op.op === 'audio.sfx')).toEqual([
      { op: 'audio.sfx', key: 'p_imp_sword_n' },
    ]);

    // Slice 6: silent: true 不触发任何 audio.sfx
    const s6 = res.script.ops.slice(res.sliceToOpRange[6]?.start, res.sliceToOpRange[6]?.end);
    expect(s6.filter((op) => op.op === 'audio.sfx')).toEqual([]);
  });

  it('default-prompts.json 全面升级为 10 族 56 项语义预设与场景化指导，不向 AI 暴露原始像素/毫秒参数清单', () => {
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
      'actor.fade_enter',
      'actor.fade_exit',
      'actor.slide_enter',
      'actor.reset_pos',
      'actor.hologram_ghost',
      'actor.silhouette',
      'actor.emoji',
      'actor.lunge',
      'impact.slash',
      'impact.arts',
      'monologue.dim_open',
      'monologue.sticker_line',
      'camera.cinema_bars',
      'camera.curtain_diagonal',
      'camera.rumble_start',
      'camera.speedline',
      'comm.call_open',
      'state.cutin_show',
      'state.eyelid_wake',
      'state.mind_shock',
      'env.tint',
      'env.light_ray',
      'audio.bgm_dip',
      'audio.sfx_fade_out',
    ]) {
      expect(compact).toContain(id);
      expect(fullMd).toContain(id);
    }
  });

  it('camera.speedline 开启后若导演遗忘关闭，第 3 拍自动熔断收尾关闭', () => {
    const res = compile([
      {
        preset: { name: 'camera.speedline', on: true },
        text: '疾冲突破防线！',
      },
      { text: '炮火擦肩而过。' },
      { text: '众人稳住阵脚。' },
      { text: '战斗告一段落，气氛归于平静。' },
    ]);
    const bgEffectOps = res.script.ops.filter((op) => op.op === 'stage.bgEffect');
    expect(bgEffectOps).toContainEqual({
      op: 'stage.bgEffect',
      name: 'avg_speedline',
      layer: 2,
    });
    expect(bgEffectOps).toContainEqual({
      op: 'stage.bgEffect',
      name: null,
      layer: 2,
    });
    expect(res.infos.some((info) => info.includes('camera.speedline 达到安全拍数上限'))).toBe(true);
  });

  it('双人误挤相邻槽位 1+2 自动对称外扩中槽 x=-200，退场或三人同屏时归零', () => {
    const res = compile([
      {
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
        text: '阿米娅独自站在路中央。',
      },
      {
        actors: [{ action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' }],
        text: '凯尔希从右侧走来。',
      },
      {
        actors: [{ action: 'exit', slot: 2 }],
        text: '凯尔希先行离场。',
      },
    ]);
    const slot1Moves = res.script.ops.filter(
      (op): op is Extract<typeof op, { op: 'actor.action' }> =>
        op.op === 'actor.action' && op.slot === 1 && op.action === 'move',
    );
    expect(slot1Moves.map((op) => op.x)).toEqual([-200, 0]);
  });
});
