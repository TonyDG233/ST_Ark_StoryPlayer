#!/usr/bin/env node
/**
 * 只读角色卡检查工具：打印 JSON 摘要，不写任何文件。
 * 用法：pnpm card:inspect <card.png|card.json> [--json]
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode as decodeTextChunk } from 'png-chunk-text';
import extractChunks from 'png-chunks-extract';
import { CardDecodeError, decodeCardFromTextChunks } from '../../src/core/card/decode-card';
import { normalizeCard } from '../../src/core/card/normalize-card';
import type { NormalizedCard, PngTextChunk } from '../../src/core/card/types';

const USAGE = '用法: pnpm card:inspect <card.png|card.json> [--json]';

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
  );
}

/** 读取文件；文件不存在时给出中文提示，避免透出英文 ENOENT。 */
async function readFileOrMissing(file: string): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isEnoent(error)) {
      throw new Error(`文件不存在：${file}`);
    }
    throw error;
  }
}

function readSpec(raw: unknown): { spec: string | null; specVersion: string | null } {
  if (typeof raw !== 'object' || raw === null) {
    return { spec: null, specVersion: null };
  }
  const record = raw as Record<string, unknown>;
  const spec = typeof record.spec === 'string' ? record.spec : null;
  const version = record.spec_version;
  return {
    spec,
    specVersion:
      typeof version === 'string' ? version : typeof version === 'number' ? String(version) : null,
  };
}

export interface CardSummary {
  name: string;
  creator: string;
  characterVersion: string;
  spec: string | null;
  specVersion: string | null;
  firstMessageLength: number;
  alternateGreetings: number;
  worldbookName: string | null;
  worldbookEntries: number;
  helperScripts: number;
  helperScriptsWithContent: number;
  regexScripts: number;
}

export type InspectResult = CardSummary & {
  file: string;
  keyword: string;
  warnings: string[];
};

export function summarize(card: NormalizedCard): CardSummary {
  const spec = readSpec(card.raw);
  return {
    name: card.name,
    creator: card.creator,
    characterVersion: card.characterVersion,
    spec: spec.spec,
    specVersion: spec.specVersion,
    firstMessageLength: card.firstMessage.length,
    alternateGreetings: card.alternateGreetings.length,
    worldbookName: card.worldbookName,
    worldbookEntries: card.characterBook?.entries.length ?? 0,
    helperScripts: card.helperScripts.length,
    helperScriptsWithContent: card.helperScripts.filter((script) => script.content.length > 0)
      .length,
    regexScripts: card.regexScripts.length,
  };
}

interface LoadedCard {
  card: NormalizedCard;
  chunks: PngTextChunk[];
  keyword: string;
  warnings: string[];
}

async function loadFromPng(file: string): Promise<LoadedCard> {
  const buffer = await readFileOrMissing(file);
  let chunks: ReturnType<typeof extractChunks>;
  try {
    chunks = extractChunks(new Uint8Array(buffer));
  } catch {
    throw new Error('不是合法的 PNG 文件（文件为空或已损坏）');
  }
  const textChunks: PngTextChunk[] = chunks
    .filter((chunk) => chunk.name === 'tEXt')
    .map((chunk) => {
      const decoded = decodeTextChunk(chunk.data);
      return { keyword: decoded.keyword, text: decoded.text };
    });
  const decoded = decodeCardFromTextChunks(textChunks);
  return {
    card: normalizeCard(decoded.raw),
    chunks: textChunks,
    keyword: decoded.keyword,
    warnings: [...decoded.warnings],
  };
}

async function loadFromJson(file: string): Promise<LoadedCard> {
  const text = (await readFileOrMissing(file)).toString('utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`输入 JSON 格式错误，无法解析：${detail}`);
  }
  return { card: normalizeCard(raw), chunks: [], keyword: 'json', warnings: [] };
}

/** 只读检查角色卡：返回摘要，不写文件（不打印、不退出进程，便于测试）。 */
export async function inspectCard(input: string): Promise<InspectResult> {
  const isJson = path.extname(input).toLowerCase() === '.json';
  const loaded = isJson ? await loadFromJson(input) : await loadFromPng(input);
  return {
    file: input,
    keyword: loaded.keyword,
    ...summarize(loaded.card),
    warnings: [...loaded.warnings],
  };
}

interface ParsedArgs {
  file: string | null;
  json: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  let file: string | null = null;
  let json = false;
  let help = false;
  let positionalOnly = false;

  const assignPositional = (value: string): void => {
    if (file === null) {
      file = value;
    } else {
      throw new Error(`多余的参数：${value}`);
    }
  };

  for (const arg of argv) {
    if (positionalOnly) {
      assignPositional(arg);
      continue;
    }
    if (arg === '--') {
      positionalOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}`);
    } else {
      assignPositional(arg);
    }
  }

  return { file, json, help };
}

function reportError(error: unknown): void {
  if (error instanceof CardDecodeError) {
    console.error(`[card:inspect] 角色卡解码失败 (${error.code}): ${error.message}`);
  } else if (
    error instanceof Error &&
    (error.message.startsWith('输入 JSON 格式错误') || error.message.startsWith('文件不存在'))
  ) {
    console.error(`[card:inspect] ${error.message}`);
  } else if (error instanceof Error) {
    console.error(`[card:inspect] 读取失败: ${error.message}`);
  } else {
    console.error(`[card:inspect] 读取失败: ${String(error)}`);
  }
  process.exitCode = 1;
}

async function main(): Promise<void> {
  let args: ParsedArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[card:inspect] ${error instanceof Error ? error.message : String(error)}`);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.file === null) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  try {
    const summary = await inspectCard(args.file);
    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    console.log(`文件: ${summary.file}`);
    console.log(`命中 keyword: ${summary.keyword}`);
    console.log(`卡名: ${summary.name || '(空)'}`);
    console.log(`spec: ${summary.spec ?? '(无)'} / ${summary.specVersion ?? '(无)'}`);
    console.log(
      `开场白: first=${summary.firstMessageLength} 字, alternate=${summary.alternateGreetings}`,
    );
    console.log(`世界书: ${summary.worldbookName ?? '(未绑定)'} (${summary.worldbookEntries} 条)`);
    console.log(
      `酒馆助手脚本: ${summary.helperScripts} 个（含内容 ${summary.helperScriptsWithContent}）`,
    );
    if (summary.warnings.length > 0) {
      console.log(`警告: ${summary.warnings.join('; ')}`);
    }
  } catch (error) {
    reportError(error);
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return path.resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main();
}
