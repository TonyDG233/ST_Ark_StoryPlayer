#!/usr/bin/env node
/**
 * 可复用、脱敏的单楼 AI 导演命令行评测脚本（`pnpm pg:eval`）：
 * - 严禁硬编码个人聊天文件名、本机绝对路径或 API Key；
 * - 读取 `.env.local` 环境变量（或显式 CLI 参数），调用生产同源的 `director-runner.mjs`；
 * - 自动脱敏所有密钥字段，将完整 `.json` 轨迹包与人/AI 可读 `.md` 诊断摘要写入 `reference/playground_exports/`。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatDirectorRunMarkdown,
  runDirectorFloor,
  sanitizeForExport,
  summarizeCompiledScript,
} from './director-runner.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'reference', 'playground_exports');

function printUsage() {
  console.log(
    [
      '用法: pnpm pg:eval -- --chat <聊天档路径(.jsonl/.json)> --floor <楼层号> [选项]',
      '选项:',
      '  --chat <path>               必选：SillyTavern .jsonl 或本地导出 .json 会话文件路径',
      '  --floor <N>                 必选：目标楼层 mesId（非负整数）',
      '  --mode <d0|tiered|full>     索引模式（默认 d0）',
      '  --profile <name>            选择 .env.local 模型配置组（如 gemini -> GEMINI_API_BASE/KEY/MODEL）',
      '  --pipeline <auto|two-stage|single> 可选覆盖管线形态（默认 auto）',
      '  --model <name>              覆盖模型名（默认读取 .env.local 或 deepseek-flash）',
      '  --api-base <url>            覆盖 API Base URL',
      '  --max-agent-turns <N>       覆盖最大 Agent 轮次（1-100，默认 30）',
      '  --max-output-tokens <N>     可选 max_tokens（默认 0=不限制，请求体不传 max_tokens）',
      '  --reasoning-effort <lvl>    可选阶段一思考深度（low|high|max；默认不传）',
      '  --stage2-reasoning-effort <lvl> 可选阶段二思考深度（""|low|high|max；默认 low）',
      '  --persona <text>            可选玩家 Persona 测试文本（默认空，不挂载 /user/persona.md）',
      '  --user-name <name>          覆盖玩家名（默认从会话头 user_name 提取）',
      '  --out-dir <path>            导出目录（默认 reference/playground_exports）',
      '  --tag <label>               可选导出文件名标签',
      '  --pretag-only               仅跑零 LLM 预标器诊断并退出',
    ].join('\n'),
  );
}

function parseCliArgs(argv) {
  const opts = {
    chat: '',
    floor: null,
    mode: 'd0',
    profile: '',
    pipeline: 'auto',
    model: '',
    apiBase: '',
    maxAgentTurns: undefined,
    maxOutputTokens: 0,
    reasoningEffort: '',
    twoStageThresholdChars: undefined,
    stage2BatchMaxChars: undefined,
    stage2BatchMaxLines: undefined,
    experimentalStagingLint: false,
    persona: '',
    userName: '',
    outDir: DEFAULT_OUT_DIR,
    tag: '',
    pretagOnly: false,
  };
  const takeValue = (idx, flag) => {
    const val = argv[idx + 1];
    if (val === undefined) throw new Error(`${flag} 缺少参数值`);
    return val;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    }
    if (arg === '--pretag-only') {
      opts.pretagOnly = true;
      continue;
    }
    if (arg === '--experimental-lint') {
      opts.experimentalStagingLint = true;
      continue;
    }
    if (arg === '--chat') {
      opts.chat = takeValue(i, arg);
      i += 1;
      continue;
    }
    if (arg === '--floor') {
      opts.floor = Number.parseInt(takeValue(i, arg), 10);
      i += 1;
      continue;
    }
    if (arg === '--mode') {
      const m = takeValue(i, arg);
      opts.mode = m === 'full' ? 'full' : m === 'tiered' ? 'tiered' : 'd0';
      i += 1;
      continue;
    }
    if (arg === '--profile') {
      opts.profile = takeValue(i, arg).trim();
      i += 1;
      continue;
    }
    if (arg === '--pipeline') {
      const p = takeValue(i, arg);
      opts.pipeline = p === 'single' ? 'single' : p === 'two-stage' ? 'two-stage' : 'auto';
      i += 1;
      continue;
    }
    if (arg === '--model') {
      opts.model = takeValue(i, arg);
      i += 1;
      continue;
    }
    if (arg === '--api-base') {
      opts.apiBase = takeValue(i, arg);
      i += 1;
      continue;
    }
    if (arg === '--max-agent-turns') {
      opts.maxAgentTurns = Number.parseInt(takeValue(i, arg), 10);
      i += 1;
      continue;
    }
    if (arg === '--max-output-tokens') {
      opts.maxOutputTokens = Number.parseInt(takeValue(i, arg), 10);
      i += 1;
      continue;
    }
    if (arg === '--reasoning-effort') {
      opts.reasoningEffort = takeValue(i, arg).trim();
      i += 1;
      continue;
    }
    if (arg === '--two-stage-threshold') {
      opts.twoStageThresholdChars = Number.parseInt(takeValue(i, arg), 10);
      i += 1;
      continue;
    }
    if (arg === '--batch-max-chars') {
      opts.stage2BatchMaxChars = Number.parseInt(takeValue(i, arg), 10);
      i += 1;
      continue;
    }
    if (arg === '--batch-max-lines') {
      opts.stage2BatchMaxLines = Number.parseInt(takeValue(i, arg), 10);
      i += 1;
      continue;
    }
    if (arg === '--persona') {
      opts.persona = takeValue(i, arg);
      i += 1;
      continue;
    }
    if (arg === '--user-name') {
      opts.userName = takeValue(i, arg);
      i += 1;
      continue;
    }
    if (arg === '--out-dir') {
      opts.outDir = path.resolve(ROOT_DIR, takeValue(i, arg));
      i += 1;
      continue;
    }
    if (arg === '--tag') {
      opts.tag = takeValue(i, arg);
      i += 1;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  if (!opts.chat || opts.floor === null || !Number.isInteger(opts.floor) || opts.floor < 0) {
    throw new Error('必须提供合法的 --chat <path> 与 --floor <非负整数>');
  }
  return opts;
}

function extractFloorVariables(rawVars, swipeId) {
  if (rawVars === null || rawVars === undefined) return null;
  if (Array.isArray(rawVars)) {
    const idx =
      typeof swipeId === 'number' && Number.isInteger(swipeId) && swipeId >= 0 ? swipeId : 0;
    return rawVars[idx] ?? rawVars.find((v) => v && typeof v === 'object') ?? null;
  }
  return typeof rawVars === 'object' ? rawVars : null;
}

async function parseChatFile(absPath) {
  const raw = await readFile(absPath, 'utf8');
  if (absPath.toLowerCase().endsWith('.jsonl')) {
    const lines = raw.split(/\r?\n/u).filter((line) => line.trim().length > 0);
    let header = {};
    let startIdx = 0;
    if (lines.length > 0) {
      const first = JSON.parse(lines[0]);
      if (
        first &&
        typeof first === 'object' &&
        typeof first.mes !== 'string' &&
        ('user_name' in first || 'character_name' in first || 'chat_metadata' in first)
      ) {
        header = first;
        startIdx = 1;
      }
    }
    const floors = [];
    for (let i = startIdx; i < lines.length; i += 1) {
      let msg = null;
      try {
        msg = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== 'object') continue;
      const mesId = floors.length;
      const isUser = Boolean(msg.is_user);
      const isSystem = Boolean(msg.is_system);
      const variables = extractFloorVariables(msg.variables, msg.swipe_id);
      floors.push({
        mesId,
        name: String(msg.name ?? (isUser ? header.user_name : header.character_name) ?? '').trim(),
        isUser,
        isSystem,
        mes: typeof msg.mes === 'string' ? msg.mes : '',
        ...(variables === null ? {} : { variables }),
      });
    }
    return {
      characterName: String(header.character_name ?? ''),
      userName: String(header.user_name ?? ''),
      floors,
    };
  }
  return JSON.parse(raw);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const chatAbs = path.resolve(ROOT_DIR, opts.chat);
  const chatDoc = await parseChatFile(chatAbs);
  const floors = Array.isArray(chatDoc?.floors) ? chatDoc.floors : [];
  const target = floors.find((f) => f.mesId === opts.floor);
  if (!target) {
    throw new Error(`聊天档中不存在 floor #${opts.floor}（总楼数：${floors.length}）`);
  }
  const recentFloors = floors
    .filter((f) => f.mesId < opts.floor && !f.isSystem)
    .map((f) => ({
      mesId: f.mesId,
      isUser: Boolean(f.isUser),
      speaker: f.name || (f.isUser ? '博士' : '角色'),
      text: String(f.mes ?? ''),
    }));
  const userName = opts.userName || String(chatDoc?.userName ?? '').trim();

  if (opts.pretagOnly) {
    const { getDirectorBundleAndIndexes } = await import('./director-runner.mjs');
    const { core } = await getDirectorBundleAndIndexes(ROOT_DIR);
    const pretag = core.pretagFloorMessage(String(target.mes ?? ''), target.variables);
    console.log(
      JSON.stringify(
        {
          floor: opts.floor,
          userName,
          originalChars: pretag.originalChars,
          formattedChars: pretag.formattedChars,
          statusClues: pretag.statusClues,
          detectedChoices: pretag.detectedChoices,
          blocks: pretag.blocks.map((b) => ({
            id: b.id,
            tagName: b.tagName,
            hint: b.hint,
            originalChars: b.originalChars,
            displayChars: b.text.length,
            truncated: b.truncated,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    `[pg:eval] 开始评测 Floor #${opts.floor}（原文 ${String(target.mes ?? '').length} 字 · mode=${opts.mode} · model=${opts.model || '(env默认)'} · maxOutputTokens=${opts.maxOutputTokens || '不限制'} · userName=${userName || '(无)'}）…`,
  );

  const result = await runDirectorFloor(ROOT_DIR, {
    prose: String(target.mes ?? ''),
    mode: opts.mode,
    ...(opts.profile ? { profile: opts.profile } : {}),
    pipelineMode: opts.pipeline,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.apiBase ? { apiBase: opts.apiBase } : {}),
    ...(typeof opts.maxAgentTurns === 'number' && Number.isFinite(opts.maxAgentTurns)
      ? { maxAgentTurns: opts.maxAgentTurns }
      : {}),
    ...(opts.maxOutputTokens > 0 ? { maxOutputTokens: opts.maxOutputTokens } : {}),
    ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(typeof opts.twoStageThresholdChars === 'number' &&
    Number.isFinite(opts.twoStageThresholdChars)
      ? { twoStageThresholdChars: opts.twoStageThresholdChars }
      : {}),
    ...(typeof opts.stage2BatchMaxChars === 'number' && Number.isFinite(opts.stage2BatchMaxChars)
      ? { stage2BatchMaxChars: opts.stage2BatchMaxChars }
      : {}),
    ...(typeof opts.stage2BatchMaxLines === 'number' && Number.isFinite(opts.stage2BatchMaxLines)
      ? { stage2BatchMaxLines: opts.stage2BatchMaxLines }
      : {}),
    ...(opts.experimentalStagingLint ? { experimentalStagingLint: true } : {}),
    ...(opts.persona ? { userPersona: opts.persona } : {}),
    ...(userName ? { userName } : {}),
    recentFloors,
    currentMesId: opts.floor,
    ...(target.variables !== undefined ? { variables: target.variables } : {}),
  });

  const timestamp = new Date().toISOString();
  const stamp = timestamp.replace(/[:.]/gu, '-').slice(0, 19);
  const tagSuffix = opts.tag ? `_${opts.tag.replace(/[^a-zA-Z0-9_-]+/gu, '_')}` : '';
  const stem = `${stamp}_floor${opts.floor}_${result.mode}${tagSuffix}`;
  const exportMeta = {
    timestamp,
    source: 'pg:eval',
    floor: opts.floor,
    mode: result.mode,
    model: result.model,
    rawProseChars: String(target.mes ?? '').length,
    recentFloorsCount: recentFloors.length,
  };
  const safeBundle = sanitizeForExport({
    meta: exportMeta,
    latest: result,
  });
  const markdown = formatDirectorRunMarkdown(result, exportMeta);

  await mkdir(opts.outDir, { recursive: true });
  const jsonAbs = path.join(opts.outDir, `${stem}.json`);
  const mdAbs = path.join(opts.outDir, `${stem}.md`);
  await Promise.all([
    writeFile(jsonAbs, `${JSON.stringify(safeBundle, null, 2)}\n`, 'utf8'),
    writeFile(mdAbs, markdown, 'utf8'),
  ]);

  const summary = summarizeCompiledScript(result.script);
  const relJson = path.relative(ROOT_DIR, jsonAbs).replaceAll('\\', '/');
  const relMd = path.relative(ROOT_DIR, mdAbs).replaceAll('\\', '/');

  const cov = result.anchorCoverage ?? null;
  const covLine = cov
    ? `${cov.covered}/${cov.total} (${(cov.ratio * 100).toFixed(1)}%, ref=${cov.referenced}, skip=${cov.skipped})`
    : '-';
  console.log('\n========== [pg:eval] 评测完成 ==========');
  console.log(
    `Floor #${opts.floor} | mode=${result.mode} | writeMode=${result.writeMode} | model=${result.model} | latency=${result.latencyMs}ms`,
  );
  console.log(
    `Turns=${result.modelTurns} | ToolCalls=${result.toolCallCount} (zeroHit=${result.zeroHitToolCalls ?? 0}) | Batches=[${(result.batchSizes ?? []).join(',')}] | Repaired=${result.repaired} | Truncated=${result.truncated} | finishReasons=${result.finishReasons.join('->')}`,
  );
  console.log(
    `Anchors: ${covLine}${cov?.missingRanges?.length ? ` | missing=${cov.missingRanges.slice(0, 6).join(',')}` : ''}`,
  );
  console.log(
    `Tokens: prompt=${result.usage.promptTokens} (hit=${result.usage.cacheHitTokens} / ${result.usage.cacheHitRate}%) | completion=${result.usage.completionTokens} (reasoning=${result.usage.reasoningTokens})`,
  );
  console.log(
    `Lines: ${result.stats.lines} (accepted=${result.stats.accepted}, rejected=${result.stats.rejected}, degraded=${result.stats.degraded}) | Ops=${summary.totalOps}`,
  );
  console.log(
    `Stage: bgChanges=${summary.bgChanges} (unique=${summary.uniqueBgs.length}) | actorEnter=${summary.actorEnterCount} (unique=${summary.uniquePortraits.length}) | pose=${summary.actorPoseCount} | exit=${summary.actorExitCount}`,
  );
  console.log(
    `Audio/UI: bgm=${summary.bgmChanges} (unique=${summary.uniqueBgms.length}) | sfx=${summary.sfxCount} | location=${summary.locationCount} | decision=${summary.decisionCount} | fx=${summary.fxCount}`,
  );
  console.log(
    `Guards: playerPortraitBlocked=${result.playerPortraitBlockedCount} | warnings=${result.warnings.length} | infos=${result.infos.length}`,
  );
  console.log(`Exported JSON: ${relJson}`);
  console.log(`Exported MD:   ${relMd}`);
}

main().catch((err) => {
  console.error(`[pg:eval] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
