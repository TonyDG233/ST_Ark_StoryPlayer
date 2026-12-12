/**
 * DeepSeek 友好双模式紧凑索引生成器与按楼层无状态提示词装配器：
 * - `tiered`（默认）：Top 高频分组静态字典 + 受控 Tool Call（最多 2-3 轮）检索长尾资产；
 * - `full`：全量规范角色 / 分类背景 / BGM 静态前缀字典，单轮零 Tool Call 直出；
 * - System Prompt 100% 字节序确定（无时间戳/随机源），最大化 DeepSeek KV Prefix Cache 命中；
 * - User Prompt 极薄无状态：仅含「上一楼压缩舞台快照（<=150 tokens）」+「当前楼层正文」，绝不拼接历史聊天。
 */

import { type CharacterLockRule, USER_CUSTOM_PORTRAIT_TOKEN } from '../compile/from-annotations';
import { CORE_EMOTION_NAMES } from '../data/catalogs';
import type { StageState } from '../stage/stage-at';
import { type PretaggedFloorResult, pretagFloorMessage } from './block-pretagger';
import type {
  BackgroundMeta,
  BgmMeta,
  CharacterEntitySummary,
  CharacterPackMeta,
  DirectorCatalogBundle,
  GenericNpcMeta,
  SfxCategory,
  SfxMeta,
} from './catalog-adapter';
import { DEFAULT_DIRECTOR_PROMPTS, joinPromptLines, renderPromptTemplate } from './default-prompts';
import {
  type DirectorWriteMode,
  INCREMENTAL_WRITE_OPENAI_TOOLS,
  selectDirectorWriteMode,
} from './draft-store';
import { COMPACT_EFFECTOR_PLAYBOOK } from './effector-playbook';
import type { CustomDirectorPromptProfile } from './runtime-catalog';
import { PRTS_WIKI_OPENAI_TOOL, VFS_OPENAI_TOOLS } from './vfs-tools';
import type { ResolvedWorldbookPortraitContext } from './worldbook-matcher';

export const DEFAULT_MAX_AGENT_TURNS = 30;
export const MAX_ALLOWED_AGENT_TURNS = 100;
export const DEFAULT_MAX_CONTEXT_TOKENS = 400_000;
export const MIN_CONTEXT_TOKENS = 8_000;
export const MAX_ALLOWED_CONTEXT_TOKENS = 1_000_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 0;
export const MIN_OUTPUT_TOKENS = 0;
export const MAX_ALLOWED_OUTPUT_TOKENS = 384_000;

export function clampMaxAgentTurns(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_MAX_AGENT_TURNS;
  }
  return Math.min(MAX_ALLOWED_AGENT_TURNS, Math.max(1, Math.trunc(raw)));
}

export function clampMaxContextTokens(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_MAX_CONTEXT_TOKENS;
  }
  return Math.min(MAX_ALLOWED_CONTEXT_TOKENS, Math.max(MIN_CONTEXT_TOKENS, Math.trunc(raw)));
}

/** 钳位可选单次输出上限：`0` / 空值 / 非正数均表示“不限制（请求体不传 max_tokens）”。 */
export function clampMaxOutputTokens(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_MAX_OUTPUT_TOKENS;
  }
  return Math.min(MAX_ALLOWED_OUTPUT_TOKENS, Math.max(256, Math.trunc(raw)));
}

export type CompactIndexMode = 'd0' | 'tiered' | 'full';

export interface CompactIndexLimits {
  readonly maxCharacters?: number;
  readonly maxBackgrounds?: number;
  readonly maxBgms?: number;
  readonly maxSfx?: number;
}

export interface CompactIndexStats {
  readonly mode: CompactIndexMode;
  readonly characterEntities: number;
  readonly characterPacks: number;
  readonly genericNpcs: number;
  readonly backgrounds: number;
  readonly bgms: number;
  readonly sfx: number;
  readonly chars: {
    readonly characters: number;
    readonly genericNpcs: number;
    readonly backgrounds: number;
    readonly bgms: number;
    readonly sfx: number;
    readonly total: number;
  };
  readonly estimatedTokens: {
    readonly characters: number;
    readonly genericNpcs: number;
    readonly backgrounds: number;
    readonly bgms: number;
    readonly sfx: number;
    readonly total: number;
  };
}

export interface CompactDirectorIndex {
  readonly mode: CompactIndexMode;
  readonly charactersSection: string;
  readonly genericNpcsSection: string;
  readonly backgroundsSection: string;
  readonly bgmsSection: string;
  readonly sfxSection: string;
  readonly text: string;
  readonly stats: CompactIndexStats;
}

export interface CompressedStageActor {
  readonly slot: 0 | 1 | 2 | 3;
  readonly portraitId: string;
  readonly name?: string;
  readonly stateLabel?: string;
}

export interface CompressedStageSnapshot {
  readonly backgroundId: string | null;
  readonly bgmKey: string | null;
  readonly actors: readonly CompressedStageActor[];
}

export interface RecentAssetsContext {
  readonly backgrounds?: readonly string[];
  readonly portraitPacks?: readonly string[];
  readonly lastSpeaker?: string;
  readonly lastLineExcerpt?: string;
}

export interface DirectorFloorPrompt {
  readonly mode: CompactIndexMode;
  readonly writeMode: DirectorWriteMode;
  readonly system: string;
  readonly user: string;
  readonly pretag: PretaggedFloorResult;
  readonly estimatedSystemTokens: number;
  readonly estimatedUserTokens: number;
  readonly indexStats: CompactIndexStats;
}

export interface OpenAiToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

const DEFAULT_TIERED_LIMITS: Required<CompactIndexLimits> = {
  maxCharacters: 200,
  maxBackgrounds: 200,
  maxBgms: 120,
  maxSfx: 120,
};

const SFX_CATEGORY_ORDER: readonly SfxCategory[] = [
  'env',
  'move',
  'door_obj',
  'combat',
  'alert_fx',
  'other',
];

const SFX_CATEGORY_LABELS: Readonly<Record<SfxCategory, string>> = {
  env: '环境/氛围',
  move: '脚步/动作',
  door_obj: '门窗/物件/通讯',
  combat: '战斗/武器/爆炸',
  alert_fx: '警报/心跳/转场',
  other: '其他音效',
};

function compareAsc(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** 面向 DeepSeek BPE 的保守 Token 估算：汉字 ~0.62 token，ASCII/数字/下划线 ~0.30 token。 */
export function estimateDeepSeekTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 0.62 + other * 0.3);
}

/**
 * 过滤视觉重复包、愚人节整活包与冗余早期 NPC 重复包：
 * - `april_fools` 永不进入静态 System Prompt（仍保留在白名单、`/catalog/characters.tsv` 与 `search_characters`）；
 * - `shadow_mask` 永不取代常规基础包；
 * - 保留主常规包 + 所有差异形态（异格/早年/换装/战损/伪装）。
 */
function pickRepresentativePacks(entity: CharacterEntitySummary): readonly CharacterPackMeta[] {
  const withoutAprilFools = entity.packs.filter(
    (p) => p.specialTags?.includes('april_fools') !== true,
  );
  if (withoutAprilFools.length === 0) {
    return [];
  }
  const nonDup = withoutAprilFools.filter((p) => p.visualDuplicateOf === undefined);
  const pool = nonDup.length > 0 ? nonDup : withoutAprilFools;
  const picked: CharacterPackMeta[] = [];
  let hasRegular = false;
  for (const pack of pool) {
    const isShadowMask =
      pack.specialTags?.includes('shadow_mask') === true || pack.visualEffect === 'shadow_mask';
    const isRegular =
      !isShadowMask &&
      (pack.packRole === 'story_default' ||
        pack.packRole === 'operator' ||
        pack.packRole === 'early_npc') &&
      (pack.stateLabel === '常规' || pack.stateLabel === '早期立绘');
    if (isRegular) {
      if (!hasRegular) {
        picked.push(pack);
        hasRegular = true;
      }
      continue;
    }
    picked.push(pack);
  }
  return picked.length > 0 ? picked : pool.slice(0, 1);
}

function formatCharacterLine(entity: CharacterEntitySummary): string | null {
  const packs = pickRepresentativePacks(entity);
  if (packs.length === 0) return null;
  const packTokens = packs.map((pack) => {
    const tag = pack.stateLabel.length > 0 ? pack.stateLabel : '常规';
    return `${pack.packId}[${tag}]`;
  });
  return `${entity.name}: ${packTokens.join(', ')}`;
}

function formatGroupedBackgrounds(items: readonly BackgroundMeta[]): string {
  const byRegion = new Map<string, BackgroundMeta[]>();
  for (const item of items) {
    const group = item.region ?? '通用场景';
    const list = byRegion.get(group) ?? [];
    list.push(item);
    byRegion.set(group, list);
  }
  const regionNames = [...byRegion.keys()].sort((a, b) => {
    if (a === '通用场景') return 1;
    if (b === '通用场景') return -1;
    return compareAsc(a, b);
  });

  const lines: string[] = [];
  for (const region of regionNames) {
    const list = byRegion.get(region) ?? [];
    const sorted = [...list].sort((a, b) => compareAsc(a.id, b.id));
    const entries = sorted.map((bg) => {
      const settingTag = bg.indoor === true ? '室内·' : bg.indoor === false ? '室外·' : '';
      const cleanLabel =
        settingTag.length > 0 && (bg.label.startsWith('室内') || bg.label.startsWith('室外'))
          ? bg.label
          : `${settingTag}${bg.label}`;
      return `${bg.id}(${cleanLabel})`;
    });
    lines.push(`[${region}] ${entries.join('; ')}`);
  }
  return lines.join('\n');
}

function formatBgmShortLabel(bgm: BgmMeta): string {
  const scenesShort =
    bgm.scenes && bgm.scenes.length > 0
      ? bgm.scenes
          .slice(0, 2)
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
          .join('/')
      : '';
  const summaryClause =
    bgm.summary !== undefined && bgm.summary.trim().length > 0
      ? (bgm.summary
          .trim()
          .split(/[，。；、,.!?;]/u)[0]
          ?.trim()
          .slice(0, 12) ?? '')
      : '';
  const sceneHint = scenesShort.length > 0 ? scenesShort : summaryClause;

  if (bgm.titleZh && bgm.titleZh.trim().length > 0) {
    const title = bgm.titleZh.trim();
    return sceneHint.length > 0 && !title.includes(sceneHint) ? `${title}·${sceneHint}` : title;
  }
  if (bgm.displayName && bgm.displayName.trim().length > 0) {
    const dn = bgm.displayName.trim();
    return sceneHint.length > 0 && !dn.includes(sceneHint) ? `${dn}·${sceneHint}` : dn;
  }
  if (sceneHint.length > 0) {
    return sceneHint;
  }
  const moodShort = bgm.mood
    .slice(0, 2)
    .map((m) => m.trim())
    .filter((m) => m.length > 0)
    .join('/');
  return moodShort.length > 0 ? moodShort : '氛围';
}

function formatGenderCompact(gender: string): string {
  const g = gender.trim().toLowerCase();
  if (g === 'male' || g === '男') return '男';
  if (g === 'female' || g === '女') return '女';
  return '';
}

function formatGroupedGenericNpcs(items: readonly GenericNpcMeta[]): string {
  const byRegion = new Map<string, GenericNpcMeta[]>();
  for (const item of items) {
    const group = item.region.trim().length > 0 ? item.region.trim() : '通用';
    const list = byRegion.get(group) ?? [];
    list.push(item);
    byRegion.set(group, list);
  }
  const regionNames = [...byRegion.keys()].sort((a, b) => {
    if (a === '通用') return 1;
    if (b === '通用') return -1;
    return compareAsc(a, b);
  });

  const lines: string[] = [];
  for (const region of regionNames) {
    const list = byRegion.get(region) ?? [];
    const sorted = [...list].sort((a, b) => compareAsc(a.packId, b.packId));
    const entries = sorted.map((npc) => {
      const metaParts: string[] = [];
      if (npc.role.trim().length > 0) metaParts.push(npc.role.trim());
      const g = formatGenderCompact(npc.gender);
      if (g.length > 0) metaParts.push(g);
      if (npc.race && npc.race.trim().length > 0) metaParts.push(npc.race.trim());
      const head = metaParts.join('/');
      const brief = npc.visualBrief.trim().replace(/\s+/gu, ' ');
      const desc = brief.length > 0 ? (head.length > 0 ? `${head}:${brief}` : brief) : head;
      return desc.length > 0 ? `${npc.packId}(${desc})` : npc.packId;
    });
    lines.push(`[${region}] ${entries.join('; ')}`);
  }
  return lines.join('\n');
}

function formatBgmFullLabel(bgm: BgmMeta): string {
  const parts: string[] = [`I${bgm.intensity}`];
  if (bgm.region && bgm.region.trim().length > 0) {
    parts.push(bgm.region.trim());
  }
  const title = bgm.titleZh?.trim() || bgm.displayName?.trim() || '';
  if (title.length > 0) {
    parts.push(title);
  }
  const scenesShort =
    bgm.scenes && bgm.scenes.length > 0
      ? bgm.scenes
          .slice(0, 3)
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
          .join('/')
      : '';
  const summaryFull = bgm.summary?.trim().replace(/\s+/gu, ' ') ?? '';
  if (summaryFull.length > 0) {
    parts.push(
      scenesShort.length > 0 && !summaryFull.includes(scenesShort)
        ? `${scenesShort}·${summaryFull}`
        : summaryFull,
    );
  } else if (scenesShort.length > 0) {
    parts.push(scenesShort);
  }
  return parts.join('|');
}

function formatGroupedBgms(items: readonly BgmMeta[], fullMode = false): string {
  const byMood = new Map<string, BgmMeta[]>();
  for (const item of items) {
    const primaryMood = item.mood[0] ?? '氛围';
    const list = byMood.get(primaryMood) ?? [];
    list.push(item);
    byMood.set(primaryMood, list);
  }
  const moodNames = [...byMood.keys()].sort(compareAsc);
  const lines: string[] = [];
  for (const mood of moodNames) {
    const list = byMood.get(mood) ?? [];
    const sorted = [...list].sort((a, b) => compareAsc(a.key, b.key));
    const entries = sorted.map((bgm) =>
      fullMode
        ? `${bgm.key}(${formatBgmFullLabel(bgm)})`
        : `${bgm.key}(${formatBgmShortLabel(bgm)})`,
    );
    lines.push(`[${mood}] ${entries.join(fullMode ? '; ' : ', ')}`);
  }
  return lines.join('\n');
}

function formatGroupedSfx(items: readonly SfxMeta[], fullMode = false): string {
  const byCategory = new Map<SfxCategory, SfxMeta[]>();
  for (const item of items) {
    const list = byCategory.get(item.category) ?? [];
    list.push(item);
    byCategory.set(item.category, list);
  }
  const lines: string[] = [];
  for (const cat of SFX_CATEGORY_ORDER) {
    const list = byCategory.get(cat);
    if (list === undefined || list.length === 0) continue;
    const sorted = [...list].sort((a, b) => compareAsc(a.key, b.key));
    const entries = sorted.map((sfx) => {
      if (fullMode) {
        const meta: string[] = [];
        const zh = sfx.nameZh?.trim();
        if (zh && zh.length > 0) meta.push(zh);
        if (sfx.isLoop) meta.push('loop');
        if (sfx.category === 'env' || sfx.durationMs >= 5000) {
          meta.push(`${Math.max(1, Math.round(sfx.durationMs / 1000))}s`);
        }
        return meta.length > 0 ? `${sfx.key}(${meta.join('|')})` : sfx.key;
      }
      return sfx.category === 'env' || sfx.durationMs >= 5000
        ? `${sfx.key}(${Math.max(1, Math.round(sfx.durationMs / 1000))}s)`
        : sfx.key;
    });
    lines.push(`[${SFX_CATEGORY_LABELS[cat]}] ${entries.join(fullMode ? '; ' : ', ')}`);
  }
  return lines.join('\n');
}

/** 构建 D0 零静态字典模式的 1 行库容与地域目录摘要（零静态资产 ID，~120 tokens）。 */
export function buildD0CatalogDirectorySummary(bundle: DirectorCatalogBundle): string {
  const regionCounts = new Map<string, number>();
  for (const bg of bundle.backgrounds) {
    const region = bg.region?.trim();
    if (region && region.length > 0 && region !== '通用场景') {
      regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);
    }
  }
  const regions = [...regionCounts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : compareAsc(a[0], b[0])))
    .map(([r]) => r);
  const regionText = regions.length > 0 ? `${regions.join('、')}、通用场景` : '通用场景';
  return [
    '## 素材库目录概况（D0 零静态字典：全量资产按需调用工具检索）',
    `库容：有名角色 ${bundle.stats.mappedEntities} 位（${bundle.stats.characterPacks} 立绘包） | 泛化路人 NPC ${bundle.stats.genericNpcPacks} 位 | 场景背景 ${bundle.stats.sceneBackgrounds} 张 | BGM ${bundle.stats.bgmTracks} 首 | 音效 ${bundle.stats.sfxTracks} 条`,
    `常用地域目录：${regionText}`,
  ].join('\n');
}

/**
 * 构建 100% 字节序确定的紧凑索引文本（`d0` 零静态字典默认 / `tiered` 分级高频 / `full` 全量前缀缓存）。
 */
export function buildCompactDirectorIndex(
  bundle: DirectorCatalogBundle,
  mode: CompactIndexMode = 'd0',
  limits: CompactIndexLimits = {},
): CompactDirectorIndex {
  if (mode === 'd0') {
    const text = buildD0CatalogDirectorySummary(bundle);
    const totalTokens = estimateDeepSeekTokens(text);
    return {
      mode,
      charactersSection: '',
      genericNpcsSection: '',
      backgroundsSection: '',
      bgmsSection: '',
      sfxSection: '',
      text,
      stats: {
        mode,
        characterEntities: 0,
        characterPacks: 0,
        genericNpcs: 0,
        backgrounds: 0,
        bgms: 0,
        sfx: 0,
        chars: {
          characters: 0,
          genericNpcs: 0,
          backgrounds: 0,
          bgms: 0,
          sfx: 0,
          total: text.length,
        },
        estimatedTokens: {
          characters: 0,
          genericNpcs: 0,
          backgrounds: 0,
          bgms: 0,
          sfx: 0,
          total: totalTokens,
        },
      },
    };
  }

  const maxCharacters =
    mode === 'full'
      ? bundle.entities.length
      : (limits.maxCharacters ?? DEFAULT_TIERED_LIMITS.maxCharacters);
  const maxBackgrounds =
    mode === 'full'
      ? bundle.backgrounds.length
      : (limits.maxBackgrounds ?? DEFAULT_TIERED_LIMITS.maxBackgrounds);
  const maxBgms =
    mode === 'full' ? bundle.bgms.length : (limits.maxBgms ?? DEFAULT_TIERED_LIMITS.maxBgms);
  const maxSfx =
    mode === 'full' ? bundle.sfx.length : (limits.maxSfx ?? DEFAULT_TIERED_LIMITS.maxSfx);

  // 先按频次截取 Top-N，再按固定字典序排列，确保每次运行字节逐字一致以命中 KV Cache。
  const eligibleEntities = bundle.entities.filter(
    (entity) => pickRepresentativePacks(entity).length > 0,
  );
  const pickedEntities = eligibleEntities
    .slice(0, maxCharacters)
    .sort((a, b) => compareAsc(a.entityId, b.entityId));
  const pickedBackgrounds = bundle.backgrounds.slice(0, maxBackgrounds);
  const pickedBgms = bundle.bgms.slice(0, maxBgms);
  const pickedSfx = bundle.sfx.slice(0, maxSfx);

  let packCount = 0;
  const charLines: string[] = [];
  for (const entity of pickedEntities) {
    const line = formatCharacterLine(entity);
    if (line === null) continue;
    packCount += pickRepresentativePacks(entity).length;
    charLines.push(line);
  }

  const isFullMode = mode === 'full';
  const pickedGenericNpcs = isFullMode ? bundle.genericNpcs : [];

  const charactersSection = `${DEFAULT_DIRECTOR_PROMPTS.indexHeaders.characters}\n${charLines.join('\n')}`;
  const genericNpcsSection =
    pickedGenericNpcs.length > 0
      ? `${DEFAULT_DIRECTOR_PROMPTS.indexHeaders.genericNpcs}\n${formatGroupedGenericNpcs(pickedGenericNpcs)}`
      : '';
  const backgroundsSection = `${DEFAULT_DIRECTOR_PROMPTS.indexHeaders.backgrounds}\n${formatGroupedBackgrounds(pickedBackgrounds)}`;
  const bgmsSection = `${isFullMode ? DEFAULT_DIRECTOR_PROMPTS.indexHeaders.bgmsFull : DEFAULT_DIRECTOR_PROMPTS.indexHeaders.bgms}\n${formatGroupedBgms(pickedBgms, isFullMode)}`;
  const sfxSection =
    pickedSfx.length > 0
      ? `${isFullMode ? DEFAULT_DIRECTOR_PROMPTS.indexHeaders.sfxFull : DEFAULT_DIRECTOR_PROMPTS.indexHeaders.sfx}\n${formatGroupedSfx(pickedSfx, isFullMode)}`
      : '';
  const sections = [charactersSection];
  if (genericNpcsSection.length > 0) {
    sections.push(genericNpcsSection);
  }
  sections.push(backgroundsSection, bgmsSection);
  if (sfxSection.length > 0) {
    sections.push(sfxSection);
  }
  const text = sections.join('\n\n');

  const charTokens = estimateDeepSeekTokens(charactersSection);
  const genericNpcTokens =
    genericNpcsSection.length > 0 ? estimateDeepSeekTokens(genericNpcsSection) : 0;
  const bgTokens = estimateDeepSeekTokens(backgroundsSection);
  const bgmTokens = estimateDeepSeekTokens(bgmsSection);
  const sfxTokens = sfxSection.length > 0 ? estimateDeepSeekTokens(sfxSection) : 0;

  return {
    mode,
    charactersSection,
    genericNpcsSection,
    backgroundsSection,
    bgmsSection,
    sfxSection,
    text,
    stats: {
      mode,
      characterEntities: pickedEntities.length,
      characterPacks: packCount,
      genericNpcs: pickedGenericNpcs.length,
      backgrounds: pickedBackgrounds.length,
      bgms: pickedBgms.length,
      sfx: pickedSfx.length,
      chars: {
        characters: charactersSection.length,
        genericNpcs: genericNpcsSection.length,
        backgrounds: backgroundsSection.length,
        bgms: bgmsSection.length,
        sfx: sfxSection.length,
        total: text.length,
      },
      estimatedTokens: {
        characters: charTokens,
        genericNpcs: genericNpcTokens,
        backgrounds: bgTokens,
        bgms: bgmTokens,
        sfx: sfxTokens,
        total: charTokens + genericNpcTokens + bgTokens + bgmTokens + sfxTokens,
      },
    },
  };
}

/** 从播放器 `StageState` 压缩提取供下一楼无状态复用的极薄快照（控制在 ~150 tokens 以内）。 */
export function extractCompressedStageSnapshot(
  state: StageState,
  bundle?: DirectorCatalogBundle,
): CompressedStageSnapshot {
  const actors: CompressedStageActor[] = [];
  for (const slot of [0, 1, 2, 3] as const) {
    const actor = state.actors[slot];
    if (actor === undefined || actor === null) continue;
    const meta = bundle?.packMeta[actor.portraitId];
    actors.push({
      slot,
      portraitId: actor.portraitId,
      ...(meta?.name === undefined ? {} : { name: meta.name }),
      ...(meta?.stateLabel === undefined ? {} : { stateLabel: meta.stateLabel }),
    });
  }
  return {
    backgroundId: state.background,
    bgmKey: state.audio.bgm,
    actors,
  };
}

/** 将上一楼压缩舞台快照格式化为极薄单段提示（<=150 tokens）。 */
export function formatCompressedStageSnapshot(snapshot?: CompressedStageSnapshot | null): string {
  if (snapshot === undefined || snapshot === null) {
    return DEFAULT_DIRECTOR_PROMPTS.userPrompt.emptySnapshot;
  }
  const bg = snapshot.backgroundId ?? '无';
  const bgm = snapshot.bgmKey ?? '无';
  const actorsText =
    snapshot.actors.length === 0
      ? '无'
      : snapshot.actors
          .map((a) => {
            const label =
              a.name !== undefined ? `${a.name}${a.stateLabel ? `/${a.stateLabel}` : ''}` : '';
            return `slot${a.slot}=${a.portraitId}${label ? `(${label})` : ''}`;
          })
          .join(', ');
  return renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.userPrompt.snapshotTemplate, {
    bg,
    bgm,
    actors: actorsText,
  });
}

function buildStaticSystemRules(mode: CompactIndexMode, maxAgentTurns: number): string {
  const emotions = CORE_EMOTION_NAMES.join('、');
  const clampedTurns = clampMaxAgentTurns(maxAgentTurns);
  const isFull = mode === 'full';
  const toolPolicyTemplate =
    mode === 'd0'
      ? DEFAULT_DIRECTOR_PROMPTS.system.toolPolicy.d0
      : mode === 'tiered'
        ? DEFAULT_DIRECTOR_PROMPTS.system.toolPolicy.tiered
        : DEFAULT_DIRECTOR_PROMPTS.system.toolPolicy.full;
  const toolPolicy = renderPromptTemplate(toolPolicyTemplate, { maxAgentTurns: clampedTurns });

  const roleIntro = isFull
    ? joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.system.roleIntroFull)
    : joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.system.roleIntro);

  const protocolVars = isFull
    ? {
        emotions,
        sfxLoopSource: '音效字典中标为 `loop` ',
        charLookupSource: '角色立绘字典中',
        genericNpcRule:
          '下方「泛化路人 NPC 字典」**仅用于无名士兵/市民/商贩/群众等泛化配角**，绝不拿来替代未导入立绘的 `{{user}}`、重要原创角色或特殊机械体。',
        genericNpcRaceRule: '选角时**必须严格核对路人字典中的种族字段**，',
      }
    : {
        emotions,
        sfxLoopSource: ' `search_sfx` 标为 `loop` ',
        charLookupSource: '`search_characters` ',
        genericNpcRule:
          '`search_generic_npcs`（泛化路人池）**仅用于无名士兵/市民/商贩/群众等泛化配角**，绝不拿来替代未导入立绘的 `{{user}}`、重要原创角色或特殊机械体。',
        genericNpcRaceRule: '调用 `search_generic_npcs` **必须传 `race`**；',
      };

  const pacingVars = isFull
    ? {
        metaFoldHint: '',
        policyHeading: '单次直出统筹与全量字典查证策略',
        toolPolicy,
        writeRule:
          '只读旁路铁律与单次完整直出：绝不改写宿主消息；本模式锁定单次响应直出，请在 `</director_plan>` 后一次性输出覆盖 `L001..LNNN` 全文的完整扁平 JSONL（可选末行附 `director.scratchpad`），严禁中途截断或省略后半段；务必严格保持单拍 40–90 字的舒适阅读粒度——凡超过 90 字的长自然段、长台词或对话动作夹心段，均须按语义与句读自然拆分为连续多拍，严禁合并相邻自然段或为了省行数把大段正文压缩塞进单拍。',
      }
    : {
        metaFoldHint: '（已折叠块挂载于 `/current/meta.md`）',
        policyHeading: '资产查证与多轮检索策略',
        toolPolicy,
        writeRule:
          '只读旁路铁律与可选分段写稿：绝不改写宿主消息。你既可以直接一次输出完整扁平 JSONL，也可以在长楼/复杂场景时主动调用可选写稿工具 `append_beats`（按场景每批写入 30–60 拍并立即查看编译回执与 `Lxxx` 行覆盖进度，同时驱动实时流式开播）、`patch_beats`（随时按 1-based 拍号修正任意已写节拍），写完后调用 `finish_script` 定稿。',
      };

  const negativeVars = isFull
    ? {
        genericNpcRaceNegativeRule: '须严格核对泛化路人字典中的种族字段，',
        sfxLoopNegativeRule:
          '严禁对音效字典中未标 `loop` 的瞬时/短音效强行开启 `loop: true`，也严禁对抽气/喘息/心跳等生理声随意开启无上限 `loop: true`；确需持续循环环境音时须选用字典中标为 `loop` 的音轨，',
      }
    : {
        genericNpcRaceNegativeRule: '必传 `race`，',
        sfxLoopNegativeRule:
          '严禁对 `search_sfx` 标为 `once` 的瞬时/短音效强行开启 `loop: true`，也严禁对抽气/喘息/心跳等生理声随意开启无上限 `loop: true`；确需持续循环环境音时须用 `search_sfx(isLoopable: true)` 检索 `loop` 音轨，',
      };

  const playbookText = isFull
    ? COMPACT_EFFECTOR_PLAYBOOK.replace('，详版见 /docs/effectors.md', '')
    : COMPACT_EFFECTOR_PLAYBOOK;

  return [
    roleIntro,
    '',
    joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.system.aesthetics),
    '',
    renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.system.protocol, protocolVars),
    '',
    renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.system.pacingAndRules, pacingVars),
    '',
    playbookText,
    '',
    renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.system.negativeChecklist, negativeVars),
  ].join('\n');
}

export function formatFloorOutlineForPrompt(pretag: PretaggedFloorResult): string {
  const lines: string[] = [];
  const lastLineId = pretag.lines[pretag.lines.length - 1]?.id ?? 'L000';
  const totalLinesInVfs = pretag.formattedCurrentFloorVfs.split('\n').length;
  lines.push(
    `总计：${pretag.lines.length} 自然段（L001..${lastLineId}） / ${pretag.proseChars} 字（/current/floor.md 共 ${totalLinesInVfs} 行）`,
  );

  // 段落较多时每 3-5 段折叠一行大纲，保持 User Prompt 精简且区间一目了然
  const groupSize =
    pretag.outline.length > 120
      ? 5
      : pretag.outline.length > 60
        ? 3
        : pretag.outline.length > 30
          ? 2
          : 1;
  for (let i = 0; i < pretag.outline.length; i += groupSize) {
    const slice = pretag.outline.slice(i, i + groupSize);
    const first = slice[0];
    const last = slice[slice.length - 1];
    if (first === undefined || last === undefined) continue;
    const rangeTag =
      first.lineId === last.lineId ? `[${first.lineId}]` : `[${first.lineId}..${last.lineId}]`;
    const totalChars = slice.reduce((acc, item) => acc + item.charCount, 0);
    lines.push(`- ${rangeTag} (${totalChars}字): ${first.preview}`);
  }

  const choiceBlocks = pretag.blocks.filter((b) => b.hint === 'probable_choices');
  if (choiceBlocks.length > 0) {
    lines.push('');
    lines.push('疑似玩家选项（弱提示，若属剧情选项可转为终拍 decision）：');
    for (const b of choiceBlocks) {
      lines.push(b.rawText);
    }
  }

  return lines.join('\n');
}

/** 构造全管线（单阶段 / 两阶段 Stage 1 / 两阶段 Stage 2）逐字节一致的统一静态 System Prompt。 */
export function buildUnifiedDirectorSystemPrompt(
  compactIndex: CompactDirectorIndex,
  maxAgentTurns: number = DEFAULT_MAX_AGENT_TURNS,
  customPromptProfile?: CustomDirectorPromptProfile | null,
): string {
  const effectiveMaxAgentTurns = clampMaxAgentTurns(maxAgentTurns);
  const baseRules = buildStaticSystemRules(compactIndex.mode, effectiveMaxAgentTurns);
  const extraRules = customPromptProfile?.extraRulesAppend?.trim();
  const rules =
    extraRules !== undefined && extraRules.length > 0 ? `${baseRules}\n\n${extraRules}` : baseRules;
  return `${rules}\n\n${compactIndex.text}`;
}

/**
 * 装配「100% 静态 System Prompt（KV Cache 友好）」+「极薄无状态 User Prompt（含记事板与非破坏预标区块）」。
 */
export function buildDirectorFloorPrompt(options: {
  readonly compactIndex: CompactDirectorIndex;
  readonly prose: string;
  readonly previousStage?: CompressedStageSnapshot | null;
  readonly recentAssets?: RecentAssetsContext | null;
  readonly directorScratchpad?: string | null;
  readonly variables?: unknown;
  /** 显式注入 System Prompt 的本楼最高 Agent 交互轮次上限（默认 15）。 */
  readonly maxAgentTurns?: number;
  /** 可选显式指定写稿通道；未传时按纯正文字数（> 3500）与轮次上限自动分流。 */
  readonly writeMode?: DirectorWriteMode;
  /** 若当前挂载了 `/user/persona.md`，仅注入 1 行轻量提示；留空时完全不输出任何占位文本。 */
  readonly hasUserPersona?: boolean;
  /** `full` 零工具模式下直接内联的精简玩家人格面具文本（省略 VFS 路径）。 */
  readonly userPersonaText?: string | null;
  /** 可选本聊级立绘锁定覆盖（玩家专属立绘 / 角色强制绑定或强制无立绘），非空时在 User Prompt 注入 1 行精简约束。 */
  readonly portraitOverrides?: {
    readonly userCustomPortraitId?: string;
    readonly characterLocks?: Readonly<Record<string, CharacterLockRule>>;
  } | null;
  /** 可选世界书形态软标注上下文（Wave 6C-1B，绝不含世界书正文；仅注入激活形态参考提示）。 */
  readonly worldbookContext?: ResolvedWorldbookPortraitContext | null;
  /** 预留给后续阶段的自定义提示词扩展口（当前默认不启用）。 */
  readonly customPromptProfile?: CustomDirectorPromptProfile | null;
}): DirectorFloorPrompt {
  const effectiveMaxAgentTurns = clampMaxAgentTurns(
    options.maxAgentTurns ?? DEFAULT_MAX_AGENT_TURNS,
  );
  const system = buildUnifiedDirectorSystemPrompt(
    options.compactIndex,
    effectiveMaxAgentTurns,
    options.customPromptProfile,
  );

  const pretag = pretagFloorMessage(options.prose, options.variables);
  const writeMode: DirectorWriteMode =
    options.writeMode ??
    selectDirectorWriteMode(pretag.proseChars, effectiveMaxAgentTurns, pretag.anchors.length);
  const snapshotText = formatCompressedStageSnapshot(options.previousStage);
  const up = DEFAULT_DIRECTOR_PROMPTS.userPrompt;

  const userLines: string[] = [`${up.previousStagePrefix} ${snapshotText}`];

  if (options.recentAssets !== undefined && options.recentAssets !== null) {
    const parts: string[] = [];
    if (options.recentAssets.backgrounds && options.recentAssets.backgrounds.length > 0) {
      parts.push(`背景: ${options.recentAssets.backgrounds.slice(0, 4).join(', ')}`);
    }
    if (options.recentAssets.portraitPacks && options.recentAssets.portraitPacks.length > 0) {
      parts.push(`角色包: ${options.recentAssets.portraitPacks.slice(0, 5).join(', ')}`);
    }
    if (parts.length > 0) {
      userLines.push(`${up.recentAssetsPrefix} ${parts.join(' | ')}`);
    }
    if (options.recentAssets.lastLineExcerpt) {
      const who = options.recentAssets.lastSpeaker ? `${options.recentAssets.lastSpeaker}: ` : '';
      userLines.push(`${up.lastLineAnchorPrefix} ${who}${options.recentAssets.lastLineExcerpt}`);
    }
  }

  if (
    typeof options.directorScratchpad === 'string' &&
    options.directorScratchpad.trim().length > 0
  ) {
    userLines.push(`${up.scratchpadPrefix} ${options.directorScratchpad.trim().slice(0, 600)}`);
  }

  if (options.compactIndex.mode === 'full') {
    const personaInline = options.userPersonaText?.trim();
    if (personaInline && personaInline.length > 0) {
      userLines.push(`[玩家人格面具（仅供参考，严禁朗读）]\n${personaInline.slice(0, 1200)}`);
    }
  } else {
    if (options.hasUserPersona === true) {
      userLines.push(up.personaHint);
    }
    if (pretag.hasMetaVfs) {
      userLines.push(up.metaVfsHint);
    }
  }

  let hasCustomUserPortrait = false;
  if (options.portraitOverrides !== undefined && options.portraitOverrides !== null) {
    const lockParts: string[] = [];
    const customUser = options.portraitOverrides.userCustomPortraitId?.trim();
    if (customUser && customUser.length > 0) {
      hasCustomUserPortrait = true;
      lockParts.push(`玩家专属立绘=${USER_CUSTOM_PORTRAIT_TOKEN}`);
    }
    const locks = options.portraitOverrides.characterLocks;
    if (locks !== undefined) {
      const lockItems = Object.entries(locks)
        .filter(([k]) => k.trim().length > 0)
        .sort(([a], [b]) => compareAsc(a, b))
        .map(([k, rule]) => (rule.mode === 'none' ? `${k}=无立绘` : `${k}=${rule.packId}`));
      if (lockItems.length > 0) {
        lockParts.push(`角色锁定: ${lockItems.join(', ')}`);
      }
    }
    if (lockParts.length > 0) {
      userLines.push(`[本聊立绘锁定] ${lockParts.join(' | ')}`);
    }
  }
  if (hasCustomUserPortrait) {
    userLines.push(up.userCustomPortraitRule);
  } else {
    userLines.push(up.userNoPortraitRule);
  }

  if (
    options.worldbookContext !== undefined &&
    options.worldbookContext !== null &&
    options.worldbookContext.mode !== 'off' &&
    options.worldbookContext.promptLines.length > 0
  ) {
    const modeNote =
      options.worldbookContext.mode === 'lock'
        ? '（世界书锁定模式：多形态交集角色的当前形态已自动绑定，多形态并存可自由切换）'
        : '（常规参考：以下为多形态角色当前默认形态，请根据剧情回忆/幼年/战损/伪装/换装/异格状态合理且积极地切换立绘）';
    userLines.push(
      `[角色当前默认形态]${modeNote}\n${options.worldbookContext.promptLines.slice(0, 12).join('\n')}`,
    );
  }

  if (pretag.statusClues.length > 0) {
    userLines.push(`${up.statusCluesPrefix} ${pretag.statusClues.join(' | ')}`);
  }

  if (writeMode === 'incremental') {
    userLines.push(up.incrementalFloorHeader, formatFloorOutlineForPrompt(pretag));
  } else {
    userLines.push(up.currentFloorHeader, pretag.formattedLinesForDirector);
  }
  const user = userLines.join('\n');

  return {
    mode: options.compactIndex.mode,
    writeMode,
    system,
    user,
    pretag,
    estimatedSystemTokens: estimateDeepSeekTokens(system),
    estimatedUserTokens: estimateDeepSeekTokens(user),
    indexStats: options.compactIndex.stats,
  };
}

/** attempt 0 无提示；attempt >= 1 给出确定性修复提示，最多列 3 个允许引用 id。 */
export function buildRepairHint(attempt: number, allowed?: readonly string[]): string {
  if (attempt <= 0) {
    return '';
  }
  const rt = DEFAULT_DIRECTOR_PROMPTS.runtime;
  const picks = (allowed ?? []).slice(0, 3);
  const allowedText =
    picks.length > 0
      ? renderPromptTemplate(rt.repairHintAllowedPrefix, { items: picks.join('、') })
      : '';
  return renderPromptTemplate(rt.repairHintTemplate, { attempt, allowedText });
}

/** 泛化路人 NPC 检索工具（`tiered` 与 `full` 双模式均可用，不占用静态 System Prompt 预算）。 */
export const SEARCH_GENERIC_NPCS_TOOL: OpenAiToolDefinition = {
  type: 'function',
  function: {
    name: 'search_generic_npcs',
    description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.description,
    parameters: {
      type: 'object',
      properties: {
        region: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.params.region,
        },
        role: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.params.role,
        },
        gender: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.params.gender,
        },
        race: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.params.race,
        },
        keywords: {
          type: 'array',
          items: { type: 'string' },
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.params.keywords,
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 15,
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_generic_npcs.params.limit,
        },
      },
      additionalProperties: false,
    },
  },
};

/** 中文语义音效检索工具（`tiered` 与 `full` 双模式均可用，支持 `queries` 批量查询）。 */
export const SEARCH_SFX_TOOL: OpenAiToolDefinition = {
  type: 'function',
  function: {
    name: 'search_sfx',
    description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.description,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.params.query,
        },
        queries: {
          type: 'array',
          items: { type: 'string' },
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.params.queries,
        },
        category: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.params.category,
        },
        intensity: {
          type: 'string',
          enum: ['calm', 'mid', 'intense'],
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.params.intensity,
        },
        isLoopable: {
          type: 'boolean',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.params.isLoopable,
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 15,
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_sfx.params.limit,
        },
      },
      additionalProperties: false,
    },
  },
};

/** 兼容语义检索工具（仅 tiered 模式注入；full 模式已内置全量有名角色/背景/BGM 静态字典）。 */
const LEGACY_CATALOG_SEARCH_TOOLS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'search_characters',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.search_characters.description,
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_characters.params.query,
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 15,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_characters.params.limit,
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_backgrounds',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.search_backgrounds.description,
      parameters: {
        type: 'object',
        properties: {
          region: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_backgrounds.params.region,
          },
          setting: {
            type: 'string',
            enum: ['indoor', 'outdoor'],
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_backgrounds.params.setting,
          },
          keywords: {
            type: 'array',
            items: { type: 'string' },
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_backgrounds.params.keywords,
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 15,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_backgrounds.params.limit,
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_bgm',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.search_bgm.description,
      parameters: {
        type: 'object',
        properties: {
          mood: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_bgm.params.mood,
          },
          region: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_bgm.params.region,
          },
          intensity: {
            type: 'integer',
            enum: [1, 2, 3],
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_bgm.params.intensity,
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 15,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.search_bgm.params.limit,
          },
        },
        required: ['mood'],
        additionalProperties: false,
      },
    },
  },
];

/** 按索引模式、写稿通道与开关动态组装工具列表：`d0`/`tiered` 包含全套 5 检索工具 + VFS + 可选 PRTS Wiki；`full` 锁定单次直出零工具（返回空数组）；`incremental` 额外挂载增量写稿三工具。 */
export function getDirectorToolsForMode(
  mode: CompactIndexMode,
  options?: {
    readonly enablePrtsWikiSearch?: boolean;
    readonly writeMode?: DirectorWriteMode;
  },
): readonly OpenAiToolDefinition[] {
  if (mode === 'full') {
    return [];
  }
  const withWiki = options?.enablePrtsWikiSearch !== false;
  const base: OpenAiToolDefinition[] = [
    ...VFS_OPENAI_TOOLS,
    SEARCH_GENERIC_NPCS_TOOL,
    SEARCH_SFX_TOOL,
  ];
  if (withWiki) {
    base.push(PRTS_WIKI_OPENAI_TOOL);
  }
  if (mode === 'd0' || mode === 'tiered') {
    base.push(...LEGACY_CATALOG_SEARCH_TOOLS);
  }
  if (options?.writeMode === 'incremental') {
    base.push(...INCREMENTAL_WRITE_OPENAI_TOOLS);
  }
  return base;
}

/**
 * 兼容导出：同头架构下阶段二与阶段一共享完整工具集合（恢复 VFS 查阅能力并保证 KV-Cache 前缀一致）。
 */
export function getStage2EscapeHatchTools(
  enablePrtsWikiSearch = true,
): readonly OpenAiToolDefinition[] {
  return getDirectorToolsForMode('d0', { enablePrtsWikiSearch, writeMode: 'fast' });
}

/** 默认全量工具定义（`d0` + PRTS Wiki）。 */
export const DIRECTOR_OPENAI_TOOLS: readonly OpenAiToolDefinition[] = getDirectorToolsForMode(
  'd0',
  {
    enablePrtsWikiSearch: true,
  },
);
