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

import { extractDirectorPlanBlock, stripModelReasoningAndFence } from '../annotation/jsonl';
import {
  type CharacterLockRule,
  type CompileAnnotationsResult,
  compileFromAnnotations,
  isCustomPortraitUrl,
  isUserCustomPortraitToken,
  normalizeCustomPortraitUrl,
  USER_CUSTOM_PORTRAIT_TOKEN,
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
  createDraftBeatStore,
  type DirectorWriteMode,
  isDraftWriteToolName,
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
/** 默认双阶段起切字数阈值（默认 6000：≤6000 纯正文走单阶段不分段，>6000 走两阶段探索+写作；设 0 表示始终两阶段）。 */
export const DEFAULT_TWO_STAGE_THRESHOLD_CHARS = 6000;
/** @deprecated 阶段二已废除系统原文切片，以下常量仅保留向后兼容导出。 */
export const STAGE2_SINGLE_BATCH_MAX_CHARS = 3500;
/** @deprecated 阶段二已废除系统原文切片，仅保留向后兼容导出。 */
export const STAGE2_BATCH_MAX_LINES = 48;
/** @deprecated 阶段二已废除系统原文切片，仅保留向后兼容导出。 */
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
const DEFAULT_SSE_IDLE_TIMEOUT_MS = 180_000;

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
  readonly tone?: string;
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
  readonly emotions?: readonly string[];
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
  readonly region?: string;
  readonly intensity?: 1 | 2 | 3;
  readonly moods?: readonly string[];
  readonly summary?: string;
}

export interface ValidatedSfxPlan {
  readonly key: string;
  readonly nameZh?: string;
  readonly use?: string;
  readonly category?: string;
  readonly isLoop?: boolean;
  readonly intensity?: string;
}

export interface ValidatedNoPortraitPlan {
  readonly name: string;
  readonly reason?: string;
}

export interface ValidatedAssetSheet {
  readonly scenes: readonly ValidatedScenePlan[];
  readonly characters: readonly ValidatedCharacterPlan[];
  readonly noPortraitCharacters?: readonly ValidatedNoPortraitPlan[];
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
  /** 本楼全部原文行是否均已覆盖（单批覆盖全文但尚待 finish_script 时为 true，避免 UI 显示误导性 `+` 或假批次号）。 */
  readonly allLinesCovered?: boolean;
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
  /** `full` 单次直出模式下模型在 `<director_plan>` 中输出的内部导演规划（仅用于评测与日志，不展示给观众）。 */
  readonly directorPlan?: string | null;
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

export interface OpenAiToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
  thought_signature?: string | null;
  extra_content?: Record<string, unknown>;
}

export interface OpenAiChatResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
      thought_signature?: string | null;
      extra_content?: Record<string, unknown>;
      tool_calls?: OpenAiToolCall[];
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

interface OpenAiSseDeltaToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
  thought_signature?: string | null;
  extra_content?: Record<string, unknown>;
}

interface OpenAiSseChunk {
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      thought_signature?: string | null;
      extra_content?: Record<string, unknown>;
      tool_calls?: OpenAiSseDeltaToolCall[];
    };
  }>;
  usage?: OpenAiChatResponse['usage'];
  error?: { message?: string };
  message?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeExtraContent(
  target: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!isPlainRecord(incoming)) {
    return target;
  }
  const base: Record<string, unknown> = target !== undefined ? { ...target } : {};
  for (const [k, v] of Object.entries(incoming)) {
    if (isPlainRecord(v) && isPlainRecord(base[k])) {
      base[k] = { ...(base[k] as Record<string, unknown>), ...v };
    } else if (v !== undefined) {
      base[k] = v;
    }
  }
  return base;
}

export interface OpenAiSseAggregator {
  pushText(chunkText: string): void;
  finish(): OpenAiChatResponse;
}

/** 纯状态机：增量聚合 OpenAI / DeepSeek / Gemini 兼容 SSE 流片段为标准 `OpenAiChatResponse`。 */
export function createOpenAiSseAggregator(): OpenAiSseAggregator {
  let lineBuffer = '';
  let content = '';
  let hasContent = false;
  let reasoningContent = '';
  let thoughtSignature: string | undefined;
  let extraContent: Record<string, unknown> | undefined;
  let finishReason: string | null = null;
  let usage: OpenAiChatResponse['usage'];
  let sawChoice = false;
  let streamError: { message?: string } | undefined;
  const toolCallsByIndex = new Map<
    number,
    {
      id: string;
      type: string;
      name: string;
      arguments: string;
      thought_signature?: string;
      extra_content?: Record<string, unknown>;
    }
  >();

  const processLine = (rawLine: string): void => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0 || line.startsWith(':')) {
      return;
    }
    if (!line.startsWith('data:')) {
      return;
    }
    const payload = line.slice(5).trim();
    if (payload.length === 0 || payload === '[DONE]') {
      return;
    }
    let chunk: OpenAiSseChunk;
    try {
      chunk = JSON.parse(payload) as OpenAiSseChunk;
    } catch {
      return;
    }
    if (chunk.error !== undefined) {
      streamError = chunk.error;
    }
    if (chunk.usage !== undefined && chunk.usage !== null) {
      usage = chunk.usage;
    }
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
    if (choice === undefined) {
      return;
    }
    sawChoice = true;
    if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
      finishReason = choice.finish_reason;
    }
    const delta = choice.delta;
    if (delta === undefined) {
      return;
    }
    if (typeof delta.content === 'string') {
      content += delta.content;
      hasContent = true;
    }
    const reasoningPart =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : undefined;
    if (reasoningPart !== undefined && reasoningPart.length > 0) {
      reasoningContent += reasoningPart;
    }
    if (typeof delta.thought_signature === 'string' && delta.thought_signature.length > 0) {
      thoughtSignature = delta.thought_signature;
    }
    if (isPlainRecord(delta.extra_content)) {
      extraContent = mergeExtraContent(extraContent, delta.extra_content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === 'number' && Number.isInteger(tc.index) ? tc.index : 0;
        let acc = toolCallsByIndex.get(idx);
        if (acc === undefined) {
          acc = { id: '', type: 'function', name: '', arguments: '' };
          toolCallsByIndex.set(idx, acc);
        }
        if (typeof tc.id === 'string' && tc.id.length > 0) {
          acc.id = tc.id;
        }
        if (typeof tc.type === 'string' && tc.type.length > 0) {
          acc.type = tc.type;
        }
        if (typeof tc.function?.name === 'string' && tc.function.name.length > 0) {
          acc.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === 'string' && tc.function.arguments.length > 0) {
          acc.arguments += tc.function.arguments;
        }
        if (typeof tc.thought_signature === 'string' && tc.thought_signature.length > 0) {
          acc.thought_signature = tc.thought_signature;
        }
        if (isPlainRecord(tc.extra_content)) {
          acc.extra_content = mergeExtraContent(acc.extra_content, tc.extra_content);
        }
      }
    }
  };

  return {
    pushText(chunkText: string): void {
      lineBuffer += chunkText;
      let nl = lineBuffer.indexOf('\n');
      while (nl >= 0) {
        processLine(lineBuffer.slice(0, nl));
        lineBuffer = lineBuffer.slice(nl + 1);
        nl = lineBuffer.indexOf('\n');
      }
    },
    finish(): OpenAiChatResponse {
      if (lineBuffer.length > 0) {
        processLine(lineBuffer);
        lineBuffer = '';
      }
      if (streamError !== undefined && !sawChoice) {
        return { error: streamError };
      }
      const orderedToolCalls: OpenAiToolCall[] = [...toolCallsByIndex.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, acc]) => ({
          ...(acc.id.length > 0 ? { id: acc.id } : {}),
          type: acc.type,
          function: {
            name: acc.name,
            arguments: acc.arguments,
          },
          ...(acc.thought_signature !== undefined
            ? { thought_signature: acc.thought_signature }
            : {}),
          ...(acc.extra_content !== undefined ? { extra_content: acc.extra_content } : {}),
        }));
      const message: NonNullable<NonNullable<OpenAiChatResponse['choices']>[number]['message']> = {
        role: 'assistant',
        content: hasContent ? content : orderedToolCalls.length > 0 ? null : content,
        ...(reasoningContent.length > 0 ? { reasoning_content: reasoningContent } : {}),
        ...(thoughtSignature !== undefined ? { thought_signature: thoughtSignature } : {}),
        ...(extraContent !== undefined ? { extra_content: extraContent } : {}),
        ...(orderedToolCalls.length > 0 ? { tool_calls: orderedToolCalls } : {}),
      };
      return {
        choices: sawChoice
          ? [
              {
                finish_reason: finishReason,
                message,
              },
            ]
          : [],
        ...(usage !== undefined ? { usage } : {}),
        ...(streamError !== undefined ? { error: streamError } : {}),
      };
    },
  };
}

/** 增量读取 `ReadableStream<Uint8Array>` 形态的 SSE 响应体并维护 chunk 空闲超时。 */
export async function consumeOpenAiSseStream(
  body: ReadableStream<Uint8Array>,
  options?: {
    readonly idleTimeoutMs?: number;
    readonly onIdleTimeout?: () => void;
  },
): Promise<OpenAiChatResponse> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const aggregator = createOpenAiSseAggregator();
  const idleMs = options?.idleTimeoutMs ?? DEFAULT_SSE_IDLE_TIMEOUT_MS;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (idleMs > 0 && options?.onIdleTimeout !== undefined) {
      idleTimer = setTimeout(() => {
        options.onIdleTimeout?.();
      }, idleMs);
    }
  };
  try {
    resetIdleTimer();
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      resetIdleTimer();
      if (value !== undefined && value.byteLength > 0) {
        aggregator.pushText(decoder.decode(value, { stream: true }));
      }
    }
    const tail = decoder.decode();
    if (tail.length > 0) {
      aggregator.pushText(tail);
    }
    return aggregator.finish();
  } finally {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
    }
    try {
      reader.releaseLock();
    } catch {
      // 忽略已释放锁异常
    }
  }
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
  return stripModelReasoningAndFence(raw);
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

export function buildAssistantHistoryEntry(
  msg: {
    content?: string | null;
    reasoning_content?: string | null;
    thought_signature?: string | null;
    extra_content?: Record<string, unknown>;
  },
  toolCalls?: OpenAiToolCall[],
  fallbackContent?: string,
): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    role: 'assistant',
    content: msg.content ?? fallbackContent ?? null,
  };
  if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0) {
    entry.reasoning_content = msg.reasoning_content;
  }
  if (typeof msg.thought_signature === 'string' && msg.thought_signature.length > 0) {
    entry.thought_signature = msg.thought_signature;
  }
  if (isPlainRecord(msg.extra_content)) {
    entry.extra_content = msg.extra_content;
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
  const bgmMetaByKey = new Map<string, (typeof bundle.bgms)[number]>();
  for (const key of bundle.allowedAssets.bgms) {
    bgmByLower.set(key.toLowerCase(), key);
  }
  for (const bgm of bundle.bgms) {
    bgmMetaByKey.set(bgm.key, bgm);
  }

  const sfxByLower = new Map<string, string>();
  const sfxMetaByKey = new Map<string, (typeof bundle.sfx)[number]>();
  for (const key of bundle.allowedAssets.sfx ?? []) {
    sfxByLower.set(key.toLowerCase(), key);
  }
  for (const sfx of bundle.sfx) {
    sfxMetaByKey.set(sfx.key, sfx);
  }

  const portraitSet = new Set(bundle.allowedAssets.portraits);
  const customUrls = new Set<string>();
  const addCustomIfUrl = (raw?: string | null): void => {
    if (typeof raw === 'string' && isCustomPortraitUrl(raw)) {
      customUrls.add(normalizeCustomPortraitUrl(raw));
    }
  };
  const hasUserCustomPortrait = Boolean(options?.userCustomPortraitId?.trim());
  if (hasUserCustomPortrait) {
    customUrls.add(USER_CUSTOM_PORTRAIT_TOKEN);
  }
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
    if (hasUserCustomPortrait && isUserCustomPortraitToken(raw)) {
      return USER_CUSTOM_PORTRAIT_TOKEN;
    }
    const normalizedCustom = isCustomPortraitUrl(raw) ? normalizeCustomPortraitUrl(raw) : raw;
    if (customUrls.has(normalizedCustom) || portraitSet.has(normalizedCustom)) {
      return normalizedCustom;
    }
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
  const noPortraitMap = new Map<string, ValidatedNoPortraitPlan>();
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
      const meta = bgmMetaByKey.get(key);
      const titleZh = meta?.titleZh ?? meta?.displayName;
      bgmMap.set(key, {
        key,
        ...(titleZh ? { titleZh } : {}),
        ...(mood === undefined ? {} : { mood }),
        ...(meta?.region ? { region: meta.region } : {}),
        ...(meta?.intensity !== undefined ? { intensity: meta.intensity } : {}),
        ...(meta?.mood && meta.mood.length > 0 ? { moods: meta.mood } : {}),
        ...(meta?.summary ? { summary: meta.summary } : {}),
      });
    }
  };

  const upsertChar = (portraitId: string, name?: string, form?: string, note?: string): void => {
    if (!charMap.has(portraitId)) {
      const meta = bundle.packMeta[portraitId];
      const packNotes = bundle.emotionNotes?.[portraitId];
      const emotions = Object.keys(bundle.emotionMap[portraitId] ?? {}).map((e) => {
        const bodyNote = packNotes?.[e];
        return bodyNote ? `${e}(${bodyNote})` : e;
      });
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
      const packNotes = bundle.emotionNotes?.[packId];
      const emotions = Object.keys(bundle.emotionMap[packId] ?? {}).map((e) => {
        const bodyNote = packNotes?.[e];
        return bodyNote ? `${e}(${bodyNote})` : e;
      });
      npcMap.set(packId, {
        role: role ?? meta?.name ?? packId,
        packId,
        ...(emotions.length > 0 ? { emotions } : {}),
        ...(note === undefined ? {} : { note }),
      });
    }
  };

  const upsertSfx = (key: string, use?: string): void => {
    if (!sfxMap.has(key)) {
      const meta = sfxMetaByKey.get(key);
      sfxMap.set(key, {
        key,
        ...(meta?.nameZh ? { nameZh: meta.nameZh } : {}),
        ...(use === undefined ? {} : { use }),
        ...(meta?.category ? { category: meta.category } : {}),
        ...(meta !== undefined ? { isLoop: meta.isLoop } : {}),
        ...(meta?.intensity ? { intensity: meta.intensity } : {}),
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
  if (options?.userCustomPortraitId?.trim()) {
    const pid = isCustomPortraitUrl(options.userCustomPortraitId)
      ? normalizeCustomPortraitUrl(options.userCustomPortraitId)
      : options.userCustomPortraitId.trim();
    if (portraitSet.has(pid) || customUrls.has(pid)) {
      upsertChar(USER_CUSTOM_PORTRAIT_TOKEN, '{{user}}', '玩家专属立绘');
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
        const tone =
          asTrimmedString(s.tone) ?? asTrimmedString(s.subtext) ?? asTrimmedString(s.moodArc);
        const summary = asTrimmedString(s.summary);
        if (bg) upsertBg(bg, locationTitle ?? summary);
        if (bgm) upsertBgm(bgm, tone ?? summary);
        scenes.push({
          lines: linesRange,
          ...(locationTitle === undefined ? {} : { locationTitle }),
          ...(locationSubtitle === undefined ? {} : { locationSubtitle }),
          ...(bg === undefined ? {} : { background: bg }),
          ...(bgm === undefined ? {} : { bgm }),
          ...(bgeffect === undefined ? {} : { bgeffect }),
          ...(tone === undefined ? {} : { tone }),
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
        const rawName = asTrimmedString(obj.name);
        const rawPid =
          asTrimmedString(obj.portraitId) ?? asTrimmedString(obj.packId) ?? asTrimmedString(obj.id);
        const explicitNone =
          obj.portraitId === null ||
          rawPid === undefined ||
          /^(?:none|null|无(?:立绘)?(?:\s*[（(].*[)）])?)$/iu.test(rawPid);
        if (explicitNone) {
          if (rawName) {
            const key = rawName.toLowerCase();
            if (!noPortraitMap.has(key)) {
              const reason = asTrimmedString(obj.note) ?? asTrimmedString(obj.form);
              noPortraitMap.set(key, {
                name: rawName,
                ...(reason ? { reason } : {}),
              });
            }
          }
          continue;
        }
        const pid = resolvePortrait(rawPid);
        if (pid) {
          if (bundle.isGenericNpcPortrait(pid)) {
            upsertNpc(pid, rawName, asTrimmedString(obj.note));
          } else {
            upsertChar(pid, rawName, asTrimmedString(obj.form), asTrimmedString(obj.note));
          }
        }
      }
    }
    if (Array.isArray(parsed.noPortraitCharacters)) {
      for (const rawItem of parsed.noPortraitCharacters) {
        if (typeof rawItem === 'string') {
          const name = rawItem.trim();
          if (name.length > 0 && !noPortraitMap.has(name.toLowerCase())) {
            noPortraitMap.set(name.toLowerCase(), { name });
          }
        } else if (rawItem !== null && typeof rawItem === 'object' && !Array.isArray(rawItem)) {
          const obj = rawItem as Record<string, unknown>;
          const name = asTrimmedString(obj.name);
          if (name && !noPortraitMap.has(name.toLowerCase())) {
            const reason = asTrimmedString(obj.reason) ?? asTrimmedString(obj.note);
            noPortraitMap.set(name.toLowerCase(), {
              name,
              ...(reason ? { reason } : {}),
            });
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
    ...(noPortraitMap.size > 0 ? { noPortraitCharacters: [...noPortraitMap.values()] } : {}),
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
        s.tone ? `底色=${s.tone}` : '',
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

  if (sheet.noPortraitCharacters && sheet.noPortraitCharacters.length > 0) {
    lines.push('### 无立绘角色（严禁入场立绘或借其他干员顶包，仅保留 speaker 与台词）');
    for (const item of sheet.noPortraitCharacters) {
      lines.push(`- ${item.name}${item.reason ? ` (${item.reason})` : ''}`);
    }
  }

  if (sheet.genericNpcs.length > 0) {
    lines.push('### 可用泛化路人 NPC 立绘');
    for (const npc of sheet.genericNpcs) {
      const em =
        npc.emotions && npc.emotions.length > 0 ? ` | 表情: ${npc.emotions.join(',')}` : '';
      lines.push(`- ${npc.role}: ${npc.packId}${em}${npc.note ? ` (${npc.note})` : ''}`);
    }
  }

  if (sheet.bgms.length > 0) {
    lines.push('### 可用 BGM（已补全真实强度与忌用说明，请按整场底色严控切曲）');
    for (const bgm of sheet.bgms) {
      const badgeParts = [
        bgm.intensity !== undefined ? `强度${bgm.intensity}` : '',
        bgm.region ?? '',
      ].filter((v) => v.length > 0);
      const badge = badgeParts.length > 0 ? ` [${badgeParts.join('/')}]` : '';
      const detailParts = [
        bgm.titleZh,
        bgm.moods && bgm.moods.length > 0 ? bgm.moods.join('/') : undefined,
        bgm.summary,
        bgm.mood ? `用途:${bgm.mood}` : undefined,
      ].filter((v): v is string => Boolean(v && v.length > 0));
      lines.push(
        `- ${bgm.key}${badge}${detailParts.length > 0 ? ` | ${detailParts.join(' | ')}` : ''}`,
      );
    }
  }

  if (sheet.sfx.length > 0) {
    lines.push('### 可用音效 SFX（默认单次不循环；仅 [loop] 条目允许 loop: true）');
    for (const sfx of sheet.sfx) {
      const loopTag = sfx.isLoop === undefined ? '' : sfx.isLoop ? 'loop' : 'once';
      const badgeParts = [loopTag, sfx.category ?? ''].filter((v) => v.length > 0);
      const badge = badgeParts.length > 0 ? ` [${badgeParts.join('|')}]` : '';
      const info = [sfx.nameZh, sfx.use]
        .filter((v): v is string => Boolean(v && v.length > 0))
        .join(' · ');
      lines.push(`- ${sfx.key}${badge}${info ? ` (${info})` : ''}`);
    }
  }

  if (sheet.notes.length > 0) {
    lines.push(`### 统筹备注\n${sheet.notes}`);
  }

  const lockParts: string[] = [];
  const hasUserCustom = Boolean(options?.userCustomPortraitId?.trim());
  if (hasUserCustom) {
    lockParts.push(`玩家专属立绘=${USER_CUSTOM_PORTRAIT_TOKEN}`);
  }
  if (options?.characterLocks) {
    for (const [k, rule] of Object.entries(options.characterLocks)) {
      lockParts.push(rule.mode === 'none' ? `${k}=无立绘` : `${k}=${rule.packId}`);
    }
  }
  if (lockParts.length > 0) {
    lines.push(`### 本聊立绘锁定\n${lockParts.join(' | ')}`);
  }
  if (hasUserCustom) {
    lines.push(DEFAULT_DIRECTOR_PROMPTS.userPrompt.userCustomPortraitRule);
  }

  if (
    options?.worldbookContext &&
    options.worldbookContext.mode !== 'off' &&
    options.worldbookContext.promptLines.length > 0
  ) {
    lines.push(
      `### 角色当前默认形态参考（按剧情状态积极切换）\n${options.worldbookContext.promptLines.slice(0, 12).join('\n')}`,
    );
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
  const maxAgentTurns = mode === 'full' ? 1 : clampMaxAgentTurns(settings.maxAgentTurns);
  const maxContextTokens = clampMaxContextTokens(settings.maxContextTokens);
  const maxOutputTokens = clampMaxOutputTokens(settings.maxOutputTokens);
  const reasoningEffort = normalizeReasoningEffort(settings.reasoningEffort);
  const twoStageThresholdChars = clampTwoStageThresholdChars(settings.twoStageThresholdChars);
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
    mode === 'full'
      ? 'single'
      : settings.pipelineMode === 'single'
        ? 'single'
        : settings.pipelineMode === 'two-stage'
          ? 'two-stage'
          : twoStageThresholdChars > 0 && pretag.proseChars <= twoStageThresholdChars
            ? 'single'
            : 'two-stage';

  // 统一同头：单阶段、两阶段 Stage 1 与 Stage 2 共享 100% 逐字节一致的 System Prompt 与工具集；
  // `full` 模式严格锁死 1 楼 = 1 RPD（单次直出零工具），其他模式开放可选分批写入工具。
  const unifiedSystemPrompt = buildUnifiedDirectorSystemPrompt(compactIndex, maxAgentTurns);
  const enableDraftWriteTools = mode !== 'full';
  const unifiedTools = getDirectorToolsForMode(mode, {
    enablePrtsWikiSearch: settings.enablePrtsWikiSearch,
    writeMode: enableDraftWriteTools ? 'incremental' : 'fast',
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
    let idleTimedOut = false;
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
      const rawTemp = params.temperature ?? settings.temperature;
      const hasExplicitTemp = typeof rawTemp === 'number' && Number.isFinite(rawTemp);
      const sendRequest = async (includeStreamOptions: boolean): Promise<Response> => {
        const bodyPayload: Record<string, unknown> = {
          model: settings.model,
          messages: params.messages,
          stream: true,
          ...(includeStreamOptions ? { stream_options: { include_usage: true } } : {}),
          ...(!omitTemp && hasExplicitTemp ? { temperature: rawTemp } : {}),
          ...(params.effort.length > 0 ? { reasoning_effort: params.effort } : {}),
          ...(maxOutputTokens > 0 ? { max_tokens: maxOutputTokens } : {}),
          ...(params.tools.length > 0
            ? { tools: params.tools, tool_choice: params.allowTools ? 'auto' : 'none' }
            : {}),
        };
        return fetchImpl(endpoint, {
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
      };

      let resp = await sendRequest(true);
      let parsed: OpenAiChatResponse | null = null;
      let rawText = '';

      if (!resp.ok && resp.status === 400) {
        rawText = await resp.text();
        if (/stream_options/iu.test(rawText)) {
          resp = await sendRequest(false);
          rawText = '';
        }
      }

      const contentType = resp.headers?.get?.('content-type') ?? '';
      const isEventStream =
        resp.ok &&
        /text\/event-stream/iu.test(contentType) &&
        resp.body !== null &&
        resp.body !== undefined;

      if (isEventStream && resp.body !== null) {
        const sseIdleTimeoutMs = Math.min(DEFAULT_SSE_IDLE_TIMEOUT_MS, requestTimeoutMs);
        parsed = await consumeOpenAiSseStream(resp.body, {
          idleTimeoutMs: sseIdleTimeoutMs,
          onIdleTimeout: () => {
            idleTimedOut = true;
            ctrl.abort();
          },
        });
      } else {
        const text = rawText.length > 0 ? rawText : await resp.text();
        try {
          parsed = JSON.parse(text) as OpenAiChatResponse;
        } catch {
          // 兼容部分反代未返回 text/event-stream 响应头但实际输出 SSE 文本的场景
          if (resp.ok && /^\s*(?:data:|event:|:)/mu.test(text)) {
            const agg = createOpenAiSseAggregator();
            agg.pushText(text);
            parsed = agg.finish();
          }
        }
        if (!resp.ok) {
          const msg = parsed?.error?.message ?? parsed?.message ?? text.slice(0, 240);
          throw new Error(`导演接口返回 HTTP ${resp.status}：${msg}`);
        }
      }

      if (parsed === null || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
        const errMsg = parsed?.error?.message;
        throw new Error(
          errMsg ? `导演接口流式响应异常：${errMsg}` : '导演接口响应缺少有效 choices',
        );
      }
      const turnUsage = extractTurnUsage(parsed.usage);
      addToUsageAcc(totalUsage, turnUsage);
      return { data: parsed, turnUsage, durationMs: Date.now() - turnStartedAt };
    } catch (err) {
      if (ctrl.signal.aborted) {
        if (options.signal?.aborted) {
          throw new Error('导演请求已取消');
        }
        if (idleTimedOut) {
          const idleSec = Math.round(
            Math.min(DEFAULT_SSE_IDLE_TIMEOUT_MS, requestTimeoutMs) / 1000,
          );
          throw new Error(`导演流式响应空闲超时（超过 ${idleSec} 秒未收到数据）`);
        }
        throw new Error(`导演请求超时（超过 ${Math.round(requestTimeoutMs / 1000)} 秒）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async function executeToolCalls(
    stage: 'stage1' | 'stage2' | 'single',
    batchIndex: number | undefined,
    toolCalls: Array<{
      id?: string;
      type?: string;
      function?: { name?: string; arguments?: string };
    }>,
    messages: Array<Record<string, unknown>>,
    draftRuntime?: {
      readonly store: ReturnType<typeof createDraftBeatStore>;
      readonly onAppendSuccess?: (
        range: readonly [number, number],
        durationMs: number,
      ) => Promise<void>;
    } | null,
  ): Promise<{
    readonly callsExecuted: number;
    readonly zeroHits: number;
    readonly draftFinished: boolean;
  }> {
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

    type ToolOutcomeItem = {
      readonly c: (typeof parsedCalls)[number];
      readonly outcome: { ok: true; result: unknown } | { ok: false; error: string };
      readonly cachedHit: boolean;
      readonly hitsCount: number;
      readonly isZeroHit: boolean;
      readonly durationMs: number;
    };

    const outcomeByIndex = new Map<number, ToolOutcomeItem>();
    const readOnlyCalls = parsedCalls.filter((c) => !isDraftWriteToolName(c.fnName));
    const draftWriteCalls = parsedCalls.filter((c) => isDraftWriteToolName(c.fnName));

    // 1. 只读检索 / VFS / Wiki 工具全并发执行
    const readOnlyOutcomes = await Promise.all(
      readOnlyCalls.map(async (c): Promise<ToolOutcomeItem> => {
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
    for (const item of readOnlyOutcomes) {
      outcomeByIndex.set(item.c.index, item);
    }

    // 2. 草稿写入工具（append_beats / patch_beats / finish_script）按声明顺序执行，保证拍号确定性
    let draftFinished = false;
    for (const c of draftWriteCalls) {
      const tcStart = Date.now();
      let outcome: { ok: true; result: unknown } | { ok: false; error: string };
      let hitsCount = 0;
      if (stage === 'stage1' || !draftRuntime) {
        outcome = {
          ok: false,
          error:
            '当前为阶段一素材规划，严禁写稿或调用 append_beats/patch_beats/finish_script，请输出《本楼素材通告单》JSON。',
        };
      } else if (isDraftWriteToolName(c.fnName)) {
        const res = draftRuntime.store.runTool(c.fnName, c.parsedArgs);
        if (res.ok) {
          outcome = { ok: true, result: res.result ?? { ok: true } };
          const rObj = res.result as
            | { appendedRange?: [number, number]; totalBeats?: number }
            | undefined;
          hitsCount = typeof rObj?.totalBeats === 'number' ? rObj.totalBeats : 1;
          if (
            c.fnName === 'append_beats' &&
            Array.isArray(rObj?.appendedRange) &&
            rObj.appendedRange.length === 2
          ) {
            await draftRuntime.onAppendSuccess?.(rObj.appendedRange, Date.now() - tcStart);
          }
          if (c.fnName === 'finish_script' && draftRuntime.store.isFinished()) {
            draftFinished = true;
          }
        } else {
          outcome = { ok: false, error: res.error ?? '草稿写入工具执行失败' };
        }
      } else {
        outcome = { ok: false, error: `未知工具：${c.fnName}` };
      }
      outcomeByIndex.set(c.index, {
        c,
        outcome,
        cachedHit: false,
        hitsCount,
        isZeroHit: false,
        durationMs: Date.now() - tcStart,
      });
    }

    let zeroHits = 0;
    for (const c of parsedCalls) {
      const item = outcomeByIndex.get(c.index);
      if (item === undefined) continue;
      const serialized = JSON.stringify(
        item.outcome.ok ? item.outcome.result : { error: item.outcome.error },
      );
      toolCallCount += 1;
      if (stage === 'stage2' && !isDraftWriteToolName(item.c.fnName)) {
        stage2ExtraToolCalls += 1;
      }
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

    return { callsExecuted: parsedCalls.length, zeroHits, draftFinished };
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
        lockParts.push(`玩家专属立绘=${USER_CUSTOM_PORTRAIT_TOKEN}`);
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
    if (customPortrait?.trim()) {
      lines.push(up.userCustomPortraitRule);
    }
    if (
      worldbookContext !== null &&
      worldbookContext.mode !== 'off' &&
      worldbookContext.promptLines.length > 0
    ) {
      const modeNote =
        worldbookContext.mode === 'lock'
          ? '（世界书锁定模式：多形态交集角色的当前形态已自动绑定，多形态并存可自由切换）'
          : '（常规参考：以下为多形态角色当前默认形态，请根据剧情回忆/幼年/战损/伪装/换装/异格状态合理且积极地切换立绘）';
      lines.push(
        `[角色当前默认形态]${modeNote}\n${worldbookContext.promptLines.slice(0, 12).join('\n')}`,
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
    const estimatedSystemTokens = estimateDeepSeekTokens(unifiedSystemPrompt);
    let estimatedUserTokens = 0;
    let stage1Stats: Stage1ExecutionStats | null = null;
    const stage2BatchesStats: Stage2BatchExecutionStats[] = [];
    let validatedSheet: ValidatedAssetSheet | null = null;
    let extractedDirectorPlan: string | null = null;
    const batchSizes: number[] = [];
    let usedDraftStore = false;

    const emitProgress = (event: DirectorStageProgressEvent): void => {
      try {
        options.onStageProgress?.(event);
      } catch {
        // 忽略外部进度监听异常
      }
    };

    const choiceBlocks = pretag.blocks.filter((b) => b.hint === 'probable_choices');
    const trailingChoiceText =
      choiceBlocks.length > 0 ? choiceBlocks.map((b) => b.rawText).join('\n') : '';

    // 共享全楼不可变上下文（阶段一与阶段二 100% 逐字节复用，直接命中 KV Cache，绝不切碎原文！）
    const buildSharedFloorContextUser = (): string => {
      const ctxLines = buildSharedUserContextLines();
      if (!options.previousStage?.backgroundId) {
        ctxLines.push('[首楼开场提示] 请在第一拍用 "op":"stage.set" 设定开场背景与 BGM。');
      }
      if (pretag.proseChars <= STAGE1_INLINE_PROSE_LIMIT_CHARS) {
        ctxLines.push(
          DEFAULT_DIRECTOR_PROMPTS.userPrompt.currentFloorHeader,
          pretag.formattedLinesForDirector,
        );
      } else {
        ctxLines.push(
          DEFAULT_DIRECTOR_PROMPTS.userPrompt.incrementalFloorHeader,
          formatFloorOutlineForPrompt(pretag),
        );
      }
      if (trailingChoiceText.length > 0) {
        ctxLines.push(
          `[可选：末尾疑似玩家选项（仅供参考，若属剧情选项请在终拍输出 decision）]\n${trailingChoiceText}`,
        );
      }
      return ctxLines.join('\n');
    };

    const initialSeedOps = buildSeedOpsFromSnapshot(options.previousStage);
    const totalProseLines = Math.max(1, pretag.lines.length);

    /**
     * 共享全楼编剧写稿循环（同时服务于单阶段与两阶段 Stage 2，绝不切分输入原文）：
     * - Agent 拥有 100% 完整上下文，可自主选择：
     *   1) 直接输出完整扁平 JSONL；
     *   2) 调用可选工具 append_beats / patch_beats / finish_script 分批流式写入与随时按拍修改。
     */
    const runWritingLoop = async (params: {
      readonly stage: 'stage2' | 'single';
      readonly messages: Array<Record<string, unknown>>;
      readonly initialPromptTokens: number;
    }): Promise<string> => {
      const { stage, messages } = params;
      const writeStart = Date.now();
      const writeUsage = createUsageAcc();
      let writeTurns = 0;
      let rawContent = '';
      let lastAssistantMsg: { content?: string | null; reasoning_content?: string | null } = {};
      let lastPromptTokens = params.initialPromptTokens;
      let emittedStreamStart = false;
      let streamedBatchCount = 0;
      let draftFinished = false;
      let writeTruncated = false;
      let abortedFinalEmitted = false;

      const draftStore = createDraftBeatStore({
        pretag,
        compileBase,
        isFirstFloor: !options.previousStage?.backgroundId,
        enableExperimentalWarnings: enableExperimentalStagingLint,
      });

      const emitStreamedAppendBatch = async (
        range: readonly [number, number],
        toolDurMs: number,
      ): Promise<void> => {
        const [startSlice, endSlice] = range;
        const newOps = draftStore.getCompiledRangeOps(startSlice, endSlice);
        const batchIdx = streamedBatchCount;
        streamedBatchCount += 1;
        const isFirstValid = !emittedStreamStart && newOps.length > 0;
        if (isFirstValid) emittedStreamStart = true;

        stage2BatchesStats.push({
          batchIndex: batchIdx,
          startLine: 1,
          endLine: totalProseLines,
          lineCount: totalProseLines,
          charCount: pretag.proseChars,
          turns: 1,
          extraToolCalls: 0,
          repaired: false,
          acceptedLines: Math.max(0, endSlice - startSlice + 1),
          rejectedLines: 0,
          truncated: false,
          failed: newOps.length === 0,
          durationMs: toolDurMs,
          promptTokens: 0,
          cacheHitTokens: 0,
          completionTokens: 0,
          reasoningTokens: 0,
        });

        const allCovered = draftStore.isAllContentCovered();
        await options.onBatchCompiled?.({
          batchIndex: batchIdx,
          totalBatches: batchIdx + 1,
          startLine: 1,
          endLine: totalProseLines,
          isFinal: false,
          allLinesCovered: allCovered,
          failed: false,
          partial: false,
          newOps,
          seedOps: isFirstValid ? initialSeedOps : [],
          batchJsonl: '',
          sliceRange: { start: startSlice, end: endSlice },
          acceptedLines: Math.max(0, endSlice - startSlice + 1),
          warnings: [],
          durationMs: toolDurMs,
        });

        emitProgress({
          stage: 'stage2_batch_done',
          batchIndex: batchIdx,
          totalBatches: batchIdx + 1,
          startLine: 1,
          endLine: totalProseLines,
          message: allCovered ? '正在校验收尾…' : '正在继续编排后续演出…',
        });
      };

      try {
        while (modelTurns < maxAgentTurns && !draftFinished) {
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
          writeTurns += 1;
          addToUsageAcc(writeUsage, turnUsage);
          if (turnUsage.promptTokens > 0) {
            lastPromptTokens = turnUsage.promptTokens + turnUsage.completionTokens;
          }

          const choice = data.choices?.[0];
          const finishReason =
            typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';
          if (finishReason.length > 0) finishReasons.push(finishReason);
          const msg = choice?.message ?? {};
          lastAssistantMsg = msg;
          const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
          const hasTools = allowTools && toolCalls.length > 0;
          rawContent = typeof msg.content === 'string' ? msg.content : '';

          if (finishReason === 'length') {
            truncated = true;
            writeTruncated = true;
            partial = true;
            runtimeWarnings.push(
              `第 ${modelTurns} 轮模型输出触及长度上限（finish_reason="length"），楼层后半段剧情可能缺失！`,
            );
          }

          emitTrace({
            turn: modelTurns,
            stage,
            kind: 'model_turn',
            durationMs,
            ...(finishReason.length > 0 ? { finishReason } : {}),
            ...(turnUsage.reasoningTokens > 0
              ? { reasoningTokens: turnUsage.reasoningTokens }
              : {}),
            turnUsage,
            ...(rawContent.length > 0 ? { outputPreview: rawContent.slice(0, 400) } : {}),
          });

          if (!hasTools) {
            break;
          }

          messages.push(buildAssistantHistoryEntry(msg, toolCalls));
          const tcRes = await executeToolCalls(stage, undefined, toolCalls, messages, {
            store: draftStore,
            onAppendSuccess: emitStreamedAppendBatch,
          });
          if (tcRes.draftFinished) {
            draftFinished = true;
            break;
          }

          if (
            modelTurns >= maxAgentTurns - 1 ||
            lastPromptTokens >= Math.floor(maxContextTokens * 0.85)
          ) {
            messages.push({
              role: 'user',
              content:
                draftStore.getBeatCount() > 0
                  ? '即将达到轮次/上下文上限，请尽快用 append_beats 补完剩余正文并调用 finish_script 定稿。'
                  : joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.runtime.convergenceHint),
            });
          }
        }
      } catch (err) {
        if (draftStore.getBeatCount() === 0) {
          throw err;
        }
        partial = true;
        const errMsg = err instanceof Error ? err.message : String(err);
        runtimeWarnings.push(
          `分段写稿中途失败（${errMsg}），已保留前序 ${draftStore.getBeatCount()} 拍`,
        );
        emitProgress({
          stage: 'aborted',
          batchIndex: streamedBatchCount,
          totalBatches: streamedBatchCount + 1,
          startLine: 1,
          endLine: totalProseLines,
          message: `生成中途中断（${errMsg}），已保留前序 ${draftStore.getBeatCount()} 拍`,
        });
        if (emittedStreamStart) {
          abortedFinalEmitted = true;
          await options.onBatchCompiled?.({
            batchIndex: streamedBatchCount,
            totalBatches: streamedBatchCount + 1,
            startLine: 1,
            endLine: totalProseLines,
            isFinal: true,
            failed: true,
            partial: true,
            newOps: [],
            seedOps: [],
            batchJsonl: '',
            sliceRange: { start: draftStore.getBeatCount() + 1, end: draftStore.getBeatCount() },
            acceptedLines: 0,
            warnings: [errMsg],
            durationMs: Date.now() - writeStart,
          });
        }
      }

      // 分支 A：Agent 主动采用了 append_beats 分批写入模式
      if (draftStore.getBeatCount() > 0) {
        usedDraftStore = true;
        const snap = draftStore.finalize();
        // 若中间轮次曾触及 length 上限但后续已通过 finish_script 补完且零漏段告警，解除 partial 标记以免跳过缓存落盘
        if (draftFinished && snap.finishWarnings.length === 0) {
          partial = false;
        }
        batchSizes.push(...snap.batchSizes);
        collectedLintIssues.push(...draftStore.getLastLintIssues());
        if (snap.finishWarnings.length > 0) {
          runtimeWarnings.push(...snap.finishWarnings);
        }
        if (abortedFinalEmitted) {
          // 中途中止时已在 catch 分支发出最终 partial/failed 事件，不重复发第二次 isFinal
        } else if (emittedStreamStart) {
          await options.onBatchCompiled?.({
            batchIndex: streamedBatchCount,
            totalBatches: streamedBatchCount,
            startLine: 1,
            endLine: totalProseLines,
            isFinal: true,
            failed: false,
            partial,
            newOps: [],
            seedOps: [],
            batchJsonl: '',
            sliceRange: { start: snap.totalBeats + 1, end: snap.totalBeats },
            acceptedLines: 0,
            warnings: snap.compileResult.warnings,
            durationMs: Date.now() - writeStart,
          });
        } else {
          await options.onBatchCompiled?.({
            batchIndex: 0,
            totalBatches: 1,
            startLine: 1,
            endLine: totalProseLines,
            isFinal: true,
            failed: false,
            partial,
            newOps: snap.compileResult.script.ops,
            seedOps: initialSeedOps,
            batchJsonl: snap.jsonl,
            sliceRange: { start: 1, end: snap.totalBeats },
            acceptedLines: snap.totalBeats,
            warnings: snap.compileResult.warnings,
            durationMs: Date.now() - writeStart,
          });
        }
        return snap.jsonl;
      }

      // 分支 B：Agent 选择直接一次性输出完整扁平 JSONL
      const planText = extractDirectorPlanBlock(rawContent);
      if (planText !== null) {
        extractedDirectorPlan = planText;
      }
      let candidateOut = stripCodeFence(rawContent);
      let initialCompiled = compileFromAnnotations({
        ...compileBase,
        jsonl: candidateOut,
        anchors: pretag.anchorMap,
      });

      const lintBefore = lintDirectorBatch({
        compiled: initialCompiled,
        ...(stage === 'stage2' ? { expectedLines: pretag.lines } : {}),
        isFinalBatch: true,
        enableExperimentalWarnings: enableExperimentalStagingLint,
      });
      let finalLint = lintBefore;
      let didRevise = false;
      let didAdopt = false;

      const isEmptyInitial =
        initialCompiled.stats.accepted === 0 || initialCompiled.script.ops.length === 0;
      if (isEmptyInitial && mode === 'full') {
        partial = true;
      }
      // `full` 模式严格锁死 1 楼 = 1 RPD，绝不静默追加第 2 次返修请求（失败由 UI 提示用户手动重 roll）
      if (
        mode !== 'full' &&
        lintBefore.shouldRevise &&
        (isEmptyInitial || (!writeTruncated && modelTurns < maxAgentTurns))
      ) {
        repaired = true;
        didRevise = true;
        totalLintRevisions += 1;
        const revisionKind =
          lintBefore.reviseReason === 'error' ? 'format_repair' : 'staging_lint_revision';
        const repairPrompt = isEmptyInitial
          ? renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.runtime.repairUserPrompt, {
              hint:
                initialCompiled.repairHint ??
                buildRepairHint(1, [
                  ...bundle.allowedAssets.backgrounds.slice(0, 2),
                  ...bundle.allowedAssets.portraits.slice(0, 1),
                ]),
            })
          : lintBefore.feedbackPrompt;
        messages.push(buildAssistantHistoryEntry(lastAssistantMsg, undefined, '(空输出)'));
        messages.push({
          role: 'user',
          content: repairPrompt,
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
        writeTurns += 1;
        addToUsageAcc(writeUsage, repairUsage);
        const repairChoice = repairData.choices?.[0];
        const repairFinish =
          typeof repairChoice?.finish_reason === 'string' ? repairChoice.finish_reason : '';
        if (repairFinish.length > 0) finishReasons.push(repairFinish);
        if (repairFinish === 'length') {
          truncated = true;
          writeTruncated = true;
          partial = true;
        }
        const revisedJsonl = stripCodeFence(repairChoice?.message?.content ?? '');
        const revisedCompiled = compileFromAnnotations({
          ...compileBase,
          jsonl: revisedJsonl,
          anchors: pretag.anchorMap,
        });
        const lintAfter = lintDirectorBatch({
          compiled: revisedCompiled,
          ...(stage === 'stage2' ? { expectedLines: pretag.lines } : {}),
          isFinalBatch: true,
          enableExperimentalWarnings: enableExperimentalStagingLint,
        });
        didAdopt = isStrictlyBetterRevision(
          lintBefore,
          lintAfter,
          initialCompiled,
          revisedCompiled,
        );
        if (didAdopt) {
          candidateOut = revisedJsonl;
          initialCompiled = revisedCompiled;
          finalLint = lintAfter;
          if (repairFinish !== 'length' && !lintAfter.shouldRevise) {
            partial = false;
          }
        } else if (isEmptyInitial) {
          partial = true;
        }
        emitTrace({
          turn: modelTurns,
          stage,
          kind: revisionKind,
          durationMs: repairMs,
          ok: didAdopt,
          ...(repairFinish.length > 0 ? { finishReason: repairFinish } : {}),
          turnUsage: repairUsage,
          outputPreview: revisedJsonl.slice(0, 400),
        });
      }

      collectedLintIssues.push(...finalLint.issues);
      const failed =
        initialCompiled.stats.accepted === 0 || initialCompiled.script.ops.length === 0;
      if (stage === 'stage2') {
        if (!failed) batchSizes.push(initialCompiled.stats.accepted);
        stage2BatchesStats.push({
          batchIndex: 0,
          startLine: 1,
          endLine: totalProseLines,
          lineCount: totalProseLines,
          charCount: pretag.proseChars,
          turns: writeTurns,
          extraToolCalls: stage2ExtraToolCalls,
          repaired: didRevise,
          lintErrors: finalLint.errors.length,
          lintWarnings: finalLint.warnings.length,
          lintRevised: didRevise,
          lintAdopted: didAdopt,
          acceptedLines: initialCompiled.stats.accepted,
          rejectedLines: initialCompiled.stats.rejected,
          truncated: writeTruncated,
          failed,
          durationMs: Date.now() - writeStart,
          promptTokens: writeUsage.promptTokens,
          cacheHitTokens: writeUsage.cacheHitTokens,
          completionTokens: writeUsage.completionTokens,
          reasoningTokens: writeUsage.reasoningTokens,
        });
      }
      await options.onBatchCompiled?.({
        batchIndex: 0,
        totalBatches: 1,
        startLine: 1,
        endLine: totalProseLines,
        isFinal: true,
        failed,
        partial,
        newOps: failed ? [] : initialCompiled.script.ops,
        seedOps: failed ? [] : initialSeedOps,
        batchJsonl: failed ? '' : candidateOut,
        sliceRange: { start: 1, end: initialCompiled.stats.accepted },
        acceptedLines: initialCompiled.stats.accepted,
        warnings: initialCompiled.warnings,
        durationMs: Date.now() - writeStart,
      });
      return candidateOut;
    };

    if (effectivePipeline === 'two-stage') {
      // ============================================================
      // 阶段一：全楼探索规划（共享全楼完整原文前缀，产出并核验《本楼素材通告单》）
      // ============================================================
      const stage1Start = Date.now();
      emitProgress({
        stage: 'stage1_start',
        message: '选材检索中（阶段一全楼素材规划）…',
      });
      const stage1Usage = createUsageAcc();
      const maxStage1Turns = Math.min(Math.max(4, Math.floor(maxAgentTurns * 0.4)), 10);

      const sharedFloorContextUser = buildSharedFloorContextUser();
      const sharedFloorAck = DEFAULT_DIRECTOR_PROMPTS.twoStage.sharedFloorAck;
      const stage1TaskPrompt = renderPromptTemplate(
        DEFAULT_DIRECTOR_PROMPTS.twoStage.stage1UserTask,
        { maxStage1Turns },
      );
      userPromptForLog = `${sharedFloorContextUser}\n\n${stage1TaskPrompt}`;
      estimatedUserTokens = estimateDeepSeekTokens(userPromptForLog);

      const stage1Messages: Array<Record<string, unknown>> = [
        { role: 'system', content: unifiedSystemPrompt },
        { role: 'user', content: sharedFloorContextUser },
        { role: 'assistant', content: sharedFloorAck },
        { role: 'user', content: stage1TaskPrompt },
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
        const tcRes = await executeToolCalls('stage1', undefined, toolCalls, stage1Messages, null);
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

      // 彻底丢弃阶段一探索工具调用与思考历史，仅保留共享全楼原文前缀！
      stage1Messages.length = 0;

      // ============================================================
      // 阶段二：完整上下文连贯写稿（100% 复用 Stage 1 的 [system, 完整原文, ack] KV Cache！）
      // ============================================================
      const assetSheetMd = formatValidatedAssetSheetMarkdown(validatedSheet, {
        worldbookContext,
        characterLocks: mergedCharacterLocks,
        userCustomPortraitId: customPortrait ?? null,
      });

      emitProgress({
        stage: 'stage1_ready',
        totalBatches: 1,
        acceptedAssetsCount,
        message: `素材通告单已就绪（${acceptedAssetsCount} 项），进入阶段二全楼编剧写稿…`,
      });

      const stage2TaskUser = [
        assetSheetMd,
        '',
        joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.twoStage.stage2FullFloorUserTask),
      ].join('\n');

      const stage2Messages: Array<Record<string, unknown>> = [
        { role: 'system', content: unifiedSystemPrompt },
        { role: 'user', content: sharedFloorContextUser },
        { role: 'assistant', content: sharedFloorAck },
        { role: 'user', content: stage2TaskUser },
      ];

      finalJsonl = await runWritingLoop({
        stage: 'stage2',
        messages: stage2Messages,
        initialPromptTokens:
          estimatedSystemTokens +
          estimateDeepSeekTokens(sharedFloorContextUser) +
          estimateDeepSeekTokens(stage2TaskUser),
      });
      stage2Messages.length = 0;

      emitProgress({
        stage: 'done',
        totalBatches: Math.max(1, batchSizes.length),
        message: partial ? '本楼部分内容已生成完成' : '全楼演出生成完毕',
      });
    } else {
      // ============================================================
      // 单阶段通道（短中楼默认 / full 模式 / 显式 single 模式）
      // ============================================================
      emitProgress({
        stage: 'single_start',
        message: `单阶段导演生成中（${mode} · ${settings.model}）…`,
      });

      let singleUserContent: string;
      if (mode === 'full') {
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
          userPersonaText: userPersona,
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
        const firstFloorHint = !options.previousStage?.backgroundId
          ? '[首楼开场提示] 请在第一拍用 "op":"stage.set" 设定开场背景与 BGM。\n'
          : '';
        singleUserContent = `${firstFloorHint}${floorPrompt.user}`;
      } else {
        const sharedFloorContextUser = buildSharedFloorContextUser();
        singleUserContent = [
          sharedFloorContextUser,
          '',
          joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.twoStage.singleStageLongFloorHint),
        ].join('\n');
      }

      userPromptForLog = singleUserContent;
      estimatedUserTokens = estimateDeepSeekTokens(singleUserContent);
      const messages: Array<Record<string, unknown>> = [
        { role: 'system', content: unifiedSystemPrompt },
        { role: 'user', content: singleUserContent },
      ];

      finalJsonl = await runWritingLoop({
        stage: 'single',
        messages,
        initialPromptTokens: estimatedSystemTokens + estimatedUserTokens,
      });
      messages.length = 0;

      emitProgress({
        stage: 'done',
        totalBatches: Math.max(1, batchSizes.length),
        message: partial ? '本楼部分内容已生成完成' : '全楼演出生成完毕',
      });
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
      writeMode: usedDraftStore ? 'incremental' : 'fast',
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
      ...(extractedDirectorPlan !== null ? { directorPlan: extractedDirectorPlan } : {}),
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
