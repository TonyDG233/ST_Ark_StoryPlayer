/**
 * 真实站位几何与立绘渲染分流：按 `portrait_layouts.json` v2（1280×720 基准）
 * 映射角色方框，并严格区分「整身替换」与「基体 + 脸部贴片叠加」。
 * 纯函数，不依赖 DOM。
 */

import type {
  PortraitLayoutPack,
  PortraitLayoutTable,
  PortraitSprite,
} from '../core/data/catalogs';

export type StagePos = 'l' | 'm' | 'r' | 'c';

/** 逻辑画布基准尺寸（与游戏客户端外框 1280×720 一致）。 */
export const DEFAULT_STAGE_WIDTH = 1280;
export const DEFAULT_STAGE_HEIGHT = 720;

/**
 * 客户端二进制实测左右槽位相对中心偏移量（`global-metadata.dat`:
 * `Torappu.AVG.CharacterPanel.LEFT_CHAR_HORIZONAL_DELTA = 200.0`）。
 * 1280 基准下为 `640 ± 200` → `440 / 640 / 840`（L–R 间距 400px）。
 */
export const DEFAULT_SLOT_DELTA = 200;

/** 四个 IR 槽位到原版站位的固定映射；c 为居中特写。 */
export const SLOT_POS: Readonly<Record<0 | 1 | 2 | 3, StagePos>> = {
  0: 'l',
  1: 'm',
  2: 'r',
  3: 'c',
};

/**
 * 客户端 PC 2.7.91 `panel_character` 固定兄弟叠放序自底向上为 `m → l → r`，`c` 居中特写置顶。
 * `focus` 只改亮度，不改 z-index。
 */
const POS_Z: Readonly<Record<StagePos, number>> = {
  m: 1,
  l: 2,
  r: 3,
  c: 4,
};

const WHOLE_BODY_RAW_WIDTH_GUARD = 512;
const WHOLE_BODY_BASE_WIDTH_RATIO = 0.75;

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
  /** 可覆写左右槽相对中心偏移量（默认按 `stageW / 1280 * 200`，即 640 ± 200）。 */
  slotDelta?: number;
  scale?: number;
  /** 水平偏移（Unity 坐标系：向右为正）。 */
  dx?: number;
  /** 垂直偏移（Unity 坐标系：向上为正，映射到 DOM top 时取负）。 */
  dy?: number;
}

export interface ActorBoxGeometry {
  readonly size?: { readonly x: number; readonly y: number } | null;
  readonly pos?: { readonly x: number; readonly y: number } | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly left?: number | null;
  readonly top?: number | null;
}

export type PortraitRenderPlan =
  | {
      readonly mode: 'whole';
      readonly packId: string;
      readonly sprite: string;
    }
  | {
      readonly mode: 'face-patch';
      readonly packId: string;
      readonly baseSprite: string;
      readonly patchSprite: string;
      readonly faceRect: readonly [number, number, number, number];
      readonly baseRawWidth: number;
      readonly baseRawHeight: number;
    };

export interface MatchedPortraitPack {
  readonly packId: string;
  readonly pack: PortraitLayoutPack;
}

/**
 * 参数化槽位横坐标：`stageCenterX ± slotDelta`，便于后续适配非 16:9 全屏与站位浮动；
 * 1280×720 基准下为 `640 - 200 = 440`、`640`、`640 + 200 = 840`。
 */
export function computeSlotCenterX(
  pos: StagePos,
  stageW: number = DEFAULT_STAGE_WIDTH,
  slotDelta?: number,
): number {
  const centerX = stageW / 2;
  const delta =
    slotDelta !== undefined && Number.isFinite(slotDelta)
      ? slotDelta
      : (DEFAULT_SLOT_DELTA * stageW) / DEFAULT_STAGE_WIDTH;
  if (pos === 'l') {
    return centerX - delta;
  }
  if (pos === 'r') {
    return centerX + delta;
  }
  return centerX;
}

/** 逻辑立绘资源 ID：统一为 `<packId>/<sprite>`，供本地代理与线上 PRTS 解析器共用。 */
export function portraitLogicalId(packId: string, sprite: string): string {
  return `${packId}/${sprite}`;
}

/**
 * 原版公式（Unity Y 向上坐标系 → DOM top 向下坐标系）：
 * - 有 `size/pos`：`width=size.x*scale`、`left=centerX - width/2 + pos.x + dx`、`top=stageH - height/2 - pos.y - dy`；
 * - 无 `size/pos` 但有 `width/height/left/top` 时按相对槽位中心左上角换算，同样保持 `dy` 向上为正。
 */
export function computeActorBox(
  geo: ActorBoxGeometry,
  pos: StagePos,
  opts: ActorBoxOptions = {},
): ActorBox {
  const stageW = opts.stageW ?? DEFAULT_STAGE_WIDTH;
  const stageH = opts.stageH ?? DEFAULT_STAGE_HEIGHT;
  const scale = opts.scale ?? 1;
  const dx = opts.dx ?? 0;
  const dy = opts.dy ?? 0;
  const centerX = computeSlotCenterX(pos, stageW, opts.slotDelta);

  if (geo.size !== undefined && geo.size !== null && geo.pos !== undefined && geo.pos !== null) {
    const width = geo.size.x * scale;
    const height = geo.size.y * scale;
    return {
      left: centerX - width / 2 + geo.pos.x + dx,
      top: stageH - height / 2 - geo.pos.y - dy,
      width,
      height,
      z: POS_Z[pos],
    };
  }

  const baseWidth = geo.width ?? 1024;
  const baseHeight = geo.height ?? 1024;
  const width = baseWidth * scale;
  const height = baseHeight * scale;
  const relLeft = geo.left ?? -baseWidth / 2;
  const relTop = geo.top ?? stageH - baseHeight;
  const baseCenterOffsetX = relLeft + baseWidth / 2;
  const baseCenterOffsetY = relTop + baseHeight / 2;
  return {
    left: centerX + baseCenterOffsetX - width / 2 + dx,
    top: baseCenterOffsetY - height / 2 - dy,
    width,
    height,
    z: POS_Z[pos],
  };
}

const VIRTUAL_GROUP_SUFFIX_RE = /^(.+)@g(\d+)$/iu;

/** 解析虚拟多组子形态 ID（如 `avg_1014_nearl2_1@g1` → `{ basePackId: 'avg_1014_nearl2_1', groupIndex: 1 }`）。 */
export function parseVirtualGroupPortraitId(rawPackId: string): {
  readonly basePackId: string;
  readonly groupIndex: number | null;
} {
  const trimmed = rawPackId.trim();
  const match = VIRTUAL_GROUP_SUFFIX_RE.exec(trimmed);
  if (match !== null && match[1] !== undefined && match[2] !== undefined) {
    const parsedGroup = Number.parseInt(match[2], 10);
    if (Number.isFinite(parsedGroup) && parsedGroup >= 0) {
      return { basePackId: match[1], groupIndex: parsedGroup };
    }
  }
  return { basePackId: trimmed, groupIndex: null };
}

/**
 * 解析 portraitId 对应的立绘包：
 * 1) 先剥离可选虚拟组后缀 `@gN`；2) 精确键；3) 大小写折叠匹配；4) 最长分隔符前缀匹配（`-`/`$`/`_`/`#`）。
 */
export function findPortraitLayoutPack(
  layouts: PortraitLayoutTable,
  packId: string,
): MatchedPortraitPack | undefined {
  const { basePackId } = parseVirtualGroupPortraitId(packId);
  const direct = layouts[basePackId];
  if (direct !== undefined) {
    return { packId: basePackId, pack: direct };
  }
  const lowered = basePackId.toLowerCase();
  for (const [key, pack] of Object.entries(layouts)) {
    if (key.toLowerCase() === lowered) {
      return { packId: key, pack };
    }
  }
  let bestKey: string | undefined;
  for (const key of Object.keys(layouts)) {
    if (bestKey !== undefined && key.length <= bestKey.length) {
      continue;
    }
    if (basePackId.length <= key.length) {
      continue;
    }
    const keyLower = key.toLowerCase();
    const separated =
      lowered.startsWith(`${keyLower}-`) ||
      lowered.startsWith(`${keyLower}$`) ||
      lowered.startsWith(`${keyLower}_`) ||
      lowered.startsWith(`${keyLower}#`);
    if (separated) {
      bestKey = key;
    }
  }
  if (bestKey === undefined) {
    return undefined;
  }
  const matched = layouts[bestKey];
  return matched === undefined ? undefined : { packId: bestKey, pack: matched };
}

function defaultBodySprite(pack: PortraitLayoutPack, packId: string): PortraitSprite | undefined {
  if (pack.bodySprite !== undefined && pack.bodySprite !== null) {
    const byBody = pack.sprites.find((sprite) => sprite.name === pack.bodySprite);
    if (byBody !== undefined) {
      return byBody;
    }
  }
  const self = pack.sprites.find((sprite) => sprite.name === packId);
  if (self !== undefined) {
    return self;
  }
  const anyBody = pack.sprites.find((sprite) => sprite.isBody === true);
  return anyBody ?? pack.sprites[0];
}

function selectTargetSprite(
  pack: PortraitLayoutPack,
  packId: string,
  requestedPackId: string,
  diffToken: string | null | undefined,
): PortraitSprite | undefined {
  if (pack.sprites.length === 0) {
    return undefined;
  }
  let token = (diffToken ?? '').trim();
  if (token.includes('|')) {
    const parts = token.split('|');
    if (parts.length >= 3) {
      const tail = parts.slice(2).join('|').trim();
      if (tail.length > 0) {
        token = tail;
      }
    }
  }
  if (token.length === 0) {
    const exactSelf = pack.sprites.find((sprite) => sprite.name === requestedPackId);
    if (exactSelf !== undefined) {
      return exactSelf;
    }
    return defaultBodySprite(pack, packId);
  }

  const direct = pack.sprites.find((sprite) => sprite.name === token);
  if (direct !== undefined) {
    return direct;
  }
  const directFold = pack.sprites.find(
    (sprite) => sprite.name.toLowerCase() === token.toLowerCase(),
  );
  if (directFold !== undefined) {
    return directFold;
  }

  const suffix = `_${token}`;
  const bySuffix = pack.sprites.find((sprite) => sprite.name.endsWith(suffix));
  if (bySuffix !== undefined) {
    return bySuffix;
  }

  const prefix = `${token}$`;
  const byPrefix = pack.sprites.find((sprite) => sprite.name.startsWith(prefix));
  if (byPrefix !== undefined) {
    return byPrefix;
  }

  if (/^\d+$/u.test(token)) {
    const index = Number(token) - 1;
    if (index >= 0 && index < pack.sprites.length) {
      const indexed = pack.sprites[index];
      if (indexed !== undefined) {
        return indexed;
      }
    }
  }

  return defaultBodySprite(pack, packId);
}

function findGroupBaseSprite(
  pack: PortraitLayoutPack,
  packId: string,
  target: PortraitSprite,
): PortraitSprite | undefined {
  const groupIndex = target.groupIndex;
  if (groupIndex !== undefined) {
    const withFace = pack.sprites.find(
      (sprite) =>
        sprite.groupIndex === groupIndex &&
        sprite.isBody === true &&
        sprite.face !== undefined &&
        sprite.face !== null,
    );
    if (withFace !== undefined) {
      return withFace;
    }
    const groupBody = pack.sprites.find(
      (sprite) => sprite.groupIndex === groupIndex && sprite.isBody === true,
    );
    if (groupBody !== undefined) {
      return groupBody;
    }
  }
  return defaultBodySprite(pack, packId);
}

function isValidFaceRect(
  rect: readonly [number, number, number, number] | null | undefined,
): rect is readonly [number, number, number, number] {
  if (rect === undefined || rect === null) {
    return false;
  }
  const [x0, y0, x1, y1] = rect;
  return x1 > x0 && y1 > y0 && x0 >= 0 && y0 >= 0;
}

/**
 * 将 `(packId, diffToken)` 解析为确定性渲染计划：
 * - 整身保护：`isWholeBody`、`isBody`、`geometrySource !== 'face-rect'`，
 *   或 `rawWidth > 512` / `rawWidth >= baseRawWidth * 0.75` 时强制走 `mode: 'whole'`，
 *   杜绝整身差分被缩进 `face` 框；
 * - 仅小尺寸 `face-rect` 贴片且同组基体有合法 `face` 框与原始尺寸时，走 `mode: 'face-patch'`。
 */
function defaultBodySpriteForGroup(
  pack: PortraitLayoutPack,
  packId: string,
  groupIndex: number,
): PortraitSprite | undefined {
  const withFace = pack.sprites.find(
    (sprite) =>
      sprite.groupIndex === groupIndex &&
      sprite.isBody === true &&
      sprite.face !== undefined &&
      sprite.face !== null,
  );
  if (withFace !== undefined) {
    return withFace;
  }
  const groupBody = pack.sprites.find(
    (sprite) => sprite.groupIndex === groupIndex && sprite.isBody === true,
  );
  if (groupBody !== undefined) {
    return groupBody;
  }
  const firstInGroup = pack.sprites.find((sprite) => sprite.groupIndex === groupIndex);
  return firstInGroup ?? defaultBodySprite(pack, packId);
}

export function resolvePortraitRenderPlan(
  packId: string,
  diffToken: string | null | undefined,
  layouts: PortraitLayoutTable,
): PortraitRenderPlan | null {
  const { basePackId, groupIndex: requestedGroupIndex } = parseVirtualGroupPortraitId(packId);
  const matched = findPortraitLayoutPack(layouts, basePackId);
  if (matched === undefined || matched.pack.sprites.length === 0) {
    return null;
  }
  const { packId: resolvedPackId, pack } = matched;
  const hasExplicitDiff = typeof diffToken === 'string' && diffToken.trim().length > 0;
  const target =
    !hasExplicitDiff && requestedGroupIndex !== null
      ? defaultBodySpriteForGroup(pack, resolvedPackId, requestedGroupIndex)
      : selectTargetSprite(pack, resolvedPackId, basePackId, diffToken);
  if (target === undefined) {
    return null;
  }

  const base = findGroupBaseSprite(pack, resolvedPackId, target);
  const baseRawWidth = base?.rawWidth ?? 0;
  const baseRawHeight = base?.rawHeight ?? 0;
  const faceRect = base?.face;

  const isOversizedForFacePatch =
    target.rawWidth !== undefined &&
    (target.rawWidth > WHOLE_BODY_RAW_WIDTH_GUARD ||
      (baseRawWidth > 0 && target.rawWidth >= baseRawWidth * WHOLE_BODY_BASE_WIDTH_RATIO));

  if (
    target.isWholeBody === true ||
    target.isBody === true ||
    target.geometrySource !== 'face-rect' ||
    isOversizedForFacePatch ||
    base === undefined ||
    base.name === target.name ||
    !isValidFaceRect(faceRect)
  ) {
    const looksLikeBareFacePatch =
      target.isBody !== true &&
      target.isWholeBody !== true &&
      !isOversizedForFacePatch &&
      /^\d+\$\d+$/u.test(target.name);
    if (looksLikeBareFacePatch && base !== undefined && base.name !== target.name) {
      return {
        mode: 'whole',
        packId: resolvedPackId,
        sprite: base.name,
      };
    }
    return {
      mode: 'whole',
      packId: resolvedPackId,
      sprite: target.name,
    };
  }

  return {
    mode: 'face-patch',
    packId: resolvedPackId,
    baseSprite: base.name,
    patchSprite: target.name,
    faceRect,
    baseRawWidth,
    baseRawHeight,
  };
}
