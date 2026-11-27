/**
 * Agent 原生类文件只读检索工具（Spec v2 §4.4，纯内存、零磁盘 IO、确定性排序）：
 * - 虚拟只读文件系统挂载：
 *   - `/chat/index`                当前聊天楼层索引清单
 *   - `/chat/floor_<N>.txt`        单楼经预分类截断后的只读文本（硬限每楼 ≤ 260 字，单次导演最多读 1 次聊天楼层）
 *   - `/catalog/characters.tsv`    全量去重角色实体与多形态立绘包表
 *   - `/catalog/backgrounds.tsv`   全量场景背景语义表（1,081 完整标签与关键词）
 *   - `/catalog/bgm.tsv`           全量 BGM 情绪与强度表
 *   - `/docs/effectors.md`         全效果器详版参数手册
 * - 提供 `vfs_ls` / `vfs_read` / `vfs_grep` 三个通用 OpenAI Tool 及硬防膨胀执行器。
 */

import type { DirectorCatalogBundle } from './catalog-adapter';
import { FULL_EFFECTOR_PLAYBOOK_MD } from './effector-playbook';

export interface VfsChatFloorInput {
  readonly mesId: number;
  readonly isUser: boolean;
  readonly speaker: string;
  readonly text: string;
}

export interface DirectorVfs {
  readonly files: Readonly<Record<string, string>>;
  readonly directories: Readonly<Record<string, readonly string[]>>;
}

export interface VfsToolExecutionState {
  chatFloorReads: number;
}

export interface VfsOpenAiToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: 'vfs_ls' | 'vfs_read' | 'vfs_grep';
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export type VfsToolRunResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string };

const MAX_CHAT_FLOOR_CHARS = 260;
const MAX_CHAT_READ_CALLS_PER_RUN = 1;
const MAX_CHAT_READ_TOTAL_CHARS = 900;
const MAX_READ_LINES = 40;
const MAX_READ_CHARS = 1800;
const DEFAULT_GREP_LIMIT = 8;
const MAX_GREP_LIMIT = 15;

export const VFS_OPENAI_TOOLS: readonly VfsOpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'vfs_ls',
      description: '列出只读虚拟文件目录内容。可用目录：/、/chat、/catalog、/docs。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '目录路径，如 "/"、"/chat"、"/catalog"、"/docs"',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'vfs_read',
      description:
        '分页读取虚拟文件内容（如 /docs/effectors.md、/chat/index 或 /chat/floor_<N>.txt）。注意：读取 /chat/floor_* 每楼最多调用 1 次且自动截断。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '虚拟文件路径，如 "/chat/floor_5.txt" 或 "/docs/effectors.md"',
          },
          startLine: {
            type: 'integer',
            minimum: 1,
            description: '起始行号（从 1 开始，默认 1）',
          },
          lineCount: {
            type: 'integer',
            minimum: 1,
            maximum: 40,
            description: '读取行数（默认 25，上限 40）',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'vfs_grep',
      description:
        '按关键词在全量资产表（/catalog/characters.tsv、/catalog/backgrounds.tsv、/catalog/bgm.tsv）或近邻聊天（/chat）中快速检索匹配行。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              '目标文件或目录路径，如 "/catalog/characters.tsv"、"/catalog/backgrounds.tsv"、"/catalog/bgm.tsv" 或 "/chat"',
          },
          pattern: {
            type: 'string',
            description: '检索关键词（空格分隔多个关键词表示同时匹配，大小写不敏感）',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 15,
            description: '最多返回条数（默认 8，上限 15）',
          },
        },
        required: ['path', 'pattern'],
        additionalProperties: false,
      },
    },
  },
];

function truncateFloorExcerpt(raw: string, maxChars: number): string {
  const compact = raw.replace(/\s+/gu, ' ').trim();
  if (compact.length <= maxChars) {
    return compact;
  }
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(20, maxChars - head - 5);
  return `${compact.slice(0, head)} ... ${compact.slice(-tail)}`;
}

function normalizeVfsPath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/gu, '/');
  if (trimmed.length === 0 || trimmed === '/') return '/';
  const withLead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLead.endsWith('/') ? withLead.slice(0, -1) : withLead;
}

/** 基于内存目录与可选前序聊天楼层，零 IO 构建确定性只读 VFS。 */
export function buildDirectorVfs(options: {
  readonly bundle: DirectorCatalogBundle;
  readonly recentFloors?: readonly VfsChatFloorInput[];
  readonly currentMesId?: number | null;
}): DirectorVfs {
  const files: Record<string, string> = {};

  // 1. /catalog/characters.tsv（已过滤 visualDuplicateOf 冗余包）
  const charRows: string[] = ['entityId\tname\tpackId\tstateLabel\taliases'];
  for (const entity of options.bundle.entities) {
    const aliasText = entity.aliases.slice(0, 6).join(',');
    for (const pack of entity.packs) {
      if (pack.visualDuplicateOf !== undefined) {
        continue;
      }
      charRows.push(
        `${entity.entityId}\t${entity.name}\t${pack.packId}\t${pack.stateLabel}\t${aliasText}`,
      );
    }
  }
  files['/catalog/characters.tsv'] = charRows.join('\n');

  // 2. /catalog/backgrounds.tsv（全量 1,081 语义标签与关键词）
  const bgRows: string[] = ['id\tregion\tsetting\ttime\tlabel\tkeywords'];
  for (const bg of options.bundle.backgrounds) {
    const setting = bg.indoor === true ? 'indoor' : bg.indoor === false ? 'outdoor' : '';
    const kw = bg.keywords
      .filter((k) => k !== bg.id)
      .slice(0, 8)
      .join(',');
    bgRows.push(
      `${bg.id}\t${bg.region ?? ''}\t${setting}\t${bg.timeOfDay ?? ''}\t${bg.label}\t${kw}`,
    );
  }
  files['/catalog/backgrounds.tsv'] = bgRows.join('\n');

  // 3. /catalog/bgm.tsv
  const bgmRows: string[] = ['key\tmood\tregion\tintensity\tdisplayName'];
  for (const bgm of options.bundle.bgms) {
    bgmRows.push(
      `${bgm.key}\t${bgm.mood.slice(0, 5).join(',')}\t${bgm.region ?? ''}\t${bgm.intensity}\t${bgm.displayName ?? ''}`,
    );
  }
  files['/catalog/bgm.tsv'] = bgmRows.join('\n');

  // 4. /docs/effectors.md
  files['/docs/effectors.md'] = FULL_EFFECTOR_PLAYBOOK_MD;

  // 5. /chat/*（严格只读，仅包含 currentMesId 之前的最近 10 楼）
  const priorFloors = (options.recentFloors ?? [])
    .filter(
      (f) =>
        options.currentMesId === undefined ||
        options.currentMesId === null ||
        f.mesId < options.currentMesId,
    )
    .slice(-10);

  const chatEntries: string[] = ['/chat/index'];
  const indexRows: string[] = ['mesId\trole\tspeaker\tchars\texcerpt'];
  for (const floor of priorFloors) {
    const role = floor.isUser ? 'user' : 'assistant';
    const path = `/chat/floor_${floor.mesId}.txt`;
    const excerpt = truncateFloorExcerpt(floor.text, MAX_CHAT_FLOOR_CHARS);
    files[path] = `#${floor.mesId} [${role}] ${floor.speaker}\n${excerpt}`;
    chatEntries.push(path);
    indexRows.push(
      `${floor.mesId}\t${role}\t${floor.speaker}\t${floor.text.length}\t${excerpt.slice(0, 48)}`,
    );
  }
  files['/chat/index'] = indexRows.join('\n');

  const directories: Record<string, readonly string[]> = {
    '/': ['/chat', '/catalog', '/docs'],
    '/chat': chatEntries,
    '/catalog': ['/catalog/characters.tsv', '/catalog/backgrounds.tsv', '/catalog/bgm.tsv'],
    '/docs': ['/docs/effectors.md'],
  };

  return { files, directories };
}

export function createVfsToolExecutionState(): VfsToolExecutionState {
  return { chatFloorReads: 0 };
}

export function isVfsToolName(name: string): name is 'vfs_ls' | 'vfs_read' | 'vfs_grep' {
  return name === 'vfs_ls' || name === 'vfs_read' || name === 'vfs_grep';
}

export function runVfsTool(
  name: 'vfs_ls' | 'vfs_read' | 'vfs_grep',
  rawArgs: unknown,
  vfs: DirectorVfs,
  state: VfsToolExecutionState,
): VfsToolRunResult {
  if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, error: '工具参数必须为 JSON 对象' };
  }
  const args = rawArgs as Record<string, unknown>;

  if (name === 'vfs_ls') {
    const target = normalizeVfsPath(typeof args.path === 'string' ? args.path : '/');
    const entries = vfs.directories[target];
    if (entries === undefined) {
      return {
        ok: false,
        error: `目录不存在：${target}（可用目录：/、/chat、/catalog、/docs）`,
      };
    }
    return { ok: true, result: { path: target, entries } };
  }

  if (name === 'vfs_read') {
    const target = normalizeVfsPath(typeof args.path === 'string' ? args.path : '');
    const content = vfs.files[target];
    if (content === undefined) {
      return { ok: false, error: `文件不存在：${target}` };
    }
    const isChatFloor = /^\/chat\/floor_\d+\.txt$/u.test(target);
    if (isChatFloor) {
      if (state.chatFloorReads >= MAX_CHAT_READ_CALLS_PER_RUN) {
        return {
          ok: false,
          error: `已达单楼聊天历史读取上限（${MAX_CHAT_READ_CALLS_PER_RUN} 次），请基于已有上下文直接输出 JSONL`,
        };
      }
      state.chatFloorReads += 1;
    }

    const lines = content.split('\n');
    const startLine =
      typeof args.startLine === 'number' && Number.isFinite(args.startLine)
        ? Math.max(1, Math.trunc(args.startLine))
        : 1;
    const reqCount =
      typeof args.lineCount === 'number' && Number.isFinite(args.lineCount)
        ? Math.max(1, Math.trunc(args.lineCount))
        : 25;
    const lineCount = Math.min(reqCount, MAX_READ_LINES);
    const sliced = lines.slice(startLine - 1, startLine - 1 + lineCount);
    const charCap = isChatFloor ? MAX_CHAT_READ_TOTAL_CHARS : MAX_READ_CHARS;
    let body = sliced.join('\n');
    let truncated = startLine - 1 + lineCount < lines.length;
    if (body.length > charCap) {
      body = `${body.slice(0, charCap)}…(已截断)`;
      truncated = true;
    }
    return {
      ok: true,
      result: {
        path: target,
        startLine,
        totalLines: lines.length,
        truncated,
        content: body,
      },
    };
  }

  // vfs_grep
  const target = normalizeVfsPath(typeof args.path === 'string' ? args.path : '');
  const rawPattern = typeof args.pattern === 'string' ? args.pattern.trim() : '';
  if (rawPattern.length === 0) {
    return { ok: false, error: 'pattern 不能为空' };
  }
  const tokens = rawPattern
    .toLowerCase()
    .split(/\s+/u)
    .filter((t) => t.length > 0);
  const rawLimit =
    typeof args.limit === 'number' && Number.isFinite(args.limit)
      ? Math.trunc(args.limit)
      : DEFAULT_GREP_LIMIT;
  const limit = Math.max(1, Math.min(rawLimit, MAX_GREP_LIMIT));

  let candidatePaths: string[] = [];
  if (vfs.files[target] !== undefined) {
    candidatePaths = [target];
  } else if (vfs.directories[target] !== undefined) {
    candidatePaths = vfs.directories[target].filter((p) => vfs.files[p] !== undefined);
  } else {
    return { ok: false, error: `检索路径不存在：${target}` };
  }

  const matches: Array<{ path: string; line: number; text: string }> = [];
  for (const filePath of candidatePaths) {
    const content = vfs.files[filePath] ?? '';
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? '';
      // 跳过 TSV 表头行
      if (i === 0 && filePath.endsWith('.tsv')) continue;
      const lower = lineText.toLowerCase();
      if (tokens.every((tok) => lower.includes(tok))) {
        matches.push({
          path: filePath,
          line: i + 1,
          text: lineText.length > 220 ? `${lineText.slice(0, 220)}…` : lineText,
        });
        if (matches.length >= limit) {
          return {
            ok: true,
            result: { path: target, pattern: rawPattern, matches, truncated: true },
          };
        }
      }
    }
  }

  return { ok: true, result: { path: target, pattern: rawPattern, matches, truncated: false } };
}
