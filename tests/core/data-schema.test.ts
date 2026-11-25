import { describe, expect, it } from 'vitest';
import {
  DataValidationError,
  parseAudioFile,
  parseBackgroundsFile,
  parseCharactersFile,
  parseSourceVersionFile,
  parseStoriesFile,
} from '../../src/core/data/schema';

const validCharacters = {
  schemaVersion: 1,
  characters: [
    {
      id: 'char-a',
      aliases: ['角色A'],
      packs: [{ packId: 'pack-1', items: ['sprite-1', 'sprite-2'] }],
      faces: { 'sprite-1': { b: 10, e: 20 } },
      source: 'synthetic',
    },
  ],
};

const validBackgrounds = {
  schemaVersion: 1,
  backgrounds: [{ id: 'bg-1', path: 'bg/placeholder.webp', width: 1024, height: 1024 }],
};

const validAudio = {
  schemaVersion: 1,
  audio: [{ key: 'bgm-1', container: 'audio-container', pathId: 'path-1', durationMs: 1000 }],
};

const validStories = {
  schemaVersion: 1,
  stories: [
    {
      id: 'story-1',
      title: '占位标题',
      chapter: 'chapter-1',
      actors: ['char-a'],
      backgrounds: ['bg-1'],
      bgms: ['bgm-1'],
      unmappedOps: ['unknownCommand'],
    },
  ],
};

const validSourceVersion = {
  schemaVersion: 1,
  indexBuiltAt: '2026-11-23T00:00:00Z',
  prts: { latestId: 1, clientVersion: '0.0.0', resVersion: 'res-1' },
  local: { baselineResVersion: 'res-0', assetsDigest: 'sha256:0' },
  counts: { characters: 1, backgrounds: 1, audio: 1, stories: 1 },
};

describe('data schema', () => {
  it('characters 最小样例通过', () => {
    const parsed = parseCharactersFile(validCharacters);
    expect(parsed.characters[0]?.id).toBe('char-a');
    expect(parsed.characters[0]?.faces?.['sprite-1']).toEqual({ b: 10, e: 20 });
  });

  it('backgrounds 最小样例通过', () => {
    const parsed = parseBackgroundsFile(validBackgrounds);
    expect(parsed.backgrounds[0]?.path).toBe('bg/placeholder.webp');
  });

  it('audio 最小样例通过', () => {
    const parsed = parseAudioFile(validAudio);
    expect(parsed.audio[0]?.key).toBe('bgm-1');
  });

  it('stories 最小样例通过（title 允许但无 text）', () => {
    const parsed = parseStoriesFile(validStories);
    expect(parsed.stories[0]?.title).toBe('占位标题');
  });

  it('sourceVersion 最小样例通过（兼容 legacy stories 与正式 images + lastError）', () => {
    const parsed = parseSourceVersionFile(validSourceVersion);
    expect(parsed.counts.stories).toBe(1);

    const generatedShape = parseSourceVersionFile({
      schemaVersion: 1,
      indexBuiltAt: '2026-11-24T05:57:12Z',
      prts: { latestId: 368, clientVersion: '2.7.91', resVersion: '26-11-13' },
      local: { baselineResVersion: '26-11-13', assetsDigest: 'sha256:0' },
      counts: { characters: 1859, backgrounds: 100, audio: 2824, images: 204 },
      lastError: 'network timeout',
    });
    expect(generatedShape.counts.images).toBe(204);
    expect(generatedShape.lastError).toBe('network timeout');
  });

  const parsers: ReadonlyArray<{
    name: string;
    parse: (input: unknown) => unknown;
    sample: Record<string, unknown>;
  }> = [
    { name: 'characters', parse: parseCharactersFile, sample: validCharacters },
    { name: 'backgrounds', parse: parseBackgroundsFile, sample: validBackgrounds },
    { name: 'audio', parse: parseAudioFile, sample: validAudio },
    { name: 'stories', parse: parseStoriesFile, sample: validStories },
    { name: 'sourceVersion', parse: parseSourceVersionFile, sample: validSourceVersion },
  ];

  for (const { name, parse, sample } of parsers) {
    it(`${name} 缺失 schemaVersion 被拒绝`, () => {
      const withoutVersion = { ...sample };
      delete withoutVersion.schemaVersion;
      expect(() => parse(withoutVersion)).toThrow(DataValidationError);
    });
  }

  it('stories 含 text 字段被 strict 拒绝（证明不含正文）', () => {
    const withText = {
      schemaVersion: 1,
      stories: [
        {
          id: 'story-1',
          actors: [],
          backgrounds: [],
          bgms: [],
          text: '任意正文占位',
        },
      ],
    };

    expect(() => parseStoriesFile(withText)).toThrow(DataValidationError);
  });

  it('characters 含 content 字段被 strict 拒绝', () => {
    const withContent = {
      schemaVersion: 1,
      characters: [{ id: 'char-a', packs: [], content: '任意正文占位' }],
    };

    expect(() => parseCharactersFile(withContent)).toThrow(DataValidationError);
  });

  const withEmotionTags = (emotionTags: unknown) => ({
    schemaVersion: 1,
    characters: [{ id: 'char-a', packs: [], emotionTags }],
  });

  it('characters emotionTags 合法值通过（sprite 名与 #index 键）', () => {
    const parsed = parseCharactersFile(
      withEmotionTags({
        'sprite-1': { emotion: '开心', confidence: 0.85, source: 'ai' },
        '#7': { emotion: '生气' },
      }),
    );
    const tags = parsed.characters[0]?.emotionTags;
    expect(tags?.['sprite-1']?.emotion).toBe('开心');
    expect(tags?.['sprite-1']?.source).toBe('ai');
    expect(tags?.['#7']?.emotion).toBe('生气');
  });

  it('characters emotionTags 非法 emotion 被拒绝', () => {
    expect(() => parseCharactersFile(withEmotionTags({ 'sprite-1': { emotion: '暴怒' } }))).toThrow(
      DataValidationError,
    );
  });

  it('characters emotionTags confidence 超出 0..1 被拒绝', () => {
    expect(() =>
      parseCharactersFile(withEmotionTags({ 'sprite-1': { emotion: '平静', confidence: 1.5 } })),
    ).toThrow(DataValidationError);
    expect(() =>
      parseCharactersFile(withEmotionTags({ 'sprite-1': { emotion: '平静', confidence: -0.1 } })),
    ).toThrow(DataValidationError);
  });

  it('characters emotionTags 内多余字段被 strict 拒绝', () => {
    expect(() =>
      parseCharactersFile(withEmotionTags({ 'sprite-1': { emotion: '平静', notes: '多余字段' } })),
    ).toThrow(DataValidationError);
  });

  it('characters 无 emotionTags 的旧数据仍通过', () => {
    const parsed = parseCharactersFile(validCharacters);
    expect(parsed.characters[0]?.emotionTags).toBeUndefined();
  });
});
