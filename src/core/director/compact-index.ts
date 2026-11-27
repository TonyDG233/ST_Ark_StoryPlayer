/**
 * DeepSeek 友好双模式紧凑索引生成器与按楼层无状态提示词装配器：
 * - `tiered`（默认）：Top 高频分组静态字典 + 受控 Tool Call（最多 2-3 轮）检索长尾资产；
 * - `full`：全量规范角色 / 分类背景 / BGM 静态前缀字典，单轮零 Tool Call 直出；
 * - System Prompt 100% 字节序确定（无时间戳/随机源），最大化 DeepSeek KV Prefix Cache 命中；
 * - User Prompt 极薄无状态：仅含「上一楼压缩舞台快照（<=150 tokens）」+「当前楼层正文」，绝不拼接历史聊天。
 */

import { CORE_EMOTION_NAMES } from '../data/catalogs';
import type { StageState } from '../stage/stage-at';
import { type PretaggedFloorResult, pretagFloorMessage } from './block-pretagger';
import type {
  BackgroundMeta,
  BgmMeta,
  CharacterEntitySummary,
  CharacterPackMeta,
  DirectorCatalogBundle,
} from './catalog-adapter';
import { COMPACT_EFFECTOR_PLAYBOOK } from './effector-playbook';
import type { CustomDirectorPromptProfile } from './runtime-catalog';
import { PRTS_WIKI_OPENAI_TOOL, VFS_OPENAI_TOOLS } from './vfs-tools';

export const DEFAULT_MAX_AGENT_TURNS = 15;
export const MAX_ALLOWED_AGENT_TURNS = 30;
export const DEFAULT_MAX_CONTEXT_TOKENS = 400_000;
export const MIN_CONTEXT_TOKENS = 8_000;
export const MAX_ALLOWED_CONTEXT_TOKENS = 1_000_000;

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

export interface RecentAssetsContext {
  readonly backgrounds?: readonly string[];
  readonly portraitPacks?: readonly string[];
  readonly lastSpeaker?: string;
  readonly lastLineExcerpt?: string;
}

export interface DirectorFloorPrompt {
  readonly mode: CompactIndexMode;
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

/** 过滤视觉重复包与冗余早期 NPC 重复包，仅保留主常规包 + 所有差异形态（异格/早年/换装/战损/伪装）。 */
function pickRepresentativePacks(entity: CharacterEntitySummary): readonly CharacterPackMeta[] {
  const nonDup = entity.packs.filter((p) => p.visualDuplicateOf === undefined);
  const pool = nonDup.length > 0 ? nonDup : entity.packs;
  const picked: CharacterPackMeta[] = [];
  let hasRegular = false;
  for (const pack of pool) {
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
  return picked.length > 0 ? picked : pool.slice(0, 1);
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
      ? '常规楼层尽量在 0–3 轮内直接输出最终 JSONL 以保持流畅体验；若正文出现未收录在下方高频字典中的角色、场景背景或 BGM，请使用 vfs_grep（检索 /catalog/*.tsv）或 search_characters / search_backgrounds / search_bgm 确认真实 ID；遇复杂跨楼指代时可用 vfs_grep("/chat", ...) + 分窗 vfs_read 回查前文（可先读 /chat/schema 了解结构）。注意：BGM 字典目前尚未全部完成情绪打标，每当你需要切换 BGM 且对候选英文 key 的实际氛围/所属活动没有把握时，请主动调用 search_prts_wiki 查验（结果会自动本地缓存，二次零耗时复用），切忌盲猜导致给严肃/废墟场景错配轻快搞笑曲目。严禁凭空编造字典外 ID。'
      : '当前为全量静态索引模式（角色与全量 1,081 场景背景均已完整收录于下方字典），但仍开放 /chat、/docs/effectors.md 检索与 search_prts_wiki 联网工具：无需重复搜索本地角色/背景字典；遇复杂跨楼指代/伏笔时用 vfs_grep("/chat", ...) + 分窗 vfs_read 查阅前文（可先读 /chat/schema）。特别注意：BGM 字典目前尚未全部完成中文情绪打标，每当你需要切换 BGM 且对候选英文 key 的实际氛围/所属活动不确定时，请主动调用 search_prts_wiki 核验（结果会本地持久化缓存，二次零耗时复用），切忌仅凭英文片段盲猜给严肃/废墟场景错配 comedy 等违和曲目。严禁凭空编造字典外 ID。';

  return [
    '你是《明日方舟》视觉小说旁路舞台导演。你的任务是将输入的单楼层剧情正文拆分为节奏自然的演出节拍，并只输出严格 JSONL（每行一个 JSON 对象，不包裹 markdown 代码块、不输出任何解释文字）。',
    '',
    '## 输出 JSONL 协议（严格区分 stage.set 与 stage.patch）',
    '每行格式：{"slice": <正整数递增>, "op": "stage.set" | "stage.patch" | "stage.clear" | "director.scratchpad", "payload": { ... }}',
    '- **stage.set（硬切场 / 重置场景）**：仅用于开场定场或切换到新地点/新时间/梦境/回忆时。执行 stage.set 会自动清空上一场景遗留的 subtitle / sticker / curtain / bgeffect，以及未在本次 actors 中显式声明的所有旧立绘！若同一批人物连贯走入相邻场景，请在 stage.set 的 actors 中显式声明出场，或同场使用 stage.patch。',
    '- **stage.patch（同场增量更新）**：同一场景内推进对话、旁白、立绘表情/焦点变化、震屏/闪光等，保留当前背景、在场立绘与环境粒子，仅更新变化字段。',
    'stage.* 的 payload 允许字段：',
    '- background: string（场景背景 ID，仅在开场定场或 stage.set 换场时设置）',
    '- bgm: string（BGM 曲目 key，仅在切曲或开场时设置）',
    '- sfx: string（可选瞬时音效 key）',
    '- bgeffect: { "name": "rain" | "snow" | "embers" | "dust" | "fog" | "sparkles" | "none" }',
    '- effect: { "name": "slash" | "spark" | "glitch", "durationMs"?: 160..420 }',
    '- curtain: { "alpha": 0..0.65 }',
    '- actors: Array<{ "action": "enter" | "pose" | "exit", "slot": 0 | 1 | 2, "portraitId"?: string, "emotion"?: string }>',
    '  - 站位规则：单人用 slot=1（中），双人用 slot=0（左）与 slot=2（右），三人用 0/1/2。',
    `  - emotion 只能取 13 核心情绪之一：${emotions}。`,
    '- focus: 0 | 1 | 2 | "all" | "none"（当前发言焦点槽位，非焦点自动变暗；**严禁在发言角色立绘仍在场时输出 focus="none"**，若为画外音/回忆耳语/离场独白，必须先将该角色 exit 或用 stage.set 清场）',
    '- cameraShake: { "amplitude": 8..32, "durationMs": 180..450 }',
    '- flash: { "color": "#ffffff" | "#cc2222", "durationMs": 120..220 }',
    '- fade: { "direction": "in" | "out", "color": "#000000", "durationMs": 250..600 }',
    '- subtitle / sticker: string（单拍短暂地点/时间报幕或极短浮字，推进至下一拍或下一次 stage.set 时自动淡出回收；**使用 subtitle 做地点/时间报幕时，严禁在同一拍的 text 对话框中机械重复完全相同的地点名**）',
    '- speaker: string（说话人显示名；旁白/动作描写必须省略 speaker）',
    '- text: string（该节拍的台词或旁白正文，保持原意忠实，不要凭空续写剧情；带 speaker 的口语台词禁止保留外层双引号）',
    '- decision: { "options": string[] }（仅当原文确有玩家选项块时，在终拍输出 2-6 个选项）',
    'director.scratchpad 控制帧（可选，置于末行）：',
    '- {"slice": <n>, "op": "director.scratchpad", "payload": {"note": "【场景时间】... 【在场与近期角色】... 【导演备忘】..."}}（≤ 300 字，供下一楼无状态延续）',
    '',
    COMPACT_EFFECTOR_PLAYBOOK,
    '',
    '## 节拍切分、对话旁白分离、区块裁定与检索约束',
    '1. 防对话框溢出与节拍粒度：每拍 text 舒适长度建议 40–90 字（上限不超过 100 字）。遇到大段环境描写、心理独白或长发言，必须主动按语义/句读拆成多条连续节拍，绝不把整段数百字塞进单个对话框。',
    '2. 严格分离人物口语与动作描写（视觉小说铁律）：',
    '   - 凡人物动作、神态、手势、走位、内心独白或环境描写，必须作为独立旁白帧输出（省略 speaker，切忌把动作描写挂在人物 speaker 名下）。',
    '   - 仅当角色真正开口说话时才设置 speaker（同时把对应立绘槽位设为 focus；严禁在发言人立绘仍在场时设 focus="none"），且 text 中必须剥离外层中/英文双引号（如“…”/"..."），只保留纯口语内容。',
    '   - 若原文同一句混合了「动作 + “台词” + 续接动作」（如“阿米娅抬起头：‘博士，准备好了。’她按下了确认键。”），必须拆为 2–3 条独立连续节拍（旁白动作帧 → 纯口语对白帧 → 旁白动作帧）。',
    '3. 两段式区块最终裁定：若输入附带脚本预标注的 [BLOCK ... hint=...] 标记，请由你做最终定音——只将真正属于剧情叙事/对话的区块演成 text；思考链（probable_cot）与状态栏/变量元信息（probable_status）严禁朗读成旁白，但可吸收其地点/时间/人物状态作为选图参考；若出现玩家选项块（probable_choices），将其原意转为终拍 decision。',
    '4. 切场清场与多状态连贯性：切到新地点/新时间/幻境时务必使用 stage.set 重置旧立绘与过场元素；同场推进务必使用 stage.patch 并省略 background 与 bgm；若正文无换装/战损/回忆线索，在场角色默认继承上一楼快照与导演记事板中的 packId。',
    `5. 资产与历史检索策略：${toolPolicy}`,
    '6. 只读旁路铁律：绝不修改或指令改写宿主对话内容，只输出舞台 JSONL。',
  ].join('\n');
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
  /** 预留给后续阶段的自定义提示词扩展口（当前默认不启用）。 */
  readonly customPromptProfile?: CustomDirectorPromptProfile | null;
}): DirectorFloorPrompt {
  const baseRules = buildStaticSystemRules(options.compactIndex.mode);
  const extraRules = options.customPromptProfile?.extraRulesAppend?.trim();
  const rules =
    extraRules !== undefined && extraRules.length > 0 ? `${baseRules}\n\n${extraRules}` : baseRules;
  const system = `${rules}\n\n${options.compactIndex.text}`;

  const pretag = pretagFloorMessage(options.prose, options.variables);
  const snapshotText = formatCompressedStageSnapshot(options.previousStage);

  const userLines: string[] = [`[上一楼舞台快照] ${snapshotText}`];

  if (options.recentAssets !== undefined && options.recentAssets !== null) {
    const parts: string[] = [];
    if (options.recentAssets.backgrounds && options.recentAssets.backgrounds.length > 0) {
      parts.push(`背景: ${options.recentAssets.backgrounds.slice(0, 4).join(', ')}`);
    }
    if (options.recentAssets.portraitPacks && options.recentAssets.portraitPacks.length > 0) {
      parts.push(`角色包: ${options.recentAssets.portraitPacks.slice(0, 5).join(', ')}`);
    }
    if (parts.length > 0) {
      userLines.push(`[近期已用资产] ${parts.join(' | ')}`);
    }
    if (options.recentAssets.lastLineExcerpt) {
      const who = options.recentAssets.lastSpeaker ? `${options.recentAssets.lastSpeaker}: ` : '';
      userLines.push(`[上一楼末句锚点] ${who}${options.recentAssets.lastLineExcerpt}`);
    }
  }

  if (
    typeof options.directorScratchpad === 'string' &&
    options.directorScratchpad.trim().length > 0
  ) {
    userLines.push(`[导演记事板] ${options.directorScratchpad.trim().slice(0, 320)}`);
  }

  if (pretag.statusClues.length > 0) {
    userLines.push(`[状态栏场景线索] ${pretag.statusClues.join(' | ')}`);
  }

  userLines.push('[当前楼层正文]', pretag.formattedForDirector);
  const user = userLines.join('\n');

  return {
    mode: options.compactIndex.mode,
    system,
    user,
    pretag,
    estimatedSystemTokens: estimateDeepSeekTokens(system),
    estimatedUserTokens: estimateDeepSeekTokens(user),
    indexStats: options.compactIndex.stats,
  };
}

/** 兼容语义检索工具（仅 tiered 模式注入；full 模式已内置全量静态字典无需重复检索）。 */
const LEGACY_CATALOG_SEARCH_TOOLS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'search_characters',
      description: '按角色中文名、别称或立绘 ID 检索全量去重角色立绘包及其形态标签。',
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
      description: '按地域、室内/室外或场景关键词检索全量 1,081 场景背景 ID 与中文画面标签。',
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

/** 按索引模式与开关动态组装工具列表：`full` 保留 VFS（/chat & /docs）+ PRTS Wiki；`tiered` 额外包含本地目录检索。 */
export function getDirectorToolsForMode(
  mode: CompactIndexMode,
  options?: { readonly enablePrtsWikiSearch?: boolean },
): readonly OpenAiToolDefinition[] {
  const withWiki = options?.enablePrtsWikiSearch !== false;
  const base: OpenAiToolDefinition[] = [...VFS_OPENAI_TOOLS];
  if (withWiki) {
    base.push(PRTS_WIKI_OPENAI_TOOL);
  }
  if (mode === 'tiered') {
    base.push(...LEGACY_CATALOG_SEARCH_TOOLS);
  }
  return base;
}

/** 默认全量工具定义（`tiered` + PRTS Wiki，保持向后导出兼容）。 */
export const DIRECTOR_OPENAI_TOOLS: readonly OpenAiToolDefinition[] = getDirectorToolsForMode(
  'tiered',
  { enablePrtsWikiSearch: true },
);
