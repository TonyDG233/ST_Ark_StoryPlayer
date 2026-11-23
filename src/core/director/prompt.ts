/**
 * 导演层提示词装配：纯函数、无时间/随机源，不包含任何具体章节名或角色名。
 * 提示词只描述检索与只读约束，绝不要求写入宿主状态。
 */

import { MAX_TOOL_TURNS, type ToolName } from './types';

export { MAX_TOOL_TURNS };

export type DirectorGear = 0 | 1;

export interface DirectorPromptInput {
  gear: DirectorGear;
  turn: number;
  hasToolResults: boolean;
  allowedAssets?: { backgrounds: string[]; portraits: string[]; bgms: string[] };
}

export interface DirectorPrompt {
  system: string;
  toolNames: ToolName[];
  userHint: string | null;
}

const TOOL_NAMES: readonly ToolName[] = [
  'search_characters',
  'search_backgrounds',
  'search_bgm',
  'search_cg',
  'query_context',
];

const GEAR_ZERO_SYSTEM =
  '你是旁路舞台导演。当前为 Gear 0：不进行任何检索，仅输出单行 JSONL 标注。' +
  '每行一个 JSON 对象，不得调用工具；只读旁路，不得修改或写入宿主状态。';

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function formatAllowed(values: readonly string[]): string {
  const sorted = sortedUnique(values);
  return sorted.length > 0 ? sorted.join('、') : '（空）';
}

function buildGearOneSystem(input: DirectorPromptInput): string {
  const lines = [
    '你是旁路舞台导演，为当前楼层产出单行 JSONL 舞台标注。',
    '检索策略：先调用工具确认角色、背景、BGM、CG 的候选 id，再给出最终标注。',
  ];
  const allowed = input.allowedAssets;
  if (allowed !== undefined) {
    lines.push(
      `可用素材白名单：背景 ${formatAllowed(allowed.backgrounds)}；` +
        `立绘 ${formatAllowed(allowed.portraits)}；BGM ${formatAllowed(allowed.bgms)}。`,
    );
  }
  lines.push(
    allowed !== undefined
      ? '只允许引用工具返回的 id 或上述白名单中的 id；不得虚构 id。'
      : '只允许引用工具返回的 id；不得虚构 id。',
  );
  lines.push('只读约束：不得修改或写入宿主状态，不得改写宿主消息。');
  if (input.hasToolResults) {
    lines.push('当前已有工具结果，最终标注只能引用工具结果中出现过的 id。');
  }
  return lines.join('\n');
}

export function buildDirectorPrompt(input: DirectorPromptInput): DirectorPrompt {
  if (input.gear === 0) {
    return { system: GEAR_ZERO_SYSTEM, toolNames: [], userHint: null };
  }

  const turn = Math.max(0, Math.trunc(input.turn));
  const system = buildGearOneSystem(input);
  if (turn >= MAX_TOOL_TURNS) {
    return {
      system,
      toolNames: [],
      userHint:
        `工具调用轮次已用尽（上限 ${MAX_TOOL_TURNS}），必须收敛为单行 JSONL 标注。` +
        buildRepairHint(1),
    };
  }
  return { system, toolNames: [...TOOL_NAMES], userHint: null };
}

/** attempt 0 无提示；attempt >= 1 给出确定性修复提示，最多列 3 个允许引用 id。 */
export function buildRepairHint(attempt: number, allowed?: readonly string[]): string {
  if (attempt <= 0) {
    return '';
  }
  const picks = (allowed ?? []).slice(0, 3);
  const allowedText = picks.length > 0 ? `允许引用：${picks.join('、')}。` : '';
  return (
    `修复提示（第 ${attempt} 次）：上次输出无法解析或未引用有效 id。` +
    `请仅输出单行 JSONL 标注。${allowedText}`
  );
}
