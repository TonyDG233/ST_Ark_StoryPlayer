/**
 * 共享纯 TS 导演核心执行引擎（零 DOM / SillyTavern / Node API）：
 * - 由浏览器扩展（`src/adapters/browser-director.ts`）与 Playground Runner（`scripts/playground/director-runner.mjs`）
 *   共同调用，彻底消除双端行为漂移；
 * - 采用「统一同头（Unified Header）+ D0 零静态字典 + 扁平 JSONL 协议 + 全局统一思考深度」架构：
 *   - 单阶段、两阶段 Stage 1 与 Stage 2 共享 100% 逐字节一致的 `[System Prompt + 完整 Tools]` 前缀，
 *     仅通过末尾 `user` 任务指令区分当前阶段目标，最大化服务端 KV Cache 命中率且保留 Stage 2 的 VFS 查阅能力；
 *   - 阶段二前置稳定 `user(已核验素材通告单) + assistant(固定确认)`，使 Batch 2..N 额外命中通告单前缀缓存；
 *   - `twoStageThresholdChars` / `stage2BatchMaxChars` / `stage2BatchMaxLines` 全部配置化可调。
 */

import {
  type CharacterLockRule,
  type CompileAnnotationsResult,
  compileFromAnnotations,
} from '../compile/from-annotations';
import type { StageOp, StageScript } from '../ir/schema';
import { stageAt } from '../stage/stage-at';
import {
  formatLineId,
  type PretaggedFloorResult,
  type ProseLine,
  pretagFloorMessage,
} from './block-pretagger';
import type { DirectorCatalogBundle } from './catalog-adapter';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
  buildRepairHint,
  buildUnifiedDirectorSystemPrompt,
  type CompactDirectorIndex,
  type CompactIndexMode,
  type CompressedStageSnapshot,
  clampMaxAgentTurns,
  clampMaxContextTokens,
  clampMaxOutputTokens,
  estimateDeepSeekTokens,
  extractCompressedStageSnapshot,
  formatCompressedStageSnapshot,
  formatFloorOutlineForPrompt,
  getDirectorToolsForMode,
  type OpenAiToolDefinition,
  type RecentAssetsContext,
} from './compact-index';
import { DEFAULT_DIRECTOR_PROMPTS, joinPromptLines, renderPromptTemplate } from './default-prompts';
import {
  type DirectorWriteMode,
  normalizeReasoningEffort,
  type ReasoningEffort,
  shouldOmitTemperature,
} from './draft-store';
import {
  isStrictlyBetterRevision,
  lintDirectorBatch,
  type StagingLintIssue,
} from './staging-linter';
import { runTool } from './tools';
import {
  buildDirectorVfs,
  createVfsToolExecutionState,
  isVfsToolName,
  runVfsTool,
  type VfsChatFloorInput,
} from './vfs-tools';
import type { ResolvedWorldbookPortraitContext } from './worldbook-matcher';

export const STAGE1_INLINE_PROSE_LIMIT_CHARS = 28_000;
/** 默认双阶段起切字数阈值（0 = `d0`/`tiered` 默认始终走两阶段；设为正数如 3500 则 ≤ 该字数自动走单阶段）。 */
export const DEFAULT_TWO_STAGE_THRESHOLD_CHARS = 0;
export const STAGE2_SINGLE_BATCH_MAX_CHARS = 3500;
export const STAGE2_BATCH_MAX_LINES = 48;
export const STAGE2_BATCH_MAX_CHARS = 3200;
export const STAGE2_MIN_TAIL_LINES = 10;
export const STAGE2_MAX_MERGED_TAIL_CHARS = 3800;

export function clampTwoStageThresholdChars(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_TWO_STAGE_THRESHOLD_CHARS;
  }
  return Math.min(100_000, Math.max(0, Math.trunc(raw)));
}

export function clampStage2BatchMaxChars(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return STAGE2_BATCH_MAX_CHARS;
  }
  return Math.min(20_000, Math.max(800, Math.trunc(raw)));
}

export function clampStage2BatchMaxLines(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return STAGE2_BATCH_MAX_LINES;
  }
  return Math.min(200, Math.max(10, Math.trunc(raw)));
}

const DEFAULT_ENGINE_REQUEST_TIMEOUT_MS = 480_000;

export type DirectorPipelineMode = 'auto' | 'two-stage' | 'single';

export interface DirectorEngineSettings {
  readonly apiBase: string;
  readonly model: string;
  readonly apiKey: string;
  readonly indexMode: CompactIndexMode;
  readonly maxAgentTurns: number;
  readonly maxContextTokens: number;
  readonly maxOutputTokens: number;
  /** 全局统一思考深度（作用于全会话所有阶段与轮次；默认 `""` 不传，保持模型默认推理行为）。 */
  readonly reasoningEffort: ReasoningEffort;
  /** 自动管线双阶段起切字数阈值（0 = 始终双阶段；正数表示纯正文 ≤ 该字数时走单阶段）。 */
  readonly twoStageThresholdChars?: number;
  /** 阶段二单批最大字符数（默认 3200，可调 800..20000）。 */
  readonly stage2BatchMaxChars?: number;
  /** 阶段二单批最大自然段行数（默认 48，可调 10..200）。 */
  readonly stage2BatchMaxLines?: number;
  /** 实验性功能（默认 false 关闭）：是否在批级流式输出前对 Warning 级演出缺陷触发至多 1 轮返工。 */
  readonly experimentalStagingLint?: boolean;
  readonly enablePrtsWikiSearch: boolean;
  readonly temperature?: number;
  /** 可选覆盖管线形态：`auto` 按 `indexMode` 与 `twoStageThresholdChars` 分流，`single`/`two-stage` 强制指定。 */
  readonly pipelineMode?: DirectorPipelineMode;
}

export interface PrtsWikiSearchDelegateResult {
  readonly query: string;
  readonly cached: boolean;
  readonly hits: readonly unknown[];
}

export type PrtsWikiSearchDelegate = (options: {
  readonly query: string;
  readonly assetKey?: string;
  readonly limit?: number;
  readonly fetchImpl: typeof fetch;
}) => Promise<PrtsWikiSearchDelegateResult>;

export interface DirectorEngineTraceStep {
  readonly turn: number;
  readonly stage: 'stage1' | 'stage2' | 'single';
  readonly batchIndex?: number;
  readonly kind: 'model_turn' | 'tool_call' | 'format_repair' | 'staging_lint_revision';
  readonly toolName?: string;
  readonly argsPreview?: string;
  readonly args?: unknown;
  readonly durationMs: number;
  readonly ok?: boolean;
  readonly hits?: number;
  readonly cached?: boolean;
  readonly finishReason?: string;
  readonly reasoningTokens?: number;
  readonly turnUsage?: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly cacheHitTokens: number;
    readonly cacheMissTokens: number;
    readonly reasoningTokens: number;
  };
  readonly resultPreview?: string;
  readonly resultFull?: string;
  readonly outputPreview?: string;
}

export interface DirectorEngineUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly cacheHitTokens: number;
  readonly cacheMissTokens: number;
  readonly reasoningTokens: number;
  readonly visibleCompletionTokens: number;
  readonly cacheHitRate: number;
  readonly maxTurnPromptTokens: number;
  readonly contextUsagePct: number;
}

export interface ValidatedScenePlan {
  readonly lines: string;
  readonly locationTitle?: string;
  readonly locationSubtitle?: string;
  readonly background?: string;
  readonly bgm?: string;
  readonly bgeffect?: string;
  readonly summary?: string;
}

export interface ValidatedCharacterPlan {
  readonly name: string;
  readonly portraitId: string;
  readonly form?: string;
  readonly emotions: readonly string[];
  readonly note?: string;
}

export interface ValidatedGenericNpcPlan {
  readonly role: string;
  readonly packId: string;
  readonly note?: string;
}

export interface ValidatedBackgroundPlan {
  readonly id: string;
  readonly label?: string;
  readonly use?: string;
}

export interface ValidatedBgmPlan {
  readonly key: string;
  readonly titleZh?: string;
  readonly mood?: string;
}

export interface ValidatedSfxPlan {
  readonly key: string;
  readonly nameZh?: string;
  readonly use?: string;
}

export interface ValidatedAssetSheet {
  readonly scenes: readonly ValidatedScenePlan[];
  readonly characters: readonly ValidatedCharacterPlan[];
  readonly genericNpcs: readonly ValidatedGenericNpcPlan[];
  readonly backgrounds: readonly ValidatedBackgroundPlan[];
  readonly bgms: readonly ValidatedBgmPlan[];
  readonly sfx: readonly ValidatedSfxPlan[];
  readonly notes: string;
  readonly rejectedIds: readonly string[];
  readonly parseOk: boolean;
}

export interface Stage2BatchPlan {
  readonly batchIndex: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly lines: readonly ProseLine[];
  readonly charCount: number;
}

export interface Stage2BatchExecutionStats {
  readonly batchIndex: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly lineCount: number;
  readonly charCount: number;
  readonly turns: number;
  readonly extraToolCalls: number;
  readonly repaired: boolean;
  readonly lintErrors?: number;
  readonly lintWarnings?: number;
  readonly lintRevised?: boolean;
  readonly lintAdopted?: boolean;
  readonly acceptedLines: number;
  readonly rejectedLines: number;
  readonly truncated: boolean;
  readonly failed: boolean;
  readonly durationMs: number;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
}

export interface Stage1ExecutionStats {
  readonly turns: number;
  readonly toolCalls: number;
  readonly zeroHitToolCalls: number;
  readonly durationMs: number;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly assetSheetParseOk: boolean;
  readonly acceptedAssetsCount: number;
  readonly rejectedIds: readonly string[];
}

export interface LineCoverageStats {
  readonly total: number;
  readonly covered: number;
  readonly ratio: number;
  readonly missingLines: readonly number[];
  readonly missingRanges: readonly string[];
}

export interface DirectorStageProgressEvent {
  readonly stage:
    | 'stage1_start'
    | 'stage1_tool'
    | 'stage1_ready'
    | 'stage2_batch_start'
    | 'stage2_batch_done'
    | 'single_start'
    | 'done'
    | 'aborted';
  readonly batchIndex?: number;
  readonly totalBatches?: number;
  readonly toolName?: string;
  readonly acceptedAssetsCount?: number;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly message: string;
}

export interface DirectorBatchCompiledEvent {
  readonly batchIndex: number;
  readonly totalBatches: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly isFinal: boolean;
  readonly failed: boolean;
  readonly partial: boolean;
  /** 本批新增的增量 StageOp[]（不含前序批，也不含 seedOps）。 */
  readonly newOps: readonly StageOp[];
  /** 仅首批（batchIndex === 0）可能非空：上一楼继承的 seedOps。 */
  readonly seedOps: readonly StageOp[];
  readonly batchJsonl: string;
  readonly sliceRange: { readonly start: number; readonly end: number };
  readonly acceptedLines: number;
  readonly warnings: readonly string[];
  readonly durationMs: number;
}

export interface DirectorEngineInput {
  readonly prose: string;
  readonly bundle: DirectorCatalogBundle;
  readonly compactIndexes?: Readonly<Partial<Record<CompactIndexMode, CompactDirectorIndex>>>;
  readonly settings: DirectorEngineSettings;
  readonly previousStage?: CompressedStageSnapshot | null;
  readonly recentAssets?: RecentAssetsContext | null;
  readonly directorScratchpad?: string | null;
  readonly recentFloors?: readonly VfsChatFloorInput[];
  readonly currentMesId?: number | null;
  readonly variables?: unknown;
  readonly playerNames?: readonly string[];
  readonly userCustomPortraitId?: string | null;
  readonly boundPlayerPortrait?: string | null;
  readonly characterLocks?: Readonly<Record<string, CharacterLockRule>>;
  readonly worldbookContext?: ResolvedWorldbookPortraitContext | null;
  readonly isUserDoctor?: boolean;
  readonly userPersona?: string | null;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl: typeof fetch;
  readonly searchPrtsWikiImpl?: PrtsWikiSearchDelegate | null;
  readonly onTraceStep?: (step: DirectorEngineTraceStep) => void;
  readonly onStageProgress?: (event: DirectorStageProgressEvent) => void;
  readonly onBatchCompiled?: (event: DirectorBatchCompiledEvent) => void | Promise<void>;
}

export interface DirectorEngineResult {
  readonly mode: CompactIndexMode;
  readonly pipelineMode: 'two-stage' | 'single';
  readonly writeMode: DirectorWriteMode;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly modelTurns: number;
  readonly toolCallCount: number;
  readonly stage2ExtraToolCalls: number;
  readonly zeroHitToolCalls: number;
  readonly batchSizes: readonly number[];
  readonly lineCoverage: LineCoverageStats;
  /** 兼容别名（基于自然段行号覆盖统计）。 */
  readonly anchorCoverage: {
    readonly total: number;
    readonly referenced: number;
    readonly skipped: number;
    readonly covered: number;
    readonly ratio: number;
    readonly missingRanges: readonly string[];
  };
  readonly repaired: boolean;
  readonly partial: boolean;
  readonly truncated: boolean;
  readonly completedLineRange: string | null;
  readonly finishReasons: readonly string[];
  readonly playerPortraitBlockedCount: number;
  readonly jsonl: string;
  readonly userPrompt: string;
  readonly trace: readonly DirectorEngineTraceStep[];
  readonly script: StageScript;
  readonly seedOps: readonly StageOp[];
  readonly playableScript: StageScript;
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly scratchpadNote: string | null;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly structuralErrors: readonly string[];
  readonly lintIssues?: readonly StagingLintIssue[];
  readonly lintRevisions?: number;
  readonly stats: CompileAnnotationsResult['stats'];
  readonly usage: DirectorEngineUsage;
  readonly stage1Stats: Stage1ExecutionStats | null;
  readonly stage2Batches: readonly Stage2BatchExecutionStats[];
  readonly assetSheet: ValidatedAssetSheet | null;
  readonly pretag: PretaggedFloorResult;
  readonly vfsMountedFiles: readonly string[];
  readonly estimatedSystemTokens: number;
  readonly estimatedUserTokens: number;
  readonly latencyMs: number;
}

interface OpenAiChatResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  error?: { message?: string };
  message?: string;
}

interface MutableUsageAcc {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  reasoningTokens: number;
  maxTurnPromptTokens: number;
}

function createUsageAcc(): MutableUsageAcc {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheMissTokens: 0,
    reasoningTokens: 0,
    maxTurnPromptTokens: 0,
  };
}

function extractTurnUsage(raw: OpenAiChatResponse['usage']): {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  reasoningTokens: number;
} {
  const prompt = Number(raw?.prompt_tokens ?? 0);
  const completion = Number(raw?.completion_tokens ?? 0);
  const total = Number(raw?.total_tokens ?? prompt + completion);
  const cacheHit = Number(
    raw?.prompt_cache_hit_tokens ?? raw?.prompt_tokens_details?.cached_tokens ?? 0,
  );
  const cacheMiss = Number(raw?.prompt_cache_miss_tokens ?? Math.max(0, prompt - cacheHit));
  const reasoning = Number(raw?.completion_tokens_details?.reasoning_tokens ?? 0);
  return {
    promptTokens: Number.isFinite(prompt) ? prompt : 0,
    completionTokens: Number.isFinite(completion) ? completion : 0,
    totalTokens: Number.isFinite(total) ? total : 0,
    cacheHitTokens: Number.isFinite(cacheHit) ? cacheHit : 0,
    cacheMissTokens: Number.isFinite(cacheMiss) ? cacheMiss : 0,
    reasoningTokens: Number.isFinite(reasoning) ? reasoning : 0,
  };
}

function addToUsageAcc(acc: MutableUsageAcc, turn: ReturnType<typeof extractTurnUsage>): void {
  acc.promptTokens += turn.promptTokens;
  acc.completionTokens += turn.completionTokens;
  acc.totalTokens += turn.totalTokens;
  acc.cacheHitTokens += turn.cacheHitTokens;
  acc.cacheMissTokens += turn.cacheMissTokens;
  acc.reasoningTokens += turn.reasoningTokens;
  if (turn.promptTokens > acc.maxTurnPromptTokens) {
    acc.maxTurnPromptTokens = turn.promptTokens;
  }
}

function finalizeUsageAcc(acc: MutableUsageAcc, maxContextTokens: number): DirectorEngineUsage {
  const cacheHitRate =
    acc.promptTokens > 0 ? Number(((acc.cacheHitTokens / acc.promptTokens) * 100).toFixed(1)) : 0;
  const contextUsagePct =
    maxContextTokens > 0
      ? Number(((acc.maxTurnPromptTokens / maxContextTokens) * 100).toFixed(1))
      : 0;
  return {
    promptTokens: acc.promptTokens,
    completionTokens: acc.completionTokens,
    totalTokens: acc.totalTokens,
    cacheHitTokens: acc.cacheHitTokens,
    cacheMissTokens: acc.cacheMissTokens,
    reasoningTokens: acc.reasoningTokens,
    visibleCompletionTokens: Math.max(0, acc.completionTokens - acc.reasoningTokens),
    cacheHitRate,
    maxTurnPromptTokens: acc.maxTurnPromptTokens,
    contextUsagePct,
  };
}

export function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:jsonl|json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

export function normalizeChatEndpoint(apiBase: string): string {
  const clean = apiBase.trim().replace(/\/+$/u, '');
  return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

export function buildSeedOpsFromSnapshot(snapshot?: CompressedStageSnapshot | null): StageOp[] {
  const seedOps: StageOp[] = [];
  if (!snapshot) {
    return seedOps;
  }
  if (snapshot.backgroundId) {
    seedOps.push({ op: 'stage.background', id: snapshot.backgroundId });
  }
  if (snapshot.bgmKey) {
    seedOps.push({ op: 'audio.bgm', key: snapshot.bgmKey });
  }
  for (const actor of snapshot.actors) {
    seedOps.push({ op: 'actor.enter', slot: actor.slot, portraitId: actor.portraitId });
  }
  return seedOps;
}

function normalizePlayerNames(raw?: readonly string[]): readonly string[] {
  const names = new Set<string>(['{{user}}']);
  if (raw !== undefined) {
    for (const item of raw) {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        names.add(trimmed);
      }
    }
  }
  return [...names];
}

function buildAssistantHistoryEntry(
  msg: { content?: string | null; reasoning_content?: string | null },
  toolCalls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>,
  fallbackContent?: string,
): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    role: 'assistant',
    content: msg.content ?? fallbackContent ?? null,
  };
  if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0) {
    entry.reasoning_content = msg.reasoning_content;
  }
  if (toolCalls !== undefined && toolCalls.length > 0) {
    entry.tool_calls = toolCalls;
  }
  return entry;
}

/** 按自然段行数与字符数将全楼切分为均衡的阶段二写稿批次（短楼仅 1 批）。 */
export function splitLinesIntoStage2Batches(
  lines: readonly ProseLine[],
  options?: {
    readonly singleBatchMaxChars?: number;
    readonly maxLines?: number;
    readonly maxChars?: number;
    readonly minTailLines?: number;
    readonly maxMergedTailChars?: number;
  },
): Stage2BatchPlan[] {
  if (lines.length === 0) return [];
  const totalChars = lines.reduce((s, l) => s + l.charCount, 0);
  const singleBatchMaxChars = options?.singleBatchMaxChars ?? STAGE2_SINGLE_BATCH_MAX_CHARS;
  if (
    totalChars <= singleBatchMaxChars &&
    options?.maxLines === undefined &&
    options?.maxChars === undefined
  ) {
    return [
      {
        batchIndex: 0,
        startLine: lines[0]?.lineNumber ?? 1,
        endLine: lines[lines.length - 1]?.lineNumber ?? 1,
        lines: [...lines],
        charCount: totalChars,
      },
    ];
  }
  const maxLines = options?.maxLines ?? STAGE2_BATCH_MAX_LINES;
  const maxChars = options?.maxChars ?? STAGE2_BATCH_MAX_CHARS;
  const minTailLines = options?.minTailLines ?? STAGE2_MIN_TAIL_LINES;
  const maxMergedTailChars = options?.maxMergedTailChars ?? STAGE2_MAX_MERGED_TAIL_CHARS;

  const rawBatches: ProseLine[][] = [];
  let current: ProseLine[] = [];
  let currentChars = 0;

  for (const line of lines) {
    const wouldExceed =
      current.length > 0 &&
      (current.length >= maxLines || currentChars + line.charCount > maxChars);
    if (wouldExceed) {
      rawBatches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(line);
    currentChars += line.charCount;
  }
  if (current.length > 0) {
    rawBatches.push(current);
  }

  // 若最后一块过短且合并后不超上限，则并入前一批以减少额外往返
  if (rawBatches.length >= 2) {
    const last = rawBatches[rawBatches.length - 1];
    const prev = rawBatches[rawBatches.length - 2];
    if (last !== undefined && prev !== undefined && last.length <= minTailLines) {
      const mergedChars =
        prev.reduce((s, l) => s + l.charCount, 0) + last.reduce((s, l) => s + l.charCount, 0);
      if (
        mergedChars <= maxMergedTailChars &&
        prev.length + last.length <= maxLines + minTailLines
      ) {
        prev.push(...last);
        rawBatches.pop();
      }
    }
  }

  return rawBatches.map((batch, idx) => ({
    batchIndex: idx,
    startLine: batch[0]?.lineNumber ?? 1,
    endLine: batch[batch.length - 1]?.lineNumber ?? 1,
    lines: batch,
    charCount: batch.reduce((s, l) => s + l.charCount, 0),
  }));
}

export function formatLineRanges(lineNumbers: readonly number[]): string[] {
  if (lineNumbers.length === 0) return [];
  const sorted = [...new Set(lineNumbers)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0] ?? 1;
  let prev = start;
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i] ?? prev;
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    ranges.push(
      start === prev ? formatLineId(start) : `${formatLineId(start)}..${formatLineId(prev)}`,
    );
    start = cur;
    prev = cur;
  }
  ranges.push(
    start === prev ? formatLineId(start) : `${formatLineId(start)}..${formatLineId(prev)}`,
  );
  return ranges;
}

function computeLineCoverage(
  lines: readonly ProseLine[],
  coveredLines: readonly number[],
): LineCoverageStats {
  const total = lines.length;
  if (total === 0) {
    return { total: 0, covered: 0, ratio: 1, missingLines: [], missingRanges: [] };
  }
  const coveredSet = new Set(coveredLines);
  const missingLines: number[] = [];
  let coveredCount = 0;
  for (const line of lines) {
    if (coveredSet.has(line.lineNumber)) {
      coveredCount += 1;
    } else if (!/^\s*(?:---+|===+|\*\*\*+|\.{3,}|…+)\s*$/u.test(line.text)) {
      missingLines.push(line.lineNumber);
    } else {
      // 纯切场分隔线不计入漏段
      coveredCount += 1;
    }
  }
  return {
    total,
    covered: coveredCount,
    ratio: Number((coveredCount / total).toFixed(4)),
    missingLines,
    missingRanges: formatLineRanges(missingLines),
  };
}

function tryExtractJsonObject(raw: string): Record<string, unknown> | null {
  const stripped = stripCodeFence(raw);
  try {
    const parsed: unknown = JSON.parse(stripped);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 尝试截取最外层 { ... }
  }
  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed: unknown = JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 确定性校验并去重阶段一产出的《本楼素材通告单》，同时预注入上一楼快照、世界书与立绘锁定资产。
 */
export function parseAndValidateAssetSheet(
  rawText: string,
  bundle: DirectorCatalogBundle,
  options?: {
    readonly previousStage?: CompressedStageSnapshot | null;
    readonly worldbookContext?: ResolvedWorldbookPortraitContext | null;
    readonly characterLocks?: Readonly<Record<string, CharacterLockRule>>;
    readonly userCustomPortraitId?: string | null;
  },
): ValidatedAssetSheet {
  const bgByLower = new Map<string, string>();
  const bgLabelById = new Map<string, string>();
  for (const id of bundle.allowedAssets.backgrounds) {
    bgByLower.set(id.toLowerCase(), id);
  }
  for (const bg of bundle.backgrounds) {
    bgLabelById.set(bg.id, bg.label);
  }

  const bgmByLower = new Map<string, string>();
  const bgmTitleByKey = new Map<string, string>();
  for (const key of bundle.allowedAssets.bgms) {
    bgmByLower.set(key.toLowerCase(), key);
  }
  for (const bgm of bundle.bgms) {
    const label = bgm.titleZh ?? bgm.displayName;
    if (label) bgmTitleByKey.set(bgm.key, label);
  }

  const sfxByLower = new Map<string, string>();
  const sfxNameByKey = new Map<string, string>();
  for (const key of bundle.allowedAssets.sfx ?? []) {
    sfxByLower.set(key.toLowerCase(), key);
  }
  for (const sfx of bundle.sfx) {
    if (sfx.nameZh) sfxNameByKey.set(sfx.key, sfx.nameZh);
  }

  const portraitSet = new Set(bundle.allowedAssets.portraits);
  const customUrls = new Set<string>();
  const addCustomIfUrl = (raw?: string | null): void => {
    if (typeof raw === 'string' && /^(?:https?:\/\/|data:image\/)/iu.test(raw.trim())) {
      customUrls.add(raw.trim());
    }
  };
  addCustomIfUrl(options?.userCustomPortraitId);
  if (options?.characterLocks) {
    for (const rule of Object.values(options.characterLocks)) {
      if (rule.mode === 'bind') addCustomIfUrl(rule.packId);
    }
  }

  const rejectedIds: string[] = [];
  const rejectedSet = new Set<string>();
  const recordRejected = (kind: string, rawId: string): void => {
    const tag = `${kind}:${rawId}`;
    if (!rejectedSet.has(tag)) {
      rejectedSet.add(tag);
      rejectedIds.push(tag);
    }
  };

  const resolveBg = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    const canonical = bgByLower.get(raw.toLowerCase());
    if (canonical === undefined) {
      recordRejected('bg', raw);
      return undefined;
    }
    return canonical;
  };

  const resolveBgm = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    const canonical = bgmByLower.get(raw.toLowerCase());
    if (canonical === undefined) {
      recordRejected('bgm', raw);
      return undefined;
    }
    return canonical;
  };

  const resolveSfx = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    const canonical = sfxByLower.get(raw.toLowerCase());
    if (canonical === undefined) {
      recordRejected('sfx', raw);
      return undefined;
    }
    return canonical;
  };

  const NO_ASSET_PLACEHOLDER_RE = /^(?:无|暂无|没有|none|null|n\/a|-)(?:$|[（(：:\s])/iu;

  const resolvePortrait = (raw?: string): string | undefined => {
    if (!raw || NO_ASSET_PLACEHOLDER_RE.test(raw)) return undefined;
    if (customUrls.has(raw) || portraitSet.has(raw)) return raw;
    const resolved = bundle.resolvePortraitRef(raw);
    if (resolved !== null && portraitSet.has(resolved)) {
      return resolved;
    }
    recordRejected('portrait', raw);
    return undefined;
  };

  const parsed = tryExtractJsonObject(rawText);
  const parseOk = parsed !== null;

  const bgMap = new Map<string, ValidatedBackgroundPlan>();
  const bgmMap = new Map<string, ValidatedBgmPlan>();
  const charMap = new Map<string, ValidatedCharacterPlan>();
  const npcMap = new Map<string, ValidatedGenericNpcPlan>();
  const sfxMap = new Map<string, ValidatedSfxPlan>();
  const scenes: ValidatedScenePlan[] = [];

  const upsertBg = (id: string, use?: string): void => {
    if (!bgMap.has(id)) {
      const label = bgLabelById.get(id);
      bgMap.set(id, {
        id,
        ...(label === undefined ? {} : { label }),
        ...(use === undefined ? {} : { use }),
      });
    }
  };

  const upsertBgm = (key: string, mood?: string): void => {
    if (!bgmMap.has(key)) {
      const titleZh = bgmTitleByKey.get(key);
      bgmMap.set(key, {
        key,
        ...(titleZh === undefined ? {} : { titleZh }),
        ...(mood === undefined ? {} : { mood }),
      });
    }
  };

  const upsertChar = (portraitId: string, name?: string, form?: string, note?: string): void => {
    if (!charMap.has(portraitId)) {
      const meta = bundle.packMeta[portraitId];
      const emotions = Object.keys(bundle.emotionMap[portraitId] ?? {});
      charMap.set(portraitId, {
        name: name ?? meta?.name ?? portraitId,
        portraitId,
        ...((form ?? meta?.stateLabel) ? { form: form ?? meta?.stateLabel } : {}),
        emotions,
        ...(note === undefined ? {} : { note }),
      });
    }
  };

  const upsertNpc = (packId: string, role?: string, note?: string): void => {
    if (!npcMap.has(packId)) {
      const meta = bundle.packMeta[packId];
      npcMap.set(packId, {
        role: role ?? meta?.name ?? packId,
        packId,
        ...(note === undefined ? {} : { note }),
      });
    }
  };

  const upsertSfx = (key: string, use?: string): void => {
    if (!sfxMap.has(key)) {
      const nameZh = sfxNameByKey.get(key);
      sfxMap.set(key, {
        key,
        ...(nameZh === undefined ? {} : { nameZh }),
        ...(use === undefined ? {} : { use }),
      });
    }
  };

  // 1. 预注入上一楼快照连续性资产（绝不丢失上楼背景/BGM/在场角色）
  if (options?.previousStage) {
    if (options.previousStage.backgroundId) {
      const bg = bgByLower.get(options.previousStage.backgroundId.toLowerCase());
      if (bg) upsertBg(bg, '上一楼延续背景');
    }
    if (options.previousStage.bgmKey) {
      const bgm = bgmByLower.get(options.previousStage.bgmKey.toLowerCase());
      if (bgm) upsertBgm(bgm, '上一楼延续BGM');
    }
    for (const actor of options.previousStage.actors) {
      const pid = bundle.resolvePortraitRef(actor.portraitId) ?? actor.portraitId;
      if (portraitSet.has(pid) || customUrls.has(pid)) {
        if (bundle.isGenericNpcPortrait(pid)) {
          upsertNpc(pid, actor.name ?? '上一楼在场NPC', `上一楼slot${actor.slot}`);
        } else {
          upsertChar(pid, actor.name, actor.stateLabel, `上一楼slot${actor.slot}`);
        }
      }
    }
  }

  // 2. 预注入用户手动立绘锁定与玩家专属立绘
  if (options?.userCustomPortraitId) {
    const pid = options.userCustomPortraitId.trim();
    if (portraitSet.has(pid) || customUrls.has(pid)) {
      upsertChar(pid, '{{user}}', '玩家专属立绘');
    }
  }
  if (options?.characterLocks) {
    for (const [charKey, rule] of Object.entries(options.characterLocks)) {
      if (rule.mode === 'bind') {
        const pid = bundle.resolvePortraitRef(rule.packId) ?? rule.packId;
        if (portraitSet.has(pid) || customUrls.has(pid)) {
          upsertChar(pid, charKey, '本聊锁定形态');
        }
      }
    }
  }

  // 3. 校验阶段一 AI 返回的资产清单
  if (parsed !== null) {
    if (Array.isArray(parsed.scenes)) {
      for (const rawScene of parsed.scenes) {
        if (rawScene === null || typeof rawScene !== 'object' || Array.isArray(rawScene)) continue;
        const s = rawScene as Record<string, unknown>;
        const linesRange = asTrimmedString(s.lines) ?? '';
        const bg = resolveBg(asTrimmedString(s.background));
        const bgm = resolveBgm(asTrimmedString(s.bgm));
        const locationTitle = asTrimmedString(s.locationTitle);
        const locationSubtitle = asTrimmedString(s.locationSubtitle);
        const bgeffect = asTrimmedString(s.bgeffect);
        const summary = asTrimmedString(s.summary);
        if (bg) upsertBg(bg, locationTitle ?? summary);
        if (bgm) upsertBgm(bgm, summary);
        scenes.push({
          lines: linesRange,
          ...(locationTitle === undefined ? {} : { locationTitle }),
          ...(locationSubtitle === undefined ? {} : { locationSubtitle }),
          ...(bg === undefined ? {} : { background: bg }),
          ...(bgm === undefined ? {} : { bgm }),
          ...(bgeffect === undefined ? {} : { bgeffect }),
          ...(summary === undefined ? {} : { summary }),
        });
      }
    }
    if (Array.isArray(parsed.backgrounds)) {
      for (const rawBg of parsed.backgrounds) {
        if (typeof rawBg === 'string') {
          const id = resolveBg(rawBg.trim());
          if (id) upsertBg(id);
        } else if (rawBg !== null && typeof rawBg === 'object' && !Array.isArray(rawBg)) {
          const obj = rawBg as Record<string, unknown>;
          const id = resolveBg(asTrimmedString(obj.id) ?? asTrimmedString(obj.background));
          if (id) upsertBg(id, asTrimmedString(obj.use));
        }
      }
    }
    if (Array.isArray(parsed.bgms)) {
      for (const rawBgm of parsed.bgms) {
        if (typeof rawBgm === 'string') {
          const key = resolveBgm(rawBgm.trim());
          if (key) upsertBgm(key);
        } else if (rawBgm !== null && typeof rawBgm === 'object' && !Array.isArray(rawBgm)) {
          const obj = rawBgm as Record<string, unknown>;
          const key = resolveBgm(asTrimmedString(obj.key) ?? asTrimmedString(obj.bgm));
          if (key) upsertBgm(key, asTrimmedString(obj.mood));
        }
      }
    }
    if (Array.isArray(parsed.characters)) {
      for (const rawChar of parsed.characters) {
        if (rawChar === null || typeof rawChar !== 'object' || Array.isArray(rawChar)) continue;
        const obj = rawChar as Record<string, unknown>;
        const rawPid =
          asTrimmedString(obj.portraitId) ?? asTrimmedString(obj.packId) ?? asTrimmedString(obj.id);
        const pid = resolvePortrait(rawPid);
        if (pid) {
          if (bundle.isGenericNpcPortrait(pid)) {
            upsertNpc(pid, asTrimmedString(obj.name), asTrimmedString(obj.note));
          } else {
            upsertChar(
              pid,
              asTrimmedString(obj.name),
              asTrimmedString(obj.form),
              asTrimmedString(obj.note),
            );
          }
        }
      }
    }
    if (Array.isArray(parsed.genericNpcs)) {
      for (const rawNpc of parsed.genericNpcs) {
        if (rawNpc === null || typeof rawNpc !== 'object' || Array.isArray(rawNpc)) continue;
        const obj = rawNpc as Record<string, unknown>;
        const rawPid =
          asTrimmedString(obj.packId) ?? asTrimmedString(obj.portraitId) ?? asTrimmedString(obj.id);
        const pid = resolvePortrait(rawPid);
        if (pid) {
          upsertNpc(
            pid,
            asTrimmedString(obj.role) ?? asTrimmedString(obj.name),
            asTrimmedString(obj.note),
          );
        }
      }
    }
    if (Array.isArray(parsed.sfx)) {
      for (const rawSfx of parsed.sfx) {
        if (typeof rawSfx === 'string') {
          const key = resolveSfx(rawSfx.trim());
          if (key) upsertSfx(key);
        } else if (rawSfx !== null && typeof rawSfx === 'object' && !Array.isArray(rawSfx)) {
          const obj = rawSfx as Record<string, unknown>;
          const key = resolveSfx(asTrimmedString(obj.key) ?? asTrimmedString(obj.sfx));
          if (key) upsertSfx(key, asTrimmedString(obj.use));
        }
      }
    }
  }

  return {
    scenes,
    characters: [...charMap.values()],
    genericNpcs: [...npcMap.values()],
    backgrounds: [...bgMap.values()],
    bgms: [...bgmMap.values()],
    sfx: [...sfxMap.values()],
    notes: parsed !== null ? (asTrimmedString(parsed.notes) ?? '') : '',
    rejectedIds,
    parseOk,
  };
}

/** 将已白名单核验的《本楼素材通告单》渲染为紧凑静态前缀（供阶段二跨批 KV-Cache 复用）。 */
export function formatValidatedAssetSheetMarkdown(
  sheet: ValidatedAssetSheet,
  options?: {
    readonly worldbookContext?: ResolvedWorldbookPortraitContext | null;
    readonly characterLocks?: Readonly<Record<string, CharacterLockRule>>;
    readonly userCustomPortraitId?: string | null;
  },
): string {
  const lines: string[] = ['## 本楼已核验素材通告单（以下全部 ID 已通过白名单核验，可直接选用）'];

  if (sheet.scenes.length > 0) {
    lines.push('### 场次规划');
    for (const s of sheet.scenes) {
      const parts = [
        s.lines ? `[${s.lines}]` : '',
        s.locationTitle
          ? `地点=${s.locationTitle}${s.locationSubtitle ? `·${s.locationSubtitle}` : ''}`
          : '',
        s.background ? `bg=${s.background}` : '',
        s.bgm ? `bgm=${s.bgm}` : '',
        s.bgeffect ? `bgeffect=${s.bgeffect}` : '',
        s.summary ? `(${s.summary})` : '',
      ].filter((p) => p.length > 0);
      if (parts.length > 0) lines.push(`- ${parts.join(' | ')}`);
    }
  }

  if (sheet.backgrounds.length > 0) {
    lines.push('### 可用背景');
    for (const bg of sheet.backgrounds) {
      const extra = [bg.label, bg.use]
        .filter((v): v is string => Boolean(v && v.length > 0))
        .join(' · ');
      lines.push(`- ${bg.id}${extra ? ` (${extra})` : ''}`);
    }
  }

  if (sheet.characters.length > 0) {
    lines.push('### 可用具名角色立绘');
    for (const ch of sheet.characters) {
      const em = ch.emotions.length > 0 ? ` | 表情: ${ch.emotions.join(',')}` : '';
      const form = ch.form ? `[${ch.form}]` : '';
      const note = ch.note ? ` | ${ch.note}` : '';
      lines.push(`- ${ch.name}${form}: ${ch.portraitId}${em}${note}`);
    }
  }

  if (sheet.genericNpcs.length > 0) {
    lines.push('### 可用泛化路人 NPC 立绘');
    for (const npc of sheet.genericNpcs) {
      lines.push(`- ${npc.role}: ${npc.packId}${npc.note ? ` (${npc.note})` : ''}`);
    }
  }

  if (sheet.bgms.length > 0) {
    lines.push('### 可用 BGM');
    for (const bgm of sheet.bgms) {
      const info = [bgm.titleZh, bgm.mood]
        .filter((v): v is string => Boolean(v && v.length > 0))
        .join(' · ');
      lines.push(`- ${bgm.key}${info ? ` (${info})` : ''}`);
    }
  }

  if (sheet.sfx.length > 0) {
    lines.push('### 可用音效 SFX');
    for (const sfx of sheet.sfx) {
      const info = [sfx.nameZh, sfx.use]
        .filter((v): v is string => Boolean(v && v.length > 0))
        .join(' · ');
      lines.push(`- ${sfx.key}${info ? ` (${info})` : ''}`);
    }
  }

  if (sheet.notes.length > 0) {
    lines.push(`### 统筹备注\n${sheet.notes}`);
  }

  const lockParts: string[] = [];
  if (options?.userCustomPortraitId?.trim()) {
    lockParts.push(`玩家专属立绘=${options.userCustomPortraitId.trim()}`);
  }
  if (options?.characterLocks) {
    for (const [k, rule] of Object.entries(options.characterLocks)) {
      lockParts.push(rule.mode === 'none' ? `${k}=无立绘` : `${k}=${rule.packId}`);
    }
  }
  if (lockParts.length > 0) {
    lines.push(`### 本聊立绘锁定\n${lockParts.join(' | ')}`);
  }

  if (
    options?.worldbookContext &&
    options.worldbookContext.mode !== 'off' &&
    options.worldbookContext.promptLines.length > 0
  ) {
    lines.push(
      `### 世界书激活形态参考\n${options.worldbookContext.promptLines.slice(0, 12).join('\n')}`,
    );
  }

  return lines.join('\n');
}

function formatBatchTailSnapshot(
  stage: ReturnType<typeof stageAt>,
  bundle: DirectorCatalogBundle,
  lastLines: readonly { readonly speaker?: string; readonly text: string }[],
  actorEmotions: ReadonlyMap<number, string>,
): string {
  const bg = stage.background ?? '无';
  const bgm = stage.audio.bgm ?? '无';
  const bgEffectNames = stage.bgEffects ? Object.keys(stage.bgEffects) : [];
  const bgeffect = bgEffectNames.length > 0 ? bgEffectNames.join(', ') : '无';
  const actorParts: string[] = [];
  for (const slot of [0, 1, 2, 3] as const) {
    const actor = stage.actors[slot];
    if (!actor) continue;
    const meta = bundle.packMeta[actor.portraitId];
    const em = actorEmotions.get(slot);
    const label = meta?.name ? `${meta.name}${em ? `/${em}` : ''}` : (em ?? '');
    actorParts.push(`slot${slot}=${actor.portraitId}${label ? `(${label})` : ''}`);
  }
  const lines: string[] = [
    `[上一批尾舞台状态] 背景: ${bg} | BGM: ${bgm} | 环境粒子: ${bgeffect} | 在场角色: ${actorParts.length > 0 ? actorParts.join(', ') : '无'}`,
  ];
  if (lastLines.length > 0) {
    lines.push('[上一批末 2 拍衔接]');
    for (const item of lastLines) {
      const who = item.speaker ? `${item.speaker}: ` : '(旁白) ';
      lines.push(`- ${who}${item.text.slice(0, 80)}`);
    }
  }
  return lines.join('\n');
}

/**
 * 共享纯 TS 导演执行主入口（同时驱动真酒馆浏览器端与本地 Playground）。
 */
export async function runDirectorEngine(
  options: DirectorEngineInput,
): Promise<DirectorEngineResult> {
  const startedAt = Date.now();
  const prose = options.prose.trim();
  if (prose.length === 0) {
    throw new Error('当前楼层正文为空，无法执行导演调度');
  }

  const { settings, bundle, fetchImpl } = options;
  const endpoint = normalizeChatEndpoint(settings.apiBase);
  const isLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//iu.test(endpoint);
  if (settings.apiKey.trim().length === 0 && !isLocal) {
    throw new Error('请先在播放器「设置 ⚙」中填写 API Key（或配置本地兼容代理地址）');
  }

  const mode: CompactIndexMode = settings.indexMode ?? 'd0';
  const maxAgentTurns = clampMaxAgentTurns(settings.maxAgentTurns);
  const maxContextTokens = clampMaxContextTokens(settings.maxContextTokens);
  const maxOutputTokens = clampMaxOutputTokens(settings.maxOutputTokens);
  const reasoningEffort = normalizeReasoningEffort(settings.reasoningEffort);
  const twoStageThresholdChars = clampTwoStageThresholdChars(settings.twoStageThresholdChars);
  const stage2BatchMaxChars = clampStage2BatchMaxChars(settings.stage2BatchMaxChars);
  const stage2BatchMaxLines = clampStage2BatchMaxLines(settings.stage2BatchMaxLines);
  const enableExperimentalStagingLint = settings.experimentalStagingLint === true;
  const requestTimeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.trunc(options.timeoutMs)
      : DEFAULT_ENGINE_REQUEST_TIMEOUT_MS;

  const compactIndex = options.compactIndexes?.[mode] ?? buildCompactDirectorIndex(bundle, mode);
  const effectivePlayerNames = normalizePlayerNames(options.playerNames);
  const userPersona =
    typeof options.userPersona === 'string' && options.userPersona.trim().length > 0
      ? options.userPersona.trim()
      : '';
  const hasUserPersona = userPersona.length > 0;
  const customPortrait = options.userCustomPortraitId ?? options.boundPlayerPortrait;
  const worldbookContext = options.worldbookContext ?? null;
  const mergedCharacterLocks: Record<string, CharacterLockRule> | undefined =
    worldbookContext !== null &&
    worldbookContext.mode === 'lock' &&
    Object.keys(worldbookContext.locks).length > 0
      ? {
          ...worldbookContext.locks,
          ...(options.characterLocks ?? {}),
        }
      : options.characterLocks
        ? { ...options.characterLocks }
        : undefined;

  const pretag = pretagFloorMessage(prose, options.variables);
  const effectivePipeline: 'two-stage' | 'single' =
    settings.pipelineMode === 'single'
      ? 'single'
      : settings.pipelineMode === 'two-stage'
        ? 'two-stage'
        : mode === 'full'
          ? 'single'
          : twoStageThresholdChars > 0 && pretag.proseChars <= twoStageThresholdChars
            ? 'single'
            : 'two-stage';

  // 统一同头：单阶段、两阶段 Stage 1 与 Stage 2 共享 100% 逐字节一致的 System Prompt 与完整工具集。
  const unifiedSystemPrompt = buildUnifiedDirectorSystemPrompt(compactIndex, maxAgentTurns);
  const unifiedTools = getDirectorToolsForMode(mode, {
    enablePrtsWikiSearch: settings.enablePrtsWikiSearch,
    writeMode: 'fast',
  });
  const vfs = buildDirectorVfs({
    bundle,
    ...(options.recentFloors === undefined ? {} : { recentFloors: options.recentFloors }),
    ...(options.currentMesId === undefined ? {} : { currentMesId: options.currentMesId }),
    currentFloorMarkdown: pretag.formattedCurrentFloorVfs,
    ...(pretag.hasMetaVfs ? { currentMetaMarkdown: pretag.formattedCurrentMetaVfs } : {}),
    ...(hasUserPersona ? { userPersona } : {}),
  });
  const vfsMountedFiles = Object.keys(vfs.files);
  const vfsState = createVfsToolExecutionState();

  const totalUsage = createUsageAcc();
  const traceSteps: DirectorEngineTraceStep[] = [];
  const finishReasons: string[] = [];
  const runtimeWarnings: string[] = [];
  const collectedLintIssues: StagingLintIssue[] = [];
  let totalLintRevisions = 0;
  let modelTurns = 0;
  let toolCallCount = 0;
  let stage2ExtraToolCalls = 0;
  let zeroHitToolCalls = 0;
  let repaired = false;
  let partial = false;
  let truncated = false;

  const emitTrace = (step: DirectorEngineTraceStep): void => {
    traceSteps.push(step);
    options.onTraceStep?.(step);
  };

  async function callChat(params: {
    readonly messages: Array<Record<string, unknown>>;
    readonly tools: readonly OpenAiToolDefinition[];
    readonly allowTools: boolean;
    readonly effort: ReasoningEffort;
    readonly temperature?: number;
  }): Promise<{
    readonly data: OpenAiChatResponse;
    readonly turnUsage: ReturnType<typeof extractTurnUsage>;
    readonly durationMs: number;
  }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), requestTimeoutMs);
    const onExternalAbort = () => ctrl.abort();
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error('导演请求已取消');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const turnStartedAt = Date.now();
    try {
      const omitTemp = shouldOmitTemperature(settings.model, params.effort);
      const tempVal = params.temperature ?? settings.temperature ?? 0.2;
      const bodyPayload: Record<string, unknown> = {
        model: settings.model,
        messages: params.messages,
        ...(!omitTemp ? { temperature: tempVal } : {}),
        ...(params.effort.length > 0 ? { reasoning_effort: params.effort } : {}),
        ...(maxOutputTokens > 0 ? { max_tokens: maxOutputTokens } : {}),
        ...(params.tools.length > 0
          ? { tools: params.tools, tool_choice: params.allowTools ? 'auto' : 'none' }
          : {}),
      };
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey.trim().length > 0
            ? { Authorization: `Bearer ${settings.apiKey.trim()}` }
            : {}),
        },
        body: JSON.stringify(bodyPayload),
        signal: ctrl.signal,
      });
      const text = await resp.text();
      let parsed: OpenAiChatResponse | null = null;
      try {
        parsed = JSON.parse(text) as OpenAiChatResponse;
      } catch {
        // 下方统一报错
      }
      if (!resp.ok) {
        const msg = parsed?.error?.message ?? parsed?.message ?? text.slice(0, 240);
        throw new Error(`导演接口返回 HTTP ${resp.status}：${msg}`);
      }
      if (parsed === null || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
        throw new Error('导演接口响应缺少有效 choices');
      }
      const turnUsage = extractTurnUsage(parsed.usage);
      addToUsageAcc(totalUsage, turnUsage);
      return { data: parsed, turnUsage, durationMs: Date.now() - turnStartedAt };
    } catch (err) {
      if (ctrl.signal.aborted) {
        if (options.signal?.aborted) {
          throw new Error('导演请求已取消');
        }
        throw new Error(`导演请求超时（超过 ${Math.round(requestTimeoutMs / 1000)} 秒）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async function executeReadOnlyToolCalls(
    stage: 'stage1' | 'stage2' | 'single',
    batchIndex: number | undefined,
    toolCalls: Array<{
      id?: string;
      type?: string;
      function?: { name?: string; arguments?: string };
    }>,
    messages: Array<Record<string, unknown>>,
  ): Promise<{ readonly callsExecuted: number; readonly zeroHits: number }> {
    const parsedCalls = toolCalls.map((tc, index) => {
      const fnName = tc?.function?.name ?? '';
      const rawArgs = tc?.function?.arguments ?? '';
      let parsedArgs: unknown = {};
      try {
        parsedArgs = rawArgs.trim().length > 0 ? JSON.parse(rawArgs) : {};
      } catch {
        parsedArgs = null;
      }
      return { tc, index, fnName, rawArgs, parsedArgs };
    });

    const outcomes = await Promise.all(
      parsedCalls.map(async (c) => {
        const tcStart = Date.now();
        let outcome: { ok: true; result: unknown } | { ok: false; error: string };
        let cachedHit = false;
        let hitsCount = 0;
        let isZeroHit = false;

        if (c.fnName === 'search_prts_wiki') {
          if (!settings.enablePrtsWikiSearch || !options.searchPrtsWikiImpl) {
            outcome = { ok: false, error: 'PRTS Wiki 联网检索未启用' };
          } else {
            const argObj =
              c.parsedArgs && typeof c.parsedArgs === 'object' && !Array.isArray(c.parsedArgs)
                ? (c.parsedArgs as Record<string, unknown>)
                : {};
            const wikiRes = await options.searchPrtsWikiImpl({
              query: typeof argObj.query === 'string' ? argObj.query : '',
              ...(typeof argObj.assetKey === 'string' ? { assetKey: argObj.assetKey } : {}),
              ...(typeof argObj.limit === 'number' ? { limit: argObj.limit } : {}),
              fetchImpl,
            });
            cachedHit = Boolean(wikiRes.cached);
            hitsCount = Array.isArray(wikiRes.hits) ? wikiRes.hits.length : 0;
            isZeroHit = hitsCount === 0;
            outcome = { ok: true, result: wikiRes };
          }
        } else if (isVfsToolName(c.fnName)) {
          outcome = runVfsTool(c.fnName, c.parsedArgs, vfs, vfsState);
          if (outcome.ok && outcome.result && typeof outcome.result === 'object') {
            const r = outcome.result as {
              matches?: unknown[];
              hits?: unknown[];
              entries?: unknown[];
              lines?: unknown[];
            };
            if (c.fnName === 'vfs_grep') {
              hitsCount = r.matches?.length ?? 0;
              isZeroHit = hitsCount === 0;
            } else {
              hitsCount = r.hits?.length ?? r.entries?.length ?? r.lines?.length ?? 1;
            }
          }
        } else {
          outcome = runTool(c.fnName as Parameters<typeof runTool>[0], c.parsedArgs, {
            index: bundle.index,
            context: { history: [], memory: [] },
            ...(worldbookContext !== null &&
            Object.keys(worldbookContext.activePackLabels).length > 0
              ? { worldbookPackLabels: worldbookContext.activePackLabels }
              : {}),
          });
          if (outcome.ok) {
            if (Array.isArray(outcome.result)) {
              hitsCount = outcome.result.length;
              isZeroHit = hitsCount === 0;
            } else if (outcome.result && typeof outcome.result === 'object') {
              const r = outcome.result as {
                hits?: unknown[];
                results?: Record<string, unknown>;
              };
              if (Array.isArray(r.hits)) {
                hitsCount = r.hits.length;
                isZeroHit = hitsCount === 0;
              } else if (r.results && typeof r.results === 'object') {
                hitsCount = Object.values(r.results).reduce<number>(
                  (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
                  0,
                );
                isZeroHit = hitsCount === 0;
              }
            }
          }
        }

        return {
          c,
          outcome,
          cachedHit,
          hitsCount,
          isZeroHit,
          durationMs: Date.now() - tcStart,
        };
      }),
    );

    let zeroHits = 0;
    for (const item of outcomes) {
      const serialized = JSON.stringify(
        item.outcome.ok ? item.outcome.result : { error: item.outcome.error },
      );
      toolCallCount += 1;
      if (stage === 'stage2') stage2ExtraToolCalls += 1;
      if (item.isZeroHit) {
        zeroHitToolCalls += 1;
        zeroHits += 1;
      }
      emitTrace({
        turn: modelTurns,
        stage,
        ...(batchIndex === undefined ? {} : { batchIndex }),
        kind: 'tool_call',
        toolName: item.c.fnName,
        argsPreview: item.c.rawArgs.slice(0, 260),
        args: item.c.parsedArgs,
        durationMs: item.durationMs,
        ok: item.outcome.ok,
        hits: item.hitsCount,
        ...(item.cachedHit ? { cached: true } : {}),
        resultPreview: serialized.slice(0, 360),
        resultFull: serialized,
      });
      messages.push({
        role: 'tool',
        tool_call_id: item.c.tc?.id ?? `call_${modelTurns}_${item.c.index}`,
        content: serialized,
      });
    }

    return { callsExecuted: outcomes.length, zeroHits };
  }

  const compileBase = {
    allowedAssets: bundle.allowedAssets,
    emotionMap: bundle.emotionMap,
    resolvePortrait: bundle.resolvePortraitRef,
    matchSpeakerToPortrait: bundle.matchSpeakerToPortrait,
    resolvePortraitEntity: (id: string) => bundle.packMeta[id]?.entityId ?? null,
    isGenericNpcPortrait: bundle.isGenericNpcPortrait,
    playerNames: effectivePlayerNames,
    ...(customPortrait === undefined ? {} : { userCustomPortraitId: customPortrait }),
    ...(mergedCharacterLocks === undefined ? {} : { characterLocks: mergedCharacterLocks }),
    ...(options.isUserDoctor === undefined ? {} : { isUserDoctor: options.isUserDoctor }),
    ...(options.previousStage?.actors ? { initialActors: options.previousStage.actors } : {}),
    silentMissingEmotionMap: true,
    maxBeatChars: 0,
  };

  function buildSharedUserContextLines(): string[] {
    const up = DEFAULT_DIRECTOR_PROMPTS.userPrompt;
    const lines: string[] = [
      `${up.previousStagePrefix} ${formatCompressedStageSnapshot(options.previousStage)}`,
    ];
    if (options.recentAssets) {
      const parts: string[] = [];
      if (options.recentAssets.backgrounds && options.recentAssets.backgrounds.length > 0) {
        parts.push(`背景: ${options.recentAssets.backgrounds.slice(0, 4).join(', ')}`);
      }
      if (options.recentAssets.portraitPacks && options.recentAssets.portraitPacks.length > 0) {
        parts.push(`角色包: ${options.recentAssets.portraitPacks.slice(0, 5).join(', ')}`);
      }
      if (parts.length > 0) {
        lines.push(`${up.recentAssetsPrefix} ${parts.join(' | ')}`);
      }
      if (options.recentAssets.lastLineExcerpt) {
        const who = options.recentAssets.lastSpeaker ? `${options.recentAssets.lastSpeaker}: ` : '';
        lines.push(`${up.lastLineAnchorPrefix} ${who}${options.recentAssets.lastLineExcerpt}`);
      }
    }
    if (
      typeof options.directorScratchpad === 'string' &&
      options.directorScratchpad.trim().length > 0
    ) {
      lines.push(`${up.scratchpadPrefix} ${options.directorScratchpad.trim().slice(0, 600)}`);
    }
    if (hasUserPersona) {
      lines.push(up.personaHint);
    }
    if (pretag.hasMetaVfs) {
      lines.push(up.metaVfsHint);
    }
    if (customPortrait || options.characterLocks) {
      const lockParts: string[] = [];
      if (customPortrait?.trim()) {
        lockParts.push(`玩家专属立绘=${customPortrait.trim()}`);
      }
      if (options.characterLocks) {
        for (const [k, rule] of Object.entries(options.characterLocks)) {
          if (k.trim().length > 0) {
            lockParts.push(rule.mode === 'none' ? `${k}=无立绘` : `${k}=${rule.packId}`);
          }
        }
      }
      if (lockParts.length > 0) {
        lines.push(`[本聊立绘锁定] ${lockParts.join(' | ')}`);
      }
    }
    if (
      worldbookContext !== null &&
      worldbookContext.mode !== 'off' &&
      worldbookContext.promptLines.length > 0
    ) {
      const modeNote =
        worldbookContext.mode === 'lock'
          ? '（世界书锁定模式：单形态已自动绑定，多形态并存可自由切换）'
          : '（世界书软标注：默认优先对齐当前激活形态，回忆/闪回或创意演出仍可自由切换其他形态）';
      lines.push(
        `[当前世界书激活形态]${modeNote}\n${worldbookContext.promptLines.slice(0, 12).join('\n')}`,
      );
    }
    if (pretag.statusClues.length > 0) {
      lines.push(`${up.statusCluesPrefix} ${pretag.statusClues.join(' | ')}`);
    }
    return lines;
  }

  try {
    let finalJsonl = '';
    let userPromptForLog = '';
    let estimatedSystemTokens = 0;
    let estimatedUserTokens = 0;
    let stage1Stats: Stage1ExecutionStats | null = null;
    const stage2BatchesStats: Stage2BatchExecutionStats[] = [];
    let validatedSheet: ValidatedAssetSheet | null = null;
    const batchSizes: number[] = [];

    if (effectivePipeline === 'two-stage') {
      // ============================================================
      // 阶段一：全楼素材规划（默认思考深度 · 产出并核验《本楼素材通告单》）
      // ============================================================
      const emitProgress = (event: DirectorStageProgressEvent): void => {
        try {
          options.onStageProgress?.(event);
        } catch {
          // 忽略外部进度监听异常
        }
      };

      const stage1Start = Date.now();
      emitProgress({
        stage: 'stage1_start',
        message: '选材检索中（阶段一全楼素材规划）…',
      });
      const stage1Usage = createUsageAcc();
      const maxStage1Turns = Math.min(Math.max(4, Math.floor(maxAgentTurns * 0.4)), 10);

      const stage1UserLines = buildSharedUserContextLines();
      if (pretag.proseChars <= STAGE1_INLINE_PROSE_LIMIT_CHARS) {
        stage1UserLines.push(
          DEFAULT_DIRECTOR_PROMPTS.userPrompt.currentFloorHeader,
          pretag.formattedLinesForDirector,
        );
      } else {
        stage1UserLines.push(
          DEFAULT_DIRECTOR_PROMPTS.userPrompt.incrementalFloorHeader,
          formatFloorOutlineForPrompt(pretag),
        );
      }
      stage1UserLines.push(
        '',
        renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.twoStage.stage1UserTask, {
          maxStage1Turns,
        }),
      );
      const stage1User = stage1UserLines.join('\n');
      userPromptForLog = stage1User;
      estimatedSystemTokens = estimateDeepSeekTokens(unifiedSystemPrompt);
      estimatedUserTokens = estimateDeepSeekTokens(stage1User);

      const stage1Messages: Array<Record<string, unknown>> = [
        { role: 'system', content: unifiedSystemPrompt },
        { role: 'user', content: stage1User },
      ];
      let stage1RawOutput = '';
      let stage1Turns = 0;
      let stage1ToolsCount = 0;
      let stage1ZeroHits = 0;
      let stage1LastPromptTokens = estimatedSystemTokens + estimatedUserTokens;

      while (stage1Turns < maxStage1Turns && modelTurns < maxAgentTurns) {
        const nearBudget = stage1LastPromptTokens >= Math.floor(maxContextTokens * 0.85);
        const isLastStage1Turn =
          stage1Turns >= maxStage1Turns - 1 || modelTurns >= maxAgentTurns - 1;
        const allowTools = unifiedTools.length > 0 && !isLastStage1Turn && !nearBudget;

        const { data, turnUsage, durationMs } = await callChat({
          messages: stage1Messages,
          tools: unifiedTools,
          allowTools,
          effort: reasoningEffort,
        });
        modelTurns += 1;
        stage1Turns += 1;
        addToUsageAcc(stage1Usage, turnUsage);
        if (turnUsage.promptTokens > 0) {
          stage1LastPromptTokens = turnUsage.promptTokens + turnUsage.completionTokens;
        }

        const choice = data.choices?.[0];
        const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';
        if (finishReason.length > 0) finishReasons.push(finishReason);
        const msg = choice?.message ?? {};
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        const hasTools = allowTools && toolCalls.length > 0;
        stage1RawOutput = typeof msg.content === 'string' ? msg.content : '';

        if (finishReason === 'length') {
          truncated = true;
          runtimeWarnings.push(
            `阶段一第 ${stage1Turns} 轮输出触及长度上限（finish_reason="length"）`,
          );
        }

        emitTrace({
          turn: modelTurns,
          stage: 'stage1',
          kind: 'model_turn',
          durationMs,
          ...(finishReason.length > 0 ? { finishReason } : {}),
          ...(turnUsage.reasoningTokens > 0 ? { reasoningTokens: turnUsage.reasoningTokens } : {}),
          turnUsage,
          ...(stage1RawOutput.length > 0 ? { outputPreview: stage1RawOutput.slice(0, 500) } : {}),
        });

        if (!hasTools) {
          break;
        }

        stage1Messages.push(buildAssistantHistoryEntry(msg, toolCalls));
        const firstToolName =
          typeof toolCalls[0]?.function?.name === 'string' ? toolCalls[0].function.name : undefined;
        emitProgress({
          stage: 'stage1_tool',
          ...(firstToolName ? { toolName: firstToolName } : {}),
          message: firstToolName
            ? `选材检索中（${firstToolName} 等 ${toolCalls.length} 项）…`
            : `选材检索中（${toolCalls.length} 项工具）…`,
        });
        const tcRes = await executeReadOnlyToolCalls(
          'stage1',
          undefined,
          toolCalls,
          stage1Messages,
        );
        stage1ToolsCount += tcRes.callsExecuted;
        stage1ZeroHits += tcRes.zeroHits;

        if (
          stage1Turns >= maxStage1Turns - 1 ||
          stage1LastPromptTokens >= Math.floor(maxContextTokens * 0.85)
        ) {
          stage1Messages.push({
            role: 'user',
            content: joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.twoStage.stage1ConvergenceHint),
          });
        }
      }

      validatedSheet = parseAndValidateAssetSheet(stage1RawOutput, bundle, {
        previousStage: options.previousStage ?? null,
        worldbookContext,
        characterLocks: mergedCharacterLocks,
        userCustomPortraitId: customPortrait ?? null,
      });

      const acceptedAssetsCount =
        validatedSheet.backgrounds.length +
        validatedSheet.characters.length +
        validatedSheet.genericNpcs.length +
        validatedSheet.bgms.length +
        validatedSheet.sfx.length;

      stage1Stats = {
        turns: stage1Turns,
        toolCalls: stage1ToolsCount,
        zeroHitToolCalls: stage1ZeroHits,
        durationMs: Date.now() - stage1Start,
        promptTokens: stage1Usage.promptTokens,
        cacheHitTokens: stage1Usage.cacheHitTokens,
        completionTokens: stage1Usage.completionTokens,
        reasoningTokens: stage1Usage.reasoningTokens,
        assetSheetParseOk: validatedSheet.parseOk,
        acceptedAssetsCount,
        rejectedIds: validatedSheet.rejectedIds,
      };

      if (validatedSheet.rejectedIds.length > 0) {
        runtimeWarnings.push(
          `[阶段一通告单核验] 拦截并剔除 ${validatedSheet.rejectedIds.length} 个未在白名单的幻觉 ID：${validatedSheet.rejectedIds.slice(0, 8).join(', ')}`,
        );
      }

      // 彻底丢弃阶段一全部检索与思考历史！
      stage1Messages.length = 0;

      // ============================================================
      // 阶段二：统一同头分批编剧写稿（100% 共享 [System + Full Tools] + 跨批复用核验通告单前缀）
      // ============================================================
      const assetSheetMd = formatValidatedAssetSheetMarkdown(validatedSheet, {
        worldbookContext,
        characterLocks: mergedCharacterLocks,
        userCustomPortraitId: customPortrait ?? null,
      });

      const batches = splitLinesIntoStage2Batches(pretag.lines, {
        maxChars: stage2BatchMaxChars,
        maxLines: stage2BatchMaxLines,
      });
      const effectiveBatches: Stage2BatchPlan[] =
        batches.length > 0
          ? batches
          : [
              {
                batchIndex: 0,
                startLine: 1,
                endLine: 1,
                lines: [
                  {
                    lineNumber: 1,
                    id: 'L001',
                    text: prose,
                    blockId: 'b1',
                    charCount: prose.length,
                  },
                ],
                charCount: prose.length,
              },
            ];

      const initialSeedOps = buildSeedOpsFromSnapshot(options.previousStage);
      const runningOps: StageOp[] = [...initialSeedOps];
      const runningActorEmotions = new Map<number, string>();
      let lastTailBeats: Array<{ speaker?: string; text: string }> = [];
      const collectedBatchJsonl: string[] = [];
      let nextBatchStartSlice = 1;
      let emittedStreamStart = false;

      emitProgress({
        stage: 'stage1_ready',
        totalBatches: effectiveBatches.length,
        acceptedAssetsCount,
        message: `素材通告单已就绪（${acceptedAssetsCount} 项），准备生成第 1/${effectiveBatches.length} 批…`,
      });

      const choiceBlocks = pretag.blocks.filter((b) => b.hint === 'probable_choices');
      const trailingChoiceText =
        choiceBlocks.length > 0 ? choiceBlocks.map((b) => b.rawText).join('\n') : '';

      for (let bIdx = 0; bIdx < effectiveBatches.length; bIdx += 1) {
        const batch = effectiveBatches[bIdx];
        if (batch === undefined) continue;

        if (options.signal?.aborted) {
          partial = true;
          runtimeWarnings.push(
            `阶段二批次 ${bIdx + 1}/${effectiveBatches.length}（${formatLineId(batch.startLine)}..${formatLineId(batch.endLine)}）因主动中止未执行！`,
          );
          if (emittedStreamStart) {
            await options.onBatchCompiled?.({
              batchIndex: bIdx,
              totalBatches: effectiveBatches.length,
              startLine: batch.startLine,
              endLine: batch.endLine,
              isFinal: true,
              failed: true,
              partial: true,
              newOps: [],
              seedOps: [],
              batchJsonl: '',
              sliceRange: { start: nextBatchStartSlice, end: nextBatchStartSlice - 1 },
              acceptedLines: 0,
              warnings: ['流式生成已中止，保留已完成的演出批次'],
              durationMs: 0,
            });
          }
          emitProgress({
            stage: 'aborted',
            batchIndex: bIdx,
            totalBatches: effectiveBatches.length,
            startLine: batch.startLine,
            endLine: batch.endLine,
            message: '生成已中止，保留已完成批次',
          });
          break;
        }

        if (modelTurns >= maxAgentTurns) {
          partial = true;
          runtimeWarnings.push(
            `已达到本楼最大轮次上限（${maxAgentTurns} 轮），阶段二批次 ${bIdx + 1}/${effectiveBatches.length}（${formatLineId(batch.startLine)}..${formatLineId(batch.endLine)}）未执行！`,
          );
          stage2BatchesStats.push({
            batchIndex: bIdx,
            startLine: batch.startLine,
            endLine: batch.endLine,
            lineCount: batch.lines.length,
            charCount: batch.charCount,
            turns: 0,
            extraToolCalls: 0,
            repaired: false,
            acceptedLines: 0,
            rejectedLines: 0,
            truncated: false,
            failed: true,
            durationMs: 0,
            promptTokens: 0,
            cacheHitTokens: 0,
            completionTokens: 0,
            reasoningTokens: 0,
          });
          if (emittedStreamStart) {
            await options.onBatchCompiled?.({
              batchIndex: bIdx,
              totalBatches: effectiveBatches.length,
              startLine: batch.startLine,
              endLine: batch.endLine,
              isFinal: true,
              failed: true,
              partial: true,
              newOps: [],
              seedOps: [],
              batchJsonl: '',
              sliceRange: { start: nextBatchStartSlice, end: nextBatchStartSlice - 1 },
              acceptedLines: 0,
              warnings: ['已达最大轮次上限，保留已完成批次'],
              durationMs: 0,
            });
          }
          break;
        }

        emitProgress({
          stage: 'stage2_batch_start',
          batchIndex: bIdx,
          totalBatches: effectiveBatches.length,
          startLine: batch.startLine,
          endLine: batch.endLine,
          message: emittedStreamStart
            ? `已开播（后台补齐第 ${bIdx + 1}/${effectiveBatches.length} 批）…`
            : `正在生成第 ${bIdx + 1}/${effectiveBatches.length} 批…`,
        });

        const batchStart = Date.now();
        const batchUsage = createUsageAcc();
        const isFirstBatch = bIdx === 0;
        const isLastBatch = bIdx === effectiveBatches.length - 1;
        const currentStage = stageAt(runningOps, runningOps.length - 1);

        const batchUserLines: string[] = [
          `[批次 ${bIdx + 1}/${effectiveBatches.length} · 行范围 ${formatLineId(batch.startLine)}..${formatLineId(batch.endLine)} · 共 ${batch.lines.length} 段 / ${batch.charCount} 字]`,
        ];
        if (isFirstBatch) {
          batchUserLines.push(
            `${DEFAULT_DIRECTOR_PROMPTS.userPrompt.previousStagePrefix} ${formatCompressedStageSnapshot(options.previousStage)}`,
          );
          if (!options.previousStage?.backgroundId) {
            batchUserLines.push(
              '[首楼开场提示] 请在第一拍用 "op":"stage.set" 设定开场背景与 BGM。',
            );
          }
          if (
            typeof options.directorScratchpad === 'string' &&
            options.directorScratchpad.trim().length > 0
          ) {
            batchUserLines.push(
              `${DEFAULT_DIRECTOR_PROMPTS.userPrompt.scratchpadPrefix} ${options.directorScratchpad.trim().slice(0, 600)}`,
            );
          }
        } else {
          batchUserLines.push(
            formatBatchTailSnapshot(currentStage, bundle, lastTailBeats, runningActorEmotions),
          );
          batchUserLines.push(
            '[衔接提示] 本批紧接上一批同一楼层继续演：若场景未变请直接省略 op 与未变背景/BGM，切勿重复开场切场。',
          );
        }

        batchUserLines.push(
          '[本批原文（请逐段完整演成扁平 JSONL 并标注 sourceLines，严禁漏段或缩写）]',
          batch.lines.map((l) => `${l.id} | ${l.text}`).join('\n'),
        );

        if (isLastBatch) {
          if (trailingChoiceText.length > 0) {
            batchUserLines.push(
              `[可选：末尾疑似玩家选项（仅供参考，若属剧情选项请在终拍输出 decision）]\n${trailingChoiceText}`,
            );
          }
          batchUserLines.push(
            '[末批收尾] 全批正文演完后，可在最后一行附加 {"op":"director.scratchpad","note":"..."}（≤ 600 字）。',
          );
        }

        batchUserLines.push(
          '',
          joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.twoStage.stage2BatchUserTask),
        );

        const batchMessages: Array<Record<string, unknown>> = [
          { role: 'system', content: unifiedSystemPrompt },
          { role: 'user', content: assetSheetMd },
          { role: 'assistant', content: DEFAULT_DIRECTOR_PROMPTS.twoStage.stage2AssetSheetAck },
          { role: 'user', content: batchUserLines.join('\n') },
        ];

        const maxBatchTurns = 3;
        let batchTurns = 0;
        let batchExtraTools = 0;
        let batchRawOutput = '';
        let batchLastMsg: { content?: string | null; reasoning_content?: string | null } = {};
        let batchTruncated = false;
        let batchRepaired = false;
        let batchRequestError: string | null = null;

        try {
          while (batchTurns < maxBatchTurns && modelTurns < maxAgentTurns) {
            const allowBatchTools =
              unifiedTools.length > 0 &&
              batchTurns < maxBatchTurns - 1 &&
              modelTurns < maxAgentTurns - 1;
            const { data, turnUsage, durationMs } = await callChat({
              messages: batchMessages,
              tools: unifiedTools,
              allowTools: allowBatchTools,
              effort: reasoningEffort,
            });
            modelTurns += 1;
            batchTurns += 1;
            addToUsageAcc(batchUsage, turnUsage);

            const choice = data.choices?.[0];
            const finishReason =
              typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';
            if (finishReason.length > 0) finishReasons.push(finishReason);
            const msg = choice?.message ?? {};
            batchLastMsg = msg;
            const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
            const hasTools = allowBatchTools && toolCalls.length > 0;
            batchRawOutput = typeof msg.content === 'string' ? msg.content : '';

            if (finishReason === 'length') {
              truncated = true;
              batchTruncated = true;
              partial = true;
              runtimeWarnings.push(
                `阶段二批次 ${bIdx + 1}/${effectiveBatches.length} 输出触及长度上限（finish_reason="length"），该批后半段可能缺失！`,
              );
            }

            emitTrace({
              turn: modelTurns,
              stage: 'stage2',
              batchIndex: bIdx,
              kind: 'model_turn',
              durationMs,
              ...(finishReason.length > 0 ? { finishReason } : {}),
              ...(turnUsage.reasoningTokens > 0
                ? { reasoningTokens: turnUsage.reasoningTokens }
                : {}),
              turnUsage,
              ...(batchRawOutput.length > 0 ? { outputPreview: batchRawOutput.slice(0, 400) } : {}),
            });

            if (!hasTools) {
              break;
            }

            batchMessages.push(buildAssistantHistoryEntry(msg, toolCalls));
            const tcRes = await executeReadOnlyToolCalls('stage2', bIdx, toolCalls, batchMessages);
            batchExtraTools += tcRes.callsExecuted;
          }
        } catch (err) {
          // 边界 4：若此前已有成功批次，捕获本批网络/中止异常并保留已完成批次（partial: true）；若首批即失败则正常抛出
          if (collectedBatchJsonl.length === 0) {
            throw err;
          }
          batchRequestError = err instanceof Error ? err.message : String(err);
        }

        if (batchRequestError !== null) {
          partial = true;
          runtimeWarnings.push(
            `阶段二批次 ${bIdx + 1}/${effectiveBatches.length}（${formatLineId(batch.startLine)}..${formatLineId(batch.endLine)}）中途失败：${batchRequestError}，已保留前序完成批次`,
          );
          stage2BatchesStats.push({
            batchIndex: bIdx,
            startLine: batch.startLine,
            endLine: batch.endLine,
            lineCount: batch.lines.length,
            charCount: batch.charCount,
            turns: batchTurns,
            extraToolCalls: batchExtraTools,
            repaired: false,
            acceptedLines: 0,
            rejectedLines: 0,
            truncated: batchTruncated,
            failed: true,
            durationMs: Date.now() - batchStart,
            promptTokens: batchUsage.promptTokens,
            cacheHitTokens: batchUsage.cacheHitTokens,
            completionTokens: batchUsage.completionTokens,
            reasoningTokens: batchUsage.reasoningTokens,
          });
          if (emittedStreamStart) {
            await options.onBatchCompiled?.({
              batchIndex: bIdx,
              totalBatches: effectiveBatches.length,
              startLine: batch.startLine,
              endLine: batch.endLine,
              isFinal: true,
              failed: true,
              partial: true,
              newOps: [],
              seedOps: [],
              batchJsonl: '',
              sliceRange: { start: nextBatchStartSlice, end: nextBatchStartSlice - 1 },
              acceptedLines: 0,
              warnings: [batchRequestError],
              durationMs: Date.now() - batchStart,
            });
          }
          emitProgress({
            stage: 'aborted',
            batchIndex: bIdx,
            totalBatches: effectiveBatches.length,
            startLine: batch.startLine,
            endLine: batch.endLine,
            message: `第 ${bIdx + 1}/${effectiveBatches.length} 批生成中断，已保留前序演出`,
          });
          batchMessages.length = 0;
          break;
        }

        // 编译校验当前单批输出
        let batchJsonl = stripCodeFence(batchRawOutput);
        const batchInitialActors = ([0, 1, 2, 3] as const)
          .map((slot) => {
            const a = currentStage.actors[slot];
            return a ? { slot, portraitId: a.portraitId } : null;
          })
          .filter((x): x is { slot: 0 | 1 | 2 | 3; portraitId: string } => x !== null);

        let batchCompiled = compileFromAnnotations({
          ...compileBase,
          jsonl: batchJsonl,
          initialActors: batchInitialActors,
          startSlice: nextBatchStartSlice,
        });

        const batchLineRangeLabel = `${formatLineId(batch.startLine)}..${formatLineId(batch.endLine)}`;
        const lintBefore = lintDirectorBatch({
          compiled: batchCompiled,
          expectedLines: batch.lines,
          isFinalBatch: isLastBatch,
          enableExperimentalWarnings: enableExperimentalStagingLint,
          lineRangeLabel: batchLineRangeLabel,
        });
        let finalBatchLint = lintBefore;
        let batchLintRevised = false;
        let batchLintAdopted = false;

        // 流式发车前独立批级审查门禁：
        // - Error（空输出 / JSONL 解析失败 / 结构硬错）始终触发至多 1 轮 KV-Cache 复用自修；
        // - 若本批已命中 `finish_reason="length"` 且已产出有效拍，仅在 0 有效拍时自修（避免二次截断）；
        // - Warning 仅在实验开关 `experimentalStagingLint === true` 时触发至多 1 轮返工；
        // - 采用 `isStrictlyBetterRevision` 护栏：返工未严格变好则无损保留初稿。
        const batchIsEmpty =
          batchCompiled.stats.accepted === 0 || batchCompiled.script.ops.length === 0;
        if (
          lintBefore.shouldRevise &&
          (batchIsEmpty || !batchTruncated) &&
          modelTurns < maxAgentTurns
        ) {
          batchRepaired = true;
          batchLintRevised = true;
          repaired = true;
          totalLintRevisions += 1;
          const revisionKind =
            lintBefore.reviseReason === 'error' ? 'format_repair' : 'staging_lint_revision';
          batchMessages.push(buildAssistantHistoryEntry(batchLastMsg, undefined, '(空输出)'));
          batchMessages.push({
            role: 'user',
            content:
              lintBefore.feedbackPrompt ||
              renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.twoStage.stage2BatchRepairPrompt, {
                startLine: String(batch.startLine).padStart(3, '0'),
                endLine: String(batch.endLine).padStart(3, '0'),
              }),
          });
          try {
            const {
              data: repairData,
              turnUsage: repairUsage,
              durationMs: repairMs,
            } = await callChat({
              messages: batchMessages,
              tools: unifiedTools,
              allowTools: false,
              effort: reasoningEffort,
              temperature: 0.1,
            });
            modelTurns += 1;
            batchTurns += 1;
            addToUsageAcc(batchUsage, repairUsage);
            const repairChoice = repairData.choices?.[0];
            const repairFinish =
              typeof repairChoice?.finish_reason === 'string' ? repairChoice.finish_reason : '';
            if (repairFinish.length > 0) finishReasons.push(repairFinish);
            if (repairFinish === 'length') {
              truncated = true;
              batchTruncated = true;
              partial = true;
            }
            const candidateJsonl = stripCodeFence(repairChoice?.message?.content ?? '');
            const candidateCompiled = compileFromAnnotations({
              ...compileBase,
              jsonl: candidateJsonl,
              initialActors: batchInitialActors,
              startSlice: nextBatchStartSlice,
            });
            const lintAfter = lintDirectorBatch({
              compiled: candidateCompiled,
              expectedLines: batch.lines,
              isFinalBatch: isLastBatch,
              enableExperimentalWarnings: enableExperimentalStagingLint,
              lineRangeLabel: batchLineRangeLabel,
            });
            if (isStrictlyBetterRevision(lintBefore, lintAfter, batchCompiled, candidateCompiled)) {
              batchJsonl = candidateJsonl;
              batchCompiled = candidateCompiled;
              finalBatchLint = lintAfter;
              batchLintAdopted = true;
            }
            emitTrace({
              turn: modelTurns,
              stage: 'stage2',
              batchIndex: bIdx,
              kind: revisionKind,
              durationMs: repairMs,
              ok: batchLintAdopted,
              ...(repairFinish.length > 0 ? { finishReason: repairFinish } : {}),
              turnUsage: repairUsage,
              outputPreview: candidateJsonl.slice(0, 400),
            });
          } catch (repairErr) {
            if (collectedBatchJsonl.length === 0) {
              throw repairErr;
            }
            partial = true;
            runtimeWarnings.push(
              `阶段二批次 ${bIdx + 1}/${effectiveBatches.length} 自修请求失败：${repairErr instanceof Error ? repairErr.message : String(repairErr)}`,
            );
          }
        }
        collectedLintIssues.push(...finalBatchLint.issues);

        const batchDurationMs = Date.now() - batchStart;
        const batchFailed =
          batchCompiled.stats.accepted === 0 || batchCompiled.script.ops.length === 0;
        const batchStartSlice = nextBatchStartSlice;
        let batchEndSlice = batchStartSlice - 1;
        if (batchFailed) {
          partial = true;
          runtimeWarnings.push(
            `阶段二批次 ${bIdx + 1}/${effectiveBatches.length}（${formatLineId(batch.startLine)}..${formatLineId(batch.endLine)}）未产出有效舞台拍！`,
          );
        } else {
          collectedBatchJsonl.push(batchJsonl);
          batchSizes.push(batchCompiled.stats.accepted);
          runningOps.push(...batchCompiled.script.ops);
          batchEndSlice = batchStartSlice + batchCompiled.stats.accepted - 1;
          nextBatchStartSlice = batchEndSlice + 1;

          // 记录本批尾的对话衔接与表情状态
          const tailDialogues: Array<{ speaker?: string; text: string }> = [];
          for (const op of batchCompiled.script.ops) {
            if (op.op === 'text.say') {
              tailDialogues.push({ speaker: op.speaker, text: op.text });
            } else if (op.op === 'text.narrate') {
              tailDialogues.push({ text: op.text });
            } else if (op.op === 'actor.exit') {
              runningActorEmotions.delete(op.slot);
            }
          }
          if (tailDialogues.length > 0) {
            lastTailBeats = tailDialogues.slice(-2);
          }
        }

        stage2BatchesStats.push({
          batchIndex: bIdx,
          startLine: batch.startLine,
          endLine: batch.endLine,
          lineCount: batch.lines.length,
          charCount: batch.charCount,
          turns: batchTurns,
          extraToolCalls: batchExtraTools,
          repaired: batchRepaired,
          lintErrors: finalBatchLint.errors.length,
          lintWarnings: finalBatchLint.warnings.length,
          lintRevised: batchLintRevised,
          lintAdopted: batchLintAdopted,
          acceptedLines: batchCompiled.stats.accepted,
          rejectedLines: batchCompiled.stats.rejected,
          truncated: batchTruncated,
          failed: batchFailed,
          durationMs: batchDurationMs,
          promptTokens: batchUsage.promptTokens,
          cacheHitTokens: batchUsage.cacheHitTokens,
          completionTokens: batchUsage.completionTokens,
          reasoningTokens: batchUsage.reasoningTokens,
        });

        const isFirstValidBatch = !emittedStreamStart && !batchFailed;
        if (isFirstValidBatch) {
          emittedStreamStart = true;
        }
        if (emittedStreamStart || isLastBatch) {
          await options.onBatchCompiled?.({
            batchIndex: bIdx,
            totalBatches: effectiveBatches.length,
            startLine: batch.startLine,
            endLine: batch.endLine,
            isFinal: isLastBatch,
            failed: batchFailed,
            partial,
            newOps: batchFailed ? [] : batchCompiled.script.ops,
            seedOps: isFirstValidBatch ? initialSeedOps : [],
            batchJsonl: batchFailed ? '' : batchJsonl,
            sliceRange: { start: batchStartSlice, end: batchEndSlice },
            acceptedLines: batchCompiled.stats.accepted,
            warnings: batchCompiled.warnings,
            durationMs: batchDurationMs,
          });
        }
        emitProgress({
          stage: 'stage2_batch_done',
          batchIndex: bIdx,
          totalBatches: effectiveBatches.length,
          startLine: batch.startLine,
          endLine: batch.endLine,
          message: isLastBatch
            ? '全楼演出生成完毕'
            : `已开播（已完成 ${bIdx + 1}/${effectiveBatches.length} 批，继续补齐后续）…`,
        });

        // 批次结束立刻释放本批上下文内存
        batchMessages.length = 0;
      }

      emitProgress({
        stage: 'done',
        totalBatches: effectiveBatches.length,
        message: partial ? '本楼部分批次已生成完成' : '全楼演出生成完毕',
      });

      finalJsonl = collectedBatchJsonl.join('\n');
    } else {
      // ============================================================
      // 单阶段通道（full 模式或显式 single 模式）
      // ============================================================
      try {
        options.onStageProgress?.({
          stage: 'single_start',
          message: `单阶段导演生成中（${mode} · ${settings.model}）…`,
        });
      } catch {
        // 忽略外部进度监听异常
      }
      const floorPrompt = buildDirectorFloorPrompt({
        compactIndex,
        prose,
        previousStage: options.previousStage ?? null,
        recentAssets: options.recentAssets ?? null,
        directorScratchpad: options.directorScratchpad ?? null,
        variables: options.variables,
        maxAgentTurns,
        writeMode: 'fast',
        hasUserPersona,
        ...(customPortrait || options.characterLocks
          ? {
              portraitOverrides: {
                ...(customPortrait ? { userCustomPortraitId: customPortrait } : {}),
                ...(options.characterLocks ? { characterLocks: options.characterLocks } : {}),
              },
            }
          : {}),
        ...(worldbookContext ? { worldbookContext } : {}),
      });
      userPromptForLog = floorPrompt.user;
      estimatedSystemTokens = estimateDeepSeekTokens(unifiedSystemPrompt);
      estimatedUserTokens = floorPrompt.estimatedUserTokens;

      const messages: Array<Record<string, unknown>> = [
        { role: 'system', content: unifiedSystemPrompt },
        { role: 'user', content: floorPrompt.user },
      ];
      let rawContent = '';
      let lastAssistantMsg: { content?: string | null; reasoning_content?: string | null } = {};
      let lastPromptTokens = estimatedSystemTokens + estimatedUserTokens;

      while (modelTurns < maxAgentTurns) {
        const nearBudget = lastPromptTokens >= Math.floor(maxContextTokens * 0.85);
        const isLastTurn = modelTurns >= maxAgentTurns - 1;
        const allowTools = unifiedTools.length > 0 && !isLastTurn && !nearBudget;

        const { data, turnUsage, durationMs } = await callChat({
          messages,
          tools: unifiedTools,
          allowTools,
          effort: reasoningEffort,
        });
        modelTurns += 1;
        if (turnUsage.promptTokens > 0) {
          lastPromptTokens = turnUsage.promptTokens + turnUsage.completionTokens;
        }

        const choice = data.choices?.[0];
        const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';
        if (finishReason.length > 0) finishReasons.push(finishReason);
        const msg = choice?.message ?? {};
        lastAssistantMsg = msg;
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        const hasTools = allowTools && toolCalls.length > 0;
        rawContent = typeof msg.content === 'string' ? msg.content : '';

        if (finishReason === 'length') {
          truncated = true;
          partial = true;
          runtimeWarnings.push(
            `第 ${modelTurns} 轮模型输出触及长度上限（finish_reason="length"），楼层后半段剧情可能缺失！`,
          );
        }

        emitTrace({
          turn: modelTurns,
          stage: 'single',
          kind: 'model_turn',
          durationMs,
          ...(finishReason.length > 0 ? { finishReason } : {}),
          ...(turnUsage.reasoningTokens > 0 ? { reasoningTokens: turnUsage.reasoningTokens } : {}),
          turnUsage,
          ...(rawContent.length > 0 ? { outputPreview: rawContent.slice(0, 400) } : {}),
        });

        if (!hasTools) {
          break;
        }

        messages.push(buildAssistantHistoryEntry(msg, toolCalls));
        await executeReadOnlyToolCalls('single', undefined, toolCalls, messages);

        if (
          modelTurns >= maxAgentTurns - 1 ||
          lastPromptTokens >= Math.floor(maxContextTokens * 0.85)
        ) {
          messages.push({
            role: 'user',
            content: joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.runtime.convergenceHint),
          });
        }
      }

      finalJsonl = stripCodeFence(rawContent);
      const initialCompiled = compileFromAnnotations({
        ...compileBase,
        jsonl: finalJsonl,
        anchors: pretag.anchorMap,
      });

      const singleLintBefore = lintDirectorBatch({
        compiled: initialCompiled,
        isFinalBatch: true,
        enableExperimentalWarnings: enableExperimentalStagingLint,
      });
      let finalSingleLint = singleLintBefore;

      const isEmptyInitial =
        initialCompiled.stats.accepted === 0 || initialCompiled.script.ops.length === 0;
      if (
        singleLintBefore.shouldRevise &&
        (isEmptyInitial || (!truncated && modelTurns < maxAgentTurns))
      ) {
        repaired = true;
        totalLintRevisions += 1;
        const revisionKind =
          singleLintBefore.reviseReason === 'error' ? 'format_repair' : 'staging_lint_revision';
        const singleRepairPrompt = isEmptyInitial
          ? renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.runtime.repairUserPrompt, {
              hint:
                initialCompiled.repairHint ??
                buildRepairHint(1, [
                  ...bundle.allowedAssets.backgrounds.slice(0, 2),
                  ...bundle.allowedAssets.portraits.slice(0, 1),
                ]),
            })
          : singleLintBefore.feedbackPrompt;
        messages.push(buildAssistantHistoryEntry(lastAssistantMsg, undefined, '(空输出)'));
        messages.push({
          role: 'user',
          content: singleRepairPrompt,
        });
        const {
          data: repairData,
          turnUsage: repairUsage,
          durationMs: repairMs,
        } = await callChat({
          messages,
          tools: unifiedTools,
          allowTools: false,
          effort: reasoningEffort,
          temperature: 0.1,
        });
        modelTurns += 1;
        const repairChoice = repairData.choices?.[0];
        const repairFinish =
          typeof repairChoice?.finish_reason === 'string' ? repairChoice.finish_reason : '';
        if (repairFinish.length > 0) finishReasons.push(repairFinish);
        if (repairFinish === 'length') {
          truncated = true;
          partial = true;
        }
        const candidateJsonl = stripCodeFence(repairChoice?.message?.content ?? '');
        const candidateCompiled = compileFromAnnotations({
          ...compileBase,
          jsonl: candidateJsonl,
          anchors: pretag.anchorMap,
        });
        const singleLintAfter = lintDirectorBatch({
          compiled: candidateCompiled,
          isFinalBatch: true,
          enableExperimentalWarnings: enableExperimentalStagingLint,
        });
        const adopted = isStrictlyBetterRevision(
          singleLintBefore,
          singleLintAfter,
          initialCompiled,
          candidateCompiled,
        );
        if (adopted) {
          finalJsonl = candidateJsonl;
          finalSingleLint = singleLintAfter;
        } else if (
          initialCompiled.stats.accepted === 0 ||
          initialCompiled.script.ops.length === 0
        ) {
          partial = true;
        }
        emitTrace({
          turn: modelTurns,
          stage: 'single',
          kind: revisionKind,
          durationMs: repairMs,
          ok: adopted,
          ...(repairFinish.length > 0 ? { finishReason: repairFinish } : {}),
          turnUsage: repairUsage,
          outputPreview: candidateJsonl.slice(0, 400),
        });
      }
      collectedLintIssues.push(...finalSingleLint.issues);
      messages.length = 0;
    }

    // 最终统一权威编译
    const compiled = compileFromAnnotations({
      ...compileBase,
      jsonl: finalJsonl,
      anchors: pretag.anchorMap,
    });
    if (compiled.expandedJsonl.length > 0) {
      finalJsonl = compiled.expandedJsonl;
    }

    const lineCoverage = computeLineCoverage(pretag.lines, compiled.coveredLines);
    const completedLineRange =
      compiled.coveredLines.length > 0
        ? `${formatLineId(compiled.coveredLines[0] ?? 1)}..${formatLineId(compiled.coveredLines[compiled.coveredLines.length - 1] ?? 1)}`
        : stage2BatchesStats.some((b) => !b.failed)
          ? (() => {
              const okBatches = stage2BatchesStats.filter((b) => !b.failed);
              const first = okBatches[0];
              const last = okBatches[okBatches.length - 1];
              return first && last
                ? `${formatLineId(first.startLine)}..${formatLineId(last.endLine)}`
                : null;
            })()
          : null;

    const seedOps = buildSeedOpsFromSnapshot(options.previousStage);
    const combinedOps: StageOp[] = [...seedOps, ...compiled.script.ops];
    const endState = stageAt(combinedOps, combinedOps.length - 1);
    const nextStageSnapshot = extractCompressedStageSnapshot(endState, bundle);
    const usage = finalizeUsageAcc(totalUsage, maxContextTokens);
    const latencyMs = Date.now() - startedAt;

    return {
      mode,
      pipelineMode: effectivePipeline,
      writeMode:
        effectivePipeline === 'two-stage' && stage2BatchesStats.length > 1 ? 'incremental' : 'fast',
      model: settings.model,
      reasoningEffort,
      modelTurns,
      toolCallCount,
      stage2ExtraToolCalls,
      zeroHitToolCalls,
      batchSizes,
      lineCoverage,
      anchorCoverage: {
        total: lineCoverage.total,
        referenced: lineCoverage.covered,
        skipped: 0,
        covered: lineCoverage.covered,
        ratio: lineCoverage.ratio,
        missingRanges: lineCoverage.missingRanges,
      },
      repaired,
      partial,
      truncated,
      completedLineRange,
      finishReasons,
      playerPortraitBlockedCount: compiled.playerPortraitBlockedCount,
      jsonl: finalJsonl,
      userPrompt: userPromptForLog,
      trace: traceSteps,
      script: compiled.script,
      seedOps,
      playableScript: { irVersion: 1, source: 'annotations', ops: combinedOps },
      nextStageSnapshot,
      scratchpadNote: compiled.scratchpadNote,
      warnings: [...runtimeWarnings, ...compiled.warnings],
      infos: compiled.infos,
      structuralErrors: compiled.structuralErrors,
      lintIssues: collectedLintIssues,
      lintRevisions: totalLintRevisions,
      stats: compiled.stats,
      usage,
      stage1Stats,
      stage2Batches: stage2BatchesStats,
      assetSheet: validatedSheet,
      pretag,
      vfsMountedFiles,
      estimatedSystemTokens,
      estimatedUserTokens,
      latencyMs,
    };
  } finally {
    vfs.dispose();
  }
}
