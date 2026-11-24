/**
 * `data/generated/character_geometry.json` 契约：逐角色原版立绘尺寸与偏移。
 * 只含数值与资源名；本文件不依赖 DOM / ST / Node，也不发起任何网络请求。
 */

import { z } from 'zod';

const NonEmptyStringSchema = z.string().min(1);

export const GeometryVectorSchema = z
  .object({
    x: z.number(),
    y: z.number(),
  })
  .strict();

export const GeometryFaceSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
  })
  .strict();

export const GeometrySpriteSchema = z
  .object({
    name: NonEmptyStringSchema,
    alpha: NonEmptyStringSchema.nullable(),
  })
  .strict();

export const CharacterGeometrySchema = z
  .object({
    size: GeometryVectorSchema,
    pos: GeometryVectorSchema,
    sprites: z.array(GeometrySpriteSchema),
    face: GeometryFaceSchema.optional(),
    estimated: z.boolean().optional(),
  })
  .strict();

export const GeometrySourceVersionSchema = z
  .object({
    hubs: NonEmptyStringSchema,
    link: NonEmptyStringSchema,
    counts: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict();

export const CharacterGeometryFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    sourceVersion: GeometrySourceVersionSchema,
    characters: z.record(NonEmptyStringSchema, CharacterGeometrySchema),
  })
  .strict();

export type GeometryVector = z.infer<typeof GeometryVectorSchema>;
export type GeometryFace = z.infer<typeof GeometryFaceSchema>;
export type GeometrySprite = z.infer<typeof GeometrySpriteSchema>;
export type CharacterGeometry = z.infer<typeof CharacterGeometrySchema>;
export type GeometrySourceVersion = z.infer<typeof GeometrySourceVersionSchema>;
export type CharacterGeometryFile = z.infer<typeof CharacterGeometryFileSchema>;
export type GeometryTable = Readonly<Record<string, CharacterGeometry>>;

export class GeometryValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`角色几何表校验失败：共 ${issues.length} 处问题`);
    this.name = 'GeometryValidationError';
    this.issues = issues;
  }
}

export function parseGeometryFile(input: unknown): CharacterGeometryFile {
  const result = CharacterGeometryFileSchema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  const issues = result.error.issues.map(
    (issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.message}`,
  );
  throw new GeometryValidationError(issues);
}
