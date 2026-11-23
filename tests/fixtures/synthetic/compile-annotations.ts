/**
 * 合成标注编译夹具：合法行、幻觉资源、8 情绪、meta.set、stage.clear 与全非法楼。
 * 全部为占位内容，不含任何官方剧情或资源。
 */

export const ALL_EIGHT_EMOTIONS = [
  '平静',
  '开心',
  '微笑',
  '沉思',
  '严肃',
  '惊讶',
  '生气',
  '担忧',
] as const;

export const COMPILE_ALLOWED_ASSETS = {
  backgrounds: ['bg-01', 'bg-02', 'bg-03', 'bg-04'],
  portraits: ['p-01', 'p-02', 'p-03'],
  bgms: ['bgm-01', 'bgm-02'],
} as const;

export const COMPILE_EMOTION_MAP = {
  'p-01': {
    平静: 'calm',
    开心: 'happy',
    微笑: 'smile',
    沉思: 'think',
    严肃: 'serious',
    惊讶: 'surprise',
    生气: 'angry',
    担忧: 'worry',
  },
  'p-02': {
    平静: 'calm',
  },
  'p-03': {
    平静: 'calm',
    开心: 'happy',
    微笑: 'smile',
    沉思: 'think',
    严肃: 'serious',
    惊讶: 'surprise',
    生气: 'angry',
    担忧: 'worry',
  },
} as const;

export function toJsonlLine(value: unknown): string {
  return JSON.stringify(value);
}

/** 17 行混合样本：合法映射 + 幻觉背景/BGM/立绘 + 情绪未命中 + meta.set + stage.clear。 */
export function makeCompileAnnotationsJsonl(): string {
  const lines: readonly unknown[] = [
    { slice: 1, op: 'stage.set', payload: { background: 'bg-01', bgm: 'bgm-01' } },
    { slice: 2, op: 'stage.set', payload: { text: '旁白一。' } },
    { slice: 3, op: 'stage.set', payload: { speaker: '角色A', text: '对白一。' } },
    { slice: 4, op: 'stage.set', payload: { sfx: 'sfx-01' } },
    {
      slice: 5,
      op: 'stage.set',
      payload: {
        actors: [
          { action: 'enter', slot: 0, portraitId: 'p-01', emotion: '开心' },
          { action: 'enter', slot: 1, portraitId: 'p-02', emotion: '平静' },
        ],
      },
    },
    {
      slice: 6,
      op: 'stage.patch',
      payload: {
        actors: [{ action: 'pose', slot: 0, portraitId: 'p-01', emotion: '生气' }],
      },
    },
    {
      slice: 7,
      op: 'stage.patch',
      payload: { actors: [{ action: 'exit', slot: 2 }] },
    },
    {
      slice: 8,
      op: 'stage.set',
      payload: { cameraShake: { amplitude: 20, durationMs: 200 } },
    },
    {
      slice: 9,
      op: 'stage.set',
      payload: { flash: { color: '#ffffff', durationMs: 100 } },
    },
    {
      slice: 10,
      op: 'stage.set',
      payload: { fade: { direction: 'out', color: '#000000', durationMs: 150 } },
    },
    { slice: 11, op: 'stage.set', payload: { background: 'bg-hallucinated' } },
    { slice: 12, op: 'stage.set', payload: { bgm: 'bgm-hallucinated' } },
    {
      slice: 13,
      op: 'stage.set',
      payload: { actors: [{ action: 'enter', slot: 2, portraitId: 'p-hallucinated' }] },
    },
    {
      slice: 14,
      op: 'stage.set',
      payload: {
        actors: [
          { action: 'enter', slot: 3, portraitId: 'p-03', emotion: '担忧' },
          { action: 'enter', slot: 0, portraitId: 'p-02', emotion: '未知情绪' },
        ],
      },
    },
    { slice: 15, op: 'meta.set', payload: { id: 'scene-01' } },
    { slice: 16, op: 'stage.clear', payload: {} },
    { slice: 17, op: 'stage.set', payload: { background: 'bg-02' } },
  ];
  return lines.map(toJsonlLine).join('\n');
}

/** 8 行情绪级联：同一立绘 p-01 依次请求 8 种情绪。 */
export function makeEmotionCascadeJsonl(): string {
  return ALL_EIGHT_EMOTIONS.map((emotion, index) =>
    toJsonlLine({
      slice: index + 1,
      op: 'stage.set',
      payload: { actors: [{ action: 'enter', slot: 0, portraitId: 'p-01', emotion }] },
    }),
  ).join('\n');
}

/** 2 行全部非法：1 行未知 op（schema 拒绝）+ 1 行截断。 accepted === 0。 */
export function makeAllRejectedJsonl(): string {
  return ['{"slice":1,"op":"stage.bogus","payload":{}}', '{"slice":2,"op":"stage.set"'].join('\n');
}
