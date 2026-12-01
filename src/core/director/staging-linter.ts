/**
 * 独立批级演出审查与流式前返工门禁模块（纯逻辑、零 DOM / 宿主依赖）：
 * - 统一管理「Error 级格式/结构硬校验（始终生效）」与「Warning 级实验性演出体验审查（默认关闭）」；
 * - 严守「仅拦截直接影响观感且可被机器确定性判定的硬缺陷」原则：
 *   - 绝不禁止非对称站位（如 0+1 / 1+2 贴近、单人靠边让路/击退等合法空间叙事）；
 *   - 仅在开启 `enableExperimentalWarnings` 时因 Warning 触发至多 1 轮 KV-Cache 复用返工；
 *   - 采用 `isStrictlyBetterRevision` 严格单调防退化护栏：返工后得分必须严格下降且不新增 Error、不丢失行覆盖，否则无损回退初稿。
 */

import type { CompileAnnotationsResult } from '../compile/from-annotations';
import type { StageOp } from '../ir/schema';
import { formatLineId, type ProseLine } from './block-pretagger';

export type StagingLintSeverity = 'error' | 'warning';

export type StagingLintCode =
  | 'E1_EMPTY_OUTPUT'
  | 'E2_JSONL_PARSE_REJECTED'
  | 'E3_STRUCTURAL_ERRORS'
  | 'W1_UNCLOSED_PERSISTENT_STATE'
  | 'W2_FROZEN_STAGE'
  | 'W3_MISSING_SOURCE_LINES'
  | 'W4_DROPPED_PRESET_OR_ASSET'
  | 'W5_UNCLOSED_ITALIC_ASTERISK';

export interface StagingLintIssue {
  readonly code: StagingLintCode;
  readonly severity: StagingLintSeverity;
  readonly slice?: number;
  readonly rule: string;
  readonly message: string;
  readonly suggestion: string;
}

export interface StagingLintReport {
  readonly errors: readonly StagingLintIssue[];
  readonly warnings: readonly StagingLintIssue[];
  readonly issues: readonly StagingLintIssue[];
  /** 加权缺陷分（Error 权重远高于 Warning，0 表示零缺陷）。 */
  readonly score: number;
  /** 是否应触发流式前定向返工（Error 始终触发；Warning 仅当 enableExperimentalWarnings=true 时触发）。 */
  readonly shouldRevise: boolean;
  /** 触发返工的最高级别原因。 */
  readonly reviseReason: 'none' | 'error' | 'warning';
  /** 供模型 1 轮自修使用的精简中文反馈（当 `shouldRevise === false` 时为空字符串）。 */
  readonly feedbackPrompt: string;
}

export interface LintDirectorBatchInput {
  readonly compiled: CompileAnnotationsResult;
  /** 可选本批期望覆盖的原文自然段（用于检测非分隔符原文行号漏演）。 */
  readonly expectedLines?: readonly ProseLine[];
  /** 是否为本楼最后一批（或单阶段整楼）；末批结束时持久锁屏状态未关闭才判定泄露。 */
  readonly isFinalBatch?: boolean;
  /** 实验性开关：是否允许 Warning 触发流式前返工（默认 `false`）。 */
  readonly enableExperimentalWarnings?: boolean;
  /** 连续无变化舞台僵死告警阈值（默认 14 拍连续对白/旁白）。 */
  readonly frozenStageMinBeats?: number;
  /** 批次行号范围标签（用于反馈提示，如 `L001..L048`）。 */
  readonly lineRangeLabel?: string;
}

export const DEFAULT_FROZEN_STAGE_MIN_BEATS = 14;
const PERSISTENT_EFFECT_MAX_UNCLOSED_SLICES = 8;
const SEPARATOR_LINE_RE = /^\s*(?:---+|===+|\*\*\*+|\.{3,}|…+)\s*$/u;

const ISSUE_WEIGHTS: Readonly<Record<StagingLintCode, number>> = {
  E1_EMPTY_OUTPUT: 100,
  E2_JSONL_PARSE_REJECTED: 40,
  E3_STRUCTURAL_ERRORS: 35,
  W1_UNCLOSED_PERSISTENT_STATE: 15,
  W2_FROZEN_STAGE: 12,
  W3_MISSING_SOURCE_LINES: 10,
  W4_DROPPED_PRESET_OR_ASSET: 8,
  W5_UNCLOSED_ITALIC_ASTERISK: 6,
};

/** 统计文本中孤立未闭合的单星号 `*` 数量（忽略 `**` 粗体成对标记与 `\*` 转义）。 */
export function hasUnclosedItalicAsterisk(text: string): boolean {
  if (!text.includes('*')) return false;
  let singleStars = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch !== '*') continue;
    let runLen = 1;
    while (i + runLen < text.length && text[i + runLen] === '*') {
      runLen += 1;
    }
    // 偶数个连续 `*`（如 `**` 粗体）不计入斜体单星号；奇数个（`*` 或 `***`）贡献 1 个斜体切换
    if (runLen % 2 === 1) {
      singleStars += 1;
    }
    i += runLen - 1;
  }
  return singleStars % 2 === 1;
}

/** 判定单个 StageOp 是否属于有效的视觉/听觉舞台调度变化（不含纯发言焦点高亮 `actor.focus`）。 */
function isStageActivityOp(op: StageOp): boolean {
  switch (op.op) {
    case 'stage.background':
    case 'stage.backgroundTween':
    case 'stage.largeBg':
    case 'stage.largeBgTween':
    case 'stage.image':
    case 'stage.imageTween':
    case 'stage.imageRotate':
    case 'stage.cgItem':
    case 'stage.cutin':
    case 'stage.interlude':
    case 'stage.itemShow':
    case 'stage.itemHide':
    case 'stage.bgEffect':
    case 'stage.effect':
    case 'actor.enter':
    case 'actor.exit':
    case 'actor.pose':
    case 'actor.action':
    case 'camera.shake':
    case 'camera.zoom':
    case 'camera.effect':
    case 'camera.focusout':
    case 'screen.fade':
    case 'screen.flash':
    case 'screen.blocker':
    case 'screen.curtain':
    case 'audio.bgm':
    case 'audio.stopBgm':
    case 'audio.bgmVolume':
    case 'audio.sfx':
    case 'audio.stopSfx':
    case 'audio.sfxVolume':
    case 'ui.location':
    case 'flow.decision':
      return true;
    default:
      return false;
  }
}

function getOrderedSlices(compiled: CompileAnnotationsResult): number[] {
  return Object.keys(compiled.sliceToOpRange)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

/**
 * 对单批（或单阶段整楼）编译结果执行确定性 Error + Warning 审查。
 */
export function lintDirectorBatch(input: LintDirectorBatchInput): StagingLintReport {
  const { compiled } = input;
  const enableExperimentalWarnings = input.enableExperimentalWarnings === true;
  const isFinalBatch = input.isFinalBatch ?? true;
  const frozenStageMinBeats = Math.max(
    4,
    Math.trunc(input.frozenStageMinBeats ?? DEFAULT_FROZEN_STAGE_MIN_BEATS),
  );

  const errors: StagingLintIssue[] = [];
  const warnings: StagingLintIssue[] = [];

  // =========================================================================
  // 1. Error 级硬校验（始终生效：空输出 / JSONL 语法拒绝 / 结构化硬错）
  // =========================================================================
  if (compiled.stats.accepted === 0 || compiled.script.ops.length === 0) {
    errors.push({
      code: 'E1_EMPTY_OUTPUT',
      severity: 'error',
      rule: 'empty_output',
      message: `本批编译后仅有 ${compiled.stats.accepted} 条有效 JSONL 行、${compiled.script.ops.length} 条舞台指令（空输出或全部格式非法）`,
      suggestion:
        '请严格逐行输出合法扁平 JSONL（每行一个 JSON 对象，不含 Markdown 代码围栏与解释文字）。',
    });
  }

  if (compiled.stats.rejected > 0) {
    const parseDetails = compiled.warnings
      .filter((w) => /(?:第\s*\d+\s*行|JSON|解析失败|缺少|非法\s*op)/u.test(w))
      .slice(0, 4);
    errors.push({
      code: 'E2_JSONL_PARSE_REJECTED',
      severity: 'error',
      rule: 'jsonl_parse_rejected',
      message:
        parseDetails.length > 0
          ? `共有 ${compiled.stats.rejected} 行 JSONL 格式非法被丢弃：${parseDetails.join('；')}`
          : `共有 ${compiled.stats.rejected} 行 JSONL 格式非法被编译器丢弃`,
      suggestion: '修复上述语法错误或非法字段，确保每行都是完整且可解析的单个 JSON 对象。',
    });
  }

  if (compiled.structuralErrors.length > 0) {
    const samples = compiled.structuralErrors.slice(0, 4).join('；');
    errors.push({
      code: 'E3_STRUCTURAL_ERRORS',
      severity: 'error',
      rule: 'structural_errors',
      message: `检测到 ${compiled.structuralErrors.length} 项结构错误：${samples}`,
      suggestion: '按报错修正结构（如表情必须写在 actors[] 成员内，禁止写在拍顶层 emotion 字段）。',
    });
  }

  // =========================================================================
  // 2. Warning 级体验审查（始终记入报告，但仅在实验开关开启时触发返工）
  // =========================================================================
  const orderedSlices = getOrderedSlices(compiled);
  const ops = compiled.script.ops;

  // W1: 持久锁屏/晃动/精神冲击状态未闭合
  let dimOpenSlice: number | null = null;
  let dimLeakReported = false;
  let rumbleOpenSlice: number | null = null;
  let rumbleSlicesElapsed = 0;
  let rumbleLeakReported = false;
  let mindShockOpenSlice: number | null = null;
  let mindShockSlicesElapsed = 0;
  let mindShockLeakReported = false;

  // W2: 连续长段对白/旁白舞台完全僵死
  let frozenRunCount = 0;
  let frozenRunStartSlice: number | null = null;
  let frozenReported = false;

  // W5: 跨拍撕裂的单星号斜体
  const brokenItalicSlices: number[] = [];

  for (const slice of orderedSlices) {
    const range = compiled.sliceToOpRange[slice];
    if (range === undefined) continue;
    const sliceOps = ops.slice(range.start, range.end);

    let hasBackgroundReset = false;
    let openedDimInSlice = false;
    let closedDimInSlice = false;
    let openedRumbleInSlice = false;
    let closedRumbleInSlice = false;
    let openedMindShockInSlice = false;
    let closedMindShockInSlice = false;
    let hasSpokenDialogue = false;
    let hasDialogueOrNarration = false;
    let hasStageActivity = false;
    let sliceHasBrokenItalic = false;

    for (const op of sliceOps) {
      if (isStageActivityOp(op)) {
        hasStageActivity = true;
      }

      if (op.op === 'stage.background') {
        hasBackgroundReset = true;
      } else if (op.op === 'screen.blocker') {
        if (op.a <= 0.001) {
          closedDimInSlice = true;
          openedDimInSlice = false;
        } else if (op.r <= 0.05 && op.g <= 0.05 && op.b <= 0.05 && op.a >= 0.4) {
          // 仅监测高遮光度黑色独白暗幕（不误伤温和氛围染色 env.tint a <= 0.35）
          openedDimInSlice = true;
          closedDimInSlice = false;
        }
      } else if (op.op === 'camera.shake') {
        if (op.stop === true) {
          closedRumbleInSlice = true;
          openedRumbleInSlice = false;
        } else if (op.fadeOut === false && op.durationMs >= 3000) {
          openedRumbleInSlice = true;
          closedRumbleInSlice = false;
        }
      } else if (op.op === 'camera.effect') {
        const isShock = op.effect === 'colorinverse' || op.effect === 'chaos';
        if (isShock && op.amount > 0 && op.keep !== false) {
          openedMindShockInSlice = true;
          closedMindShockInSlice = false;
        } else if (op.amount <= 0 || op.keep === false) {
          closedMindShockInSlice = true;
          openedMindShockInSlice = false;
        }
      } else if (op.op === 'text.say') {
        hasSpokenDialogue = true;
        hasDialogueOrNarration = true;
        if (hasUnclosedItalicAsterisk(op.text)) {
          sliceHasBrokenItalic = true;
        }
      } else if (op.op === 'text.narrate') {
        hasDialogueOrNarration = true;
        if (hasUnclosedItalicAsterisk(op.text)) {
          sliceHasBrokenItalic = true;
        }
      }
    }

    // 处理背景硬切对上一场持久状态的自然重置
    if (hasBackgroundReset && !openedDimInSlice) {
      dimOpenSlice = null;
    }
    if (hasBackgroundReset && !openedRumbleInSlice) {
      rumbleOpenSlice = null;
      rumbleSlicesElapsed = 0;
    }
    if (hasBackgroundReset && !openedMindShockInSlice) {
      mindShockOpenSlice = null;
      mindShockSlicesElapsed = 0;
    }

    // W1-a: 独白暗幕开启后未调用 monologue.dim_close 就恢复普通角色说话
    if (
      dimOpenSlice !== null &&
      !closedDimInSlice &&
      !openedDimInSlice &&
      hasSpokenDialogue &&
      !dimLeakReported
    ) {
      dimLeakReported = true;
      warnings.push({
        code: 'W1_UNCLOSED_PERSISTENT_STATE',
        severity: 'warning',
        slice,
        rule: 'unclosed_monologue_dim',
        message: `第 ${dimOpenSlice} 拍开启的独白暗幕（monologue.dim_open）未关闭即在第 ${slice} 拍切回常规角色对话，画面将持续被黑幕压暗`,
        suggestion: `在回到常规对话前（或第 ${slice} 拍）追加 preset:"monologue.dim_close" 撤除暗幕。`,
      });
    }

    if (closedDimInSlice) {
      dimOpenSlice = null;
    } else if (openedDimInSlice) {
      dimOpenSlice = slice;
    }

    if (closedRumbleInSlice) {
      rumbleOpenSlice = null;
      rumbleSlicesElapsed = 0;
    } else if (openedRumbleInSlice) {
      rumbleOpenSlice = slice;
      rumbleSlicesElapsed = 0;
    } else if (rumbleOpenSlice !== null) {
      rumbleSlicesElapsed += 1;
      if (rumbleSlicesElapsed >= PERSISTENT_EFFECT_MAX_UNCLOSED_SLICES && !rumbleLeakReported) {
        rumbleLeakReported = true;
        warnings.push({
          code: 'W1_UNCLOSED_PERSISTENT_STATE',
          severity: 'warning',
          slice: rumbleOpenSlice,
          rule: 'unclosed_camera_rumble',
          message: `第 ${rumbleOpenSlice} 拍开启的持续地震晃动（camera.rumble_start）已连续 ${rumbleSlicesElapsed} 拍未停止`,
          suggestion: '震动结束后请调用 preset:"camera.rumble_stop" 恢复稳定镜头。',
        });
      }
    }

    if (closedMindShockInSlice) {
      mindShockOpenSlice = null;
      mindShockSlicesElapsed = 0;
    } else if (openedMindShockInSlice) {
      mindShockOpenSlice = slice;
      mindShockSlicesElapsed = 0;
    } else if (mindShockOpenSlice !== null) {
      mindShockSlicesElapsed += 1;
      if (
        mindShockSlicesElapsed >= PERSISTENT_EFFECT_MAX_UNCLOSED_SLICES &&
        !mindShockLeakReported
      ) {
        mindShockLeakReported = true;
        warnings.push({
          code: 'W1_UNCLOSED_PERSISTENT_STATE',
          severity: 'warning',
          slice: mindShockOpenSlice,
          rule: 'unclosed_mind_shock',
          message: `第 ${mindShockOpenSlice} 拍开启的精神冲击滤镜（state.mind_shock）已连续 ${mindShockSlicesElapsed} 拍未恢复`,
          suggestion:
            '情绪平复或转场时请调用 preset:{name:"state.mind_shock",mode:"off"} 恢复画面色彩。',
        });
      }
    }

    // W2: 连续长段无任何视觉/听觉调度（立绘/镜头/音效全僵死）
    if (hasDialogueOrNarration && !hasStageActivity) {
      if (frozenRunCount === 0) {
        frozenRunStartSlice = slice;
      }
      frozenRunCount += 1;
      if (frozenRunCount === frozenStageMinBeats && !frozenReported) {
        frozenReported = true;
        warnings.push({
          code: 'W2_FROZEN_STAGE',
          severity: 'warning',
          slice: frozenRunStartSlice ?? slice,
          rule: 'frozen_stage_long_run',
          message: `自第 ${frozenRunStartSlice ?? slice} 拍起已连续 ${frozenRunCount} 拍对白/旁白没有任何立绘表情、动作、镜效、切景或音效变化，画面长期静止`,
          suggestion:
            '请结合剧情情绪与动作适当穿插角色换表情（actors[].emotion）、微动作预设（actor.nod/lean_in/step_back 等）或恰当 SFX，避免长段木桩对白。',
        });
      }
    } else if (hasStageActivity) {
      frozenRunCount = 0;
      frozenRunStartSlice = null;
    }

    if (sliceHasBrokenItalic) {
      brokenItalicSlices.push(slice);
    }
  }

  // W1-b: 末批结束时持久锁屏状态仍未闭合
  if (isFinalBatch) {
    if (dimOpenSlice !== null && !dimLeakReported) {
      warnings.push({
        code: 'W1_UNCLOSED_PERSISTENT_STATE',
        severity: 'warning',
        slice: dimOpenSlice,
        rule: 'unclosed_monologue_dim_at_end',
        message: `第 ${dimOpenSlice} 拍开启的独白暗幕（monologue.dim_open）至本楼结束仍未关闭`,
        suggestion: '请在独白结束拍调用 preset:"monologue.dim_close" 收尾，避免终态黑幕锁屏。',
      });
    }
    if (rumbleOpenSlice !== null && !rumbleLeakReported) {
      warnings.push({
        code: 'W1_UNCLOSED_PERSISTENT_STATE',
        severity: 'warning',
        slice: rumbleOpenSlice,
        rule: 'unclosed_camera_rumble_at_end',
        message: `第 ${rumbleOpenSlice} 拍开启的持续震动（camera.rumble_start）至本楼结束仍未停止`,
        suggestion: '请在震动结束后追加 preset:"camera.rumble_stop"。',
      });
    }
    if (mindShockOpenSlice !== null && !mindShockLeakReported) {
      warnings.push({
        code: 'W1_UNCLOSED_PERSISTENT_STATE',
        severity: 'warning',
        slice: mindShockOpenSlice,
        rule: 'unclosed_mind_shock_at_end',
        message: `第 ${mindShockOpenSlice} 拍开启的精神冲击滤镜（state.mind_shock）至本楼结束仍未恢复`,
        suggestion: '请在冲击结束后追加 preset:{name:"state.mind_shock",mode:"off"}。',
      });
    }
  }

  // W3: 本批非分隔符原文行号漏演（仅在传入 expectedLines 且模型使用了 sourceLines 标注时检测）
  if (input.expectedLines !== undefined && input.expectedLines.length > 0) {
    const coveredSet = new Set(compiled.coveredLines);
    const missingLineNums: number[] = [];
    for (const line of input.expectedLines) {
      if (coveredSet.has(line.lineNumber)) continue;
      if (SEPARATOR_LINE_RE.test(line.text)) continue;
      missingLineNums.push(line.lineNumber);
    }
    if (missingLineNums.length > 0 && compiled.stats.accepted > 0) {
      const preview = missingLineNums
        .slice(0, 8)
        .map((n) => formatLineId(n))
        .join(', ');
      warnings.push({
        code: 'W3_MISSING_SOURCE_LINES',
        severity: 'warning',
        rule: 'missing_source_lines',
        message: `本批共有 ${missingLineNums.length} 行原文未标注 sourceLines 或被漏演：${preview}${missingLineNums.length > 8 ? ' 等' : ''}`,
        suggestion: '请补齐缺失行号对应的正文节拍，并在每拍准确填写 sourceLines 数组（如 [12]）。',
      });
    }
  }

  // W4: 未知演出预设名或预设引用的立绘不在白名单而被丢弃
  const droppedPresetWarnings = compiled.warnings.filter((w) =>
    /(?:未知演出预设|preset 格式非法|预设 "[^"]+" 立绘 id)/u.test(w),
  );
  if (droppedPresetWarnings.length > 0) {
    warnings.push({
      code: 'W4_DROPPED_PRESET_OR_ASSET',
      severity: 'warning',
      rule: 'dropped_preset_or_asset',
      message: `检测到 ${droppedPresetWarnings.length} 处演出预设或预设立绘无效被丢弃：${droppedPresetWarnings.slice(0, 3).join('；')}`,
      suggestion:
        '请仅使用效果器手册中登记的合法预设名，并为 comm.call_open / state.cutin_show 填写通告单中已核验的立绘 ID。',
    });
  }

  // W5: 单拍内未闭合的斜体星号 `*`
  if (brokenItalicSlices.length > 0) {
    const slicePreview = brokenItalicSlices.slice(0, 6).join(', ');
    const firstBrokenSlice = brokenItalicSlices[0];
    warnings.push({
      code: 'W5_UNCLOSED_ITALIC_ASTERISK',
      severity: 'warning',
      ...(firstBrokenSlice === undefined ? {} : { slice: firstBrokenSlice }),
      rule: 'unclosed_italic_asterisk',
      message: `第 ${slicePreview} 拍正文存在未成对闭合的斜体星号 "*"（共 ${brokenItalicSlices.length} 拍）`,
      suggestion:
        '拆拍输出 *斜体* 段落时，请确保每一拍内部的 *...* 各自闭合，切勿把成对星号撕裂到不同拍中。',
    });
  }

  const issues: StagingLintIssue[] = [...errors, ...warnings];
  let score = 0;
  for (const issue of issues) {
    score += ISSUE_WEIGHTS[issue.code];
  }
  // 额外按实际拒绝行/结构错误数量微调权重，让「减少部分报错」也能被严格单调判定识别
  score += Math.min(20, compiled.stats.rejected) * 5;
  score += Math.min(20, compiled.structuralErrors.length) * 5;
  score += Math.min(10, droppedPresetWarnings.length) * 2;
  score += Math.min(10, brokenItalicSlices.length);

  const hasErrors = errors.length > 0;
  const hasActionableWarnings = enableExperimentalWarnings && warnings.length > 0;
  const shouldRevise = hasErrors || hasActionableWarnings;
  const reviseReason: StagingLintReport['reviseReason'] = hasErrors
    ? 'error'
    : hasActionableWarnings
      ? 'warning'
      : 'none';

  const feedbackPrompt = shouldRevise
    ? buildStagingRevisionUserPrompt(
        {
          errors,
          warnings: enableExperimentalWarnings ? warnings : [],
        },
        input.lineRangeLabel,
      )
    : '';

  return {
    errors,
    warnings,
    issues,
    score,
    shouldRevise,
    reviseReason,
    feedbackPrompt,
  };
}

/** 生成精简、可操作的单轮返工反馈提示（保留完整前缀以 100% 命中 KV Cache）。 */
export function buildStagingRevisionUserPrompt(
  report: {
    readonly errors: readonly StagingLintIssue[];
    readonly warnings: readonly StagingLintIssue[];
  },
  lineRangeLabel?: string,
): string {
  const lines: string[] = [
    lineRangeLabel
      ? `[审查反馈 · 请修正本批（${lineRangeLabel}）以下问题后重新输出完整扁平 JSONL]`
      : '[审查反馈 · 请修正本批以下问题后重新输出完整扁平 JSONL]',
  ];
  for (const err of report.errors) {
    lines.push(`- [ERROR:${err.code}] ${err.message} → ${err.suggestion}`);
  }
  for (const warn of report.warnings) {
    lines.push(`- [WARNING:${warn.code}] ${warn.message} → ${warn.suggestion}`);
  }
  lines.push(
    '要求：仅修正上述问题并完整保留本批全部正文与既有合法调度，直接输出纯 JSONL（每行一个 JSON 对象，勿包代码围栏或解释文字）。',
  );
  return lines.join('\n');
}

/**
 * 严格单调防退化采用护栏：
 * 仅当返工稿有效拍 > 0、Error 数不增加、总缺陷分严格下降且行覆盖数不退化时，才采用返工稿；
 * 否则静默保留初稿继续流式播放，确保返工永不劣化最终体验。
 */
export function isStrictlyBetterRevision(
  beforeReport: StagingLintReport,
  afterReport: StagingLintReport,
  beforeCompiled: CompileAnnotationsResult,
  afterCompiled: CompileAnnotationsResult,
): boolean {
  if (afterCompiled.stats.accepted === 0 || afterCompiled.script.ops.length === 0) {
    return false;
  }
  // 若初稿为空输出而返工稿产出了有效拍，直接采用
  if (beforeCompiled.stats.accepted === 0 || beforeCompiled.script.ops.length === 0) {
    return true;
  }
  if (afterReport.errors.length > beforeReport.errors.length) {
    return false;
  }
  if (afterReport.score >= beforeReport.score) {
    return false;
  }
  if (
    beforeCompiled.coveredLines.length > 0 &&
    afterCompiled.coveredLines.length < beforeCompiled.coveredLines.length
  ) {
    return false;
  }
  return true;
}
