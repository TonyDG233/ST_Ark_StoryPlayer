/**
 * 合成旁路 JSONL：用于标注容错测试。
 * 含 1 行截断、1 行未知 op、1 行多余字段、1 行非 JSON 垃圾；全部为占位内容。
 */

function line(value: unknown): string {
  return JSON.stringify(value);
}

const ANNOTATION_JSONL_LINES: readonly string[] = [
  line({ slice: 1, op: 'stage.set', target: 'bg', payload: { id: 'bg-synthetic-01' } }),
  line({
    slice: 2,
    op: 'stage.set',
    target: 'slot0',
    payload: { portraitId: 'char-a', expr: 'normal' },
  }),
  '这不是 JSON 的占位行',
  line({ slice: 3, op: 'stage.patch', target: 'slot0', payload: { expr: 'smile' } }),
  line({ slice: 4, op: 'stage.unknown', target: 'slot9', payload: {} }),
  line({
    slice: 5,
    op: 'stage.set',
    target: 'speaker',
    payload: { speaker: '角色A', expr: 'normal' },
  }),
  line({
    slice: 6,
    op: 'meta.set',
    target: 'scene',
    payload: { id: 'scene-synthetic' },
    extra: true,
  }),
  line({ slice: 7, op: 'stage.clear', target: 'slot1', payload: {} }),
  '{"slice":8,"op":"stage.set"',
  line({ slice: 9, op: 'stage.set', target: 'bg', payload: { id: 'bg-synthetic-02' } }),
  line({ slice: 10, op: 'stage.patch', target: 'slot0', payload: { expr: 'calm' } }),
  line({ slice: 11, op: 'stage.clear', target: 'slot0', payload: {} }),
];

const VALID_ANNOTATION_JSONL_LINES: readonly string[] = [
  line({ slice: 1, op: 'stage.set', target: 'bg', payload: { id: 'bg-synthetic-01' } }),
  line({ slice: 2, op: 'stage.set', target: 'slot0', payload: { portraitId: 'char-a' } }),
  line({ slice: 3, op: 'stage.set', target: 'speaker', payload: { speaker: '角色A' } }),
  line({ slice: 4, op: 'stage.patch', target: 'slot0', payload: { expr: 'smile' } }),
  line({ slice: 5, op: 'meta.set', target: 'scene', payload: { id: 'scene-synthetic' } }),
  line({ slice: 6, op: 'stage.clear', target: 'slot0', payload: {} }),
];

/** 12 行混合样本：8 行合法 + 4 行各类非法。 */
export function makeAnnotationJsonl(): string {
  return ANNOTATION_JSONL_LINES.join('\n');
}

/** 6 行全合法样本，slice 严格递增。 */
export function makeValidAnnotationJsonl(): string {
  return VALID_ANNOTATION_JSONL_LINES.join('\n');
}

export { ANNOTATION_JSONL_LINES, VALID_ANNOTATION_JSONL_LINES };
