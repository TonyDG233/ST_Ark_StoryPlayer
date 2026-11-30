#!/usr/bin/env node

/**
 * 官剧 AVG DSL 立绘站位、人数过渡、位移碰撞与焦点语法只读统计分析器（Batch 1 预研工具）：
 * - 纯只读扫描本地解包官剧 `.txt` 脚本中的 `[Command(...)]` 指令行，完全丢弃所有对话与旁白正文；
 * - 零硬编码本机绝对路径：支持 `--story-dir <dir>` 显式指定，缺省自动探测 `reference/` 下官剧目录；
 * - 输出 100% 脱敏结构化统计报告至 `reference/analysis/dsl_positioning_stats.md`（gitignored）：
 *   1) `[Character]` vs `[charslot]` 占比与参数分布（slot 频次、双人/三人槽位组合）；
 *   2) 1→2、2→1、2→3 人数变化过渡手法（原地新增 vs 换槽重排 vs posfrom/posto 平移）Top 15 组合；
 *   3) 角色动作与碰撞手法（action 类型、posfrom/posto 坐标中位数与区间、双人冲撞/击退组合）；
 *   4) `focus` 分布（l/m/r/all/n/none）与无立绘发言人/画外音时的实际 focus 用法；
 *   5) Top 8 最具代表性的站位/碰撞片段索引（相对路径、官剧中文关卡名、行号区间与百分比，零正文）。
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_REL = path.join('reference', 'analysis', 'dsl_positioning_stats.md');

const CANDIDATE_STORY_DIRS = [
  path.join('reference', 'game_assets', '1_stories'),
  path.join('reference', '1_stories'),
  path.join('reference', 'stories'),
];

const CANDIDATE_META_DIRS = [
  path.join('reference', 'game_assets'),
  path.join('reference', 'game_assets', '2_mappings'),
  path.join('reference', 'game_assets', '3_ui_and_specs'),
  path.join('reference', 'game_assets', 'excel'),
];

const VERIFIED_ACTIVITY_TITLES = {
  act18mini: { name: '日暮寻路', prefix: '故事集' },
  act29side: { name: '崔林特尔梅之金', prefix: 'ZT' },
  act35side: { name: '太阳甩在身后', prefix: 'AS' },
  act38side: { name: '揭幕者们', prefix: 'PV' },
  act40side: { name: '相见欢', prefix: 'HS' },
  act43side: { name: '红丝绒', prefix: 'AD' },
  act49side: { name: '辞岁行', prefix: 'TA' },
  act51side: { name: '人们，我们', prefix: 'SideStory' },
};

const VERIFIED_MAIN_CHAPTER_TITLES = {
  13: '第十三章·恶兆湍流',
  14: '第十四章·慈悲灯塔',
  15: '第十五章·离解复合',
};

const VERIFIED_STAGE_TITLES = {
  'main_13-02': '13-2 眼前的伤',
  'main_14-10': '14-10 自光辉中奔涌',
  'st_15-02': '15-2 执此剑者（剧情关）',
  story_blkkgt_1_1: '锏 · 干员密录 1',
};

async function readOptionalJsonFile(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function loadOfficialTitleLookups() {
  const activityTitles = new Map();
  const storyTitles = new Map();

  for (const relDir of CANDIDATE_META_DIRS) {
    const absDir = path.join(rootDir, relDir);
    if (!existsSync(absDir)) continue;

    const reviewTable = await readOptionalJsonFile(path.join(absDir, 'story_review_table.json'));
    if (reviewTable && typeof reviewTable === 'object') {
      for (const [actId, group] of Object.entries(reviewTable)) {
        if (!group || typeof group !== 'object') continue;
        if (typeof group.name === 'string' && group.name.trim().length > 0) {
          activityTitles.set(actId.toLowerCase(), group.name.trim());
        }
        const infos = Array.isArray(group.infoUnlockDatas) ? group.infoUnlockDatas : [];
        for (const info of infos) {
          if (!info || typeof info !== 'object') continue;
          const storyTxt =
            typeof info.storyTxt === 'string'
              ? path.basename(info.storyTxt, '.txt').toLowerCase()
              : '';
          const code = typeof info.storyCode === 'string' ? info.storyCode.trim() : '';
          const name = typeof info.storyName === 'string' ? info.storyName.trim() : '';
          const avgTag = typeof info.avgTag === 'string' ? info.avgTag.trim() : '';
          if (storyTxt && (code || name)) {
            const groupName = typeof group.name === 'string' ? group.name.trim() : '';
            const label = [groupName, [code, name].filter(Boolean).join(' '), avgTag]
              .filter(Boolean)
              .join(' · ');
            storyTitles.set(storyTxt, label);
          }
        }
      }
    }

    const actTable = await readOptionalJsonFile(path.join(absDir, 'activity_table.json'));
    const basicInfo =
      actTable?.basicInfo && typeof actTable.basicInfo === 'object' ? actTable.basicInfo : null;
    if (basicInfo) {
      for (const [actId, info] of Object.entries(basicInfo)) {
        if (typeof info?.name === 'string' && info.name.trim().length > 0) {
          const key = actId.toLowerCase();
          if (!activityTitles.has(key)) activityTitles.set(key, info.name.trim());
        }
      }
    }
  }

  const bgmSem = await readOptionalJsonFile(
    path.join(rootDir, 'data', 'generated', 'bgm_semantics.json'),
  );
  if (bgmSem && typeof bgmSem === 'object') {
    for (const [k, v] of Object.entries(bgmSem)) {
      if (!v || typeof v !== 'object' || typeof v.activity !== 'string') continue;
      const prefix = k.split('_')[0]?.toLowerCase() ?? '';
      if (/^act\d+/u.test(prefix) && !activityTitles.has(prefix)) {
        activityTitles.set(prefix, v.activity.trim());
      }
    }
  }

  return { activityTitles, storyTitles };
}

function resolveOfficialChineseTitle(relPath, lookups) {
  const stem = path.basename(relPath, '.txt').toLowerCase();
  const exact = lookups.storyTitles.get(stem);
  if (exact) return exact;
  if (VERIFIED_STAGE_TITLES[stem]) return VERIFIED_STAGE_TITLES[stem];

  const mainMatch = /^level_(main|st|spst)_(\d+)-(\d+)(?:_(beg|end))?$/u.exec(stem);
  if (mainMatch) {
    const kind = mainMatch[1];
    const chNum = Number(mainMatch[2]);
    const stageNum = String(Number(mainMatch[3]));
    const phase =
      mainMatch[4] === 'beg' ? '（行动前）' : mainMatch[4] === 'end' ? '（行动后）' : '';
    const chName = VERIFIED_MAIN_CHAPTER_TITLES[chNum] ?? `主线第${chNum}章`;
    const stageKey = `${kind}_${mainMatch[2]}-${mainMatch[3]}`;
    const stageTitle =
      VERIFIED_STAGE_TITLES[stageKey] ??
      (kind === 'st' ? `ST-${chNum}-${stageNum}` : `${chNum}-${stageNum}`);
    return `${chName} · ${stageTitle}${phase}`;
  }

  const actMatch = /^level_(act\d+(?:side|mini|d\d+))_([a-z0-9-]+?)(?:_(beg|end))?$/u.exec(stem);
  if (actMatch) {
    const actCode = actMatch[1];
    const stagePart = actMatch[2];
    const phase = actMatch[3] === 'beg' ? '行动前' : actMatch[3] === 'end' ? '行动后' : '剧情段';
    const fallback = VERIFIED_ACTIVITY_TITLES[actCode];
    const actName = lookups.activityTitles.get(actCode) ?? fallback?.name ?? actCode;
    const prefix = fallback?.prefix ?? '';
    let stageCode = stagePart.toUpperCase();
    if (/^\d+$/u.test(stagePart)) {
      const num = Number(stagePart);
      stageCode = prefix && /^[A-Z]{2,4}$/u.test(prefix) ? `${prefix}-${num}` : `第${num}关`;
    } else if (/^st(\d+)$/iu.test(stagePart)) {
      const num = Number(stagePart.slice(2));
      stageCode = prefix && /^[A-Z]{2,4}$/u.test(prefix) ? `${prefix}-ST-${num}` : `ST-${num}`;
    }
    return `《${actName}》${stageCode}（${phase}）`;
  }

  const memMatch = /^story_([a-z0-9]+)_(\d+)_(\d+)$/u.exec(stem);
  if (memMatch) {
    return `干员密录 (${memMatch[1]} #${memMatch[2]})`;
  }

  return stem;
}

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

function parseCommandParams(rawArgs) {
  const params = {};
  let i = 0;
  const n = rawArgs.length;
  while (i < n) {
    while (i < n && /[\s,]/u.test(rawArgs[i])) i += 1;
    if (i >= n) break;
    const keyStart = i;
    while (i < n && rawArgs[i] !== '=' && rawArgs[i] !== ',') i += 1;
    const key = rawArgs.slice(keyStart, i).trim().toLowerCase();
    if (i >= n || rawArgs[i] !== '=') {
      while (i < n && rawArgs[i] !== ',') i += 1;
      continue;
    }
    i += 1;
    while (i < n && /\s/u.test(rawArgs[i])) i += 1;
    let val = '';
    if (i < n && (rawArgs[i] === '"' || rawArgs[i] === "'")) {
      const quote = rawArgs[i];
      i += 1;
      const valStart = i;
      while (i < n && rawArgs[i] !== quote) {
        if (rawArgs[i] === '\\' && i + 1 < n) i += 2;
        else i += 1;
      }
      val = rawArgs.slice(valStart, i);
      if (i < n && rawArgs[i] === quote) i += 1;
    } else {
      const valStart = i;
      while (i < n && rawArgs[i] !== ',') i += 1;
      val = rawArgs.slice(valStart, i).trim();
    }
    if (key.length > 0) {
      params[key] = val;
    }
  }
  return params;
}

/**
 * 解析指令行；对于 `[name="..."]台词`，只提取布尔标记 `hasSpeakerName: true` 与是否含占位玩家名，
 * 绝不保存任何角色名或台词正文。
 */
function parseDslLineDesensitized(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('[')) return null;

  // 识别对话行 `[name="..."]...`（仅记录结构特征，丢弃全部文本）
  const speakerPrefixMatch = /^\[name\s*=\s*"([^"]*)"\s*\]/iu.exec(trimmed);
  if (speakerPrefixMatch) {
    const sp = speakerPrefixMatch[1].trim();
    return {
      kind: 'dialogue',
      hasSpeaker: sp.length > 0,
      isDoctorSpeaker: /^(?:博士|doctor|\{@nickname\})$/iu.test(sp),
    };
  }

  if (!trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) return null;

  const parenIdx = inner.indexOf('(');
  const nameRaw = parenIdx >= 0 ? inner.slice(0, parenIdx).trim() : inner.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(nameRaw)) return null;
  const name = nameRaw.toLowerCase();
  const params =
    parenIdx >= 0 && inner.endsWith(')') ? parseCommandParams(inner.slice(parenIdx + 1, -1)) : {};
  return { kind: 'cmd', name, params };
}

function bump(map, key, delta = 1) {
  map.set(key, (map.get(key) ?? 0) + delta);
}

function topEntries(map, limit = 15) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit);
}

function parseNumber(val) {
  if (val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function parseVec2(val) {
  if (typeof val !== 'string' || val.trim().length === 0) return null;
  const parts = val.split(',').map((s) => Number(s.trim()));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return null;
  }
  return { x: parts[0], y: parts[1] };
}

function summarizeNumeric(values) {
  if (values.length === 0) {
    return { count: 0, min: 0, p10: 0, median: 0, p90: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))];
  return {
    count: sorted.length,
    min: sorted[0],
    p10: pick(0.1),
    median: pick(0.5),
    p90: pick(0.9),
    max: sorted[sorted.length - 1],
  };
}

function normalizeSlotName(raw) {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'left' || s === 'l') return 'l';
  if (s === 'middle' || s === 'mid' || s === 'm' || s === 'center') return 'm';
  if (s === 'right' || s === 'r') return 'r';
  return s || '(default)';
}

function normalizeFocusValue(raw) {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === '') return '(omitted)';
  if (s === 'left' || s === 'l') return 'l';
  if (s === 'middle' || s === 'mid' || s === 'm') return 'm';
  if (s === 'right' || s === 'r') return 'r';
  if (s === 'none' || s === 'n') return s;
  if (s === 'all') return 'all';
  return s;
}

function formatSlotSet(slotsMap) {
  const order = { l: 0, m: 1, r: 2 };
  return [...slotsMap.keys()]
    .sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9) || (a < b ? -1 : 1))
    .join('+');
}

async function main() {
  const { storyDir: explicitDir, outFile } = parseCliArgs(process.argv.slice(2));
  const storyDir = discoverStoryDir(explicitDir);
  if (!storyDir) {
    console.error('[analyze:positioning] 未找到官剧脚本目录，请通过 --story-dir 指定。');
    process.exitCode = 1;
    return;
  }

  const lookups = await loadOfficialTitleLookups();
  const files = (await collectStoryTxtFiles(storyDir)).sort();

  let totalFiles = 0;
  let totalLines = 0;
  let characterCmdCount = 0;
  let characterClearCount = 0;
  let characterTwoSlotCount = 0;
  let charslotCmdCount = 0;
  let charslotClearCount = 0;
  let charslotActionCmdCount = 0;
  let filesUsingCharacter = 0;
  let filesUsingCharslot = 0;
  let filesUsingBoth = 0;

  const charslotRawSlots = new Map();
  const charslotNormSlots = new Map();
  const twoActorSlotCombos = new Map();
  const threeActorSlotCombos = new Map();
  const charslotParamFreq = new Map();

  // 人数过渡手法统计
  const transitions1to2 = new Map();
  const transitions2to1 = new Map();
  const transitions2to3 = new Map();
  const transitionAllCombos = new Map();

  // 动作与碰撞统计
  const actionTypeFreq = new Map();
  const moveDxValues = [];
  const moveDyValues = [];
  const moveAbsDxValues = [];
  const moveDurationValues = [];
  const posfromXValues = [];
  const postoXValues = [];
  const jumpPowerValues = [];
  const shakeStrengthValues = [];
  const zoomScaleValues = [];
  let clashPatternCount = 0;
  const clashSubPatterns = new Map();

  // focus 分布与画外音/无立绘角色发言关联
  const charslotFocusFreq = new Map();
  const characterFocusFreq = new Map();
  const focusBeforeOffscreenDialogue = new Map();
  const focusBeforeDoctorDialogue = new Map();
  let offscreenDialoguesWithActors = 0;
  let doctorDialoguesWithActors = 0;

  // 代表性片段候选（每文件取最高分窗口，绝不含正文）
  const clipCandidates = [];

  for (const absFile of files) {
    const info = await stat(absFile);
    if (!info.isFile()) continue;
    totalFiles += 1;

    const relPath = path.relative(storyDir, absFile).replace(/\\/gu, '/');
    const content = await readFile(absFile, 'utf8');
    const lines = content.split(/\r?\n/u);
    totalLines += lines.length;

    let fileHasCharacter = false;
    let fileHasCharslot = false;

    // 活跃槽位模拟：slot -> spriteId
    const activeSlots = new Map();
    let lastFocus = '(none)';
    let lastFocusIsExplicit = false;
    let lastCharslotLine = -100;
    let lastCharslotAction = null;
    let pendingActionsSinceDialogue = [];
    let recentCmds = []; // { lineNo, name, slot, hasPos, hasMove, hasShake, isClashSignal, tag }

    // 窗口评分：追踪高密度站位变化/碰撞片段
    let bestWindow = null;
    const eventLines = [];

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineNo = idx + 1;
      const parsed = parseDslLineDesensitized(lines[idx]);
      if (!parsed) continue;

      if (parsed.kind === 'dialogue') {
        if (activeSlots.size > 0 && parsed.hasSpeaker) {
          if (parsed.isDoctorSpeaker) {
            doctorDialoguesWithActors += 1;
            bump(
              focusBeforeDoctorDialogue,
              lastFocusIsExplicit ? `explicit:${lastFocus}` : `inherited:${lastFocus}`,
            );
          }
          // 若紧邻前 3 行有显式 focus=n/none，记录为画外音/无立绘发言特征
          if (lastFocus === 'n' || lastFocus === 'none') {
            offscreenDialoguesWithActors += 1;
            bump(focusBeforeOffscreenDialogue, `focus=${lastFocus} (actors=${activeSlots.size})`);
          }
        }
        pendingActionsSinceDialogue = [];
        lastFocusIsExplicit = false;
        continue;
      }

      const { name, params } = parsed;

      if (name === 'character') {
        fileHasCharacter = true;
        characterCmdCount += 1;
        const hasName = typeof params.name === 'string' && params.name.trim().length > 0;
        const hasName2 = typeof params.name2 === 'string' && params.name2.trim().length > 0;
        if (!hasName && !hasName2) {
          characterClearCount += 1;
          activeSlots.clear();
          lastFocus = '(cleared)';
        } else {
          if (hasName2) characterTwoSlotCount += 1;
          const prevCount = activeSlots.size;
          const prevCombo = formatSlotSet(activeSlots);
          activeSlots.clear();
          if (hasName && hasName2) {
            activeSlots.set('l', params.name);
            activeSlots.set('r', params.name2);
          } else if (hasName) {
            activeSlots.set('m', params.name);
          }
          const nextCount = activeSlots.size;
          if (prevCount === 1 && nextCount === 2) {
            bump(transitions1to2, `[Character(name,name2)] 1→2 一次性替换双槽`);
            bump(transitionAllCombos, `1→2 | [Character(name,name2)] 替换双槽`);
          } else if (prevCount === 2 && nextCount === 1) {
            bump(transitions2to1, `[Character(name)] 2→1 一次性切回单中槽`);
            bump(transitionAllCombos, `2→1 | [Character(name)] 切回单中槽`);
          }
          if (nextCount === 2) bump(twoActorSlotCombos, `Character:${formatSlotSet(activeSlots)}`);
          if (params.focus !== undefined) {
            const fNorm = normalizeFocusValue(params.focus);
            bump(characterFocusFreq, fNorm);
            lastFocus = fNorm;
            lastFocusIsExplicit = true;
          }
          if (prevCombo !== formatSlotSet(activeSlots)) {
            recentCmds.push({ lineNo, tag: 'Character' });
          }
        }
        continue;
      }

      if (name === 'charslot') {
        fileHasCharslot = true;
        charslotCmdCount += 1;
        for (const k of Object.keys(params)) {
          bump(charslotParamFreq, k);
        }

        const hasSlot = params.slot !== undefined && params.slot.trim().length > 0;
        const hasName = typeof params.name === 'string' && params.name.trim().length > 0;
        const hasAction = typeof params.action === 'string' && params.action.trim().length > 0;
        const hasPosFrom = params.posfrom !== undefined;
        const hasPosTo = params.posto !== undefined;

        if (!hasSlot && !hasName && !hasAction && params.focus === undefined) {
          // 空 [charslot] 或 [charslot(duration=...)] 清空全部立绘
          charslotClearCount += 1;
          const prevCount = activeSlots.size;
          activeSlots.clear();
          lastFocus = '(cleared)';
          pendingActionsSinceDialogue.push(`clear(${prevCount})`);
          continue;
        }

        const slotNorm = hasSlot ? normalizeSlotName(params.slot) : '(no-slot)';
        if (hasSlot) {
          bump(charslotRawSlots, params.slot.trim().toLowerCase());
          bump(charslotNormSlots, slotNorm);
        }

        if (params.focus !== undefined) {
          const fNorm = normalizeFocusValue(params.focus);
          bump(charslotFocusFreq, fNorm);
          lastFocus = fNorm;
          lastFocusIsExplicit = true;
        }

        // 记录人数变化
        const prevCount = activeSlots.size;
        const prevSlotsStr = formatSlotSet(activeSlots);
        const slotExistedBefore = hasSlot && activeSlots.has(slotNorm);
        let isActionMove = false;
        let isActionOther = false;

        const pf = parseVec2(params.posfrom);
        const pt = parseVec2(params.posto);
        if (pf) posfromXValues.push(pf.x);
        if (pt) postoXValues.push(pt.x);
        if (pf && pt) {
          const dx = pt.x - pf.x;
          const dy = pt.y - pf.y;
          moveDxValues.push(dx);
          moveDyValues.push(dy);
          moveAbsDxValues.push(Math.abs(dx));
        }
        if (hasPosFrom || hasPosTo || hasAction) {
          const dur = parseNumber(params.duration ?? params.aduration);
          if (dur !== null && dur >= 0 && dur <= 30) moveDurationValues.push(dur);
        }

        if (hasAction) {
          charslotActionCmdCount += 1;
          const act = params.action.trim().toLowerCase();
          bump(actionTypeFreq, act);
          if (act === 'r' || act === 'l' || act === 'move') isActionMove = true;
          else isActionOther = true;

          if (act === 'jump') {
            const pwr = parseNumber(params.power);
            if (pwr !== null) jumpPowerValues.push(pwr);
          } else if (act === 'shake') {
            const str = parseNumber(params.strength ?? params.power);
            if (str !== null) shakeStrengthValues.push(str);
          } else if (act === 'zoom') {
            const sc = parseNumber(params.scale ?? params.poszoom);
            if (sc !== null) zoomScaleValues.push(sc);
          }
        }

        if (hasSlot && hasName) {
          activeSlots.set(slotNorm, params.name);
        } else if (
          hasSlot &&
          !hasName &&
          !hasAction &&
          params.afrom !== undefined &&
          params.ato === '0'
        ) {
          activeSlots.delete(slotNorm);
        } else if (hasSlot && params.name === '') {
          activeSlots.delete(slotNorm);
        }

        const nextCount = activeSlots.size;
        const nextSlotsStr = formatSlotSet(activeSlots);

        if (nextCount === 2 && prevSlotsStr !== nextSlotsStr) {
          bump(twoActorSlotCombos, `charslot:${nextSlotsStr}`);
        } else if (nextCount >= 3 && prevSlotsStr !== nextSlotsStr) {
          bump(threeActorSlotCombos, `charslot:${nextSlotsStr}`);
        }

        // 识别 1→2, 2→1, 2→3 过渡手法
        const moveHint =
          hasPosFrom || hasPosTo || isActionMove
            ? '带posfrom/posto平移'
            : pendingActionsSinceDialogue.some((a) => a.includes('clear'))
              ? '先清场再双/单槽入场'
              : slotExistedBefore
                ? '同槽替换'
                : '原地增量入槽';

        if (prevCount === 1 && nextCount === 2) {
          const sig = `${prevSlotsStr} → ${nextSlotsStr} (${moveHint})`;
          bump(transitions1to2, sig);
          bump(transitionAllCombos, `1→2 | ${sig}`);
          eventLines.push({ lineNo, weight: hasPosFrom || hasPosTo ? 4 : 2, tag: `1→2:${sig}` });
        } else if (prevCount === 2 && nextCount === 1) {
          const sig = `${prevSlotsStr} → ${nextSlotsStr} (${moveHint})`;
          bump(transitions2to1, sig);
          bump(transitionAllCombos, `2→1 | ${sig}`);
          eventLines.push({ lineNo, weight: 2, tag: `2→1:${sig}` });
        } else if (prevCount === 2 && nextCount === 3) {
          const sig = `${prevSlotsStr} → ${nextSlotsStr} (${moveHint})`;
          bump(transitions2to3, sig);
          bump(transitionAllCombos, `2→3 | ${sig}`);
          eventLines.push({ lineNo, weight: hasPosFrom || hasPosTo ? 5 : 3, tag: `2→3:${sig}` });
        }

        // 记录位移/碰撞事件
        if (hasPosFrom || hasPosTo || hasAction) {
          const actLabel = hasAction ? params.action.trim().toLowerCase() : 'pos';
          eventLines.push({
            lineNo,
            weight: actLabel === 'move' || hasPosTo ? 3 : 2,
            tag: `${slotNorm}:${actLabel}`,
          });

          // 检测双人冲撞/击退：近 4 行内不同槽位同时出现 move/shake/jump 或 posfrom/posto
          const prevSameBurst = recentCmds.filter(
            (r) =>
              lineNo - r.lineNo <= 4 && r.name === 'charslot' && r.slot !== slotNorm && r.hasMotion,
          );
          if (prevSameBurst.length > 0) {
            clashPatternCount += 1;
            const pairKey = [
              prevSameBurst[prevSameBurst.length - 1].motionTag,
              `${slotNorm}:${actLabel}`,
            ]
              .sort()
              .join(' + ');
            bump(clashSubPatterns, pairKey);
            eventLines.push({ lineNo, weight: 6, tag: `clash(${pairKey})` });
          }
        }

        recentCmds.push({
          lineNo,
          name: 'charslot',
          slot: slotNorm,
          hasMotion: hasPosFrom || hasPosTo || isActionMove || isActionOther,
          motionTag: `${slotNorm}:${hasAction ? params.action.trim().toLowerCase() : 'pos'}`,
        });
        if (recentCmds.length > 16) recentCmds = recentCmds.slice(-16);

        lastCharslotLine = lineNo;
        lastCharslotAction = hasAction ? params.action.trim().toLowerCase() : null;
        continue;
      }

      // 捕获与立绘碰撞紧邻（≤3 行）的 CameraShake / Blocker 闪屏 / PlaySound
      if (
        (name === 'camerashake' || name === 'blocker' || name === 'playsound') &&
        lineNo - lastCharslotLine <= 3 &&
        lastCharslotAction !== null
      ) {
        bump(clashSubPatterns, `charslot:${lastCharslotAction} + ${name}`);
        eventLines.push({ lineNo, weight: 3, tag: `${lastCharslotAction}+${name}` });
      }
    }

    if (fileHasCharacter) filesUsingCharacter += 1;
    if (fileHasCharslot) filesUsingCharslot += 1;
    if (fileHasCharacter && fileHasCharslot) filesUsingBoth += 1;

    // 滑动 35 行窗口找本文件最具代表性的站位/碰撞片段
    if (eventLines.length >= 4 && lines.length >= 30) {
      let left = 0;
      let sumWeight = 0;
      for (let right = 0; right < eventLines.length; right += 1) {
        sumWeight += eventLines[right].weight;
        while (eventLines[right].lineNo - eventLines[left].lineNo > 35) {
          sumWeight -= eventLines[left].weight;
          left += 1;
        }
        const uniqueTags = new Set(eventLines.slice(left, right + 1).map((e) => e.tag));
        const hasClash = [...uniqueTags].some((t) => t.startsWith('clash('));
        const has3Actor = [...uniqueTags].some((t) => t.startsWith('2→3:'));
        const score = sumWeight + (hasClash ? 12 : 0) + (has3Actor ? 8 : 0) + uniqueTags.size * 1.5;
        if (!bestWindow || score > bestWindow.score) {
          bestWindow = {
            relPath,
            totalLines: lines.length,
            startLine: Math.max(1, eventLines[left].lineNo - 2),
            endLine: Math.min(lines.length, eventLines[right].lineNo + 2),
            score,
            tags: [...uniqueTags].slice(0, 6),
          };
        }
      }
      if (bestWindow && bestWindow.score >= 22) {
        clipCandidates.push(bestWindow);
      }
    }
  }

  // 按分数去重挑选 Top 8 代表片段（同活动最多 2 条，增强覆盖面）
  clipCandidates.sort((a, b) => b.score - a.score || (a.relPath < b.relPath ? -1 : 1));
  const pickedClips = [];
  const actQuota = new Map();
  for (const clip of clipCandidates) {
    const dirBucket = clip.relPath.split('/').slice(0, 2).join('/');
    const used = actQuota.get(dirBucket) ?? 0;
    if (used >= 2) continue;
    actQuota.set(dirBucket, used + 1);
    pickedClips.push(clip);
    if (pickedClips.length >= 8) break;
  }

  const totalCharCmds = characterCmdCount + charslotCmdCount;
  const pct = (part, whole) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '0.0%');

  const md = [
    '# 官剧 AVG DSL 立绘站位、过渡与碰撞语法统计报告（脱敏只读）',
    '',
    '> 声明：本报告仅统计本地官剧脚本中的 `[Command(...)]` 指令结构与数值分布，**绝不包含任何官剧对话、旁白正文或本机绝对路径**。',
    '',
    '## 一、总体规模与 `[Character]` vs `[charslot]` 占比',
    '',
    `- 扫描官剧脚本总数：**${totalFiles.toLocaleString()}** 份（总行数 ${totalLines.toLocaleString()} 行）`,
    `- 仅/含旧版 \`[Character]\` 指令的文件：**${filesUsingCharacter.toLocaleString()}** 份（总指令 **${characterCmdCount.toLocaleString()}** 条，占立绘总指令 ${pct(characterCmdCount, totalCharCmds)}；其中双人参数 \`name2\` ${characterTwoSlotCount.toLocaleString()} 条，空参数清场 ${characterClearCount.toLocaleString()} 条）`,
    `- 使用新版 \`[charslot]\` 指令的文件：**${filesUsingCharslot.toLocaleString()}** 份（总指令 **${charslotCmdCount.toLocaleString()}** 条，占立绘总指令 ${pct(charslotCmdCount, totalCharCmds)}；其中含 \`action\` 动作 ${charslotActionCmdCount.toLocaleString()} 条，无参清场 ${charslotClearCount.toLocaleString()} 条）`,
    `- 同一脚本混用新旧语法的文件：**${filesUsingBoth.toLocaleString()}** 份`,
    '',
    '### 1.1 `[charslot]` 槽位（`slot`）频次分布',
    '',
    '| 归一化槽位 | 出现次数 | 占比 |',
    '| --- | ---: | ---: |',
    ...topEntries(charslotNormSlots, 12).map(
      ([k, v]) => `| \`${k}\` | ${v.toLocaleString()} | ${pct(v, charslotCmdCount)} |`,
    ),
    '',
    '### 1.2 `[charslot]` 高频参数 Top 15',
    '',
    '| 参数名 | 出现次数 | 占比 |',
    '| --- | ---: | ---: |',
    ...topEntries(charslotParamFreq, 15).map(
      ([k, v]) => `| \`${k}\` | ${v.toLocaleString()} | ${pct(v, charslotCmdCount)} |`,
    ),
    '',
    '### 1.3 双人与三人槽位组合分布',
    '',
    '| 槽位组合 | 出现次数 |',
    '| --- | ---: |',
    ...topEntries(twoActorSlotCombos, 8).map(([k, v]) => `| \`${k}\` | ${v.toLocaleString()} |`),
    ...topEntries(threeActorSlotCombos, 8).map(([k, v]) => `| \`${k}\` | ${v.toLocaleString()} |`),
    '',
    '## 二、1→2、2→1、2→3 人数变化过渡手法 Top 15',
    '',
    '| 排名 | 过渡模式与手法 | 出现次数 |',
    '| ---: | --- | ---: |',
    ...topEntries(transitionAllCombos, 15).map(
      ([k, v], i) => `| ${i + 1} | \`${k}\` | ${v.toLocaleString()} |`,
    ),
    '',
    '### 2.1 分维度细表（1→2 / 2→1 / 2→3 各 Top 6）',
    '',
    '- **1→2 Top 6**：',
    ...topEntries(transitions1to2, 6).map(([k, v]) => `  - \`${k}\`: ${v.toLocaleString()}`),
    '- **2→1 Top 6**：',
    ...topEntries(transitions2to1, 6).map(([k, v]) => `  - \`${k}\`: ${v.toLocaleString()}`),
    '- **2→3 Top 6**：',
    ...topEntries(transitions2to3, 6).map(([k, v]) => `  - \`${k}\`: ${v.toLocaleString()}`),
    '',
    '## 三、角色动作、位移与双人碰撞手法分布',
    '',
    '### 3.1 `[charslot(action=...)]` 动作类型 Top 12',
    '',
    '| `action` 类型 | 出现次数 | 占动作指令比 |',
    '| --- | ---: | ---: |',
    ...topEntries(actionTypeFreq, 12).map(
      ([k, v]) => `| \`${k}\` | ${v.toLocaleString()} | ${pct(v, charslotActionCmdCount)} |`,
    ),
    '',
    '### 3.2 `posfrom` / `posto` 坐标与动作数值分布（分位数）',
    '',
    '| 指标 | 样本数 | Min | P10 | Median | P90 | Max |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...[
      ['`posfrom.x` (px)', summarizeNumeric(posfromXValues)],
      ['`posto.x` (px)', summarizeNumeric(postoXValues)],
      ['横向位移 `dx = posto.x - posfrom.x` (px)', summarizeNumeric(moveDxValues)],
      ['横向位移幅度 `|dx|` (px)', summarizeNumeric(moveAbsDxValues)],
      ['纵向位移 `dy = posto.y - posfrom.y` (px)', summarizeNumeric(moveDyValues)],
      ['动作时长 `duration` (s)', summarizeNumeric(moveDurationValues)],
      ['跳跃 `jump.power`', summarizeNumeric(jumpPowerValues)],
      ['抖动 `shake.strength`', summarizeNumeric(shakeStrengthValues)],
      ['缩放 `zoom.scale`', summarizeNumeric(zoomScaleValues)],
    ].map(
      ([label, s]) =>
        `| ${label} | ${s.count.toLocaleString()} | ${s.min} | ${s.p10} | ${s.median} | ${s.p90} | ${s.max} |`,
    ),
    '',
    `### 3.3 双人冲撞 / 协同动作组合 Top 12（共检测到 **${clashPatternCount.toLocaleString()}** 次跨槽近距动作并发）`,
    '',
    '| 协同 / 碰撞指令组合 | 出现次数 |',
    '| --- | ---: |',
    ...topEntries(clashSubPatterns, 12).map(([k, v]) => `| \`${k}\` | ${v.toLocaleString()} |`),
    '',
    '## 四、`focus` 焦点分布与无立绘发言人/画外音实际用法',
    '',
    '### 4.1 `[charslot(focus=...)]` 分布',
    '',
    '| `focus` 值 | 出现次数 |',
    '| --- | ---: |',
    ...topEntries(charslotFocusFreq, 12).map(([k, v]) => `| \`${k}\` | ${v.toLocaleString()} |`),
    '',
    '### 4.2 `[Character(focus=...)]` 分布',
    '',
    '| `focus` 值 | 出现次数 |',
    '| --- | ---: |',
    ...topEntries(characterFocusFreq, 10).map(([k, v]) => `| \`${k}\` | ${v.toLocaleString()} |`),
    '',
    '### 4.3 无立绘发言人（博士/玩家）与画外音（`focus=n/none`）统计',
    '',
    `- 场上有立绘且紧邻显式 \`focus=n/none\` 的对话行：**${offscreenDialoguesWithActors.toLocaleString()}** 次`,
    ...topEntries(focusBeforeOffscreenDialogue, 6).map(
      ([k, v]) => `  - \`${k}\`: ${v.toLocaleString()}`,
    ),
    `- 场上有立绘且由博士/玩家（\`博士\` / \`{@nickname}\`）发言的对话行：**${doctorDialoguesWithActors.toLocaleString()}** 次`,
    ...topEntries(focusBeforeDoctorDialogue, 10).map(
      ([k, v]) => `  - \`${k}\`: ${v.toLocaleString()}`,
    ),
    '',
    '## 五、Top 8 代表性站位 / 碰撞片段索引（零正文，仅定位信息）',
    '',
    '| # | 官剧中文关卡名 | 脚本相对路径 | 行号区间 | 位置进度 | 特征指令标签 |',
    '| ---: | --- | --- | --- | ---: | --- |',
    ...pickedClips.map((c, idx) => {
      const title = resolveOfficialChineseTitle(c.relPath, lookups);
      const pctPos = `${((c.startLine / Math.max(1, c.totalLines)) * 100).toFixed(1)}%`;
      return `| ${idx + 1} | ${title} | \`${c.relPath}\` | L${c.startLine}–L${c.endLine} / ${c.totalLines} | ${pctPos} | ${c.tags.join(', ')} |`;
    }),
    '',
  ];

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${md.join('\n')}\n`, 'utf8');
  console.log(
    `[analyze:positioning] ok -> ${path.relative(rootDir, outFile).replace(/\\/gu, '/')} | files=${totalFiles} | Character=${characterCmdCount} | charslot=${charslotCmdCount} | actions=${charslotActionCmdCount} | clashes=${clashPatternCount}`,
  );
}

main().catch((err) => {
  console.error('[analyze:positioning] error:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
