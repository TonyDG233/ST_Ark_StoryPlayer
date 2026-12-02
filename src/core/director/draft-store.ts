/**
 * Coding-Agent 增量写稿共享核心（纯函数/内存状态机，零 DOM / Node / 宿主依赖）：
 * - 由浏览器扩展（`src/adapters/browser-director.ts`）与 Playground Runner（`scripts/playground/director-runner.mjs`）
 *   共同消费，确保双端行为、工具定义、机械门禁与质量检查 100% 零漂移；
 * - 提供 4 道防偷懒机械锁：
 *   1. 单批写入硬上限（60 拍，`batch_too_large` 拒绝）；
 *   2. 每次 `append_beats` / `patch_beats` 实时局部编译回执（锚点覆盖率、下一未覆盖锚点、精确报错与演绎密度提醒）；
 *   3. `finish_script` 完结门禁（锚点覆盖 ≥ 95%、选项覆盖、无顶层 `emotion`/结构错、首楼有背景）+ 最多 2 次驳回逃生口；
 *   4. DeepSeek V4.1 思考模型参数对齐（`reasoningEffort` + 自动省略 `temperature`）。
 */

import {
  type CompileAnnotationsInput,
  type CompileAnnotationsResult,
  compileFromAnnotations,
} from '../compile/from-annotations';
import type { StageOp } from '../ir/schema';
import { formatLineId, type PretaggedFloorResult } from './block-pretagger';
import { DEFAULT_DIRECTOR_PROMPTS } from './default-prompts';
import { lintDirectorBatch, type StagingLintIssue } from './staging-linter';

export const INCREMENTAL_PROSE_THRESHOLD_CHARS = 3500;
export const MAX_APPEND_BATCH_BEATS = 120;
export const FINISH_COVERAGE_THRESHOLD = 0.95;
export const FAST_PATH_COVERAGE_THRESHOLD = 0.85;
export const MAX_FINISH_REJECTIONS = 2;

export type DirectorWriteMode = 'fast' | 'incremental';
export type ReasoningEffort = '' | 'low' | 'high' | 'max';
export type DraftWriteToolName = 'append_beats' | 'patch_beats' | 'finish_script';

export interface DraftOpenAiToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: DraftWriteToolName;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export interface DraftBeatInput {
  readonly op: 'stage.set' | 'stage.patch' | 'stage.clear';
  readonly payload: Record<string, unknown>;
}

export interface DraftBatchStats {
  readonly beatsAdded: number;
  readonly bgChanges: number;
  readonly locationCount: number;
  readonly actorEnters: number;
  readonly poseChanges: number;
  readonly actorExits: number;
  readonly bgmChanges: number;
  readonly sfxCount: number;
  readonly decisionCount: number;
  readonly dialogueBeatsWithTaggedActors: number;
}

export interface DraftStoreToolResult {
  readonly ok: boolean;
  readonly result?: Record<string, unknown>;
  readonly error?: string;
}

export interface DraftStoreFinalSnapshot {
  readonly jsonl: string;
  readonly expandedJsonl: string;
  readonly compileResult: CompileAnnotationsResult;
  readonly totalBeats: number;
  readonly batchSizes: readonly number[];
  readonly totalAnchors: number;
  readonly referencedAnchors: number;
  readonly skippedAnchors: number;
  readonly coveredAnchors: number;
  readonly coverageRatio: number;
  readonly missingRanges: readonly string[];
  readonly finished: boolean;
  readonly finishRejections: number;
  readonly finishWarnings: readonly string[];
}

export interface DraftBeatStore {
  appendBeats(rawArgs: unknown): DraftStoreToolResult;
  patchBeats(rawArgs: unknown): DraftStoreToolResult;
  finishScript(
    rawArgs: unknown,
    options?: { readonly forceAccept?: boolean },
  ): DraftStoreToolResult;
  runTool(
    name: DraftWriteToolName,
    rawArgs: unknown,
    options?: { readonly forceAcceptFinish?: boolean },
  ): DraftStoreToolResult;
  isFinished(): boolean;
  /** 本楼全部正文行/锚点是否均已被当前草稿覆盖（用于单批成稿或末批落盘前提前隐藏流式进度 `+` 与误导批次提示）。 */
  isAllContentCovered(): boolean;
  getBeatCount(): number;
  getBatchSizes(): readonly number[];
  /** 提取当前草稿最新编译结果中 `[startSlice..endSlice]` 对应的增量 StageOp[]（用于流式推送）。 */
  getCompiledRangeOps(startSlice: number, endSlice: number): readonly StageOp[];
  /** 提取当前草稿最后一次审查发现的 lintIssues（用于汇总报告）。 */
  getLastLintIssues(): readonly StagingLintIssue[];
  finalize(): DraftStoreFinalSnapshot;
}

export interface FastPathQualityReport {
  readonly passed: boolean;
  readonly issues: readonly string[];
  readonly coverageRatio: number;
  readonly missingRanges: readonly string[];
  readonly repairPrompt: string | null;
}

const VALID_REASONING_EFFORTS: ReadonlySet<string> = new Set(['', 'low', 'high', 'max']);

export function normalizeReasoningEffort(raw: unknown): ReasoningEffort {
  if (typeof raw !== 'string') return '';
  const lower = raw.trim().toLowerCase();
  return VALID_REASONING_EFFORTS.has(lower) ? (lower as ReasoningEffort) : '';
}

/** 识别默认启用思考模式的模型名（如 DeepSeek V4.1-Flash / V4-Pro / Reasoner 等）。 */
export function isThinkingModelName(model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (lower.length === 0) return false;
  return (
    lower.includes('deepseek-flash') ||
    lower.includes('deepseek-v4-pro') ||
    lower.includes('deepseek-reasoner') ||
    lower.includes('thinking') ||
    /(?:^|[-_/])(?:r1|o1|o3|o4-mini)(?:$|[-_/])/u.test(lower)
  );
}

/** 思考模式或显式设置 `reasoningEffort` 时省略 `temperature`，避免触发部分服务端报错或劣化思考采样。 */
export function shouldOmitTemperature(model: string, reasoningEffort?: ReasoningEffort): boolean {
  if (reasoningEffort !== undefined && reasoningEffort.length > 0) {
    return true;
  }
  return isThinkingModelName(model);
}

/** 自适应双通道分流：纯正文 > 3,500 字且允许至少 4 轮 Agent 交互时走增量分段写稿通道，否则走快速通道。 */
export function selectDirectorWriteMode(
  proseChars: number,
  maxAgentTurns: number,
  anchorCount: number,
): DirectorWriteMode {
  if (proseChars > INCREMENTAL_PROSE_THRESHOLD_CHARS && maxAgentTurns >= 4 && anchorCount > 0) {
    return 'incremental';
  }
  return 'fast';
}

export function isDraftWriteToolName(name: string): name is DraftWriteToolName {
  return name === 'append_beats' || name === 'patch_beats' || name === 'finish_script';
}

const BEAT_OBJECT_SCHEMA = {
  type: 'object',
  description:
    '单个扁平演出拍对象（可直接平铺字段，默认省略 op 等价 stage.patch，也可显式传 op/payload）。核心字段：op("stage.set"|"stage.patch"|"stage.clear")、sourceLines([起,止])、preset/presets、transition/transitionSpeed、background、bgm、sfx、location、actors、focus、bgeffect、subtitle、sticker、speaker、text、decision；emotion 必须写在 actors 元素内，严禁写在顶层。',
  properties: {
    op: {
      type: 'string',
      enum: ['stage.set', 'stage.patch', 'stage.clear'],
      description: '可选：默认省略等价 stage.patch（同场增量）；开场/跨地点切场写 stage.set',
    },
    sourceLines: {
      type: 'array',
      items: { type: 'integer' },
      description: '本拍对应的原文自然段行号区间，如 [3, 3] 或 [4, 5]',
    },
    preset: { description: '单个语义预设名或带语义档位的预设对象，也可传数组' },
    presets: { type: 'array', description: '多个语义预设组合数组' },
    transition: { type: 'string' },
    transitionSpeed: { type: 'string' },
    background: { type: 'string' },
    bgm: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    sfx: { oneOf: [{ type: 'string' }, { type: 'object' }, { type: 'null' }] },
    location: {
      oneOf: [
        { type: 'string' },
        {
          type: 'object',
          properties: { title: { type: 'string' }, subtitle: { type: 'string' } },
        },
        { type: 'null' },
      ],
    },
    actors: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['enter', 'pose', 'exit'] },
          slot: { type: 'integer', enum: [0, 1, 2] },
          portraitId: { type: 'string' },
          emotion: { type: 'string' },
          fadeMs: { type: 'number' },
        },
        required: ['action', 'slot'],
      },
    },
    focus: {
      oneOf: [
        { type: 'integer', enum: [0, 1, 2] },
        { type: 'string' },
        { type: 'array', items: { type: 'integer' } },
        { type: 'null' },
      ],
    },
    dimOthers: { type: 'boolean' },
    keepActors: { type: 'boolean' },
    keepBgEffect: { type: 'boolean' },
    bgeffect: { type: 'object', properties: { name: { type: 'string' } } },
    subtitle: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    sticker: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    speaker: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    text: { type: 'string' },
    ref: { type: 'string' },
    refs: { type: 'array', items: { type: 'string' } },
    decision: {
      type: 'object',
      properties: {
        options: { type: 'array', items: { type: 'string' } },
        values: { type: 'array', items: { type: 'string' } },
      },
      required: ['options'],
    },
    payload: {
      type: 'object',
      description: '可选兼容外壳（推荐直接把上述字段平铺在拍对象顶层）',
    },
  },
};

const SKIPPED_REFS_SCHEMA = {
  type: 'array',
  description: '可选：明确跳过的非朗读结构性锚点（如独立分隔线 `---`/`***`），附简要原因',
  items: {
    type: 'object',
    properties: {
      ref: { type: 'string' },
      reason: { type: 'string' },
    },
    required: ['ref', 'reason'],
    additionalProperties: false,
  },
};

export const INCREMENTAL_WRITE_OPENAI_TOOLS: readonly DraftOpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'append_beats',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.append_beats.description,
      parameters: {
        type: 'object',
        properties: {
          beats: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_APPEND_BATCH_BEATS,
            items: BEAT_OBJECT_SCHEMA,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.append_beats.params.beats,
          },
          skippedRefs: SKIPPED_REFS_SCHEMA,
        },
        required: ['beats'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'patch_beats',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.patch_beats.description,
      parameters: {
        type: 'object',
        properties: {
          startIndex: {
            type: 'integer',
            minimum: 1,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.patch_beats.params.startIndex,
          },
          endIndex: {
            type: 'integer',
            minimum: 1,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.patch_beats.params.endIndex,
          },
          beats: {
            type: 'array',
            maxItems: MAX_APPEND_BATCH_BEATS,
            items: BEAT_OBJECT_SCHEMA,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.patch_beats.params.beats,
          },
        },
        required: ['startIndex', 'endIndex', 'beats'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish_script',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.finish_script.description,
      parameters: {
        type: 'object',
        properties: {
          scratchpad: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.finish_script.params.scratchpad,
          },
          skippedRefs: SKIPPED_REFS_SCHEMA,
        },
        additionalProperties: false,
      },
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 将有序缺失锚点（按 pretag.anchors 索引）压缩为紧凑区间文本，如 `["S142..S158", "S162"]`。 */
export function formatAnchorRanges(
  allAnchors: readonly { readonly id: string }[],
  missingSet: ReadonlySet<string>,
): string[] {
  const ranges: string[] = [];
  let rangeStart: string | null = null;
  let rangeEnd: string | null = null;

  const flush = (): void => {
    if (rangeStart === null) return;
    ranges.push(
      rangeEnd !== null && rangeEnd !== rangeStart ? `${rangeStart}..${rangeEnd}` : rangeStart,
    );
    rangeStart = null;
    rangeEnd = null;
  };

  for (const anchor of allAnchors) {
    if (missingSet.has(anchor.id)) {
      if (rangeStart === null) {
        rangeStart = anchor.id;
        rangeEnd = anchor.id;
      } else {
        rangeEnd = anchor.id;
      }
    } else {
      flush();
    }
  }
  flush();
  return ranges;
}

function normalizeBeatInput(
  raw: unknown,
  index: number,
): { ok: true; beat: DraftBeatInput } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: `invalid_args: beats[${index}] 必须为对象` };
  }
  const rawOp = raw.op;
  let op: DraftBeatInput['op'];
  if (rawOp === undefined) {
    // 扁平 JSONL 协议：省略 op 默认等价 stage.patch
    op = 'stage.patch';
  } else if (rawOp === 'stage.set' || rawOp === 'stage.patch' || rawOp === 'stage.clear') {
    op = rawOp;
  } else {
    return {
      ok: false,
      error: `invalid_args: beats[${index}].op 非法（仅允许 "stage.set" | "stage.patch" | "stage.clear" 或省略，收到 ${JSON.stringify(rawOp)}）`,
    };
  }

  if (isRecord(raw.payload)) {
    return { ok: true, beat: { op, payload: { ...raw.payload } } };
  }
  // 扁平节拍：自动收拢除 op/slice 外的所有字段到 payload
  const lifted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'op' || k === 'slice') continue;
    lifted[k] = v;
  }
  return { ok: true, beat: { op, payload: lifted } };
}

function extractSliceNumberFromMessage(msg: string): number | null {
  const match = /slice\s+(\d+)/iu.exec(msg);
  if (match === null) return null;
  const parsed = Number.parseInt(match[1] ?? '', 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function serializeDraftToJsonl(
  beats: readonly DraftBeatInput[],
  scratchpadNote: string | null,
): string {
  const lines: string[] = [];
  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    if (beat === undefined) continue;
    lines.push(JSON.stringify({ slice: i + 1, op: beat.op, payload: beat.payload }));
  }
  if (scratchpadNote !== null && scratchpadNote.trim().length > 0) {
    lines.push(
      JSON.stringify({
        slice: beats.length + 1,
        op: 'director.scratchpad',
        payload: { note: scratchpadNote.trim().slice(0, 600) },
      }),
    );
  }
  return lines.join('\n');
}

export interface CreateDraftBeatStoreOptions {
  readonly pretag: PretaggedFloorResult;
  readonly compileBase: Omit<CompileAnnotationsInput, 'jsonl' | 'anchors'>;
  readonly isFirstFloor?: boolean;
  readonly maxBatchBeats?: number;
  readonly finishCoverageThreshold?: number;
  readonly maxFinishRejections?: number;
  /** 实验性开关（默认 false）：是否在草稿回执与 finish_script 中附带 staging-linter Warning 提示。 */
  readonly enableExperimentalWarnings?: boolean;
}

const DRAFT_SEPARATOR_LINE_RE = /^\s*(?:---+|===+|\*\*\*+|\.{3,}|…+)\s*$/u;

function formatCompactLineRanges(lineNums: readonly number[]): string[] {
  if (lineNums.length === 0) return [];
  const sorted = [...new Set(lineNums)].sort((a, b) => a - b);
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

/** 创建增量分段写稿状态机（支持扁平节拍、Lxxx 行号与旧 Sxxx 锚点双轨覆盖、按拍修改与实时编译/审查回执）。 */
export function createDraftBeatStore(options: CreateDraftBeatStoreOptions): DraftBeatStore {
  const maxBatchBeats = options.maxBatchBeats ?? MAX_APPEND_BATCH_BEATS;
  const finishCoverageThreshold = options.finishCoverageThreshold ?? FINISH_COVERAGE_THRESHOLD;
  const maxFinishRejections = options.maxFinishRejections ?? MAX_FINISH_REJECTIONS;
  const isFirstFloor = options.isFirstFloor ?? false;
  const enableExperimentalWarnings = options.enableExperimentalWarnings === true;

  const beats: DraftBeatInput[] = [];
  const skippedRefs = new Map<string, string>();
  const batchSizes: number[] = [];
  let scratchpadNote: string | null = null;
  let finishRejections = 0;
  let finished = false;
  let finishWarnings: string[] = [];
  let lastCompileResult: CompileAnnotationsResult | null = null;
  let lastLintIssues: StagingLintIssue[] = [];
  let lastAllCovered = false;

  function ingestSkippedRefs(raw: unknown): number {
    if (!Array.isArray(raw)) return 0;
    let added = 0;
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const ref = typeof item.ref === 'string' ? item.ref.trim() : '';
      const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
      if (ref.length === 0 || reason.length === 0) continue;
      if (options.pretag.anchorMap[ref] === undefined) continue;
      if (!skippedRefs.has(ref)) {
        added += 1;
      }
      skippedRefs.set(ref, reason.slice(0, 120));
    }
    return added;
  }

  function compileFullState(): {
    jsonl: string;
    compileResult: CompileAnnotationsResult;
    totalAnchors: number;
    referencedAnchors: number;
    skippedAnchors: number;
    coveredAnchors: number;
    coverageRatio: number;
    missingAnchors: string[];
    missingRanges: string[];
    nextUncoveredAnchor: string | null;
    totalLines: number;
    coveredLinesCount: number;
    lineCoverageRatio: number;
    missingLineRanges: string[];
    nextUncoveredLine: string | null;
    decisionCount: number;
    backgroundCount: number;
  } {
    const jsonl = serializeDraftToJsonl(beats, scratchpadNote);
    const compileResult = compileFromAnnotations({
      ...options.compileBase,
      jsonl,
      anchors: options.pretag.anchorMap,
    });
    lastCompileResult = compileResult;

    const referencedSet = new Set(compileResult.referencedAnchors);
    let pureSkipped = 0;
    const coveredSet = new Set<string>(referencedSet);
    for (const skippedId of skippedRefs.keys()) {
      if (!referencedSet.has(skippedId)) {
        pureSkipped += 1;
      }
      coveredSet.add(skippedId);
    }

    const totalAnchors = options.pretag.anchors.length;
    const missingAnchors: string[] = [];
    const missingSet = new Set<string>();
    for (const anchor of options.pretag.anchors) {
      if (!coveredSet.has(anchor.id)) {
        missingAnchors.push(anchor.id);
        missingSet.add(anchor.id);
      }
    }
    const missingRanges = formatAnchorRanges(options.pretag.anchors, missingSet);
    const coverageRatio = totalAnchors > 0 ? coveredSet.size / totalAnchors : 1;

    // 同步统计纯行号 L001..LNNN 覆盖率（供扁平协议实时推进与查漏）
    const coveredLinesSet = new Set(compileResult.coveredLines);
    const totalLines = options.pretag.lines.length;
    const missingLineNums: number[] = [];
    let coveredLinesCount = 0;
    for (const line of options.pretag.lines) {
      if (coveredLinesSet.has(line.lineNumber) || DRAFT_SEPARATOR_LINE_RE.test(line.text)) {
        coveredLinesCount += 1;
      } else {
        missingLineNums.push(line.lineNumber);
      }
    }
    const missingLineRanges = formatCompactLineRanges(missingLineNums);
    const lineCoverageRatio = totalLines > 0 ? coveredLinesCount / totalLines : 1;
    const nextUncoveredLine =
      missingLineNums.length > 0 ? formatLineId(missingLineNums[0] ?? 1) : null;
    lastAllCovered =
      (totalLines > 0 && missingLineNums.length === 0) ||
      (totalAnchors > 0 && missingAnchors.length === 0);

    let decisionCount = 0;
    let backgroundCount = 0;
    for (const op of compileResult.script.ops) {
      if (op.op === 'flow.decision') decisionCount += 1;
      if (op.op === 'stage.background') backgroundCount += 1;
    }

    return {
      jsonl,
      compileResult,
      totalAnchors,
      referencedAnchors: referencedSet.size,
      skippedAnchors: pureSkipped,
      coveredAnchors: coveredSet.size,
      coverageRatio,
      missingAnchors,
      missingRanges,
      nextUncoveredAnchor: missingAnchors[0] ?? null,
      totalLines,
      coveredLinesCount,
      lineCoverageRatio,
      missingLineRanges,
      nextUncoveredLine,
      decisionCount,
      backgroundCount,
    };
  }

  function computeRangeStats(
    compileResult: CompileAnnotationsResult,
    startSlice: number,
    endSlice: number,
  ): DraftBatchStats {
    const emotionMap = options.compileBase.emotionMap ?? {};
    const activeActors = new Map<number, string>();
    for (const init of options.compileBase.initialActors ?? []) {
      activeActors.set(init.slot, init.portraitId);
    }

    let bgChanges = 0;
    let locationCount = 0;
    let actorEnters = 0;
    let poseChanges = 0;
    let actorExits = 0;
    let bgmChanges = 0;
    let sfxCount = 0;
    let decisionCount = 0;
    let dialogueBeatsWithTaggedActors = 0;

    // 顺次推进到 endSlice，先回放 startSlice 之前以追踪在场立绘，再统计 [startSlice..endSlice]
    for (let s = 1; s <= endSlice; s += 1) {
      const range = compileResult.sliceToOpRange[s];
      if (range === undefined) continue;
      const inTarget = s >= startSlice && s <= endSlice;
      let sliceHasSay = false;
      for (let i = range.start; i < range.end; i += 1) {
        const op = compileResult.script.ops[i];
        if (op === undefined) continue;
        if (op.op === 'actor.enter') {
          activeActors.set(op.slot, op.portraitId);
          if (inTarget) actorEnters += 1;
        } else if (op.op === 'actor.pose') {
          if (op.portraitId !== undefined) {
            activeActors.set(op.slot, op.portraitId);
          }
          if (inTarget) poseChanges += 1;
        } else if (op.op === 'actor.exit') {
          activeActors.delete(op.slot);
          if (inTarget) actorExits += 1;
        } else if (inTarget) {
          if (op.op === 'stage.background') bgChanges += 1;
          else if (op.op === 'ui.location' && op.title !== null) locationCount += 1;
          else if (op.op === 'audio.bgm') bgmChanges += 1;
          else if (op.op === 'audio.sfx') sfxCount += 1;
          else if (op.op === 'flow.decision') decisionCount += 1;
          else if (op.op === 'text.say') sliceHasSay = true;
        }
      }
      if (inTarget && sliceHasSay) {
        let hasTaggedOnStage = false;
        for (const portraitId of activeActors.values()) {
          const table = emotionMap[portraitId];
          if (table !== undefined && Object.keys(table).length > 0) {
            hasTaggedOnStage = true;
            break;
          }
        }
        if (hasTaggedOnStage) {
          dialogueBeatsWithTaggedActors += 1;
        }
      }
    }

    return {
      beatsAdded: Math.max(0, endSlice - startSlice + 1),
      bgChanges,
      locationCount,
      actorEnters,
      poseChanges,
      actorExits,
      bgmChanges,
      sfxCount,
      decisionCount,
      dialogueBeatsWithTaggedActors,
    };
  }

  function filterErrorsInRange(
    errors: readonly string[],
    startSlice: number,
    endSlice: number,
  ): string[] {
    return errors
      .filter((msg) => {
        const slice = extractSliceNumberFromMessage(msg);
        return slice === null || (slice >= startSlice && slice <= endSlice);
      })
      .slice(0, 12);
  }

  function appendBeats(rawArgs: unknown): DraftStoreToolResult {
    if (!isRecord(rawArgs)) {
      return { ok: false, error: 'invalid_args: 参数必须为 JSON 对象' };
    }
    const rawBeats = rawArgs.beats;
    if (!Array.isArray(rawBeats) || rawBeats.length === 0) {
      return { ok: false, error: 'invalid_args: beats 必须为非空数组' };
    }
    if (rawBeats.length > maxBatchBeats) {
      return {
        ok: false,
        error: 'batch_too_large',
        result: {
          ok: false,
          error: 'batch_too_large',
          submittedBeats: rawBeats.length,
          maxBatchBeats,
          hint: `单次 append_beats 最多写入 ${maxBatchBeats} 拍（建议按场景每批写入 25–50 拍并检查回执后再写下一批）。`,
        },
      };
    }

    const normalized: DraftBeatInput[] = [];
    for (let i = 0; i < rawBeats.length; i += 1) {
      const parsedItem = normalizeBeatInput(rawBeats[i], i);
      if (!parsedItem.ok) {
        return { ok: false, error: parsedItem.error };
      }
      normalized.push(parsedItem.beat);
    }

    ingestSkippedRefs(rawArgs.skippedRefs);
    const startSlice = beats.length + 1;
    beats.push(...normalized);
    const endSlice = beats.length;
    batchSizes.push(normalized.length);

    const state = compileFullState();
    const batchErrors = filterErrorsInRange(
      state.compileResult.structuralErrors,
      startSlice,
      endSlice,
    );
    const batchStats = computeRangeStats(state.compileResult, startSlice, endSlice);
    const lintReport = lintDirectorBatch({
      compiled: state.compileResult,
      isFinalBatch: false,
      enableExperimentalWarnings,
    });
    lastLintIssues = [...lintReport.issues];
    const rangeLintWarnings = enableExperimentalWarnings
      ? lintReport.warnings
          .filter((w) => w.slice === undefined || (w.slice >= startSlice && w.slice <= endSlice))
          .map((w) => `[${w.code}] ${w.message} → ${w.suggestion}`)
      : [];

    return {
      ok: true,
      result: {
        ok: true,
        appendedRange: [startSlice, endSlice],
        totalBeats: beats.length,
        coveredLines: state.coveredLinesCount,
        totalLines: state.totalLines,
        lineCoverageRatio: Number(state.lineCoverageRatio.toFixed(4)),
        nextUncoveredLine: state.nextUncoveredLine,
        ...(state.totalAnchors > 0
          ? {
              coveredAnchors: state.coveredAnchors,
              referencedAnchors: state.referencedAnchors,
              skippedAnchors: state.skippedAnchors,
              totalAnchors: state.totalAnchors,
              coverageRatio: Number(state.coverageRatio.toFixed(4)),
              nextUncoveredAnchor: state.nextUncoveredAnchor,
            }
          : {}),
        errors: batchErrors,
        ...(rangeLintWarnings.length > 0 ? { lintWarnings: rangeLintWarnings } : {}),
        batchStats,
      },
    };
  }

  function patchBeats(rawArgs: unknown): DraftStoreToolResult {
    if (!isRecord(rawArgs)) {
      return { ok: false, error: 'invalid_args: 参数必须为 JSON 对象' };
    }
    const startIndex =
      typeof rawArgs.startIndex === 'number' && Number.isInteger(rawArgs.startIndex)
        ? rawArgs.startIndex
        : -1;
    const endIndex =
      typeof rawArgs.endIndex === 'number' && Number.isInteger(rawArgs.endIndex)
        ? rawArgs.endIndex
        : -1;
    if (startIndex < 1 || endIndex < startIndex || endIndex > beats.length) {
      return {
        ok: false,
        error: `invalid_args: startIndex/endIndex 越界（当前共有 ${beats.length} 拍，要求 1 <= startIndex <= endIndex <= ${beats.length}）`,
      };
    }
    const rawBeats = rawArgs.beats;
    if (!Array.isArray(rawBeats)) {
      return { ok: false, error: 'invalid_args: beats 必须为数组（可为空数组用于删除该区间）' };
    }
    if (rawBeats.length > maxBatchBeats) {
      return {
        ok: false,
        error: 'batch_too_large',
        result: {
          ok: false,
          error: 'batch_too_large',
          submittedBeats: rawBeats.length,
          maxBatchBeats,
        },
      };
    }

    const normalized: DraftBeatInput[] = [];
    for (let i = 0; i < rawBeats.length; i += 1) {
      const parsedItem = normalizeBeatInput(rawBeats[i], i);
      if (!parsedItem.ok) {
        return { ok: false, error: parsedItem.error };
      }
      normalized.push(parsedItem.beat);
    }

    beats.splice(startIndex - 1, endIndex - startIndex + 1, ...normalized);
    const patchedEnd = normalized.length > 0 ? startIndex + normalized.length - 1 : startIndex;
    const state = compileFullState();
    const rangeErrors =
      normalized.length > 0
        ? filterErrorsInRange(state.compileResult.structuralErrors, startIndex, patchedEnd)
        : [];

    return {
      ok: true,
      result: {
        ok: true,
        patchedRange: [startIndex, patchedEnd],
        totalBeats: beats.length,
        coveredLines: state.coveredLinesCount,
        totalLines: state.totalLines,
        lineCoverageRatio: Number(state.lineCoverageRatio.toFixed(4)),
        nextUncoveredLine: state.nextUncoveredLine,
        ...(state.totalAnchors > 0
          ? {
              coveredAnchors: state.coveredAnchors,
              totalAnchors: state.totalAnchors,
              coverageRatio: Number(state.coverageRatio.toFixed(4)),
              nextUncoveredAnchor: state.nextUncoveredAnchor,
            }
          : {}),
        errors: rangeErrors,
      },
    };
  }

  function finishScript(
    rawArgs: unknown,
    finishOptions?: { readonly forceAccept?: boolean },
  ): DraftStoreToolResult {
    if (rawArgs !== undefined && rawArgs !== null && !isRecord(rawArgs)) {
      return { ok: false, error: 'invalid_args: 参数必须为 JSON 对象' };
    }
    const args = isRecord(rawArgs) ? rawArgs : {};
    if (typeof args.scratchpad === 'string' && args.scratchpad.trim().length > 0) {
      scratchpadNote = args.scratchpad.trim().slice(0, 600);
    }
    ingestSkippedRefs(args.skippedRefs);

    const state = compileFullState();
    const blockers: string[] = [];
    const warnings: string[] = [];

    // 硬 blocker 仅保留真崩溃/解析失败：0 拍或存在无法解析的非法节拍
    if (beats.length === 0) {
      blockers.push('当前尚未写入任何节拍，请先调用 append_beats 分批写入完整演出节拍');
    }
    if (state.compileResult.stats.rejected > 0) {
      blockers.push(`存在 ${state.compileResult.stats.rejected} 条被拒绝的非法节拍`);
    }

    // 覆盖率不足、未出 decision、首楼缺背景与非致命告警降级为结构化 warnings（不再强驳回）
    if (state.totalAnchors > 0 && state.coverageRatio < finishCoverageThreshold) {
      const pct = (state.coverageRatio * 100).toFixed(1);
      const sampleRanges = state.missingRanges.slice(0, 8).join(', ');
      warnings.push(
        `锚点覆盖率提示：当前 ${state.coveredAnchors}/${state.totalAnchors}（${pct}%），未覆盖区间：${sampleRanges}`,
      );
    }
    if (options.pretag.detectedChoices.length >= 2 && state.decisionCount === 0) {
      warnings.push(
        `原文末尾检测到 ${options.pretag.detectedChoices.length} 个玩家选项（probable_choices），但剧本未输出 decision`,
      );
    }
    if (state.compileResult.structuralErrors.length > 0) {
      const topErrors = state.compileResult.structuralErrors.slice(0, 6).join('；');
      warnings.push(
        `存在 ${state.compileResult.structuralErrors.length} 项结构/资产提示：${topErrors}`,
      );
    }
    if (isFirstFloor && state.backgroundCount === 0) {
      warnings.push('首楼未设置场景 background');
    }

    const finalLint = lintDirectorBatch({
      compiled: state.compileResult,
      expectedLines: options.pretag.lines,
      isFinalBatch: true,
      enableExperimentalWarnings,
    });
    lastLintIssues = [...finalLint.issues];
    if (enableExperimentalWarnings) {
      for (const w of finalLint.warnings) {
        warnings.push(`[${w.code}] ${w.message} → ${w.suggestion}`);
      }
    }
    if (state.totalLines > 0 && state.lineCoverageRatio < finishCoverageThreshold) {
      const pct = (state.lineCoverageRatio * 100).toFixed(1);
      const sampleRanges = state.missingLineRanges.slice(0, 8).join(', ');
      warnings.push(
        `原文行号覆盖率提示：当前 ${state.coveredLinesCount}/${state.totalLines}（${pct}%），未覆盖行号：${sampleRanges}`,
      );
    }

    if (blockers.length > 0) {
      if (!finishOptions?.forceAccept && finishRejections < maxFinishRejections) {
        finishRejections += 1;
        return {
          ok: true,
          result: {
            ok: false,
            accepted: false,
            rejectedCount: finishRejections,
            maxRejections: maxFinishRejections,
            totalBeats: beats.length,
            coveredAnchors: state.coveredAnchors,
            totalAnchors: state.totalAnchors,
            coverageRatio: Number(state.coverageRatio.toFixed(4)),
            missingRanges: state.missingRanges.slice(0, 8),
            nextUncoveredAnchor: state.nextUncoveredAnchor,
            blockers,
            ...(warnings.length > 0 ? { warnings } : {}),
            hint: '请根据 blockers 先用 append_beats 写入有效节拍或修复语法错误后，再次调用 finish_script。',
          },
        };
      }
      finished = true;
      finishWarnings = [...blockers, ...warnings];
      return {
        ok: true,
        result: {
          ok: true,
          accepted: true,
          forcedWithWarnings: true,
          totalBeats: beats.length,
          coveredAnchors: state.coveredAnchors,
          totalAnchors: state.totalAnchors,
          coverageRatio: Number(state.coverageRatio.toFixed(4)),
          warnings: finishWarnings,
        },
      };
    }

    finished = true;
    finishWarnings = warnings;
    return {
      ok: true,
      result: {
        ok: true,
        accepted: true,
        totalBeats: beats.length,
        coveredAnchors: state.coveredAnchors,
        totalAnchors: state.totalAnchors,
        coverageRatio: Number(state.coverageRatio.toFixed(4)),
        ...(warnings.length > 0 ? { warnings } : {}),
      },
    };
  }

  return {
    appendBeats,
    patchBeats,
    finishScript,
    runTool(name, rawArgs, runOptions) {
      if (name === 'append_beats') return appendBeats(rawArgs);
      if (name === 'patch_beats') return patchBeats(rawArgs);
      return finishScript(rawArgs, { forceAccept: runOptions?.forceAcceptFinish });
    },
    isFinished: () => finished,
    isAllContentCovered: () => lastAllCovered,
    getBeatCount: () => beats.length,
    getBatchSizes: () => [...batchSizes],
    getCompiledRangeOps(startSlice: number, endSlice: number): readonly StageOp[] {
      const compiled = lastCompileResult ?? compileFullState().compileResult;
      const out: StageOp[] = [];
      for (let s = startSlice; s <= endSlice; s += 1) {
        const range = compiled.sliceToOpRange[s];
        if (range === undefined) continue;
        for (let i = range.start; i < range.end; i += 1) {
          const op = compiled.script.ops[i];
          if (op !== undefined) out.push(op);
        }
      }
      return out;
    },
    getLastLintIssues: () => [...lastLintIssues],
    finalize(): DraftStoreFinalSnapshot {
      const state = compileFullState();
      return {
        jsonl: state.jsonl,
        expandedJsonl: state.compileResult.expandedJsonl,
        compileResult: state.compileResult,
        totalBeats: beats.length,
        batchSizes: [...batchSizes],
        totalAnchors: state.totalAnchors,
        referencedAnchors: state.referencedAnchors,
        skippedAnchors: state.skippedAnchors,
        coveredAnchors: state.coveredAnchors,
        coverageRatio: state.coverageRatio,
        missingRanges: state.missingRanges,
        finished,
        finishRejections,
        finishWarnings: [...finishWarnings],
      };
    },
  };
}

/** 快速通道确定性质量门禁：检测选项遗漏、顶层 emotion 错位、以及锚点/正文严重遗漏，仅在确有问题时给出定向自修提示。 */
export function evaluateFastPathQuality(options: {
  readonly pretag: PretaggedFloorResult;
  readonly compileResult: CompileAnnotationsResult;
}): FastPathQualityReport {
  const { pretag, compileResult } = options;
  const issues: string[] = [];

  let decisionCount = 0;
  let emittedTextChars = 0;
  for (const op of compileResult.script.ops) {
    if (op.op === 'flow.decision') decisionCount += 1;
    if (op.op === 'text.say' || op.op === 'text.narrate') {
      emittedTextChars += op.text.length;
    }
  }

  if (pretag.detectedChoices.length >= 2 && decisionCount === 0) {
    issues.push(
      `原文包含 ${pretag.detectedChoices.length} 个玩家选项（probable_choices），但输出中缺少终拍 decision（options）`,
    );
  }

  const misplacedEmotionErrors = compileResult.structuralErrors.filter((e) =>
    e.includes('顶层禁止写 "emotion"'),
  );
  if (misplacedEmotionErrors.length > 0) {
    issues.push(
      `存在 ${misplacedEmotionErrors.length} 处将 emotion 误写在 payload 顶层的错误（必须放入 actors[{action:"pose"|"enter", slot, emotion}] 内）`,
    );
  }

  const totalAnchors = pretag.anchors.length;
  const referencedSet = new Set(compileResult.referencedAnchors);
  const missingSet = new Set<string>();
  for (const anchor of pretag.anchors) {
    if (!referencedSet.has(anchor.id)) {
      missingSet.add(anchor.id);
    }
  }
  const missingRanges = formatAnchorRanges(pretag.anchors, missingSet);
  let coverageRatio = 1;

  if (totalAnchors > 0) {
    if (referencedSet.size > 0) {
      coverageRatio = referencedSet.size / totalAnchors;
      if (coverageRatio < FAST_PATH_COVERAGE_THRESHOLD) {
        issues.push(
          `锚点覆盖率偏低：仅引用 ${referencedSet.size}/${totalAnchors}（${(coverageRatio * 100).toFixed(1)}%），缺失区间：${missingRanges.slice(0, 8).join(', ')}`,
        );
      }
    } else if (pretag.proseChars > 200) {
      // 模型未走 ref 而直接写了 text 时，用输出正文字符占比兜底检测偷懒截断
      coverageRatio = Math.min(1, emittedTextChars / Math.max(1, pretag.proseChars));
      if (coverageRatio < 0.65) {
        issues.push(
          `正文覆盖率过低（仅输出 ${emittedTextChars}/${pretag.proseChars} 字），疑似遗漏剧情段落`,
        );
      }
    }
  }

  // 仅当完全解析失败（0 条有效 IR op）时才触发快速通道修复；其余指标仅作为只读诊断信息上报，不再强行返工
  if (compileResult.script.ops.length > 0) {
    return { passed: true, issues, coverageRatio, missingRanges, repairPrompt: null };
  }

  const repairPrompt = [
    '检测到上一版 JSONL 未产出任何有效演出指令（0 条有效 op）：',
    ...issues.map((item, idx) => `${idx + 1}. ${item}`),
    '请仅输出合法的单行 JSONL（每行一个 JSON 对象，包含整数 slice、op("stage.set"|"stage.patch") 与 payload）。',
  ].join('\n');

  return { passed: false, issues, coverageRatio, missingRanges, repairPrompt };
}
