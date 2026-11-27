/**
 * 导演默认提示词唯一真源加载器：
 * - 统一读取 `src/core/director/default-prompts.json`，提供多行数组 `.join('\n')` 与 `{{var}}` 确定性插值；
 * - 所有散落于 `compact-index.ts`、`effector-playbook.ts`、`vfs-tools.ts`、`prompt.ts`、
 *   `block-pretagger.ts`、`from-annotations.ts`、`browser-director.ts`、`director-runner.mjs`
 *   的提示词文案均只由此模块导出消费。
 */

import rawPrompts from './default-prompts.json';

export type DefaultDirectorPrompts = typeof rawPrompts;

export const DEFAULT_DIRECTOR_PROMPTS: DefaultDirectorPrompts = rawPrompts;

export function joinPromptLines(lines: readonly string[]): string {
  return lines.join('\n');
}

export function renderPromptTemplate(
  template: string | readonly string[],
  vars: Readonly<Record<string, string | number>> = {},
): string {
  const base = typeof template === 'string' ? template : template.join('\n');
  return base.replace(/\{\{([a-zA-Z0-9_]+)\}\}/gu, (match, key: string) => {
    const val = vars[key];
    return val === undefined ? match : String(val);
  });
}
