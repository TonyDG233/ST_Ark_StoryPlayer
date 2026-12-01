#!/usr/bin/env node
/**
 * 阶段 3-B 统一 IR 效果器量化对比评测脚本：
 * - 统一以「转译成 StageOp[] IR 后实际调用的效果器」为准，拉平官剧 DSL（compileFromDsl）、
 *   历史旧版导出（.json）与新版 AI 导演产出（.json），消除旧/新协议写法差异带来的统计偏差；
 * - 自动从本地 `reference/game_assets/1_stories/` 抽取同拍数区间（±25%）的官剧脚本计算 P25/P50/P75 基线；
 * - 严禁输出任何官方剧情原文、角色卡设定原文、API Key 或本机绝对路径。
 */

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function loadCore() {
  const esmPath = path.join(ROOT_DIR, 'dist', 'tavernhelper', 'index.js');
  return import(pathToFileURL(esmPath).href);
}

/** 判定单个 StageOp 是否属于有效的视觉/听觉演出效果器（不含纯文本与纯焦点切换）。 */
function classifyEffectorOp(op) {
  switch (op.op) {
    case 'stage.background':
    case 'stage.largeBg':
      return 'bg';
    case 'stage.backgroundTween':
    case 'stage.largeBgTween':
    case 'camera.shake':
    case 'camera.zoom':
    case 'camera.effect':
    case 'camera.focusout':
      return 'camera';
    case 'actor.enter':
      return 'actorEnter';
    case 'actor.exit':
      return 'actorExit';
    case 'actor.pose':
      return 'actorPose';
    case 'actor.action':
      return 'actorAction';
    case 'actor.focus':
      return 'focus';
    case 'audio.bgm':
    case 'audio.stopBgm':
    case 'audio.bgmVolume':
      return 'bgm';
    case 'audio.sfx':
    case 'audio.stopSfx':
    case 'audio.sfxVolume':
      return 'sfx';
    case 'screen.fade':
    case 'screen.flash':
    case 'screen.blocker':
    case 'screen.curtain':
      return 'screen';
    case 'stage.effect':
    case 'stage.bgEffect':
    case 'stage.cutin':
    case 'stage.interlude':
    case 'stage.image':
    case 'stage.imageTween':
    case 'stage.imageRotate':
    case 'stage.cgItem':
    case 'stage.itemShow':
    case 'stage.itemHide':
      return 'fx';
    case 'ui.location':
    case 'text.subtitle':
    case 'text.sticker':
    case 'text.anim':
      return 'overlayText';
    default:
      return null;
  }
}

/** 对任意 StageOp[]（官剧 DSL 或 AI JSONL 转译结果）计算统一 IR 效果器指标。 */
export function computeUnifiedIrMetrics(ops) {
  const counts = {
    totalOps: ops.length,
    beats: 0,
    sayBeats: 0,
    narrateBeats: 0,
    bg: 0,
    actorEnter: 0,
    actorExit: 0,
    actorPose: 0,
    actorAction: 0,
    focus: 0,
    bgm: 0,
    sfx: 0,
    camera: 0,
    screen: 0,
    fx: 0,
    overlayText: 0,
    decision: 0,
  };

  const uniqueBgs = new Set();
  const uniqueActors = new Set();
  const uniqueBgms = new Set();
  const uniqueSfx = new Set();
  const slotState = new Map();

  let totalTextChars = 0;
  let unclosedItalicBeats = 0;
  let activeBeats = 0;
  let pendingBeatActivity = false;
  let currentFrozenStreak = 0;
  let maxFrozenStreak = 0;

  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    if (op.op === 'text.say' || op.op === 'text.narrate') {
      counts.beats += 1;
      if (op.op === 'text.say') counts.sayBeats += 1;
      else counts.narrateBeats += 1;
      const txt = typeof op.text === 'string' ? op.text : '';
      totalTextChars += txt.length;
      if (hasOddSingleAsterisk(txt)) unclosedItalicBeats += 1;
      if (pendingBeatActivity) {
        activeBeats += 1;
        currentFrozenStreak = 0;
      } else {
        currentFrozenStreak += 1;
        if (currentFrozenStreak > maxFrozenStreak) maxFrozenStreak = currentFrozenStreak;
      }
      pendingBeatActivity = false;
      continue;
    }
    if (op.op === 'flow.decision') {
      counts.decision += 1;
      pendingBeatActivity = true;
      continue;
    }

    // 统一官剧 DSL 与 AI JSONL 的换表情/位移动作口径：
    // 官剧 `[charslot]` 同槽换差分会发射 `actor.enter`（同立绘不同 expr），带 `fromX/fromY` 则是位移滑入/走位
    if (op.op === 'actor.enter') {
      const slot = op.slot;
      const prev = slotState.get(slot);
      const pid = typeof op.portraitId === 'string' ? op.portraitId : '';
      const baseId = pid.replace(/[#$].*$/u, '');
      const expr = typeof op.expr === 'string' && op.expr.length > 0 ? op.expr : pid;
      const isSameActorExprSwap =
        prev !== undefined && prev.baseId === baseId && baseId.length > 0 && expr !== prev.expr;
      const hasMotion =
        typeof op.fromX === 'number' ||
        typeof op.fromY === 'number' ||
        (prev !== undefined &&
          prev.baseId === baseId &&
          ((typeof op.x === 'number' && op.x !== prev.x) ||
            (typeof op.y === 'number' && op.y !== prev.y)));
      if (isSameActorExprSwap) {
        counts.actorPose += 1;
      } else {
        counts.actorEnter += 1;
      }
      if (hasMotion) {
        counts.actorAction += 1;
      }
      pendingBeatActivity = true;
      if (baseId.length > 0) uniqueActors.add(baseId);
      slotState.set(slot, {
        baseId,
        expr,
        x: typeof op.x === 'number' ? op.x : 0,
        y: typeof op.y === 'number' ? op.y : 0,
      });
      continue;
    }
    if (op.op === 'actor.exit') {
      slotState.delete(op.slot);
    } else if (op.op === 'actor.pose') {
      const prev = slotState.get(op.slot);
      if (prev) {
        prev.expr = typeof op.expr === 'string' ? op.expr : prev.expr;
      }
    }

    const cat = classifyEffectorOp(op);
    if (cat !== null) {
      counts[cat] += 1;
      if (cat !== 'focus') {
        pendingBeatActivity = true;
      }
    }

    if (op.op === 'stage.background' && typeof op.id === 'string' && op.id.length > 0) {
      uniqueBgs.add(op.id);
    } else if (op.op === 'audio.bgm' && typeof op.key === 'string' && op.key.length > 0) {
      uniqueBgms.add(op.key);
    } else if (op.op === 'audio.sfx' && typeof op.key === 'string' && op.key.length > 0) {
      uniqueSfx.add(op.key);
    }
  }

  const totalEffectorOps =
    counts.bg +
    counts.actorEnter +
    counts.actorExit +
    counts.actorPose +
    counts.actorAction +
    counts.bgm +
    counts.sfx +
    counts.camera +
    counts.screen +
    counts.fx +
    counts.overlayText;

  const per100 = (n) => (counts.beats > 0 ? Number(((n / counts.beats) * 100).toFixed(1)) : 0);

  return {
    ...counts,
    uniqueBgs: uniqueBgs.size,
    uniqueActors: uniqueActors.size,
    uniqueBgms: uniqueBgms.size,
    uniqueSfx: uniqueSfx.size,
    totalTextChars,
    avgBeatChars: counts.beats > 0 ? Number((totalTextChars / counts.beats).toFixed(1)) : 0,
    unclosedItalicBeats,
    activeBeats,
    activeBeatPct: counts.beats > 0 ? Number(((activeBeats / counts.beats) * 100).toFixed(1)) : 0,
    maxFrozenStreak,
    totalEffectorOps,
    effectorPer100: per100(totalEffectorOps),
    bgPer100: per100(counts.bg),
    posePer100: per100(counts.actorPose),
    actorActionPer100: per100(counts.actorAction),
    actorEnterPer100: per100(counts.actorEnter),
    bgmPer100: per100(counts.bgm),
    sfxPer100: per100(counts.sfx),
    cameraPer100: per100(counts.camera),
    screenPer100: per100(counts.screen),
    fxPer100: per100(counts.fx),
    overlayTextPer100: per100(counts.overlayText),
  };
}

function hasOddSingleAsterisk(text) {
  if (!text.includes('*')) return false;
  let single = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] !== '*') continue;
    let run = 1;
    while (i + run < text.length && text[i + run] === '*') run += 1;
    if (run % 2 === 1) single += 1;
    i += run - 1;
  }
  return single % 2 === 1;
}

/** 计算与原文纯正文的字符召回率与 4-gram 召回率（只对比汉字与字母数字，忽略标点/引号/格式差异）。 */
export function computeProseFidelity(sourceProse, ops) {
  const norm = (s) => String(s || '').replace(/[^\p{L}\p{N}]+/gu, '');
  const src = norm(sourceProse);
  const out = norm(
    ops
      .filter(
        (op) =>
          op &&
          (op.op === 'text.say' ||
            op.op === 'text.narrate' ||
            op.op === 'text.sticker' ||
            op.op === 'text.subtitle'),
      )
      .map((op) => op.text ?? '')
      .join(''),
  );
  if (src.length === 0) return { charRatio: 1, fourGramRecall: 1 };
  const charRatio = Number((out.length / src.length).toFixed(4));
  if (src.length < 4) return { charRatio, fourGramRecall: out.includes(src) ? 1 : 0 };
  const outGrams = new Set();
  for (let i = 0; i <= out.length - 4; i += 1) {
    outGrams.add(out.slice(i, i + 4));
  }
  let hit = 0;
  const total = src.length - 3;
  for (let i = 0; i < total; i += 1) {
    if (outGrams.has(src.slice(i, i + 4))) hit += 1;
  }
  return { charRatio, fourGramRecall: Number((hit / total).toFixed(4)) };
}

/** 按 DeepSeek V3/Flash 标准公开单价估算人民币费用（缓存命中 0.2元/M，未命中 2元/M，输出 3元/M）。 */
export function estimateDeepSeekCostCny(usage) {
  if (!usage) return 0;
  const hit = Number(usage.cacheHitTokens ?? 0);
  const miss = Number(usage.cacheMissTokens ?? Math.max(0, (usage.promptTokens ?? 0) - hit));
  const out = Number(usage.completionTokens ?? 0);
  const cny = (hit / 1e6) * 0.2 + (miss / 1e6) * 2.0 + (out / 1e6) * 3.0;
  return Number(cny.toFixed(4));
}

async function walkStoryFiles(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      await walkStoryFiles(p, out);
    } else if (ent.name.endsWith('.txt')) {
      out.push(p);
    }
  }
  return out;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/** 扫描本地官方剧情库，计算与 targetBeats 同长度区间（±25%）的官剧统一 IR 指标分位数。 */
export async function computeOfficialCohortBaseline(core, targetBeats, maxSampleFiles = 600) {
  const storyRoot = path.join(ROOT_DIR, 'reference', 'game_assets', '1_stories', 'obt');
  const allFiles = await walkStoryFiles(storyRoot);
  if (allFiles.length === 0) return null;

  // 均匀抽样覆盖主线/活动/支线，避免单章节偏置
  const step = Math.max(1, Math.floor(allFiles.length / maxSampleFiles));
  const sampled = [];
  for (let i = 0; i < allFiles.length && sampled.length < maxSampleFiles; i += step) {
    sampled.push(allFiles[i]);
  }

  const minBeats = Math.max(20, Math.floor(targetBeats * 0.75));
  const maxBeats = Math.ceil(targetBeats * 1.25);
  const matched = [];

  for (const filePath of sampled) {
    try {
      const raw = await readFile(filePath, 'utf8');
      const compiled = core.compileFromDsl(raw);
      const ops = compiled?.script?.ops ?? compiled?.ops ?? [];
      const m = computeUnifiedIrMetrics(ops);
      if (m.beats >= minBeats && m.beats <= maxBeats) {
        matched.push(m);
      }
    } catch {
      // 忽略异常桩文件
    }
  }

  if (matched.length === 0) return null;

  const keys = [
    'beats',
    'avgBeatChars',
    'activeBeatPct',
    'maxFrozenStreak',
    'effectorPer100',
    'bgPer100',
    'uniqueBgs',
    'actorEnterPer100',
    'posePer100',
    'actorActionPer100',
    'bgmPer100',
    'sfxPer100',
    'cameraPer100',
    'screenPer100',
    'fxPer100',
    'overlayTextPer100',
  ];
  const median = {};
  const p25 = {};
  const p75 = {};
  for (const k of keys) {
    const vals = matched.map((m) => m[k]).sort((a, b) => a - b);
    p25[k] = percentile(vals, 0.25);
    median[k] = percentile(vals, 0.5);
    p75[k] = percentile(vals, 0.75);
  }
  return {
    cohortCount: matched.length,
    beatRange: [minBeats, maxBeats],
    p25,
    median,
    p75,
  };
}

/** 读取任意 Playground 导出的运行包（.json），提取统一 IR 指标与性能/费用统计。 */
export async function analyzeExportFile(filePath, sourceProse = '') {
  const raw = JSON.parse(await readFile(filePath, 'utf8'));
  const latest = raw.latest ?? raw;
  const ops = latest?.script?.ops ?? latest?.playableScript?.ops ?? [];
  const ir = computeUnifiedIrMetrics(ops);
  const fidelity = sourceProse ? computeProseFidelity(sourceProse, ops) : null;
  const usage = latest?.usage ?? {};
  const batches = Array.isArray(latest?.stage2Batches) ? latest.stage2Batches : [];
  const stage1Ms = Number(latest?.stage1Stats?.durationMs ?? 0);
  const firstBatchMs =
    batches.length > 0
      ? stage1Ms + Number(batches[0]?.durationMs ?? 0)
      : Number(latest?.latencyMs ?? 0);

  return {
    file: path.basename(filePath),
    mode: latest?.mode ?? raw?.meta?.mode ?? '?',
    pipeline: latest?.pipelineMode ?? (batches.length > 0 ? 'two-stage' : 'single'),
    model: latest?.model ?? raw?.meta?.model ?? '?',
    reasoningEffort: latest?.reasoningEffort ?? latest?.stage2ReasoningEffort ?? '',
    batches: batches.length,
    turns: Number(latest?.modelTurns ?? 0),
    tools: Number(latest?.toolCallCount ?? 0),
    zeroHits: Number(latest?.zeroHitToolCalls ?? 0),
    repaired: Boolean(latest?.repaired),
    lintRevisions: Number(latest?.lintRevisions ?? 0),
    truncated: Boolean(latest?.truncated),
    partial: Boolean(latest?.partial),
    latencySec: Number((Number(latest?.latencyMs ?? 0) / 1000).toFixed(1)),
    ttftSec: Number((firstBatchMs / 1000).toFixed(1)),
    promptTokens: Number(usage.promptTokens ?? 0),
    cacheHitRate: Number(usage.cacheHitRate ?? 0),
    completionTokens: Number(usage.completionTokens ?? 0),
    reasoningTokens: Number(usage.reasoningTokens ?? 0),
    estCostCny: estimateDeepSeekCostCny(usage),
    lineCoveragePct: latest?.lineCoverage
      ? Number((latest.lineCoverage.ratio * 100).toFixed(1))
      : null,
    rejected: Number(latest?.stats?.rejected ?? 0),
    warnings: Array.isArray(latest?.warnings) ? latest.warnings.length : 0,
    structuralErrors: Array.isArray(latest?.structuralErrors) ? latest.structuralErrors.length : 0,
    lintWarnings: Array.isArray(latest?.lintIssues)
      ? latest.lintIssues.filter((i) => i.severity === 'warning').length
      : null,
    fidelity,
    ir,
  };
}

export function formatMarkdownComparisonTable(title, rows, official) {
  const lines = [
    `## ${title}`,
    '',
    '| 组别 | 管线/批数 | 耗时/首屏 | 总Prompt(KV%) | 输出(思考) | 估费¥ | 行覆盖 / 4-gram | 拍数(均字) | 活跃拍% | 最长僵死 | 总效果器/百拍 | 背景(唯一) | 换姿/百拍 | 人物动作/百拍 | SFX/百拍 | 镜头+幕+特效/百拍 | 告警/拒/孤星 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  if (official) {
    const m = official.median;
    const camFx = Number((m.cameraPer100 + m.screenPer100 + m.fxPer100).toFixed(1));
    lines.push(
      `| **官剧中位数** (n=${official.cohortCount}, ${official.beatRange[0]}..${official.beatRange[1]}拍) | DSL | - | - | - | - | - | ${m.beats} (${m.avgBeatChars}) | **${m.activeBeatPct}%** | ${m.maxFrozenStreak} | **${m.effectorPer100}** | ${m.bgPer100}/100 (${m.uniqueBgs}) | **${m.posePer100}** | **${m.actorActionPer100}** | **${m.sfxPer100}** | **${camFx}** | 0 / 0 / 0 |`,
    );
  }

  for (const r of rows) {
    const ir = r.ir;
    const camFx = Number((ir.cameraPer100 + ir.screenPer100 + ir.fxPer100).toFixed(1));
    const covStr = `${r.lineCoveragePct ?? '-'}% / ${r.fidelity ? `${(r.fidelity.fourGramRecall * 100).toFixed(1)}%` : '-'}`;
    const pipeStr = r.pipeline === 'two-stage' ? `2-stage(${r.batches}批)` : 'single(1批)';
    lines.push(
      `| ${r.label} | ${pipeStr} | ${r.latencySec}s / ${r.ttftSec}s | ${Math.round(r.promptTokens / 1000)}K (${r.cacheHitRate}%) | ${Math.round(r.completionTokens / 1000)}K (${Math.round(r.reasoningTokens / 1000)}K) | ¥${r.estCostCny.toFixed(3)} | ${covStr} | ${ir.beats} (${ir.avgBeatChars}) | **${ir.activeBeatPct}%** | ${ir.maxFrozenStreak} | **${ir.effectorPer100}** | ${ir.bgPer100}/100 (${ir.uniqueBgs}) | **${ir.posePer100}** | **${ir.actorActionPer100}** | **${ir.sfxPer100}** | **${camFx}** | ${r.warnings}/${r.rejected}/${ir.unclosedItalicBeats} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  let outPath = '';
  let proseFile = '';
  let floorNum = null;
  const inputs = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out') {
      outPath = args[++i];
    } else if (args[i] === '--chat') {
      proseFile = args[++i];
    } else if (args[i] === '--floor') {
      floorNum = Number.parseInt(args[++i], 10);
    } else if (args[i] === '--item') {
      const spec = args[++i];
      const eq = spec.indexOf('=');
      inputs.push({ label: spec.slice(0, eq), file: spec.slice(eq + 1) });
    }
  }
  if (inputs.length === 0) {
    console.log(
      '用法: node scripts/playground/benchmark-ir-metrics.mjs [--chat <jsonl> --floor <N>] --item "标签=路径.json" ... [--out report.md]',
    );
    return;
  }

  const core = await loadCore();
  let sourceProse = '';
  if (proseFile && Number.isInteger(floorNum)) {
    const rawLines = (await readFile(path.resolve(ROOT_DIR, proseFile), 'utf8'))
      .split(/\r?\n/u)
      .filter(Boolean);
    const msg = JSON.parse(rawLines[floorNum + 1] ?? '{}');
    const pretag = core.pretagFloorMessage(String(msg.mes ?? ''), msg.variables);
    sourceProse = pretag.lines.map((l) => l.text).join('\n');
  }

  const rows = [];
  for (const item of inputs) {
    const res = await analyzeExportFile(path.resolve(ROOT_DIR, item.file), sourceProse);
    rows.push({ label: item.label, ...res });
  }

  const avgBeats = Math.round(rows.reduce((s, r) => s + r.ir.beats, 0) / rows.length);
  const official = await computeOfficialCohortBaseline(core, avgBeats);
  const md = formatMarkdownComparisonTable(
    `统一 IR 效果器对比报告${floorNum !== null ? `（Floor #${floorNum}）` : ''}`,
    rows,
    official,
  );
  console.log(md);
  if (outPath) {
    await writeFile(path.resolve(ROOT_DIR, outPath), md, 'utf8');
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
