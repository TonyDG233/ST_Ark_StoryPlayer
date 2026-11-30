/**
 * Playground 实验导出文件（`reference/playground_exports/`）递归扫描、安全路径解析与多格式回放解包工具。
 * - 支持根目录及任意嵌套子目录（如 `ab_runs/`、`phase2_eval/` 等）下的 `.json` 导出文件；
 * - 兼容扁平 `ab_runs` 导出与 `{ meta, abMetrics?, latest: { playableScript, script, ... } }` 追踪包格式。
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_MAX_DEPTH = 6;

/**
 * 递归扫描 `exportsRoot` 下所有 `.json` 文件（含嵌套子目录），统一输出 POSIX 相对路径并按修改时间降序排列。
 */
export async function scanPlaygroundExportFiles(exportsRoot, options = {}) {
  const maxDepth =
    Number.isInteger(options.maxDepth) && options.maxDepth >= 0
      ? options.maxDepth
      : DEFAULT_MAX_DEPTH;
  const items = [];

  async function walk(dir, prefix, depth) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          await walk(full, rel, depth + 1);
        }
        continue;
      }

      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      try {
        const st = await stat(full);
        items.push({
          file: rel,
          sizeKB: Number((st.size / 1024).toFixed(1)),
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // 忽略单文件 stat 异常
      }
    }
  }

  await walk(exportsRoot, '', 0);
  items.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? -1 : 1));
  return items;
}

/**
 * 校验并解析 `exportsRoot` 内的相对 `.json` 路径（支持嵌套子目录，阻断路径穿越与绝对路径）。
 */
export function resolvePlaygroundExportPath(exportsRoot, relFile) {
  const trimmed = typeof relFile === 'string' ? relFile.trim() : '';
  if (trimmed.length === 0 || !trimmed.toLowerCase().endsWith('.json')) {
    return null;
  }
  if (trimmed.includes('\0') || path.isAbsolute(trimmed)) {
    return null;
  }
  const normalized = trimmed.replaceAll('\\', '/');
  if (normalized.startsWith('/')) {
    return null;
  }
  const resolvedRoot = path.resolve(exportsRoot);
  const full = path.resolve(resolvedRoot, normalized);
  const rel = path.relative(resolvedRoot, full);
  if (rel.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return full;
}

/**
 * 统一解包 Playground 实验回放 JSON：
 * - 扁平格式：`{ playableScript | script, jsonl, usage, ... }`
 * - 追踪包格式（`eval-floor.mjs` / `phase2_eval`）：`{ meta, abMetrics?, latest: { playableScript | script, ... } }`
 * - 包装格式：`{ result: { playableScript | script, ... } }`
 */
export function normalizePlaygroundReplayPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const hasPlayableOps = (obj) =>
    Boolean(
      obj &&
        typeof obj === 'object' &&
        (Array.isArray(obj.playableScript?.ops) || Array.isArray(obj.script?.ops)),
    );

  if (hasPlayableOps(raw)) {
    return raw;
  }

  if (hasPlayableOps(raw.latest)) {
    return {
      ...raw.latest,
      meta: raw.meta ?? raw.latest.meta ?? {},
      exportedAt: raw.meta?.exportedAt ?? raw.exportedAt ?? raw.latest.at,
      variant: raw.variant ?? raw.meta?.tag ?? raw.latest.pipelineMode ?? raw.latest.mode,
      abMetrics: raw.abMetrics ?? raw.latest.abMetrics ?? null,
      qualityMetrics: raw.qualityMetrics ?? raw.latest.qualityMetrics ?? null,
    };
  }

  if (hasPlayableOps(raw.result)) {
    return {
      ...raw.result,
      meta: raw.meta ?? raw.result.meta ?? {},
      exportedAt: raw.meta?.exportedAt ?? raw.exportedAt ?? raw.result.at,
      variant: raw.variant ?? raw.meta?.tag ?? raw.result.pipelineMode ?? raw.result.mode,
      abMetrics: raw.abMetrics ?? raw.result.abMetrics ?? null,
      qualityMetrics: raw.qualityMetrics ?? raw.result.qualityMetrics ?? null,
    };
  }

  return null;
}
