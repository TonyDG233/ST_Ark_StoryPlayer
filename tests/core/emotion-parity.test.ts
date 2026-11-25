import { describe, expect, it } from 'vitest';
import { EMOTION_NAMES } from '../../src/core/compile/from-annotations';
import { CORE_EMOTION_NAMES } from '../../src/core/data/catalogs';
import { EmotionNameSchema } from '../../src/core/data/schema';

describe('情绪枚举跨副本一致性', () => {
  it('编译层、目录层与契约层顺序与内容完全一致', () => {
    expect([...EmotionNameSchema.options]).toEqual([...EMOTION_NAMES]);
    expect([...EmotionNameSchema.options]).toEqual([...CORE_EMOTION_NAMES]);
  });

  it('固定为 DATA_SCHEMAS §13.1 锁定的 13 核心情绪', () => {
    expect(EmotionNameSchema.options).toHaveLength(13);
    expect(EMOTION_NAMES).toHaveLength(13);
  });
});
