/**
 * 容错 JSONL 入口：先剥离模型残留，再逐行校验；单行失败只影响该行。
 * 永不抛异常；本文件不依赖 DOM / SillyTavern / Node API。
 */

import type { SliceAnnotation } from '../../types/domain';
import { parseSliceAnnotationObject } from './slice-annotation';

export type RejectedLineCode = 'NOT_JSON' | 'SCHEMA_ERROR' | 'ORDER_VIOLATION' | 'TRUNCATED';

export interface RejectedLine {
  line: number;
  code: RejectedLineCode;
  message: string;
  raw: string;
}

export interface AnnotationJsonlResult {
  accepted: SliceAnnotation[];
  rejected: RejectedLine[];
  warnings: string[];
}

/** 单行上限 32768；口径为 UTF-16 code unit 数量（即 `String#length`），避免超长单句被误杀。 */
const MAX_LINE_CHARS = 32768;

/** 删除块内容但保留其中的换行，确保行号仍指向原始输入。 */
function blankPreservingLines(match: string): string {
  return match.replace(/[^\n]/gu, '');
}

function stripModelBlocks(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/gu, blankPreservingLines)
    .replace(/<thinking\b[\s\S]*?<\/thinking\s*>/giu, blankPreservingLines)
    .replace(/<thought\b[\s\S]*?<\/thought\s*>/giu, blankPreservingLines)
    .replace(/<think\b[\s\S]*?<\/think\s*>/giu, blankPreservingLines)
    .replace(/<director_plan\b[\s\S]*?<\/director_plan\s*>/giu, blankPreservingLines)
    .replace(
      /<(?:thinking|thought|think|director_plan)\b[^>]*>[\s\S]*?(?=\r?\n\s*(?:```|\{)|$)/giu,
      blankPreservingLines,
    );
}

/** 提取模型在 JSONL 前输出的 `<director_plan>...</director_plan>` 规划思考文本（仅供日志与评测复盘，不展示给观众）。 */
export function extractDirectorPlanBlock(raw: string): string | null {
  const closed = /<director_plan\b[^>]*>([\s\S]*?)<\/director_plan\s*>/iu.exec(raw);
  const closedInner = closed?.[1]?.trim();
  if (closedInner && closedInner.length > 0) {
    return closedInner;
  }
  const unclosed = /<director_plan\b[^>]*>([\s\S]*?)(?=\r?\n\s*(?:```|\{)|$)/iu.exec(raw);
  const unclosedInner = unclosed?.[1]?.trim();
  return unclosedInner && unclosedInner.length > 0 ? unclosedInner : null;
}

/** 剥离模型输出首尾思考标签（`<think>`/`<thinking>`/`<thought>`/`<director_plan>`）与外层代码围栏，提取纯净 JSONL 文本。 */
export function stripModelReasoningAndFence(raw: string): string {
  const stripped = stripModelBlocks(raw).trim();
  const exactFenced = /^```(?:jsonl|json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(stripped);
  if (exactFenced?.[1] !== undefined) {
    return exactFenced[1].trim();
  }
  const embeddedBlocks: string[] = [];
  const fenceRe = /```(?:jsonl|json)?\s*\r?\n([\s\S]*?)\r?\n```/giu;
  for (let match = fenceRe.exec(stripped); match !== null; match = fenceRe.exec(stripped)) {
    const body = match[1]?.trim();
    if (body?.includes('{')) {
      embeddedBlocks.push(body);
    }
  }
  if (embeddedBlocks.length > 0) {
    return embeddedBlocks.join('\n');
  }
  const unclosedFence = /```(?:jsonl|json)?\s*\r?\n([\s\S]*)$/iu.exec(stripped);
  if (unclosedFence?.[1]?.includes('{')) {
    return unclosedFence[1].trim();
  }
  return stripped;
}

/**
 * 去掉行尾 `//` 注释。按引号状态判断，因此字符串内的 `//` 不会被误删；
 * 但这不是完整 JSON 词法分析，不处理 JSON 之外的模板/正则字面量。
 */
function stripLineComment(line: string): string {
  let inQuote = false;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line.charAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuote && ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (ch === '/' && line.charAt(index + 1) === '/' && !inQuote) {
      return line.slice(0, index);
    }
  }
  return line;
}

/** 整段被 ``` / ```jsonl 围栏包裹时，只剔除首尾围栏行。 */
function wrapperFenceLines(lines: readonly string[]): ReadonlySet<number> {
  let first = 0;
  while (first < lines.length && (lines[first] ?? '').trim().length === 0) {
    first += 1;
  }
  let last = lines.length - 1;
  while (last >= 0 && (lines[last] ?? '').trim().length === 0) {
    last -= 1;
  }
  if (first >= last) {
    return new Set();
  }
  const firstText = (lines[first] ?? '').trim();
  const lastText = (lines[last] ?? '').trim();
  if (/^```[A-Za-z0-9_-]*$/u.test(firstText) && /^```$/u.test(lastText)) {
    return new Set([first, last]);
  }
  return new Set();
}

/** 容错解析旁路 JSONL；非法行只记录 rejected，绝不中断后续行。 */
export function parseAnnotationJsonl(raw: string): AnnotationJsonlResult {
  const accepted: SliceAnnotation[] = [];
  const rejected: RejectedLine[] = [];
  const warnings: string[] = [];

  const normalized = raw.replace(/\r\n?/gu, '\n');
  const lines = stripModelBlocks(normalized).split('\n');
  const fenced = wrapperFenceLines(lines);
  let lastSlice = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (fenced.has(index)) {
      continue;
    }
    const lineNo = index + 1;
    const original = lines[index] ?? '';
    if (original.length > MAX_LINE_CHARS) {
      rejected.push({
        line: lineNo,
        code: 'SCHEMA_ERROR',
        message: `行超过 ${MAX_LINE_CHARS} 字符上限`,
        raw: original,
      });
      continue;
    }
    const cleaned = stripLineComment(original).trim();
    if (cleaned.length === 0) {
      continue;
    }
    if (!cleaned.startsWith('{')) {
      warnings.push(`第${lineNo}行不是 JSON 对象，已跳过：${cleaned.slice(0, 40)}`);
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      const truncated = !cleaned.endsWith('}');
      rejected.push({
        line: lineNo,
        code: truncated ? 'TRUNCATED' : 'NOT_JSON',
        message: truncated ? '标注行被截断' : '标注不是合法 JSON',
        raw: cleaned,
      });
      continue;
    }

    const nextAutoSlice = lastSlice < 0 ? 1 : lastSlice + 1;
    const result = parseSliceAnnotationObject(parsed, nextAutoSlice);
    if (!result.success) {
      rejected.push({
        line: lineNo,
        code: 'SCHEMA_ERROR',
        message: result.message,
        raw: cleaned,
      });
      continue;
    }

    if (result.data.slice <= lastSlice) {
      const correctedSlice = lastSlice + 1;
      warnings.push(
        `第${lineNo}行 slice (${result.data.slice}) 未严格递增（上一行 ${lastSlice}），已自动顺延重排为 ${correctedSlice}`,
      );
      lastSlice = correctedSlice;
      accepted.push({ ...result.data, slice: correctedSlice });
      continue;
    }

    lastSlice = result.data.slice;
    accepted.push(result.data);
  }

  return { accepted, rejected, warnings };
}
