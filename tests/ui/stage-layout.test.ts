import { describe, expect, it } from 'vitest';
import type { CharacterGeometry, GeometryTable } from '../../src/core/data/geometry';
import {
  computeActorBox,
  resolveSpriteKey,
  SLOT_POS,
  type StagePos,
} from '../../src/ui/stage-layout';

function character(
  width: number,
  posX: number,
  posY: number,
  sprites: CharacterGeometry['sprites'] = [],
): CharacterGeometry {
  return { size: { x: width, y: width }, pos: { x: posX, y: posY }, sprites };
}

const AMIYA = character(1090, 0, 203, [
  { name: 'char_002_amiya_1', alpha: 'char_002_amiya_1[alpha]' },
  { name: 'char_002_amiya_3', alpha: 'char_002_amiya_3[alpha]' },
]);
const KALTSIT = character(890, 0, 180);
const REED = character(1050, 100, 185);

describe('SLOT_POS', () => {
  it('四槽位固定映射到 l/m/r/c', () => {
    expect(SLOT_POS).toEqual({ 0: 'l', 1: 'm', 2: 'r', 3: 'c' });
  });
});

describe('computeActorBox', () => {
  it('阿米娅 1090 / (0,203) 居中：left 95、top -28、中心 640', () => {
    const box = computeActorBox(AMIYA, 'm');

    expect(box).toEqual({ left: 95, top: -28, width: 1090, height: 1090, z: 2 });
    expect(box.left + box.width / 2).toBe(640);
  });

  it('卡尔希 890 / (0,180)：left 195、top 95', () => {
    const box = computeActorBox(KALTSIT, 'm');

    expect(box.left).toBe(195);
    expect(box.top).toBe(95);
  });

  it('里德 1050 / (100,185)：left 215、top 10', () => {
    const box = computeActorBox(REED, 'm');

    expect(box.left).toBe(215);
    expect(box.top).toBe(10);
  });

  it('l/r 使用 440/840 基准，c 居中于 640', () => {
    expect(computeActorBox(AMIYA, 'l').left).toBe(-105);
    expect(computeActorBox(AMIYA, 'r').left).toBe(295);
    expect(computeActorBox(AMIYA, 'c').left).toBe(95);
  });

  it('scale 同时缩放宽高并以中心/底边重算，dx/dy 叠加偏移', () => {
    const scaled = computeActorBox(AMIYA, 'm', { scale: 2 });
    expect(scaled.width).toBe(2180);
    expect(scaled.height).toBe(2180);
    expect(scaled.left).toBe(-450);
    expect(scaled.top).toBe(-573);

    const base = computeActorBox(AMIYA, 'm');
    const shifted = computeActorBox(AMIYA, 'm', { dx: 25, dy: 40 });
    expect(shifted.left).toBe(base.left + 25);
    expect(shifted.top).toBe(base.top + 40);
  });

  it('stageW/stageH 缩放站位与基线', () => {
    const box = computeActorBox(AMIYA, 'm', { stageW: 640, stageH: 360 });
    expect(box.left).toBe(320 - 545);
    expect(box.top).toBe(360 - 545 - 203);
  });

  it('z 顺序 l < m < r < c', () => {
    const order: StagePos[] = ['l', 'm', 'r', 'c'];
    const z = order.map((pos) => computeActorBox(AMIYA, pos).z);
    expect(z).toEqual([1, 2, 3, 4]);
  });
});

describe('resolveSpriteKey', () => {
  const geo: GeometryTable = {
    char_002_amiya_1: AMIYA,
    avg_idx_1: character(900, 0, 180, [
      { name: '1$1', alpha: '1$[alpha]' },
      { name: '3$1', alpha: '3$[alpha]' },
      { name: '10$1', alpha: null },
    ]),
    avg_prefix_1: character(900, 0, 180, [{ name: 'avg_prefix_1-1$1', alpha: null }]),
  };

  it('阿米娅 #3 → char_002_amiya_3 及其 alpha', () => {
    expect(resolveSpriteKey('char_002_amiya_1', '3', geo)).toEqual({
      sprite: 'char_002_amiya_3',
      alpha: 'char_002_amiya_3[alpha]',
    });
  });

  it('无差异标记时回退首个 sprite', () => {
    expect(resolveSpriteKey('char_002_amiya_1', undefined, geo)).toEqual({
      sprite: 'char_002_amiya_1',
      alpha: 'char_002_amiya_1[alpha]',
    });
  });

  it('portraitId 本身即 sprite 名时直接命中', () => {
    expect(resolveSpriteKey('avg_prefix_1-1$1', undefined, geo)).toEqual({
      sprite: 'avg_prefix_1-1$1',
      alpha: null,
    });
  });

  it('索引式 sprite 3 → 3$1', () => {
    expect(resolveSpriteKey('avg_idx_1', '3', geo)).toEqual({
      sprite: '3$1',
      alpha: '3$[alpha]',
    });
  });

  it('1$1 直接作为 sprite', () => {
    expect(resolveSpriteKey('avg_idx_1', '1$1', geo)).toEqual({
      sprite: '1$1',
      alpha: '1$[alpha]',
    });
    expect(resolveSpriteKey('avg_prefix_1', '1$1', geo)).toEqual({
      sprite: '1$1',
      alpha: null,
    });
  });

  it('无匹配差异时回退首个 sprite', () => {
    expect(resolveSpriteKey('char_002_amiya_1', '99', geo)).toEqual({
      sprite: 'char_002_amiya_1',
      alpha: 'char_002_amiya_1[alpha]',
    });
  });

  it('未知包或空 sprites 返回 null', () => {
    expect(resolveSpriteKey('missing', '3', geo)).toBeNull();
    expect(resolveSpriteKey('empty', '3', { empty: character(900, 0, 180) })).toBeNull();
  });
});
