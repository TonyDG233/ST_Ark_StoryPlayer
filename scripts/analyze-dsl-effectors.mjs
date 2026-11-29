#!/usr/bin/env node

/**
 * 官剧 AVG DSL 效果器语法统计与录屏选段分析器（阶段⑦ 前置筹备工具）：
 * - 纯只读扫描本地解包官剧 `.txt` 脚本中的 `[Command(...)]` 指令行，完全丢弃所有对话与旁白原文；
 * - 零硬编码本机绝对路径：支持 `--story-dir <dir>` 显式指定，缺省自动探测 `reference/` 下官剧目录；
 * - 输出 100% 脱敏结构化统计报告至 `reference/analysis/dsl_effector_stats.md`（gitignored）：
 *   1) 转场语法（Header/Background/Dialog/Blocker fadetime & Delay 停顿分布）
 *   2) 配乐语法（stopMusic fadetime、停曲→切曲间隔 vs 直接切曲）
 *   3) 视听协同 Top 30（±3 行内 SFX 前缀 × CameraShake / Blocker 闪屏 / CameraEffect / 角色位移抖动）
 *   4) 粒子与环境特效 Top 20（Effect / bgeffect / BackgroundTween / CameraEffect / Blocker / Predicate）
 *   5) Top 15 推荐录屏片段清单（活动代号 | 相对路径 | 行号区间 | 核心指令清单 | 推荐录制重点，零正文）
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_REL = path.join('reference', 'analysis', 'dsl_effector_stats.md');

const CANDIDATE_STORY_DIRS = [
  path.join('reference', 'game_assets', '1_stories'),
  path.join('reference', '1_stories'),
  path.join('reference', 'stories'),
];

function parseCliArgs(argv) {
  let storyDir = '';
  let outFile = path.join(rootDir, DEFAULT_OUT_REL);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--story-dir' && argv[i + 1]) {
      storyDir = path.resolve(rootDir, argv[i + 1]);
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      outFile = path.resolve(rootDir, argv[i + 1]);
      i += 1;
    }
  }
  return { storyDir, outFile };
}

function discoverStoryDir(explicitDir) {
  if (explicitDir && existsSync(explicitDir)) {
    return explicitDir;
  }
  for (const rel of CANDIDATE_STORY_DIRS) {
    const abs = path.join(rootDir, rel);
    if (existsSync(abs)) {
      return abs;
    }
  }
  return null;
}

async function collectStoryTxtFiles(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectStoryTxtFiles(full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.txt')) {
      out.push(full);
    }
  }
  return out;
}

/** 仅解析指令行 `[Command(k=v, ...)]` 或 `[Command]`；严格忽略一切剧情正文行。 */
function parseCommandLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) return null;

  const parenIdx = inner.indexOf('(');
  const nameRaw = parenIdx >= 0 ? inner.slice(0, parenIdx).trim() : inner.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(nameRaw)) {
    return null;
  }
  const name = nameRaw.toLowerCase();
  const params = {};

  if (parenIdx >= 0) {
    const closeIdx = inner.lastIndexOf(')');
    const paramStr = closeIdx > parenIdx ? inner.slice(parenIdx + 1, closeIdx) : '';
    const re = /([a-zA-Z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s)]+))/gu;
    let match = re.exec(paramStr);
    while (match !== null) {
      const k = match[1].toLowerCase();
      const v = match[2] ?? match[3] ?? match[4] ?? '';
      params[k] = v;
      match = re.exec(paramStr);
    }
  }

  return { name, params };
}

function toNum(raw) {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function bucketDuration(sec) {
  if (sec <= 0) return '0s (瞬切)';
  if (sec <= 0.3) return '(0, 0.3s]';
  if (sec <= 0.6) return '(0.3, 0.6s]';
  if (sec <= 1.0) return '(0.6, 1.0s]';
  if (sec <= 2.0) return '(1.0, 2.0s]';
  return '> 2.0s';
}

function inc(map, key, delta = 1) {
  map.set(key, (map.get(key) ?? 0) + delta);
}

function topN(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, limit);
}

function normalizeSfxPrefix(rawKey) {
  if (!rawKey) return null;
  const clean = rawKey.trim().replace(/^\$/u, '').toLowerCase();
  if (clean.length === 0) return null;
  const parts = clean.split('_').filter(Boolean);
  if (parts.length <= 2) return parts.join('_');
  return parts.slice(0, 3).join('_');
}

function classifyBlockerKind(params) {
  const a = toNum(params.a) ?? 0;
  const r = toNum(params.r) ?? 0;
  const g = toNum(params.g) ?? 0;
  const b = toNum(params.b) ?? 0;
  const fadetime = toNum(params.fadetime) ?? 0;
  if (a <= 0.01) return 'clear';
  if (r >= 0.85 && g >= 0.85 && b >= 0.85) {
    return fadetime <= 0.5 ? 'flash_white' : 'whiteout';
  }
  if (r >= 0.6 && g <= 0.3 && b <= 0.3) {
    return fadetime <= 0.5 ? 'flash_red' : 'red_tint';
  }
  if (r <= 0.15 && g <= 0.15 && b <= 0.15) {
    if (a >= 0.9) return fadetime <= 0.35 ? 'flash_black' : 'blackout';
    return 'curtain_dim';
  }
  return 'color_tint';
}

function deriveEventCode(relPath) {
  const norm = relPath.replace(/\\/gu, '/');
  const parts = norm.split('/');
  if (parts[0] === 'activities' && parts[1]) {
    return parts[1];
  }
  if (parts[0] === 'obt' && parts[1]) {
    const fileStem = path.basename(norm, '.txt');
    const chMatch = /^level_(main|st|spst)_(\d+)/iu.exec(fileStem);
    if (chMatch) {
      return `${parts[1]}/${chMatch[1]}_${chMatch[2]}`;
    }
    return `${parts[1]}/${fileStem}`;
  }
  return parts.slice(0, 2).join('/');
}

function describeWindowFocus(tagSet) {
  const hints = [];
  if (tagSet.has('camerashake') && tagSet.has('blocker:flash_white')) {
    hints.push('战斗斩击/闪白震屏节奏');
  } else if (tagSet.has('camerashake') && tagSet.has('blocker:flash_red')) {
    hints.push('受击红闪震屏反馈');
  } else if (tagSet.has('camerashake')) {
    hints.push('冲击震屏与音效同步');
  }
  if (tagSet.has('effect') || tagSet.has('bgeffect')) {
    hints.push('粒子/前景特效叠加表现');
  }
  if (tagSet.has('backgroundtween')) {
    hints.push('背景镜头推拉/平移运镜');
  }
  if (tagSet.has('cameraeffect')) {
    hints.push('镜头滤镜(灰度/暗角/色差)渐变');
  }
  if (tagSet.has('characteraction') || tagSet.has('charslot_action')) {
    hints.push('多角色立绘位移/受击/抖动调度');
  }
  if (tagSet.has('blocker:blackout') && tagSet.has('background')) {
    hints.push('黑幕转场+场景切换+配乐衔接');
  }
  if (tagSet.has('subtitle') || tagSet.has('sticker')) {
    hints.push('居中字幕/浮字与背景呼吸节奏');
  }
  return hints.length > 0 ? hints.slice(0, 3).join('；') : '复合演出特效节奏参考';
}

async function analyzeStories(storyDir) {
  const files = await collectStoryTxtFiles(storyDir);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const cmdCounts = new Map();

  // 1. Transition grammar
  const bgFadeTimes = [];
  const bgFadeBuckets = new Map();
  let bgTotal = 0;
  let bgWithDialogBefore = 0;
  let bgWithBlockerBefore = 0;
  let headerTotal = 0;
  const blockerFadeTimes = [];
  const blockerKinds = new Map();
  const blockerFadeBuckets = new Map();
  const delayDurations = [];
  const delayBuckets = new Map();
  const transitionPatterns = new Map();

  // 2. Music grammar
  let playMusicTotal = 0;
  let stopMusicTotal = 0;
  const stopMusicFadeTimes = [];
  const stopMusicFadeBuckets = new Map();
  let directCutMusicCount = 0;
  let stopThenPlayCount = 0;
  const stopToPlayLineGaps = [];
  const playMusicCrossfades = [];

  // 3. Audio-visual co-occurrence (±3 lines)
  const avCooccurrence = new Map();
  const shakeAmplitudes = [];
  const shakeDurations = [];

  // 4. Particle & environment effects
  const effectNames = new Map();
  const bgEffectNames = new Map();
  const cameraEffectNames = new Map();
  const bgTweenTypes = new Map();
  const predicateStats = { total: 0, multiRef: 0, reset: 0 };

  // 5. Candidate shortlist windows (pick best dense window per file, then diversify across events)
  const bestWindowPerEvent = new Map();

  for (const absPath of files) {
    const relPath = path.relative(storyDir, absPath).replace(/\\/gu, '/');
    const raw = await readFile(absPath, 'utf8');
    const lines = raw.split(/\r?\n/u);
    const parsedCmds = [];

    for (let i = 0; i < lines.length; i += 1) {
      const cmd = parseCommandLine(lines[i]);
      if (cmd === null) continue;
      parsedCmds.push({ lineNo: i + 1, ...cmd });
      inc(cmdCounts, cmd.name);
    }

    let lastStopMusicLine = -999;
    let hasActiveMusic = false;

    for (let idx = 0; idx < parsedCmds.length; idx += 1) {
      const item = parsedCmds[idx];
      const { name, params, lineNo } = item;

      if (name === 'header') {
        headerTotal += 1;
      } else if (name === 'background') {
        bgTotal += 1;
        const ft = toNum(params.fadetime) ?? 0;
        bgFadeTimes.push(ft);
        inc(bgFadeBuckets, bucketDuration(ft));

        const prev = parsedCmds[idx - 1];
        const prev2 = parsedCmds[idx - 2];
        const next = parsedCmds[idx + 1];
        const hasDialogNear =
          (prev && prev.name === 'dialog' && lineNo - prev.lineNo <= 5) ||
          (prev2 && prev2.name === 'dialog' && lineNo - prev2.lineNo <= 5);
        if (hasDialogNear) bgWithDialogBefore += 1;

        const hasBlockerBefore = prev && prev.name === 'blocker' && lineNo - prev.lineNo <= 5;
        if (hasBlockerBefore) bgWithBlockerBefore += 1;

        const seq = [
          hasBlockerBefore
            ? `Blocker(${classifyBlockerKind(prev.params)})`
            : (prev?.name ?? 'start'),
          'Background',
          next && next.lineNo - lineNo <= 5
            ? next.name === 'blocker'
              ? `Blocker(${classifyBlockerKind(next.params)})`
              : next.name
            : 'end',
        ].join(' → ');
        inc(transitionPatterns, seq);
      } else if (name === 'blocker') {
        const kind = classifyBlockerKind(params);
        inc(blockerKinds, kind);
        const ft = toNum(params.fadetime) ?? 0;
        blockerFadeTimes.push(ft);
        inc(blockerFadeBuckets, `${kind} | ${bucketDuration(ft)}`);
      } else if (name === 'delay') {
        const sec = toNum(params.time) ?? 0;
        if (sec > 0) {
          delayDurations.push(sec);
          inc(delayBuckets, bucketDuration(sec));
        }
      } else if (name === 'stopmusic') {
        stopMusicTotal += 1;
        const ft = toNum(params.fadetime) ?? 0;
        stopMusicFadeTimes.push(ft);
        inc(stopMusicFadeBuckets, bucketDuration(ft));
        lastStopMusicLine = lineNo;
        hasActiveMusic = false;
      } else if (name === 'playmusic') {
        playMusicTotal += 1;
        const cf = toNum(params.crossfade);
        if (cf !== null) playMusicCrossfades.push(cf);
        if (lastStopMusicLine > 0 && lineNo - lastStopMusicLine <= 20) {
          stopThenPlayCount += 1;
          stopToPlayLineGaps.push(lineNo - lastStopMusicLine);
        } else if (hasActiveMusic) {
          directCutMusicCount += 1;
        }
        hasActiveMusic = true;
      } else if (name === 'camerashake') {
        const amp = Math.max(toNum(params.xstrength) ?? 0, toNum(params.ystrength) ?? 0);
        const dur = toNum(params.duration) ?? 0;
        if (amp > 0) shakeAmplitudes.push(amp);
        if (dur > 0) shakeDurations.push(dur);
      } else if (name === 'effect') {
        const effName = (params.name ?? 'unknown').trim().toLowerCase();
        inc(effectNames, effName);
      } else if (name === 'bgeffect') {
        const effName = (params.name ?? 'none').trim().toLowerCase();
        inc(bgEffectNames, effName);
      } else if (name === 'cameraeffect') {
        const effName = (params.effect ?? 'unknown').trim().toLowerCase();
        const amt = params.amount !== undefined ? `amount=${params.amount}` : '';
        inc(cameraEffectNames, `${effName}${amt ? ` (${amt})` : ''}`);
      } else if (name === 'backgroundtween') {
        const hasScale = params.scalefrom !== undefined || params.scaleto !== undefined;
        const hasPanX = params.xfrom !== undefined || params.xto !== undefined;
        const hasPanY = params.yfrom !== undefined || params.yto !== undefined;
        const label =
          [hasScale ? 'zoom' : '', hasPanX ? 'panX' : '', hasPanY ? 'panY' : '']
            .filter(Boolean)
            .join('+') || 'other';
        inc(bgTweenTypes, label);
      } else if (name === 'predicate') {
        predicateStats.total += 1;
        const refs = (params.references ?? '').trim();
        if (refs.length === 0) {
          predicateStats.reset += 1;
        } else if (refs.includes(';')) {
          predicateStats.multiRef += 1;
        }
      }
    }

    // Audio-visual co-occurrence within ±3 lines
    const sfxEvents = parsedCmds.filter((c) => c.name === 'playsound' && c.params.key);
    const visualEvents = [];
    for (const c of parsedCmds) {
      if (c.name === 'camerashake') {
        visualEvents.push({ lineNo: c.lineNo, tag: 'CameraShake' });
      } else if (c.name === 'blocker') {
        const kind = classifyBlockerKind(c.params);
        if (kind === 'flash_white' || kind === 'flash_red' || kind === 'flash_black') {
          visualEvents.push({ lineNo: c.lineNo, tag: `Blocker(${kind})` });
        }
      } else if (c.name === 'cameraeffect') {
        visualEvents.push({
          lineNo: c.lineNo,
          tag: `CameraEffect(${(c.params.effect ?? 'fx').toLowerCase()})`,
        });
      } else if (c.name === 'characteraction' || (c.name === 'charslot' && c.params.action)) {
        const act = (c.params.type ?? c.params.action ?? 'move').toLowerCase();
        visualEvents.push({ lineNo: c.lineNo, tag: `CharAction(${act})` });
      } else if (c.name === 'effect') {
        const eff = (c.params.name ?? 'fx').toLowerCase();
        visualEvents.push({ lineNo: c.lineNo, tag: `Effect(${eff})` });
      }
    }

    for (const sfx of sfxEvents) {
      const prefix = normalizeSfxPrefix(sfx.params.key);
      if (!prefix) continue;
      const matchedVisuals = new Set();
      for (const vis of visualEvents) {
        if (Math.abs(vis.lineNo - sfx.lineNo) <= 3) {
          matchedVisuals.add(vis.tag);
        }
      }
      for (const visTag of matchedVisuals) {
        inc(avCooccurrence, `${prefix}  ×  ${visTag}`);
      }
    }

    // Sliding window (35 lines) to find highest effector-diversity scene for recording shortlist
    const interesting = parsedCmds.filter(
      (c) =>
        c.name === 'camerashake' ||
        c.name === 'cameraeffect' ||
        c.name === 'effect' ||
        c.name === 'bgeffect' ||
        c.name === 'backgroundtween' ||
        c.name === 'characteraction' ||
        c.name === 'subtitle' ||
        c.name === 'sticker' ||
        (c.name === 'charslot' && Boolean(c.params.action)) ||
        (c.name === 'blocker' && classifyBlockerKind(c.params) !== 'clear') ||
        c.name === 'background' ||
        c.name === 'playsound',
    );
    if (interesting.length >= 6) {
      let bestScore = 0;
      let bestCandidate = null;
      for (let i = 0; i < interesting.length; i += 1) {
        const startLine = interesting[i].lineNo;
        const endLimit = startLine + 35;
        const tags = new Set();
        const cmdList = new Set();
        let count = 0;
        let lastLine = startLine;
        for (let j = i; j < interesting.length && interesting[j].lineNo <= endLimit; j += 1) {
          const c = interesting[j];
          lastLine = c.lineNo;
          count += 1;
          if (c.name === 'blocker') {
            const k = classifyBlockerKind(c.params);
            tags.add(`blocker:${k}`);
            cmdList.add(`Blocker(${k})`);
          } else if (c.name === 'effect') {
            tags.add('effect');
            cmdList.add(`Effect(${c.params.name ?? 'fx'})`);
          } else if (c.name === 'bgeffect') {
            tags.add('bgeffect');
            cmdList.add(`bgeffect(${c.params.name ?? 'fx'})`);
          } else if (c.name === 'cameraeffect') {
            tags.add('cameraeffect');
            cmdList.add(`CameraEffect(${c.params.effect ?? 'fx'})`);
          } else if (c.name === 'charslot' && c.params.action) {
            tags.add('charslot_action');
            cmdList.add(`charslot(action=${c.params.action})`);
          } else if (c.name === 'playsound') {
            tags.add('playsound');
            cmdList.add('PlaySound');
          } else {
            tags.add(c.name);
            cmdList.add(c.name);
          }
        }
        // Favor high diversity of distinct visual effectors + rich density
        const diversityBonus = tags.size * 5;
        const specialBonus =
          (tags.has('effect') ? 4 : 0) +
          (tags.has('bgeffect') ? 4 : 0) +
          (tags.has('backgroundtween') ? 3 : 0) +
          (tags.has('cameraeffect') ? 4 : 0) +
          (tags.has('camerashake') ? 2 : 0) +
          (tags.has('characteraction') || tags.has('charslot_action') ? 3 : 0);
        const score = diversityBonus + specialBonus + Math.min(count, 20);
        if (score > bestScore && tags.size >= 4) {
          bestScore = score;
          bestCandidate = {
            eventCode: deriveEventCode(relPath),
            relPath,
            startLine: Math.max(1, startLine - 2),
            endLine: Math.min(lines.length, lastLine + 2),
            score,
            tags,
            cmdSummary: [...cmdList].slice(0, 8).join(', '),
            focus: describeWindowFocus(tags),
          };
        }
      }
      if (bestCandidate !== null) {
        const prev = bestWindowPerEvent.get(bestCandidate.eventCode);
        if (prev === undefined || bestCandidate.score > prev.score) {
          bestWindowPerEvent.set(bestCandidate.eventCode, bestCandidate);
        }
      }
    }
  }

  const shortlist = [...bestWindowPerEvent.values()]
    .sort((a, b) => b.score - a.score || (a.relPath < b.relPath ? -1 : 1))
    .slice(0, 15);

  return {
    fileCount: files.length,
    cmdCounts,
    transition: {
      headerTotal,
      bgTotal,
      bgWithDialogBefore,
      bgWithBlockerBefore,
      bgFadeMedian: median(bgFadeTimes),
      bgFadeP25: percentile(bgFadeTimes, 0.25),
      bgFadeP75: percentile(bgFadeTimes, 0.75),
      bgFadeBuckets: topN(bgFadeBuckets, 10),
      blockerTotal: blockerFadeTimes.length,
      blockerFadeMedian: median(blockerFadeTimes),
      blockerKinds: topN(blockerKinds, 10),
      blockerFadeBuckets: topN(blockerFadeBuckets, 15),
      delayCount: delayDurations.length,
      delayMedian: median(delayDurations),
      delayP75: percentile(delayDurations, 0.75),
      delayBuckets: topN(delayBuckets, 10),
      transitionPatterns: topN(transitionPatterns, 15),
    },
    music: {
      playMusicTotal,
      stopMusicTotal,
      stopMusicFadeMedian: median(stopMusicFadeTimes),
      stopMusicFadeP75: percentile(stopMusicFadeTimes, 0.75),
      stopMusicFadeBuckets: topN(stopMusicFadeBuckets, 10),
      stopThenPlayCount,
      directCutMusicCount,
      stopToPlayGapMedian: median(stopToPlayLineGaps),
      playMusicCrossfadeCount: playMusicCrossfades.length,
      playMusicCrossfadeMedian: median(playMusicCrossfades),
    },
    avTop30: topN(avCooccurrence, 30),
    shakeStats: {
      count: shakeAmplitudes.length,
      ampMedian: median(shakeAmplitudes),
      ampP75: percentile(shakeAmplitudes, 0.75),
      durMedian: median(shakeDurations),
      durP75: percentile(shakeDurations, 0.75),
    },
    particlesAndEnv: {
      effectsTop20: topN(effectNames, 20),
      bgEffectsTop20: topN(bgEffectNames, 20),
      cameraEffectsTop20: topN(cameraEffectNames, 20),
      bgTweenTop: topN(bgTweenTypes, 10),
      predicateStats,
    },
    shortlist,
  };
}

function renderMarkdownReport(stats, relStoryDir) {
  const lines = [
    '# 官剧 AVG DSL 效果器语法统计与阶段⑦录屏选段清单',
    '',
    '> **隐私与合规声明**：本报告由 `scripts/analyze-dsl-effectors.mjs` 纯只读扫描指令行生成，**严格零官方剧情正文、零本机绝对路径**，仅保留脱敏指令频次、参数分布与录屏选段索引。',
    '',
    `- **扫描目录（相对仓库根）**: \`${relStoryDir}\``,
    `- **扫描脚本总数**: ${stats.fileCount.toLocaleString('en-US')} 个 \`.txt\` 官剧脚本`,
    `- **唯一指令种类**: ${stats.cmdCounts.size} 种`,
    '',
    '## 一、转场语法统计（Transition Grammar）',
    '',
    `- \`[Header]\` 出现次数：${stats.transition.headerTotal.toLocaleString('en-US')}`,
    `- \`[Background]\` 出现次数：${stats.transition.bgTotal.toLocaleString('en-US')}（\`fadetime\` 中位数 **${stats.transition.bgFadeMedian.toFixed(2)}s**，P25=${stats.transition.bgFadeP25.toFixed(2)}s / P75=${stats.transition.bgFadeP75.toFixed(2)}s）`,
    `- \`[Background]\` 前 5 行内伴随 \`[Dialog]\` 清框：${stats.transition.bgWithDialogBefore.toLocaleString('en-US')} 次（${stats.transition.bgTotal > 0 ? ((stats.transition.bgWithDialogBefore / stats.transition.bgTotal) * 100).toFixed(1) : '0.0'}%）`,
    `- \`[Background]\` 前 5 行内伴随 \`[Blocker]\` 遮罩：${stats.transition.bgWithBlockerBefore.toLocaleString('en-US')} 次（${stats.transition.bgTotal > 0 ? ((stats.transition.bgWithBlockerBefore / stats.transition.bgTotal) * 100).toFixed(1) : '0.0'}%）`,
    `- \`[Blocker]\` 总次数：${stats.transition.blockerTotal.toLocaleString('en-US')}（\`fadetime\` 中位数 **${stats.transition.blockerFadeMedian.toFixed(2)}s**）`,
    `- \`[Delay]\` 有效停顿次数：${stats.transition.delayCount.toLocaleString('en-US')}（\`time\` 中位数 **${stats.transition.delayMedian.toFixed(2)}s**，P75=${stats.transition.delayP75.toFixed(2)}s）`,
    '',
    '### 1.1 `[Background]` fadetime 分桶',
    '| 时长区间 | 次数 |',
    '| --- | ---: |',
    ...stats.transition.bgFadeBuckets.map(([k, v]) => `| ${k} | ${v.toLocaleString('en-US')} |`),
    '',
    '### 1.2 `[Blocker]` 类型分布',
    '| Blocker 类型 | 次数 |',
    '| --- | ---: |',
    ...stats.transition.blockerKinds.map(([k, v]) => `| \`${k}\` | ${v.toLocaleString('en-US')} |`),
    '',
    '### 1.3 `[Delay]` 停顿时长分桶',
    '| 停顿区间 | 次数 |',
    '| --- | ---: |',
    ...stats.transition.delayBuckets.map(([k, v]) => `| ${k} | ${v.toLocaleString('en-US')} |`),
    '',
    '### 1.4 高频切场组合序列 Top 15',
    '| 指令衔接模式 | 次数 |',
    '| --- | ---: |',
    ...stats.transition.transitionPatterns.map(
      ([k, v]) => `| \`${k}\` | ${v.toLocaleString('en-US')} |`,
    ),
    '',
    '## 二、配乐语法统计（Music Grammar）',
    '',
    `- \`[playMusic]\` 总次数：${stats.music.playMusicTotal.toLocaleString('en-US')}（显式带 \`crossfade\` 参数：${stats.music.playMusicCrossfadeCount.toLocaleString('en-US')} 次，中位数 ${stats.music.playMusicCrossfadeMedian.toFixed(2)}s）`,
    `- \`[stopMusic]\` 总次数：${stats.music.stopMusicTotal.toLocaleString('en-US')}（\`fadetime\` 中位数 **${stats.music.stopMusicFadeMedian.toFixed(2)}s**，P75=${stats.music.stopMusicFadeP75.toFixed(2)}s）`,
    `- **先停曲再起新曲**（\`[stopMusic]\` 后 20 行内接 \`[playMusic]\`）：${stats.music.stopThenPlayCount.toLocaleString('en-US')} 次（行距中位数 ${stats.music.stopToPlayGapMedian.toFixed(1)} 行）`,
    `- **直接无缝切曲**（上一曲未停直接 \`[playMusic]\`）：${stats.music.directCutMusicCount.toLocaleString('en-US')} 次`,
    '',
    '### 2.1 `[stopMusic]` fadetime 分桶',
    '| 淡出区间 | 次数 |',
    '| --- | ---: |',
    ...stats.music.stopMusicFadeBuckets.map(([k, v]) => `| ${k} | ${v.toLocaleString('en-US')} |`),
    '',
    '## 三、视听协同 Top 30（±3 行 SFX 前缀 × 视觉效果器）',
    '',
    `- \`[CameraShake]\` 统计：样本 ${stats.shakeStats.count.toLocaleString('en-US')} 条，振幅中位数 **${stats.shakeStats.ampMedian.toFixed(1)}**（P75=${stats.shakeStats.ampP75.toFixed(1)}），时长中位数 **${stats.shakeStats.durMedian.toFixed(2)}s**（P75=${stats.shakeStats.durP75.toFixed(2)}s）`,
    '',
    '| 排名 | SFX 前缀 × 视觉效果器 | 共现次数 |',
    '| ---: | --- | ---: |',
    ...stats.avTop30.map(
      ([pair, count], idx) => `| ${idx + 1} | \`${pair}\` | ${count.toLocaleString('en-US')} |`,
    ),
    '',
    '## 四、粒子与环境特效 Top 20（Particle & Environment Effects）',
    '',
    `- \`[Predicate]\` 分支指令：总计 ${stats.particlesAndEnv.predicateStats.total.toLocaleString('en-US')} 次（多分支合并 ${stats.particlesAndEnv.predicateStats.multiRef.toLocaleString('en-US')} 次 / 归零收束 ${stats.particlesAndEnv.predicateStats.reset.toLocaleString('en-US')} 次）`,
    '',
    '### 4.1 `[Effect]` 高频特效 Top 20',
    '| 排名 | Effect 名称 | 次数 |',
    '| ---: | --- | ---: |',
    ...stats.particlesAndEnv.effectsTop20.map(
      ([k, v], idx) => `| ${idx + 1} | \`${k}\` | ${v.toLocaleString('en-US')} |`,
    ),
    '',
    '### 4.2 `[bgeffect]` 持续环境粒子 Top 20',
    '| 排名 | bgeffect 名称 | 次数 |',
    '| ---: | --- | ---: |',
    ...(stats.particlesAndEnv.bgEffectsTop20.length > 0
      ? stats.particlesAndEnv.bgEffectsTop20.map(
          ([k, v], idx) => `| ${idx + 1} | \`${k}\` | ${v.toLocaleString('en-US')} |`,
        )
      : ['| - | （官剧主要通过 `[Effect]` 表达环境粒子） | 0 |']),
    '',
    '### 4.3 `[CameraEffect]` 滤镜特效 Top 20',
    '| 排名 | CameraEffect | 次数 |',
    '| ---: | --- | ---: |',
    ...stats.particlesAndEnv.cameraEffectsTop20.map(
      ([k, v], idx) => `| ${idx + 1} | \`${k}\` | ${v.toLocaleString('en-US')} |`,
    ),
    '',
    '### 4.4 `[BackgroundTween]` 运镜类型分布',
    '| 运镜组合 | 次数 |',
    '| --- | ---: |',
    ...stats.particlesAndEnv.bgTweenTop.map(
      ([k, v]) => `| \`${k}\` | ${v.toLocaleString('en-US')} |`,
    ),
    '',
    '## 五、Top 15 推荐录屏片段清单（供人工录制官方客户端参考素材 · 零剧情正文）',
    '',
    '| 排名 | 关卡/活动代号 | 脚本相对路径 | 行号区间 | 核心特效指令清单 | 推荐录制重点 |',
    '| ---: | --- | --- | --- | --- | --- |',
    ...stats.shortlist.map(
      (item, idx) =>
        `| ${idx + 1} | \`${item.eventCode}\` | \`${item.relPath}\` | L${item.startLine}–L${item.endLine} | \`${item.cmdSummary}\` | ${item.focus} |`,
    ),
    '',
  ];
  return `${lines.join('\n')}\n`;
}

async function main() {
  const { storyDir: explicitDir, outFile } = parseCliArgs(process.argv.slice(2));
  const storyDir = discoverStoryDir(explicitDir);
  if (storyDir === null) {
    console.warn(
      '[analyze-dsl-effectors] 未在 reference/ 下发现本地官剧目录（可传入 --story-dir <dir> 指定），跳过统计扫描。',
    );
    return;
  }
  const st = await stat(storyDir);
  if (!st.isDirectory()) {
    throw new Error(`--story-dir 不是目录：${storyDir}`);
  }

  const startedAt = Date.now();
  const relStoryDir = path.relative(rootDir, storyDir).replace(/\\/gu, '/');
  const stats = await analyzeStories(storyDir);
  const report = renderMarkdownReport(stats, relStoryDir);
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, report, 'utf8');
  const relOut = path.relative(rootDir, outFile).replace(/\\/gu, '/');
  console.log(
    `[analyze-dsl-effectors] ok -> ${relOut} (files=${stats.fileCount}, cmds=${stats.cmdCounts.size}, avTop=${stats.avTop30.length}, shortlist=${stats.shortlist.length}, ms=${Date.now() - startedAt})`,
  );
}

main().catch((err) => {
  console.error(
    `[analyze-dsl-effectors] error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exitCode = 1;
});
