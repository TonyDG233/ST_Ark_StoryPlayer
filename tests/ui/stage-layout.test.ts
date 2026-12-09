import { describe, expect, it } from 'vitest';
import type {
  PortraitLayoutPack,
  PortraitLayoutTable,
  PortraitSprite,
} from '../../src/core/data/catalogs';
import {
  computeActorBox,
  computeSlotCenterX,
  findPortraitLayoutPack,
  parseVirtualGroupPortraitId,
  resolvePortraitRenderPlan,
  SLOT_POS,
  type StagePos,
} from '../../src/ui/stage-layout';

function makeSprite(overrides: Partial<PortraitSprite> & { name: string }): PortraitSprite {
  return {
    onlineName: overrides.name.replace(/\$/gu, '%24'),
    alias: '',
    availability: 'local+online',
    alpha: null,
    ...overrides,
  };
}

function makePack(
  width: number,
  posX: number,
  posY: number,
  sprites: PortraitSprite[] = [],
  bodySprite?: string,
): PortraitLayoutPack {
  return {
    ...(bodySprite === undefined ? {} : { bodySprite }),
    geometrySource: 'prts-pos-size',
    width,
    height: width,
    left: posX - width / 2,
    top: 720 - posY - width / 2,
    size: { x: width, y: width },
    pos: { x: posX, y: posY },
    onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/test/',
    sprites,
  };
}

const AMIYA = makePack(
  1090,
  0,
  203,
  [
    makeSprite({
      name: 'char_002_amiya_1',
      alpha: 'char_002_amiya_1[alpha]',
      isBody: true,
      isWholeBody: false,
      geometrySource: 'prts-pos-size',
      rawWidth: 1024,
      rawHeight: 1024,
      groupIndex: 0,
    }),
    makeSprite({
      name: 'char_002_amiya_3',
      alpha: 'char_002_amiya_3[alpha]',
      isBody: true,
      isWholeBody: false,
      geometrySource: 'prts-pos-size',
      rawWidth: 1024,
      rawHeight: 1024,
      groupIndex: 0,
    }),
  ],
  'char_002_amiya_1',
);

const KALTSIT = makePack(
  890,
  0,
  180,
  [
    makeSprite({
      name: 'avg_003_kalts_1$1',
      isBody: true,
      isWholeBody: false,
      geometrySource: 'prts-pos-size',
      face: [551, 62, 687, 243],
      rawWidth: 1280,
      rawHeight: 1280,
      groupIndex: 0,
    }),
    makeSprite({
      name: '2$1',
      isBody: false,
      isWholeBody: false,
      geometrySource: 'face-rect',
      face: null,
      rawWidth: 256,
      rawHeight: 256,
      groupIndex: 0,
    }),
    makeSprite({
      name: '9$1',
      isBody: false,
      isWholeBody: true,
      geometrySource: 'face-rect',
      face: null,
      rawWidth: 1280,
      rawHeight: 1280,
      groupIndex: 0,
    }),
    makeSprite({
      name: '10$1',
      // 模拟无标记但大尺寸（>512px）的整身差分，必须被尺寸防线拦回 whole
      isBody: false,
      isWholeBody: false,
      geometrySource: 'face-rect',
      face: null,
      rawWidth: 1024,
      rawHeight: 1024,
      groupIndex: 0,
    }),
    makeSprite({
      name: '11$1',
      // 模拟 <=512 但 >= baseRawWidth*0.75 的情况（此处另测 400 vs base 500）
      isBody: false,
      isWholeBody: false,
      geometrySource: 'face-rect',
      face: null,
      rawWidth: 960,
      rawHeight: 960,
      groupIndex: 0,
    }),
  ],
  'avg_003_kalts_1$1',
);

const REED = makePack(1050, 100, 185);

describe('SLOT_POS', () => {
  it('四槽位固定映射到 l/m/r/c', () => {
    expect(SLOT_POS).toEqual({ 0: 'l', 1: 'm', 2: 'r', 3: 'c' });
  });
});

describe('computeActorBox', () => {
  it('阿米娅 1090 / (0,203) 居中：left 95、top -28、中心 640、固定叠放序 m=1', () => {
    const box = computeActorBox(AMIYA, 'm');

    expect(box).toEqual({ left: 95, top: -28, width: 1090, height: 1090, z: 1 });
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

  it('l/r 参数化遵循二进制真源 640±200（440 / 840，间距 400px），并支持自定义 slotDelta', () => {
    const leftBox = computeActorBox(AMIYA, 'l');
    const rightBox = computeActorBox(AMIYA, 'r');
    const centerBox = computeActorBox(AMIYA, 'c');

    expect(leftBox.left + leftBox.width / 2).toBe(440);
    expect(rightBox.left + rightBox.width / 2).toBe(840);
    expect(rightBox.left - leftBox.left).toBe(400);
    expect(centerBox.left + centerBox.width / 2).toBe(640);

    expect(computeSlotCenterX('l', 1600, 260)).toBe(540);
    expect(computeSlotCenterX('r', 1600, 260)).toBe(1060);
  });

  it('scale 同时缩放宽高并以中心/底边重算，dx 向右为正、dy 向上为正（DOM top 取负）', () => {
    const scaled = computeActorBox(AMIYA, 'm', { scale: 2 });
    expect(scaled.width).toBe(2180);
    expect(scaled.height).toBe(2180);
    expect(scaled.left).toBe(-450);
    expect(scaled.top).toBe(-573);

    const base = computeActorBox(AMIYA, 'm');
    const shifted = computeActorBox(AMIYA, 'm', { dx: 25, dy: 40 });
    expect(shifted.left).toBe(base.left + 25);
    expect(shifted.top).toBe(base.top - 40);
  });

  it('stageW/stageH 缩放站位与基线', () => {
    const box = computeActorBox(AMIYA, 'm', { stageW: 640, stageH: 360 });
    expect(box.left).toBe(320 - 545);
    expect(box.top).toBe(360 - 545 - 203);
  });

  it('固定叠放序对齐客户端 panel_character：m(1) < l(2) < r(3) < c(4)', () => {
    const order: StagePos[] = ['m', 'l', 'r', 'c'];
    const z = order.map((pos) => computeActorBox(AMIYA, pos).z);
    expect(z).toEqual([1, 2, 3, 4]);
  });
});

describe('resolvePortraitRenderPlan', () => {
  const smallBasePack = makePack(
    500,
    0,
    150,
    [
      makeSprite({
        name: 'small_base$1',
        isBody: true,
        isWholeBody: false,
        geometrySource: 'prts-pos-size',
        face: [100, 50, 220, 170],
        rawWidth: 500,
        rawHeight: 500,
        groupIndex: 0,
      }),
      makeSprite({
        name: '1$1',
        // rawWidth=400 <= 512，但 >= 500*0.75 (375)，必须被比例防线拦回 whole
        isBody: false,
        isWholeBody: false,
        geometrySource: 'face-rect',
        rawWidth: 400,
        rawHeight: 400,
        groupIndex: 0,
      }),
    ],
    'small_base$1',
  );

  const layouts: PortraitLayoutTable = {
    char_002_amiya_1: AMIYA,
    avg_003_kalts_1: KALTSIT,
    small_pack: smallBasePack,
  };

  it('整身立绘（阿米娅 #3）走 whole 模式', () => {
    expect(resolvePortraitRenderPlan('char_002_amiya_1', '3', layouts)).toEqual({
      mode: 'whole',
      packId: 'char_002_amiya_1',
      sprite: 'char_002_amiya_3',
    });
  });

  it('小尺寸 face-rect 贴片（凯尔希 #2$1）走 face-patch 模式并携带基体 face 框', () => {
    expect(resolvePortraitRenderPlan('avg_003_kalts_1', '2$1', layouts)).toEqual({
      mode: 'face-patch',
      packId: 'avg_003_kalts_1',
      baseSprite: 'avg_003_kalts_1$1',
      patchSprite: '2$1',
      faceRect: [551, 62, 687, 243],
      baseRawWidth: 1280,
      baseRawHeight: 1280,
    });
  });

  it('isWholeBody=true 即使 geometrySource=face-rect 也强制走 whole', () => {
    expect(resolvePortraitRenderPlan('avg_003_kalts_1', '9$1', layouts)).toEqual({
      mode: 'whole',
      packId: 'avg_003_kalts_1',
      sprite: '9$1',
    });
  });

  it('尺寸防线：无标记但 rawWidth > 512 强制走 whole，绝不缩进 face 框', () => {
    expect(resolvePortraitRenderPlan('avg_003_kalts_1', '10$1', layouts)).toEqual({
      mode: 'whole',
      packId: 'avg_003_kalts_1',
      sprite: '10$1',
    });
  });

  it('尺寸防线：rawWidth <= 512 但 >= baseRawWidth * 0.75 强制走 whole', () => {
    expect(resolvePortraitRenderPlan('small_pack', '1$1', layouts)).toEqual({
      mode: 'whole',
      packId: 'small_pack',
      sprite: '1$1',
    });
  });

  it('无差异标记时回退 bodySprite（整身）', () => {
    expect(resolvePortraitRenderPlan('avg_003_kalts_1', undefined, layouts)).toEqual({
      mode: 'whole',
      packId: 'avg_003_kalts_1',
      sprite: 'avg_003_kalts_1$1',
    });
  });

  it('兼容 face_emotions v3 复合主键（packId|groupIndex|spriteName）并精确命中 face-patch 与 whole', () => {
    expect(resolvePortraitRenderPlan('avg_003_kalts_1', 'avg_003_kalts_1|0|2$1', layouts)).toEqual({
      mode: 'face-patch',
      packId: 'avg_003_kalts_1',
      baseSprite: 'avg_003_kalts_1$1',
      patchSprite: '2$1',
      faceRect: [551, 62, 687, 243],
      baseRawWidth: 1280,
      baseRawHeight: 1280,
    });
    expect(
      resolvePortraitRenderPlan('char_002_amiya_1', 'char_002_amiya_1|0|char_002_amiya_3', layouts),
    ).toEqual({
      mode: 'whole',
      packId: 'char_002_amiya_1',
      sprite: 'char_002_amiya_3',
    });
  });

  it('未知包或空 sprites 返回 null', () => {
    expect(resolvePortraitRenderPlan('missing', '1', layouts)).toBeNull();
    expect(resolvePortraitRenderPlan('empty', '1', { empty: makePack(900, 0, 180) })).toBeNull();
  });

  it('支持同包多组派生子形态 packId@gN：查表剥离后缀、默认基体锁死目标组且渲染计划还原真实 packId', () => {
    expect(parseVirtualGroupPortraitId('avg_1014_nearl2_1@g1')).toEqual({
      basePackId: 'avg_1014_nearl2_1',
      groupIndex: 1,
    });
    expect(parseVirtualGroupPortraitId('avg_1014_nearl2_1')).toEqual({
      basePackId: 'avg_1014_nearl2_1',
      groupIndex: null,
    });

    const multiGroupPack = makePack(
      1024,
      0,
      180,
      [
        makeSprite({
          name: 'avg_1014_nearl2_1$1',
          isBody: true,
          isWholeBody: false,
          geometrySource: 'prts-pos-size',
          face: [400, 100, 600, 300],
          rawWidth: 1024,
          rawHeight: 1024,
          groupIndex: 0,
        }),
        makeSprite({
          name: 'avg_1014_nearl2_1$2',
          isBody: true,
          isWholeBody: false,
          geometrySource: 'prts-pos-size',
          face: [410, 95, 610, 295],
          rawWidth: 1024,
          rawHeight: 1024,
          groupIndex: 1,
        }),
        makeSprite({
          name: '2$2',
          isBody: false,
          isWholeBody: false,
          geometrySource: 'face-rect',
          face: null,
          rawWidth: 256,
          rawHeight: 256,
          groupIndex: 1,
        }),
      ],
      'avg_1014_nearl2_1$1',
    );
    const table: PortraitLayoutTable = { avg_1014_nearl2_1: multiGroupPack };

    expect(findPortraitLayoutPack(table, 'avg_1014_nearl2_1@g1')?.packId).toBe('avg_1014_nearl2_1');

    // 不带 diffToken 时，@g1 自动落到 groupIndex=1 的基体，绝不回落 g0
    expect(resolvePortraitRenderPlan('avg_1014_nearl2_1@g1', undefined, table)).toEqual({
      mode: 'whole',
      packId: 'avg_1014_nearl2_1',
      sprite: 'avg_1014_nearl2_1$2',
    });

    // 带 g1 贴片 diffToken 时，正确叠加在 groupIndex=1 的基体上且 packId 为真实目录名
    expect(resolvePortraitRenderPlan('avg_1014_nearl2_1@g1', '2$2', table)).toEqual({
      mode: 'face-patch',
      packId: 'avg_1014_nearl2_1',
      baseSprite: 'avg_1014_nearl2_1$2',
      patchSprite: '2$2',
      faceRect: [410, 95, 610, 295],
      baseRawWidth: 1024,
      baseRawHeight: 1024,
    });
  });

  it('online-only 立绘包 baseRawWidth/Height 为 0 但具备有效 faceRect 时仍返回 face-patch', () => {
    const onlineOnlyPack = makePack(
      1024,
      0,
      100,
      [
        makeSprite({
          name: 'avg_4247_oxi_1$1',
          isBody: true,
          isWholeBody: false,
          geometrySource: 'prts-pos-size',
          face: [920, 262, 1029, 352],
          rawWidth: undefined,
          rawHeight: undefined,
          groupIndex: 0,
        }),
        makeSprite({
          name: '1$1',
          isBody: false,
          isWholeBody: false,
          geometrySource: 'face-rect',
          face: null,
          rawWidth: undefined,
          rawHeight: undefined,
          groupIndex: 0,
        }),
      ],
      'avg_4247_oxi_1$1',
    );
    const table: PortraitLayoutTable = { avg_4247_oxi_1: onlineOnlyPack };

    expect(resolvePortraitRenderPlan('avg_4247_oxi_1', '1$1', table)).toEqual({
      mode: 'face-patch',
      packId: 'avg_4247_oxi_1',
      baseSprite: 'avg_4247_oxi_1$1',
      patchSprite: '1$1',
      faceRect: [920, 262, 1029, 352],
      baseRawWidth: 0,
      baseRawHeight: 0,
    });
  });

  it('裸脸贴片（1$1）缺失有效 faceRect 时回退到 bodySprite 整图而非裸渲染贴片', () => {
    const brokenPack = makePack(
      1024,
      0,
      100,
      [
        makeSprite({
          name: 'avg_4247_oxi_1$1',
          isBody: true,
          isWholeBody: false,
          geometrySource: 'prts-pos-size',
          face: null,
          rawWidth: undefined,
          rawHeight: undefined,
          groupIndex: 0,
        }),
        makeSprite({
          name: '1$1',
          isBody: false,
          isWholeBody: false,
          geometrySource: 'face-rect',
          face: null,
          rawWidth: undefined,
          rawHeight: undefined,
          groupIndex: 0,
        }),
      ],
      'avg_4247_oxi_1$1',
    );
    const table: PortraitLayoutTable = { avg_4247_oxi_1: brokenPack };

    expect(resolvePortraitRenderPlan('avg_4247_oxi_1', '1$1', table)).toEqual({
      mode: 'whole',
      packId: 'avg_4247_oxi_1',
      sprite: 'avg_4247_oxi_1$1',
    });
  });
});
