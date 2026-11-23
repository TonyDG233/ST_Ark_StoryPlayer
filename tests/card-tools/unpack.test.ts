import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectCard } from '../../scripts/card-tools/inspect-card';
import { unpackCard } from '../../scripts/card-tools/unpack-card';
import { buildBrokenPng, buildCardPng, buildPngWithTextChunks } from '../fixtures/build-png';
import { makeSyntheticCard } from '../fixtures/build-synthetic-card';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ark-card-test-'));
  tempDirs.push(dir);
  return dir;
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  const pending = tempDirs.splice(0, tempDirs.length);
  await Promise.all(pending.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('card-tools CLI 集成', () => {
  it('合成 PNG（chara + ccv3）解包产物完整且卡名正确', async () => {
    const dir = await makeTempDir();
    const json = JSON.stringify(makeSyntheticCard());
    const png = buildPngWithTextChunks([
      { keyword: 'chara', json },
      { keyword: 'ccv3', json },
    ]);
    const input = path.join(dir, 'card.png');
    await writeFile(input, png);
    const outDir = path.join(dir, 'out');

    const result = await unpackCard({ input, outDir, force: true });

    for (const relative of [
      'card.json',
      'meta.json',
      'avatar.png',
      'SUMMARY.md',
      'worldbook/book.json',
      'first_message/0.txt',
      'first_message/1.txt',
    ]) {
      expect(await exists(path.join(outDir, relative)), relative).toBe(true);
    }
    const scriptFiles = await readdir(path.join(outDir, 'scripts'));
    expect(scriptFiles).toHaveLength(2);

    const card = JSON.parse(await readFile(path.join(outDir, 'card.json'), 'utf8')) as {
      data: { name: string };
    };
    expect(card.data.name).toBe('合成干员');
    expect(result.keyword).toBe('ccv3');
    expect(result.name).toBe('合成干员');
    expect(result.worldbookEntries).toBe(2);
    expect(result.helperScripts).toBe(2);
  });

  it('--force 重跑会清除残留的旧 scripts/* 与 first_message/*', async () => {
    const dir = await makeTempDir();
    const input = path.join(dir, 'card.png');
    await writeFile(input, buildCardPng(JSON.stringify(makeSyntheticCard())));
    const outDir = path.join(dir, 'out');
    const staleScript = path.join(outDir, 'scripts', '99-STALE.js');
    const staleMessage = path.join(outDir, 'first_message', '99.txt');
    await mkdir(path.dirname(staleScript), { recursive: true });
    await mkdir(path.dirname(staleMessage), { recursive: true });
    await writeFile(staleScript, 'stale', 'utf8');
    await writeFile(staleMessage, 'stale', 'utf8');
    expect(await exists(staleScript)).toBe(true);

    await unpackCard({ input, outDir, force: true });

    expect(await exists(staleScript)).toBe(false);
    expect(await exists(staleMessage)).toBe(false);
  });

  it('0 字节 PNG 会以包含「PNG」的中文错误拒绝', async () => {
    const dir = await makeTempDir();
    const input = path.join(dir, 'empty.png');
    await writeFile(input, new Uint8Array(0));

    await expect(unpackCard({ input, outDir: path.join(dir, 'out') })).rejects.toThrow(/PNG/);
  });

  it('损坏 PNG（缺 IHDR）会以包含「PNG」的错误拒绝', async () => {
    const dir = await makeTempDir();
    const input = path.join(dir, 'broken.png');
    await writeFile(input, buildBrokenPng());

    await expect(unpackCard({ input, outDir: path.join(dir, 'out') })).rejects.toThrow(/PNG/);
  });

  it('inspectCard 只读且返回正确摘要', async () => {
    const dir = await makeTempDir();
    const input = path.join(dir, 'card.png');
    await writeFile(input, buildCardPng(JSON.stringify(makeSyntheticCard())));
    const before = await readdir(dir);

    const result = await inspectCard(input);

    const after = await readdir(dir);
    expect(after).toEqual(before);
    expect(result.name).toBe('合成干员');
    expect(result.worldbookEntries).toBe(2);
    expect(result.helperScripts).toBe(3);
    expect(result.helperScriptsWithContent).toBe(2);
  });

  it('--force 拒绝把输入文件所在目录当作输出目录（防误删原始卡）', async () => {
    const dir = await makeTempDir();
    const input = path.join(dir, 'card.png');
    await writeFile(input, buildCardPng(JSON.stringify(makeSyntheticCard())));

    await expect(unpackCard({ input, outDir: dir, force: true })).rejects.toThrow(
      /拒绝清空输出目录/,
    );
    expect(await exists(input)).toBe(true);
  });

  it('JSON 输入卡可直接解包且不产生 avatar.png', async () => {
    const dir = await makeTempDir();
    const input = path.join(dir, 'card.json');
    await writeFile(input, JSON.stringify(makeSyntheticCard()), 'utf8');
    const outDir = path.join(dir, 'out');

    const result = await unpackCard({ input, outDir, force: true });

    expect(result.keyword).toBe('json');
    expect(await exists(path.join(outDir, 'card.json'))).toBe(true);
    expect(await exists(path.join(outDir, 'avatar.png'))).toBe(false);
    const card = JSON.parse(await readFile(path.join(outDir, 'card.json'), 'utf8')) as {
      data: { name: string };
    };
    expect(card.data.name).toBe('合成干员');
  });
});
