import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CatalogValidationError,
  CORE_EMOTION_NAMES,
  normalizeAvailability,
  parseAlterGroupsFile,
  parseBackgroundCatalogFile,
  parseBgmCatalogFile,
  parseCgCatalogFile,
  parseCharacterCatalogFile,
  parseFaceEmotionsFile,
  parseGeneratedSourceVersionFile,
  parsePortraitLayoutsFile,
  parseSfxCatalogFile,
  tryParseFaceEmotionsFile,
} from '../../src/core/data/catalogs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GENERATED_DIR = path.join(ROOT_DIR, 'data', 'generated');

function readGenerated(fileName: string): unknown {
  return JSON.parse(readFileSync(path.join(GENERATED_DIR, fileName), 'utf8'));
}

describe('catalogs 正式派生表契约（合成样例）', () => {
  it('normalizeAvailability 将生成器别名 local 收口为 local-only', () => {
    expect(normalizeAvailability('local')).toBe('local-only');
    expect(normalizeAvailability('local-only')).toBe('local-only');
    expect(normalizeAvailability('local+online')).toBe('local+online');
    expect(normalizeAvailability('online-only')).toBe('online-only');
  });

  it('CORE_EMOTION_NAMES 锁定 §13.1 的 13 核心情绪与顺序', () => {
    expect(CORE_EMOTION_NAMES).toEqual([
      '微笑',
      '开心',
      '害羞',
      '平静',
      '沉思',
      '疑惑',
      '严肃',
      '生气',
      '惊讶',
      '担忧',
      '无奈',
      '悲伤',
      '痛苦',
    ]);
  });

  it('source-version 兼容 counts.images 与可选 lastError', () => {
    const ok = parseGeneratedSourceVersionFile({
      schemaVersion: 1,
      indexBuiltAt: '2026-11-24T05:57:12Z',
      prts: { latestId: 368, clientVersion: '2.7.91', resVersion: '26-11-13' },
      local: { baselineResVersion: '26-11-13', assetsDigest: 'sha256:abc' },
      counts: { characters: 10, backgrounds: 5, audio: 8, images: 3 },
      lastError: 'timeout',
    });
    expect(ok.counts.images).toBe(3);
    expect(ok.lastError).toBe('timeout');

    expect(() =>
      parseGeneratedSourceVersionFile({
        schemaVersion: 1,
        indexBuiltAt: '2026-11-24T05:57:12Z',
        prts: { latestId: 1, clientVersion: '1.0', resVersion: 'r1' },
        local: { baselineResVersion: 'r1', assetsDigest: 'sha256:0' },
        counts: { characters: 1, backgrounds: 1, audio: 1, stories: 1 },
      }),
    ).toThrow(CatalogValidationError);
  });

  it('face_emotions v3 预留契约：合法通过、互斥报错、缺文件时 tryParse 优雅降级 null', () => {
    const validFace = {
      schemaVersion: 3,
      sourceVersion: { portraitLayoutsSchema: 2, hubsSha256: 'sha256:abc' },
      faces: {
        char_002_amiya_1: {
          groups: [
            {
              groupIndex: 0,
              items: [
                {
                  id: 'char_002_amiya_1|0|char_002_amiya_1',
                  coreEmotion: '平静',
                  faceOccluded: false,
                  nuanceTags: ['柔和专注', '克制平稳'],
                  eyes: 'open',
                  mouth: 'closed',
                  usageContexts: ['日常交流与汇报局势时'],
                  evidenceSource: 'visual+ref+script',
                  confidence: 0.89,
                  visualCue: '眉眼平展，唇线自然闭合。',
                },
              ],
              state: {
                outfit: '常规外套',
                prop: '无',
                pose: '正面站立',
                sceneUsage: '日常对话',
                shortLabel: '常规',
              },
            },
          ],
        },
      },
      missing: [],
    };

    expect(parseFaceEmotionsFile(validFace).schemaVersion).toBe(3);
    expect(tryParseFaceEmotionsFile(null)).toBeNull();
    expect(tryParseFaceEmotionsFile({ bad: true })).toBeNull();

    const badOccluded = structuredClone(validFace);
    const first = badOccluded.faces.char_002_amiya_1.groups[0]?.items[0];
    if (first) {
      first.faceOccluded = true;
    }
    expect(() => parseFaceEmotionsFile(badOccluded)).toThrow(CatalogValidationError);
  });
});

describe('data/generated/ 全 8 张真实正式表严格解析回归', () => {
  it('portrait_layouts.json (v2) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'portrait_layouts.json');
    if (!existsSync(file)) return;
    const parsed = parsePortraitLayoutsFile(readGenerated('portrait_layouts.json'));
    expect(parsed.schemaVersion).toBe(2);
    expect(Object.keys(parsed.portraits).length).toBeGreaterThan(1800);
  });

  it('character_catalog.json (v8) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'character_catalog.json');
    if (!existsSync(file)) return;
    const parsed = parseCharacterCatalogFile(readGenerated('character_catalog.json'));
    expect(parsed.schemaVersion).toBe(8);
    expect(Object.keys(parsed.characters).length).toBeGreaterThan(1800);
    expect(parsed.characters.avg_6d5_1?.nameStatus).toBe('non_character');
  });

  it('alter_groups.json (v3) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'alter_groups.json');
    if (!existsSync(file)) return;
    const parsed = parseAlterGroupsFile(readGenerated('alter_groups.json'));
    expect(parsed.schemaVersion).toBe(3);
    expect(parsed.groups.length).toBeGreaterThanOrEqual(38);
  });

  it('background_catalog.json (v1) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'background_catalog.json');
    if (!existsSync(file)) return;
    const parsed = parseBackgroundCatalogFile(readGenerated('background_catalog.json'));
    expect(parsed.schemaVersion).toBe(1);
    expect(Object.keys(parsed.backgrounds).length).toBeGreaterThan(1000);
  });

  it('bgm_catalog.json (v1) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'bgm_catalog.json');
    if (!existsSync(file)) return;
    const parsed = parseBgmCatalogFile(readGenerated('bgm_catalog.json'));
    expect(parsed.schemaVersion).toBe(1);
    expect(Object.keys(parsed.bgm).length).toBeGreaterThan(290);
  });

  it('sfx_catalog.json (v1) 全量解析通过（含 availability="local" 条目）', () => {
    const file = path.join(GENERATED_DIR, 'sfx_catalog.json');
    if (!existsSync(file)) return;
    const parsed = parseSfxCatalogFile(readGenerated('sfx_catalog.json'));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.sfx.d_avg_walk_kal_tsit_loop?.availability).toBe('local');
    expect(normalizeAvailability(parsed.sfx.d_avg_walk_kal_tsit_loop!.availability)).toBe(
      'local-only',
    );
  });

  it('cg_catalog.json (v1) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'cg_catalog.json');
    if (!existsSync(file)) return;
    const parsed = parseCgCatalogFile(readGenerated('cg_catalog.json'));
    expect(parsed.schemaVersion).toBe(1);
    expect(Object.keys(parsed.cgs).length).toBeGreaterThan(1800);
  });

  it('source-version.json (v1) 全量解析通过', () => {
    const file = path.join(GENERATED_DIR, 'source-version.json');
    if (!existsSync(file)) return;
    const parsed = parseGeneratedSourceVersionFile(readGenerated('source-version.json'));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.counts.images).toBeGreaterThan(0);
  });
});
