/**
 * Agent 原生类文件只读检索工具（Spec v2 升级版，纯内存、零磁盘 IO、及时释放）：
 * - 虚拟只读文件系统挂载：
 *   - `/chat/schema`               说明聊天楼层结构、预标区块与高效检索策略
 *   - `/chat/index`                当前聊天楼层索引清单（支持按楼定位）
 *   - `/chat/floor_<N>.txt`        单楼完整结构化文本（取消僵化的单次限次，改用输出限长 + 分窗读取）
 *   - `/catalog/characters.tsv`    全量去重角色实体与多形态立绘包表
 *   - `/catalog/backgrounds.tsv`   全量 1,081 场景背景语义表
 *   - `/catalog/bgm.tsv`           全量 BGM 曲目表
 *   - `/docs/effectors.md`         全效果器详版参数手册
 * - 严格控制每次工具返回体量，防止万字长楼撑爆上下文；
 * - 提供 `dispose()` 在单次导演结束（含异常/取消）后立即清空临时聊天快照与大字符串引用，防止内存滞留。
 */

import type { DirectorCatalogBundle } from './catalog-adapter';
import { DEFAULT_DIRECTOR_PROMPTS, joinPromptLines } from './default-prompts';
import { FULL_EFFECTOR_PLAYBOOK_MD } from './effector-playbook';
import { computeFuzzySimilarity } from './tools';

export interface VfsChatFloorInput {
  readonly mesId: number;
  readonly isUser: boolean;
  readonly speaker: string;
  readonly text: string;
}

export interface DirectorVfs {
  readonly files: Readonly<Record<string, string>>;
  readonly directories: Readonly<Record<string, readonly string[]>>;
  dispose(): void;
}

export interface VfsToolExecutionState {
  toolCalls: number;
  chatReadCalls: number;
  totalOutputChars: number;
}

export interface VfsOpenAiToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: 'vfs_ls' | 'vfs_read' | 'vfs_grep' | 'search_prts_wiki';
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export type VfsToolRunResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string };

const MAX_READ_LINES = 200;
const MAX_READ_CHARS = 8000;
const DEFAULT_GREP_LIMIT = 12;
const MAX_GREP_LIMIT = 25;
const MAX_GREP_HIT_CHARS = 400;
const MAX_GREP_TOTAL_CHARS = 6000;

const CHAT_SCHEMA_DOC = joinPromptLines(DEFAULT_DIRECTOR_PROMPTS.vfs.chatSchemaDoc);

export const VFS_OPENAI_TOOLS: readonly VfsOpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'vfs_ls',
      description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_ls.description,
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_ls.params.path,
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
      description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_read.description,
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_read.params.path,
          },
          startLine: {
            type: 'integer',
            minimum: 1,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_read.params.startLine,
          },
          lineCount: {
            type: 'integer',
            minimum: 1,
            maximum: 200,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_read.params.lineCount,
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
      description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_grep.description,
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_grep.params.path,
          },
          pattern: {
            type: 'string',
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_grep.params.pattern,
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 25,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_grep.params.limit,
          },
          contextLines: {
            type: 'integer',
            minimum: 0,
            maximum: 2,
            description: DEFAULT_DIRECTOR_PROMPTS.tools.vfs_grep.params.contextLines,
          },
        },
        required: ['path', 'pattern'],
        additionalProperties: false,
      },
    },
  },
];

export const PRTS_WIKI_OPENAI_TOOL: VfsOpenAiToolDefinition = {
  type: 'function',
  function: {
    name: 'search_prts_wiki',
    description: DEFAULT_DIRECTOR_PROMPTS.tools.search_prts_wiki.description,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_prts_wiki.params.query,
        },
        assetKey: {
          type: 'string',
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_prts_wiki.params.assetKey,
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 3,
          description: DEFAULT_DIRECTOR_PROMPTS.tools.search_prts_wiki.params.limit,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
};

function sanitizeChatFloorForVfs(raw: string): string {
  return raw
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, '')
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/\r\n?/gu, '\n')
    .trim();
}

function normalizeVfsPath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/gu, '/');
  if (trimmed.length === 0 || trimmed === '/') return '/';
  const withLead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLead.endsWith('/') ? withLead.slice(0, -1) : withLead;
}

/** 基于内存目录与可选前序聊天楼层，零 IO 构建确定性只读 VFS；用毕必须调用 `dispose()` 释放大字符串。 */
export function buildDirectorVfs(options: {
  readonly bundle: DirectorCatalogBundle;
  readonly recentFloors?: readonly VfsChatFloorInput[];
  readonly currentMesId?: number | null;
  /** 保留兼容参数；现所有模式统一挂载完整 `/catalog/*.tsv` 集（零静默截断）。 */
  readonly includeCatalogTsv?: boolean;
  /** 挂载当前楼层纯自然段行号原文至 `/current/floor.md`。 */
  readonly currentFloorMarkdown?: string | null;
  /** 可选完整未截断 CoT / 状态栏 / 变量原始文本；非空时挂载至 `/current/meta.md`。 */
  readonly currentMetaMarkdown?: string | null;
  /** 可选 SillyTavern Persona（小笑脸）只读文本；非空时挂载至 `/user/persona.md`，留空时完全不挂载。 */
  readonly userPersona?: string | null;
}): DirectorVfs {
  const files: Record<string, string> = {};
  const lazyFloorCache = new Map<string, string>();
  const catalogEntries: string[] = [];

  // 1. /catalog/characters.tsv（全模式常驻；已过滤 visualDuplicateOf 冗余包，完整保留全部 aliases 零截断）
  const charRows: string[] = ['entityId\tname\tpackId\tstateLabel\taliases'];
  for (const entity of options.bundle.entities) {
    const aliasText = entity.aliases.join(',');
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
  catalogEntries.push('/catalog/characters.tsv');

  // 2. /catalog/backgrounds.tsv（全模式常驻；全量 1,081 语义标签与完整关键词零截断）
  const bgRows: string[] = ['id\tregion\tsetting\ttime\tlabel\tkeywords'];
  for (const bg of options.bundle.backgrounds) {
    const setting = bg.indoor === true ? 'indoor' : bg.indoor === false ? 'outdoor' : '';
    const kw = bg.keywords.filter((k) => k !== bg.id).join(',');
    bgRows.push(
      `${bg.id}\t${bg.region ?? ''}\t${setting}\t${bg.timeOfDay ?? ''}\t${bg.label}\t${kw}`,
    );
  }
  files['/catalog/backgrounds.tsv'] = bgRows.join('\n');
  catalogEntries.push('/catalog/backgrounds.tsv');

  // 3. /catalog/generic_npcs.tsv（全模式常驻，零静态 System Prompt 膨胀；多差分路人透出可用情绪）
  const genericNpcRows: string[] = [
    'packId\tregion\trole\tgender\tageGroup\trace\tvisualBrief\tkeywords\temotions',
  ];
  for (const npc of options.bundle.genericNpcs) {
    const ems = npc.emotions && npc.emotions.length > 0 ? npc.emotions.join(',') : '';
    genericNpcRows.push(
      `${npc.packId}\t${npc.region}\t${npc.role}\t${npc.gender}\t${npc.ageGroup}\t${npc.race ?? ''}\t${npc.visualBrief}\t${npc.keywords.join(',')}\t${ems}`,
    );
  }
  files['/catalog/generic_npcs.tsv'] = genericNpcRows.join('\n');
  catalogEntries.push('/catalog/generic_npcs.tsv');

  // 4. /catalog/bgm.tsv（全模式常驻；完整保留全部 moods / scenes / summary / contrastUse / keywords 零截断）
  const bgmRows: string[] = [
    'key\ttitleZh\tregion\tintensity\tmoods\tscenes\tsummary\tcontrastUse\tkeywords',
  ];
  for (const bgm of options.bundle.bgms) {
    const title = bgm.titleZh ?? bgm.displayName ?? '';
    const moods = bgm.mood.join(',');
    const scenes = (bgm.scenes ?? []).join(',');
    const summary = (bgm.summary ?? '').replace(/[\r\n\t]+/gu, ' ').trim();
    const contrastUse = (bgm.contrastUse ?? '').replace(/[\r\n\t]+/gu, ' ').trim();
    const keywords = (bgm.keywords ?? []).join(',');
    bgmRows.push(
      `${bgm.key}\t${title}\t${bgm.region ?? ''}\t${bgm.intensity}\t${moods}\t${scenes}\t${summary}\t${contrastUse}\t${keywords}`,
    );
  }
  files['/catalog/bgm.tsv'] = bgmRows.join('\n');
  catalogEntries.push('/catalog/bgm.tsv');

  // 5. /catalog/sfx.tsv（全模式常驻；全量 SFX 语义）
  if (options.bundle.sfx.length > 0) {
    const sfxRows: string[] = ['key\tcategory\tdurSec\tfreq\tnameZh\tscenes\tkeywords'];
    for (const sfx of options.bundle.sfx) {
      const durSec = (sfx.durationMs / 1000).toFixed(1);
      const nameZh = sfx.nameZh ?? '';
      const scenes = (sfx.scenes ?? []).join(',');
      const keywords = (sfx.keywords ?? []).join(',');
      sfxRows.push(
        `${sfx.key}\t${sfx.category}\t${durSec}\t${sfx.frequency}\t${nameZh}\t${scenes}\t${keywords}`,
      );
    }
    files['/catalog/sfx.tsv'] = sfxRows.join('\n');
    catalogEntries.push('/catalog/sfx.tsv');
  }

  // 6. /docs/effectors.md
  files['/docs/effectors.md'] = FULL_EFFECTOR_PLAYBOOK_MD;

  // 7. /chat/*（严格只读：不设 24 楼上限，为全部前序楼层建索引并按需懒加载 /chat/floor_<N>.txt）
  const priorFloors = (options.recentFloors ?? []).filter(
    (f) =>
      options.currentMesId === undefined ||
      options.currentMesId === null ||
      f.mesId < options.currentMesId,
  );

  files['/chat/schema'] = CHAT_SCHEMA_DOC;
  const chatEntries: string[] = ['/chat/schema', '/chat/index'];
  const indexRows: string[] = ['mesId\trole\tspeaker\tchars\tlines\tpreview'];

  for (const floor of priorFloors) {
    const role = floor.isUser ? 'user' : 'assistant';
    const filePath = `/chat/floor_${floor.mesId}.txt`;
    const rawText = floor.text;
    const rawPreview = rawText
      .replace(/<style\b[\s\S]*?<\/style\s*>/giu, '')
      .replace(/<script\b[\s\S]*?<\/script\s*>/giu, '')
      .replace(/<!--[\s\S]*?-->/gu, '')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 56);
    const approxLines = rawText.split(/\r?\n/u).length + 1;
    indexRows.push(
      `${floor.mesId}\t${role}\t${floor.speaker}\t${rawText.length}\t${approxLines}\t${rawPreview}`,
    );
    chatEntries.push(filePath);
    Object.defineProperty(files, filePath, {
      configurable: true,
      enumerable: true,
      get() {
        const cached = lazyFloorCache.get(filePath);
        if (cached !== undefined) return cached;
        const body = sanitizeChatFloorForVfs(rawText);
        const fullContent = `#${floor.mesId} [${role}] ${floor.speaker}\n${body}`;
        lazyFloorCache.set(filePath, fullContent);
        return fullContent;
      },
    });
  }
  files['/chat/index'] = indexRows.join('\n');

  const currentEntries: string[] = [];
  const currentFloorMd =
    typeof options.currentFloorMarkdown === 'string' &&
    options.currentFloorMarkdown.trim().length > 0
      ? options.currentFloorMarkdown.trim()
      : null;
  if (currentFloorMd !== null) {
    files['/current/floor.md'] = currentFloorMd;
    currentEntries.push('/current/floor.md');
  }
  const currentMetaMd =
    typeof options.currentMetaMarkdown === 'string' && options.currentMetaMarkdown.trim().length > 0
      ? options.currentMetaMarkdown.trim()
      : null;
  if (currentMetaMd !== null) {
    files['/current/meta.md'] = currentMetaMd;
    currentEntries.push('/current/meta.md');
  }

  const personaText =
    typeof options.userPersona === 'string' && options.userPersona.trim().length > 0
      ? options.userPersona.trim()
      : null;
  if (personaText !== null) {
    files['/user/persona.md'] = personaText;
  }

  const hasCatalog = catalogEntries.length > 0;
  const rootEntries: string[] = ['/chat'];
  if (hasCatalog) rootEntries.push('/catalog');
  if (currentEntries.length > 0) rootEntries.push('/current');
  if (personaText !== null) rootEntries.push('/user');
  rootEntries.push('/docs');

  const directories: Record<string, readonly string[]> = {
    '/': rootEntries,
    '/chat': chatEntries,
    ...(hasCatalog ? { '/catalog': catalogEntries } : {}),
    ...(currentEntries.length > 0 ? { '/current': currentEntries } : {}),
    ...(personaText !== null ? { '/user': ['/user/persona.md'] } : {}),
    '/docs': ['/docs/effectors.md'],
  };

  return {
    files,
    directories,
    dispose() {
      lazyFloorCache.clear();
      for (const key of Object.keys(files)) {
        delete files[key];
      }
      for (const key of Object.keys(directories)) {
        delete directories[key];
      }
    },
  };
}

export function createVfsToolExecutionState(): VfsToolExecutionState {
  return { toolCalls: 0, chatReadCalls: 0, totalOutputChars: 0 };
}

export function isVfsToolName(name: string): name is 'vfs_ls' | 'vfs_read' | 'vfs_grep' {
  return name === 'vfs_ls' || name === 'vfs_read' || name === 'vfs_grep';
}

function buildLineMatcher(rawPattern: string): (line: string) => boolean {
  // 优先尝试多关键词 AND 匹配；若含明确正则元字符则安全编译 RegExp
  const hasRegexMeta = /[|*+?()[\]^$]/u.test(rawPattern);
  if (hasRegexMeta) {
    try {
      const re = new RegExp(rawPattern, 'iu');
      return (line) => re.test(line);
    } catch {
      // 非法正则回退字面关键词匹配
    }
  }
  const tokens = rawPattern
    .toLowerCase()
    .split(/\s+/u)
    .filter((t) => t.length > 0);
  return (line) => {
    const lower = line.toLowerCase();
    return tokens.every((tok) => lower.includes(tok));
  };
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
  state.toolCalls += 1;

  if (name === 'vfs_ls') {
    const target = normalizeVfsPath(typeof args.path === 'string' ? args.path : '/');
    const entries = vfs.directories[target];
    if (entries === undefined) {
      return {
        ok: false,
        error: `目录不存在：${target}（可用目录：${Object.keys(vfs.directories).join('、')}）`,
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
    if (/^\/chat\/floor_\d+\.txt$/u.test(target)) {
      state.chatReadCalls += 1;
    }

    const lines = content.split('\n');
    const startLine =
      typeof args.startLine === 'number' && Number.isFinite(args.startLine)
        ? Math.max(1, Math.trunc(args.startLine))
        : 1;
    const reqCount =
      typeof args.lineCount === 'number' && Number.isFinite(args.lineCount)
        ? Math.max(1, Math.trunc(args.lineCount))
        : 60;
    const lineCount = Math.min(reqCount, MAX_READ_LINES);
    const sliced = lines.slice(startLine - 1, startLine - 1 + lineCount);

    let body = sliced.join('\n');
    let actualLines = sliced.length;
    let truncated = startLine - 1 + actualLines < lines.length;
    if (body.length > MAX_READ_CHARS) {
      body = `${body.slice(0, MAX_READ_CHARS)}…(单次输出已限长截断)`;
      truncated = true;
      actualLines = Math.max(1, body.split('\n').length - 1);
    }
    state.totalOutputChars += body.length;
    const nextStartLine = truncated ? startLine + actualLines : null;

    return {
      ok: true,
      result: {
        path: target,
        startLine,
        totalLines: lines.length,
        hasMore: truncated,
        ...(nextStartLine === null ? {} : { nextStartLine }),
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
  const matcher = buildLineMatcher(rawPattern);
  const rawLimit =
    typeof args.limit === 'number' && Number.isFinite(args.limit)
      ? Math.trunc(args.limit)
      : DEFAULT_GREP_LIMIT;
  const limit = Math.max(1, Math.min(rawLimit, MAX_GREP_LIMIT));
  const rawCtx =
    typeof args.contextLines === 'number' && Number.isFinite(args.contextLines)
      ? Math.trunc(args.contextLines)
      : 0;
  const contextLines = Math.max(0, Math.min(rawCtx, 2));

  let candidatePaths: string[] = [];
  if (vfs.files[target] !== undefined) {
    candidatePaths = [target];
  } else if (vfs.directories[target] !== undefined) {
    // 检索 /chat 时跳过 schema/index 噪声，优先检索真实楼层（由新到旧）
    candidatePaths = vfs.directories[target]
      .filter((p) => vfs.files[p] !== undefined && p !== '/chat/schema' && p !== '/chat/index')
      .reverse();
  } else {
    return { ok: false, error: `检索路径不存在：${target}` };
  }

  const matches: Array<{ path: string; line: number; text: string }> = [];
  let accChars = 0;
  let truncated = false;

  const formatSnippet = (lines: readonly string[], i: number): string => {
    const start = Math.max(0, i - contextLines);
    const end = Math.min(lines.length - 1, i + contextLines);
    const snippetRaw =
      contextLines > 0 ? lines.slice(start, end + 1).join(' | ') : (lines[i] ?? '');
    return snippetRaw.length > MAX_GREP_HIT_CHARS
      ? `${snippetRaw.slice(0, MAX_GREP_HIT_CHARS)}…`
      : snippetRaw;
  };

  for (const filePath of candidatePaths) {
    const content = vfs.files[filePath] ?? '';
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? '';
      if (i === 0 && filePath.endsWith('.tsv')) continue;
      if (!matcher(lineText)) continue;

      const snippet = formatSnippet(lines, i);
      if (accChars + snippet.length > MAX_GREP_TOTAL_CHARS && matches.length > 0) {
        truncated = true;
        break;
      }
      matches.push({ path: filePath, line: i + 1, text: snippet });
      accChars += snippet.length;
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  // 多词空格 AND 零命中时，自动降级为 OR 匹配并按命中词数降序返回，减少空跑浪费
  let fallbackMode: 'or' | undefined;
  let note: string | undefined;
  const hasRegexMeta = /[|*+?()[\]^$]/u.test(rawPattern);
  const splitTokens = hasRegexMeta
    ? []
    : rawPattern
        .toLowerCase()
        .split(/\s+/u)
        .filter((t) => t.length > 0);
  if (matches.length === 0 && splitTokens.length >= 2) {
    const orCandidates: Array<{ path: string; line: number; text: string; hitTokens: number }> = [];
    for (const filePath of candidatePaths) {
      const content = vfs.files[filePath] ?? '';
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i] ?? '';
        if (i === 0 && filePath.endsWith('.tsv')) continue;
        const lower = lineText.toLowerCase();
        let hitTokens = 0;
        for (const tok of splitTokens) {
          if (lower.includes(tok)) hitTokens += 1;
        }
        if (hitTokens === 0) continue;
        orCandidates.push({
          path: filePath,
          line: i + 1,
          text: formatSnippet(lines, i),
          hitTokens,
        });
      }
    }
    if (orCandidates.length > 0) {
      orCandidates.sort((a, b) => b.hitTokens - a.hitTokens);
      for (const item of orCandidates) {
        if (accChars + item.text.length > MAX_GREP_TOTAL_CHARS && matches.length > 0) {
          truncated = true;
          break;
        }
        matches.push({ path: item.path, line: item.line, text: item.text });
        accChars += item.text.length;
        if (matches.length >= limit) {
          truncated = true;
          break;
        }
      }
      fallbackMode = 'or';
      note = `多词 AND 检索零命中，已自动降级为 OR 匹配并按命中词数降序返回 ${matches.length} 条结果`;
    }
  }

  // 仍然零命中时，返回最相近的最多 5 条模糊纠偏建议，避免工具返空导致模型放弃检索
  let suggestions: Array<{ path: string; line: number; text: string }> | undefined;
  let searchedScope: string | undefined;
  if (matches.length === 0) {
    searchedScope = candidatePaths.join(', ');
    const queryTerms = rawPattern
      .replace(/[|*+?()[\]^$]/gu, ' ')
      .split(/\s+/u)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const fuzzyCandidates: Array<{ path: string; line: number; text: string; score: number }> = [];
    if (queryTerms.length > 0) {
      for (const filePath of candidatePaths) {
        const content = vfs.files[filePath] ?? '';
        const lines = content.split('\n');
        const isTsv = filePath.endsWith('.tsv');
        for (let i = 0; i < lines.length; i += 1) {
          if (i === 0 && isTsv) continue;
          const lineText = lines[i] ?? '';
          if (lineText.trim().length === 0) continue;
          const segments = isTsv ? lineText.split('\t') : [lineText];
          let bestScore = 0;
          for (const term of queryTerms) {
            for (const seg of segments) {
              const s = computeFuzzySimilarity(term, seg);
              if (s > bestScore) bestScore = s;
            }
          }
          if (bestScore >= 0.28) {
            fuzzyCandidates.push({
              path: filePath,
              line: i + 1,
              text: formatSnippet(lines, i),
              score: bestScore,
            });
          }
        }
      }
      fuzzyCandidates.sort((a, b) => b.score - a.score || a.line - b.line);
      suggestions = fuzzyCandidates.slice(0, 5).map(({ path, line, text }) => ({
        path,
        line,
        text,
      }));
      for (const s of suggestions) {
        accChars += s.text.length;
      }
    }
    note =
      suggestions !== undefined && suggestions.length > 0
        ? `精确检索零命中（已扫描 ${searchedScope}），以上 suggestions 为最相近候选；可换更短/更通用词重试。`
        : `精确检索零命中（已扫描 ${searchedScope}），可缩短关键词、去掉修饰词或改用英文/中文同义词重试。`;
  }

  state.totalOutputChars += accChars;
  return {
    ok: true,
    result: {
      path: target,
      pattern: rawPattern,
      matches,
      truncated,
      ...(searchedScope === undefined ? {} : { searchedScope }),
      ...(suggestions === undefined ? {} : { suggestions }),
      ...(fallbackMode === undefined ? {} : { fallbackMode }),
      ...(note === undefined ? {} : { note }),
    },
  };
}
