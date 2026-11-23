/**
 * StoryPack 契约校验：zod strict 负责形状，classifyAssetRef 负责资源引用安全。
 * 纯函数，不联网、不读文件、不接触 DOM / ST API。
 */

import { z } from 'zod';

export type AssetRef = { kind: 'url'; url: string } | { kind: 'local'; path: string };

export interface StoryPack {
  schemaVersion: 1;
  id: string;
  revision: number;
  characters: string[];
  backgrounds: string[];
  chapters: { id: string; asset: string }[];
}

const NonEmptyString = z.string().min(1);
const PackId = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/i);
const Chapter = z.object({ id: NonEmptyString, asset: NonEmptyString }).strict();

const StoryPackSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: PackId,
    revision: z.number().int().nonnegative(),
    characters: z.array(NonEmptyString),
    backgrounds: z.array(NonEmptyString),
    chapters: z.array(Chapter),
  })
  .strict();

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HTTPS_PREFIX = /^https:\/\//i;
const PERCENT_DOTDOT = /%2e%2e/i;

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function describePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) {
    return '<root>';
  }
  return path.map((segment) => String(segment)).join('.');
}

/**
 * 分类资源引用：仅 https URL 与安全相对路径合法。
 * 任何协议、绝对路径、盘符、反斜杠、目录穿越或控制字符都返回 null。
 */
export function classifyAssetRef(ref: string): AssetRef | null {
  if (ref.length === 0 || ref !== ref.trim()) {
    return null;
  }
  if (hasControlChar(ref)) {
    return null;
  }
  if (ref.includes('\\')) {
    return null;
  }

  if (HTTPS_PREFIX.test(ref)) {
    try {
      const parsed = new URL(ref);
      return parsed.protocol === 'https:' ? { kind: 'url', url: ref } : null;
    } catch {
      return null;
    }
  }

  if (SCHEME.test(ref)) {
    return null;
  }
  if (ref.startsWith('/')) {
    return null;
  }
  if (PERCENT_DOTDOT.test(ref) || ref.includes('..')) {
    return null;
  }

  return { kind: 'local', path: ref };
}

export class PackValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    const first = issues[0];
    super(
      first === undefined
        ? 'Pack 校验失败'
        : `Pack 校验失败：共 ${issues.length} 处问题（首个：${first}）`,
    );
    this.name = 'PackValidationError';
    this.issues = [...issues];
  }
}

/** 校验任意输入；失败抛 PackValidationError 并携带全部问题描述。 */
export function validatePack(input: unknown): StoryPack {
  const result = StoryPackSchema.safeParse(input);
  if (!result.success) {
    throw new PackValidationError(
      result.error.issues.map((issue) => `${describePath(issue.path)}: ${issue.message}`),
    );
  }

  const issues: string[] = [];
  result.data.chapters.forEach((chapter, index) => {
    if (classifyAssetRef(chapter.asset) === null) {
      issues.push(
        `chapters[${index}].asset: 不是合法的资源引用（${JSON.stringify(chapter.asset)}）`,
      );
    }
  });
  if (issues.length > 0) {
    throw new PackValidationError(issues);
  }

  return result.data;
}
