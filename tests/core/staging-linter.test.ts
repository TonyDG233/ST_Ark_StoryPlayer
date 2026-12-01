import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ARK_EXTENSION_SETTINGS,
  normalizeExtensionSettings,
} from '../../src/adapters/st-host';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import type { ProseLine } from '../../src/core/director/block-pretagger';
import type { DirectorCatalogBundle } from '../../src/core/director/catalog-adapter';
import {
  type DirectorBatchCompiledEvent,
  runDirectorEngine,
} from '../../src/core/director/director-engine';
import {
  hasUnclosedItalicAsterisk,
  isStrictlyBetterRevision,
  lintDirectorBatch,
} from '../../src/core/director/staging-linter';

const TEST_ALLOWED_ASSETS = {
  backgrounds: ['bg_rhodesroom', 'bg_street_night'],
  portraits: ['char_002_amiya_1', 'char_010_chen_1', 'avg_npc_001'],
  bgms: ['m_sys_title', 'm_bat_fight'],
  sfx: ['d_gen_transmissionget', 'd_gen_transmission', 'd_avg_inspiration', 'fightgeneral'],
};

const TEST_EMOTION_MAP = {
  char_002_amiya_1: { 平静: '1', 微笑: '2', 严肃: '3', 惊讶: '4' },
  char_010_chen_1: { 平静: '1', 严肃: '2', 生气: '3' },
  avg_npc_001: { 平静: '1' },
};

function compileSample(jsonl: string) {
  return compileFromAnnotations({
    jsonl,
    allowedAssets: TEST_ALLOWED_ASSETS,
    emotionMap: TEST_EMOTION_MAP,
    silentMissingEmotionMap: true,
    maxBeatChars: 0,
  });
}

function createMinimalBundle(): DirectorCatalogBundle {
  const entities = [
    {
      entityId: 'amiya',
      name: '阿米娅',
      aliases: ['阿米娅'],
      defaultPackId: 'char_002_amiya_1',
      packs: [
        {
          packId: 'char_002_amiya_1',
          stateLabel: '默认',
          emotions: ['平静', '微笑', '严肃', '惊讶'],
        },
      ],
    },
    {
      entityId: 'chen',
      name: '陈',
      aliases: ['陈'],
      defaultPackId: 'char_010_chen_1',
      packs: [
        {
          packId: 'char_010_chen_1',
          stateLabel: '默认',
          emotions: ['平静', '严肃', '生气'],
        },
      ],
    },
  ];
  return {
    entities,
    characters: entities,
    genericNpcs: [],
    backgrounds: [
      {
        id: 'bg_rhodesroom',
        label: '罗德岛舰桥',
        keywords: ['罗德岛', '舰桥'],
        setting: '室内',
      },
    ],
    bgms: [
      {
        key: 'm_sys_title',
        titleZh: '生命流',
        mood: ['平静'],
        scenes: ['日常'],
        keywords: ['平静'],
      },
    ],
    sfx: [
      {
        key: 'd_gen_transmissionget',
        nameZh: '通讯接通',
        category: 'tech',
        intensity: 'normal',
        duration: 'once',
        keywords: ['通讯'],
        frequency: 858,
      },
      {
        key: 'd_gen_transmission',
        nameZh: '通讯挂断',
        category: 'tech',
        intensity: 'normal',
        duration: 'once',
        keywords: ['通讯'],
        frequency: 640,
      },
      {
        key: 'fightgeneral',
        nameZh: '重击',
        category: 'combat',
        intensity: 'intense',
        duration: 'once',
        keywords: ['重击'],
        frequency: 855,
      },
    ],
    allowedAssets: TEST_ALLOWED_ASSETS,
    emotionMap: TEST_EMOTION_MAP,
    packMeta: {
      char_002_amiya_1: { entityId: 'amiya', name: '阿米娅', stateLabel: '默认' },
      char_010_chen_1: { entityId: 'chen', name: '陈', stateLabel: '默认' },
      avg_npc_001: { entityId: 'npc_guard', name: '警察', stateLabel: '默认' },
    },
    resolvePortraitRef: (raw: string) => {
      if (raw === '阿米娅' || raw === 'char_002_amiya_1') return 'char_002_amiya_1';
      if (raw === '陈' || raw === 'char_010_chen_1') return 'char_010_chen_1';
      if (raw === '警察' || raw === 'avg_npc_001') return 'avg_npc_001';
      return null;
    },
    matchSpeakerToPortrait: (speaker: string, portraitId: string) =>
      (speaker === '阿米娅' && portraitId === 'char_002_amiya_1') ||
      (speaker === '陈' && portraitId === 'char_010_chen_1'),
    isGenericNpcPortrait: (id: string) => id === 'avg_npc_001',
    index: {
      characters: [],
      genericNpcs: [],
      backgrounds: [],
      bgms: [],
      sfx: [],
    },
    stats: {
      characters: 2,
      genericNpcs: 0,
      backgrounds: 1,
      bgms: 1,
      sfx: 3,
      portraitPacks: 3,
    },
  } as unknown as DirectorCatalogBundle;
}

function makeChatResponse(content: string) {
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content },
        },
      ],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_cache_hit_tokens: 900,
        prompt_cache_miss_tokens: 100,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Phase 3-A: staging-linter 独立审查模块与默认关闭实验开关', () => {
  it('ST 扩展设置默认关闭 experimentalStagingLint 且支持显式开启', () => {
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.experimentalStagingLint).toBe(false);
    expect(normalizeExtensionSettings({}).experimentalStagingLint).toBe(false);
    expect(
      normalizeExtensionSettings({ experimentalStagingLint: true }).experimentalStagingLint,
    ).toBe(true);
  });

  it('hasUnclosedItalicAsterisk 正确区分孤立斜体星号与成对粗体/斜体/转义星号', () => {
    expect(hasUnclosedItalicAsterisk('普通文本无星号')).toBe(false);
    expect(hasUnclosedItalicAsterisk('她轻声说*别回头*，随后离开。')).toBe(false);
    expect(hasUnclosedItalicAsterisk('**粗体强调**与***粗斜体***都已闭合。')).toBe(false);
    expect(hasUnclosedItalicAsterisk('转义 \\* 不算未闭合斜体。')).toBe(false);
    expect(hasUnclosedItalicAsterisk('*被跨拍撕裂的斜体前半句')).toBe(true);
    expect(hasUnclosedItalicAsterisk('被跨拍撕裂的后半句*')).toBe(true);
    expect(hasUnclosedItalicAsterisk('**粗体闭合**但这里多了一个*孤立星号')).toBe(true);
  });

  it('Error 规则（E1/E2/E3）在默认关闭实验开关时也始终触发返工', () => {
    // E1: 空输出
    const emptyCompiled = compileSample('这不是 JSONL');
    const emptyReport = lintDirectorBatch({
      compiled: emptyCompiled,
      enableExperimentalWarnings: false,
    });
    expect(emptyReport.errors.some((e) => e.code === 'E1_EMPTY_OUTPUT')).toBe(true);
    expect(emptyReport.shouldRevise).toBe(true);
    expect(emptyReport.reviseReason).toBe('error');

    // E2: 部分行 JSONL 语法非法被拒绝
    const partialBad = compileSample(
      [
        JSON.stringify({ op: 'stage.set', background: 'bg_rhodesroom', text: '正常开场。' }),
        '{ bad json line',
      ].join('\n'),
    );
    const badReport = lintDirectorBatch({
      compiled: partialBad,
      enableExperimentalWarnings: false,
    });
    expect(badReport.errors.some((e) => e.code === 'E2_JSONL_PARSE_REJECTED')).toBe(true);
    expect(badReport.shouldRevise).toBe(true);
    expect(badReport.feedbackPrompt).toContain('[ERROR:E2_JSONL_PARSE_REJECTED]');

    // E3: 结构性错误（如顶层误写 emotion）
    const structBad = compileSample(
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        emotion: '微笑',
        text: '测试顶层错误字段。',
      }),
    );
    const structReport = lintDirectorBatch({
      compiled: structBad,
      enableExperimentalWarnings: false,
    });
    expect(structReport.errors.some((e) => e.code === 'E3_STRUCTURAL_ERRORS')).toBe(true);
    expect(structReport.shouldRevise).toBe(true);
  });

  it('零误报空间叙事红线：允许原版双人 1+2 贴近、0+1 靠左、单人 0/2 靠边让路，绝不发 Warning', () => {
    const asymmetricJsonl = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_street_night',
        actors: [
          { action: 'enter', slot: 1, portraitId: 'avg_npc_001' },
          { action: 'enter', slot: 2, portraitId: 'avg_npc_001' },
        ],
        speaker: '警察',
        text: '带着东西回去等通知吧。',
      }),
      JSON.stringify({
        actors: [{ action: 'enter', slot: 0, portraitId: 'char_002_amiya_1', emotion: '严肃' }],
        speaker: '阿米娅',
        text: '我先站到一旁让开通道。',
      }),
      JSON.stringify({
        actors: [
          { action: 'exit', slot: 1 },
          { action: 'exit', slot: 2 },
        ],
        speaker: '阿米娅',
        text: '他们走了。',
      }),
    ].join('\n');

    const report = lintDirectorBatch({
      compiled: compileSample(asymmetricJsonl),
      enableExperimentalWarnings: true,
    });
    expect(report.errors).toHaveLength(0);
    expect(report.warnings).toHaveLength(0);
    expect(report.shouldRevise).toBe(false);
    expect(report.score).toBe(0);
  });

  it('W1: 精确拦截未闭合的 monologue.dim_open / camera.rumble_start / state.mind_shock，放行合法闭合与 env.tint', () => {
    // 1) 未关闭独白暗幕就切回角色说话 -> 命中 W1
    const unclosedDim = compileSample(
      [
        JSON.stringify({
          op: 'stage.set',
          background: 'bg_rhodesroom',
          preset: 'monologue.dim_open',
          text: '内心的独白在黑暗中回荡。',
        }),
        JSON.stringify({
          actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
          speaker: '阿米娅',
          text: '博士，您听见了吗？',
        }),
      ].join('\n'),
    );
    const dimWarnOff = lintDirectorBatch({
      compiled: unclosedDim,
      enableExperimentalWarnings: false,
    });
    expect(dimWarnOff.warnings.some((w) => w.code === 'W1_UNCLOSED_PERSISTENT_STATE')).toBe(true);
    expect(dimWarnOff.shouldRevise).toBe(false); // 默认关闭不触发返工！

    const dimWarnOn = lintDirectorBatch({
      compiled: unclosedDim,
      enableExperimentalWarnings: true,
    });
    expect(dimWarnOn.shouldRevise).toBe(true);
    expect(dimWarnOn.reviseReason).toBe('warning');

    // 2) 正确调用 monologue.dim_close 闭合 -> 0 warnings
    const closedDim = compileSample(
      [
        JSON.stringify({
          op: 'stage.set',
          background: 'bg_rhodesroom',
          preset: 'monologue.dim_open',
          text: '内心的独白在黑暗中回荡。',
        }),
        JSON.stringify({
          preset: 'monologue.dim_close',
          actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
          speaker: '阿米娅',
          text: '博士，您听见了吗？',
        }),
      ].join('\n'),
    );
    const closedReport = lintDirectorBatch({
      compiled: closedDim,
      enableExperimentalWarnings: true,
    });
    expect(closedReport.warnings).toHaveLength(0);

    // 3) 持续地震与精神冲击至末批未关闭 -> 命中 W1；温和环境染色 env.tint 放行
    const unclosedRumbleAndShock = compileSample(
      [
        JSON.stringify({
          op: 'stage.set',
          background: 'bg_street_night',
          presets: ['camera.rumble_start', { name: 'state.mind_shock', mode: 'inverse' }],
          text: '大地剧烈撕裂！',
        }),
      ].join('\n'),
    );
    const rsReport = lintDirectorBatch({
      compiled: unclosedRumbleAndShock,
      isFinalBatch: true,
      enableExperimentalWarnings: true,
    });
    expect(rsReport.warnings.filter((w) => w.code === 'W1_UNCLOSED_PERSISTENT_STATE').length).toBe(
      2,
    );

    const mildTintOnly = compileSample(
      [
        JSON.stringify({
          op: 'stage.set',
          background: 'bg_street_night',
          preset: { name: 'env.tint', tone: 'cold_blue', level: 'subtle' },
          actors: [{ action: 'enter', slot: 1, portraitId: 'char_010_chen_1' }],
          speaker: '陈',
          text: '雨夜的冷色调笼罩整条街。',
        }),
      ].join('\n'),
    );
    expect(
      lintDirectorBatch({
        compiled: mildTintOnly,
        isFinalBatch: true,
        enableExperimentalWarnings: true,
      }).warnings,
    ).toHaveLength(0);
  });

  it('W2: 连续 14 拍对白无表情/动作/镜效/音效触发舞台僵死告警；穿插换表情即消除', () => {
    const lines: string[] = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        actors: [
          { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1', emotion: '平静' },
          { action: 'enter', slot: 2, portraitId: 'char_010_chen_1', emotion: '平静' },
        ],
        speaker: '阿米娅',
        text: '开场。',
      }),
    ];
    for (let i = 1; i <= 14; i += 1) {
      lines.push(
        JSON.stringify({
          speaker: i % 2 === 0 ? '阿米娅' : '陈',
          text: `第 ${i} 句毫无变化的木桩台词。`,
        }),
      );
    }
    const frozenReport = lintDirectorBatch({
      compiled: compileSample(lines.join('\n')),
      enableExperimentalWarnings: true,
    });
    expect(frozenReport.warnings.some((w) => w.code === 'W2_FROZEN_STAGE')).toBe(true);

    // 在第 7 拍穿插一次换表情 -> 最长连续静止仅为 7 拍，不告警
    lines[7] = JSON.stringify({
      actors: [{ action: 'pose', slot: 2, portraitId: 'char_010_chen_1', emotion: '严肃' }],
      speaker: '陈',
      text: '第 7 句换上严肃神情。',
    });
    const livelyReport = lintDirectorBatch({
      compiled: compileSample(lines.join('\n')),
      enableExperimentalWarnings: true,
    });
    expect(livelyReport.warnings.some((w) => w.code === 'W2_FROZEN_STAGE')).toBe(false);
  });

  it('W3/W4/W5: 分别检测漏行（跳过分隔符）、无效预设/预设立绘、未闭合斜体星号', () => {
    const expectedLines: ProseLine[] = [
      { lineNumber: 1, id: 'L001', text: '第一段正文', blockId: 'b1', charCount: 5 },
      { lineNumber: 2, id: 'L002', text: '---', blockId: 'b1', charCount: 3 },
      { lineNumber: 3, id: 'L003', text: '第三段被漏掉的正文', blockId: 'b1', charCount: 9 },
    ];
    const jsonl = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        preset: [
          'nonexistent.magic_preset',
          { name: 'comm.call_open', portraitId: 'fake_char_999' },
        ],
        sourceLines: [1],
        text: '*这段斜体没有闭合',
      }),
    ].join('\n');

    const report = lintDirectorBatch({
      compiled: compileSample(jsonl),
      expectedLines,
      enableExperimentalWarnings: true,
    });
    const codes = new Set(report.warnings.map((w) => w.code));
    expect(codes.has('W3_MISSING_SOURCE_LINES')).toBe(true);
    expect(codes.has('W4_DROPPED_PRESET_OR_ASSET')).toBe(true);
    expect(codes.has('W5_UNCLOSED_ITALIC_ASTERISK')).toBe(true);
    expect(report.feedbackPrompt).toContain('L003');
    expect(report.feedbackPrompt).not.toContain('L002'); // 分隔符不计漏行
  });

  it('isStrictlyBetterRevision 严格单调防退化护栏：阻断退化/等分/新增 Error/丢行覆盖', () => {
    const draft = compileSample(
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        sourceLines: [1, 2],
        text: '*未闭合斜体',
      }),
    );
    const fixed = compileSample(
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        sourceLines: [1, 2],
        text: '*已闭合斜体*',
      }),
    );
    const droppedCoverage = compileSample(
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        sourceLines: [1],
        text: '*已闭合斜体*',
      }),
    );
    const introducedError = compileSample(
      [
        JSON.stringify({
          op: 'stage.set',
          background: 'bg_rhodesroom',
          sourceLines: [1, 2],
          text: '*已闭合斜体*',
        }),
        '{ broken json',
      ].join('\n'),
    );

    const beforeRep = lintDirectorBatch({ compiled: draft, enableExperimentalWarnings: true });
    const fixedRep = lintDirectorBatch({ compiled: fixed, enableExperimentalWarnings: true });
    const dropRep = lintDirectorBatch({
      compiled: droppedCoverage,
      enableExperimentalWarnings: true,
    });
    const errRep = lintDirectorBatch({
      compiled: introducedError,
      enableExperimentalWarnings: true,
    });

    expect(isStrictlyBetterRevision(beforeRep, fixedRep, draft, fixed)).toBe(true);
    expect(isStrictlyBetterRevision(beforeRep, beforeRep, draft, draft)).toBe(false);
    expect(isStrictlyBetterRevision(beforeRep, dropRep, draft, droppedCoverage)).toBe(false);
    expect(isStrictlyBetterRevision(beforeRep, errRep, draft, introducedError)).toBe(false);
  });

  it('runDirectorEngine 流式前门禁：默认关闭时跳过 Warning 返工；开启时先返工再流式播报，且支持退化回退', async () => {
    const bundle = createMinimalBundle();
    const prose = '阿米娅低声自语着。\n\n“博士，您听见了吗？”';
    const stage1Sheet = JSON.stringify({
      scenes: [{ lines: 'L001..L002', background: 'bg_rhodesroom' }],
      backgrounds: ['bg_rhodesroom'],
      characters: [{ name: '阿米娅', portraitId: 'char_002_amiya_1' }],
    });
    const draftWithDimLeak = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        preset: 'monologue.dim_open',
        sourceLines: [1],
        text: '阿米娅低声自语着。',
      }),
      JSON.stringify({
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
        speaker: '阿米娅',
        sourceLines: [2],
        text: '博士，您听见了吗？',
      }),
    ].join('\n');
    const fixedWithoutLeak = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        preset: 'monologue.dim_open',
        sourceLines: [1],
        text: '阿米娅低声自语着。',
      }),
      JSON.stringify({
        preset: 'monologue.dim_close',
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
        speaker: '阿米娅',
        sourceLines: [2],
        text: '博士，您听见了吗？',
      }),
    ].join('\n');

    // 场景 A：默认 experimentalStagingLint=false -> 不触发 Warning 返工，仅 2 次请求（Stage 1 + Stage 2）
    let callsOff = 0;
    const streamedOff: DirectorBatchCompiledEvent[] = [];
    const resOff = await runDirectorEngine({
      prose,
      bundle,
      settings: {
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'd0',
        maxAgentTurns: 10,
        maxContextTokens: 64_000,
        maxOutputTokens: 0,
        reasoningEffort: '',
        enablePrtsWikiSearch: false,
        pipelineMode: 'two-stage',
      },
      fetchImpl: async () => {
        callsOff += 1;
        return makeChatResponse(callsOff === 1 ? stage1Sheet : draftWithDimLeak);
      },
      onBatchCompiled: (ev) => {
        streamedOff.push(ev);
      },
    });
    expect(callsOff).toBe(2);
    expect(resOff.lintRevisions).toBe(0);
    expect(resOff.lintIssues?.some((i) => i.code === 'W1_UNCLOSED_PERSISTENT_STATE')).toBe(true);
    expect(streamedOff).toHaveLength(1);

    // 场景 B：开启 experimentalStagingLint=true -> 拦截初稿并触发 1 轮 KV-Cache 返工，采用修好稿后再推送流式
    let callsOn = 0;
    const seenBodies: Array<Record<string, unknown>> = [];
    const streamedOn: DirectorBatchCompiledEvent[] = [];
    const resOn = await runDirectorEngine({
      prose,
      bundle,
      settings: {
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'd0',
        maxAgentTurns: 10,
        maxContextTokens: 64_000,
        maxOutputTokens: 0,
        reasoningEffort: '',
        experimentalStagingLint: true,
        enablePrtsWikiSearch: false,
        pipelineMode: 'two-stage',
      },
      fetchImpl: async (_url, init) => {
        callsOn += 1;
        seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        if (callsOn === 1) return makeChatResponse(stage1Sheet);
        if (callsOn === 2) return makeChatResponse(draftWithDimLeak);
        return makeChatResponse(fixedWithoutLeak);
      },
      onBatchCompiled: (ev) => {
        streamedOn.push(ev);
      },
    });
    expect(callsOn).toBe(3);
    expect(resOn.lintRevisions).toBe(1);
    expect(resOn.stage2Batches[0]?.lintRevised).toBe(true);
    expect(resOn.stage2Batches[0]?.lintAdopted).toBe(true);
    expect(resOn.trace.some((t) => t.kind === 'staging_lint_revision' && t.ok === true)).toBe(true);
    // 确认流式事件只发 1 次且推的是修好后的 ops（包含 screen.blocker a=0 闭合指令）
    expect(streamedOn).toHaveLength(1);
    expect(streamedOn[0]?.newOps.some((op) => op.op === 'screen.blocker' && op.a === 0)).toBe(true);
    // 确认第 3 次返工调用完整保留了第 2 次的系统前缀以命中 KV Cache
    const msg2 = (seenBodies[1]?.messages ?? []) as Array<{ role: string; content: string }>;
    const msg3 = (seenBodies[2]?.messages ?? []) as Array<{ role: string; content: string }>;
    expect(msg3[0]?.content).toBe(msg2[0]?.content);
    expect(msg3[1]?.content).toBe(msg2[1]?.content);
    expect(msg3[msg3.length - 1]?.content).toContain('[WARNING:W1_UNCLOSED_PERSISTENT_STATE]');

    // 场景 C：开启 experimentalStagingLint=true 但返工输出退化（空/无效）-> 严格防退化回退保留初稿并照常流式
    let callsFallback = 0;
    const streamedFallback: DirectorBatchCompiledEvent[] = [];
    const resFallback = await runDirectorEngine({
      prose,
      bundle,
      settings: {
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'd0',
        maxAgentTurns: 10,
        maxContextTokens: 64_000,
        maxOutputTokens: 0,
        reasoningEffort: '',
        experimentalStagingLint: true,
        enablePrtsWikiSearch: false,
        pipelineMode: 'two-stage',
      },
      fetchImpl: async () => {
        callsFallback += 1;
        if (callsFallback === 1) return makeChatResponse(stage1Sheet);
        if (callsFallback === 2) return makeChatResponse(draftWithDimLeak);
        return makeChatResponse('完全无法解析的乱码输出');
      },
      onBatchCompiled: (ev) => {
        streamedFallback.push(ev);
      },
    });
    expect(callsFallback).toBe(3);
    expect(resFallback.stage2Batches[0]?.lintRevised).toBe(true);
    expect(resFallback.stage2Batches[0]?.lintAdopted).toBe(false);
    expect(resFallback.stats.accepted).toBe(2);
    expect(streamedFallback).toHaveLength(1);
    expect(streamedFallback[0]?.acceptedLines).toBe(2);
  });

  it('runDirectorEngine Error 级格式自修：即使关闭实验开关，遇到 JSONL 语法拒绝行也触发 1 轮 format_repair 并采用修复稿', async () => {
    const bundle = createMinimalBundle();
    const prose = '第一句。\n\n第二句。';
    const stage1Sheet = JSON.stringify({
      scenes: [{ lines: 'L001..L002', background: 'bg_rhodesroom' }],
      backgrounds: ['bg_rhodesroom'],
    });
    const brokenDraft = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        sourceLines: [1],
        text: '第一句。',
      }),
      '{ malformed jsonl line',
    ].join('\n');
    const fixedDraft = [
      JSON.stringify({
        op: 'stage.set',
        background: 'bg_rhodesroom',
        sourceLines: [1],
        text: '第一句。',
      }),
      JSON.stringify({
        sourceLines: [2],
        text: '第二句。',
      }),
    ].join('\n');

    let calls = 0;
    const res = await runDirectorEngine({
      prose,
      bundle,
      settings: {
        apiBase: 'http://127.0.0.1:9999/v1',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'd0',
        maxAgentTurns: 10,
        maxContextTokens: 64_000,
        maxOutputTokens: 0,
        reasoningEffort: '',
        experimentalStagingLint: false,
        enablePrtsWikiSearch: false,
        pipelineMode: 'two-stage',
      },
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return makeChatResponse(stage1Sheet);
        if (calls === 2) return makeChatResponse(brokenDraft);
        return makeChatResponse(fixedDraft);
      },
    });

    expect(calls).toBe(3);
    expect(res.repaired).toBe(true);
    expect(res.lintRevisions).toBe(1);
    expect(res.stats.accepted).toBe(2);
    expect(res.stats.rejected).toBe(0);
    expect(res.stage2Batches[0]?.lintAdopted).toBe(true);
    expect(res.trace.some((t) => t.kind === 'format_repair' && t.ok === true)).toBe(true);
  });
});
