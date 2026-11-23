/**
 * 背景选择策略：先剔除纯黑 / 黑名单候选，再按室内外一致性与基础分排序，
 * 最后按阈值给出 exact / approx / generic / none 四级决策。
 * 纯函数、确定性排序，不修改入参数组。
 */

export interface BackgroundCandidate {
  id: string;
  score: number;
  indoor?: boolean;
  isBlack?: boolean;
}

export interface BackgroundContext {
  indoor: boolean | null;
  genericFallback?: string;
}

export interface BackgroundDecision {
  chosen: string | null;
  level: 'exact' | 'approx' | 'generic' | 'none';
  reason: string;
  ranked: string[];
}

export interface BackgroundPolicyOptions {
  threshold?: number;
}

const DEFAULT_THRESHOLD = 10;
const INDOOR_MATCH_BONUS = 20;
const INDOOR_MISMATCH_PENALTY = -30;
const RANKED_LIMIT = 5;
const BLACK_ID = /(^|_)black($|_)/i;

function isBlacklisted(candidate: BackgroundCandidate): boolean {
  return (
    candidate.isBlack === true || candidate.id.trim().length === 0 || BLACK_ID.test(candidate.id)
  );
}

function compareIds(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function fallbackDecision(ctx: BackgroundContext, reason: string): BackgroundDecision {
  const fallback = ctx.genericFallback;
  if (typeof fallback === 'string' && fallback.length > 0) {
    return { chosen: fallback, level: 'generic', reason, ranked: [fallback] };
  }
  return { chosen: null, level: 'none', reason, ranked: [] };
}

export function chooseBackground(
  candidates: readonly BackgroundCandidate[],
  ctx: BackgroundContext,
  options: BackgroundPolicyOptions = {},
): BackgroundDecision {
  const scored: { candidate: BackgroundCandidate; finalScore: number }[] = [];
  for (const candidate of candidates) {
    if (isBlacklisted(candidate)) {
      continue;
    }
    let finalScore = candidate.score;
    if (ctx.indoor !== null && candidate.indoor !== undefined) {
      finalScore += candidate.indoor === ctx.indoor ? INDOOR_MATCH_BONUS : INDOOR_MISMATCH_PENALTY;
    }
    scored.push({ candidate, finalScore });
  }

  if (scored.length === 0) {
    return fallbackDecision(ctx, '无可用背景候选（为空或全部被过滤）');
  }

  scored.sort((left, right) => {
    if (right.finalScore !== left.finalScore) {
      return right.finalScore - left.finalScore;
    }
    if (right.candidate.score !== left.candidate.score) {
      return right.candidate.score - left.candidate.score;
    }
    return compareIds(left.candidate.id, right.candidate.id);
  });

  const top = scored[0];
  if (top === undefined) {
    return fallbackDecision(ctx, '无可用背景候选');
  }
  if (top.finalScore < 0) {
    return fallbackDecision(ctx, `最高分 ${top.finalScore} 低于 0`);
  }

  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const level = top.finalScore >= threshold ? 'exact' : 'approx';
  return {
    chosen: top.candidate.id,
    level,
    reason:
      level === 'exact'
        ? `最高分 ${top.finalScore} 达到阈值 ${threshold}`
        : `最高分 ${top.finalScore} 低于阈值 ${threshold}`,
    ranked: scored.slice(0, RANKED_LIMIT).map((entry) => entry.candidate.id),
  };
}
