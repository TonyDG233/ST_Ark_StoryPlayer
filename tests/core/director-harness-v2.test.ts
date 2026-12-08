import { describe, expect, it, vi } from 'vitest';
import {
  type LoadedRuntimeCatalogs,
  runBrowserDirectorFloor,
} from '../../src/adapters/browser-director';
import { createCatalogAssetResolver } from '../../src/adapters/catalog-asset-resolver';
import {
  clearPrtsWikiMemoryCache,
  derivePrtsSearchHints,
  searchPrtsWiki,
} from '../../src/adapters/prts-wiki-search';
import { DEFAULT_ARK_EXTENSION_SETTINGS } from '../../src/adapters/st-host';
import { isMobilePortraitViewport } from '../../src/app/mount';
import {
  compileFromAnnotations,
  DIRECTOR_THREE_ACTOR_SPREAD_X,
  stripMatchingOuterQuotes,
} from '../../src/core/compile/from-annotations';
import {
  FaceEmotionsFileSchema,
  GENERIC_NPC_RACES,
  GENERIC_NPC_TERRA_RACES,
  tryParseGenericNpcSemanticsFile,
} from '../../src/core/data/catalogs';
import { pretagFloorMessage } from '../../src/core/director/block-pretagger';
import { buildDirectorCatalogBundle } from '../../src/core/director/catalog-adapter';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  clampMaxAgentTurns,
  clampMaxContextTokens,
  clampMaxOutputTokens,
  DEFAULT_MAX_AGENT_TURNS,
  DEFAULT_MAX_CONTEXT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DIRECTOR_OPENAI_TOOLS,
  getDirectorToolsForMode,
} from '../../src/core/director/compact-index';
import { DEFAULT_DIRECTOR_PROMPTS } from '../../src/core/director/default-prompts';
import {
  formatValidatedAssetSheetMarkdown,
  parseAndValidateAssetSheet,
} from '../../src/core/director/director-engine';
import {
  COMPACT_EFFECTOR_PLAYBOOK,
  FULL_EFFECTOR_PLAYBOOK_MD,
} from '../../src/core/director/effector-playbook';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import {
  normalizeGenericNpcRace,
  runTool,
  searchBackgrounds,
  searchCharacters,
  searchGenericNpcs,
} from '../../src/core/director/tools';
import {
  buildDirectorVfs,
  createVfsToolExecutionState,
  runVfsTool,
} from '../../src/core/director/vfs-tools';
import { stageAt } from '../../src/core/stage/stage-at';
import { splitOverflowBeatText } from '../../src/core/text/beat-splitter';
import { computeActorBox, SLOT_POS } from '../../src/ui/stage-layout';

const TEST_PKG: RuntimeCatalogPackage = {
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
      id: 'char_007_closre_1',
      entityId: 'char_4228_closur',
      name: '可露希尔',
      role: 'story_default',
      state: '常规',
      groups: ['白大褂装', '工程背心'],
      freq: 300,
    },
    {
      id: 'avg_007_closre_1',
      entityId: 'char_4228_closur',
      name: '可露希尔',
      role: 'early_npc',
      state: '常规',
      dupOf: 'char_007_closre_1',
      freq: 50,
    },
    {
      id: 'avg_003_kalts_1',
      entityId: 'char_003_kalts',
      name: '凯尔希',
      role: 'story_default',
      state: '常规',
      freq: 420,
    },
  ],
  portraits: {
    char_007_closre_1: {
      b: '1$1',
      ob: 'char_007_closre_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
    avg_007_closre_1: {
      b: '1$1',
      ob: 'avg_007_closre_1',
      g: 'bbox-k',
      sp: [{ n: '1$1', wb: true }],
    },
    avg_003_kalts_1: { b: '1$1', ob: 'avg_003_kalts_1', g: 'bbox-k', sp: [{ n: '1$1', wb: true }] },
  },
  backgrounds: [
    { id: 'bg_rhodesroom', grp: 'avg_bkg_rhodes', freq: 200 },
    { id: 'bg_vic_street_n', grp: 'avg_bkg_vic', freq: 120 },
  ],
  bgms: [{ k: 'm_dia_rhodes', dn: '罗德岛日常', freq: 100 }],
};

describe('Batch 2：长文防滚动条确定性裁切器（beat-splitter）与编译联动', () => {
  it('短句原样返回；超长叙述按句读安全拆分且完整闭合/重开富文本标签不撕裂', () => {
    expect(splitOverflowBeatText('简短对白。', 100)).toEqual(['简短对白。']);

    const longRich =
      '<color=#ffcf28>深夜的罗德岛舰桥只剩下战术终端的冷光，窗外细雨顺着装甲舷窗静静滑落，远方乌云低垂。' +
      '凯尔希站在全息沙盘前，目光停留在维多利亚边境那道不断闪烁的红色警戒线上，神情沉静而严峻。' +
      '“监测站的回传数据已经复核完毕，异常源石读数比昨夜抬升了三成，我们必须马上做出决断。”</color>';
    const chunks = splitOverflowBeatText(longRich, 70);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      const visible = chunk.replace(/<[^>]+>/gu, '');
      expect(visible.length).toBeLessThanOrEqual(70);
      expect(chunk.startsWith('<color=#ffcf28>')).toBe(true);
      expect(chunk.endsWith('</color>')).toBe(true);
    }
    const rejoined = chunks.map((c) => c.replace(/<[^>]+>/gu, '')).join('');
    expect(rejoined).toBe(longRich.replace(/<[^>]+>/gu, ''));
  });

  it('compileFromAnnotations 自动拆分超长 text 并保留 speaker、支持 decision/bgeffect 与 director.scratchpad', () => {
    const longSpeech = `${'罗德岛舰桥的战术监测阵列正在全功率运转，请立刻复核外围航道信号。'.repeat(4)}`;
    const jsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          bgeffect: { name: 'rain' },
          effect: { name: 'glitch', durationMs: 200 },
          curtain: { alpha: 0.35 },
          speaker: '凯尔希',
          text: longSpeech,
        },
      }),
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: {
          decision: { options: ['立刻出发', '暂缓观察'] },
        },
      }),
      JSON.stringify({
        slice: 3,
        op: 'director.scratchpad',
        payload: { note: '【场景时间】罗德岛舰桥雨夜 【在场】凯尔希' },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: {
        backgrounds: ['bg_rhodesroom'],
        portraits: ['avg_003_kalts_1'],
        bgms: ['m_dia_rhodes'],
      },
      maxBeatChars: 80,
    });

    const sayOps = res.script.ops.filter((op) => op.op === 'text.say');
    expect(sayOps.length).toBeGreaterThanOrEqual(2);
    for (const op of sayOps) {
      if (op.op === 'text.say') {
        expect(op.speaker).toBe('凯尔希');
        expect(op.text.length).toBeLessThanOrEqual(80);
      }
    }
    expect(res.script.ops.some((op) => op.op === 'stage.bgEffect' && op.name === 'avg_rain')).toBe(
      true,
    );
    expect(res.script.ops.some((op) => op.op === 'flow.decision' && op.options.length === 2)).toBe(
      true,
    );
    expect(res.scratchpadNote).toContain('罗德岛舰桥雨夜');
  });

  it('stripMatchingOuterQuotes 仅剥离首尾匹配成对引号，严禁误剥“台词A”动作描写“台词B”及旁白引号', () => {
    expect(stripMatchingOuterQuotes('“博士，准备好了。”')).toBe('博士，准备好了。');
    expect(stripMatchingOuterQuotes('"博士，准备好了。"')).toBe('博士，准备好了。');
    expect(stripMatchingOuterQuotes('「确认收到。」')).toBe('确认收到。');
    // 中间提前闭合：绝不误剥！
    expect(stripMatchingOuterQuotes('“台词A”动作描写“台词B”')).toBe('“台词A”动作描写“台词B”');
    expect(stripMatchingOuterQuotes('"Part A" action "Part B"')).toBe('"Part A" action "Part B"');
    // 嵌套引号：外层首尾匹配且内部平衡，正确仅剥最外层
    expect(stripMatchingOuterQuotes('“他说过‘不要回头’。”')).toBe('他说过‘不要回头’。');

    const jsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: { speaker: '阿米娅', text: '“博士，前线信号恢复了。”' },
      }),
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: { speaker: '阿米娅', text: '“台词A”动作描写“台词B”' },
      }),
      JSON.stringify({
        slice: 3,
        op: 'stage.patch',
        payload: { text: '“旁白中的引用语”' },
      }),
    ].join('\n');
    const compiled = compileFromAnnotations({
      jsonl,
      allowedAssets: { backgrounds: [], portraits: [], bgms: [] },
    });
    expect(compiled.script.ops).toEqual([
      { op: 'text.say', speaker: '阿米娅', text: '博士，前线信号恢复了。' },
      { op: 'text.say', speaker: '阿米娅', text: '“台词A”动作描写“台词B”' },
      { op: 'text.narrate', text: '“旁白中的引用语”' },
    ]);
  });
});

describe('Batch 2：两段式非破坏区块预标（不强制 <content>）与选项/MVU 线索提取', () => {
  it('不限定 <content>：裸文本、自定义标签、思考链、状态栏与玩家选项均准确分类而不误杀正文', () => {
    const raw = [
      '<think>内部思考链，不应朗读。</think>',
      '<style>.card{color:red}</style>',
      '<my_custom_story>窗外下着细雨。阿米娅看向屏幕：“博士，信号恢复了。”</my_custom_story>',
      '<StatusPlaceHolderImpl/>',
      '<current_event>地点：罗德岛指挥舱\n时间：深夜</current_event>',
      '<options>\n1. 立刻查看频谱\n2. 先通知凯尔希\n</options>',
    ].join('\n\n');

    const res = pretagFloorMessage(raw, {
      display_data: { present: ['阿米娅', '博士'] },
    });
    expect(res.formattedForDirector).not.toContain('.card{color:red}');
    expect(res.blocks.some((b) => b.hint === 'probable_cot')).toBe(true);
    expect(
      res.blocks.some((b) => b.hint === 'probable_prose' && b.text.includes('信号恢复了')),
    ).toBe(true);
    expect(res.blocks.some((b) => b.hint === 'probable_status')).toBe(true);
    expect(res.blocks.some((b) => b.hint === 'probable_choices')).toBe(true);
    expect(res.detectedChoices).toEqual(['立刻查看频谱', '先通知凯尔希']);
    expect(res.statusClues.join(' ')).toContain('罗德岛指挥舱');
    expect(res.statusClues.join(' ')).toContain('阿米娅');
  });
});

describe('Batch 2：旁路 130 去重 / groups 标签 / 1,081 背景语义直出 / VFS 工具与硬防爆上限', () => {
  it('visualDuplicateOf 从导演字典与搜索中剔除，但 resolvePortraitRef 兼容映射至规范包；背景搜索返回中文 label', () => {
    const expanded = expandRuntimeCatalogPackage(TEST_PKG, {
      backgroundSemantics: {
        bg_rhodesroom: {
          label: '罗德岛指挥舱·战术终端',
          region: '罗德岛',
          indoor: true,
          keywords: ['指挥舱', '终端'],
        },
        bg_vic_street_n: {
          label: '维多利亚雾雨夜街',
          region: '维多利亚',
          indoor: false,
          timeOfDay: 'night',
          keywords: ['街道', '雨夜'],
        },
      },
    });
    const bundle = expanded.bundle;
    expect(bundle.stats.dedupedDuplicatePacks).toBe(1);
    expect(bundle.stats.semanticTaggedBackgrounds).toBe(2);

    // 兼容旧剧本：重复 packId 仍解析到规范包
    expect(bundle.resolvePortraitRef('avg_007_closre_1')).toBe('char_007_closre_1');

    // 紧凑字典剔除重复包并融合 groups[].shortLabel，同时包含效果器手册
    const index = buildCompactDirectorIndex(bundle, 'full');
    expect(index.charactersSection).toContain('char_007_closre_1[常规·白大褂装/工程背心]');
    expect(index.charactersSection).not.toContain('avg_007_closre_1');

    const prompt = buildDirectorFloorPrompt({
      compactIndex: index,
      prose: '测试正文',
      directorScratchpad: '【场景时间】罗德岛指挥舱',
    });
    expect(prompt.system).toContain(COMPACT_EFFECTOR_PLAYBOOK);
    expect(prompt.system).toContain('40–90 字');
    expect(prompt.user).toContain('[导演记事板] 【场景时间】罗德岛指挥舱');

    // search_backgrounds 直接带回中文 label
    const bgHits = searchBackgrounds({ region: '维多利亚' }, bundle.index);
    expect(bgHits[0]?.id).toBe('bg_vic_street_n');
    expect(bgHits[0]?.label).toBe('维多利亚雾雨夜街');

    // VFS 工具检索：无单楼 1 次僵硬限制，支持 /chat/schema、按上下文行正则 grep、分窗翻页与 dispose 释放
    const longFloorLines = Array.from({ length: 65 }, (_, i) => `第${i + 1}行：舰桥常规监测日志。`);
    longFloorLines[48] = '第49行：凯尔希提到「维多利亚三号观测站」出现异常源石脉冲。';
    const vfs = buildDirectorVfs({
      bundle,
      currentMesId: 5,
      recentFloors: [
        { mesId: 3, isUser: true, speaker: '博士', text: '我们刚才在哪？' },
        { mesId: 4, isUser: false, speaker: '凯尔希', text: longFloorLines.join('\n') },
      ],
    });
    const state = createVfsToolExecutionState();

    const lsRoot = runVfsTool('vfs_ls', { path: '/' }, vfs, state);
    expect(lsRoot.ok).toBe(true);

    const readSchema = runVfsTool('vfs_read', { path: '/chat/schema' }, vfs, state);
    expect(readSchema.ok).toBe(true);
    if (readSchema.ok) {
      expect(JSON.stringify(readSchema.result)).toContain('vfs_grep');
    }

    const grepBg = runVfsTool(
      'vfs_grep',
      { path: '/catalog/backgrounds.tsv', pattern: '维多利亚 雾雨' },
      vfs,
      state,
    );
    expect(grepBg.ok).toBe(true);
    if (grepBg.ok) {
      expect(JSON.stringify(grepBg.result)).toContain('bg_vic_street_n');
    }

    // 跨楼正则 + 上下文行检索
    const grepChat = runVfsTool(
      'vfs_grep',
      { path: '/chat', pattern: '观测站|异常源石', regex: true, contextLines: 1 },
      vfs,
      state,
    );
    expect(grepChat.ok).toBe(true);
    if (grepChat.ok) {
      expect(JSON.stringify(grepChat.result)).toContain('维多利亚三号观测站');
    }

    const readDocs = runVfsTool(
      'vfs_read',
      { path: '/docs/effectors.md', lineCount: 10 },
      vfs,
      state,
    );
    expect(readDocs.ok).toBe(true);
    expect(FULL_EFFECTOR_PLAYBOOK_MD).toContain('/docs/effectors.md');

    // 分窗读取长楼层（单次限 40 行，支持多次翻页读取而不报 1 次上限错误）
    const readFloor1 = runVfsTool(
      'vfs_read',
      { path: '/chat/floor_4.txt', startLine: 1, lineCount: 40 },
      vfs,
      state,
    );
    expect(readFloor1.ok).toBe(true);
    if (readFloor1.ok) {
      const payload = readFloor1.result as { hasMore?: boolean; nextStartLine?: number };
      expect(payload.hasMore).toBe(true);
      expect(payload.nextStartLine).toBe(41);
    }
    const readFloor2 = runVfsTool(
      'vfs_read',
      { path: '/chat/floor_4.txt', startLine: 41, lineCount: 40 },
      vfs,
      state,
    );
    expect(readFloor2.ok).toBe(true);
    if (readFloor2.ok) {
      expect(JSON.stringify(readFloor2.result)).toContain('维多利亚三号观测站');
    }

    // 执行完毕 dispose() 立即释放虚拟文件内容
    vfs.dispose();
    const afterDispose = runVfsTool('vfs_read', { path: '/chat/floor_4.txt' }, vfs, state);
    expect(afterDispose.ok).toBe(false);

    // full 模式保留 VFS + search_generic_npcs + search_sfx + search_prts_wiki（6 个工具），tiered 模式含全套 9 个工具
    const fullTools = getDirectorToolsForMode('full', { enablePrtsWikiSearch: true }).map(
      (t) => t.function.name,
    );
    expect(fullTools).toEqual([
      'vfs_ls',
      'vfs_read',
      'vfs_grep',
      'search_generic_npcs',
      'search_sfx',
      'search_prts_wiki',
    ]);
    const tieredTools = getDirectorToolsForMode('tiered', { enablePrtsWikiSearch: true }).map(
      (t) => t.function.name,
    );
    expect(tieredTools).toHaveLength(9);
    expect(DIRECTOR_OPENAI_TOOLS).toHaveLength(9);

    // 预算钳位校验
    expect(DEFAULT_MAX_AGENT_TURNS).toBe(30);
    expect(DEFAULT_MAX_CONTEXT_TOKENS).toBe(400_000);
    expect(clampMaxAgentTurns(99)).toBe(99);
    expect(clampMaxAgentTurns(150)).toBe(100);
    expect(clampMaxContextTokens(500)).toBe(8_000);

    // 确认空 bundle 仍可安全构图
    expect(buildDirectorCatalogBundle).toBeTypeOf('function');
  });

  it('searchPrtsWiki 智能拆键、持久化缓存命中（0ms 二次复用）且超时/断网优雅降级', async () => {
    clearPrtsWikiMemoryCache();
    expect(derivePrtsSearchHints('m_bat_act17side_01')).toContain('act17side');

    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          query: {
            search: [
              {
                title: '愚人号/音乐',
                snippet: '包含 <span class="searchmatch">act17side</span> 战斗曲目说明。',
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const first = await searchPrtsWiki({
      query: '愚人号 战斗音乐',
      assetKey: 'm_bat_act17side_01',
      fetchImpl: mockFetch as unknown as typeof fetch,
      indexedDB: null,
    });
    expect(first.unavailable).not.toBe(true);
    expect(first.cached).toBe(false);
    expect(first.hits[0]?.title).toBe('愚人号/音乐');
    expect(first.hits[0]?.snippet).not.toContain('<span');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // 第二次查询直接走缓存，不重复请求网络
    const second = await searchPrtsWiki({
      query: '愚人号 战斗音乐',
      assetKey: 'm_bat_act17side_01',
      fetchImpl: mockFetch as unknown as typeof fetch,
      indexedDB: null,
    });
    expect(second.unavailable).not.toBe(true);
    expect(second.cached).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // 断网异常不抛出，优雅返回降级结果
    clearPrtsWikiMemoryCache();
    const failFetch = vi.fn(async () => {
      throw new Error('network down');
    });
    const degraded = await searchPrtsWiki({
      query: '不存在的测试词条',
      fetchImpl: failFetch as unknown as typeof fetch,
      indexedDB: null,
    });
    expect(degraded.unavailable).toBe(true);
    expect(degraded.hits).toEqual([]);
  });

  it('stage.set 硬切场自动清退旧立绘/暗幕/环境粒子/地点卡，stage.patch 同场保留；subtitle 不被劫持为 location 且不在同拍 text 前被瞬间清掉', () => {
    const expanded = expandRuntimeCatalogPackage(TEST_PKG);
    const jsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          bgeffect: { name: 'rain' },
          curtain: { alpha: 0.35 },
          actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1' }],
          // 含 · 的 subtitle 忠实保留为 text.subtitle，不再劫持为 ui.location
          subtitle: '罗德岛本舰 · 指挥室',
        },
      }),
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: {
          sticker: '午夜 02:10',
          speaker: '凯尔希',
          text: '监控读数没有异常。',
        },
      }),
      JSON.stringify({
        slice: 3,
        op: 'stage.patch',
        payload: {
          text: '她合上了终端。',
        },
      }),
      // 硬切场：结构化 location + 普通叙事 subtitle，自动清退旧立绘/暗幕/雨粒，subtitle 保留到下一拍才清
      JSON.stringify({
        slice: 4,
        op: 'stage.set',
        payload: {
          background: 'bg_vic_street_n',
          location: { title: '卡西米尔监正会总部', subtitle: '1101年11月' },
          subtitle: '雨声在长廊尽头渐渐远去。',
          text: '潮湿的石板路映出微光。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: expanded.bundle.matchSpeakerToPortrait,
      initialActors: [{ slot: 0, portraitId: 'char_007_closre_1' }],
    });

    // slice 1 的 stage.set 应清退跨楼遗留的 slot 0，并将 subtitle 忠实编译为 text.subtitle
    expect(res.script.ops[0]).toEqual({ op: 'actor.exit', slot: 0 });
    expect(res.script.ops).toContainEqual({
      op: 'text.subtitle',
      text: '罗德岛本舰 · 指挥室',
      alignment: 'center',
      delayMs: 24,
    });
    const sayIdx = res.script.ops.findIndex((op) => op.op === 'text.say');
    // slice 3 开始前自动清掉 slice 2 的单拍 sticker
    const stickerClearIdx = res.script.ops.findIndex((op) => op.op === 'text.stickerClear');
    expect(stickerClearIdx).toBeGreaterThan(sayIdx);
    // slice 4 硬切场自动清退 slot 1、关闭 curtain 与 bgeffect，发射结构化 ui.location，且同拍不提前清掉 subtitle
    const slice4Start = res.sliceToOpRange[4]?.start ?? -1;
    const slice4Ops = res.script.ops.slice(slice4Start);
    expect(slice4Ops).toContainEqual({ op: 'actor.exit', slot: 1 });
    expect(slice4Ops).toContainEqual({ op: 'stage.bgEffect', name: null });
    expect(slice4Ops).toContainEqual({
      op: 'ui.location',
      title: '卡西米尔监正会总部',
      subtitle: '1101年11月',
    });
    expect(slice4Ops.some((op) => op.op === 'screen.curtain' && op.alpha === 0)).toBe(true);
    const slice4SubIdx = slice4Ops.findIndex(
      (op) => op.op === 'text.subtitle' && op.text === '雨声在长廊尽头渐渐远去。',
    );
    const slice4ClearSubIdx = slice4Ops.findIndex(
      (op, idx) => idx > slice4SubIdx && op.op === 'text.subtitle' && op.text === null,
    );
    expect(slice4SubIdx).toBeGreaterThanOrEqual(0);
    expect(slice4ClearSubIdx).toBe(-1);
  });

  it('default-prompts.json 唯一真源完整无矛盾：显式注入 maxAgentTurns、删除省轮次束缚并鼓励反差配乐', () => {
    expect(DEFAULT_DIRECTOR_PROMPTS.schemaVersion).toBe(1);
    expect(Object.keys(DEFAULT_DIRECTOR_PROMPTS._map).length).toBeGreaterThanOrEqual(10);
    expect(Array.isArray(DEFAULT_DIRECTOR_PROMPTS.system.protocol)).toBe(true);
    expect(Array.isArray(DEFAULT_DIRECTOR_PROMPTS.playbooks.compact)).toBe(true);

    const expanded = expandRuntimeCatalogPackage(TEST_PKG);
    const fullIdx = buildCompactDirectorIndex(expanded.bundle, 'full');
    const tieredIdx = buildCompactDirectorIndex(expanded.bundle, 'tiered');

    const fullPrompt = buildDirectorFloorPrompt({
      compactIndex: fullIdx,
      prose: '测试正文',
      maxAgentTurns: 18,
    });
    const tieredPrompt = buildDirectorFloorPrompt({
      compactIndex: tieredIdx,
      prose: '测试正文',
      maxAgentTurns: 22,
    });

    // 显式注入 maxAgentTurns
    expect(fullPrompt.system).toContain('最高允许执行 18 轮 Agent 交互');
    expect(tieredPrompt.system).toContain('最高允许执行 22 轮 Agent 交互');
    // 解除省轮次束缚 + 删除一刀切 comedy 禁令 + 鼓励反差配乐 + /chat 负边界
    for (const sys of [fullPrompt.system, tieredPrompt.system]) {
      expect(sys).not.toContain('0–3 轮');
      expect(sys).not.toContain('无需多轮翻查');
      expect(sys).not.toContain('错配 comedy');
      expect(sys).toContain('反差配乐');
      expect(sys).toContain('location');
      expect(sys).toContain('严禁在 `/chat` 中');
    }
    expect(tieredPrompt.system).toContain('并发调用');

    // 4 区块结构核验：独立审美块（视窗即摄像机置顶）→ 协议与默认兜底透明清单 → 工具与预设硬性手册 → 独立负面避坑清单
    const aestheticsIdx = fullPrompt.system.indexOf('【一、明日方舟官方演出审美与视听文法】');
    const protocolIdx = fullPrompt.system.indexOf('【二、输出协议与系统默认兜底透明清单】');
    const playbookIdx = fullPrompt.system.indexOf('【三、工具与语义预设硬性手册】');
    const negativeIdx = fullPrompt.system.indexOf('【四、输出前负面避坑自查清单');
    expect(aestheticsIdx).toBeGreaterThan(0);
    expect(protocolIdx).toBeGreaterThan(aestheticsIdx);
    expect(playbookIdx).toBeGreaterThan(protocolIdx);
    expect(negativeIdx).toBeGreaterThan(playbookIdx);
    expect(fullPrompt.system).toContain('视窗即摄像机');
    expect(fullPrompt.system).toContain('仅平移背景层、绝不移动前景立绘');
    expect(fullPrompt.system).toContain('系统默认兜底行为清单');
    expect(fullPrompt.system).toContain('列举/盘点人物');
    expect(fullPrompt.system).toContain('keepSfx');
    expect(fullPrompt.system).toContain('严禁对当前已在主舞台槽位');
  });

  it('显式 focus（含 focus="none" 与 dimOthers:false）100% 忠实执行；省略 focus 时应用对称默认规则', () => {
    const expanded = expandRuntimeCatalogPackage(TEST_PKG);
    const jsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [
            { action: 'enter', slot: 0, portraitId: 'char_007_closre_1' },
            { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
          ],
          // 显式 focus="none" 即使发言人在场也 100% 按导演意图渲染，绝不篡改
          focus: 'none',
          speaker: '凯尔希',
          text: '这台终端的权限已经移交给你了。',
        },
      }),
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: {
          // 省略 focus，可露希尔在 slot 0 发言 → 自动聚焦 slot 0
          speaker: '可露希尔',
          text: '放心交给我吧，博士！',
        },
      }),
      JSON.stringify({
        slice: 3,
        op: 'stage.patch',
        payload: {
          // 省略 focus，无立绘发言人（广播/玩家）→ 对称全员变暗
          speaker: '未知广播',
          text: '全体干员请注意，即将进入航道切换。',
        },
      }),
      JSON.stringify({
        slice: 4,
        op: 'stage.patch',
        payload: {
          // 显式 focus + dimOthers: false 保持全员提亮
          focus: 2,
          dimOthers: false,
          speaker: '凯尔希',
          text: '我们一同确认坐标。',
        },
      }),
      JSON.stringify({
        slice: 5,
        op: 'stage.patch',
        payload: {
          // 纯旁白省略 focus → 维持上一拍明暗，不额外发射 actor.focus
          text: '舰桥恢复了安静。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      matchSpeakerToPortrait: expanded.bundle.matchSpeakerToPortrait,
    });

    const focusOps = res.script.ops.filter((op) => op.op === 'actor.focus');
    expect(focusOps).toEqual([
      { op: 'actor.focus', slots: [], dimOthers: true },
      { op: 'actor.focus', slots: [0], dimOthers: true },
      { op: 'actor.focus', slots: [], dimOthers: true },
      { op: 'actor.focus', slots: [2], dimOthers: false },
    ]);
  });

  it('导演三人同屏自动外扩 ±100px（340/640/940）且退出三人态平滑收回双人 440/840，同步校验移动端竖屏判定', () => {
    expect(isMobilePortraitViewport(390, 844)).toBe(true);
    expect(isMobilePortraitViewport(844, 390)).toBe(false);
    expect(isMobilePortraitViewport(1440, 900)).toBe(false);

    const expanded = expandRuntimeCatalogPackage(TEST_PKG);
    const jsonl = [
      // 场景 1：双人先入场（slot 0 + slot 2 → 保持标准 440/840）
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [
            { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
            { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
          ],
          focus: '0',
          speaker: '阿米娅',
          text: '博士马上就到舰桥。',
        },
      }),
      // 场景 2：第三人进入中槽（slot 1）→ 已有左右槽平滑外移 ±100px，三人中心落 340/640/940
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: {
          actors: [{ action: 'enter', slot: 1, portraitId: 'char_007_closre_1' }],
          focus: '1',
          speaker: '可露希尔',
          text: '我也来凑个热闹！',
        },
      }),
      // 场景 3：中槽退场恢复双人 → 左右槽平滑收回 x=0（440/840）
      JSON.stringify({
        slice: 3,
        op: 'stage.patch',
        payload: {
          actors: [{ action: 'exit', slot: 1 }],
          focus: '2',
          speaker: '凯尔希',
          text: '现在只剩我们两个人了。',
        },
      }),
      // 场景 4：同拍三人直接同入 → enter 直接携带 x=±100
      JSON.stringify({
        slice: 4,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [
            { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
            { action: 'enter', slot: 1, portraitId: 'char_007_closre_1' },
            { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
          ],
          focus: 'all',
          text: '三人同时站上舰桥。',
        },
      }),
    ].join('\n');

    const res = compileFromAnnotations({
      jsonl,
      allowedAssets: {
        ...expanded.bundle.allowedAssets,
        portraits: [...expanded.bundle.allowedAssets.portraits, 'char_002_amiya_1'],
      },
    });

    const s1End = (res.sliceToOpRange[1]?.end ?? 1) - 1;
    const s2End = (res.sliceToOpRange[2]?.end ?? 1) - 1;
    const s3End = (res.sliceToOpRange[3]?.end ?? 1) - 1;
    const s4End = (res.sliceToOpRange[4]?.end ?? 1) - 1;

    const st1 = stageAt(res.script.ops, s1End);
    expect(st1.actors[0]?.x ?? 0).toBe(0);
    expect(st1.actors[2]?.x ?? 0).toBe(0);

    const st2 = stageAt(res.script.ops, s2End);
    expect(st2.actors[0]?.x).toBe(-DIRECTOR_THREE_ACTOR_SPREAD_X);
    expect(st2.actors[1]?.x ?? 0).toBe(0);
    expect(st2.actors[2]?.x).toBe(DIRECTOR_THREE_ACTOR_SPREAD_X);

    // 验证实际 1280×720 渲染几何中心严格为 280 / 640 / 1000（相邻间距 360px，宽体立绘零遮挡）
    const boxGeo = { size: { x: 1000, y: 1000 }, pos: { x: 0, y: 180 } };
    const b0 = computeActorBox(boxGeo, SLOT_POS[0], { dx: st2.actors[0]?.x ?? 0 });
    const b1 = computeActorBox(boxGeo, SLOT_POS[1], { dx: st2.actors[1]?.x ?? 0 });
    const b2 = computeActorBox(boxGeo, SLOT_POS[2], { dx: st2.actors[2]?.x ?? 0 });
    expect(b0.left + b0.width / 2).toBe(280);
    expect(b1.left + b1.width / 2).toBe(640);
    expect(b2.left + b2.width / 2).toBe(1000);

    const st3 = stageAt(res.script.ops, s3End);
    expect(st3.actors[0]?.x).toBe(0);
    expect(st3.actors[1]).toBeNull();
    expect(st3.actors[2]?.x).toBe(0);

    const st4 = stageAt(res.script.ops, s4End);
    expect(st4.actors[0]?.x).toBe(-DIRECTOR_THREE_ACTOR_SPREAD_X);
    expect(st4.actors[1]?.x ?? 0).toBe(0);
    expect(st4.actors[2]?.x).toBe(DIRECTOR_THREE_ACTOR_SPREAD_X);

    // 回归：三人同框叠加 actor.step_closer / actor.reset_pos 不得破坏外扩导致人物叠脸；
    // 且 stage.set 硬切场未声明新 sfx 时自动停掉上一场景的循环环境音效
    const regJsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          sfx: { key: 'd_amb_engine', loop: true },
          actors: [
            { action: 'enter', slot: 0, portraitId: 'avg_003_kalts_1' },
            { action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' },
            { action: 'enter', slot: 2, portraitId: 'char_007_closre_1' },
          ],
          preset: { id: 'actor.step_closer', slot: 0 },
          text: '三人同框左槽贴近。',
        },
      }),
      JSON.stringify({
        slice: 2,
        op: 'stage.patch',
        payload: {
          preset: { id: 'actor.reset_pos', slot: 0 },
          text: '左槽回正仍保持三人外扩。',
        },
      }),
      JSON.stringify({
        slice: 3,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          text: '切场到新场景，未声明 sfx。',
        },
      }),
    ].join('\n');
    const regRes = compileFromAnnotations({
      jsonl: regJsonl,
      allowedAssets: {
        ...expanded.bundle.allowedAssets,
        portraits: [...expanded.bundle.allowedAssets.portraits, 'char_002_amiya_1'],
      },
    });
    const regSt1 = stageAt(regRes.script.ops, (regRes.sliceToOpRange[1]?.end ?? 1) - 1);
    expect(regSt1.actors[0]?.x).toBeLessThanOrEqual(-100);
    expect(regSt1.actors[2]?.x).toBe(DIRECTOR_THREE_ACTOR_SPREAD_X);
    const regSt2 = stageAt(regRes.script.ops, (regRes.sliceToOpRange[2]?.end ?? 1) - 1);
    expect(regSt2.actors[0]?.x).toBe(-DIRECTOR_THREE_ACTOR_SPREAD_X);
    const slice3Ops = regRes.script.ops.slice(
      regRes.sliceToOpRange[3]?.start ?? 0,
      regRes.sliceToOpRange[3]?.end ?? 0,
    );
    expect(slice3Ops.some((o) => o.op === 'audio.stopSfx')).toBe(true);
  });

  it('full 模式正确透传 4 工具且支持多轮 Agent 调用（绝不被误锁为单轮）', async () => {
    clearPrtsWikiMemoryCache();
    const expanded = expandRuntimeCatalogPackage(TEST_PKG);
    const catalogs: LoadedRuntimeCatalogs = {
      ...expanded,
      compactIndexes: {
        d0: buildCompactDirectorIndex(expanded.bundle, 'd0'),
        tiered: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
        full: buildCompactDirectorIndex(expanded.bundle, 'full'),
      },
      baseUrl: 'embedded://',
      source: 'embedded',
    };

    const recordedRequests: Array<{ tools?: Array<{ function?: { name?: string } }> }> = [];
    let chatTurn = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('prts.wiki/api.php')) {
        return new Response(
          JSON.stringify({
            query: {
              search: [{ title: '孤星/音乐', snippet: '肃穆深沉的废墟背景音乐。' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: Array<{ function?: { name?: string } }>;
      };
      recordedRequests.push(body);
      chatTurn += 1;
      if (chatTurn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_1',
                      type: 'function',
                      function: {
                        name: 'search_prts_wiki',
                        arguments: JSON.stringify({ query: '孤星 音乐', assetKey: 'm_dia_rhodes' }),
                      },
                    },
                    {
                      id: 'tc_2',
                      type: 'function',
                      function: {
                        name: 'vfs_read',
                        arguments: JSON.stringify({ path: '/chat/schema' }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 1000, completion_tokens: 40, total_tokens: 1040 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  slice: 1,
                  op: 'stage.set',
                  payload: {
                    background: 'bg_rhodesroom',
                    bgm: 'm_dia_rhodes',
                    speaker: '凯尔希',
                    text: '监测数据已确认。',
                  },
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 60,
            total_tokens: 1260,
            prompt_cache_hit_tokens: 1000,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await runBrowserDirectorFloor({
      prose: '凯尔希说道：“监测数据已确认。”',
      catalogs,
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        indexMode: 'full',
        maxAgentTurns: 15,
        enablePrtsWikiSearch: true,
      },
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(recordedRequests).toHaveLength(2);
    expect(recordedRequests[0]?.tools?.map((t) => t.function?.name)).toEqual([
      'vfs_ls',
      'vfs_read',
      'vfs_grep',
      'search_generic_npcs',
      'search_sfx',
      'search_prts_wiki',
      'append_beats',
      'patch_beats',
      'finish_script',
    ]);
    expect(result.mode).toBe('full');
    expect(result.modelTurns).toBe(2);
    expect(result.toolCallCount).toBe(2);
    expect(result.playableScript.ops.some((op) => op.op === 'text.say')).toBe(true);
  });

  it('非语义化音效草稿双模式对齐：full 全量进字典不挂 /catalog，tiered 高频截断并挂载 /catalog/sfx.tsv 供渐进披露，含白名单与在线 URL 解析', () => {
    const pkgWithSfx: RuntimeCatalogPackage = {
      ...TEST_PKG,
      sfx: [
        {
          k: 'd_amb_blizzard',
          freq: 36,
          dur: 14323,
          single: 'https://torappu.prts.wiki/assets/audio/avg/d_amb_blizzard.mp3',
        },
        {
          k: 'd_gen_thunders_amb',
          freq: 140,
          dur: 12300,
          single: 'https://torappu.prts.wiki/assets/audio/avg/d_gen_thunders_amb.mp3',
        },
        {
          k: 'd_gen_walk_n',
          freq: 5766,
          dur: 2100,
          single: 'https://torappu.prts.wiki/assets/audio/avg/d_gen_walk_n.mp3',
        },
      ],
    };

    const expanded = expandRuntimeCatalogPackage(pkgWithSfx);
    expect(expanded.bundle.stats.sfxTracks).toBe(3);
    expect(expanded.bundle.sfx.map((s) => s.key)).toEqual([
      'd_gen_walk_n',
      'd_gen_thunders_amb',
      'd_amb_blizzard',
    ]);

    // 1. full 模式：全量分类内联进 System Prompt，且 VFS 不挂载冗余 /catalog
    const fullIndex = buildCompactDirectorIndex(expanded.bundle, 'full');
    expect(fullIndex.stats.sfx).toBe(3);
    expect(fullIndex.sfxSection).toContain('[环境/氛围]');
    expect(fullIndex.sfxSection).toContain('d_amb_blizzard(14s)');
    expect(fullIndex.sfxSection).toContain('d_gen_walk_n');

    const fullVfs = buildDirectorVfs({
      bundle: expanded.bundle,
      includeCatalogTsv: false,
    });
    const fullState = createVfsToolExecutionState();
    const lsFullRoot = runVfsTool('vfs_ls', { path: '/' }, fullVfs, fullState);
    expect(lsFullRoot.ok).toBe(true);
    if (lsFullRoot.ok) {
      expect((lsFullRoot.result as { entries: string[] }).entries).toEqual([
        '/chat',
        '/catalog',
        '/docs',
      ]);
    }
    fullVfs.dispose();

    // 2. tiered 渐进式披露模式：System Prompt 仅截断高频 Top-N，长尾通过 /catalog/sfx.tsv 按需 vfs_grep 披露
    const tieredIndex = buildCompactDirectorIndex(expanded.bundle, 'tiered', { maxSfx: 1 });
    expect(tieredIndex.stats.sfx).toBe(1);
    expect(tieredIndex.sfxSection).toContain('d_gen_walk_n');
    expect(tieredIndex.sfxSection).not.toContain('d_amb_blizzard');

    const tieredVfs = buildDirectorVfs({
      bundle: expanded.bundle,
      includeCatalogTsv: true,
    });
    const tieredState = createVfsToolExecutionState();
    const lsCatalog = runVfsTool('vfs_ls', { path: '/catalog' }, tieredVfs, tieredState);
    expect(lsCatalog.ok).toBe(true);
    if (lsCatalog.ok) {
      expect((lsCatalog.result as { entries: string[] }).entries).toContain('/catalog/sfx.tsv');
    }

    const grepEnv = runVfsTool(
      'vfs_grep',
      { path: '/catalog/sfx.tsv', pattern: 'env' },
      tieredVfs,
      tieredState,
    );
    expect(grepEnv.ok).toBe(true);
    if (grepEnv.ok) {
      const serialized = JSON.stringify(grepEnv.result);
      expect(serialized).toContain('d_gen_thunders_amb');
      expect(serialized).toContain('d_amb_blizzard');
      expect(serialized).not.toContain('d_gen_walk_n');
    }
    tieredVfs.dispose();

    // 3. 在线解析器可精确解析 PRTS SFX URL
    const resolver = createCatalogAssetResolver({
      backgrounds: expanded.backgrounds,
      bgm: expanded.bgms,
      sfx: expanded.sfx,
      portraitLayouts: expanded.portraitLayouts,
    });
    expect(resolver.resolve('d_amb_blizzard', 'sfx')).toBe(
      'https://torappu.prts.wiki/assets/audio/avg/d_amb_blizzard.mp3',
    );

    // 4. 编译器白名单：合法 SFX 规范化通过，编造的幻觉 SFX 拦截降级
    const compiled = compileFromAnnotations({
      jsonl: [
        JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_rhodesroom',
            sfx: 'D_AMB_BLIZZARD',
            text: '暴风雪拍打着装甲外墙。',
          },
        }),
        JSON.stringify({
          slice: 2,
          op: 'stage.patch',
          payload: {
            sfx: 'd_fake_hallucinated_sfx',
            text: '屋内的灯光闪了一下。',
          },
        }),
      ].join('\n'),
      allowedAssets: expanded.bundle.allowedAssets,
    });
    expect(compiled.script.ops).toContainEqual({ op: 'audio.sfx', key: 'd_amb_blizzard' });
    expect(compiled.script.ops.some((op) => op.op === 'audio.sfx' && op.key.includes('fake'))).toBe(
      false,
    );
    expect(compiled.warnings.some((w) => w.includes('d_fake_hallucinated_sfx'))).toBe(true);
  });

  it('支持同实体多形态同屏演出（如回忆/镜像对照），不再越权自动清退旧槽', () => {
    const compiled = compileFromAnnotations({
      jsonl: [
        JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_rhodesroom',
            actors: [
              { action: 'enter', slot: 0, portraitId: 'avg_226_weed_1' },
              { action: 'enter', slot: 2, portraitId: 'avg_1020_reed2_1' },
            ],
            text: '过去与现在的她隔空相望。',
          },
        }),
      ].join('\n'),
      allowedAssets: {
        backgrounds: ['bg_rhodesroom'],
        portraits: ['avg_226_weed_1', 'avg_1020_reed2_1'],
        bgms: [],
      },
      resolvePortraitEntity: (id) =>
        id === 'avg_226_weed_1' || id === 'avg_1020_reed2_1' ? 'char_261_sddrag' : null,
    });

    const endState = stageAt(compiled.script.ops, compiled.script.ops.length - 1);
    expect(endState.actors[0]?.portraitId).toBe('avg_226_weed_1');
    expect(endState.actors[2]?.portraitId).toBe('avg_1020_reed2_1');
    expect(compiled.structuralErrors).toEqual([]);
  });

  it('Wave 6A：maxOutputTokens 默认 0 不传 max_tokens，正整数透传；finish_reason=length 硬拦截告警；reasoning_content 条件回传且尾轮保留 tools + tool_choice=none', async () => {
    expect(DEFAULT_MAX_OUTPUT_TOKENS).toBe(0);
    expect(clampMaxOutputTokens(0)).toBe(0);
    expect(clampMaxOutputTokens(-10)).toBe(0);
    expect(clampMaxOutputTokens(16384)).toBe(16384);
    expect(clampMaxOutputTokens(999_999)).toBe(384_000);

    const expanded = expandRuntimeCatalogPackage(TEST_PKG);
    const catalogs: LoadedRuntimeCatalogs = {
      ...expanded,
      compactIndexes: {
        d0: buildCompactDirectorIndex(expanded.bundle, 'd0'),
        tiered: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
        full: buildCompactDirectorIndex(expanded.bundle, 'full'),
      },
      baseUrl: 'embedded://',
      source: 'embedded',
    };

    const recordedBodies: Array<Record<string, unknown>> = [];
    let callIdx = 0;
    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      recordedBodies.push(body);
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  reasoning_content: '思考：并行查两份资料。',
                  tool_calls: [
                    {
                      id: 'tc_a',
                      type: 'function',
                      function: {
                        name: 'search_characters',
                        arguments: JSON.stringify({ query: '凯尔希' }),
                      },
                    },
                    {
                      id: 'tc_b',
                      type: 'function',
                      function: {
                        name: 'vfs_ls',
                        arguments: JSON.stringify({ path: '/catalog' }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 120,
              total_tokens: 1120,
              completion_tokens_details: { reasoning_tokens: 80 },
            },
          }),
          { status: 200 },
        );
      }
      // 第 2 轮（也是 maxAgentTurns=2 的尾轮）模拟触及 length 截断，且含同角色重复立绘与玩家立绘测试
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'length',
              message: {
                role: 'assistant',
                content: [
                  JSON.stringify({
                    slice: 1,
                    op: 'stage.set',
                    payload: {
                      background: 'bg_rhodesroom',
                      actors: [
                        { action: 'enter', slot: 0, portraitId: 'avg_003_kalts_1' },
                        { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
                        { action: 'enter', slot: 1, portraitId: '艾瑟恩' },
                      ],
                      focus: 1,
                      speaker: '艾瑟恩',
                      text: '我只是个没有立绘的玩家主角。',
                    },
                  }),
                ].join('\n'),
              },
            },
          ],
          usage: { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 },
        }),
        { status: 200 },
      );
    });

    const result = await runBrowserDirectorFloor({
      prose: '凯尔希和艾瑟恩在舰桥交谈。',
      catalogs,
      pipelineMode: 'single',
      settings: {
        ...DEFAULT_ARK_EXTENSION_SETTINGS,
        apiBase: 'http://127.0.0.1:9999/v1',
        indexMode: 'tiered',
        maxAgentTurns: 2,
        maxOutputTokens: 0,
      },
      playerNames: ['艾瑟恩'],
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    // 1. maxOutputTokens=0 时绝对不传 max_tokens
    expect(recordedBodies[0]).not.toHaveProperty('max_tokens');
    expect(recordedBodies[1]).not.toHaveProperty('max_tokens');
    // 2. 尾轮保留 tools 数组、仅切 tool_choice='none' 保 KV Cache
    expect(Array.isArray(recordedBodies[0]?.tools)).toBe(true);
    expect(recordedBodies[0]?.tool_choice).toBe('auto');
    expect(recordedBodies[1]?.tools).toEqual(recordedBodies[0]?.tools);
    expect(recordedBodies[1]?.tool_choice).toBe('none');
    // 3. 第 2 轮请求 messages 完整保留第 1 轮非空 reasoning_content，且工具返回按原顺序回填
    const turn2Msgs = recordedBodies[1]?.messages as Array<Record<string, unknown>>;
    const asstMsg = turn2Msgs.find((m) => m.role === 'assistant');
    expect(asstMsg?.reasoning_content).toBe('思考：并行查两份资料。');
    const toolMsgs = turn2Msgs.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.tool_call_id)).toEqual(['tc_a', 'tc_b']);
    // 4. finish_reason=length 强制标 truncated=true 并告警
    expect(result.truncated).toBe(true);
    expect(result.finishReasons).toEqual(['tool_calls', 'length']);
    expect(result.warnings.some((w) => w.includes('finish_reason="length"'))).toBe(true);
    // 5. 白名单拦截不存在的立绘 ID，但不越权按人名拦截合法包或强制踢人
    expect(result.playerPortraitBlockedCount).toBe(0);
    const endState = stageAt(result.script.ops, result.script.ops.length - 1);
    expect(endState.actors[0]?.portraitId).toBe('avg_003_kalts_1');
    expect(endState.actors[1]).toBeNull();
    expect(endState.actors[2]?.portraitId).toBe('avg_003_kalts_1');
    expect(result.script.ops).toContainEqual({
      op: 'text.say',
      speaker: '艾瑟恩',
      text: '我只是个没有立绘的玩家主角。',
    });
  });

  it('Wave 6A：预标器折叠含 ~ 规划标签 <konatan_planning~>、识别 > 引用式选项、放宽深层状态变量线索', () => {
    const raw = [
      `<konatan_planning~>\n<ban>不要用动物比喻\n${'推演内容'.repeat(300)}\n</konatan_planning~>`,
      '<content>\n雨滴落在石板路上。拉芙希妮轻声呼唤着少年。\n</content>',
      '<options>\n>冷静观察：[不动声色地退后一步]\n>直接上前：[握住她冰凉的手]\n</options>',
    ].join('\n');
    const deepVars = {
      l1: { l2: { l3: { l4: { l5: { location: '维多利亚荒原岩洞', weather: '暴风雨夜' } } } } },
    };
    const res = pretagFloorMessage(raw, deepVars);
    const cotBlock = res.blocks.find((b) => b.tagName === 'konatan_planning~');
    expect(cotBlock?.hint).toBe('probable_cot');
    expect(cotBlock?.truncated).toBe(true);
    expect(res.detectedChoices).toHaveLength(2);
    expect(res.detectedChoices[0]).toContain('冷静观察');
    expect(res.statusClues.some((c) => c.includes('维多利亚荒原岩洞'))).toBe(true);
  });

  it('Wave 6A：vfs_grep 多词 AND 零命中自动回退 OR 排序，跨名归并实体主名选举与别名反写检索闭环', () => {
    const crossNamePkg: RuntimeCatalogPackage = {
      ...TEST_PKG,
      characters: [
        // 刻意让 avg_npc_1694_1 排在 avg_226_weed_1 之前，检验 canonicalName 选举优先 story_default
        {
          id: 'avg_npc_1694_1',
          entityId: 'char_261_sddrag',
          name: '拉芙希妮',
          aliases: ['幼年苇草'],
          role: 'early_npc',
          state: '幼年',
          freq: 20,
          defaultSprite: '1$1',
        },
        {
          id: 'avg_226_weed_1',
          entityId: 'char_261_sddrag',
          name: '苇草',
          role: 'story_default',
          state: '常规',
          freq: 300,
          defaultSprite: '1$1',
        },
        {
          id: 'avg_1020_reed2_1',
          entityId: 'char_261_sddrag',
          name: '焰影苇草',
          role: 'alter',
          state: '异格',
          freq: 150,
          defaultSprite: '1$1',
        },
      ],
    };
    const expanded = expandRuntimeCatalogPackage(crossNamePkg);
    const reedEntity = expanded.bundle.entities.find((e) => e.entityId === 'char_261_sddrag');
    expect(reedEntity?.name).toBe('苇草');
    expect(reedEntity?.aliases).toContain('拉芙希妮');

    // 搜索「拉芙希妮」必须跨包同时命中全部 3 个形态包
    const hits = searchCharacters({ query: '拉芙希妮' }, expanded.bundle.index);
    const hitIds = hits.map((h) => h.id);
    expect(hitIds).toContain('avg_226_weed_1');
    expect(hitIds).toContain('avg_1020_reed2_1');
    expect(hitIds).toContain('avg_npc_1694_1');

    // vfs_grep 多词 AND 零命中自动回退 OR 并按命中词数降序
    const vfs = buildDirectorVfs({
      bundle: expanded.bundle,
      recentFloors: [
        {
          mesId: 1,
          isUser: false,
          speaker: '旁白',
          text: '这里只有雨声。\n洞穴深处只有火光和干草。\n洞穴外面火光冲天，还有干草与源石。',
        },
      ],
      currentMesId: 2,
    });
    const state = createVfsToolExecutionState();
    const grepRes = runVfsTool(
      'vfs_grep',
      { path: '/chat', pattern: '洞穴 火光 不存在词' },
      vfs,
      state,
    );
    expect(grepRes.ok).toBe(true);
    if (grepRes.ok) {
      const payload = grepRes.result as {
        fallbackMode?: string;
        matches: Array<{ text: string }>;
      };
      expect(payload.fallbackMode).toBe('or');
      expect(payload.matches.length).toBeGreaterThanOrEqual(2);
      expect(payload.matches[0]?.text).toContain('火光');
    }
    vfs.dispose();
  });

  it('pretagFloorMessage 过滤 <silu>/<weizhi>/<summary> 与未知短 XML 标签：仅保留单一主正文进 L001..LNNN，状态锚点仍入 meta 与 clues', () => {
    const raw = [
      '<silu>先推进舰桥对话，注意保持紧张节奏。</silu>',
      '<weizhi>地点：罗德岛舰桥\n时间：深夜\n在场：凯尔希、阿米娅</weizhi>',
      '<content>',
      '深夜的舰桥只剩下仪器低沉的嗡鸣声。凯尔希站在全息星图前，指尖轻轻划过切尔诺伯格的边界线。',
      '“情况比我们预想的更糟，博士。”凯尔希没有回头，语气依然冷静而克制，“外围侦察小队已经失去了信号。”',
      '阿米娅握紧了手中的终端，微微向前迈了一步，目光坚定地迎向屏幕上的红色警报。',
      '</content>',
      '<summary>本回总结：凯尔希通报外围侦察小队失联，阿米娅准备接应。</summary>',
      '<custom_critique>文风点评：整体氛围偏冷峻，下一轮可加强冲突。</custom_critique>',
    ].join('\n');

    const res = pretagFloorMessage(raw);
    expect(res.lines.length).toBe(3);
    expect(res.formattedLinesForDirector).toContain('深夜的舰桥');
    expect(res.formattedLinesForDirector).not.toContain('先推进舰桥对话');
    expect(res.formattedLinesForDirector).not.toContain('罗德岛舰桥');
    expect(res.formattedLinesForDirector).not.toContain('本回总结');
    expect(res.formattedLinesForDirector).not.toContain('文风点评');
    // <weizhi> 状态锚点仍被提炼进 statusClues 且全部非正文元块完整留存在 /current/meta.md
    expect(res.statusClues.some((c) => c.includes('罗德岛舰桥'))).toBe(true);
    expect(res.formattedCurrentMetaVfs).toContain('weizhi');
    expect(res.formattedCurrentMetaVfs).toContain('summary');
    expect(res.formattedCurrentMetaVfs).toContain('custom_critique');
  });

  it('体态备注 bodyCondition/bodyNote：Schema 放行、工具输出「悲伤(焦黑血衣濒死)」、常规体态优先且编译器容错剥离括号', () => {
    const faceEmotions = {
      schemaVersion: 3 as const,
      sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'test' },
      missing: [],
      faces: {
        avg_npc_079: {
          packId: 'avg_npc_079',
          groups: [
            {
              groupIndex: 0,
              state: {
                outfit: '常规便装',
                prop: '无',
                pose: '站立',
                sceneUsage: '日常对话',
                shortLabel: '常规',
              },
              items: [
                {
                  id: 'avg_npc_079|0|avg_npc_079_1',
                  coreEmotion: '平静' as const,
                  faceOccluded: false,
                  nuanceTags: ['温和', '自然'],
                  eyes: 'open' as const,
                  mouth: 'closed' as const,
                  usageContexts: ['日常对话'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.95,
                  visualCue: '常规温和表情',
                  reviewStatus: 'verified' as const,
                },
                {
                  id: 'avg_npc_079|0|avg_npc_079_6',
                  coreEmotion: '悲伤' as const,
                  faceOccluded: false,
                  nuanceTags: ['濒死', '流血'],
                  eyes: 'closed' as const,
                  mouth: 'frown' as const,
                  usageContexts: ['火灾重伤'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.96,
                  visualCue: '全身焦黑血衣濒死态',
                  reviewStatus: 'verified' as const,
                  bodyCondition: 'dying' as const,
                  bodyNote: '焦黑血衣濒死',
                },
              ],
            },
          ],
        },
      },
    };
    const pkgWithAlina: RuntimeCatalogPackage = {
      ...TEST_PKG,
      characters: [
        ...TEST_PKG.characters,
        {
          id: 'avg_npc_079',
          entityId: 'npc_079',
          name: '阿丽娜',
          role: 'story_default',
          state: '常规',
          freq: 20,
        },
      ],
    };
    const expanded = expandRuntimeCatalogPackage(pkgWithAlina, { faceEmotions });
    expect(expanded.bundle.emotionMap.avg_npc_079?.悲伤).toBe('avg_npc_079_6');
    expect(expanded.bundle.emotionNotes.avg_npc_079?.悲伤).toBe('焦黑血衣濒死');

    // search_characters 输出自动带括号提醒「悲伤(焦黑血衣濒死)」，不隐藏也不误触
    const hits = searchCharacters({ query: '阿丽娜' }, expanded.bundle.index);
    expect(hits[0]?.emotions).toContain('悲伤(焦黑血衣濒死)');
    expect(hits[0]?.emotions).toContain('平静');

    // 无论导演传「悲伤」还是直接抄「悲伤(焦黑血衣濒死)」，编译器都零告警精确命中 avg_npc_079_6
    const compiled = compileFromAnnotations({
      jsonl: [
        JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_rhodesroom',
            actors: [
              {
                action: 'enter',
                slot: 1,
                portraitId: 'avg_npc_079',
                emotion: '悲伤(焦黑血衣濒死)',
              },
            ],
            speaker: '阿丽娜',
            text: '……别哭，塔露拉。',
          },
        }),
      ].join('\n'),
      allowedAssets: expanded.bundle.allowedAssets,
      emotionMap: expanded.bundle.emotionMap,
    });
    expect(compiled.warnings).toEqual([]);
    expect(compiled.stats.degraded).toBe(0);
    expect(compiled.script.ops).toContainEqual(
      expect.objectContaining({
        op: 'actor.enter',
        slot: 1,
        portraitId: 'avg_npc_079',
        expr: 'avg_npc_079_6',
      }),
    );
  });

  it('同包多组严格隔离：父包锁死 g0 绝不跨组混抽 g1 表情；真实标签 g1 自动派生 @g1 子形态，占位标签 (形态1) 不外泄', () => {
    const faceEmotions = {
      schemaVersion: 3 as const,
      sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'test' },
      missing: [],
      faces: {
        // 案例 1：g1 有真实中文区分标签「光刃燃枪」→ 自动派生 avg_1014_nearl2_1@g1，且 g0 严格只用 g0 贴图
        avg_1014_nearl2_1: {
          packId: 'avg_1014_nearl2_1',
          groups: [
            {
              groupIndex: 0,
              state: {
                outfit: '常规白甲',
                prop: '无',
                pose: '常规站姿',
                sceneUsage: '日常与正经对话',
                shortLabel: '常规',
              },
              items: [
                {
                  id: 'avg_1014_nearl2_1|0|1$1',
                  coreEmotion: '严肃' as const,
                  faceOccluded: false,
                  nuanceTags: ['冷静'],
                  eyes: 'open' as const,
                  mouth: 'closed' as const,
                  usageContexts: ['日常对话'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.72,
                  visualCue: '常规严肃',
                  reviewStatus: 'auto' as const,
                },
              ],
            },
            {
              groupIndex: 1,
              state: {
                outfit: '铠甲',
                prop: '光刃燃枪',
                pose: '持枪迎战',
                sceneUsage: '战斗拔剑',
                shortLabel: '光刃燃枪',
              },
              items: [
                {
                  // 刻意给 g1 更高置信度 + verified，验证父包 g0 绝不会被 g1 抢走「严肃」
                  id: 'avg_1014_nearl2_1|1|1$2',
                  coreEmotion: '严肃' as const,
                  faceOccluded: false,
                  nuanceTags: ['肃杀'],
                  eyes: 'open' as const,
                  mouth: 'closed' as const,
                  usageContexts: ['战斗'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.99,
                  visualCue: '燃枪严肃',
                  reviewStatus: 'verified' as const,
                },
                {
                  // g1 独有的「生气」绝不能混进父包 g0
                  id: 'avg_1014_nearl2_1|1|3$2',
                  coreEmotion: '生气' as const,
                  faceOccluded: false,
                  nuanceTags: ['怒斥'],
                  eyes: 'open' as const,
                  mouth: 'open_wide' as const,
                  usageContexts: ['战斗'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.98,
                  visualCue: '燃枪怒喝',
                  reviewStatus: 'verified' as const,
                },
              ],
            },
          ],
        },
        // 案例 2：g1 只有占位模板「(形态1)」→ 既不混入 g0，也不暴露无意义 @g1 子形态
        avg_1016_ejya2_1: {
          packId: 'avg_1016_ejya2_1',
          groups: [
            {
              groupIndex: 0,
              state: {
                outfit: '便装',
                prop: '无',
                pose: '正面',
                sceneUsage: '日常',
                shortLabel: '常规',
              },
              items: [
                {
                  id: 'avg_1016_ejya2_1|0|1$1',
                  coreEmotion: '微笑' as const,
                  faceOccluded: false,
                  nuanceTags: ['温柔'],
                  eyes: 'open' as const,
                  mouth: 'smile' as const,
                  usageContexts: ['日常'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.9,
                  visualCue: 'g0 微笑',
                  reviewStatus: 'verified' as const,
                },
              ],
            },
            {
              groupIndex: 1,
              state: {
                outfit: '待标注',
                prop: '待标注',
                pose: '待标注',
                sceneUsage: '待标注',
                shortLabel: '纯烬艾雅法拉(形态1)',
              },
              items: [
                {
                  id: 'avg_1016_ejya2_1|1|2$2',
                  coreEmotion: '惊讶' as const,
                  faceOccluded: false,
                  nuanceTags: ['吃惊'],
                  eyes: 'open' as const,
                  mouth: 'open_wide' as const,
                  usageContexts: ['日常'],
                  evidenceSource: 'visual' as const,
                  confidence: 0.95,
                  visualCue: 'g1 惊讶',
                  reviewStatus: 'verified' as const,
                },
              ],
            },
          ],
        },
      },
    };

    const pkgMultiGroup: RuntimeCatalogPackage = {
      ...TEST_PKG,
      characters: [
        ...TEST_PKG.characters,
        {
          id: 'avg_1014_nearl2_1',
          entityId: 'char_1014_nearl2',
          name: '耀骑士临光',
          role: 'story_default',
          state: '常规',
          freq: 120,
          defaultSprite: '1$1',
        },
        {
          id: 'avg_1016_ejya2_1',
          entityId: 'char_1016_ejya2',
          name: '纯烬艾雅法拉',
          role: 'story_default',
          state: '常规',
          freq: 90,
          defaultSprite: '1$1',
        },
      ],
    };

    const expanded = expandRuntimeCatalogPackage(pkgMultiGroup, { faceEmotions });

    // 1. 父包严格锁死 g0，绝不跨组混选 g1 的高置信度贴图或独有情绪
    expect(expanded.bundle.emotionMap.avg_1014_nearl2_1).toEqual({ 严肃: '1$1' });
    expect(expanded.bundle.emotionMap.avg_1016_ejya2_1).toEqual({ 微笑: '1$1' });

    // 2. 真实标签 g1 自动派生为 avg_1014_nearl2_1@g1，占位标签不派生
    expect(expanded.bundle.emotionMap['avg_1014_nearl2_1@g1']).toEqual({
      严肃: '1$2',
      生气: '3$2',
    });
    expect(expanded.bundle.emotionMap['avg_1016_ejya2_1@g1']).toBeUndefined();
    expect(expanded.bundle.allowedAssets.portraits).toContain('avg_1014_nearl2_1@g1');
    expect(expanded.bundle.allowedAssets.portraits).not.toContain('avg_1016_ejya2_1@g1');

    // 3. 角色检索与引用解析均可精确命中派生形态
    const nearlHits = searchCharacters({ query: '耀骑士临光' }, expanded.bundle.index);
    expect(nearlHits.map((h) => h.id)).toContain('avg_1014_nearl2_1');
    expect(nearlHits.map((h) => h.id)).toContain('avg_1014_nearl2_1@g1');
    expect(expanded.bundle.resolvePortraitRef('耀骑士临光#光刃燃枪')).toBe('avg_1014_nearl2_1@g1');

    // 4. 切形态编译零告警且同角色跨槽切换自动清退旧槽不重影
    const compiled = compileFromAnnotations({
      jsonl: [
        JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_rhodesroom',
            actors: [
              { action: 'enter', slot: 0, portraitId: 'avg_1014_nearl2_1', emotion: '严肃' },
            ],
            speaker: '耀骑士临光',
            text: '卡西米尔的夜晚不会就此沉沦。',
          },
        }),
        JSON.stringify({
          slice: 2,
          op: 'stage.patch',
          payload: {
            actors: [
              { action: 'enter', slot: 2, portraitId: 'avg_1014_nearl2_1@g1', emotion: '生气' },
            ],
            speaker: '耀骑士临光',
            text: '亮出你的武器！',
          },
        }),
      ].join('\n'),
      allowedAssets: expanded.bundle.allowedAssets,
      emotionMap: expanded.bundle.emotionMap,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
    });
    expect(compiled.warnings).toEqual([]);
    expect(compiled.stats.degraded).toBe(0);
    const endState = stageAt(compiled.script.ops, compiled.script.ops.length - 1);
    expect(endState.actors[0]).toBeNull();
    expect(endState.actors[2]?.portraitId).toBe('avg_1014_nearl2_1@g1');
    expect(endState.actors[2]?.expr).toBe('3$2');
  });

  it('议题 1 冻结口径：仅填 bodyNote（不填 bodyCondition）为主生效字段，让位常规体态、唯一时带括号透出且支持精简 5 分类', () => {
    const faceEmotions = FaceEmotionsFileSchema.parse({
      schemaVersion: 3,
      sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'test' },
      missing: [],
      faces: {
        avg_npc_test_bodynote: {
          groups: [
            {
              groupIndex: 0,
              state: {
                outfit: '常规便装',
                prop: '无',
                pose: '站立',
                sceneUsage: '日常对话',
                shortLabel: '常规',
              },
              items: [
                {
                  // 同组同情绪常规体态（置信度刻意更低，检验常规体态依然严格压过仅填 bodyNote 的异态图）
                  id: 'avg_npc_test_bodynote|0|1$1',
                  coreEmotion: '平静',
                  faceOccluded: false,
                  nuanceTags: ['自然', '平淡'],
                  eyes: 'open',
                  mouth: 'closed',
                  usageContexts: ['日常对话'],
                  evidenceSource: 'visual',
                  confidence: 0.78,
                  visualCue: '常规平静',
                  reviewStatus: 'auto',
                },
                {
                  // 仅填 bodyNote、完全不填 bodyCondition → 同样按非正常体态让位常规体态
                  id: 'avg_npc_test_bodynote|0|2$1',
                  coreEmotion: '平静',
                  faceOccluded: false,
                  nuanceTags: ['持械', '戒备'],
                  eyes: 'open',
                  mouth: 'closed',
                  usageContexts: ['警戒'],
                  evidenceSource: 'visual',
                  confidence: 0.99,
                  visualCue: '背武器箱平静',
                  reviewStatus: 'verified',
                  bodyNote: '背武器箱',
                },
                {
                  // 唯一「生气」条目仅填 bodyNote 无 bodyCondition → 透出「生气(背武器箱)」
                  id: 'avg_npc_test_bodynote|0|3$1',
                  coreEmotion: '生气',
                  faceOccluded: false,
                  nuanceTags: ['厉声', '戒备'],
                  eyes: 'narrowed',
                  mouth: 'open_wide',
                  usageContexts: ['冲突'],
                  evidenceSource: 'visual',
                  confidence: 0.94,
                  visualCue: '背武器箱生气',
                  reviewStatus: 'verified',
                  bodyNote: '背武器箱',
                },
                {
                  // 校验新精简分类 injured / armed_or_prop 均被 Schema 接受且兜底中文准确
                  id: 'avg_npc_test_bodynote|0|4$1',
                  coreEmotion: '痛苦',
                  faceOccluded: false,
                  nuanceTags: ['吃痛', '咬牙'],
                  eyes: 'narrowed',
                  mouth: 'frown',
                  usageContexts: ['受伤'],
                  evidenceSource: 'visual',
                  confidence: 0.92,
                  visualCue: '负伤吃痛',
                  reviewStatus: 'verified',
                  bodyCondition: 'injured',
                },
                {
                  id: 'avg_npc_test_bodynote|0|5$1',
                  coreEmotion: '严肃',
                  faceOccluded: false,
                  nuanceTags: ['拔剑', '沉着'],
                  eyes: 'open',
                  mouth: 'closed',
                  usageContexts: ['迎战'],
                  evidenceSource: 'visual',
                  confidence: 0.91,
                  visualCue: '持械严肃',
                  reviewStatus: 'verified',
                  bodyCondition: 'armed_or_prop',
                },
              ],
            },
          ],
        },
      },
    });

    const pkgBodyNote: RuntimeCatalogPackage = {
      ...TEST_PKG,
      characters: [
        ...TEST_PKG.characters,
        {
          id: 'avg_npc_test_bodynote',
          entityId: 'npc_test_bodynote',
          name: '测试角色',
          role: 'story_default',
          state: '常规',
          freq: 30,
        },
      ],
    };
    const expanded = expandRuntimeCatalogPackage(pkgBodyNote, { faceEmotions });

    // 1. 「平静」选中常规体态 1$1（不被高置信度 bodyNote-only 抢占），无括号备注
    expect(expanded.bundle.emotionMap.avg_npc_test_bodynote?.平静).toBe('1$1');
    expect(expanded.bundle.emotionNotes.avg_npc_test_bodynote?.平静).toBeUndefined();
    // 2. 仅填 bodyNote 的「生气」与新枚举 injured / armed_or_prop 全部精准透出括号提醒
    expect(expanded.bundle.emotionMap.avg_npc_test_bodynote?.生气).toBe('3$1');
    expect(expanded.bundle.emotionNotes.avg_npc_test_bodynote?.生气).toBe('背武器箱');
    expect(expanded.bundle.emotionNotes.avg_npc_test_bodynote?.痛苦).toBe('受伤');
    expect(expanded.bundle.emotionNotes.avg_npc_test_bodynote?.严肃).toBe('持械/道具');

    const hits = searchCharacters({ query: '测试角色' }, expanded.bundle.index);
    expect(hits[0]?.emotions).toEqual(
      expect.arrayContaining(['平静', '生气(背武器箱)', '痛苦(受伤)', '严肃(持械/道具)']),
    );

    // 3. 导演直抄「生气(背武器箱)」编译零告警命中 3$1
    const compiled = compileFromAnnotations({
      jsonl: JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          actors: [
            {
              action: 'enter',
              slot: 1,
              portraitId: 'avg_npc_test_bodynote',
              emotion: '生气(背武器箱)',
            },
          ],
          speaker: '测试角色',
          text: '站住！',
        },
      }),
      allowedAssets: expanded.bundle.allowedAssets,
      emotionMap: expanded.bundle.emotionMap,
    });
    expect(compiled.warnings).toEqual([]);
    expect(compiled.script.ops).toContainEqual(
      expect.objectContaining({
        op: 'actor.enter',
        portraitId: 'avg_npc_test_bodynote',
        expr: '3$1',
      }),
    );
  });

  it('议题 2：多差分通用 NPC 透出可用表情（含 bodyNote），且晋升为具名角色后自动退路人池防重影', () => {
    const faceEmotions = FaceEmotionsFileSchema.parse({
      schemaVersion: 3,
      sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'test' },
      missing: [],
      faces: {
        avg_npc_092: {
          groups: [
            {
              groupIndex: 0,
              state: {
                outfit: '旧棉袄',
                prop: '无',
                pose: '站立',
                sceneUsage: '日常对话',
                shortLabel: '常规',
              },
              items: [
                {
                  id: 'avg_npc_092|0|avg_npc_092_1',
                  coreEmotion: '平静',
                  faceOccluded: false,
                  nuanceTags: ['苍老', '平静'],
                  eyes: 'open',
                  mouth: 'closed',
                  usageContexts: ['日常'],
                  evidenceSource: 'visual',
                  confidence: 0.92,
                  visualCue: '平静老汉',
                  reviewStatus: 'verified',
                },
                {
                  id: 'avg_npc_092|0|avg_npc_092_2',
                  coreEmotion: '担忧',
                  faceOccluded: false,
                  nuanceTags: ['焦急', '皱眉'],
                  eyes: 'narrowed',
                  mouth: 'frown',
                  usageContexts: ['遇险'],
                  evidenceSource: 'visual',
                  confidence: 0.91,
                  visualCue: '手握木杖担忧',
                  reviewStatus: 'verified',
                  bodyNote: '拄拐杖',
                },
              ],
            },
          ],
        },
      },
    });

    const pkgWithPromoted: RuntimeCatalogPackage = {
      ...TEST_PKG,
      characters: [
        ...TEST_PKG.characters,
        // avg_npc_1729_1 已晋升为具名角色「希尔达」
        {
          id: 'avg_npc_1729_1',
          entityId: 'pack:avg_npc_1729_1',
          name: '希尔达',
          role: 'story_default',
          state: '常规',
          freq: 40,
        },
      ],
    };

    const expanded = expandRuntimeCatalogPackage(pkgWithPromoted, {
      faceEmotions,
      genericNpcSemantics: {
        // 仍残留在旧 generic_npc_semantics.json 里的希尔达 → 必须自动退池去重
        avg_npc_1729_1: {
          region: '维多利亚',
          role: '平民',
          gender: 'female',
          ageGroup: 'youth',
          visualBrief: '维多利亚金发少女',
          keywords: ['希尔达', '少女'],
        },
        // 真·多表情通用路人：乌萨斯老汉 → 保留在路人池且透出表情列表
        avg_npc_092: {
          region: '乌萨斯',
          role: '平民',
          gender: 'male',
          ageGroup: 'elder',
          visualBrief: '穿灰旧大衣的乌萨斯老汉',
          keywords: ['老汉', '乌萨斯', '老人'],
        },
      },
    });

    // 1. 晋升具名的希尔达绝不再出现在通用路人池
    expect(expanded.bundle.genericNpcs.map((n) => n.packId)).toEqual(['avg_npc_092']);
    expect(expanded.bundle.isGenericNpcPortrait('avg_npc_1729_1')).toBe(false);
    expect(expanded.bundle.isGenericNpcPortrait('avg_npc_092')).toBe(true);

    // 2. search_generic_npcs 紧凑结果透出「表情:平静,担忧(拄拐杖)」
    const toolRes = runTool(
      'search_generic_npcs',
      { region: '乌萨斯', keywords: ['老汉'] },
      { index: expanded.bundle.index, context: { history: [], memory: [] } },
    );
    expect(toolRes.ok).toBe(true);
    if (toolRes.ok) {
      const lines = toolRes.result as string[];
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('avg_npc_092');
      expect(lines[0]).toContain('表情:平静,担忧(拄拐杖)');
    }

    // 3. /catalog/generic_npcs.tsv 同样不包含已晋升的希尔达，且包含乌萨斯老汉的表情列
    const vfs = buildDirectorVfs({ bundle: expanded.bundle, includeCatalogTsv: true });
    const state = createVfsToolExecutionState();
    const readRes = runVfsTool('vfs_read', { path: '/catalog/generic_npcs.tsv' }, vfs, state);
    expect(readRes.ok).toBe(true);
    if (readRes.ok) {
      const content = (readRes.result as { content: string }).content;
      expect(content).not.toContain('avg_npc_1729_1');
      expect(content).toContain('avg_npc_092');
      expect(content).toContain('平静,担忧(拄拐杖)');
    }
    vfs.dispose();

    // 4. 阶段一→阶段二通告单同样为多差分路人透出可用表情
    const sheet = parseAndValidateAssetSheet(
      JSON.stringify({
        scenes: [],
        characters: [],
        genericNpcs: [{ role: '乌萨斯老汉', packId: 'avg_npc_092', note: '村口引路' }],
        backgrounds: [],
        bgms: [],
        sfx: [],
      }),
      expanded.bundle,
    );
    const md = formatValidatedAssetSheetMarkdown(sheet);
    expect(md).toContain('avg_npc_092 | 表情: 平静,担忧(拄拐杖) (村口引路)');
  });

  it('通用 NPC 种族权威字典、防穿帮硬过滤、同义词/重名防误杀与零命中安全回退', () => {
    // 1. 校验 36 泰拉人类种族 + 4 安全兜底 = 40，汉字严格按 PRTS 官方写法
    expect(GENERIC_NPC_TERRA_RACES).toHaveLength(36);
    expect(GENERIC_NPC_RACES).toHaveLength(40);
    for (const required of ['札拉克', '阿纳缇', '斐迪亚', '塞拉托', '匹特拉姆', '依特拉', '精灵']) {
      expect(GENERIC_NPC_TERRA_RACES).toContain(required);
    }

    // 2. 同义词与常见错字归一
    expect(normalizeGenericNpcRace('鸟人')).toBe('黎博利');
    expect(normalizeGenericNpcRace('狗耳')).toBe('佩洛');
    expect(normalizeGenericNpcRace('扎拉克')).toBe('札拉克');
    expect(normalizeGenericNpcRace('阿纳提')).toBe('阿纳缇');

    // 3. 构建通用路人语义集（含哥伦比亚黎博利官员外测场景、猫耳侍者、乌萨斯跨族平民、无 race 旧数据）
    const genericSem = tryParseGenericNpcSemanticsFile({
      avg_npc_liberi_lat: {
        region: '拉特兰',
        role: '贵族官员',
        gender: 'male',
        ageGroup: 'adult',
        race: '黎博利',
        visualBrief: '拉特兰羽饰礼服男性官员',
        keywords: ['官员', '礼服', '羽饰'],
      },
      avg_npc_col_plain: {
        region: '哥伦比亚',
        role: '贵族官员',
        gender: 'male',
        ageGroup: 'adult',
        race: '无显著特征',
        visualBrief: '哥伦比亚西装行政官，无显眼兽耳',
        keywords: ['西装', '官员', '行政官'],
      },
      avg_npc_col_mask: {
        region: '哥伦比亚',
        role: '贵族官员',
        gender: 'male',
        ageGroup: 'adult',
        race: '蒙面遮挡',
        visualBrief: '戴面具与礼帽的哥伦比亚神秘官僚',
        keywords: ['面具', '官员', '礼帽'],
      },
      avg_npc_col_perro: {
        region: '哥伦比亚',
        role: '贵族官员',
        gender: 'male',
        ageGroup: 'adult',
        race: '佩洛',
        visualBrief: '长有明显垂耳狗耳的哥伦比亚男官员',
        keywords: ['狗耳', '西装', '官员'],
      },
      avg_npc_col_furry: {
        region: '哥伦比亚',
        role: '贵族官员',
        gender: 'male',
        ageGroup: 'adult',
        race: '兽耳未细分',
        visualBrief: '长有短兽耳的哥伦比亚西装官僚',
        keywords: ['兽耳', '官员'],
      },
      avg_npc_col_drone: {
        region: '哥伦比亚',
        role: '贵族官员',
        gender: 'unknown',
        ageGroup: 'unknown',
        race: '非人形',
        visualBrief: '哥伦比亚自动办公机械终端',
        keywords: ['机械', '终端', '官员'],
      },
      avg_npc_feline_waiter: {
        region: '维多利亚',
        role: '商贩工人',
        gender: 'female',
        ageGroup: 'youth',
        race: '菲林',
        visualBrief: '戴领结的菲林猫耳女侍者',
        keywords: ['侍者', '服务员', '猫耳'],
      },
      avg_npc_ursus_feline_civ: {
        region: '乌萨斯',
        role: '平民',
        gender: 'female',
        ageGroup: 'adult',
        race: '菲林',
        visualBrief: '穿厚棉袄的乌萨斯普通菲林市民',
        keywords: ['市民', '棉袄'],
      },
      avg_npc_ursus_bear_civ: {
        region: '乌萨斯',
        role: '平民',
        gender: 'male',
        ageGroup: 'adult',
        race: '乌萨斯',
        visualBrief: '身形魁梧的乌萨斯熊族市民',
        keywords: ['市民', '大衣'],
      },
      avg_npc_legacy_untagged: {
        region: '通用',
        role: '平民',
        gender: 'male',
        ageGroup: 'adult',
        visualBrief: '未标种族字段的旧数据路人',
        keywords: ['路人'],
      },
    });
    expect(genericSem).not.toBeNull();

    const expanded = expandRuntimeCatalogPackage(TEST_PKG, {
      genericNpcSemantics: genericSem,
    });
    const ctx = { history: [], memory: [] };

    // 4. 外测真实场景：哥伦比亚黎博利男性贵族官员
    const liberiHits = searchGenericNpcs(
      { region: '哥伦比亚', role: '贵族官员', gender: 'male', race: '黎博利' },
      expanded.bundle.index,
    );
    const liberiIds = liberiHits.map((h) => h.packId);
    expect(liberiIds[0]).toBe('avg_npc_liberi_lat');
    expect(liberiIds).toContain('avg_npc_col_plain');
    expect(liberiIds).toContain('avg_npc_col_mask');
    expect(liberiIds).not.toContain('avg_npc_col_perro');
    expect(liberiIds).not.toContain('avg_npc_col_furry');
    expect(liberiIds).not.toContain('avg_npc_col_drone');

    // 5. 忘传 race 但 keywords 含 ['猫耳', '侍者'] 自动触发菲林防穿帮
    const autoFelineHits = searchGenericNpcs({ keywords: ['猫耳', '侍者'] }, expanded.bundle.index);
    const autoFelineIds = autoFelineHits.map((h) => h.packId);
    expect(autoFelineIds[0]).toBe('avg_npc_feline_waiter');
    expect(autoFelineIds).not.toContain('avg_npc_col_perro');
    expect(autoFelineIds).not.toContain('avg_npc_liberi_lat');
    expect(autoFelineIds).not.toContain('avg_npc_col_drone');

    // 6. 国家与种族重名防误杀：region='乌萨斯', role='平民' 不把非熊族乌萨斯平民过滤掉
    const ursusCivHits = searchGenericNpcs(
      { region: '乌萨斯', role: '平民' },
      expanded.bundle.index,
    );
    const ursusCivIds = ursusCivHits.map((h) => h.packId);
    expect(ursusCivIds).toContain('avg_npc_ursus_feline_civ');
    expect(ursusCivIds).toContain('avg_npc_ursus_bear_civ');

    // 7. 罕见种族零命中回退：suggestions 严禁含冲突异族，且 hint 提示安全兜底与 portraitId: null
    const rarePoolIndex = {
      ...expanded.bundle.index,
      genericNpcs: (expanded.bundle.index.genericNpcs ?? []).filter(
        (n) => n.packId === 'avg_npc_col_perro' || n.packId === 'avg_npc_col_drone',
      ),
    };
    const rareRes = runTool(
      'search_generic_npcs',
      { region: '哥伦比亚', role: '贵族官员', race: '麒麟' },
      { index: rarePoolIndex, context: ctx },
    );
    expect(rareRes.ok).toBe(true);
    if (rareRes.ok) {
      const payload = rareRes.result as {
        hits: unknown[];
        suggestions: string[];
        hint: string;
      };
      expect(payload.hits).toEqual([]);
      expect(payload.suggestions).toEqual([]);
      expect(payload.hint).toContain('蒙面遮挡/无显著特征');
      expect(payload.hint).toContain('portraitId: null');
    }

    // 8. 紧凑输出含 race 列（无 race 时输出 -）与 /catalog/generic_npcs.tsv 含 race 列
    const compactRes = runTool(
      'search_generic_npcs',
      { region: '哥伦比亚', role: '贵族官员', gender: 'male', race: '黎博利' },
      { index: expanded.bundle.index, context: ctx },
    );
    expect(compactRes.ok).toBe(true);
    if (compactRes.ok) {
      const lines = compactRes.result as string[];
      expect(lines[0]).toBe(
        'avg_npc_liberi_lat | 拉特兰 | 贵族官员 | male | 黎博利 | 拉特兰羽饰礼服男性官员',
      );
      expect(lines.some((line) => line.includes('| - | 未标种族字段的旧数据路人'))).toBe(true);
    }

    const vfs = buildDirectorVfs({ bundle: expanded.bundle, includeCatalogTsv: true });
    const state = createVfsToolExecutionState();
    const tsvRes = runVfsTool('vfs_read', { path: '/catalog/generic_npcs.tsv' }, vfs, state);
    expect(tsvRes.ok).toBe(true);
    if (tsvRes.ok) {
      const content = (tsvRes.result as { content: string }).content;
      const rows = content.split('\n');
      expect(rows[0]).toBe(
        'packId\tregion\trole\tgender\tageGroup\trace\tvisualBrief\tkeywords\temotions',
      );
      expect(content).toContain(
        'avg_npc_liberi_lat\t拉特兰\t贵族官员\tmale\tadult\t黎博利\t拉特兰羽饰礼服男性官员',
      );
    }
    vfs.dispose();
  });
});
