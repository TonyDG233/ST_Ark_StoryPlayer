import { describe, expect, it } from 'vitest';
import {
  extractDirectorPlanBlock,
  parseAnnotationJsonl,
  stripModelReasoningAndFence,
} from '../../src/core/annotation/jsonl';
import { makeTolerantJsonl } from '../fixtures/synthetic/annotation-lines';

/** 构造长度精确可控的合法 JSONL 行（UTF-16 长度）。 */
function makePaddedLine(length: number): string {
  const head = '{"slice":1,"op":"stage.set","payload":{"pad":"';
  const tail = '"}}';
  return head + 'x'.repeat(length - head.length - tail.length) + tail;
}

describe('parseAnnotationJsonl', () => {
  it('剥离整段围栏后接受合法行（含乱序 slice 自动顺延重排）', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());

    expect(result.accepted.map((item) => item.slice)).toEqual([1, 3, 4, 7]);
  });

  it('整段围栏与 fence 行不产生 rejected，告警仅含乱序重排与垃圾行', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());

    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.some((w) => w.includes('第5行') && w.includes('顺延重排'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('第9行'))).toBe(true);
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

  it('slice 重复或倒序不再丢弃整拍，自动顺延重排为递增并记录 warning', () => {
    const result = parseAnnotationJsonl(makeTolerantJsonl());
    expect(result.rejected.find((item) => item.code === 'ORDER_VIOLATION')).toBeUndefined();
    expect(result.accepted.map((item) => item.slice)).toEqual([1, 3, 4, 7]);
    expect(result.warnings.some((w) => w.includes('第5行') && w.includes('4'))).toBe(true);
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

  it('超过 32768 字符的行被拒为 SCHEMA_ERROR 且不影响前后行；4097 与 32768 字符行正常通过', () => {
    const mediumLine = makePaddedLine(5000);
    expect(parseAnnotationJsonl(mediumLine).accepted).toHaveLength(1);

    const overLine = makePaddedLine(32769);
    expect(overLine.length).toBe(32769);

    const input = [
      '{"slice":1,"op":"stage.set","payload":{}}',
      overLine,
      '{"slice":3,"op":"stage.clear","payload":{}}',
    ].join('\n');
    const result = parseAnnotationJsonl(input);

    expect(result.accepted.map((item) => item.slice)).toEqual([1, 3]);
    const rejected = result.rejected.find((item) => item.line === 2);
    expect(rejected?.code).toBe('SCHEMA_ERROR');
    expect(rejected?.message).toBe('行超过 32768 字符上限');
  });

  it('32768 字符整行仍可通过', () => {
    const line = makePaddedLine(32768);
    expect(line.length).toBe(32768);

    const result = parseAnnotationJsonl(line);

    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toEqual([]);
  });

  it('无损剥离 <think> 与 <director_plan> 思考链块并可提取导演规划摘要', () => {
    const raw = [
      '<think>内部推理草稿</think>',
      '<director_plan>',
      '1. 选景 bg_rhodesroom',
      '2. 角色阿米娅入场',
      '</director_plan>',
      '```jsonl',
      '{"slice":1,"op":"stage.set","payload":{"background":"bg_rhodesroom"}}',
      '```',
    ].join('\n');

    expect(extractDirectorPlanBlock(raw)).toBe('1. 选景 bg_rhodesroom\n2. 角色阿米娅入场');
    const stripped = stripModelReasoningAndFence(raw);
    expect(stripped).not.toContain('director_plan');
    expect(stripped).not.toContain('内部推理草稿');
    const parsed = parseAnnotationJsonl(raw);
    expect(parsed.accepted).toHaveLength(1);
    expect(parsed.rejected).toEqual([]);
    expect(parsed.warnings).toEqual([]);
  });

  it('兼容未闭合 <director_plan>/<think> 块、说明文字包裹围栏及未闭合围栏', () => {
    const unclosedPlan = [
      '<director_plan>',
      '1. 先切罗德岛宿舍背景',
      '2. 接阿米娅入场',
      '```jsonl',
      '{"slice":1,"op":"stage.set","payload":{"background":"bg_rhodesroom"}}',
      '```',
    ].join('\n');
    expect(extractDirectorPlanBlock(unclosedPlan)).toContain('先切罗德岛宿舍背景');
    const r1 = parseAnnotationJsonl(unclosedPlan);
    expect(r1.accepted).toHaveLength(1);
    expect(r1.rejected).toEqual([]);

    const proseWrappedUnclosedFence = [
      '以下是本楼层的分镜标注结果：',
      '```jsonl',
      '{"slice":1,"op":"stage.set","payload":{"background":"bg_rhodesroom"}}',
      '{"slice":2,"op":"stage.clear","payload":{}}',
    ].join('\n');
    const r2 = parseAnnotationJsonl(proseWrappedUnclosedFence);
    expect(r2.accepted.map((item) => item.slice)).toEqual([1, 2]);
    expect(r2.rejected).toEqual([]);
  });
});
