import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ARK_EXTENSION_SETTINGS,
  normalizeExtensionSettings,
  readStUserPersona,
} from '../../src/adapters/st-host';
import { parseAnnotationJsonl } from '../../src/core/annotation/jsonl';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import { pretagFloorMessage } from '../../src/core/director/block-pretagger';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
} from '../../src/core/director/compact-index';
import {
  formatValidatedAssetSheetMarkdown,
  parseAndValidateAssetSheet,
  runDirectorEngine,
  splitLinesIntoStage2Batches,
} from '../../src/core/director/director-engine';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import { searchSfx } from '../../src/core/director/tools';
import type { DirectorIndex } from '../../src/core/director/types';
import {
  buildDirectorVfs,
  createVfsToolExecutionState,
  runVfsTool,
} from '../../src/core/director/vfs-tools';
import { stageAt } from '../../src/core/stage/stage-at';
import { paginateRichText } from '../../src/core/text/rich-text';

const BATCH2_PKG: RuntimeCatalogPackage = {
  schemaVersion: 1,
  version: 'test-batch2',
  layoutScaleK: 1,
  onlineRules: {
    portraitTemplate: 'https://example.invalid/p/{pack}/{sprite}.png',
    backgroundTemplate: 'https://example.invalid/bg/{id}.png',
    bgmTemplate: 'https://example.invalid/bgm/{key}.mp3',
    sfxTemplate: 'https://example.invalid/sfx/{key}.mp3',
  },
  characters: [
    {
      id: 'avg_003_kalts_1',
      entityId: 'kalts',
      name: '凯尔希',
      aliases: ['K', '凯尔希医生', '老猫', 'A1', 'A2', 'A3', 'A4', 'A5'],
      role: 'story_default',
      state: '常规',
      freq: 200,
    },
    {
      id: 'char_002_amiya_1',
      entityId: 'amiya',
      name: '阿米娅',
      aliases: ['兔兔'],
      role: 'operator',
      state: '常规',
      freq: 240,
    },
  ],
  portraits: {
    avg_003_kalts_1: {
      b: '1$1',
      ob: 'avg_003_kalts_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
    char_002_amiya_1: {
      b: '1$1',
      ob: 'char_002_amiya_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
  },
  backgrounds: [
    {
      id: 'bg_rhodesroom',
      freq: 500,
      label: '罗德岛舰桥控制室',
      region: '罗德岛',
      setting: 'indoor',
      tod: 'night',
      kw: ['舰桥', '控制室', '全息', '终端', '医疗', '室内', '深夜', '指挥', '战术', '蓝光'],
    },
    {
      id: 'bg_hillside',
      freq: 12,
      label: '荒原山丘北坡',
      region: '维多利亚',
      setting: 'outdoor',
      tod: 'dusk',
      kw: ['山丘', '北坡', '荒原', '草坡'],
    },
  ],
  bgms: [
    { k: 'm_sys_tech', dn: '科技', freq: 100, loop: 'https://example.invalid/m_sys_tech.mp3' },
    { k: 'm_bat_storm', dn: '风暴', freq: 80, loop: 'https://example.invalid/m_bat_storm.mp3' },
  ],
  sfx: [
    { k: 'd_avg_a_rare_boom', freq: 2, dur: 1200, single: 'https://example.invalid/s1.mp3' },
    { k: 'd_gen_explo_n', freq: 520, dur: 1800, single: 'https://example.invalid/s2.mp3' },
    { k: 'd_sp_ballista', freq: 680, dur: 2100, single: 'https://example.invalid/s3.mp3' },
    { k: 'd_avg_a_rare_step', freq: 1, dur: 900, single: 'https://example.invalid/s4.mp3' },
    { k: 'd_gen_walk_n', freq: 5766, dur: 2100, single: 'https://example.invalid/s5.mp3' },
  ],
};

describe('Batch 2 任务 1：search_sfx 官剧频次次级排序', () => {
  it('同分平局时按 frequency 降序而非 key 字母序排列', () => {
    const index: DirectorIndex = {
      characters: [],
      backgrounds: [],
      bgms: [],
      sfx: [
        {
          key: 'd_avg_a_rare_boom',
          category: 'combat',
          durationMs: 1200,
          isLoop: false,
          frequency: 2,
          nameZh: '爆炸冲击',
          keywords: ['爆炸'],
        },
        {
          key: 'd_gen_explo_n',
          category: 'combat',
          durationMs: 1800,
          isLoop: false,
          frequency: 520,
          nameZh: '剧烈爆炸',
          keywords: ['爆炸'],
        },
        {
          key: 'd_sp_ballista',
          category: 'combat',
          durationMs: 2100,
          isLoop: false,
          frequency: 680,
          nameZh: '重炮爆炸',
          keywords: ['爆炸'],
        },
      ],
    };

    const hits = searchSfx({ query: '爆炸', limit: 5 }, index);
    expect(hits.map((h) => h.key)).toEqual(['d_sp_ballista', 'd_gen_explo_n', 'd_avg_a_rare_boom']);
  });

  it('expandRuntimeCatalogPackage 将 runtime-catalogs.json 中的 freq 透传到 index.sfx', () => {
    const expanded = expandRuntimeCatalogPackage(BATCH2_PKG, {
      sfxSemantics: {
        d_avg_a_rare_step: {
          category: 'move',
          nameZh: '罕见脚步',
          scenes: ['脚步'],
          intensity: 'calm',
          isLoopable: false,
          keywords: ['脚步'],
        },
        d_gen_walk_n: {
          category: 'move',
          nameZh: '常规脚步',
          scenes: ['脚步'],
          intensity: 'calm',
          isLoopable: false,
          keywords: ['脚步'],
        },
      },
    });
    const hits = searchSfx({ query: '脚步', limit: 5 }, expanded.bundle.index);
    expect(hits[0]?.key).toBe('d_gen_walk_n');
    expect(hits[1]?.key).toBe('d_avg_a_rare_step');
  });
});

describe('Batch 2 任务 3：纯自然段行号 L001.. + VFS / 上下文去截断', () => {
  it('pretagFloorMessage 保留完整自然段零切碎，并将完整 CoT/状态栏挂载到 /current/meta.md', () => {
    const longCot = `衣着：黑色风衣，左臂负伤缠着渗血绷带。${'补充推演细节。'.repeat(60)}`;
    const raw = [
      `<think>${longCot}</think>`,
      '',
      '她缓缓抬头说道：“别急，先听完这份报告。”随后又轻声补了一句“外面还在下雨。”',
      '',
      '雨点敲打在装甲舷窗上。',
      '',
      '<status>地点：北坡哨所 | 天气：暴雨 | 伤势：左臂擦伤</status>',
    ].join('\n');

    const pretag = pretagFloorMessage(raw);
    expect(pretag.lines).toHaveLength(2);
    expect(pretag.lines[0]?.id).toBe('L001');
    expect(pretag.lines[0]?.text).toBe(
      '她缓缓抬头说道：“别急，先听完这份报告。”随后又轻声补了一句“外面还在下雨。”',
    );
    expect(pretag.lines[1]?.id).toBe('L002');
    expect(pretag.hasMetaVfs).toBe(true);
    expect(pretag.formattedCurrentMetaVfs).toContain(longCot);
    expect(pretag.formattedCurrentMetaVfs).toContain('左臂擦伤');
    expect(pretag.formattedCurrentFloorVfs).toContain('L001 | 她缓缓抬头说道');
    expect(pretag.formattedCurrentFloorVfs).not.toContain('[S001]');
  });

  it('VFS 移除 24 楼上限、移除 aliases/keywords/mood 截断、挂载 /current/meta.md，Persona 移除 4000 字截断，scratchpad 统一 600 字', () => {
    const expanded = expandRuntimeCatalogPackage(BATCH2_PKG, {
      bgmSemantics: {
        m_sys_tech: {
          titleZh: '科技脉冲',
          activity: null,
          region: '罗德岛',
          moods: ['冷静', '克制', '科技', '悬疑', '寂静', '专注', '夜间'],
          scenes: ['舰桥'],
          intensity: 'calm',
          summary: '冷静克制的舰桥电子音。',
          contrastUse: null,
          keywords: ['科技'],
        },
      },
    });

    // 35 条历史楼层全部建索引并按需懒加载
    const recentFloors = Array.from({ length: 35 }, (_, i) => ({
      mesId: i,
      isUser: i % 2 === 0,
      speaker: i % 2 === 0 ? '博士' : '凯尔希',
      text: `第 ${i} 楼剧情线索：线索编号_${i}`,
    }));

    const vfs = buildDirectorVfs({
      bundle: expanded.bundle,
      recentFloors,
      currentMesId: 35,
      includeCatalogTsv: false,
      currentFloorMarkdown: 'L001 | 当前楼正文。',
      currentMetaMarkdown: '## CoT\n完整衣着线索',
    });

    // 1. 超过 24 楼仍全部可查（第 0 楼与第 34 楼都在）
    expect(vfs.files['/chat/index']).toContain('0\tuser');
    expect(vfs.files['/chat/index']).toContain('34\tuser');
    const state = createVfsToolExecutionState();
    const read0 = runVfsTool(
      'vfs_read',
      { path: '/chat/floor_0.txt', startLine: 1, lineCount: 10 },
      vfs,
      state,
    );
    expect(read0.ok).toBe(true);
    expect(JSON.stringify(read0)).toContain('线索编号_0');

    // 2. /current/meta.md 正确挂载
    expect(vfs.directories['/current']).toEqual(['/current/floor.md', '/current/meta.md']);
    expect(vfs.files['/current/meta.md']).toContain('完整衣着线索');

    // 3. /catalog/*.tsv 全量挂载且无 aliases(6)/keywords(8)/mood(5) 截断
    expect(vfs.files['/catalog/characters.tsv']).toContain('A5');
    expect(vfs.files['/catalog/backgrounds.tsv']).toContain('蓝光');
    expect(vfs.files['/catalog/bgm.tsv']).toContain('夜间');
    vfs.dispose();

    // 4. Persona > 4000 字不截断
    const longPersona = '自设特征：'.repeat(1200);
    expect(longPersona.length).toBeGreaterThan(5000);
    const fakeWin = {
      SillyTavern: {
        getContext: () => ({
          powerUserSettings: { persona_description: longPersona },
        }),
      },
    } as unknown as Window;
    expect(readStUserPersona(fakeWin)).toBe(longPersona);

    // 5. director.scratchpad 读写统一 600 字
    const note550 = '记'.repeat(550);
    const compiledNote = compileFromAnnotations({
      jsonl: JSON.stringify({ op: 'director.scratchpad', note: note550 }),
      allowedAssets: expanded.bundle.allowedAssets,
    });
    expect(compiledNote.scratchpadNote).toHaveLength(550);

    const prompt = buildDirectorFloorPrompt({
      compactIndex: buildCompactDirectorIndex(expanded.bundle, 'd0'),
      prose: '雨夜寂静。',
      directorScratchpad: note550,
    });
    expect(prompt.user).toContain(note550);
  });
});

describe('Batch 2 任务 3 & 4：扁平协议、编译器解耦与 120 字 Markdown 分页', () => {
  it('扁平 JSONL 无损兼容旧协议，支持省略 op/slice、sourceLines、keepActors/keepBgEffect、stage.patch 换背景、保留剥外层引号、关闭默认 100 字逗号劈拍', () => {
    const expanded = expandRuntimeCatalogPackage(BATCH2_PKG);
    const longSingleBeat =
      '这是故意超过一百二十字的一整拍连续叙述，中间带有逗号，但编译层已经关闭默认的一百字强行逗号劈拍，因此这一整拍必须原封不动地进入单条 text.narrate 指令，由播放器在渲染期按一百二十字安全分页接管，绝不在编译层劈成碎片。';
    expect(longSingleBeat.length).toBeGreaterThan(100);

    const mixedJsonl = [
      // 1. 新扁平 stage.set + sourceLines + 预留字段（零报错）
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        bgm: 'm_sys_tech',
        bgeffect: { name: 'rain' },
        actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1' }],
        cameraZoom: { scale: 1.15, durationMs: 400 },
        cameraEffect: { kind: 'gray', amount: 0.3 },
        bgTween: { x: 20, durationMs: 500 },
        text: longSingleBeat,
        sourceLines: [1, 1],
      }),
      // 2. 省略 op 与 slice（默认 stage.patch）+ speaker 自动剥单对外层引号
      JSON.stringify({
        speaker: '凯尔希',
        text: '“这份监测报告已经核实完毕。”',
        sourceLines: [2, 2],
      }),
      // 3. stage.patch 直接切 background 不清场（保留 slot 1 凯尔希与 rain）
      JSON.stringify({
        background: 'bg_hillside',
        text: '画面转向窗外的山丘北坡。',
        sourceLines: [3, 4],
      }),
      // 4. stage.set 带 keepActors: true + keepBgEffect: true 保留立绘与雨效
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        keepActors: true,
        keepBgEffect: true,
        text: '镜头切回室内，凯尔希仍在原位。',
        sourceLines: ['L005'],
      }),
      // 5. speaker 为 null 或空串时静默视作旁白，不触发 speaker 非法降级
      JSON.stringify({
        speaker: null,
        text: '窗外雨声渐密。',
        sourceLines: [6, 6],
      }),
      JSON.stringify({
        speaker: '',
        text: '远处的信号塔闪过一道微光。',
        sourceLines: [7, 7],
      }),
      // 6. 混入一条旧版 { slice, op, payload } 格式验证 100% 向下兼容
      JSON.stringify({
        slice: 10,
        op: 'stage.patch',
        payload: {
          speaker: '阿米娅',
          text: '“明白！”',
        },
      }),
    ].join('\n');

    const parsed = parseAnnotationJsonl(mixedJsonl);
    expect(parsed.rejected).toEqual([]);
    expect(parsed.accepted).toHaveLength(7);

    const compiled = compileFromAnnotations({
      jsonl: mixedJsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
    });

    expect(compiled.structuralErrors).toEqual([]);
    expect(compiled.warnings).toEqual([]);
    expect(compiled.stats.degraded).toBe(0);
    expect(compiled.coveredLines).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(compiled.script.ops).toContainEqual({ op: 'text.narrate', text: '窗外雨声渐密。' });
    expect(compiled.script.ops).toContainEqual({
      op: 'text.narrate',
      text: '远处的信号塔闪过一道微光。',
    });
    // 未被 100 字逗号劈拍，完整保持单条 text.narrate
    expect(compiled.script.ops).toContainEqual({ op: 'text.narrate', text: longSingleBeat });
    // 保留带 speaker 单对外层引号自动剥离
    expect(compiled.script.ops).toContainEqual({
      op: 'text.say',
      speaker: '凯尔希',
      text: '这份监测报告已经核实完毕。',
    });
    expect(compiled.script.ops).toContainEqual({
      op: 'text.say',
      speaker: '阿米娅',
      text: '明白！',
    });
    // keepActors / keepBgEffect + stage.patch 换背景均未触发 actor.exit 与 bgEffect null
    expect(compiled.script.ops.filter((op) => op.op === 'actor.exit')).toHaveLength(0);
    expect(
      compiled.script.ops.filter((op) => op.op === 'stage.bgEffect' && op.name === null),
    ).toHaveLength(0);
    const endState = stageAt(compiled.script.ops, compiled.script.ops.length - 1);
    expect(endState.actors[1]?.portraitId).toBe('avg_003_kalts_1');
  });

  it('120 字超长分页跨过成对 *斜体* / **粗体** 时绝不撕裂成孤立星号，且官剧默认关闭', () => {
    const longEmphasis = `前导文字。*${'这是一段超过一百二十字的斜体心理独白内容，用来确保分页后第一页与第二页都保留完整的斜体样式而不会留下孤立星号。'.repeat(3)}* 尾声**粗体强调**。`;
    const pages = paginateRichText(longEmphasis, { maxChars: 120, markdownEmphasis: true });
    expect(pages.length).toBeGreaterThanOrEqual(2);
    for (const page of pages) {
      expect(page.text).not.toContain('*');
    }
    expect(pages[0]?.runs.some((r) => r.italic)).toBe(true);
    expect(pages[1]?.runs.some((r) => r.italic)).toBe(true);

    // 官剧默认 markdownEmphasis=false 保持原样零干预
    const dslPages = paginateRichText('官剧*保留原星号*测试', { maxChars: 120 });
    expect(dslPages[0]?.text).toBe('官剧*保留原星号*测试');
  });
});

describe('Batch 2 任务 2 & 4：D0 零静态字典 + 两阶段核心引擎', () => {
  it('D0 索引零静态资产 ID，两阶段核验踢除幻觉 ID、丢弃阶段一历史、跨批复用静态前缀、分阶段思考深度与真实 prompt_tokens 统计', async () => {
    const expanded = expandRuntimeCatalogPackage(BATCH2_PKG);
    const d0Index = buildCompactDirectorIndex(expanded.bundle, 'd0');
    expect(d0Index.stats.characterPacks).toBe(0);
    expect(d0Index.stats.backgrounds).toBe(0);
    expect(d0Index.stats.estimatedTokens.total).toBeLessThan(250);
    expect(d0Index.text).not.toContain('avg_003_kalts_1');
    expect(d0Index.text).not.toContain('bg_rhodesroom');

    // 验证通告单白名单校验
    const sheet = parseAndValidateAssetSheet(
      JSON.stringify({
        scenes: [{ lines: 'L001-L050', background: 'bg_hillside', bgm: 'm_sys_tech' }],
        characters: [
          { name: '凯尔希', portraitId: 'avg_003_kalts_1' },
          { name: '原创主角', portraitId: '无（原创角色，保持无立绘）' },
          { name: '旁观者', portraitId: 'none' },
          { name: 'AMa-10', portraitId: null, note: '前文明机械体状态' },
          { name: '幻觉角色', portraitId: 'avg_fake_999' },
        ],
        backgrounds: ['bg_hillside', 'bg_not_exist'],
        bgms: ['m_sys_tech', 'm_fake_bgm'],
        sfx: ['d_gen_walk_n', 'sfx_fake'],
      }),
      expanded.bundle,
    );
    expect(sheet.parseOk).toBe(true);
    expect(sheet.backgrounds.map((b) => b.id)).toEqual(['bg_hillside']);
    expect(sheet.characters.map((c) => c.portraitId)).toEqual(['avg_003_kalts_1']);
    expect(sheet.sfx.map((s) => s.key)).toEqual(['d_gen_walk_n']);
    expect(sheet.rejectedIds).toHaveLength(4);
    expect(sheet.rejectedIds).toEqual(
      expect.arrayContaining([
        'portrait:avg_fake_999',
        'bg:bg_not_exist',
        'bgm:m_fake_bgm',
        'sfx:sfx_fake',
      ]),
    );
    expect(sheet.noPortraitCharacters?.map((c) => c.name)).toEqual([
      '原创主角',
      '旁观者',
      'AMa-10',
    ]);
    const sheetMd = formatValidatedAssetSheetMarkdown(sheet);
    expect(sheetMd).toContain('bg_hillside');
    expect(sheetMd).toContain('### 无立绘角色');
    expect(sheetMd).toContain('AMa-10 (前文明机械体状态)');

    // 验证批量切分：短楼单批，长楼均衡分批
    const shortPretag = pretagFloorMessage('第一段。\n\n第二段。');
    expect(splitLinesIntoStage2Batches(shortPretag.lines)).toHaveLength(1);

    const longProse = Array.from(
      { length: 65 },
      (_, i) =>
        `第${i + 1}段：荒原北坡的风声呼啸而过，凯尔希站在高处观察远方移动城市的轮廓，手持战术终端记录气象与源石尘浓度变化。`,
    ).join('\n\n');
    const longPretag = pretagFloorMessage(longProse);
    const batches = splitLinesIntoStage2Batches(longPretag.lines);
    expect(batches.length).toBeGreaterThanOrEqual(2);

    // 端到端 Mock 两阶段执行
    const seenBodies: Array<Record<string, unknown>> = [];
    let callNum = 0;
    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenBodies.push(body);
      callNum += 1;
      if (callNum === 1) {
        // Stage 1 Turn 1: 调 search_backgrounds
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 's1_t1',
                      type: 'function',
                      function: {
                        name: 'search_backgrounds',
                        arguments: JSON.stringify({ keywords: ['山丘'] }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 1800, completion_tokens: 90, total_tokens: 1890 },
          }),
          { status: 200 },
        );
      }
      if (callNum === 2) {
        // Stage 1 Turn 2: 输出通告单（含 1 个故意幻觉 ID）
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    scenes: [{ lines: 'L001-L065', background: 'bg_hillside', bgm: 'm_sys_tech' }],
                    characters: [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }],
                    backgrounds: ['bg_hillside', 'bg_hallucinated'],
                    bgms: ['m_sys_tech'],
                    sfx: ['d_gen_walk_n'],
                  }),
                },
              },
            ],
            usage: {
              prompt_tokens: 2100,
              prompt_cache_hit_tokens: 1700,
              completion_tokens: 140,
              total_tokens: 2240,
            },
          }),
          { status: 200 },
        );
      }
      // Stage 2: 共享 [system, user(完整正文), assistant(ack)] 前缀，通过 append_beats + patch_beats + finish_script 完整写稿
      if (callNum === 3) {
        const batch1 = Array.from({ length: 35 }, (_, i) => ({
          ...(i === 0 ? { op: 'stage.set', background: 'bg_hillside', bgm: 'm_sys_tech' } : {}),
          text: `第${i + 1}段风声。`,
          sourceLines: [i + 1, i + 1],
        }));
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 's2_a1',
                      type: 'function',
                      function: {
                        name: 'append_beats',
                        arguments: JSON.stringify({ beats: batch1 }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 1600,
              prompt_cache_hit_tokens: 1400,
              completion_tokens: 260,
              completion_tokens_details: { reasoning_tokens: 40 },
              total_tokens: 1860,
            },
          }),
          { status: 200 },
        );
      }
      if (callNum === 4) {
        const batch2 = Array.from({ length: 30 }, (_, i) => ({
          text: `第${i + 36}段风声。`,
          sourceLines: [i + 36, i + 36],
        }));
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 's2_patch',
                      type: 'function',
                      function: {
                        name: 'patch_beats',
                        arguments: JSON.stringify({
                          startIndex: 2,
                          endIndex: 2,
                          beats: [{ text: '第2段风声（修订版）。', sourceLines: [2, 2] }],
                        }),
                      },
                    },
                    {
                      id: 's2_a2',
                      type: 'function',
                      function: {
                        name: 'append_beats',
                        arguments: JSON.stringify({ beats: batch2 }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 1900,
              prompt_cache_hit_tokens: 1550,
              completion_tokens: 260,
              total_tokens: 2160,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 's2_fin',
                    type: 'function',
                    function: {
                      name: 'finish_script',
                      arguments: JSON.stringify({ scratchpad: '荒原北坡侦察完毕' }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 2050,
            prompt_cache_hit_tokens: 1850,
            completion_tokens: 60,
            total_tokens: 2110,
          },
        }),
        { status: 200 },
      );
    });

    const result = await runDirectorEngine({
      prose: longProse,
      bundle: expanded.bundle,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        indexMode: 'd0',
        reasoningEffort: '',
        twoStageThresholdChars: 0,
      },
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result.mode).toBe('d0');
    expect(result.pipelineMode).toBe('two-stage');
    expect(result.writeMode).toBe('incremental');
    expect(result.partial).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.lineCoverage.ratio).toBe(1);
    expect(result.completedLineRange).toBe('L001..L065');
    expect(result.scratchpadNote).toBe('荒原北坡侦察完毕');
    expect(result.stage1Stats?.rejectedIds).toEqual(['bg:bg_hallucinated']);
    expect(result.usage.maxTurnPromptTokens).toBe(2100);
    // 验证 patch_beats 精准修订已生效
    expect(
      result.script.ops.some(
        (op) =>
          (op.op === 'text.narrate' || op.op === 'text.say') && op.text === '第2段风声（修订版）。',
      ),
    ).toBe(true);

    // 验证全局统一思考深度（默认不传 reasoning_effort，Stage 1 与 Stage 2 一致）
    expect(seenBodies[0]).not.toHaveProperty('reasoning_effort');
    expect(seenBodies[2]).not.toHaveProperty('reasoning_effort');
    expect(seenBodies[3]).not.toHaveProperty('reasoning_effort');

    // 验证同前缀两阶段架构：Stage 1 与 Stage 2 共享逐字节一致的 System + Full Tools + [user(完整正文), assistant(ack)] 前缀，
    // Stage 2 彻底丢弃 Stage 1 探索工具输出，且在 messages[3] 注入过滤后的通告单与全楼写稿任务（绝不切片正文）
    const s1Msgs = seenBodies[0]?.messages as Array<{ role: string; content: string }>;
    const s2T1Msgs = seenBodies[2]?.messages as Array<{ role: string; content: string }>;
    expect(s1Msgs).toHaveLength(4);
    expect(s2T1Msgs).toHaveLength(4);
    expect(s2T1Msgs[0]?.content).toBe(s1Msgs[0]?.content);
    expect(s2T1Msgs[1]?.content).toBe(s1Msgs[1]?.content);
    expect(s2T1Msgs[2]?.content).toBe(s1Msgs[2]?.content);
    expect(s2T1Msgs[3]?.content).toContain('bg_hillside');
    expect(s2T1Msgs[3]?.content).not.toContain('bg_hallucinated');
    expect(seenBodies[2]?.tools).toEqual(seenBodies[0]?.tools);

    // 验证 normalizeExtensionSettings 默认值与可调阈值配置
    expect(normalizeExtensionSettings({}).indexMode).toBe('d0');
    expect(normalizeExtensionSettings({}).reasoningEffort).toBe('');
    expect(normalizeExtensionSettings({}).twoStageThresholdChars).toBe(6000);
    expect(
      normalizeExtensionSettings({ twoStageThresholdChars: 3500 }).twoStageThresholdChars,
    ).toBe(3500);
  });
});
