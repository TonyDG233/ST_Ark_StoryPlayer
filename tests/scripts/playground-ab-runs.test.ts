import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizePlaygroundReplayPayload,
  resolvePlaygroundExportPath,
  scanPlaygroundExportFiles,
} from '../../scripts/playground/ab-runs-store.mjs';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Playground 实验导出目录嵌套扫描与回放解包', () => {
  it('递归扫描根目录及任意多层嵌套子目录的 .json，跳过隐藏目录与非 .json，并按 mtime 降序排列', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ark-pg-exports-'));
    tempDirs.push(root);

    await mkdir(path.join(root, 'ab_runs'), { recursive: true });
    await mkdir(path.join(root, 'phase2_eval', 'nested', 'deep'), { recursive: true });
    await mkdir(path.join(root, '.hidden'), { recursive: true });

    const fRoot = path.join(root, 'top.json');
    const fAb = path.join(root, 'ab_runs', 'legacy.json');
    const fPhase2 = path.join(root, 'phase2_eval', 'floor88_d0_2stage_s2low.json');
    const fDeep = path.join(root, 'phase2_eval', 'nested', 'deep', 'floor126.json');
    const fMd = path.join(root, 'phase2_eval', 'floor88_d0_2stage_s2low.md');
    const fHidden = path.join(root, '.hidden', 'ignored.json');

    await Promise.all([
      writeFile(fRoot, '{"a":1}', 'utf8'),
      writeFile(fAb, '{"a":2}', 'utf8'),
      writeFile(fPhase2, '{"a":3}', 'utf8'),
      writeFile(fDeep, '{"a":4}', 'utf8'),
      writeFile(fMd, '# markdown report', 'utf8'),
      writeFile(fHidden, '{"secret":true}', 'utf8'),
    ]);

    const baseSec = 1_700_000_000;
    await utimes(fRoot, baseSec + 10, baseSec + 10);
    await utimes(fAb, baseSec + 20, baseSec + 20);
    await utimes(fPhase2, baseSec + 40, baseSec + 40);
    await utimes(fDeep, baseSec + 30, baseSec + 30);

    const items = await scanPlaygroundExportFiles(root);
    expect(items.map((i) => i.file)).toEqual([
      'phase2_eval/floor88_d0_2stage_s2low.json',
      'phase2_eval/nested/deep/floor126.json',
      'ab_runs/legacy.json',
      'top.json',
    ]);
  });

  it('resolvePlaygroundExportPath 允许嵌套子目录并严格阻断路径穿越与非法后缀', () => {
    const root = path.resolve(os.tmpdir(), 'ark-pg-root');

    const okNested = resolvePlaygroundExportPath(root, 'phase2_eval/floor88_d0_2stage_s2low.json');
    expect(okNested).toBe(path.join(root, 'phase2_eval', 'floor88_d0_2stage_s2low.json'));

    const okDeep = resolvePlaygroundExportPath(root, 'phase2_eval/sub/run.json');
    expect(okDeep).toBe(path.join(root, 'phase2_eval', 'sub', 'run.json'));

    expect(resolvePlaygroundExportPath(root, '../escape.json')).toBeNull();
    expect(resolvePlaygroundExportPath(root, 'phase2_eval/../../escape.json')).toBeNull();
    expect(resolvePlaygroundExportPath(root, '/abs/path.json')).toBeNull();
    expect(resolvePlaygroundExportPath(root, 'phase2_eval/report.md')).toBeNull();
    expect(resolvePlaygroundExportPath(root, '')).toBeNull();
  });

  it('normalizePlaygroundReplayPayload 兼容扁平 ab_runs 与 { meta, abMetrics, latest } 追踪包格式', () => {
    const flat = {
      mode: 'tiered',
      variant: 'baseline',
      jsonl: '{"text":"a"}',
      playableScript: { ops: [{ op: 'text.narrate', text: 'a' }] },
    };
    const flatUnwrapped = normalizePlaygroundReplayPayload(flat);
    expect(flatUnwrapped?.playableScript?.ops).toHaveLength(1);
    expect(flatUnwrapped?.variant).toBe('baseline');

    const wrapped = {
      meta: { tag: 'd0_2stage_s2low', exportedAt: '2026-12-01T00:00:00Z' },
      abMetrics: { charRecall: 99.74, coveredLines: 285, proseLines: 285 },
      latest: {
        mode: 'd0',
        pipelineMode: 'two-stage',
        jsonl: '{"text":"b"}',
        script: { ops: [{ op: 'text.narrate', text: 'b' }] },
        usage: { promptTokens: 1000, cacheHitTokens: 700, completionTokens: 200 },
      },
    };
    const wrappedUnwrapped = normalizePlaygroundReplayPayload(wrapped);
    expect(wrappedUnwrapped?.script?.ops).toHaveLength(1);
    expect(wrappedUnwrapped?.variant).toBe('d0_2stage_s2low');
    expect(wrappedUnwrapped?.abMetrics?.charRecall).toBe(99.74);
    expect(wrappedUnwrapped?.exportedAt).toBe('2026-12-01T00:00:00Z');

    // 汇总表（不含 script.ops）返回 null
    expect(normalizePlaygroundReplayPayload({ baselines: {}, phase2_low: {} })).toBeNull();
  });
});
