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
import {
  pretagFloorMessage,
  splitParagraphIntoSafeSegments,
} from '../../src/core/director/block-pretagger';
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
      tiered: buildCompactDirectorIndex(bundle, 'tiered'),
      full: buildCompactDirectorIndex(bundle, 'full'),
    },
    baseUrl: 'embedded://',
    source: 'embedded',
  };
}

describe('Wave 6B-1：锚点安全切分 + ref/refs 编译器回填 + 零命中模糊纠偏', () => {
  it('安全引号切分：行内专名引号不切碎、冒号/长对白拆出独立锚点、失衡引号保底单段绝不吞并下段', () => {
    // 1. 行内专名引号（短且无句中标点无冒号）绝不切碎
    const inlineSegs = splitParagraphIntoSafeSegments(
      '这场“天灾”与“源石”扩散让荒原上的村落一夜之间化为焦土。',
    );
    expect(inlineSegs).toHaveLength(1);
    expect(inlineSegs[0]?.isQuotedDialogue).toBe(false);

    // 2. 冒号引导短对白 + 长对白均拆为独立对白锚点
    const dialogueSegs = splitParagraphIntoSafeSegments(
      '她缓缓抬头说道：“走吧。”随后又压低声音补了一句“千万别回头看那片废墟，他们就在坡后盯着我们。”',
    );
    expect(dialogueSegs.map((s) => s.isQuotedDialogue)).toEqual([false, true, false, true]);
    expect(dialogueSegs[1]?.text).toBe('“走吧。”');
    expect(dialogueSegs[3]?.text).toContain('千万别回头看那片废墟');

    // 3. 失衡引号退化为整段单锚点，且绝不吞并下一段
    const pretag = pretagFloorMessage(
      '第一段有个未闭合的“残缺引号导致失衡\n\n第二段依然独立：“这是一句完整对白。”',
    );
    expect(pretag.outline).toHaveLength(2);
    expect(pretag.anchors[0]?.text).toBe('第一段有个未闭合的“残缺引号导致失衡');
    expect(pretag.anchors[0]?.paragraphIndex).toBe(0);
    expect(pretag.anchors[1]?.paragraphIndex).toBe(1);
    expect(pretag.anchors[2]?.text).toBe('“这是一句完整对白。”');
    expect(pretag.anchors[2]?.isQuotedDialogue).toBe(true);
  });

  it('编译器 ref/refs 同段无缝拼接与跨段换行、自动剥外层引号、超长拆拍、顶层 emotion 报错与 expandedJsonl 物化', () => {
    const catalogs = makeCatalogs();
    const longSentence =
      '这是一段极长的荒原风声与石板路描写，用来验证锚点回填之后依然走超长自动拆拍逻辑，确保视觉小说文本框绝不出现垂直滚动条并且舞台指令仅在首拍触发一次不会重复闪烁。'.repeat(
        2,
      );
    const pretag = pretagFloorMessage(`凯尔希停下脚步：“别急，先看终端读数。”\n\n${longSentence}`);
    expect(pretag.anchors.length).toBeGreaterThanOrEqual(3);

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
      anchors: pretag.anchorMap,
      allowedAssets: catalogs.bundle.allowedAssets,
      emotionMap: catalogs.bundle.emotionMap,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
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
    // S003 超长自动拆成多拍，但 stage.background 只在 slice 1 触发 1 次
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

    // 错字查询「凯尔西」→ 精确 0 命中但返回「凯尔希」作为模糊建议
    const charRes = runTool('search_characters', { query: '凯尔西' }, deps);
    expect(charRes.ok).toBe(true);
    if (charRes.ok) {
      const payload = charRes.result as {
        hits: unknown[];
        searchedScope: string;
        suggestions: Array<{ id: string; name: string }>;
      };
      expect(payload.hits).toEqual([]);
      expect(payload.searchedScope).toContain('characters');
      expect(payload.suggestions.some((s) => s.id === 'avg_003_kalts_1')).toBe(true);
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
  it('四道机械锁：超 60 拍硬拒绝、实时回执与 0 pose 提醒、patch_beats 修正、finish_script 完结门禁与 2 次驳回逃生口', () => {
    const catalogs = makeCatalogs();
    const paras: string[] = [];
    for (let i = 1; i <= 24; i += 1) {
      paras.push(`凯尔希说道：“第 ${i} 句长台词测试，用来核验批量回执和表情演绎密度提醒。”`);
    }
    const rawFloor = `${paras.join('\n\n')}\n\n<options>\n1. 继续追问\n2. 保持沉默\n</options>`;
    const pretag = pretagFloorMessage(rawFloor);
    expect(pretag.anchors.length).toBe(48);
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

    // 锁 #1：单批 61 拍直接 batch_too_large 拒绝且不污染状态
    const tooMany = Array.from({ length: MAX_APPEND_BATCH_BEATS + 1 }, () => ({
      op: 'stage.patch',
      payload: { ref: 'S001' },
    }));
    const rejectLarge = store.appendBeats({ beats: tooMany });
    expect(rejectLarge.ok).toBe(false);
    expect(rejectLarge.error).toBe('batch_too_large');
    expect(store.getBeatCount()).toBe(0);

    // 锁 #2：写入 25 拍含已打标角色对白但 0 pose + 1 个顶层 emotion 错误 → 立即返回精确错误与 actingWarning
    const batch1: Array<{ op: string; payload: Record<string, unknown> }> = [
      {
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '平静' }],
          ref: 'S001',
        },
      },
    ];
    for (let idx = 2; idx <= 44; idx += 2) {
      const refId = `S${String(idx).padStart(3, '0')}`;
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
    expect(r1.batchStats.dialogueBeatsWithTaggedActors).toBeGreaterThanOrEqual(20);
    expect(r1.batchStats.poseChanges).toBe(0);
    expect(r1.actingWarning).toContain('actor.pose 表情切换为 0 次');
    expect(r1.nextUncoveredAnchor).toBe('S003');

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
            ref: 'S004',
          },
        },
      ],
    });
    expect(patchRes.ok).toBe(true);
    expect((patchRes.result as { errors: string[] }).errors).toEqual([]);

    // 锁 #3：覆盖不足且缺 decision → 前 2 次 finish_script 被驳回，第 3 次触发逃生口放行并带告警
    const fin1 = store.finishScript({});
    expect((fin1.result as { accepted: boolean; blockers: string[] }).accepted).toBe(false);
    expect(
      (fin1.result as { blockers: string[] }).blockers.some((b) => b.includes('锚点覆盖率不足')),
    ).toBe(true);
    expect(
      (fin1.result as { blockers: string[] }).blockers.some((b) => b.includes('玩家选项')),
    ).toBe(true);

    const fin2 = store.finishScript({});
    expect((fin2.result as { accepted: boolean }).accepted).toBe(false);
    expect(store.isFinished()).toBe(false);

    const fin3 = store.finishScript({ scratchpad: '测试记事板' });
    expect((fin3.result as { accepted: boolean; forcedWithWarnings?: boolean }).accepted).toBe(
      true,
    );
    expect((fin3.result as { forcedWithWarnings?: boolean }).forcedWithWarnings).toBe(true);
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

    // 1. 增量模式端到端测试（browser-director）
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
                      id: 'c1',
                      type: 'function',
                      function: {
                        name: 'vfs_read',
                        arguments: JSON.stringify({
                          path: '/current/floor.md',
                          startLine: 1,
                          lineCount: 60,
                        }),
                      },
                    },
                    {
                      id: 'c2',
                      type: 'function',
                      function: {
                        name: 'append_beats',
                        arguments: JSON.stringify({
                          beats: Array.from({ length: 45 }, (_, i) => ({
                            op: i === 0 ? 'stage.set' : 'stage.patch',
                            payload: {
                              ...(i === 0 ? { background: 'bg_rhodesroom' } : {}),
                              ref: `S${String(i + 1).padStart(3, '0')}`,
                            },
                          })),
                        }),
                      },
                    },
                    {
                      id: 'c3',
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
            usage: { prompt_tokens: 2000, completion_tokens: 300, total_tokens: 2300 },
          }),
          { status: 200 },
        );
      }
      throw new Error('finish_script 已完结，不应继续请求第 2 轮');
    });

    const incResult = await runBrowserDirectorFloor({
      prose: longProse,
      catalogs,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        reasoningEffort: 'low',
        indexMode: 'tiered',
        maxAgentTurns: 15,
      },
      fetchImpl: mockIncFetch as unknown as typeof fetch,
    });

    expect(incResult.writeMode).toBe('incremental');
    expect(incResult.modelTurns).toBe(1);
    expect(incResult.batchSizes).toEqual([45]);
    expect(incResult.anchorCoverage.ratio).toBe(1);
    expect(incResult.scratchpadNote).toBe('甲板雨夜结束');
    expect(incResult.jsonl).not.toContain('"ref"');
    expect(incBodies[0]).not.toHaveProperty('temperature');
    expect(incBodies[0]?.reasoning_effort).toBe('low');
    const firstTools = (incBodies[0]?.tools ?? []) as Array<{ function: { name: string } }>;
    expect(firstTools.map((t) => t.function.name)).toContain('append_beats');

    // 2. 快速通道质量门禁：漏掉 <options> 触发 1 次定向自修并补齐 flow.decision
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
                  content: JSON.stringify({
                    slice: 1,
                    op: 'stage.set',
                    payload: { background: 'bg_rhodesroom', ref: 'S001' },
                  }),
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
                    slice: 1,
                    op: 'stage.set',
                    payload: { background: 'bg_rhodesroom', ref: 'S001' },
                  }),
                  JSON.stringify({
                    slice: 2,
                    op: 'stage.patch',
                    payload: { decision: { options: ['立即出发', '再等十分钟'] } },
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
    expect(fastBodies[0]).toHaveProperty('temperature');
    expect(fastBodies[0]).not.toHaveProperty('reasoning_effort');
    expect(fastBodies[1]?.tool_choice).toBe('none');
    expect(fastBodies[1]?.tools).toEqual(fastBodies[0]?.tools);

    // 确认 evaluateFastPathQuality 独立判定逻辑
    const pretag = pretagFloorMessage(shortWithChoice);
    const badCompiled = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: { background: 'bg_rhodesroom', ref: 'S001' },
      }),
      anchors: pretag.anchorMap,
      allowedAssets: catalogs.bundle.allowedAssets,
    });
    const q = evaluateFastPathQuality({ pretag, compileResult: badCompiled });
    expect(q.passed).toBe(false);
    expect(q.repairPrompt).toContain('decision');
  });
});

describe('Wave 6B-1：三级 {{user}} 立绘护栏 + ST Persona 只读挂载', () => {
  it('三级优先级：自定义立绘放行 > 博士身份仅放行官方博士白名单 > 原创主角拦截一切立绘（含博士包）', () => {
    const catalogs = makeCatalogs();
    expect(OFFICIAL_DOCTOR_PORTRAIT_IDS.has('avg_npc_048')).toBe(true);
    expect(isDoctorPlayerIdentity(['博士'])).toBe(true);
    expect(isDoctorPlayerIdentity(['Doctor'])).toBe(true);
    expect(isDoctorPlayerIdentity(['艾瑟恩'])).toBe(false);

    // Tier 1：用户显式指定自定义立绘 → 严格放行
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

    // Tier 2：未指定自定义立绘 + 玩家是博士 → 放行 avg_npc_048（含直接写 "博士" 解析），拦截无关角色伪装
    const tier2 = compileFromAnnotations({
      jsonl: [
        JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_rhodesroom',
            actors: [{ action: 'enter', slot: 1, portraitId: '博士' }],
            speaker: '博士',
            text: '开始作战部署。',
          },
        }),
        JSON.stringify({
          slice: 2,
          op: 'stage.patch',
          payload: {
            actors: [{ action: 'enter', slot: 0, portraitId: '{{user}}' }],
            speaker: '博士',
            text: '这句不能借 {{user}} 占位。',
          },
        }),
      ].join('\n'),
      allowedAssets: catalogs.bundle.allowedAssets,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
      playerNames: ['{{user}}', '博士'],
    });
    expect(
      tier2.script.ops.some((op) => op.op === 'actor.enter' && op.portraitId === 'avg_npc_048'),
    ).toBe(true);
    expect(tier2.playerPortraitBlockedCount).toBe(1);

    // Tier 3：原创主角（艾瑟恩）未绑定自定义立绘 → 拦截 avg_npc_048 与 艾瑟恩，完整保留对白
    const tier3 = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_npc_048' }],
          speaker: '艾瑟恩',
          text: '我不是博士，只是路过维多利亚的旅人。',
        },
      }),
      allowedAssets: catalogs.bundle.allowedAssets,
      resolvePortrait: catalogs.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: catalogs.bundle.matchSpeakerToPortrait,
      playerNames: ['{{user}}', '艾瑟恩'],
    });
    expect(tier3.playerPortraitBlockedCount).toBe(1);
    expect(tier3.script.ops.some((op) => op.op === 'actor.enter')).toBe(false);
    expect(tier3.script.ops).toContainEqual({
      op: 'text.say',
      speaker: '艾瑟恩',
      text: '我不是博士，只是路过维多利亚的旅人。',
    });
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
