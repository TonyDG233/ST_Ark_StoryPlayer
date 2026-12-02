/**
 * §18 世界书 ↔ 角色多形态立绘纯函数匹配器（Wave 6C-1B，零 DOM / ST / Node 依赖）：
 * - 严禁读取或传输任何世界书条目 `content` 正文或触发词，仅接收 `{ uid, comment, disable, worldVersion }` 元数据；
 * - 严格按三级优先级匹配：`comment` 精确匹配 → `uid` 匹配（强执行 `uidReuseGuards` 防 v0.1 跨类误撞）→ 剥离括号尾注后的归一化名兜底；
 * - 支持三种用户可控模式：
 *   1. `annotate`（软标注·默认）：仅对「世界书存在多种形态 × 立绘表存在多种立绘」的交集角色追加 `[当前默认形态]` 参考，保留全部形态与创意切换空间；
 *   2. `lock`（直接挂钩锁定）：对交集内单形态激活角色产出低优先级 `CharacterLockRule`；若同一角色同时开启多种形态则自动降级为多形态并存提示；
 *   3. `off`（关闭）：完全不读取或干预。
 */

import type { CharacterLockRule } from '../compile/from-annotations';
import type {
  WorldbookPortraitMapEntry,
  WorldbookPortraitMapFile,
  WorldbookUidReuseGuard,
} from '../data/catalogs';

export type WorldbookPortraitMode = 'annotate' | 'lock' | 'off';

export interface WorldbookHostEntryMeta {
  readonly uid?: number | string | null;
  readonly comment?: string | null;
  readonly disable?: boolean | null;
  readonly enabled?: boolean | null;
  readonly worldVersion?: string | null;
}

export interface WorldbookMatchedForm {
  readonly entryId: string;
  readonly entityId: string;
  readonly packId: string;
  readonly isFallbackPack: boolean;
  readonly familyName: string;
  readonly coreName: string;
  readonly formTag: string;
  readonly formDetail: string | null;
  readonly matchedBy: 'comment' | 'uid' | 'normalized_name';
  readonly comment: string;
}

export interface ResolvedWorldbookPortraitContext {
  readonly mode: WorldbookPortraitMode;
  readonly matchedForms: readonly WorldbookMatchedForm[];
  /** `annotate` 与 `lock` 模式下均用于给 `search_characters` 检索结果加标 `[当前默认形态]`（仅限多形态交集角色）。 */
  readonly activePackLabels: Readonly<Record<string, string>>;
  /** 仅在 `lock` 模式下对单形态激活实体产出（多形态并存自动降级不强锁）。 */
  readonly locks: Readonly<Record<string, CharacterLockRule>>;
  /** 检测到同一实体同时开启多种形态的家族名/实体 ID 列表（用于降级提示）。 */
  readonly multiFormEntities: readonly string[];
  /** 供导演 User Prompt 注入的极简软标注提示行（严格零世界书正文）。 */
  readonly promptLines: readonly string[];
  /** 因 `uidReuseGuards` 拦下的跨版本非角色 UID 误撞计数（供诊断与测试核验）。 */
  readonly guardedSkips: number;
}

const ROLE_PREFIXES: readonly string[] = ['[角色]', '[联动角色]', '[变格角色]', '[支援机械]'];

export function normalizeWorldbookPortraitMode(raw: unknown): WorldbookPortraitMode {
  if (raw === 'lock' || raw === 'off' || raw === 'annotate') {
    return raw;
  }
  return 'annotate';
}

function normalizeParensAndSpaces(raw: string): string {
  return raw
    .trim()
    .replace(/（/gu, '(')
    .replace(/）/gu, ')')
    .replace(/：/gu, ':')
    .replace(/\s+/gu, ' ');
}

function hasRolePrefix(comment: string): boolean {
  const trimmed = comment.trim();
  return ROLE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function stripPrefixAndMutexTail(rawComment: string): {
  coreName: string;
  parenHints: string[];
} {
  let clean = normalizeParensAndSpaces(rawComment);
  for (const prefix of ROLE_PREFIXES) {
    if (clean.startsWith(prefix)) {
      clean = clean.slice(prefix.length).replace(/^[:：\s]+/u, '');
      break;
    }
  }
  const parenHints: string[] = [];
  const withoutParens = clean.replace(/\(([^()]*)\)/gu, (_full, inner: string) => {
    const parts = inner
      .split(/[,，、/]/u)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !/^与.*选一/u.test(p) && !/互斥/u.test(p));
    parenHints.push(...parts);
    return '';
  });
  return {
    coreName: withoutParens.trim(),
    parenHints,
  };
}

function parseUid(raw: number | string | null | undefined): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d+$/u.test(raw.trim())) {
    const n = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function isBlockedByUidGuard(
  guard: WorldbookUidReuseGuard | undefined,
  comment: string,
  worldVersion: string,
): boolean {
  if (guard === undefined) {
    return false;
  }
  if (worldVersion.length > 0 && guard.nonCharVersions.includes(worldVersion)) {
    return true;
  }
  const trimmedComment = comment.trim();
  if (trimmedComment.length > 0) {
    if (trimmedComment.startsWith(guard.expectedPrefix) || hasRolePrefix(trimmedComment)) {
      return false;
    }
    return true;
  }
  // 无 comment 时仅当显式命中安全版本才放行，默认防误撞拦截
  return !(worldVersion.length > 0 && guard.charVersions.includes(worldVersion));
}

function formatFormBadge(entry: WorldbookPortraitMapEntry): string {
  if (entry.formDetail && entry.formDetail !== entry.formTag) {
    return `${entry.formTag}·${entry.formDetail}`;
  }
  return entry.formTag;
}

/** 根据激活的世界书条目元数据与 §18 映射表，解析当前有效的多形态立绘标注/锁定上下文。 */
export function resolveWorldbookPortraitContext(options: {
  readonly map: WorldbookPortraitMapFile | null | undefined;
  readonly activeEntries: readonly WorldbookHostEntryMeta[];
  readonly mode: WorldbookPortraitMode;
}): ResolvedWorldbookPortraitContext {
  const mode = normalizeWorldbookPortraitMode(options.mode);
  if (mode === 'off' || options.map === null || options.map === undefined) {
    return {
      mode,
      matchedForms: [],
      activePackLabels: {},
      locks: {},
      multiFormEntities: [],
      promptLines: [],
      guardedSkips: 0,
    };
  }

  const guardByUid = new Map<number, WorldbookUidReuseGuard>();
  for (const guard of options.map.uidReuseGuards) {
    guardByUid.set(guard.uid, guard);
  }

  const byExactComment = new Map<string, WorldbookPortraitMapEntry>();
  const byUid = new Map<number, WorldbookPortraitMapEntry>();
  const byCoreName = new Map<string, WorldbookPortraitMapEntry[]>();
  // 统计世界书映射表中每个实体/角色家族实际拥有的不同立绘包数：
  // 仅「世界书多形态 ∩ 立绘多形态」（≥2 个不同立绘包）的交集角色才输出默认形态参考，
  // 避免世界书单条目角色（如赫德雷/空等）被误标默认包而束缚模型根据剧情切换幼年/回忆/战损/换装立绘。
  const distinctPacksByEntity = new Map<string, Set<string>>();
  const distinctPacksByFamily = new Map<string, Set<string>>();

  for (const entry of options.map.entries) {
    const resolvedEntryPack = entry.packId ?? entry.fallbackPackId;
    if (resolvedEntryPack !== null) {
      if (entry.entityId !== null) {
        const entSet = distinctPacksByEntity.get(entry.entityId) ?? new Set<string>();
        entSet.add(resolvedEntryPack);
        distinctPacksByEntity.set(entry.entityId, entSet);
      }
      const famKey = entry.familyName.trim().toLowerCase();
      if (famKey.length > 0) {
        const famSet = distinctPacksByFamily.get(famKey) ?? new Set<string>();
        famSet.add(resolvedEntryPack);
        distinctPacksByFamily.set(famKey, famSet);
      }
    }
    for (const c of entry.comments) {
      const norm = normalizeParensAndSpaces(c);
      if (!byExactComment.has(norm)) {
        byExactComment.set(norm, entry);
      }
    }
    for (const uid of entry.uids) {
      if (!byUid.has(uid)) {
        byUid.set(uid, entry);
      }
    }
    const coreKey = entry.coreName.trim().toLowerCase();
    if (coreKey.length > 0) {
      const list = byCoreName.get(coreKey) ?? [];
      list.push(entry);
      byCoreName.set(coreKey, list);
    }
  }

  const matchedForms: WorldbookMatchedForm[] = [];
  const seenEntryIds = new Set<string>();
  let guardedSkips = 0;

  for (const hostEntry of options.activeEntries) {
    if (hostEntry.disable === true || hostEntry.enabled === false) {
      continue;
    }
    const comment = typeof hostEntry.comment === 'string' ? hostEntry.comment.trim() : '';
    const uid = parseUid(hostEntry.uid);
    const worldVersion =
      typeof hostEntry.worldVersion === 'string' ? hostEntry.worldVersion.trim() : '';

    // 仅扫描具备角色前缀或合法非拦截 UID 的条目
    if (comment.length > 0 && !hasRolePrefix(comment)) {
      if (uid !== null && guardByUid.has(uid)) {
        guardedSkips += 1;
      }
      continue;
    }

    let matched: WorldbookPortraitMapEntry | undefined;
    let matchedBy: 'comment' | 'uid' | 'normalized_name' | null = null;

    // 1. comment 精确匹配
    if (comment.length > 0) {
      const hit = byExactComment.get(normalizeParensAndSpaces(comment));
      if (hit !== undefined) {
        matched = hit;
        matchedBy = 'comment';
      }
    }

    // 2. uid 匹配（严格执行 uidReuseGuards 防 v0.1 跨类误撞）
    if (matched === undefined && uid !== null) {
      const guard = guardByUid.get(uid);
      if (isBlockedByUidGuard(guard, comment, worldVersion)) {
        guardedSkips += 1;
        continue;
      }
      const hit = byUid.get(uid);
      if (hit !== undefined) {
        matched = hit;
        matchedBy = 'uid';
      }
    }

    // 3. 剥离括号互斥尾注后的归一化名兜底
    if (matched === undefined && comment.length > 0) {
      const { coreName, parenHints } = stripPrefixAndMutexTail(comment);
      const candidates = byCoreName.get(coreName.toLowerCase()) ?? [];
      if (candidates.length === 1) {
        matched = candidates[0];
        matchedBy = 'normalized_name';
      } else if (candidates.length > 1 && parenHints.length > 0) {
        const hintHit = candidates.find((c) =>
          parenHints.some(
            (h) =>
              h === c.formTag ||
              (c.formDetail !== null && h === c.formDetail) ||
              c.formTag.includes(h) ||
              h.includes(c.formTag),
          ),
        );
        if (hintHit !== undefined) {
          matched = hintHit;
          matchedBy = 'normalized_name';
        }
      }
    }

    if (matched === undefined || matchedBy === null) {
      continue;
    }
    const resolvedPackId = matched.packId ?? matched.fallbackPackId;
    if (matched.entityId === null || resolvedPackId === null) {
      continue;
    }
    if (seenEntryIds.has(matched.id)) {
      continue;
    }
    seenEntryIds.add(matched.id);
    matchedForms.push({
      entryId: matched.id,
      entityId: matched.entityId,
      packId: resolvedPackId,
      isFallbackPack: matched.packId === null,
      familyName: matched.familyName,
      coreName: matched.coreName,
      formTag: matched.formTag,
      formDetail: matched.formDetail,
      matchedBy,
      comment,
    });
  }

  // 按 entityId 聚合，识别单形态 vs 多形态并存
  const byEntity = new Map<string, WorldbookMatchedForm[]>();
  for (const form of matchedForms) {
    const list = byEntity.get(form.entityId) ?? [];
    list.push(form);
    byEntity.set(form.entityId, list);
  }

  const activePackLabels: Record<string, string> = {};
  const locks: Record<string, CharacterLockRule> = {};
  const multiFormEntities: string[] = [];
  const promptLines: string[] = [];

  for (const [entityId, forms] of byEntity.entries()) {
    const uniquePacks = new Map<string, WorldbookMatchedForm>();
    for (const f of forms) {
      if (!uniquePacks.has(f.packId)) {
        uniquePacks.set(f.packId, f);
      }
    }
    const distinct = [...uniquePacks.values()];
    const first = distinct[0];
    if (first === undefined) continue;

    // 交集过滤：世界书映射表本身未区分多形态（不同立绘包数 < 2）的角色不输出默认标注与硬锁，
    // 让导演自由根据剧情语境检索并切换全部立绘状态。
    const famKey = first.familyName.trim().toLowerCase();
    const hasMultiFormIntersection =
      (distinctPacksByEntity.get(entityId)?.size ?? 0) >= 2 ||
      (famKey.length > 0 && (distinctPacksByFamily.get(famKey)?.size ?? 0) >= 2);
    if (!hasMultiFormIntersection) {
      continue;
    }

    for (const f of distinct) {
      const tag =
        f.formDetail && f.formDetail !== f.formTag ? `${f.formTag}·${f.formDetail}` : f.formTag;
      activePackLabels[f.packId] = `[当前默认形态:${tag}]`;
    }

    if (distinct.length > 1) {
      multiFormEntities.push(entityId);
      const packList = distinct
        .map((f) => {
          const tag =
            f.formDetail && f.formDetail !== f.formTag ? `${f.formTag}·${f.formDetail}` : f.formTag;
          return `${f.coreName}/${tag}(${f.packId})`;
        })
        .join(' + ');
      promptLines.push(
        `- ${first.familyName}（世界书多形态并存，按剧情情境自由切换）：${packList}`,
      );
      continue;
    }

    const formLabel = formatFormBadge({
      formTag: first.formTag,
      formDetail: first.formDetail,
    } as WorldbookPortraitMapEntry);
    promptLines.push(
      `- ${first.familyName}（当前默认形态：${first.coreName}/${formLabel}，默认基准 ${first.packId}；仅作常规参考，若剧情涉及回忆/幼年/战损/伪装/换装/异格，请积极切换对应立绘包）`,
    );

    if (mode === 'lock') {
      const rule: CharacterLockRule = { mode: 'bind', packId: first.packId };
      locks[first.familyName] = rule;
      if (first.coreName !== first.familyName) {
        locks[first.coreName] = rule;
      }
      locks[entityId] = rule;
    }
  }

  return {
    mode,
    matchedForms,
    activePackLabels,
    locks,
    multiFormEntities,
    promptLines,
    guardedSkips,
  };
}
