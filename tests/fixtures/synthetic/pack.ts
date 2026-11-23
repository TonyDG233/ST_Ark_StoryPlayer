/**
 * 合成 pack 夹具：占位 id / 占位 URL，不含任何官方剧情、素材或真实角色卡。
 * 纯函数、无 IO，保证每次生成逐字段一致。
 */

import type { StoryPack } from '../../../src/core/pack/validate-pack';

/** 合法 pack 基线；可局部覆盖以构造非法变体。 */
export function makeStoryPack(overrides: Partial<StoryPack> = {}): StoryPack {
  return {
    schemaVersion: 1,
    id: 'synthetic.pack-01',
    revision: 0,
    characters: ['char-a', 'char-b'],
    backgrounds: ['bg-synthetic-01', 'bg-synthetic-02'],
    chapters: [
      { id: 'ch-01', asset: 'stories/ch-01.json' },
      { id: 'ch-02', asset: 'https://example.com/packs/ch-02.json' },
    ],
    ...overrides,
  };
}
