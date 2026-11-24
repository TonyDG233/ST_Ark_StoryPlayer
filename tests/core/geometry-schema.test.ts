import { describe, expect, it } from 'vitest';
import {
  CharacterGeometryFileSchema,
  GeometryValidationError,
  parseGeometryFile,
} from '../../src/core/data/geometry';

function validPayload(): unknown {
  return {
    schemaVersion: 1,
    sourceVersion: {
      hubs: 'sha256:hubs',
      link: 'sha256:link',
      counts: { hubs: 2, link: 1, characters: 1, estimated: 0 },
    },
    characters: {
      pack: {
        size: { x: 1024, y: 1024 },
        pos: { x: 0, y: 190 },
        sprites: [{ name: 'pack', alpha: 'pack[alpha]' }],
        face: { x: 1, y: 2, w: 30, h: 40 },
      },
    },
  };
}

function withCharacter(patch: Record<string, unknown>): unknown {
  const payload = validPayload() as {
    characters: Record<string, Record<string, unknown>>;
  };
  payload.characters.pack = { ...payload.characters.pack, ...patch };
  return payload;
}

describe('parseGeometryFile', () => {
  it('接受合法几何表并可重复解析', () => {
    const parsed = parseGeometryFile(validPayload());

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.characters.pack?.size).toEqual({ x: 1024, y: 1024 });
    expect(parsed.characters.pack?.sprites).toEqual([{ name: 'pack', alpha: 'pack[alpha]' }]);
    expect(parseGeometryFile(parsed)).toEqual(parsed);
  });

  it('estimated 与 alpha=null 均可选', () => {
    const payload = withCharacter({
      sprites: [{ name: 'pack', alpha: null }],
      estimated: true,
    });
    const parsed = parseGeometryFile(payload);
    expect(parsed.characters.pack?.estimated).toBe(true);
    expect(parsed.characters.pack?.sprites[0]?.alpha).toBeNull();
  });

  it('strict 拒绝未知字段', () => {
    expect(() => parseGeometryFile({ ...(validPayload() as object), extra: true })).toThrow(
      GeometryValidationError,
    );
    expect(() => parseGeometryFile(withCharacter({ mystery: 1 }))).toThrow(GeometryValidationError);
  });

  it('拒绝坏坐标、空 sprite 名与负数计数', () => {
    expect(() => parseGeometryFile(withCharacter({ size: { x: 'big', y: 1024 } }))).toThrow(
      GeometryValidationError,
    );
    expect(() =>
      parseGeometryFile(withCharacter({ sprites: [{ name: '', alpha: null }] })),
    ).toThrow(GeometryValidationError);
    expect(() => parseGeometryFile(withCharacter({ sprites: [{ name: 'a', alpha: 3 }] }))).toThrow(
      GeometryValidationError,
    );

    const badCounts = validPayload() as {
      sourceVersion: { counts: Record<string, number> };
    };
    badCounts.sourceVersion.counts = { characters: -1 };
    expect(() => parseGeometryFile(badCounts)).toThrow(GeometryValidationError);
  });

  it('face 尺寸必须为正数', () => {
    expect(() => parseGeometryFile(withCharacter({ face: { x: 0, y: 0, w: 0, h: 10 } }))).toThrow(
      GeometryValidationError,
    );
  });

  it('schemaVersion 必须为 1', () => {
    const payload = validPayload() as { schemaVersion: number };
    payload.schemaVersion = 2;
    expect(CharacterGeometryFileSchema.safeParse(payload).success).toBe(false);
    expect(() => parseGeometryFile(payload)).toThrow(GeometryValidationError);
  });

  it('错误信息带路径', () => {
    try {
      parseGeometryFile(withCharacter({ size: { x: 1 } }));
      throw new Error('应当抛出');
    } catch (error) {
      expect(error).toBeInstanceOf(GeometryValidationError);
      const issues = (error as GeometryValidationError).issues;
      expect(issues.some((issue) => issue.includes('characters.pack.size.y'))).toBe(true);
    }
  });
});
