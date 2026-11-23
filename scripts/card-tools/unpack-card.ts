#!/usr/bin/env node
/**
 * 角色卡一键解包（只读原始卡，不修改）。
 * 用法：pnpm card:unpack <card.png|card.json> [--out <dir>] [--force]
 */

import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode as decodeTextChunk } from 'png-chunk-text';
import extractChunks from 'png-chunks-extract';
import { CardDecodeError, decodeCardFromTextChunks } from '../../src/core/card/decode-card';
import { normalizeCard } from '../../src/core/card/normalize-card';
import type { DecodedCard, NormalizedCard, PngTextChunk } from '../../src/core/card/types';

interface ChunkInfo {
  keyword: string;
  bytes: number;
}

interface LoadedCard {
  decoded: DecodedCard;
  normalized: NormalizedCard;
  chunkInfo: ChunkInfo[];
  pngBuffer: Buffer | null;
}

export interface UnpackOptions {
  input: string;
  outDir?: string;
  force?: boolean;
}

export interface UnpackResult {
  outDir: string;
  artifacts: string[];
  name: string;
  keyword: string;
  firstMessages: number;
  worldbookEntries: number;
  helperScripts: number;
  warnings: string[];
}

/** 用法错误（缺值 / 未知参数），CLI 需打印用法并以非 0 退出。 */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

const USAGE = [
  '用法: pnpm card:unpack <card.png|card.json> [--out <dir>] [--force]',
  '',
  '示例:',
  '  pnpm card:unpack "reference/target_cards/card.png"',
  '  pnpm card:unpack "reference/target_cards/card.png" --out "$env:TEMP\\ark-card" --force',
  '  pnpm card:unpack "reference/target_cards/card.json" --out "reference/target_cards/card.unpacked"',
  '',
  '说明: 默认输出到 <输入同目录>/<文件名去扩展名>.unpacked/；已存在且未加 --force 时不覆盖。',
].join('\n');

function safeName(input: string, fallback: string): string {
  const cleaned = input.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
  return cleaned.length > 0 ? cleaned : fallback;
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

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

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

/** 目标目录是否为 `target` 本身或其祖先目录（删除它会波及输入文件）。 */
function isSameOrAncestor(ancestor: string, target: string): boolean {
  const relative = path.relative(ancestor.toLowerCase(), target.toLowerCase());
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** `--force` 删除前安全检查：输出目录不得是输入文件本身或其祖先目录。 */
function assertSafeForceTarget(outDir: string, input: string): void {
  if (isSameOrAncestor(outDir, input)) {
    throw new Error(
      `拒绝清空输出目录：${outDir} 等于输入文件路径或其父目录，继续会删除原始卡。请换一个输出目录。`,
    );
  }
}

async function loadCard(file: string): Promise<LoadedCard> {
  const isJson = path.extname(file).toLowerCase() === '.json';
  if (isJson) {
    const text = (await readFileOrMissing(file)).toString('utf8');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`输入 JSON 格式错误，无法解析：${detail}`);
    }
    const decoded: DecodedCard = { raw, chunks: [], keyword: 'json', warnings: [] };
    return { decoded, normalized: normalizeCard(raw), chunkInfo: [], pngBuffer: null };
  }

  const buffer = await readFileOrMissing(file);
  let chunks: ReturnType<typeof extractChunks>;
  try {
    chunks = extractChunks(new Uint8Array(buffer));
  } catch {
    throw new Error('不是合法的 PNG 文件（文件为空或已损坏）');
  }
  const chunkInfo: ChunkInfo[] = [];
  const textChunks: PngTextChunk[] = [];

  for (const chunk of chunks) {
    if (chunk.name !== 'tEXt') {
      continue;
    }
    const decoded = decodeTextChunk(chunk.data);
    chunkInfo.push({ keyword: decoded.keyword, bytes: chunk.data.length });
    textChunks.push({ keyword: decoded.keyword, text: decoded.text });
  }

  const decoded = decodeCardFromTextChunks(textChunks);
  return {
    decoded,
    normalized: normalizeCard(decoded.raw),
    chunkInfo,
    pngBuffer: buffer,
  };
}

interface ParsedArgs {
  file: string | null;
  out: string | null;
  force: boolean;
  help: boolean;
}

const KNOWN_FLAGS = new Set(['--out', '-o', '--o', '--force', '-f', '--help', '-h', '--json']);

function takeOptionValue(argv: string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined || next === '--' || KNOWN_FLAGS.has(next)) {
    throw new UsageError(`${flag} 需要一个目录参数，例如 ${flag} "$env:TEMP\\ark-card"`);
  }
  return next;
}

function parseArgs(argv: string[]): ParsedArgs {
  let file: string | null = null;
  let out: string | null = null;
  let force = false;
  let help = false;
  let positionalOnly = false;

  const assignPositional = (value: string): void => {
    if (file === null) {
      file = value;
    } else {
      throw new UsageError(`多余的参数：${value}`);
    }
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (positionalOnly) {
      assignPositional(arg);
      continue;
    }
    if (arg === '--') {
      positionalOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--out' || arg === '--o' || arg === '-o') {
      out = takeOptionValue(argv, index, arg);
      index += 1;
    } else if (arg.startsWith('-')) {
      throw new UsageError(`未知参数：${arg}`);
    } else {
      assignPositional(arg);
    }
  }

  return { file, out, force, help };
}

function buildSummary(
  card: NormalizedCard,
  decoded: DecodedCard,
  source: string,
  outDir: string,
): string {
  const spec = readSpec(card.raw);
  const lines: string[] = [];
  lines.push('# 角色卡解包摘要');
  lines.push('');
  lines.push(`- 源文件：\`${path.basename(source)}\``);
  lines.push(`- 输出目录：\`${outDir}\``);
  lines.push(`- 命中 keyword：\`${decoded.keyword}\``);
  lines.push(`- 卡名：${card.name || '(空)'}`);
  lines.push(`- spec：${spec.spec ?? '(无)'} / ${spec.specVersion ?? '(无)'}`);
  lines.push(
    `- 开场白：${card.firstMessage.length > 0 ? 1 : 0} 条 first + ${card.alternateGreetings.length} 条 alternate`,
  );
  lines.push(
    `- 世界书：${card.worldbookName ?? '(未绑定)'}（${card.characterBook?.entries.length ?? 0} 条）`,
  );
  lines.push(
    `- 酒馆助手脚本：${card.helperScripts.length} 个（含内容 ${
      card.helperScripts.filter((script) => script.content.length > 0).length
    } 个）`,
  );
  lines.push(`- 正则脚本：${card.regexScripts.length} 个`);
  lines.push(`- 警告：${decoded.warnings.length > 0 ? decoded.warnings.join('；') : '无'}`);
  lines.push('');
  return lines.join('\n');
}

/** 解包角色卡到目录；返回产物与摘要信息（不打印、不退出进程，便于测试）。 */
export async function unpackCard(opts: UnpackOptions): Promise<UnpackResult> {
  const force = opts.force === true;
  const input = path.resolve(opts.input);
  const outDir =
    opts.outDir !== undefined
      ? path.resolve(opts.outDir)
      : path.join(path.dirname(input), `${path.basename(input, path.extname(input))}.unpacked`);

  const exists = await pathExists(outDir);
  if (exists && !force) {
    throw new Error(`输出目录已存在：${outDir}（如需覆盖请加 --force）`);
  }
  if (exists && force) {
    assertSafeForceTarget(outDir, input);
  }

  const loaded = await loadCard(input);
  const { decoded, normalized } = loaded;

  if (exists && force) {
    await rm(outDir, { recursive: true, force: true });
  }
  await mkdir(outDir, { recursive: true });

  const written: string[] = [];

  const cardJsonPath = path.join(outDir, 'card.json');
  await writeFile(cardJsonPath, `${JSON.stringify(decoded.raw, null, 2)}\n`, 'utf8');
  written.push(cardJsonPath);

  const spec = readSpec(decoded.raw);
  const meta = {
    sourceFile: path.basename(input),
    matchedKeyword: decoded.keyword,
    textChunks: loaded.chunkInfo,
    spec: spec.spec,
    specVersion: spec.specVersion,
    warnings: [...decoded.warnings],
  };
  const metaPath = path.join(outDir, 'meta.json');
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  written.push(metaPath);

  if (loaded.pngBuffer !== null) {
    const avatarPath = path.join(outDir, 'avatar.png');
    await copyFile(input, avatarPath);
    written.push(avatarPath);
  }

  const messagesDir = path.join(outDir, 'first_message');
  await mkdir(messagesDir, { recursive: true });
  const messages = [normalized.firstMessage, ...normalized.alternateGreetings];
  for (let index = 0; index < messages.length; index += 1) {
    const messagePath = path.join(messagesDir, `${index}.txt`);
    await writeFile(messagePath, messages[index] ?? '', 'utf8');
    written.push(messagePath);
  }

  if (normalized.characterBook !== null) {
    const worldbookDir = path.join(outDir, 'worldbook');
    await mkdir(worldbookDir, { recursive: true });
    const bookPath = path.join(worldbookDir, 'book.json');
    await writeFile(bookPath, `${JSON.stringify(normalized.characterBook.raw, null, 2)}\n`, 'utf8');
    written.push(bookPath);
  }

  const scriptsDir = path.join(outDir, 'scripts');
  const scriptsWithContent = normalized.helperScripts.filter((script) => script.content.length > 0);
  if (scriptsWithContent.length > 0) {
    await mkdir(scriptsDir, { recursive: true });
    for (let index = 0; index < scriptsWithContent.length; index += 1) {
      const script = scriptsWithContent[index];
      if (script === undefined) {
        continue;
      }
      const idPart = safeName(script.id ?? script.name ?? '', `script-${index}`);
      const scriptPath = path.join(scriptsDir, `${index}-${idPart}.js`);
      const body = `export const content = ${JSON.stringify(script.content)};\n`;
      await writeFile(scriptPath, body, 'utf8');
      written.push(scriptPath);
    }
  }

  const summaryPath = path.join(outDir, 'SUMMARY.md');
  await writeFile(summaryPath, buildSummary(normalized, decoded, input, outDir), 'utf8');
  written.push(summaryPath);

  return {
    outDir,
    artifacts: written,
    name: normalized.name,
    keyword: decoded.keyword,
    firstMessages: messages.length,
    worldbookEntries: normalized.characterBook?.entries.length ?? 0,
    helperScripts: scriptsWithContent.length,
    warnings: [...decoded.warnings],
  };
}

function reportError(error: unknown): void {
  if (error instanceof CardDecodeError) {
    console.error(`[card:unpack] 角色卡解码失败 (${error.code}): ${error.message}`);
  } else if (error instanceof Error) {
    console.error(`[card:unpack] ${error.message}`);
  } else {
    console.error(`[card:unpack] 未知错误: ${String(error)}`);
  }
  process.exitCode = 1;
}

async function main(): Promise<void> {
  let args: ParsedArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[card:unpack] ${error instanceof Error ? error.message : String(error)}`);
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
    const result = await unpackCard({
      input: args.file,
      outDir: args.out ?? undefined,
      force: args.force,
    });
    console.log(`[card:unpack] 卡名: ${result.name || '(空)'}`);
    console.log(`[card:unpack] keyword: ${result.keyword}`);
    console.log(
      `[card:unpack] 开场白: ${result.firstMessages} 条 | 世界书条目: ${result.worldbookEntries} | 脚本: ${result.helperScripts}`,
    );
    if (result.warnings.length > 0) {
      console.log(`[card:unpack] 警告: ${result.warnings.join('；')}`);
    }
    console.log(`[card:unpack] 产物 (${result.artifacts.length}):`);
    for (const artifact of result.artifacts) {
      console.log(`  - ${artifact}`);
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
