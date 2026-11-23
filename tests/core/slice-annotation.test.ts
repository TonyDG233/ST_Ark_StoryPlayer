import { describe, expect, it } from 'vitest';
import {
  parseAnnotationLine,
  parseAnnotationLines,
} from '../../src/core/annotation/slice-annotation';

describe('parseAnnotationLine', () => {
  it('合法标注可解析', () => {
    const result = parseAnnotationLine('{"slice": 1, "op": "stage.set", "target": "scene-1"}');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.slice).toBe(1);
      expect(result.value.op).toBe('stage.set');
      expect(result.value.target).toBe('scene-1');
    }
  });

  it('非 JSON 返回 PARSE_ERROR', () => {
    const result = parseAnnotationLine('not json at all');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('PARSE_ERROR');
      expect(result.raw).toBe('not json at all');
    }
  });

  it('未知 op 被 strict schema 拒绝', () => {
    const result = parseAnnotationLine('{"slice": 1, "op": "stage.explode", "payload": {}}');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SCHEMA_ERROR');
    }
  });

  it('payload 默认是空对象', () => {
    const result = parseAnnotationLine('{"slice": 2, "op": "stage.clear"}');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.payload).toEqual({});
    }
  });

  it('多余字段被 strict 拒绝', () => {
    const result = parseAnnotationLine('{"slice": 1, "op": "meta.set", "extra": true}');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SCHEMA_ERROR');
    }
  });

  it('带 v:1 的标注可解析', () => {
    const result = parseAnnotationLine('{"v": 1, "slice": 1, "op": "stage.set", "payload": {}}');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.v).toBe(1);
    }
  });

  it('无 v 字段仍然合法（向后兼容）', () => {
    const result = parseAnnotationLine('{"slice": 1, "op": "stage.set", "payload": {}}');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.v).toBeUndefined();
    }
  });

  it('v:2 被 strict schema 拒绝', () => {
    const result = parseAnnotationLine('{"v": 2, "slice": 1, "op": "stage.set", "payload": {}}');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SCHEMA_ERROR');
    }
  });
});

describe('parseAnnotationLines', () => {
  it('空白行静默跳过（不计入 rejected）', () => {
    const { accepted, rejected } = parseAnnotationLines(['', '   ', '']);

    expect(accepted).toEqual([]);
    expect(rejected).toEqual([]);
  });

  it('slice 回退触发 ORDER_VIOLATION 且不中断后续校验', () => {
    const { accepted, rejected } = parseAnnotationLines([
      '{"slice": 1, "op": "stage.set", "payload": {}}',
      '{"slice": 3, "op": "stage.clear", "payload": {}}',
      '{"slice": 2, "op": "stage.clear", "payload": {}}',
      '{"slice": 4, "op": "stage.clear", "payload": {}}',
      'garbage',
    ]);

    expect(accepted.map((item) => item.slice)).toEqual([1, 3, 4]);
    expect(rejected.map((item) => item.code)).toEqual(['ORDER_VIOLATION', 'PARSE_ERROR']);
  });

  it('重复 slice 同样被拒绝', () => {
    const { accepted, rejected } = parseAnnotationLines([
      '{"slice": 5, "op": "stage.set", "payload": {}}',
      '{"slice": 5, "op": "stage.patch", "payload": {}}',
    ]);

    expect(accepted.map((item) => item.slice)).toEqual([5]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.code).toBe('ORDER_VIOLATION');
    expect(rejected[0]?.message).toContain('严格递增');
  });
});
