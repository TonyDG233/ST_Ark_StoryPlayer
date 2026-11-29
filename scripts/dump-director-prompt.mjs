#!/usr/bin/env node

/**
 * 构建期 & 独立命令完整导演提示词审查导出器（`pnpm prompt:dump`）：
 * - 使用 100% 纯合成脱敏样例（绝不含任何真实角色卡正文、官方剧情原文或本机绝对路径）；
 * - 加载最新构建产物 `dist/runtime-catalogs.json` + 可选 `dist/background_semantics.json` + `dist/face_emotions.json`，
 *   调用正式 `dist/tavernhelper/index.js` 装配出与发给 DeepSeek/OpenAI 完全一致的完整请求快照；
 * - 输出至 gitignored 目录：`reference/prompt_preview/director_prompt_preview.txt`，方便人工与 Agent 审阅。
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

async function readOptionalJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export async function generateDirectorPromptPreview() {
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

  const tieredIndex = mod.buildCompactDirectorIndex(expanded.bundle, 'tiered');
  const fullIndex = mod.buildCompactDirectorIndex(expanded.bundle, 'full');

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
  const fullToolsJson = JSON.stringify(fullTools, null, 2);
  const tieredToolsJson = JSON.stringify(tieredTools, null, 2);
  const fullToolsTokens = mod.estimateDeepSeekTokens(fullToolsJson);
  const tieredToolsTokens = mod.estimateDeepSeekTokens(tieredToolsJson);
  const playbookTokens = mod.estimateDeepSeekTokens(mod.COMPACT_EFFECTOR_PLAYBOOK);
  const rulesOnlyTokens = fullPrompt.estimatedSystemTokens - fullIndex.stats.estimatedTokens.total;

  const summary = {
    version: runtimePkg.version,
    catalogStats: expanded.bundle.stats,
    tiered: {
      systemTokens: tieredPrompt.estimatedSystemTokens,
      rulesAndPlaybookTokens:
        tieredPrompt.estimatedSystemTokens - tieredIndex.stats.estimatedTokens.total,
      playbookTokens,
      indexTokens: tieredIndex.stats.estimatedTokens.total,
      charactersTokens: tieredIndex.stats.estimatedTokens.characters,
      backgroundsTokens: tieredIndex.stats.estimatedTokens.backgrounds,
      bgmsTokens: tieredIndex.stats.estimatedTokens.bgms,
      toolsTokens: tieredToolsTokens,
      toolCount: tieredTools.length,
      userTokens: tieredPrompt.estimatedUserTokens,
      totalWithToolsTokens:
        tieredPrompt.estimatedSystemTokens + tieredToolsTokens + tieredPrompt.estimatedUserTokens,
      entities: tieredIndex.stats.characterEntities,
      packs: tieredIndex.stats.characterPacks,
      backgrounds: tieredIndex.stats.backgrounds,
      bgms: tieredIndex.stats.bgms,
    },
    full: {
      systemTokens: fullPrompt.estimatedSystemTokens,
      rulesAndPlaybookTokens: rulesOnlyTokens,
      playbookTokens,
      indexTokens: fullIndex.stats.estimatedTokens.total,
      charactersTokens: fullIndex.stats.estimatedTokens.characters,
      backgroundsTokens: fullIndex.stats.estimatedTokens.backgrounds,
      bgmsTokens: fullIndex.stats.estimatedTokens.bgms,
      toolsTokens: fullToolsTokens,
      toolCount: fullTools.length,
      userTokens: fullPrompt.estimatedUserTokens,
      totalWithToolsTokens:
        fullPrompt.estimatedSystemTokens + fullToolsTokens + fullPrompt.estimatedUserTokens,
      entities: fullIndex.stats.characterEntities,
      packs: fullIndex.stats.characterPacks,
      backgrounds: fullIndex.stats.backgrounds,
      bgms: fullIndex.stats.bgms,
    },
    pretag: {
      blockCount: fullPrompt.pretag.blocks.length,
      hints: fullPrompt.pretag.blocks.map((b) => `${b.id}:${b.hint}`),
      statusClues: fullPrompt.pretag.statusClues,
      detectedChoices: fullPrompt.pretag.detectedChoices,
    },
  };

  const docLines = [
    '================================================================================',
    `ARK STORY PLAYER DIRECTOR PROMPT PREVIEW (v${runtimePkg.version} · Harness v2.2)`,
    '唯一默认提示词真源：src/core/director/default-prompts.json',
    '声明：本文件仅使用纯合成脱敏样例，绝不含真实角色卡设定正文或官方剧情原文。',
    '================================================================================',
    '',
    '## 一、目录覆盖与 Token 统计摘要',
    `- 全量目录统计：规范实体=${summary.catalogStats.mappedEntities} | 立绘包=${summary.catalogStats.characterPacks}（含泛化路人=${summary.catalogStats.genericNpcPacks}） | 已过滤视觉重复包=${summary.catalogStats.dedupedDuplicatePacks} | 场景背景=${summary.catalogStats.sceneBackgrounds}（语义覆盖=${summary.catalogStats.semanticTaggedBackgrounds}） | BGM=${summary.catalogStats.bgmTracks}（语义覆盖=${summary.catalogStats.semanticTaggedBgms}） | SFX=${summary.catalogStats.sfxTracks}（语义覆盖=${summary.catalogStats.semanticTaggedSfx}） | 表情已标包=${summary.catalogStats.faceTaggedPacks}`,
    `- [full 默认模式]   System=${summary.full.systemTokens} tok（规则+效果器手册=${summary.full.rulesAndPlaybookTokens} [其中手册=${summary.full.playbookTokens}] + 全量字典=${summary.full.indexTokens} [角色=${summary.full.charactersTokens} / 背景=${summary.full.backgroundsTokens} / BGM=${summary.full.bgmsTokens} / SFX=${fullIndex.stats.estimatedTokens.sfx}]） | Tools(${summary.full.toolCount})=${summary.full.toolsTokens} tok | User=${summary.full.userTokens} tok | 合计=${summary.full.totalWithToolsTokens} tok`,
    `- [full 字典覆盖]   实体=${summary.full.entities} | 代表立绘包=${summary.full.packs} | 背景=${summary.full.backgrounds} | BGM=${summary.full.bgms} | SFX=${fullIndex.stats.sfx}`,
    `- [tiered 可选模式] System=${summary.tiered.systemTokens} tok（精简字典=${summary.tiered.indexTokens} [角色=${summary.tiered.charactersTokens} / 背景=${summary.tiered.backgroundsTokens} / BGM=${summary.tiered.bgmsTokens} / SFX=${tieredIndex.stats.estimatedTokens.sfx}]） | Tools(${summary.tiered.toolCount})=${summary.tiered.toolsTokens} tok | User=${summary.tiered.userTokens} tok | 合计=${summary.tiered.totalWithToolsTokens} tok`,
    `- [tiered 字典覆盖] 实体=${summary.tiered.entities} | 代表立绘包=${summary.tiered.packs} | 背景=${summary.tiered.backgrounds} | BGM=${summary.tiered.bgms} | SFX=${tieredIndex.stats.sfx}（其余按需 vfs_grep /catalog/sfx.tsv）`,
    `- [预分类器输出]    区块数=${summary.pretag.blockCount}（${summary.pretag.hints.join(', ')}） | 提取线索=${summary.pretag.statusClues.length} 条 | 检测选项=${summary.pretag.detectedChoices.length} 项`,
    '',
    '================================================================================',
    '## 二、SYSTEM PROMPT（full 默认模式 · 100% 静态前缀保 DeepSeek KV Cache）',
    '================================================================================',
    fullPrompt.system,
    '',
    '================================================================================',
    '## 三、OPENAI TOOLS DEFINITION（full 默认：VFS 聊天/文档检索 + PRTS Wiki 在线检索）',
    '================================================================================',
    fullToolsJson,
    '',
    '================================================================================',
    '## 四、USER PROMPT（动态段：快照 + 近用资产 + 记事板 + 状态线索 + 预标区块）',
    '================================================================================',
    fullPrompt.user,
    '',
  ];

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${docLines.join('\n')}\n`, 'utf8');
  return { outFile, summary };
}

const isCli =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  generateDirectorPromptPreview()
    .then(({ summary }) => {
      console.log(
        `[prompt:dump] ok -> reference/prompt_preview/director_prompt_preview.txt | full=${summary.full.totalWithToolsTokens} tok (sys=${summary.full.systemTokens}, tools=${summary.full.toolsTokens}, user=${summary.full.userTokens}) | tiered=${summary.tiered.totalWithToolsTokens} tok | dedupedPacks=${summary.catalogStats.dedupedDuplicatePacks} | bgSemantics=${summary.catalogStats.semanticTaggedBackgrounds}/${summary.catalogStats.sceneBackgrounds}`,
      );
    })
    .catch((err) => {
      console.error('[prompt:dump] error:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
