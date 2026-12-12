#!/usr/bin/env node

/**
 * 构建期 & 独立命令完整导演提示词审查导出器（`pnpm prompt:dump`）：
 * - 使用 100% 纯合成脱敏样例（绝不含任何真实角色卡正文、官方剧情原文或本机绝对路径）；
 * - 默认按 `d0` 零静态字典模式拼装输出（可用 `--mode full` / `--mode tiered` 切换）；
 * - 末尾直接调用正式 `dist/tavernhelper/index.js` 运行时工具与内存 VFS / DraftBeatStore，
 *   输出 100% 真实同源的「各工具实测查询返回案例」（纯本地内存执行，零 LLM 费用）；
 * - 输出至 gitignored 目录：`reference/prompt_preview/director_prompt_preview.txt`。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const outFile = path.join(rootDir, 'reference', 'prompt_preview', 'director_prompt_preview.txt');

const SYNTHETIC_SAMPLE_FLOOR = [
  '<think>',
  '这一段是模型内部推演：确认当前位于罗德岛舰桥，雨夜氛围，阿米娅与凯尔希正在商议维多利亚前线异常。',
  '</think>',
  '',
  '深夜的罗德岛舰桥只剩下战术终端的冷光。窗外细雨顺着装甲舷窗滑落，将远方的乌云映得微暗。',
  '凯尔希站在全息沙盘前，目光停留在维多利亚边境那道不断闪烁的红色警戒线上：“监测站的回传数据已经复核完毕，异常源石读数比昨夜又抬升了三成。博士，如果现在不派出一支轻装侦察小队前出核实，等风暴彻底压下来，我们就只能被动应对了。”',
  '阿米娅轻轻握紧手里的战术平板，抬起头望向你，语气既克制又坚定：“我已经通知了医疗组和后勤通道待命。只要博士下达指令，我们随时可以出发。”',
  '',
  '<StatusPlaceHolderImpl/>',
  '<current_event>地点：罗德岛舰桥 | 时间：深夜·小雨 | 在场：凯尔希、阿米娅、博士 | 局势：前线预警</current_event>',
  '',
  '<options>',
  '1. 同意凯尔希的方案，立刻派出轻装侦察小队。',
  '2. 先让阿米娅复核气象与源石浓度，天亮前再定夺。',
  '3. 亲自随队前往前沿观测站确认情况。',
  '</options>',
].join('\n');

const SYNTHETIC_SAMPLE_PREV_STAGE = {
  backgroundId: 'bg_rhodesroom',
  bgmKey: 'm_sys_tech',
  actors: [
    { slot: 0, portraitId: 'avg_003_kalts_1', name: '凯尔希', stateLabel: '常规' },
    { slot: 2, portraitId: 'char_002_amiya_1', name: '阿米娅', stateLabel: '常规' },
  ],
};

const SYNTHETIC_SAMPLE_SCRATCHPAD =
  '【场景时间】罗德岛本舰指挥舱，深夜小雨。【在场与近期角色】凯尔希(avg_003_kalts_1 常规)、阿米娅(char_002_amiya_1 常规)。【导演备忘】整体保持克制冷峻的战术汇报基调，暂不切高燃战斗曲。';

const SYNTHETIC_SAMPLE_RECENT_ASSETS = {
  backgrounds: ['bg_rhodesroom', 'bg_corridor'],
  portraitPacks: ['avg_003_kalts_1', 'char_002_amiya_1'],
  lastSpeaker: '凯尔希',
  lastLineExcerpt: '“把三号观测站的最新回传频谱调出来。”',
};

const SYNTHETIC_SAMPLE_VARIABLES = {
  display_data: {
    location: '罗德岛舰桥',
    time: '深夜·小雨',
    present: ['凯尔希', '阿米娅', '博士'],
    current_event: '前线源石读数预警',
  },
};

function parseCliMode(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--mode' && argv[i + 1]) {
      return argv[i + 1] === 'full' ? 'full' : argv[i + 1] === 'tiered' ? 'tiered' : 'd0';
    }
    if (argv[i]?.startsWith('--mode=')) {
      const m = argv[i].slice('--mode='.length);
      return m === 'full' ? 'full' : m === 'tiered' ? 'tiered' : 'd0';
    }
  }
  return 'd0';
}

async function readOptionalJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function buildRealToolExamplesSection(mod, bundle, promptObj) {
  const toolDeps = {
    index: bundle.index,
    context: {
      recentLines: ['凯尔希：“把三号观测站的最新回传频谱调出来。”'],
      stage: SYNTHETIC_SAMPLE_PREV_STAGE,
      variables: SYNTHETIC_SAMPLE_VARIABLES,
    },
  };

  const vfs = mod.buildDirectorVfs({
    bundle,
    includeCatalogTsv: true,
    currentFloorMarkdown: promptObj.pretag.formattedCurrentFloorVfs,
    recentFloors: [
      {
        mesId: 1,
        isUser: false,
        speaker: '凯尔希',
        text: '“把三号观测站的最新回传频谱调出来。”',
      },
    ],
    currentMesId: 2,
  });

  const cases = [];
  const recordCase = (id, title, toolName, args, rawOutput) => {
    cases.push({ id, title, toolName, args, rawOutput });
  };

  try {
    // 1. search_characters：多形态别名命中
    {
      const args = { query: '拉芙希妮' };
      recordCase(
        '5.1',
        'search_characters — 多形态别名检索命中（含别名展开与立绘状态标签）',
        'search_characters',
        args,
        mod.runTool('search_characters', args, toolDeps),
      );
    }

    // 2. search_characters：零命中模糊候选回退
    {
      const args = { query: '阿米亚亚' };
      recordCase(
        '5.2',
        'search_characters — 零命中容错回退（searchedScope + fuzzy suggestions）',
        'search_characters',
        args,
        mod.runTool('search_characters', args, toolDeps),
      );
    }

    // 3. search_backgrounds：区域+关键词检索
    {
      const args = { region: '维多利亚', keywords: ['村'] };
      recordCase(
        '5.3',
        'search_backgrounds — 区域+关键词场景背景检索',
        'search_backgrounds',
        args,
        mod.runTool('search_backgrounds', args, toolDeps),
      );
    }

    // 4. search_bgm：情绪/强度检索（295 首中文语义，零 titleZh 偏置）
    {
      const args = { mood: '紧张 战斗', intensity: 3 };
      recordCase(
        '5.4',
        'search_bgm — 情绪与强度检索（295 首 BGM 中文语义）',
        'search_bgm',
        args,
        mod.runTool('search_bgm', args, toolDeps),
      );
    }

    // 5. search_generic_npcs：结构化路人 NPC 检索（526 包）
    {
      const args = { region: '维多利亚', role: '士兵' };
      recordCase(
        '5.5',
        'search_generic_npcs — 结构化泛化路人 NPC 检索（526 路人包，紧凑单行格式）',
        'search_generic_npcs',
        args,
        mod.runTool('search_generic_npcs', args, toolDeps),
      );
    }

    // 5b. search_sfx：批量中文 SFX 语义检索（支持 queries 一次查多组）
    {
      const args = { queries: ['爆炸', '脚步'] };
      recordCase(
        '5.5b',
        'search_sfx — 批量中文 SFX 语义检索（支持 queries 批量查询 + 紧凑单行格式）',
        'search_sfx',
        args,
        mod.runTool('search_sfx', args, toolDeps),
      );
    }

    // 6. vfs_grep：/catalog/sfx.tsv 中文 SFX 语义检索（热激活 fb3fba6）
    {
      const vfsState = mod.createVfsToolExecutionState();
      const args = { path: '/catalog/sfx.tsv', pattern: '爆炸', maxMatches: 8 };
      recordCase(
        '5.6',
        'vfs_grep — /catalog/sfx.tsv 中文 SFX 语义检索（热激活全量 SFX 语义）',
        'vfs_grep',
        args,
        mod.runVfsTool('vfs_grep', args, vfs, vfsState),
      );
    }

    // 7. vfs_grep：/catalog/bgm.tsv 全量 BGM 语义详情（含 contrastUse）
    {
      const vfsState = mod.createVfsToolExecutionState();
      const args = { path: '/catalog/bgm.tsv', pattern: '反差', maxMatches: 6 };
      recordCase(
        '5.7',
        'vfs_grep — /catalog/bgm.tsv 完整 BGM 语义与反差用法检索',
        'vfs_grep',
        args,
        mod.runVfsTool('vfs_grep', args, vfs, vfsState),
      );
    }

    // 8. vfs_read：/docs/effectors.md 完整效果器手册片段
    {
      const vfsState = mod.createVfsToolExecutionState();
      const args = { path: '/docs/effectors.md', startLine: 1, lineCount: 35 };
      recordCase(
        '5.8',
        'vfs_read — /docs/effectors.md 完整效果器手册按需读取',
        'vfs_read',
        args,
        mod.runVfsTool('vfs_read', args, vfs, vfsState),
      );
    }

    // 9. vfs_read：/current/floor.md 带 [S001] 锚点原文片段
    {
      const vfsState = mod.createVfsToolExecutionState();
      const args = { path: '/current/floor.md', startLine: 1, lineCount: 30 };
      recordCase(
        '5.9',
        'vfs_read — /current/floor.md 增量模式带 [S001] 锚点原文读取',
        'vfs_read',
        args,
        mod.runVfsTool('vfs_read', args, vfs, vfsState),
      );
    }

    // 10. DraftBeatStore：append_beats（含实时校验反馈 + batchStats + nextUncoveredAnchor）+ patch_beats + finish_script
    {
      const store = mod.createDraftBeatStore({
        pretag: promptObj.pretag,
        compileBase: {
          allowedAssets: bundle.allowedAssets,
          emotionMap: bundle.emotionMap,
          defaultSprites: bundle.defaultSprites,
          resolvePortraitRef: bundle.resolvePortraitRef,
          matchSpeakerToPortrait: bundle.matchSpeakerToPortrait,
        },
        isFirstFloor: true,
      });

      const anchors = promptObj.pretag.anchors;
      const firstRef = anchors[0]?.id ?? 'S001';
      const secondRef = anchors[1]?.id ?? firstRef;
      const remainingRefs = anchors.slice(2).map((a) => a.id);
      const sampleBgmKey =
        bundle.bgms.find((b) => b.key === 'tech' || b.key.includes('tech'))?.key ??
        bundle.bgms[0]?.key ??
        'tech';
      const sampleBgId =
        bundle.backgrounds.find((b) => b.id === 'bg_rhodesroom')?.id ??
        bundle.backgrounds[0]?.id ??
        'bg_rhodesroom';

      const appendArgs1 = {
        beats: [
          {
            op: 'stage.set',
            payload: {
              background: sampleBgId,
              bgm: sampleBgmKey,
              bgeffect: { name: 'rain' },
              location: { title: '罗德岛舰桥', subtitle: '深夜·小雨' },
              ref: firstRef,
            },
          },
          {
            op: 'stage.patch',
            payload: {
              actors: [
                {
                  action: 'enter',
                  slot: 0,
                  portraitId: 'avg_003_kalts_1',
                  emotion: '严肃',
                  focus: true,
                },
              ],
              // 刻意注入 1 处顶层 emotion 错位，展示实时报错回执供人工审阅
              emotion: '严肃',
              speaker: '凯尔希',
              ref: secondRef,
            },
          },
        ],
      };
      const appendRes1 = store.runTool('append_beats', appendArgs1);
      recordCase(
        '5.10a',
        'append_beats — 增量写稿实时编译回执（含顶层 emotion 报错提示 + batchStats + nextUncoveredAnchor）',
        'append_beats',
        appendArgs1,
        appendRes1,
      );

      // 用 patch_beats 修复第 2 拍错位并补齐剩余锚点与选项，再调 finish_script 展示完结门禁通过回执
      store.runTool('patch_beats', {
        startIndex: 2,
        endIndex: 2,
        beats: [
          {
            op: 'stage.patch',
            payload: {
              actors: [
                {
                  action: 'enter',
                  slot: 0,
                  portraitId: 'avg_003_kalts_1',
                  emotion: '严肃',
                  focus: true,
                },
              ],
              speaker: '凯尔希',
              ref: secondRef,
            },
          },
        ],
      });

      const tailBeats = remainingRefs.map((refId, idx) => ({
        op: 'stage.patch',
        payload: {
          actors: [
            {
              action: idx === 0 ? 'pose' : 'enter',
              slot: idx === 0 ? 0 : 2,
              portraitId: idx === 0 ? 'avg_003_kalts_1' : 'char_002_amiya_1',
              emotion: idx === 0 ? '沉思' : '严肃',
              focus: true,
            },
          ],
          speaker: idx === 0 ? '凯尔希' : '阿米娅',
          ref: refId,
        },
      }));
      if (promptObj.pretag.detectedChoices.length > 0) {
        tailBeats.push({
          op: 'stage.patch',
          payload: {
            decision: {
              options: promptObj.pretag.detectedChoices.map((text) => text),
            },
          },
        });
      }
      if (tailBeats.length > 0) {
        store.runTool('append_beats', { beats: tailBeats });
      }

      const finishArgs = {
        scratchpad: SYNTHETIC_SAMPLE_SCRATCHPAD,
      };
      const finishRes = store.runTool('finish_script', finishArgs);
      recordCase(
        '5.10b',
        'finish_script — 完结门禁通过回执（锚点覆盖率 / 选项数 / 批次统计）',
        'finish_script',
        finishArgs,
        finishRes,
      );
    }
  } finally {
    vfs.dispose();
  }

  const lines = [
    '================================================================================',
    '## 五、各工具实测查询返回案例（纯本地内存运行，与实战 100% 同源，零 LLM 费用）',
    '================================================================================',
    '说明：以下全部返回均直接由构建产物 `dist/tavernhelper/index.js` 在本地内存中实测运行产生，用于人工审查工具信息量与报错文案。',
    '',
  ];

  const toc = [];
  for (const item of cases) {
    toc.push(`- ${item.id} ${item.title}`);
    lines.push(`### ${item.id} ${item.title}`);
    lines.push(`调用：\`${item.toolName}(${JSON.stringify(item.args)})\``);
    lines.push('返回：');
    lines.push(JSON.stringify(item.rawOutput, null, 2));
    lines.push('');
  }

  return { lines, toc };
}

export async function generateDirectorPromptPreview(options = {}) {
  const mode = options.mode === 'full' ? 'full' : options.mode === 'tiered' ? 'tiered' : 'd0';
  const pkgPath = path.join(distDir, 'runtime-catalogs.json');
  const runtimePkg = await readOptionalJson(pkgPath);
  if (!runtimePkg) {
    throw new Error('缺少 dist/runtime-catalogs.json，请先执行 pnpm build');
  }

  const [bgSem, faceEmotions, bgmSem, genericNpcSem, sfxSem] = await Promise.all([
    readOptionalJson(path.join(distDir, 'background_semantics.json')),
    readOptionalJson(path.join(distDir, 'face_emotions.json')),
    readOptionalJson(path.join(distDir, 'bgm_semantics.json')),
    readOptionalJson(path.join(distDir, 'generic_npc_semantics.json')),
    readOptionalJson(path.join(distDir, 'sfx_semantics.json')),
  ]);

  const entryUrl = pathToFileURL(path.join(distDir, 'tavernhelper', 'index.js')).href;
  const mod = await import(entryUrl);

  const expanded = mod.expandRuntimeCatalogPackage(runtimePkg, {
    backgroundSemantics: mod.tryParseBackgroundSemanticsFile(bgSem),
    faceEmotions: mod.tryParseFaceEmotionsFile(faceEmotions),
    bgmSemantics: mod.tryParseBgmSemanticsFile(bgmSem),
    genericNpcSemantics: mod.tryParseGenericNpcSemanticsFile(genericNpcSem),
    sfxSemantics: mod.tryParseSfxSemanticsFile(sfxSem),
  });

  const d0Index = mod.buildCompactDirectorIndex(expanded.bundle, 'd0');
  const tieredIndex = mod.buildCompactDirectorIndex(expanded.bundle, 'tiered');
  const fullIndex = mod.buildCompactDirectorIndex(expanded.bundle, 'full');

  const d0Prompt = mod.buildDirectorFloorPrompt({
    compactIndex: d0Index,
    prose: SYNTHETIC_SAMPLE_FLOOR,
    previousStage: SYNTHETIC_SAMPLE_PREV_STAGE,
    recentAssets: SYNTHETIC_SAMPLE_RECENT_ASSETS,
    directorScratchpad: SYNTHETIC_SAMPLE_SCRATCHPAD,
    variables: SYNTHETIC_SAMPLE_VARIABLES,
  });

  const tieredPrompt = mod.buildDirectorFloorPrompt({
    compactIndex: tieredIndex,
    prose: SYNTHETIC_SAMPLE_FLOOR,
    previousStage: SYNTHETIC_SAMPLE_PREV_STAGE,
    recentAssets: SYNTHETIC_SAMPLE_RECENT_ASSETS,
    directorScratchpad: SYNTHETIC_SAMPLE_SCRATCHPAD,
    variables: SYNTHETIC_SAMPLE_VARIABLES,
  });

  const fullPrompt = mod.buildDirectorFloorPrompt({
    compactIndex: fullIndex,
    prose: SYNTHETIC_SAMPLE_FLOOR,
    previousStage: SYNTHETIC_SAMPLE_PREV_STAGE,
    recentAssets: SYNTHETIC_SAMPLE_RECENT_ASSETS,
    directorScratchpad: SYNTHETIC_SAMPLE_SCRATCHPAD,
    variables: SYNTHETIC_SAMPLE_VARIABLES,
  });

  const fullTools = mod.getDirectorToolsForMode('full', { enablePrtsWikiSearch: true });
  const tieredTools = mod.getDirectorToolsForMode('tiered', { enablePrtsWikiSearch: true });
  const d0Tools = mod.getDirectorToolsForMode('d0', { enablePrtsWikiSearch: true });
  const fullToolsJson = JSON.stringify(fullTools, null, 2);
  const tieredToolsJson = JSON.stringify(tieredTools, null, 2);
  const d0ToolsJson = JSON.stringify(d0Tools, null, 2);
  const fullToolsTokens = mod.estimateDeepSeekTokens(fullToolsJson);
  const tieredToolsTokens = mod.estimateDeepSeekTokens(tieredToolsJson);
  const d0ToolsTokens = mod.estimateDeepSeekTokens(d0ToolsJson);
  const playbookTokens = mod.estimateDeepSeekTokens(mod.COMPACT_EFFECTOR_PLAYBOOK);
  const rulesOnlyTokens = fullPrompt.estimatedSystemTokens - fullIndex.stats.estimatedTokens.total;

  const activePrompt = mode === 'full' ? fullPrompt : mode === 'tiered' ? tieredPrompt : d0Prompt;
  const activeToolsJson =
    mode === 'full' ? fullToolsJson : mode === 'tiered' ? tieredToolsJson : d0ToolsJson;
  const modeLabel =
    mode === 'full'
      ? 'full 可选全量模式'
      : mode === 'tiered'
        ? 'tiered 兼容分层模式'
        : 'd0 默认零静态字典模式';
  const toolsLabel =
    mode === 'full'
      ? 'full 单次直出模式：零工具（1 楼 = 1 RPD，请求体不传 tools）'
      : mode === 'tiered'
        ? 'tiered 兼容模式：角色/背景/BGM/SFX/路人检索 + VFS + PRTS Wiki 在线检索'
        : 'd0 默认模式：角色/背景/BGM/SFX/路人检索 + VFS + PRTS Wiki 在线检索';

  const toolExamples = buildRealToolExamplesSection(mod, expanded.bundle, activePrompt);

  const summary = {
    mode,
    version: runtimePkg.version,
    catalogStats: expanded.bundle.stats,
    d0: {
      systemTokens: d0Prompt.estimatedSystemTokens,
      rulesAndPlaybookTokens: d0Prompt.estimatedSystemTokens - d0Index.stats.estimatedTokens.total,
      playbookTokens,
      indexTokens: d0Index.stats.estimatedTokens.total,
      charactersTokens: d0Index.stats.estimatedTokens.characters,
      backgroundsTokens: d0Index.stats.estimatedTokens.backgrounds,
      bgmsTokens: d0Index.stats.estimatedTokens.bgms,
      sfxTokens: d0Index.stats.estimatedTokens.sfx,
      toolsTokens: d0ToolsTokens,
      toolCount: d0Tools.length,
      userTokens: d0Prompt.estimatedUserTokens,
      totalWithToolsTokens:
        d0Prompt.estimatedSystemTokens + d0ToolsTokens + d0Prompt.estimatedUserTokens,
      entities: d0Index.stats.characterEntities,
      packs: d0Index.stats.characterPacks,
      backgrounds: d0Index.stats.backgrounds,
      bgms: d0Index.stats.bgms,
      sfx: d0Index.stats.sfx,
    },
    tiered: {
      systemTokens: tieredPrompt.estimatedSystemTokens,
      rulesAndPlaybookTokens:
        tieredPrompt.estimatedSystemTokens - tieredIndex.stats.estimatedTokens.total,
      playbookTokens,
      indexTokens: tieredIndex.stats.estimatedTokens.total,
      charactersTokens: tieredIndex.stats.estimatedTokens.characters,
      backgroundsTokens: tieredIndex.stats.estimatedTokens.backgrounds,
      bgmsTokens: tieredIndex.stats.estimatedTokens.bgms,
      sfxTokens: tieredIndex.stats.estimatedTokens.sfx,
      toolsTokens: tieredToolsTokens,
      toolCount: tieredTools.length,
      userTokens: tieredPrompt.estimatedUserTokens,
      totalWithToolsTokens:
        tieredPrompt.estimatedSystemTokens + tieredToolsTokens + tieredPrompt.estimatedUserTokens,
      entities: tieredIndex.stats.characterEntities,
      packs: tieredIndex.stats.characterPacks,
      backgrounds: tieredIndex.stats.backgrounds,
      bgms: tieredIndex.stats.bgms,
      sfx: tieredIndex.stats.sfx,
    },
    full: {
      systemTokens: fullPrompt.estimatedSystemTokens,
      rulesAndPlaybookTokens: rulesOnlyTokens,
      playbookTokens,
      indexTokens: fullIndex.stats.estimatedTokens.total,
      charactersTokens: fullIndex.stats.estimatedTokens.characters,
      genericNpcsTokens: fullIndex.stats.estimatedTokens.genericNpcs,
      backgroundsTokens: fullIndex.stats.estimatedTokens.backgrounds,
      bgmsTokens: fullIndex.stats.estimatedTokens.bgms,
      sfxTokens: fullIndex.stats.estimatedTokens.sfx,
      toolsTokens: fullToolsTokens,
      toolCount: fullTools.length,
      userTokens: fullPrompt.estimatedUserTokens,
      totalWithToolsTokens:
        fullPrompt.estimatedSystemTokens + fullToolsTokens + fullPrompt.estimatedUserTokens,
      entities: fullIndex.stats.characterEntities,
      packs: fullIndex.stats.characterPacks,
      genericNpcs: fullIndex.stats.genericNpcs,
      backgrounds: fullIndex.stats.backgrounds,
      bgms: fullIndex.stats.bgms,
      sfx: fullIndex.stats.sfx,
    },
    pretag: {
      blockCount: activePrompt.pretag.blocks.length,
      hints: activePrompt.pretag.blocks.map((b) => `${b.id}:${b.hint}`),
      statusClues: activePrompt.pretag.statusClues,
      detectedChoices: activePrompt.pretag.detectedChoices,
    },
    toolExampleToc: toolExamples.toc,
  };

  const docLines = [
    '================================================================================',
    `ARK STORY PLAYER DIRECTOR PROMPT PREVIEW (v${runtimePkg.version} · Harness v2.2 · 输出模式=${mode})`,
    '唯一默认提示词真源：src/core/director/default-prompts.json',
    '命令行切换：pnpm prompt:dump（默认 d0） | node scripts/dump-director-prompt.mjs --mode full',
    '声明：本文件仅使用纯合成脱敏样例，绝不含真实角色卡设定正文或官方剧情原文。',
    '================================================================================',
    '',
    '## 一、目录覆盖与 Token 统计摘要',
    `- 全量目录统计：规范实体=${summary.catalogStats.mappedEntities} | 立绘包=${summary.catalogStats.characterPacks}（含泛化路人=${summary.catalogStats.genericNpcPacks}） | 已过滤视觉重复包=${summary.catalogStats.dedupedDuplicatePacks} | 场景背景=${summary.catalogStats.sceneBackgrounds}（语义覆盖=${summary.catalogStats.semanticTaggedBackgrounds}） | BGM=${summary.catalogStats.bgmTracks}（语义覆盖=${summary.catalogStats.semanticTaggedBgms}） | SFX=${summary.catalogStats.sfxTracks}（语义覆盖=${summary.catalogStats.semanticTaggedSfx}） | 表情已标包=${summary.catalogStats.faceTaggedPacks}`,
    `- [d0 默认模式]     System=${summary.d0.systemTokens} tok（规则+效果器手册=${summary.d0.rulesAndPlaybookTokens} [其中手册=${summary.d0.playbookTokens}] + 目录摘要=${summary.d0.indexTokens}） | Tools(${summary.d0.toolCount})=${summary.d0.toolsTokens} tok | User=${summary.d0.userTokens} tok | 合计=${summary.d0.totalWithToolsTokens} tok`,
    `- [tiered 兼容模式] System=${summary.tiered.systemTokens} tok（规则+效果器手册=${summary.tiered.rulesAndPlaybookTokens} [其中手册=${summary.tiered.playbookTokens}] + 精简字典=${summary.tiered.indexTokens} [角色=${summary.tiered.charactersTokens} / 背景=${summary.tiered.backgroundsTokens} / BGM=${summary.tiered.bgmsTokens} / SFX=${summary.tiered.sfxTokens}]） | Tools(${summary.tiered.toolCount})=${summary.tiered.toolsTokens} tok | User=${summary.tiered.userTokens} tok | 合计=${summary.tiered.totalWithToolsTokens} tok`,
    `- [tiered 字典覆盖] 实体=${summary.tiered.entities} | 代表立绘包=${summary.tiered.packs} | 背景=${summary.tiered.backgrounds} | BGM=${summary.tiered.bgms} | SFX=${summary.tiered.sfx}（其余按需通过工具或 vfs_grep /catalog/*.tsv 检索）`,
    `- [full 单次直出]   System=${summary.full.systemTokens} tok（规则+效果器手册=${summary.full.rulesAndPlaybookTokens} [其中手册=${summary.full.playbookTokens}] + 全量字典=${summary.full.indexTokens} [角色=${summary.full.charactersTokens} / 路人=${summary.full.genericNpcsTokens} / 背景=${summary.full.backgroundsTokens} / BGM=${summary.full.bgmsTokens} / SFX=${summary.full.sfxTokens}]） | Tools(${summary.full.toolCount})=${summary.full.toolsTokens} tok | User=${summary.full.userTokens} tok | 合计=${summary.full.totalWithToolsTokens} tok`,
    `- [full 字典覆盖]   实体=${summary.full.entities} | 代表立绘包=${summary.full.packs} | 泛化路人=${summary.full.genericNpcs} | 背景=${summary.full.backgrounds} | BGM=${summary.full.bgms} | SFX=${summary.full.sfx}`,
    `- [预分类器输出]    区块数=${summary.pretag.blockCount}（${summary.pretag.hints.join(', ')}） | 提取线索=${summary.pretag.statusClues.length} 条 | 检测选项=${summary.pretag.detectedChoices.length} 项`,
    '- [实测工具案例目录]',
    ...toolExamples.toc.map((line) => `  ${line}`),
    '',
    '================================================================================',
    `## 二、SYSTEM PROMPT（${modeLabel} · 100% 静态前缀保 DeepSeek KV Cache）`,
    '================================================================================',
    activePrompt.system,
    '',
    '================================================================================',
    `## 三、OPENAI TOOLS DEFINITION（${toolsLabel}）`,
    '================================================================================',
    activeToolsJson,
    '',
    '================================================================================',
    '## 四、USER PROMPT（动态段：快照 + 近用资产 + 记事板 + 状态线索 + 预标区块）',
    '================================================================================',
    activePrompt.user,
    '',
    ...toolExamples.lines,
  ];

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${docLines.join('\n')}\n`, 'utf8');
  return { outFile, summary };
}

const isCli =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const cliMode = parseCliMode(process.argv.slice(2));
  generateDirectorPromptPreview({ mode: cliMode })
    .then(({ summary }) => {
      console.log(
        `[prompt:dump] ok (mode=${summary.mode}) -> reference/prompt_preview/director_prompt_preview.txt | d0=${summary.d0.totalWithToolsTokens} tok (sys=${summary.d0.systemTokens}, tools=${summary.d0.toolsTokens}, user=${summary.d0.userTokens}) | full=${summary.full.totalWithToolsTokens} tok | sfxSem=${summary.catalogStats.semanticTaggedSfx}/${summary.catalogStats.sfxTracks} | examples=${summary.toolExampleToc.length}`,
      );
    })
    .catch((err) => {
      console.error('[prompt:dump] error:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
