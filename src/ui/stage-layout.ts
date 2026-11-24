/**
 * 真实站位几何：按原版 1280×720 公式把角色包的 size/pos 映射为 CSS 方框。
 * 纯函数，不依赖 DOM；素材名解析只做确定性字符串匹配。
 */

import type { CharacterGeometry, GeometryTable } from '../core/data/geometry';

export type StagePos = 'l' | 'm' | 'r' | 'c';

/** 四个 IR 槽位到原版站位的固定映射；c 为居中特写。 */
export const SLOT_POS: Readonly<Record<0 | 1 | 2 | 3, StagePos>> = {
  0: 'l',
  1: 'm',
  2: 'r',
  3: 'c',
};

const SLOT_BASE_X: Readonly<Record<StagePos, number>> = {
  l: 440,
  m: 640,
  r: 840,
  c: 640,
};

const POS_Z: Readonly<Record<StagePos, number>> = {
  l: 1,
  m: 2,
  r: 3,
  c: 4,
};

export interface ActorBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly z: number;
}

export interface ActorBoxOptions {
  stageW?: number;
  stageH?: number;
  scale?: number;
  dx?: number;
  dy?: number;
}

export interface ResolvedSpriteKey {
  readonly sprite: string;
  readonly alpha: string | null;
}

function baseXOf(pos: StagePos, stageW: number): number {
  const ratio = stageW / 1280;
  return (SLOT_BASE_X[pos] - 640) * ratio + stageW / 2;
}

/** 原版公式：x = baseX - w/2 + pos.x，y = 720 - h/2 - pos.y；dy 为 CSS 向下偏移。 */
export function computeActorBox(
  geo: Pick<CharacterGeometry, 'size' | 'pos'>,
  pos: StagePos,
  opts: ActorBoxOptions = {},
): ActorBox {
  const stageW = opts.stageW ?? 1280;
  const stageH = opts.stageH ?? 720;
  const scale = opts.scale ?? 1;
  const dx = opts.dx ?? 0;
  const dy = opts.dy ?? 0;
  const width = geo.size.x * scale;
  const height = geo.size.y * scale;
  return {
    left: baseXOf(pos, stageW) - width / 2 + geo.pos.x + dx,
    top: stageH - height / 2 - geo.pos.y + dy,
    width,
    height,
    z: POS_Z[pos],
  };
}

/**
 * 解析 portraitId 对应的角色包：优先精确键，其次最长前缀键
 * （如 `avgnew_112_siege_1-1$1` 归到 `avgnew_112_siege_1`）。
 */
export function findCharacterGeometry(
  geo: GeometryTable,
  packId: string,
): CharacterGeometry | undefined {
  const direct = geo[packId];
  if (direct !== undefined) {
    return direct;
  }
  let bestKey: string | undefined;
  for (const key of Object.keys(geo)) {
    if (bestKey !== undefined && key.length <= bestKey.length) {
      continue;
    }
    if (packId.length <= key.length) {
      continue;
    }
    const separated =
      packId.startsWith(`${key}-`) ||
      packId.startsWith(`${key}$`) ||
      packId.startsWith(`${key}_`) ||
      packId.startsWith(`${key}#`);
    if (separated) {
      bestKey = key;
    }
  }
  return bestKey === undefined ? undefined : geo[bestKey];
}

/** 把 `#差异` / `1$1` 差异标记解析为具体 sprite 与 alphaTex；无法解析时回退首个 sprite。 */
export function resolveSpriteKey(
  packId: string,
  diffToken: string | null | undefined,
  geo: GeometryTable,
): ResolvedSpriteKey | null {
  const entry = findCharacterGeometry(geo, packId);
  if (entry === undefined || entry.sprites.length === 0) {
    return null;
  }
  const first = entry.sprites[0];
  if (first === undefined) {
    return null;
  }
  const token = (diffToken ?? '').trim();
  if (token.length === 0) {
    const self = entry.sprites.find((sprite) => sprite.name === packId);
    if (self !== undefined) {
      return { sprite: self.name, alpha: self.alpha };
    }
    return { sprite: first.name, alpha: first.alpha };
  }
  const direct = entry.sprites.find((sprite) => sprite.name === token);
  if (direct !== undefined) {
    return { sprite: direct.name, alpha: direct.alpha };
  }
  if (token.includes('$')) {
    return { sprite: token, alpha: null };
  }
  const suffix = `_${token}`;
  const bySuffix = entry.sprites.find((sprite) => sprite.name.endsWith(suffix));
  if (bySuffix !== undefined) {
    return { sprite: bySuffix.name, alpha: bySuffix.alpha };
  }
  const prefix = `${token}$`;
  const byPrefix = entry.sprites.find((sprite) => sprite.name.startsWith(prefix));
  if (byPrefix !== undefined) {
    return { sprite: byPrefix.name, alpha: byPrefix.alpha };
  }
  if (/^\d+$/u.test(token)) {
    const index = Number(token) - 1;
    if (index >= 0 && index < entry.sprites.length) {
      const indexed = entry.sprites[index];
      if (indexed !== undefined) {
        return { sprite: indexed.name, alpha: indexed.alpha };
      }
    }
  }
  return { sprite: first.name, alpha: first.alpha };
}
