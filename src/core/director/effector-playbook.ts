/**
 * 全效果器提示词指导手册（Spec v2 §4.2，文本真源位于 `src/core/director/default-prompts.json`）：
 * - `COMPACT_EFFECTOR_PLAYBOOK`：内联进 100% 静态 System Prompt 的高信号导演法则（短小精准、保 KV Cache）；
 * - `FULL_EFFECTOR_PLAYBOOK_MD`：通过 VFS `/docs/effectors.md` 暴露给导演按需 `vfs_read` 的详版参数手册。
 * 纯常量、零 DOM / Node 依赖。
 */

import { DEFAULT_DIRECTOR_PROMPTS, joinPromptLines } from './default-prompts';

export const COMPACT_EFFECTOR_PLAYBOOK: string = joinPromptLines(
  DEFAULT_DIRECTOR_PROMPTS.playbooks.compact,
);

export const FULL_EFFECTOR_PLAYBOOK_MD: string = joinPromptLines(
  DEFAULT_DIRECTOR_PROMPTS.playbooks.fullMarkdown,
);
