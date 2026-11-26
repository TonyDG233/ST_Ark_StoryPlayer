/**
 * DeepSeek 友好双模式紧凑索引生成器与按楼层无状态提示词装配器：
 * - `tiered`（默认）：Top 高频分组静态字典 + 受控 Tool Call（最多 2-3 轮）检索长尾资产；
 * - `full`：全量规范角色 / 分类背景 / BGM 静态前缀字典，单轮零 Tool Call 直出；
 * - System Prompt 100% 字节序确定（无时间戳/随机源），最大化 DeepSeek KV Prefix Cache 命中；
 * - User Prompt 极薄无状态：仅含「上一楼压缩舞台快照（<=150 tokens）」+「当前楼层正文」，绝不拼接历史聊天。
 */

import { CORE_EMOTION_NAMES } from '../data/catalogs';
import type { StageState } from '../stage/stage-at';
import type {
  BackgroundMeta,
  BgmMeta,
  CharacterEntitySummary,
  CharacterPackMeta,
  DirectorCatalogBundle,
} from './catalog-adapter';

export type CompactIndexMode = 'tiered' | 'full';

export interface CompactIndexLimits {
  readonly maxCharacters?: number;
  readonly maxBackgrounds?: number;
  readonly maxBgms?: number;
}

export interface CompactIndexStats {
  readonly mode: CompactIndexMode;
  readonly characterEntities: number;
  readonly characterPacks: number;
  readonly backgrounds: number;
  readonly bgms: number;
  readonly chars: {
    readonly characters: number;
    readonly backgrounds: number;
    readonly bgms: number;
    readonly total: number;
  };
  readonly estimatedTokens: {
    readonly characters: number;
    readonly backgrounds: number;
    readonly bgms: number;
    readonly total: number;
  };
}

export interface CompactDirectorIndex {
  readonly mode: CompactIndexMode;
  readonly charactersSection: string;
  readonly backgroundsSection: string;
  readonly bgmsSection: string;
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

export interface DirectorFloorPrompt {
  readonly mode: CompactIndexMode;
  readonly system: string;
  readonly user: string;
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

/** 过滤同一角色下的冗余早期 NPC 重复包，仅保留主常规包 + 所有差异形态（异格/早年/换装/战损/伪装）。 */
function pickRepresentativePacks(entity: CharacterEntitySummary): readonly CharacterPackMeta[] {
  const picked: CharacterPackMeta[] = [];
  let hasRegular = false;
  for (const pack of entity.packs) {
    const isRegular =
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
  return picked.length > 0 ? picked : entity.packs.slice(0, 1);
}

function formatCharacterLine(entity: CharacterEntitySummary): string {
  const packs = pickRepresentativePacks(entity);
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
    const entries = sorted.map((bg) => `${bg.id}(${bg.label})`);
    lines.push(`[${region}] ${entries.join('; ')}`);
  }
  return lines.join('\n');
}

function formatGroupedBgms(items: readonly BgmMeta[]): string {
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
    const entries = sorted.map((bgm) => {
      const suffix = bgm.displayName ? `(${bgm.displayName})` : '';
      return `${bgm.key}${suffix}`;
    });
    lines.push(`[${mood}] ${entries.join(', ')}`);
  }
  return lines.join('\n');
}

/**
 * 构建 100% 字节序确定的紧凑索引文本（`tiered` 分级高频 / `full` 全量前缀缓存）。
 */
export function buildCompactDirectorIndex(
  bundle: DirectorCatalogBundle,
  mode: CompactIndexMode = 'tiered',
  limits: CompactIndexLimits = {},
): CompactDirectorIndex {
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

  // 先按频次截取 Top-N，再按固定字典序排列，确保每次运行字节逐字一致以命中 KV Cache。
  const pickedEntities = bundle.entities
    .slice(0, maxCharacters)
    .sort((a, b) => compareAsc(a.entityId, b.entityId));
  const pickedBackgrounds = bundle.backgrounds.slice(0, maxBackgrounds);
  const pickedBgms = bundle.bgms.slice(0, maxBgms);

  let packCount = 0;
  const charLines = pickedEntities.map((entity) => {
    packCount += pickRepresentativePacks(entity).length;
    return formatCharacterLine(entity);
  });

  const charactersSection = `## 角色立绘字典（格式：角色名: packId[状态]）\n${charLines.join('\n')}`;
  const backgroundsSection = `## 场景背景字典（按地域/主题分组，格式：bgId(中文标签)）\n${formatGroupedBackgrounds(pickedBackgrounds)}`;
  const bgmsSection = `## BGM 曲目字典（按情绪分组）\n${formatGroupedBgms(pickedBgms)}`;
  const text = `${charactersSection}\n\n${backgroundsSection}\n\n${bgmsSection}`;

  const charTokens = estimateDeepSeekTokens(charactersSection);
  const bgTokens = estimateDeepSeekTokens(backgroundsSection);
  const bgmTokens = estimateDeepSeekTokens(bgmsSection);

  return {
    mode,
    charactersSection,
    backgroundsSection,
    bgmsSection,
    text,
    stats: {
      mode,
      characterEntities: pickedEntities.length,
      characterPacks: packCount,
      backgrounds: pickedBackgrounds.length,
      bgms: pickedBgms.length,
      chars: {
        characters: charactersSection.length,
        backgrounds: backgroundsSection.length,
        bgms: bgmsSection.length,
        total: text.length,
      },
      estimatedTokens: {
        characters: charTokens,
        backgrounds: bgTokens,
        bgms: bgmTokens,
        total: charTokens + bgTokens + bgmTokens,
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
    return '背景: 无 | BGM: 无 | 在场角色: 无';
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
  return `背景: ${bg} | BGM: ${bgm} | 在场角色: ${actorsText}`;
}

function buildStaticSystemRules(mode: CompactIndexMode): string {
  const emotions = CORE_EMOTION_NAMES.join('、');
  const toolPolicy =
    mode === 'tiered'
      ? '若正文出现未收录在下方高频字典中的角色、场景背景或 BGM，请优先调用 search_characters / search_backgrounds / search_bgm 工具检索确认真实 ID（工具调用最多 2-3 轮），严禁凭空编造 ID。'
      : '当前为全量静态索引模式：请直接从下方全量字典挑选真实 ID，一次性输出最终 JSONL，不要调用工具，严禁编造字典外的 ID。';

  return [
    '你是《明日方舟》视觉小说旁路舞台导演。你的任务是将输入的单楼层剧情正文拆分为节奏自然的演出节拍，并只输出严格 JSONL（每行一个 JSON 对象，不包裹 markdown 代码块、不输出任何解释文字）。',
    '',
    '## 输出 JSONL 协议',
    '每行格式：{"slice": <正整数递增>, "op": "stage.set" | "stage.patch" | "stage.clear", "payload": { ... }}',
    'payload 允许字段：',
    '- background: string（场景背景 ID，仅在换场或开场时设置）',
    '- bgm: string（BGM 曲目 key，仅在切曲或开场时设置）',
    '- sfx: string（可选音效 key）',
    '- actors: Array<{ "action": "enter" | "pose" | "exit", "slot": 0 | 1 | 2, "portraitId"?: string, "emotion"?: string }>',
    '  - 站位规则：单人用 slot=1（中），双人用 slot=0（左）与 slot=2（右），三人用 0/1/2。',
    `  - emotion 只能取 13 核心情绪之一：${emotions}。`,
    '- focus: 0 | 1 | 2 | "all" | "none"（当前发言焦点槽位，非焦点自动变暗）',
    '- cameraShake: { "amplitude": 1..40, "durationMs": 150..600 }（仅在剧烈冲击/爆炸时使用）',
    '- flash: { "color": "#ffffff", "durationMs": 100..300 }',
    '- fade: { "direction": "in" | "out", "color": "#000000", "durationMs": 200..600 }',
    '- speaker: string（说话人显示名；旁白省略 speaker）',
    '- text: string（该节拍的台词或旁白正文，保持原意忠实，不要凭空续写剧情）',
    '',
    '## 状态连贯与检索约束',
    '1. 多状态/异格/早年连贯性：若正文没有明确的时空跳跃、回忆、换装或战损线索，在场角色必须默认继承上一楼快照中的状态 packId；仅在正文出现明确状态切换线索时按字典切换对应状态 packId。',
    '2. 背景与 BGM 连贯性：若正文未发生转场或情绪突变，可省略 background 与 bgm 以沿用上一楼舞台状态。',
    `3. 资产检索策略：${toolPolicy}`,
    '4. 只读旁路铁律：绝不修改或指令改写宿主对话内容，只输出舞台 JSONL。',
  ].join('\n');
}

/**
 * 装配「100% 静态 System Prompt（KV Cache 友好）」+「极薄无状态 User Prompt」。
 */
export function buildDirectorFloorPrompt(options: {
  readonly compactIndex: CompactDirectorIndex;
  readonly prose: string;
  readonly previousStage?: CompressedStageSnapshot | null;
}): DirectorFloorPrompt {
  const rules = buildStaticSystemRules(options.compactIndex.mode);
  const system = `${rules}\n\n${options.compactIndex.text}`;
  const snapshotText = formatCompressedStageSnapshot(options.previousStage);
  const user = [`[上一楼舞台快照] ${snapshotText}`, '[当前楼层正文]', options.prose.trim()].join(
    '\n',
  );

  return {
    mode: options.compactIndex.mode,
    system,
    user,
    estimatedSystemTokens: estimateDeepSeekTokens(system),
    estimatedUserTokens: estimateDeepSeekTokens(user),
    indexStats: options.compactIndex.stats,
  };
}

/** OpenAI Chat Completions 兼容工具定义（`tiered` 模式下传给 DeepSeek / 兼容 API）。 */
export const DIRECTOR_OPENAI_TOOLS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'search_characters',
      description: '按角色中文名、别称或立绘 ID 检索全量角色立绘包及其形态标签。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '角色名、别称或关键词' },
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
      description: '按地域、室内/室外或场景关键词检索全量背景 ID。',
      parameters: {
        type: 'object',
        properties: {
          region: { type: 'string', description: '地域名，如 罗德岛、龙门、维多利亚、卡兹戴尔' },
          setting: { type: 'string', enum: ['indoor', 'outdoor'], description: '室内或室外' },
          keywords: {
            type: 'array',
            items: { type: 'string' },
            description: '场景关键词数组，如 ["街道", "夜晚", "废墟"]',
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
      description: '按氛围情绪、地域与强度（1-3）检索全量 BGM key。',
      parameters: {
        type: 'object',
        properties: {
          mood: { type: 'string', description: '情绪词，如 战斗、紧张、日常、悲伤、悬疑、平静' },
          region: { type: 'string', description: '可选地域名' },
          intensity: { type: 'integer', enum: [1, 2, 3], description: '强度 1(舒缓)-3(激烈)' },
        },
        required: ['mood'],
        additionalProperties: false,
      },
    },
  },
];
