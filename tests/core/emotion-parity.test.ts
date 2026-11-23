import { describe, expect, it } from 'vitest';
import { EMOTION_NAMES } from '../../src/core/compile/from-annotations';
import { EmotionNameSchema } from '../../src/core/data/schema';

describe('情绪枚举跨副本一致性', () => {
  it('编译层与契约层顺序与内容完全一致', () => {
    expect([...EmotionNameSchema.options]).toEqual([...EMOTION_NAMES]);
  });

  it('固定为 8 项', () => {
    expect(EmotionNameSchema.options).toHaveLength(8);
    expect(EMOTION_NAMES).toHaveLength(8);
  });
});
