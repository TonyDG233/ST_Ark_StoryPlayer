/**
 * 演练台的合成资源清单（纯路由，不落地任何文件）。
 * 文件名必须与 `server.mjs` 的 `/assets/:name` 生成器保持一致；
 * 立绘 A 带合成元数据走 Canvas，立绘 B 无坐标走 <img>。
 */

import type { AllowedAssets, EmotionMap } from '../../src/core/compile/from-annotations';
import type { AssetKind, AssetResolver } from '../../src/ui/asset-loader';
import type { SpriteMeta } from '../../src/ui/sprites';

export const PORTRAIT_IDS = ['portrait-a', 'portrait-b'] as const;
export const BACKGROUND_IDS = ['bg-roof', 'bg-hall', 'bg-street'] as const;
export const BGM_IDS = ['bgm-theme'] as const;
export const SFX_IDS = ['sfx-click'] as const;
export const EXPRESSION_IDS = [
  'expr-a-calm',
  'expr-a-happy',
  'expr-a-smile',
  'expr-a-think',
  'expr-a-serious',
  'expr-a-surprise',
  'expr-a-angry',
  'expr-a-worry',
] as const;

/** 故意指向 404 的逻辑 id，供「缺失立绘」脏数据预设使用。 */
export const BROKEN_PORTRAIT_ID = 'portrait-broken';

const ASSET_URLS: Readonly<Record<AssetKind, Readonly<Record<string, string>>>> = {
  portrait: {
    'portrait-a': '/assets/portrait-a.svg',
    'portrait-b': '/assets/portrait-b.svg',
    'expr-a-calm': '/assets/expr-a-calm.svg',
    'expr-a-happy': '/assets/expr-a-happy.svg',
    'expr-a-smile': '/assets/expr-a-smile.svg',
    'expr-a-think': '/assets/expr-a-think.svg',
    'expr-a-serious': '/assets/expr-a-serious.svg',
    'expr-a-surprise': '/assets/expr-a-surprise.svg',
    'expr-a-angry': '/assets/expr-a-angry.svg',
    'expr-a-worry': '/assets/expr-a-worry.svg',
    [BROKEN_PORTRAIT_ID]: '/assets/missing/portrait-broken.svg',
  },
  background: {
    'bg-roof': '/assets/bg-roof.svg',
    'bg-hall': '/assets/bg-hall.svg',
    'bg-street': '/assets/bg-street.svg',
  },
  cg: {
    'cg-01': '/assets/cg-01.svg',
  },
  bgm: {
    'bgm-theme': '/assets/silent.wav',
  },
  sfx: {
    'sfx-click': '/assets/silent.wav',
  },
};

export function createPlaygroundResolver(): AssetResolver {
  return {
    resolve(logicalId, kind) {
      return ASSET_URLS[kind][logicalId] ?? null;
    },
  };
}

/** 立绘 A 有画布坐标与表情贴片；立绘 B 留空，渲染层自动退回整身 <img>。 */
export const PLAYGROUND_SPRITE_META: SpriteMeta = {
  'portrait-a': {
    canvasWidth: 600,
    canvasHeight: 900,
    faceSize: { x: 200, y: 120, width: 200, height: 200 },
    exprLogicalIds: {
      calm: 'expr-a-calm',
      happy: 'expr-a-happy',
      smile: 'expr-a-smile',
      think: 'expr-a-think',
      serious: 'expr-a-serious',
      surprise: 'expr-a-surprise',
      angry: 'expr-a-angry',
      worry: 'expr-a-worry',
    },
    fallbackExprLogicalId: 'expr-a-calm',
  },
  'portrait-b': {},
};

export const DEFAULT_ALLOWED_ASSETS: AllowedAssets = {
  backgrounds: BACKGROUND_IDS,
  portraits: PORTRAIT_IDS,
  bgms: BGM_IDS,
};

export const PLAYGROUND_EMOTION_MAP: EmotionMap = {
  'portrait-a': {
    平静: 'calm',
    开心: 'happy',
    微笑: 'smile',
    沉思: 'think',
    严肃: 'serious',
    惊讶: 'surprise',
    生气: 'angry',
    担忧: 'worry',
  },
  'portrait-b': {
    平静: 'calm',
    严肃: 'serious',
  },
  [BROKEN_PORTRAIT_ID]: {
    平静: 'calm',
  },
};

export interface DslSample {
  readonly name: string;
  readonly text: string;
}

/** 两段 5–15 行样本：覆盖背景/立绘/换姿/退出/聚焦/震屏/闪白/BGM/对白/延迟。 */
export const DSL_SAMPLES: readonly DslSample[] = [
  {
    name: '样本一：甲板开场（立绘 + 震屏 + 闪白 + BGM）',
    text: [
      '[background(id=bg-roof,fadeMs=350)]',
      '[character(slot=0,portraitId=portrait-a,expr=happy)]',
      '[name="阿米娅"][text(text="博士，今天的风很适合散步。")]',
      '[character(slot=1,portraitId=portrait-b)]',
      '[name="凯尔希"][text(text="别急着下结论。")]',
      '[cameraZoom(scale=1.15,durationMs=400)]',
      '[cameraShake(amplitude=18,durationMs=220)]',
      '[flash(color=#ffffff,durationMs=120)]',
      '[characterAction(slot=0,expr=serious)]',
      '[name="阿米娅"][text(text="……我们出发吧。")]',
      '[playMusic(key=bgm-theme,fadeMs=300)]',
      '[delay(ms=200)]',
      '[exit(slot=1,fadeMs=200)]',
    ].join('\n'),
  },
  {
    name: '样本二：黑场转场（黑场 + 聚焦 + 未映射指令）',
    text: [
      '[blackStart()]',
      '[background(id=bg-street)]',
      '[blackEnd()]',
      '[character(slot=2,portraitId=portrait-b,expr=calm)]',
      '[name="凯尔希"][text(text="档案已经整理完毕。")]',
      '[focusOut()]',
      '[playSound(key=sfx-click)]',
      '[image(id=cg-01,fadeMs=200)]',
      '[name="凯尔希"][text(text="这张照片……不该出现在这里。")]',
      '[stopMusic(fadeMs=200)]',
      '[exit(slot=2,fadeMs=150)]',
    ].join('\n'),
  },
];

/** 模式 B 的正文只作人工对照，编译器只消费 JSONL。 */
export const ANNOTATION_TEXT_SAMPLE = [
  '博士推开档案室的门。',
  '阿米娅：博士，凯尔希医生已经等了一会儿。',
  '凯尔希：你迟到了三分钟。',
].join('\n');

/** 模式 B 的干净样本：背景、立绘、情绪、对白各一条。 */
export const ANNOTATION_JSONL_SAMPLE = [
  '{"slice":1,"op":"stage.set","payload":{"background":"bg-hall","bgm":"bgm-theme"}}',
  '{"slice":2,"op":"stage.set","payload":{"actors":[{"action":"enter","slot":0,"portraitId":"portrait-a","emotion":"开心"}]}}',
  '{"slice":3,"op":"stage.set","payload":{"speaker":"凯尔希","text":"你迟到了三分钟。","actors":[{"action":"enter","slot":1,"portraitId":"portrait-b"}]}}',
].join('\n');

export interface DirtyPreset {
  readonly label: string;
  readonly note: string;
  readonly jsonl: string;
  readonly allowedJson?: string;
}

const DIRTY_ALLOWED_WITH_BROKEN = JSON.stringify(
  {
    backgrounds: BACKGROUND_IDS,
    portraits: [...PORTRAIT_IDS, BROKEN_PORTRAIT_ID],
    bgms: BGM_IDS,
  },
  null,
  2,
);

/** 四种脏数据：畸形行、未授权 id、缺失立绘、0 有效行。 */
export const DIRTY_PRESETS: readonly DirtyPreset[] = [
  {
    label: '畸形行',
    note: '第 2 行 JSON 被截断，只应丢弃该行，后续行继续编译。',
    jsonl: [
      '{"slice":1,"op":"stage.set","payload":{"background":"bg-roof"}}',
      '{"slice":2,"op":"stage.set","payload":{"text":"这一行被截断了',
      '{"slice":3,"op":"stage.set","payload":{"speaker":"阿米娅","text":"畸形行之后仍然继续。"}}',
    ].join('\n'),
  },
  {
    label: '未授权 id',
    note: '背景/ BGM / 立绘均不在白名单，degraded 计数上升但页面不崩。',
    jsonl: [
      '{"slice":1,"op":"stage.set","payload":{"background":"bg-void"}}',
      '{"slice":2,"op":"stage.set","payload":{"bgm":"bgm-official","actors":[{"action":"enter","slot":0,"portraitId":"portrait-ghost","emotion":"平静"}]}}',
      '{"slice":3,"op":"stage.set","payload":{"speaker":"阿米娅","text":"幻觉资源全部被拦截。"}}',
    ].join('\n'),
  },
  {
    label: '缺失立绘',
    note: 'portrait-broken 在白名单内但资源路由 404，渲染层降级为剪影。',
    jsonl: [
      '{"slice":1,"op":"stage.set","payload":{"background":"bg-hall"}}',
      '{"slice":2,"op":"stage.set","payload":{"actors":[{"action":"enter","slot":0,"portraitId":"portrait-broken","emotion":"平静"}]}}',
      '{"slice":3,"op":"stage.set","payload":{"speaker":"凯尔希","text":"这张立绘故意指向 404。"}}',
    ].join('\n'),
    allowedJson: DIRTY_ALLOWED_WITH_BROKEN,
  },
  {
    label: '0 有效行',
    note: '全部行被拒绝时返回 repairHint，提示模型按 JSONL 重写。',
    jsonl: [
      '[1,2,3]',
      '{"slice":"x","op":"stage.set","payload":{}}',
      '{"slice":2,"op":"stage.set","payload":{"text":',
    ].join('\n'),
  },
];
