/**
 * 导演层提示词装配：纯函数、无时间/随机源，不包含任何具体章节名或角色名。
 * 提示词只描述检索与只读约束，绝不要求写入宿主状态。
 */

import { DEFAULT_DIRECTOR_PROMPTS, joinPromptLines, renderPromptTemplate } from './default-prompts';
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

const GEAR_ZERO_SYSTEM = joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.legacyPrompt.gearZeroSystem);

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function formatAllowed(values: readonly string[]): string {
  const sorted = sortedUnique(values);
  return sorted.length > 0 ? sorted.join('、') : '（空）';
}

function buildGearOneSystem(input: DirectorPromptInput): string {
  const lp = DEFAULT_DIRECTOR_PROMPTS.legacyPrompt;
  const lines = [lp.gearOneIntro, lp.gearOneStrategy];
  const allowed = input.allowedAssets;
  if (allowed !== undefined) {
    lines.push(
      renderPromptTemplate(lp.gearOneAllowedTemplate, {
        backgrounds: formatAllowed(allowed.backgrounds),
        portraits: formatAllowed(allowed.portraits),
        bgms: formatAllowed(allowed.bgms),
      }),
    );
  }
  lines.push(allowed !== undefined ? lp.gearOneWhitelistWithAllowed : lp.gearOneWhitelistOnlyTools);
  lines.push(lp.gearOneReadonly);
  if (input.hasToolResults) {
    lines.push(lp.gearOneHasToolResults);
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
        renderPromptTemplate(DEFAULT_DIRECTOR_PROMPTS.legacyPrompt.toolTurnsExhaustedTemplate, {
          maxTurns: MAX_TOOL_TURNS,
        }) + buildRepairHint(1),
    };
  }
  return { system, toolNames: [...TOOL_NAMES], userHint: null };
}

/** attempt 0 无提示；attempt >= 1 给出确定性修复提示，最多列 3 个允许引用 id。 */
export function buildRepairHint(attempt: number, allowed?: readonly string[]): string {
  if (attempt <= 0) {
    return '';
  }
  const lp = DEFAULT_DIRECTOR_PROMPTS.legacyPrompt;
  const picks = (allowed ?? []).slice(0, 3);
  const allowedText =
    picks.length > 0
      ? renderPromptTemplate(lp.repairHintAllowedPrefix, { items: picks.join('、') })
      : '';
  return renderPromptTemplate(lp.repairHintTemplate, { attempt, allowedText });
}
