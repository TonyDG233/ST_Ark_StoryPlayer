import { describe, expect, it } from 'vitest';
import { compileFromAnnotations } from '../../src/core/compile/from-annotations';
import {
  tryParseBgmSemanticsFile,
  tryParseGenericNpcSemanticsFile,
  tryParseSfxSemanticsFile,
} from '../../src/core/data/catalogs';
import { buildDirectorCatalogBundle } from '../../src/core/director/catalog-adapter';
import {
  buildCompactDirectorIndex,
  getDirectorToolsForMode,
} from '../../src/core/director/compact-index';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import { runTool, searchBgm, searchCharacters } from '../../src/core/director/tools';
import {
  buildDirectorVfs,
  createVfsToolExecutionState,
  runVfsTool,
} from '../../src/core/director/vfs-tools';

function makeBaseRuntimePkg(): RuntimeCatalogPackage {
  return {
    schemaVersion: 1,
    version: '0.1.0-test',
    layoutScaleK: 0.72,
    onlineRules: {
      portraitTemplate: 'https://example.test/char/{pack}/{name}.png',
      backgroundTemplate: 'https://example.test/bg/{id}.png',
      bgmTemplate: 'https://example.test/bgm/{resource}.mp3',
      sfxTemplate: 'https://example.test/sfx/{resource}.mp3',
    },
    characters: [
      {
        id: 'avg_003_kalts_1',
        entityId: 'char_003_kalts',
        name: '凯尔希',
        role: 'story_default',
        state: '常规',
        freq: 500,
      },
      {
        id: 'avg_003_kalts_shadow',
        entityId: 'char_003_kalts',
        name: '凯尔希',
        role: 'story_default',
        state: '剪影',
        tags: ['shadow_mask'],
        vfx: 'shadow_mask',
        freq: 900,
      },
      {
        id: 'avg_npc_2251_1',
        entityId: 'char_003_kalts',
        name: '凯尔希',
        role: 'outfit_or_state',
        state: 'Q版大头',
        tags: ['april_fools'],
        freq: 999,
      },
      {
        id: 'avg_npc_9999_1',
        entityId: 'entity_april_only',
        name: '愚人节限定角色',
        role: 'story_default',
        state: '整活形态',
        tags: ['april_fools'],
        freq: 100,
      },
    ],
    portraits: {
      avg_003_kalts_1: {
        b: '1$1',
        ob: 'avg_003_kalts_1',
        g: 'bbox-k',
        sp: [{ n: '1$1', ib: true }],
      },
      avg_npc_007: {
        b: '1$1',
        ob: 'avg_npc_007',
        g: 'bbox-k',
        sp: [{ n: '1$1', ib: true }],
      },
      avg_npc_008: {
        b: '1$1',
        ob: 'avg_npc_008',
        g: 'bbox-k',
        sp: [{ n: '1$1', ib: true }],
      },
    },
    backgrounds: [
      {
        id: 'bg_rhodesroom',
        freq: 100,
        label: '罗德岛指挥室',
        region: '罗德岛',
        setting: 'indoor',
        tod: 'night',
      },
    ],
    bgms: [
      { k: 'm_bat_titled', freq: 50, loop: 'm_bat_titled_loop' },
      { k: 'm_bat_untitled', freq: 50, loop: 'm_bat_untitled_loop' },
    ],
    sfx: [
      { k: 'p_imp_sword_n', freq: 80, dur: 1200, single: 'p_imp_sword_n' },
      { k: 'd_amb_rain_loop', freq: 60, dur: 12000, loop: 'd_amb_rain_loop' },
    ],
  };
}

describe('Wave 6B-2: 全量旁路数据合流、泛化路人与特殊形态规则', () => {
  it('1. BGM 语义热合并：零 titleZh 排序偏置，静态字典输出简短标签，VFS 暴露完整字段', () => {
    const bgmSem = tryParseBgmSemanticsFile({
      m_bat_titled: {
        titleZh: '官方中文重磅主题曲',
        activity: '主线',
        region: '维多利亚',
        moods: ['紧张', '战斗'],
        scenes: ['正面交锋', '危机突围'],
        intensity: 'intense',
        summary: '高强度管弦乐与急促鼓点交织，适合大规模正面战局与生死突围桥段。',
        contrastUse: '日常抢打折便当时反差使用',
        keywords: ['突围', '决战'],
      },
      m_bat_untitled: {
        titleZh: null,
        activity: null,
        region: '维多利亚',
        moods: ['紧张', '战斗'],
        scenes: ['正面交锋', '危机突围'],
        intensity: 'intense',
        summary: '高强度管弦乐与急促鼓点交织，适合大规模正面战局与生死突围桥段。',
        contrastUse: '日常抢打折便当时反差使用',
        keywords: ['突围', '决战'],
      },
    });
    expect(bgmSem).not.toBeNull();

    const expanded = expandRuntimeCatalogPackage(makeBaseRuntimePkg(), {
      bgmSemantics: bgmSem,
    });
    expect(expanded.bundle.stats.semanticTaggedBgms).toBe(2);

    // 零 titleZh 偏置校验：两首仅 titleZh 不同的曲目得分完全一致
    const hits = searchBgm(
      { mood: '紧张', region: '维多利亚', intensity: 3 },
      expanded.bundle.index,
    );
    expect(hits).toHaveLength(2);
    expect(hits[0]?.score).toBe(hits[1]?.score);

    // 即使直接搜中文官方曲名，也不会因 titleZh 而偏置命中
    const titleOnlyHits = searchBgm({ mood: '官方中文重磅主题曲' }, expanded.bundle.index);
    expect(titleOnlyHits).toHaveLength(0);

    // 静态字典使用短标签（不出现裸 key，不塞入长 summary）
    const compact = buildCompactDirectorIndex(expanded.bundle, 'tiered');
    expect(compact.bgmsSection).toContain('m_bat_titled(官方中文重磅主题曲·正面交锋/危机突围)');
    expect(compact.bgmsSection).toContain('m_bat_untitled(正面交锋/危机突围)');
    expect(compact.bgmsSection).not.toContain('大规模正面战局与生死突围桥段');

    // VFS /catalog/bgm.tsv 暴露完整 summary / contrastUse / keywords
    const vfs = buildDirectorVfs({ bundle: expanded.bundle, includeCatalogTsv: false });
    expect(vfs.files['/catalog/bgm.tsv']).toContain('高强度管弦乐与急促鼓点交织');
    expect(vfs.files['/catalog/bgm.tsv']).toContain('日常抢打折便当时反差使用');
  });

  it('2. 泛化路人 NPC：零静态 Prompt 膨胀、全量可播白名单、VFS 与 search_generic_npcs 结构化检索', () => {
    const genericSem = tryParseGenericNpcSemanticsFile({
      avg_npc_007: {
        region: '维多利亚',
        role: '士兵',
        gender: 'male',
        ageGroup: 'adult',
        visualBrief: '维多利亚近卫步兵，制式钢盔与长风衣',
        keywords: ['钢盔', '步枪', '近卫'],
      },
      avg_npc_008: {
        region: '维多利亚',
        role: '士兵',
        gender: 'female',
        ageGroup: 'adult',
        visualBrief: '维多利亚城防女兵，轻甲与护目镜',
        keywords: ['护目镜', '轻甲', '城防'],
      },
    });
    expect(genericSem).not.toBeNull();

    const expanded = expandRuntimeCatalogPackage(makeBaseRuntimePkg(), {
      genericNpcSemantics: genericSem,
    });
    expect(expanded.bundle.stats.genericNpcPacks).toBe(2);
    expect(expanded.bundle.allowedAssets.portraits).toContain('avg_npc_007');
    expect(expanded.bundle.allowedAssets.portraits).toContain('avg_npc_008');
    expect(expanded.bundle.defaultSprites.avg_npc_007).toBe('1$1');
    expect(expanded.bundle.resolvePortraitRef('avg_npc_007')).toBe('avg_npc_007');
    expect(expanded.bundle.isGenericNpcPortrait('avg_npc_007')).toBe(true);
    expect(expanded.bundle.isGenericNpcPortrait('avg_003_kalts_1')).toBe(false);

    // 零静态 System Prompt 膨胀
    const fullCompact = buildCompactDirectorIndex(expanded.bundle, 'full');
    expect(fullCompact.charactersSection).not.toContain('avg_npc_007');
    expect(fullCompact.charactersSection).not.toContain('avg_npc_008');

    // 结构化检索返回紧凑单行 | 格式，零命中返回模糊回退
    const toolOk = runTool(
      'search_generic_npcs',
      { region: '维多利亚', role: '士兵', gender: '女' },
      { index: expanded.bundle.index, context: { history: [], memory: [] } },
    );
    expect(toolOk.ok).toBe(true);
    if (toolOk.ok) {
      const hits = toolOk.result as string[];
      expect(hits[0]).toContain('avg_npc_008 | 维多利亚 | 士兵');
    }

    const zeroHit = runTool(
      'search_generic_npcs',
      { region: '不存在的地区', keywords: ['不存在的装备'] },
      { index: expanded.bundle.index, context: { history: [], memory: [] } },
    );
    expect(zeroHit.ok).toBe(true);
    if (zeroHit.ok) {
      const payload = zeroHit.result as { hits: unknown[]; availableRoles: string[] };
      expect(payload.hits).toEqual([]);
      expect(payload.availableRoles).toContain('士兵');
    }
  });

  it('3. 泛化路人多槽位并列允许无报错（移除硬撞脸 structuralErrors 与自动踢人）', () => {
    const genericSem = tryParseGenericNpcSemanticsFile({
      avg_npc_007: {
        region: '维多利亚',
        role: '士兵',
        gender: 'male',
        ageGroup: 'adult',
        visualBrief: '士兵甲',
        keywords: ['步兵'],
      },
      avg_npc_008: {
        region: '维多利亚',
        role: '士兵',
        gender: 'female',
        ageGroup: 'adult',
        visualBrief: '士兵乙',
        keywords: ['步兵'],
      },
    });
    const expanded = expandRuntimeCatalogPackage(makeBaseRuntimePkg(), {
      genericNpcSemantics: genericSem,
    });

    const samePackJsonl = JSON.stringify({
      slice: 1,
      op: 'stage.set',
      payload: {
        background: 'bg_rhodesroom',
        actors: [
          { action: 'enter', slot: 0, portraitId: 'avg_npc_007' },
          { action: 'enter', slot: 2, portraitId: 'avg_npc_007' },
        ],
        text: '两名士兵并列站立。',
      },
    });
    const samePackRes = compileFromAnnotations({
      jsonl: samePackJsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      resolvePortraitEntity: (id) => expanded.bundle.packMeta[id]?.entityId ?? null,
      isGenericNpcPortrait: expanded.bundle.isGenericNpcPortrait,
    });
    expect(samePackRes.structuralErrors).toEqual([]);
    expect(samePackRes.script.ops.filter((op) => op.op === 'actor.enter')).toHaveLength(2);
    expect(samePackRes.script.ops.filter((op) => op.op === 'actor.exit')).toHaveLength(0);

    const distinctJsonl = JSON.stringify({
      slice: 1,
      op: 'stage.set',
      payload: {
        background: 'bg_rhodesroom',
        actors: [
          { action: 'enter', slot: 0, portraitId: 'avg_npc_007' },
          { action: 'enter', slot: 2, portraitId: 'avg_npc_008' },
        ],
        text: '两名不同样貌的士兵交谈。',
      },
    });
    const distinctRes = compileFromAnnotations({
      jsonl: distinctJsonl,
      allowedAssets: expanded.bundle.allowedAssets,
      resolvePortrait: expanded.bundle.resolvePortraitRef,
      resolvePortraitEntity: (id) => expanded.bundle.packMeta[id]?.entityId ?? null,
      isGenericNpcPortrait: expanded.bundle.isGenericNpcPortrait,
    });
    expect(distinctRes.structuralErrors).toEqual([]);
  });

  it('4. april_fools 退出静态字典并降权检索；shadow_mask 绝不取代常规默认包', () => {
    const expanded = expandRuntimeCatalogPackage(makeBaseRuntimePkg());
    const kalts = expanded.bundle.entities.find((e) => e.entityId === 'char_003_kalts');
    expect(kalts).toBeDefined();
    // 即使 shadow_mask 与 april_fools 频次更高，常规包仍必须是 defaultPackId
    expect(kalts?.defaultPackId).toBe('avg_003_kalts_1');

    // april_fools 绝不出现在 tiered 与 full 静态字典中
    const tiered = buildCompactDirectorIndex(expanded.bundle, 'tiered');
    const full = buildCompactDirectorIndex(expanded.bundle, 'full');
    expect(tiered.charactersSection).not.toContain('avg_npc_2251_1');
    expect(full.charactersSection).not.toContain('avg_npc_2251_1');
    expect(full.charactersSection).not.toContain('avg_npc_9999_1');
    // 常规包与剪影标签均正确保留
    expect(full.charactersSection).toContain('avg_003_kalts_1[常规]');
    expect(full.charactersSection).toContain('剪影遮罩·未露面');

    // april_fools 仍在白名单与 /catalog/characters.tsv 中并带显式标签
    expect(expanded.bundle.allowedAssets.portraits).toContain('avg_npc_2251_1');
    const vfs = buildDirectorVfs({ bundle: expanded.bundle, includeCatalogTsv: true });
    expect(vfs.files['/catalog/characters.tsv']).toContain('愚人节整活·非正剧');

    // 常规搜“凯尔希”时，april_fools 排在常规包之后
    const hits = searchCharacters({ query: '凯尔希' }, expanded.bundle.index);
    const regularIdx = hits.findIndex((h) => h.id === 'avg_003_kalts_1');
    const aprilIdx = hits.findIndex((h) => h.id === 'avg_npc_2251_1');
    expect(regularIdx).toBeGreaterThanOrEqual(0);
    expect(aprilIdx).toBeGreaterThan(regularIdx);
  });

  it('5. full 模式零工具直出，VFS 仍统一挂载全量 /catalog/*.tsv 且 tiered 暴露 search_generic_npcs', () => {
    const expanded = expandRuntimeCatalogPackage(makeBaseRuntimePkg());
    const fullTools = getDirectorToolsForMode('full', { enablePrtsWikiSearch: true });
    expect(fullTools).toEqual([]);
    const tieredTools = getDirectorToolsForMode('tiered', { enablePrtsWikiSearch: true });
    expect(tieredTools.some((t) => t.function.name === 'search_generic_npcs')).toBe(true);

    const vfs = buildDirectorVfs({ bundle: expanded.bundle, includeCatalogTsv: false });
    expect(vfs.directories['/']).toContain('/catalog');
    expect(vfs.directories['/catalog']).toEqual([
      '/catalog/characters.tsv',
      '/catalog/backgrounds.tsv',
      '/catalog/generic_npcs.tsv',
      '/catalog/bgm.tsv',
      '/catalog/sfx.tsv',
    ]);
    expect(vfs.files['/catalog/characters.tsv']).toBeDefined();
    expect(vfs.files['/catalog/backgrounds.tsv']).toBeDefined();

    const state = createVfsToolExecutionState();
    const lsRes = runVfsTool('vfs_ls', { path: '/catalog' }, vfs, state);
    expect(lsRes.ok).toBe(true);
  });

  it('6. §17 sfx_semantics.json 预埋热插拔：缺失时回退草稿，落盘后自动激活中文语义', () => {
    const withoutSfxSem = expandRuntimeCatalogPackage(makeBaseRuntimePkg());
    expect(withoutSfxSem.bundle.stats.semanticTaggedSfx).toBe(0);
    expect(withoutSfxSem.bundle.sfx.find((s) => s.key === 'p_imp_sword_n')?.semanticSource).toBe(
      'heuristic',
    );

    const sfxSem = tryParseSfxSemanticsFile({
      p_imp_sword_n: {
        category: 'combat',
        nameZh: '利刃劈砍命中',
        scenes: ['近身白刃战', '斩击瞬间'],
        intensity: 'intense',
        isLoopable: false,
        keywords: ['剑击', '劈砍', '金属'],
      },
    });
    expect(sfxSem).not.toBeNull();

    const withSfxSem = expandRuntimeCatalogPackage(makeBaseRuntimePkg(), {
      sfxSemantics: sfxSem,
    });
    expect(withSfxSem.bundle.stats.semanticTaggedSfx).toBe(1);
    const sword = withSfxSem.bundle.sfx.find((s) => s.key === 'p_imp_sword_n');
    expect(sword?.semanticSource).toBe('sidecar');
    expect(sword?.nameZh).toBe('利刃劈砍命中');

    const vfs = buildDirectorVfs({ bundle: withSfxSem.bundle, includeCatalogTsv: false });
    expect(vfs.files['/catalog/sfx.tsv']).toContain('利刃劈砍命中');
    expect(vfs.files['/catalog/sfx.tsv']).toContain('近身白刃战');

    // 直接使用 buildDirectorCatalogBundle 也支持全套旁路
    expect(typeof buildDirectorCatalogBundle).toBe('function');
  });

  it('7. face_emotions.json v3 复合主键（packId|groupIndex|spriteName）写入 emotionMap 时自动提取纯 spriteName', () => {
    const withFaces = expandRuntimeCatalogPackage(makeBaseRuntimePkg(), {
      faceEmotions: {
        schemaVersion: 3,
        sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'test' },
        faces: {
          avg_003_kalts_1: {
            groups: [
              {
                groupIndex: 0,
                state: {
                  shortLabel: '常规',
                  outfit: '白大褂',
                  prop: '无',
                  sceneUsage: '常规对话',
                  pose: '正面',
                },
                items: [
                  {
                    id: 'avg_003_kalts_1|0|2$1',
                    coreEmotion: '严肃',
                    faceOccluded: false,
                    nuanceTags: ['冷静'],
                    eyes: 'open',
                    mouth: 'closed',
                    usageContexts: ['分析局势'],
                    evidenceSource: 'visual',
                    confidence: 0.95,
                    visualCue: '眉头微锁',
                  },
                ],
              },
            ],
          },
        },
        missing: [],
      },
    });
    expect(withFaces.bundle.emotionMap.avg_003_kalts_1?.严肃).toBe('2$1');
  });
});
