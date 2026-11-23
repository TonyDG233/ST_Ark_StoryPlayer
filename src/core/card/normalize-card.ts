/**
 * 角色卡归一化：兼容 V3 `{spec,data}`、V2 `{data}`、V1 扁平对象。
 * 原则：字段全部做类型守卫，坏卡返回空字段 + 保留 raw，绝不抛异常。
 * 本文件不依赖 DOM / ST API / Node API。
 */

import { z } from 'zod';
import type {
  NormalizedCard,
  NormalizedCharacterBook,
  NormalizedHelperScript,
  NormalizedRegexScript,
  NormalizedWorldbookEntry,
} from './types';

/** 最宽松的结构占位：只用于声明「我们不依赖具体形状」，zod 失败不阻断归一化。 */
const LooseObjectSchema = z.object({}).passthrough();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  const result = LooseObjectSchema.safeParse(value);
  return result.success ? (result.data as Record<string, unknown>) : {};
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function readStringOrNull(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** 纯空白等同于缺失；返回值保持原文，不做 trim。 */
function readNonBlankOrNull(record: Record<string, unknown>, key: string): string | null {
  const value = readStringOrNull(record, key);
  return value !== null && value.trim().length > 0 ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function dedupe(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

/** 取 `data` 或 V1 扁平对象（V3/V2 都带 `data`）。 */
function pickCardData(raw: unknown): Record<string, unknown> {
  const root = asRecord(raw);
  const data = root.data;
  if (isRecord(data)) {
    return data;
  }
  return root;
}

function readExtensions(data: Record<string, unknown>): Record<string, unknown> {
  return asRecord(data.extensions);
}

/** `character_book.entries` 兼容数组与对象两种形态。 */
function normalizeCharacterBook(data: Record<string, unknown>): NormalizedCharacterBook | null {
  const book = data.character_book;
  if (!isRecord(book)) {
    return null;
  }
  const rawEntries = book.entries;
  const entryList: unknown[] = Array.isArray(rawEntries)
    ? rawEntries
    : isRecord(rawEntries)
      ? Object.values(rawEntries)
      : [];

  const entries: NormalizedWorldbookEntry[] = entryList.filter(isRecord).map((entry) => ({
    keys: asStringArray(entry.keys),
    content: readString(entry, 'content'),
    enabled: entry.enabled !== false,
    insertionOrder: typeof entry.insertion_order === 'number' ? entry.insertion_order : null,
    raw: entry,
  }));

  return {
    name: readStringOrNull(book, 'name'),
    entries,
    raw: book,
  };
}

const MAX_SCRIPT_DEPTH = 8;

/** 展平 ScriptTree（`type: 'folder'` 递归），带深度上限防环。 */
function flattenHelperScripts(value: unknown, depth = 0): NormalizedHelperScript[] {
  if (!Array.isArray(value) || depth > MAX_SCRIPT_DEPTH) {
    return [];
  }
  const result: NormalizedHelperScript[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    if (item.type === 'folder') {
      result.push(...flattenHelperScripts(item.scripts, depth + 1));
      continue;
    }
    const content = readString(item, 'content');
    result.push({
      id: readStringOrNull(item, 'id'),
      name: readStringOrNull(item, 'name'),
      content,
      enabled: item.enabled !== false,
    });
  }
  return result;
}

/** `extensions.tavern_helper.scripts` 优先，`extensions.TavernHelper_scripts`（旧卡）回退。 */
function normalizeHelperScripts(extensions: Record<string, unknown>): NormalizedHelperScript[] {
  const tavernHelper = asRecord(extensions.tavern_helper);
  const modern = flattenHelperScripts(tavernHelper.scripts);
  if (modern.length > 0) {
    return modern;
  }
  return flattenHelperScripts(extensions.TavernHelper_scripts);
}

/** 正则脚本名：现代键 `scriptName` 优先，旧卡 `script_name` 回退；纯空白视为缺失。 */
function readScriptName(script: Record<string, unknown>): string | null {
  return readNonBlankOrNull(script, 'scriptName') ?? readNonBlankOrNull(script, 'script_name');
}

function normalizeRegexScripts(extensions: Record<string, unknown>): NormalizedRegexScript[] {
  const list = extensions.regex_scripts;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.filter(isRecord).map((script) => ({
    id: readStringOrNull(script, 'id'),
    scriptName: readScriptName(script),
    raw: script,
  }));
}

/** 归一化任意角色卡输入；永不抛异常。 */
export function normalizeCard(raw: unknown): NormalizedCard {
  const data = pickCardData(raw);
  const extensions = readExtensions(data);

  const firstMessage = readString(data, 'first_mes');
  const alternateGreetings = dedupe(asStringArray(data.alternate_greetings)).filter(
    (greeting) => greeting !== firstMessage,
  );

  return {
    name: readString(data, 'name'),
    description: readString(data, 'description'),
    firstMessage,
    alternateGreetings,
    creatorNotes: readString(data, 'creator_notes'),
    creator: readString(data, 'creator'),
    characterVersion: readString(data, 'character_version'),
    worldbookName: readStringOrNull(extensions, 'world'),
    regexScripts: normalizeRegexScripts(extensions),
    helperScripts: normalizeHelperScripts(extensions),
    characterBook: normalizeCharacterBook(data),
    raw,
  };
}
