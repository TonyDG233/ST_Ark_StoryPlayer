import { describe, expect, it } from 'vitest';
import { parseAnnotationJsonl } from '../../src/core/annotation/jsonl';
import { makeTolerantJsonl } from '../fixtures/synthetic/annotation-lines';

/** 构造长度精确可控的合法 JSONL 行（UTF-16 长度）。 */
function makePaddedLine(length: number): string {
  const head = '{"slice":1,"op":"stage.set","payload":{"pad":"';
  const tail = '"}}';
  return head + 'x'.repeat(length - head.length - tail.length) + tail;
}

describe('parseAnnotationJsonl', () => {
  it('剥离整段围栏后接受合法行', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());

    expect(result.accepted.map((item) => item.slice)).toEqual([1, 3, 7]);
  });

  it('整段围栏与 fence 行不产生 rejected 或 warning', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('第9行');
    expect(result.rejected.some((item) => item.line === 1 || item.line === 11)).toBe(false);
  });

  it('thinking 块被剥离且不产生告警', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());

    expect(result.rejected.some((item) => item.line === 2)).toBe(false);
    expect(result.warnings.some((warning) => warning.includes('第2行'))).toBe(false);
  });

  it('单行合法 JSON 直接通过', () => {
    const result = parseAnnotationJsonl(
      '{"slice":1,"op":"stage.set","target":"bg","payload":{"id":"bg-synthetic"}}',
    );

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]?.slice).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('无法 parse 且无尾随 } 的行标记 TRUNCATED', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());
    const truncated = result.rejected.find((item) => item.code === 'TRUNCATED');

    expect(truncated?.line).toBe(8);
    expect(truncated?.raw.startsWith('{"slice":6')).toBe(true);
  });

  it('非 JSON 垃圾行只记 warning，不算 rejected', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());

    expect(result.rejected.some((item) => item.raw.includes('垃圾'))).toBe(false);
    expect(result.warnings.some((warning) => warning.includes('垃圾'))).toBe(true);
  });

  it('多余字段被 strict schema 拒绝', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());
    const extra = result.rejected.find((item) => item.line === 7);

    expect(extra?.code).toBe('SCHEMA_ERROR');
  });

  it('未知 op 被 schema 拒绝', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());
    const unknown = result.rejected.find((item) => item.code === 'SCHEMA_ERROR' && item.line === 6);

    expect(unknown).toBeDefined();
  });

  it('slice 乱序标记 ORDER_VIOLATION 且后续行继续接受', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());
    const order = result.rejected.find((item) => item.code === 'ORDER_VIOLATION');

    expect(order?.line).toBe(5);
    expect(result.accepted.map((item) => item.slice)).toEqual([1, 3, 7]);
  });

  it('行尾 // 注释被剥离后仍可解析', () => {
    const result = parseAnnotationJsonl('{"slice":2,"op":"stage.clear","payload":{}} // 说明文字');

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]?.slice).toBe(2);
  });

  it('空行与空白行静默跳过', () => {
    const result = parseAnnotationJsonl('\n   \n\t\n');

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('CRLF 输入与 LF 结果一致', () => {
    const lf = parseAnnotationJsonl(makeTolerantJsonl());
    const crlf = parseAnnotationJsonl(makeTolerantJsonl('\r\n'));

    expect(crlf).toEqual(lf);
  });

  it('畸形混合输入绝不抛异常', () => {
    const input = [
      '```jsonl',
      '<thinking>未闭合思考',
      '{"slice":1,"op":"stage.set",',
      '{"slice":2,"op":"stage.set","payload":{}}',
      '```',
      '###',
    ].join('\n');

    const result = parseAnnotationJsonl(input);

    expect(Array.isArray(result.accepted)).toBe(true);
    expect(Array.isArray(result.rejected)).toBe(true);
    expect(Array.isArray(result.warnings)).toBe(true);
    expect(result.rejected.some((item) => item.code === 'TRUNCATED')).toBe(true);
    expect(result.accepted.map((item) => item.slice)).toEqual([2]);
  });

  it('超过 4096 字符的行被拒为 SCHEMA_ERROR 且不影响前后行', () => {
    const line = makePaddedLine(4097);
    expect(line.length).toBe(4097);

    const input = [
      '{"slice":1,"op":"stage.set","payload":{}}',
      line,
      '{"slice":3,"op":"stage.clear","payload":{}}',
    ].join('\n');
    const result = parseAnnotationJsonl(input);

    expect(result.accepted.map((item) => item.slice)).toEqual([1, 3]);
    const rejected = result.rejected.find((item) => item.line === 2);
    expect(rejected?.code).toBe('SCHEMA_ERROR');
    expect(rejected?.message).toBe('行超过 4096 字符上限');
  });

  it('4096 字符整行仍可通过', () => {
    const line = makePaddedLine(4096);
    expect(line.length).toBe(4096);

    const result = parseAnnotationJsonl(line);

    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toEqual([]);
  });
});
