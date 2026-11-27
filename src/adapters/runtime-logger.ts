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

export interface RuntimeLoggerOptions {
  readonly version: string;
  readonly scriptWin?: Window | null;
  readonly hostWin?: Window | null;
  readonly debug?: boolean;
  readonly maxEntries?: number;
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
  setDebug(enabled: boolean): void;
  isDebug(): boolean;
  getEntries(): readonly RuntimeLogEntry[];
  formatReport(headerLines?: readonly string[]): string;
  clear(): void;
}

const DEFAULT_MAX_ENTRIES = 200;
const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|secret|(?:access|auth|refresh|session)[_-]?token|password|authorization|bearer)/iu;
const SENSITIVE_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{6,}|Bearer\s+[A-Za-z0-9._-]{6,})\b/gu;

export function sanitizeLogString(raw: string): string {
  return raw.replace(SENSITIVE_VALUE_RE, '***').slice(0, 320);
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
  const buffer: RuntimeLogEntry[] = [];
  let debugEnabled = options.debug === true;
  let seq = 0;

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
    setDebug(enabled) {
      debugEnabled = enabled;
    },
    isDebug: () => debugEnabled,
    getEntries: () => [...buffer],
    formatReport(headerLines = []) {
      const lines: string[] = [
        `=== Ark Story Player 诊断报告 (v${options.version}) ===`,
        ...headerLines.map((line) => sanitizeLogString(line)),
        '--- 最近运行日志 ---',
      ];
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
    },
  };
}
