import { describe, expect, it, vi } from 'vitest';
import {
  type LoadedRuntimeCatalogs,
  runBrowserDirectorFloor,
} from '../../src/adapters/browser-director';
import {
  DEFAULT_ARK_EXTENSION_SETTINGS,
  normalizeExtensionSettings,
  readStUserPersona,
} from '../../src/adapters/st-host';
import {
  compileFromAnnotations,
  isDoctorPlayerIdentity,
  OFFICIAL_DOCTOR_PORTRAIT_IDS,
} from '../../src/core/compile/from-annotations';
import { pretagFloorMessage } from '../../src/core/director/block-pretagger';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  getDirectorToolsForMode,
} from '../../src/core/director/compact-index';
import {
  createDraftBeatStore,
  evaluateFastPathQuality,
  INCREMENTAL_PROSE_THRESHOLD_CHARS,
  MAX_APPEND_BATCH_BEATS,
  selectDirectorWriteMode,
  shouldOmitTemperature,
} from '../../src/core/director/draft-store';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import { runTool } from '../../src/core/director/tools';
import {
  buildDirectorVfs,
  createVfsToolExecutionState,
  runVfsTool,
} from '../../src/core/director/vfs-tools';

const SAMPLE_PKG: RuntimeCatalogPackage = {
  schemaVersion: 1,
  version: '0.1.0-test',
  layoutScaleK: 0.72,
  onlineRules: {
    portraitTemplate: 'https://cdn.test/{pack}/{name}.png',
    backgroundTemplate: 'https://cdn.test/bg/{id}.png',
    bgmTemplate: 'https://cdn.test/bgm/{resource}.mp3',
    sfxTemplate: 'https://cdn.test/sfx/{resource}.mp3',
  },
  characters: [
    {
      id: 'avg_003_kalts_1',
      entityId: 'char_003_kalts',
      name: '凯尔希',
      role: 'story_default',
      state: '常规',
      freq: 200,
    },
    {
      id: 'char_007_closre_1',
      entityId: 'char_007_closre',
      name: '可露希尔',
      role: 'story_default',
      state: '常规',
      freq: 120,
    },
    {
      id: 'avg_npc_048',
      entityId: 'npc_doctor',
      name: '博士',
      aliases: ['Doctor'],
      role: 'story_default',
      state: '常规',
      freq: 190,
    },
  ],
  portraits: {
    avg_003_kalts_1: { b: '1$1', ob: 'avg_003_kalts_1', g: 'bbox-k', sp: [{ n: '1$1', wb: true }] },
    char_007_closre_1: {
      b: '1$1',
      ob: 'char_007_closre_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
    avg_npc_048: { b: '1$1', ob: 'avg_npc_048', g: 'bbox-k', sp: [{ n: '1$1', wb: true }] },
  },
  backgrounds: [
    { id: 'bg_rhodesroom', grp: 'avg_bkg_rhodes', freq: 300 },
    { id: 'bg_vic_street_n', grp: 'avg_bkg_vic', freq: 120 },
  ],
  bgms: [
    { k: 'm_dia_rhodes', dn: '罗德岛日常', freq: 100 },
    { k: 'm_bat_vic', dn: '维多利亚激战', freq: 80 },
  ],
};

function makeCatalogs(): LoadedRuntimeCatalogs {
  const expanded = expandRuntimeCatalogPackage(SAMPLE_PKG);
  const emotionMap = {
    ...expanded.bundle.emotionMap,
    avg_003_kalts_1: { 平静: '1$1', 严肃: '2$1', 担忧: '3$1', 微笑: '4$1' },
  };
  const bundle = { ...expanded.bundle, emotionMap };
  return {
    ...expanded,
    bundle,
    compactIndexes: {
      d0: buildCompactDirectorIndex(bundle, 'd0'),
      tiered: buildCompactDirectorIndex(bundle, 'tiered'),
      full: buildCompactDirectorIndex(bundle, 'full'),
    },
    baseUrl: 'embedded://',
    source: 'embedded',
  };
}

describe('Wave 6B-1 / Batch 2：纯自然段行号 L001.. + 编译器兼容性 + 零命中模糊纠偏', () => {
  it('纯自然段行号：不切碎行内引号与对白、完整保留每段原文并生成 /current/meta.md', () => {
    const pretag = pretagFloorMessage(
      '<think>思考：雨夜舰桥，凯尔希穿着白大褂。</think>\n\n第一段包含“天灾”与对话：“走吧。”\n\n第二段依然独立：“这是一句完整对白。”',
    );
    expect(pretag.lines).toHaveLength(2);
    expect(pretag.lines[0]?.id).toBe('L001');
    expect(pretag.lines[0]?.text).toBe('第一段包含“天灾”与对话：“走吧。”');
    expect(pretag.lines[1]?.id).toBe('L002');
    expect(pretag.lines[1]?.text).toBe('第二段依然独立：“这是一句完整对白。”');
    expect(pretag.formattedCurrentFloorVfs).toContain('L001 | 第一段包含“天灾”与对话：“走吧。”');
    expect(pretag.hasMetaVfs).toBe(true);
    expect(pretag.formattedCurrentMetaVfs).toContain('雨夜舰桥，凯尔希穿着白大褂');
  });

  it('编译器 ref/refs 向下兼容回填、自动剥外层引号、显式 maxBeatChars 拆拍、顶层 emotion 报错与 expandedJsonl 物化', () => {
    const catalogs = makeCatalogs();
    const longSentence =
      '这是一段极长的荒原风声与石板路描写，用来验证显式 maxBeatChars 拆拍逻辑，确保视觉小说文本框绝不出现垂直滚动条并且舞台指令仅在首拍触发一次不会重复闪烁。'.repeat(
        2,
      );
    const legacyAnchors = {
      S001: { text: '凯尔希停下脚步：', paragraphIndex: 0 },
      S002: { text: '“别急，先看终端读数。”', paragraphIndex: 0 },
      S003: { text: longSentence, paragraphIndex: 1 },
    };

    const jsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '平静' }],
          ref: 'S001',
        },
      }),
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: {
          speaker: '凯尔希',
          ref: 'S002',
          emotion: '严肃', // 刻意测试顶层误写 emotion 报错
        },
      }),
      JSON.stringify({
        slice: 3,
        op: 'stage.patch',
        payload: {
          refs: ['S001', 'S002'],
        },
      }),
      JSON.stringify({
        slice: 4,
        op: 'stage.patch',
        payload: {
          ref: 'S003',
        },
      }),
      JSON.stringify({
        slice: 5,
        op: 'stage.patch',
        payload: {
          ref: 'S999',
        },
      }),
    ].join('\n');

    const compiled = compileFromAnnotations({
      jsonl,
      anchors: legacyAnchors,
      allowedAssets: catalogs.bundle.allowedAssets,
      emotionMap: catalogs.bundle.emotionMap,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
      maxBeatChars: 100,
    });

    // S002 带 speaker 自动剥离外层双引号
    expect(compiled.script.ops).toContainEqual({
      op: 'text.say',
      speaker: '凯尔希',
      text: '别急，先看终端读数。',
    });
    // 同段 refs:['S001','S002'] 无缝拼接
    expect(compiled.script.ops).toContainEqual({
      op: 'text.narrate',
      text: '凯尔希停下脚步：“别急，先看终端读数。”',
    });
    // S003 显式 maxBeatChars=100 拆成多拍，但 stage.background 只在 slice 1 触发 1 次
    const narrateOps = compiled.script.ops.filter((op) => op.op === 'text.narrate');
    expect(narrateOps.length).toBeGreaterThanOrEqual(4);
    expect(compiled.script.ops.filter((op) => op.op === 'stage.background')).toHaveLength(1);
    // 顶层 emotion 与未知锚点 S999 均命中 structuralErrors
    expect(compiled.structuralErrors.some((e) => e.includes('顶层禁止写 "emotion"'))).toBe(true);
    expect(compiled.structuralErrors.some((e) => e.includes('未知锚点引用 "S999"'))).toBe(true);
    expect(compiled.referencedAnchors).toEqual(['S001', 'S002', 'S003']);

    // expandedJsonl 已将全部有效 ref/refs 物化为 text，离线不传 anchors 也能完全复现相同演出正文
    expect(compiled.expandedJsonl).not.toContain('"S001"');
    expect(compiled.expandedJsonl).not.toContain('"S002"');
    expect(compiled.expandedJsonl).toContain('"text":"凯尔希停下脚步："');
    const recompiled = compileFromAnnotations({
      jsonl: compiled.expandedJsonl,
      allowedAssets: catalogs.bundle.allowedAssets,
      emotionMap: catalogs.bundle.emotionMap,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
    });
    expect(recompiled.script.ops.filter((op) => op.op === 'text.say')).toEqual(
      compiled.script.ops.filter((op) => op.op === 'text.say'),
    );
  });

  it('零命中模糊纠偏：runTool 与 vfs_grep 零命中时返回 searchedScope 与最相近 suggestions', () => {
    const catalogs = makeCatalogs();
    const deps = { index: catalogs.bundle.index, context: { history: [], memory: [] } };

    // 错字查询「凯尔西」→ 精确 0 命中但返回「凯尔希」作为紧凑模糊建议
    const charRes = runTool('search_characters', { query: '凯尔西' }, deps);
    expect(charRes.ok).toBe(true);
    if (charRes.ok) {
      const payload = charRes.result as {
        hits: unknown[];
        searchedScope: string;
        suggestions: string[];
      };
      expect(payload.hits).toEqual([]);
      expect(payload.searchedScope).toContain('characters');
      expect(payload.suggestions.some((s) => s.includes('avg_003_kalts_1'))).toBe(true);
    }

    // 原创角色 / 前文明机械体代号查询 0 命中：不返回风马牛不相及的具名干员诱导顶包，并在 hint 明确禁止顶包
    const ocRes = runTool('search_characters', { query: '阮薇薇' }, deps);
    expect(ocRes.ok).toBe(true);
    if (ocRes.ok) {
      const payload = ocRes.result as {
        hits: unknown[];
        suggestions: string[];
        hint: string;
      };
      expect(payload.hits).toEqual([]);
      expect(payload.suggestions).toEqual([]);
      expect(payload.hint).toContain('严禁借用无关具名干员立绘顶包');
    }
    const mechRes = runTool('search_characters', { query: 'Ama-10' }, deps);
    expect(mechRes.ok).toBe(true);
    if (mechRes.ok) {
      const payload = mechRes.result as {
        hits: unknown[];
        suggestions: string[];
        hint: string;
      };
      expect(payload.hits).toEqual([]);
      expect(payload.suggestions).toEqual([]);
      expect(payload.hint).toContain('保持无立绘纯对白');
    }

    // 空过滤条件保持向后兼容返回 []
    const emptyBg = runTool('search_backgrounds', {}, deps);
    expect(emptyBg).toEqual({ ok: true, result: [] });

    // BGM 零命中返回可用情绪列表与相近候选
    const bgmRes = runTool('search_bgm', { mood: '悲壮史诗' }, deps);
    expect(bgmRes.ok).toBe(true);
    if (bgmRes.ok) {
      const payload = bgmRes.result as {
        hits: unknown[];
        availableMoods: string[];
      };
      expect(payload.hits).toEqual([]);
      expect(payload.availableMoods).toContain('战斗');
    }

    // vfs_grep 零命中返回 suggestions 与 searchedScope
    const vfs = buildDirectorVfs({ bundle: catalogs.bundle, includeCatalogTsv: true });
    const vfsState = createVfsToolExecutionState();
    const grepRes = runVfsTool(
      'vfs_grep',
      { path: '/catalog/characters.tsv', pattern: '凯尔西' },
      vfs,
      vfsState,
    );
    expect(grepRes.ok).toBe(true);
    if (grepRes.ok) {
      const payload = grepRes.result as {
        matches: unknown[];
        searchedScope?: string;
        suggestions?: Array<{ text: string }>;
      };
      expect(payload.matches).toEqual([]);
      expect(payload.searchedScope).toContain('/catalog/characters.tsv');
      expect(payload.suggestions?.some((s) => s.text.includes('凯尔希'))).toBe(true);
    }
    vfs.dispose();
  });
});

describe('Wave 6B-1：共享 DraftBeatStore 四道机械锁 + 双通道分流 + DeepSeek V4.1 对齐', () => {
  it('增量 DraftBeatStore：单批上限 120、非法 op 显式报错、无 actingWarning 说教、finish_script 仅对 0 拍阻断而覆盖/选项降级为 warnings', () => {
    const catalogs = makeCatalogs();
    const paras: string[] = [];
    for (let i = 1; i <= 24; i += 1) {
      paras.push(`凯尔希说道：“第 ${i} 句长台词测试，用来核验批量回执和增量写稿闭环。”`);
    }
    const rawFloor = `${paras.join('\n\n')}\n\n<options>\n1. 继续追问\n2. 保持沉默\n</options>`;
    const pretag = pretagFloorMessage(rawFloor);
    expect(pretag.anchors.length).toBe(24);
    expect(pretag.detectedChoices).toHaveLength(2);

    const store = createDraftBeatStore({
      pretag,
      compileBase: {
        allowedAssets: catalogs.bundle.allowedAssets,
        emotionMap: catalogs.bundle.emotionMap,
        resolvePortrait: catalogs.bundle.resolvePortraitRef,
        matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
        silentMissingEmotionMap: true,
      },
      isFirstFloor: true,
    });

    // 0 拍调用 finish_script 仍硬阻断
    const emptyFin = store.finishScript({});
    expect((emptyFin.result as { accepted: boolean; blockers: string[] }).accepted).toBe(false);
    expect(
      (emptyFin.result as { blockers: string[] }).blockers.some((b) => b.includes('尚未写入')),
    ).toBe(true);

    // 单批 121 拍（超过 MAX_APPEND_BATCH_BEATS=120）拒绝且不污染状态
    expect(MAX_APPEND_BATCH_BEATS).toBe(120);
    const tooMany = Array.from({ length: MAX_APPEND_BATCH_BEATS + 1 }, () => ({
      op: 'stage.patch',
      payload: { ref: 'L001' },
    }));
    const rejectLarge = store.appendBeats({ beats: tooMany });
    expect(rejectLarge.ok).toBe(false);
    expect(rejectLarge.error).toBe('batch_too_large');
    expect(store.getBeatCount()).toBe(0);

    // 非法 op 显式报错，不再静默篡改为 stage.patch
    const badOpRes = store.appendBeats({
      beats: [{ op: 'stage.teleport', payload: { text: '测试' } }],
    });
    expect(badOpRes.ok).toBe(false);
    expect(badOpRes.error).toContain('op 非法');

    // 写入 12 拍含已打标角色对白但 0 pose + 1 个顶层 emotion 错误 → 返回精确错误且不再输出 actingWarning
    const batch1: Array<{ op: string; payload: Record<string, unknown> }> = [
      {
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '平静' }],
          ref: 'L001',
        },
      },
    ];
    for (let idx = 2; idx <= 22; idx += 2) {
      const refId = `L${String(idx).padStart(3, '0')}`;
      batch1.push({
        op: 'stage.patch',
        payload: {
          speaker: '凯尔希',
          ref: refId,
          ...(idx === 4 ? { emotion: '严肃' } : {}), // slice 3 刻意放顶层 emotion
        },
      });
    }
    const receipt1 = store.appendBeats({ beats: batch1 });
    expect(receipt1.ok).toBe(true);
    const r1 = receipt1.result as {
      totalBeats: number;
      errors: string[];
      actingWarning?: string;
      nextUncoveredAnchor: string | null;
      batchStats: { dialogueBeatsWithTaggedActors: number; poseChanges: number };
    };
    expect(r1.totalBeats).toBe(batch1.length);
    expect(r1.errors.some((e) => e.includes('slice 3') && e.includes('顶层禁止写 "emotion"'))).toBe(
      true,
    );
    expect(r1.actingWarning).toBeUndefined();
    expect(r1.nextUncoveredAnchor).toBe('L003');

    // patch_beats 原地修正 slice 3（把 emotion 放进 actors pose）
    const patchRes = store.patchBeats({
      startIndex: 3,
      endIndex: 3,
      beats: [
        {
          op: 'stage.patch',
          payload: {
            actors: [{ action: 'pose', slot: 1, emotion: '严肃' }],
            speaker: '凯尔希',
            ref: 'L004',
          },
        },
      ],
    });
    expect(patchRes.ok).toBe(true);
    expect((patchRes.result as { errors: string[] }).errors).toEqual([]);

    // 覆盖不足且缺 decision → 降级为结构化 warnings 并直接接受放行（不再反复驳回）
    const fin = store.finishScript({ scratchpad: '测试记事板' });
    const finPayload = fin.result as { accepted: boolean; warnings?: string[] };
    expect(finPayload.accepted).toBe(true);
    expect(finPayload.warnings?.some((w) => w.includes('锚点覆盖率提示'))).toBe(true);
    expect(finPayload.warnings?.some((w) => w.includes('玩家选项'))).toBe(true);
    expect(store.isFinished()).toBe(true);
    expect(store.finalize().finishWarnings.length).toBeGreaterThan(0);
  });

  it('双通道分流阈值、DeepSeek V4.1 温度省略策略与 browser-director 增量闭环 / 快速通道质量门禁', async () => {
    expect(selectDirectorWriteMode(2800, 15, 20)).toBe('fast');
    expect(selectDirectorWriteMode(INCREMENTAL_PROSE_THRESHOLD_CHARS + 50, 15, 40)).toBe(
      'incremental',
    );
    expect(selectDirectorWriteMode(INCREMENTAL_PROSE_THRESHOLD_CHARS + 50, 1, 40)).toBe('fast');

    // DeepSeek V4.1 思考模型或显式 reasoningEffort 时自动省略 temperature
    expect(shouldOmitTemperature('deepseek-flash', '')).toBe(true);
    expect(shouldOmitTemperature('deepseek-v4-pro', '')).toBe(true);
    expect(shouldOmitTemperature('deepseek-reasoner', '')).toBe(true);
    expect(shouldOmitTemperature('gpt-4o', 'low')).toBe(true);
    expect(shouldOmitTemperature('gpt-4o', '')).toBe(false);

    // 1. 两阶段 D0 长楼分批端到端测试（browser-director -> director-engine）
    const catalogs = makeCatalogs();
    const longProse = Array.from(
      { length: 45 },
      (_, i) =>
        `第${i + 1}段：罗德岛甲板雨声淅沥，凯尔希凝视着远处的风暴云层，低声分析着接下来的战术部署与撤离航线，甲板照明灯在雨幕中投下细长的冷白光影，无线电里断断续续传来前哨侦察小队的实时气象回传。`,
    ).join('\n\n');
    expect(longProse.length).toBeGreaterThan(INCREMENTAL_PROSE_THRESHOLD_CHARS);

    const incBodies: Array<Record<string, unknown>> = [];
    let incTurn = 0;
    const mockIncFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      incBodies.push(body);
      incTurn += 1;
      if (incTurn === 1) {
        // Stage 1 输出《本楼素材通告单》JSON
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    scenes: [
                      {
                        lines: 'L001-L045',
                        locationTitle: '罗德岛甲板',
                        background: 'bg_rhodesroom',
                      },
                    ],
                    characters: [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }],
                    backgrounds: [{ id: 'bg_rhodesroom', use: '甲板' }],
                    bgms: [],
                    sfx: [],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 2000, completion_tokens: 120, total_tokens: 2120 },
          }),
          { status: 200 },
        );
      }
      // Stage 2: Agent 主动使用 append_beats 分两批写入 + finish_script 定稿
      if (incTurn === 2) {
        const b1 = Array.from({ length: 25 }, (_, i) => ({
          ...(i === 0 ? { op: 'stage.set', background: 'bg_rhodesroom' } : {}),
          text: `第${i + 1}段正文演出。`,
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
                      id: 'w6_a1',
                      type: 'function',
                      function: { name: 'append_beats', arguments: JSON.stringify({ beats: b1 }) },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 1500,
              prompt_cache_hit_tokens: 1200,
              completion_tokens: 300,
              total_tokens: 1800,
            },
          }),
          { status: 200 },
        );
      }
      if (incTurn === 3) {
        const b2 = Array.from({ length: 20 }, (_, i) => ({
          text: `第${i + 26}段正文演出。`,
          sourceLines: [i + 26, i + 26],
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
                      id: 'w6_a2',
                      type: 'function',
                      function: { name: 'append_beats', arguments: JSON.stringify({ beats: b2 }) },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 1700,
              prompt_cache_hit_tokens: 1500,
              completion_tokens: 260,
              total_tokens: 1960,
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
                    id: 'w6_fin',
                    type: 'function',
                    function: {
                      name: 'finish_script',
                      arguments: JSON.stringify({ scratchpad: '甲板雨夜结束' }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 1850,
            prompt_cache_hit_tokens: 1700,
            completion_tokens: 60,
            total_tokens: 1910,
          },
        }),
        { status: 200 },
      );
    });

    const incResult = await runBrowserDirectorFloor({
      prose: longProse,
      catalogs,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        reasoningEffort: '',
        indexMode: 'd0',
        twoStageThresholdChars: 0,
        maxAgentTurns: 15,
      },
      fetchImpl: mockIncFetch as unknown as typeof fetch,
    });

    expect(incResult.pipelineMode).toBe('two-stage');
    expect(incResult.writeMode).toBe('incremental');
    expect(incResult.stage2Batches.length).toBeGreaterThanOrEqual(2);
    expect(incResult.lineCoverage.ratio).toBe(1);
    expect(incResult.scratchpadNote).toBe('甲板雨夜结束');
    expect(incBodies[0]).not.toHaveProperty('temperature');
    expect(incBodies[0]).not.toHaveProperty('reasoning_effort');
    expect(incBodies[1]).not.toHaveProperty('reasoning_effort');

    // 2. 单阶段模式仅在完全解析失败（0 条有效 op）时触发 1 次自修
    const shortWithChoice = '凯尔希合上档案。\n\n<options>\n1. 立即出发\n2. 再等十分钟\n</options>';
    let fastTurn = 0;
    const fastBodies: Array<Record<string, unknown>> = [];
    const mockFastFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      fastBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      fastTurn += 1;
      if (fastTurn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: '这里不小心忘了输出 JSONL 而是普通解释文字。',
                },
              },
            ],
            usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: [
                  JSON.stringify({
                    op: 'stage.set',
                    background: 'bg_rhodesroom',
                    text: '凯尔希合上档案。',
                    sourceLines: [1, 1],
                  }),
                  JSON.stringify({
                    decision: { options: ['立即出发', '再等十分钟'] },
                  }),
                ].join('\n'),
              },
            },
          ],
          usage: { prompt_tokens: 600, completion_tokens: 60, total_tokens: 660 },
        }),
        { status: 200 },
      );
    });

    const fastRes = await runBrowserDirectorFloor({
      prose: shortWithChoice,
      catalogs,
      pipelineMode: 'single',
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'gpt-4o',
        reasoningEffort: '',
        indexMode: 'tiered',
        maxAgentTurns: 6,
      },
      fetchImpl: mockFastFetch as unknown as typeof fetch,
    });

    expect(fastRes.writeMode).toBe('fast');
    expect(fastRes.repaired).toBe(true);
    expect(fastRes.modelTurns).toBe(2);
    expect(fastRes.script.ops.some((op) => op.op === 'flow.decision')).toBe(true);
    expect(fastBodies[0]).not.toHaveProperty('temperature');
    expect(fastBodies[0]).not.toHaveProperty('reasoning_effort');
    expect(fastBodies[1]?.tool_choice).toBe('none');
    expect(fastBodies[1]?.tools).toEqual(fastBodies[0]?.tools);

    // 确认 evaluateFastPathQuality：有有效 op 时 passed=true（只上报 issues），仅 0 op 时 passed=false
    const pretag = pretagFloorMessage(shortWithChoice);
    const validWithoutDecision = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: { background: 'bg_rhodesroom', ref: 'L001' },
      }),
      anchors: pretag.anchorMap,
      allowedAssets: catalogs.bundle.allowedAssets,
    });
    const qValid = evaluateFastPathQuality({ pretag, compileResult: validWithoutDecision });
    expect(qValid.passed).toBe(true);
    expect(qValid.issues.some((i) => i.includes('decision'))).toBe(true);

    const emptyCompiled = compileFromAnnotations({
      jsonl: '不是合法JSON',
      anchors: pretag.anchorMap,
      allowedAssets: catalogs.bundle.allowedAssets,
    });
    const qEmpty = evaluateFastPathQuality({ pretag, compileResult: emptyCompiled });
    expect(qEmpty.passed).toBe(false);
  });
});

describe('Wave 6B-1：玩家立绘解耦（不按人名硬拦截，仅执行显式自定义/本聊锁定）+ ST Persona 只读挂载', () => {
  it('移除按 {{user}}/playerNames 硬拦截：自定义立绘、博士与客串干员均正常放行，仅显式 characterLocks 生效', () => {
    const catalogs = makeCatalogs();
    expect(OFFICIAL_DOCTOR_PORTRAIT_IDS.has('avg_npc_048')).toBe(true);
    expect(isDoctorPlayerIdentity(['博士'])).toBe(true);
    expect(isDoctorPlayerIdentity(['Doctor'])).toBe(true);
    expect(isDoctorPlayerIdentity(['艾瑟恩'])).toBe(false);

    // 1. 显式自定义立绘与博士立绘正常放行
    const tier1 = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'char_007_closre_1' }],
          speaker: '艾瑟恩',
          text: '这是我绑定的专属自设立绘。',
        },
      }),
      allowedAssets: catalogs.bundle.allowedAssets,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
      playerNames: ['艾瑟恩'],
      userCustomPortraitId: 'char_007_closre_1',
    });
    expect(tier1.playerPortraitBlockedCount).toBe(0);
    expect(
      tier1.script.ops.some(
        (op) => op.op === 'actor.enter' && op.portraitId === 'char_007_closre_1',
      ),
    ).toBe(true);

    // 2. 不再因人名与 playerNames 碰撞而误杀角色立绘（如玩家扮演博士或重名客串角色）
    const guestAllowed = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_npc_048' }],
          speaker: '艾瑟恩',
          text: '顺应剧情客串出场，不应被编译器硬拦截。',
        },
      }),
      allowedAssets: catalogs.bundle.allowedAssets,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
      playerNames: ['{{user}}', '艾瑟恩'],
    });
    expect(guestAllowed.playerPortraitBlockedCount).toBe(0);
    expect(guestAllowed.structuralErrors).toEqual([]);
    expect(
      guestAllowed.script.ops.some(
        (op) => op.op === 'actor.enter' && op.portraitId === 'avg_npc_048',
      ),
    ).toBe(true);

    // 3. 只有用户显式配置的 characterLocks（mode: 'none'）才拦截入场
    const lockedNone = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_npc_048' }],
          speaker: '艾瑟恩',
          text: '用户手动锁定无立绘。',
        },
      }),
      allowedAssets: catalogs.bundle.allowedAssets,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
      characterLocks: { 博士: { mode: 'none' } },
    });
    expect(lockedNone.script.ops.some((op) => op.op === 'actor.enter')).toBe(false);
  });

  it('ST Persona 只读提取与零干扰挂载：非空挂载 /user/persona.md 与 1 行提示，留空完全静默', () => {
    // 从 ctx.powerUserSettings.persona_description 安全读取
    const fakeWinWithCtx = {
      SillyTavern: {
        getContext: () => ({
          powerUserSettings: { persona_description: '艾瑟恩，来自维多利亚的流浪雇佣兵。' },
        }),
      },
    } as unknown as Window;
    expect(readStUserPersona(fakeWinWithCtx)).toBe('艾瑟恩，来自维多利亚的流浪雇佣兵。');

    // 回退 window.power_user.persona_description
    const fakeWinFallback = {
      power_user: { persona_description: '测试回退自设。' },
    } as unknown as Window;
    expect(readStUserPersona(fakeWinFallback)).toBe('测试回退自设。');

    // 缺失或异常时返回空字符串
    const brokenWin = {
      SillyTavern: {
        getContext: () => {
          throw new Error('blocked');
        },
      },
    } as unknown as Window;
    expect(readStUserPersona(brokenWin)).toBe('');

    const catalogs = makeCatalogs();
    // 1. Persona 非空：挂载 /user/persona.md + User Prompt 含 1 行提示
    const vfsWithPersona = buildDirectorVfs({
      bundle: catalogs.bundle,
      userPersona: '艾瑟恩：银发青年，普通人类。',
    });
    expect(vfsWithPersona.files['/user/persona.md']).toBe('艾瑟恩：银发青年，普通人类。');
    expect(vfsWithPersona.directories['/']).toContain('/user');
    vfsWithPersona.dispose();

    const promptWithPersona = buildDirectorFloorPrompt({
      compactIndex: catalogs.compactIndexes.tiered,
      prose: '雨夜寂静。',
      hasUserPersona: true,
    });
    expect(promptWithPersona.user).toContain('/user/persona.md');
    expect(promptWithPersona.user).toContain('仅供参考');

    // 2. Persona 为空：完全不挂载 /user，User Prompt 零占位文本
    const vfsEmpty = buildDirectorVfs({ bundle: catalogs.bundle, userPersona: '   ' });
    expect(vfsEmpty.files['/user/persona.md']).toBeUndefined();
    expect(vfsEmpty.directories['/']).not.toContain('/user');
    vfsEmpty.dispose();

    const promptEmpty = buildDirectorFloorPrompt({
      compactIndex: catalogs.compactIndexes.tiered,
      prose: '雨夜寂静。',
      hasUserPersona: false,
    });
    expect(promptEmpty.user).not.toContain('/user/persona.md');
    expect(promptEmpty.user).not.toContain('人格面具');

    // 3. normalizeExtensionSettings 规范化 reasoningEffort
    expect(normalizeExtensionSettings({}).reasoningEffort).toBe('');
    expect(normalizeExtensionSettings({ reasoningEffort: 'LOW' }).reasoningEffort).toBe('low');
    expect(normalizeExtensionSettings({ reasoningEffort: 'invalid' }).reasoningEffort).toBe('');

    // 4. getDirectorToolsForMode 仅在 incremental 通道追加三写稿工具
    expect(
      getDirectorToolsForMode('tiered', { writeMode: 'fast' }).map((t) => t.function.name),
    ).not.toContain('append_beats');
    expect(
      getDirectorToolsForMode('tiered', { writeMode: 'incremental' }).map((t) => t.function.name),
    ).toEqual(expect.arrayContaining(['append_beats', 'patch_beats', 'finish_script']));
  });
});
