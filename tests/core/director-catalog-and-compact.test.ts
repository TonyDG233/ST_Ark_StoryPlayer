import { describe, expect, it } from 'vitest';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import {
  type BackgroundCatalogFile,
  type BgmCatalogFile,
  type CharacterCatalogFile,
  type FaceEmotionsFile,
  tryParseBackgroundSemanticsFile,
} from '../../src/core/data/catalogs';
import { buildDirectorCatalogBundle } from '../../src/core/director/catalog-adapter';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  extractCompressedStageSnapshot,
} from '../../src/core/director/compact-index';
import {
  clampMaxToolTurns,
  INITIAL_DIRECTOR_STATE,
  MAX_ALLOWED_TOOL_TURNS,
  nextAfterModel,
  nextAfterTools,
} from '../../src/core/director/loop';
import { runTool } from '../../src/core/director/tools';
import { stageAt } from '../../src/core/stage/stage-at';

function makeSyntheticSources(): {
  characters: CharacterCatalogFile;
  backgrounds: BackgroundCatalogFile;
  bgms: BgmCatalogFile;
  faceEmotions: FaceEmotionsFile;
} {
  const baseChar = {
    nameSource: 'prts-wiki' as const,
    nameStatus: 'mapped' as const,
    aliases: [],
    extraAliases: [],
    archetypeTags: [],
    observedSpeakers: [],
    charId: 'char_002_amiya',
    baseCharId: 'char_002_amiya',
    alterGroupId: null,
    alterGroup: [],
    form: 'base' as const,
    isAlter: false,
    forms: [],
    defaultPack: 'char_002_amiya_1',
    packPath: '4_visual_assets/characters/char_002_amiya_1',
    chapters: ['obt/main_01'],
    sortIndex: 0,
    mappingReason: 'prts:exact',
    sprites: [{ name: '1$1', alias: '', alpha: null, isWholeBody: true }],
    entityId: 'char_002_amiya',
    canonicalName: '阿米娅',
    isGenericNpc: false,
  };

  const characters: CharacterCatalogFile = {
    schemaVersion: 8,
    characters: {
      char_002_amiya_1: {
        ...baseChar,
        name: '阿米娅',
        frequency: 500,
        packRole: 'story_default',
        stateLabel: '常规',
      },
      avg_1037_amiya3_1: {
        ...baseChar,
        name: '阿米娅',
        form: 'alter',
        isAlter: true,
        frequency: 120,
        packRole: 'alter',
        stateLabel: '升变（医疗）',
      },
      avg_npc_1295_1: {
        ...baseChar,
        name: '阿米娅',
        frequency: 35,
        packRole: 'young_or_past',
        stateLabel: null,
      },
      avg_003_kalts_1: {
        ...baseChar,
        charId: 'char_003_kalts',
        baseCharId: 'char_003_kalts',
        entityId: 'char_003_kalts',
        canonicalName: '凯尔希',
        name: '凯尔希',
        aliases: ['老猫'],
        defaultPack: 'avg_003_kalts_1',
        packPath: '4_visual_assets/characters/avg_003_kalts_1',
        frequency: 420,
        packRole: 'story_default',
        stateLabel: '常规',
      },
    },
    entities: {
      char_002_amiya: {
        canonicalName: '阿米娅',
        packs: ['char_002_amiya_1', 'avg_1037_amiya3_1', 'avg_npc_1295_1'],
        packRoles: {
          char_002_amiya_1: 'story_default',
          avg_1037_amiya3_1: 'alter',
          avg_npc_1295_1: 'young_or_past',
        },
      },
      char_003_kalts: {
        canonicalName: '凯尔希',
        packs: ['avg_003_kalts_1'],
        packRoles: { avg_003_kalts_1: 'story_default' },
      },
    },
    missing: [],
    sourceVersion: {
      counts: {},
      hubs: 'deadbeef',
      stories: { fileCount: 1, sha256: 'abc', totalBytes: 100 },
    },
  };

  const backgrounds: BackgroundCatalogFile = {
    schemaVersion: 1,
    backgrounds: {
      bg_rhodesroom: {
        kind: 'scene',
        availability: 'local+online',
        frequency: 260,
        group: 'avg_bkg_rhodes',
      },
      bg_victoria_street_n: {
        kind: 'scene',
        availability: 'local+online',
        frequency: 90,
        group: 'avg_bkg_vic',
        label: '维多利亚暗巷夜景',
        region: '维多利亚',
        setting: 'outdoor',
        timeOfDay: 'night',
        keywords: ['暗巷', '维多利亚'],
      },
      bg_black: {
        kind: 'solid',
        availability: 'local+online',
        frequency: 500,
      },
    },
    missing: [],
    sourceVersion: { bgDirCount: 2 },
  };

  const bgms: BgmCatalogFile = {
    schemaVersion: 1,
    bgm: {
      m_dia_rhodes_calm: {
        kind: 'bgm',
        availability: 'local+online',
        frequency: 120,
        displayName: '罗德岛日常',
      },
      m_bat_boss_crisis: {
        kind: 'bgm',
        availability: 'local+online',
        frequency: 80,
      },
    },
    sourceVersion: {
      audioBytes: 0,
      audioFileCount: 0,
      avgMaterialsEntries: 0,
      containerIndexEntries: 0,
      duplicateStemCount: 0,
      storyFileCount: 0,
      commands: { playMusic: 0, playSound: 0, stopMusic: 0, stopSound: 0 },
    },
  };

  // 仅部分角色包（char_002_amiya_1）已完成表情打标，avg_003_kalts_1 未打标，用于验证完全解耦。
  const faceEmotions: FaceEmotionsFile = {
    schemaVersion: 3,
    sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'deadbeef' },
    faces: {
      char_002_amiya_1: {
        groups: [
          {
            groupIndex: 0,
            state: {
              outfit: '常规',
              prop: '无',
              pose: '正面',
              sceneUsage: '日常',
              shortLabel: '常规',
            },
            items: [
              {
                id: '1$1',
                coreEmotion: '平静',
                faceOccluded: false,
                nuanceTags: ['平静', '克制'],
                eyes: 'open',
                mouth: 'closed',
                usageContexts: ['对话'],
                evidenceSource: 'visual',
                confidence: 0.95,
                visualCue: '平视闭口',
                reviewStatus: 'verified',
              },
              {
                id: '2$1',
                coreEmotion: '微笑',
                faceOccluded: false,
                nuanceTags: ['微笑', '温和'],
                eyes: 'open',
                mouth: 'smile',
                usageContexts: ['鼓励'],
                evidenceSource: 'visual',
                confidence: 0.96,
                visualCue: '嘴角上扬',
                reviewStatus: 'verified',
              },
            ],
          },
        ],
      },
    },
    missing: [],
  };

  return { characters, backgrounds, bgms, faceEmotions };
}

describe('模块 1：解耦目录适配器与名称/状态/表情优雅降级', () => {
  it('已标包走 13 情绪映射+近邻回退，未标包静默回退标准基准立绘（仅记 info，零污染 warning）', () => {
    const sources = makeSyntheticSources();
    const bundle = buildDirectorCatalogBundle(sources);

    expect(bundle.stats.faceTaggedPacks).toBe(1);
    expect(bundle.resolvePortraitRef('阿米娅')).toBe('char_002_amiya_1');
    expect(bundle.resolvePortraitRef('阿米娅#升变（医疗）')).toBe('avg_1037_amiya3_1');
    expect(bundle.resolvePortraitRef('阿米娅#早年')).toBe('avg_npc_1295_1');
    expect(bundle.resolvePortraitRef('老猫')).toBe('avg_003_kalts_1');

    const jsonl = [
      JSON.stringify({
        slice: 1,
        op: 'stage.set',
        payload: {
          background: 'bg_rhodesroom',
          bgm: 'm_dia_rhodes_calm',
          actors: [
            { action: 'enter', slot: 0, portraitId: '阿米娅', emotion: '开心' },
            { action: 'enter', slot: 2, portraitId: '凯尔希', emotion: '严肃' },
          ],
          focus: 0,
          speaker: '阿米娅',
          text: '博士，欢迎回到罗德岛。',
        },
      }),
    ].join('\n');

    const compiled = compileFromAnnotations({
      jsonl,
      allowedAssets: bundle.allowedAssets,
      emotionMap: bundle.emotionMap,
      resolvePortrait: bundle.resolvePortraitRef,
      silentMissingEmotionMap: true,
    });

    expect(compiled.stats.degraded).toBe(0);
    expect(compiled.warnings).toEqual([]);
    expect(compiled.infos.some((line) => line.includes('尚未完成表情打标'))).toBe(true);
    expect(compiled.infos.some((line) => line.includes('确定性回退至 "微笑"'))).toBe(true);

    // 顺序必须满足：背景/BGM → 角色入场 → focus → 对白停靠
    expect(compiled.script.ops).toEqual([
      { op: 'stage.background', id: 'bg_rhodesroom' },
      { op: 'audio.bgm', key: 'm_dia_rhodes_calm' },
      { op: 'actor.enter', slot: 0, portraitId: 'char_002_amiya_1', expr: '2$1' },
      { op: 'actor.enter', slot: 2, portraitId: 'avg_003_kalts_1' },
      { op: 'actor.focus', slots: [0], dimOthers: true },
      { op: 'text.say', speaker: '阿米娅', text: '博士，欢迎回到罗德岛。' },
    ]);
  });

  it('背景语义优先级：旁路 background_semantics.json > catalog 内嵌语义 > 词根启发式初分', () => {
    const sources = makeSyntheticSources();
    const sidecar = tryParseBackgroundSemanticsFile({
      schemaVersion: 1,
      backgrounds: {
        bg_rhodesroom: {
          label: '罗德岛舰桥宿舍',
          region: '罗德岛',
          indoor: true,
          keywords: ['宿舍', '休息室'],
        },
      },
    });
    expect(sidecar).not.toBeNull();

    const bundle = buildDirectorCatalogBundle({ ...sources, backgroundSemantics: sidecar });
    const rhodes = bundle.backgrounds.find((b) => b.id === 'bg_rhodesroom');
    const victoria = bundle.backgrounds.find((b) => b.id === 'bg_victoria_street_n');
    expect(rhodes?.semanticSource).toBe('sidecar');
    expect(rhodes?.label).toBe('罗德岛舰桥宿舍');
    expect(victoria?.semanticSource).toBe('catalog');
    expect(victoria?.label).toBe('维多利亚暗巷夜景');

    // 工具检索应立即命中旁路中文关键词
    const hit = runTool(
      'search_backgrounds',
      { region: '罗德岛', setting: 'indoor', keywords: ['宿舍'] },
      { index: bundle.index, context: { history: [], memory: [] } },
    );
    expect(hit.ok).toBe(true);
    if (hit.ok) {
      expect((hit.result as Array<{ id: string }>)[0]?.id).toBe('bg_rhodesroom');
    }
  });
});

describe('模块 2：双模式紧凑索引与无状态楼层提示词（KV Cache 友好）', () => {
  it('tiered 与 full 字节序完全确定，不同楼层正文/快照下 System Prompt 逐字一致', () => {
    const bundle = buildDirectorCatalogBundle(makeSyntheticSources());

    const tieredA = buildCompactDirectorIndex(bundle, 'tiered', { maxCharacters: 1 });
    const tieredB = buildCompactDirectorIndex(bundle, 'tiered', { maxCharacters: 1 });
    const full = buildCompactDirectorIndex(bundle, 'full');

    expect(tieredA.text).toBe(tieredB.text);
    expect(tieredA.stats.characterEntities).toBe(1);
    expect(full.stats.characterEntities).toBe(2);
    expect(full.charactersSection).toContain('char_002_amiya_1[常规]');
    expect(full.charactersSection).toContain('avg_1037_amiya3_1[升变（医疗）]');
    expect(full.charactersSection).toContain('avg_npc_1295_1[早年]');

    const snap1 = extractCompressedStageSnapshot(
      stageAt(
        [
          { op: 'stage.background', id: 'bg_rhodesroom' },
          { op: 'audio.bgm', key: 'm_dia_rhodes_calm' },
          { op: 'actor.enter', slot: 1, portraitId: 'avg_1037_amiya3_1' },
        ],
        2,
      ),
      bundle,
    );

    const floor1 = buildDirectorFloorPrompt({
      compactIndex: tieredA,
      prose: '第一楼剧情正文。',
      previousStage: null,
    });
    const floor2 = buildDirectorFloorPrompt({
      compactIndex: tieredA,
      prose: '第二楼剧情正文，继续在室内交谈。',
      previousStage: snap1,
    });

    // 关键 KV Cache 不变量：System Prompt 100% 字节相等，User Prompt 极薄且不拼历史聊天
    expect(floor1.system).toBe(floor2.system);
    expect(floor2.user).toContain('avg_1037_amiya3_1(阿米娅/升变（医疗）)');
    expect(floor2.user).not.toContain('第一楼剧情正文');
    expect(floor2.estimatedUserTokens).toBeLessThan(150);
  });

  it('受控微 Agent 工具轮次支持 1..3 档配置并硬性封顶', () => {
    expect(clampMaxToolTurns(undefined)).toBe(2);
    expect(clampMaxToolTurns(3)).toBe(MAX_ALLOWED_TOOL_TURNS);
    expect(clampMaxToolTurns(99)).toBe(MAX_ALLOWED_TOOL_TURNS);

    let state = nextAfterModel(INITIAL_DIRECTOR_STATE, false, 3);
    state = nextAfterModel(state, true, 3); // turn 1 -> tool_calls
    expect(state.phase).toBe('tool_calls');
    state = nextAfterTools(state, 1, 0);
    state = nextAfterModel(state, false, 3); // observe -> planning
    state = nextAfterModel(state, true, 3); // turn 2 -> tool_calls
    expect(state.phase).toBe('tool_calls');
    state = nextAfterTools(state, 1, 0);
    state = nextAfterModel(state, false, 3); // observe -> planning
    state = nextAfterModel(state, true, 3); // turn 3 -> final (硬封顶)
    expect(state.phase).toBe('final');
  });
});
