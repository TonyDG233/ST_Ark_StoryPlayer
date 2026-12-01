/**
 * 统一结构化运行日志与脱敏环形缓冲（Batch 1 可观测性核心）：
 * - 统一 `[ArkStoryPlayer vX.Y.Z][stage]` 前缀；
 * - 优先向 `scriptWindow.console` 输出，确保酒馆助手（JS-Slash-Runner `log.js`）完整捕获；
 * - 严重错误或显式开启 debug 时向 `hostWindow.console` 同步输出，彻底杜绝静默吞错；
 * - 内存保留最近 200 条自动脱敏记录，供设置抽屉「运行诊断」Tab 实时查看与导出。
 */

export type RuntimeLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type RuntimeLogStage =
  | 'boot'
  | 'host'
  | 'ui'
  | 'catalog'
  | 'event'
  | 'director'
  | 'cache'
  | 'teardown';

export type RuntimeLogMetaValue = string | number | boolean | null | undefined;
export type RuntimeLogMeta = Readonly<Record<string, RuntimeLogMetaValue>>;

export interface RuntimeLogEntry {
  readonly seq: number;
  readonly ts: string;
  readonly level: RuntimeLogLevel;
  readonly stage: RuntimeLogStage;
  readonly message: string;
  readonly meta?: Readonly<Record<string, string | number | boolean>>;
}

export interface DirectorTraceStep {
  readonly turn: number;
  readonly kind:
    | 'model_turn'
    | 'tool_call'
    | 'format_repair'
    | 'staging_lint_revision'
    | 'continuation';
  readonly toolName?: string;
  readonly argsPreview?: string;
  readonly durationMs?: number;
  readonly ok?: boolean;
  readonly hits?: number;
  readonly cached?: boolean;
  readonly finishReason?: string;
  readonly reasoningTokens?: number;
  readonly resultPreview?: string;
  readonly outputPreview?: string;
}

/** 单次导演调度完整 DEBUG 轨迹（独立于 200 条轻量日志缓冲，仅保留最近 3–5 次，全量脱敏）。 */
export interface DirectorTraceRecord {
  readonly id: number;
  readonly ts: string;
  readonly mesId: number | null;
  readonly mode: string;
  readonly model: string;
  readonly modelTurns: number;
  readonly toolCallCount: number;
  readonly latencyMs: number;
  readonly promptTokens: number;
  readonly cacheHitTokens: number;
  readonly completionTokens: number;
  readonly repaired: boolean;
  readonly truncated?: boolean;
  readonly userPromptPreview: string;
  readonly finalJsonlPreview: string;
  readonly steps: readonly DirectorTraceStep[];
}

export interface RuntimeLoggerOptions {
  readonly version: string;
  readonly scriptWin?: Window | null;
  readonly hostWin?: Window | null;
  readonly debug?: boolean;
  readonly maxEntries?: number;
  /** DEBUG 导演轨迹环形缓冲上限（严格钳位在 3–5 条，默认 5 条，防止长时间跑团堆积大字符串）。 */
  readonly maxTraces?: number;
  readonly onAppend?: (entry: RuntimeLogEntry) => void;
}

export interface RuntimeLogger {
  readonly version: string;
  debug(stage: RuntimeLogStage, message: string, meta?: RuntimeLogMeta): RuntimeLogEntry;
  info(stage: RuntimeLogStage, message: string, meta?: RuntimeLogMeta): RuntimeLogEntry;
  warn(stage: RuntimeLogStage, message: string, meta?: RuntimeLogMeta): RuntimeLogEntry;
  error(stage: RuntimeLogStage, message: string, meta?: RuntimeLogMeta): RuntimeLogEntry;
  log(
    level: RuntimeLogLevel,
    stage: RuntimeLogStage,
    message: string,
    meta?: RuntimeLogMeta,
  ): RuntimeLogEntry;
  recordDirectorTrace(trace: Omit<DirectorTraceRecord, 'id' | 'ts'>): DirectorTraceRecord;
  getDirectorTraces(): readonly DirectorTraceRecord[];
  clearDirectorTraces(): void;
  setDebug(enabled: boolean): void;
  isDebug(): boolean;
  getEntries(): readonly RuntimeLogEntry[];
  formatReport(headerLines?: readonly string[]): string;
  clear(): void;
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_TRACES = 5;
const MAX_TRACE_TEXT_CHARS = 3200;
const MAX_TRACE_STEP_PREVIEW_CHARS = 480;
const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|secret|(?:access|auth|refresh|session)[_-]?token|password|authorization|bearer)/iu;
const SENSITIVE_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{6,}|Bearer\s+[A-Za-z0-9._-]{6,})\b/gu;

export function sanitizeLogString(raw: string, maxChars = 320): string {
  return raw.replace(SENSITIVE_VALUE_RE, '***').slice(0, maxChars);
}

export function sanitizeLogMeta(
  meta?: RuntimeLogMeta,
): Readonly<Record<string, string | number | boolean>> | undefined {
  if (meta === undefined) {
    return undefined;
  }
  const clean: Record<string, string | number | boolean> = {};
  let hasKeys = false;
  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined || value === null) {
      continue;
    }
    hasKeys = true;
    if (SENSITIVE_KEY_RE.test(key)) {
      clean[key] = typeof value === 'string' && value.length > 0 ? '***' : '';
      continue;
    }
    if (typeof value === 'string') {
      clean[key] = sanitizeLogString(value);
    } else {
      clean[key] = value;
    }
  }
  return hasKeys ? clean : undefined;
}

export function formatRuntimeLogLine(version: string, entry: RuntimeLogEntry): string {
  const prefix = `[ArkStoryPlayer v${version}][${entry.stage}]`;
  if (entry.meta === undefined) {
    return `${prefix} ${entry.message}`;
  }
  const pairs = Object.entries(entry.meta).map(([k, v]) => `${k}=${String(v)}`);
  return pairs.length > 0
    ? `${prefix} ${entry.message} | ${pairs.join(' ')}`
    : `${prefix} ${entry.message}`;
}

function emitToConsole(win: Window | null | undefined, level: RuntimeLogLevel, line: string): void {
  const winConsole = (win as (Window & { console?: Console }) | null | undefined)?.console;
  const targetConsole = winConsole ?? (typeof console !== 'undefined' ? console : undefined);
  if (targetConsole === undefined) {
    return;
  }
  try {
    if (level === 'error' && typeof targetConsole.error === 'function') {
      targetConsole.error(line);
    } else if (level === 'warn' && typeof targetConsole.warn === 'function') {
      targetConsole.warn(line);
    } else if (level === 'debug' && typeof targetConsole.debug === 'function') {
      targetConsole.debug(line);
    } else if (typeof targetConsole.info === 'function') {
      targetConsole.info(line);
    } else if (typeof targetConsole.log === 'function') {
      targetConsole.log(line);
    }
  } catch {
    // 宿主控制台不可写时不影响主流程
  }
}

export function createRuntimeLogger(options: RuntimeLoggerOptions): RuntimeLogger {
  const maxEntries = Math.max(20, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const maxTraces = Math.min(5, Math.max(3, Math.trunc(options.maxTraces ?? DEFAULT_MAX_TRACES)));
  const buffer: RuntimeLogEntry[] = [];
  const traces: DirectorTraceRecord[] = [];
  let debugEnabled = options.debug === true;
  let seq = 0;
  let traceSeq = 0;

  function log(
    level: RuntimeLogLevel,
    stage: RuntimeLogStage,
    message: string,
    meta?: RuntimeLogMeta,
  ): RuntimeLogEntry {
    seq += 1;
    const cleanMeta = sanitizeLogMeta(meta);
    const entry: RuntimeLogEntry = {
      seq,
      ts: new Date().toISOString(),
      level,
      stage,
      message: sanitizeLogString(message),
      ...(cleanMeta === undefined ? {} : { meta: cleanMeta }),
    };

    buffer.push(entry);
    if (buffer.length > maxEntries) {
      buffer.splice(0, buffer.length - maxEntries);
    }

    const shouldEmitConsole = level !== 'debug' || debugEnabled;
    if (shouldEmitConsole) {
      const line = formatRuntimeLogLine(options.version, entry);
      emitToConsole(options.scriptWin ?? options.hostWin, level, line);
      if (
        options.hostWin &&
        options.scriptWin &&
        options.hostWin !== options.scriptWin &&
        (level === 'error' || debugEnabled)
      ) {
        emitToConsole(options.hostWin, level, line);
      }
    }

    try {
      options.onAppend?.(entry);
    } catch {
      // 监听回调异常绝不破坏日志记录
    }
    return entry;
  }

  return {
    version: options.version,
    debug: (stage, message, meta) => log('debug', stage, message, meta),
    info: (stage, message, meta) => log('info', stage, message, meta),
    warn: (stage, message, meta) => log('warn', stage, message, meta),
    error: (stage, message, meta) => log('error', stage, message, meta),
    log,
    recordDirectorTrace(input) {
      traceSeq += 1;
      const cleanSteps: DirectorTraceStep[] = input.steps.map((step) => ({
        turn: step.turn,
        kind: step.kind,
        ...(step.toolName === undefined ? {} : { toolName: sanitizeLogString(step.toolName, 80) }),
        ...(step.argsPreview === undefined
          ? {}
          : { argsPreview: sanitizeLogString(step.argsPreview, MAX_TRACE_STEP_PREVIEW_CHARS) }),
        ...(step.durationMs === undefined ? {} : { durationMs: step.durationMs }),
        ...(step.ok === undefined ? {} : { ok: step.ok }),
        ...(step.hits === undefined ? {} : { hits: step.hits }),
        ...(step.cached === undefined ? {} : { cached: step.cached }),
        ...(step.resultPreview === undefined
          ? {}
          : { resultPreview: sanitizeLogString(step.resultPreview, MAX_TRACE_STEP_PREVIEW_CHARS) }),
        ...(step.outputPreview === undefined
          ? {}
          : { outputPreview: sanitizeLogString(step.outputPreview, MAX_TRACE_STEP_PREVIEW_CHARS) }),
      }));
      const record: DirectorTraceRecord = {
        id: traceSeq,
        ts: new Date().toISOString(),
        mesId: input.mesId,
        mode: sanitizeLogString(input.mode, 32),
        model: sanitizeLogString(input.model, 80),
        modelTurns: input.modelTurns,
        toolCallCount: input.toolCallCount,
        latencyMs: input.latencyMs,
        promptTokens: input.promptTokens,
        cacheHitTokens: input.cacheHitTokens,
        completionTokens: input.completionTokens,
        repaired: input.repaired,
        userPromptPreview: sanitizeLogString(input.userPromptPreview, MAX_TRACE_TEXT_CHARS),
        finalJsonlPreview: sanitizeLogString(input.finalJsonlPreview, MAX_TRACE_TEXT_CHARS),
        steps: cleanSteps,
      };
      traces.push(record);
      if (traces.length > maxTraces) {
        traces.splice(0, traces.length - maxTraces);
      }
      return record;
    },
    getDirectorTraces: () => [...traces],
    clearDirectorTraces() {
      traces.length = 0;
    },
    setDebug(enabled) {
      debugEnabled = enabled;
    },
    isDebug: () => debugEnabled,
    getEntries: () => [...buffer],
    formatReport(headerLines = []) {
      const lines: string[] = [
        `=== Ark Story Player 诊断报告 (v${options.version}) ===`,
        ...headerLines.map((line) => sanitizeLogString(line)),
      ];
      if (traces.length > 0) {
        lines.push(`--- 最近 Agent 导演轨迹（保留最近 ${traces.length}/${maxTraces} 次）---`);
        for (const tr of traces) {
          const hitPct =
            tr.promptTokens > 0 ? Math.round((tr.cacheHitTokens / tr.promptTokens) * 100) : 0;
          lines.push(
            `#${tr.mesId ?? '?'} [${tr.ts.slice(11, 23)}] model=${tr.model}(${tr.mode}) turns=${tr.modelTurns} tools=${tr.toolCallCount} ms=${tr.latencyMs} cache=${tr.cacheHitTokens}/${tr.promptTokens}(${hitPct}%) out=${tr.completionTokens} repaired=${tr.repaired}`,
          );
          for (const st of tr.steps) {
            if (st.kind === 'tool_call') {
              lines.push(
                `  [T${st.turn} tool] ${st.toolName ?? '?'} ok=${String(st.ok)} ms=${st.durationMs ?? 0} hits=${st.hits ?? 0}${st.cached ? ' cached=true' : ''} args=${st.argsPreview ?? '{}'}`,
              );
            } else if (st.kind === 'format_repair') {
              lines.push(`  [T${st.turn} repair] ms=${st.durationMs ?? 0}`);
            } else {
              lines.push(
                `  [T${st.turn} model] ms=${st.durationMs ?? 0} out=${(st.outputPreview ?? '').slice(0, 120)}`,
              );
            }
          }
          if (debugEnabled) {
            lines.push(`  [DEBUG userPrompt]\n${tr.userPromptPreview}`);
            lines.push(`  [DEBUG finalJsonl]\n${tr.finalJsonlPreview}`);
          }
        }
      }
      lines.push('--- 最近运行日志 ---');
      for (const entry of buffer) {
        const timePart = entry.ts.slice(11, 23);
        const metaPart =
          entry.meta === undefined
            ? ''
            : ` | ${Object.entries(entry.meta)
                .map(([k, v]) => `${k}=${String(v)}`)
                .join(' ')}`;
        lines.push(
          `${timePart} [${entry.level.toUpperCase()}][${entry.stage}] ${entry.message}${metaPart}`,
        );
      }
      return lines.join('\n');
    },
    clear() {
      buffer.length = 0;
      traces.length = 0;
    },
  };
}
