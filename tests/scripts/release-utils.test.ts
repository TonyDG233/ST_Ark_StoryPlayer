import { describe, expect, it } from 'vitest';
import { bumpSemver, extractChangelogSection } from '../../scripts/release-utils.mjs';

describe('scripts/release-utils', () => {
  describe('bumpSemver', () => {
    it('supports patch, minor, and major increments', () => {
      expect(bumpSemver('0.1.0', 'patch')).toBe('0.1.1');
      expect(bumpSemver('0.1.0', 'minor')).toBe('0.2.0');
      expect(bumpSemver('0.1.9', 'major')).toBe('1.0.0');
      expect(bumpSemver('1.2.3-beta.1', 'patch')).toBe('1.2.4');
    });

    it('accepts explicit valid SemVer and prerelease strings', () => {
      expect(bumpSemver('0.1.0', '0.2.0')).toBe('0.2.0');
      expect(bumpSemver('0.1.0', '0.2.0-beta.1')).toBe('0.2.0-beta.1');
      expect(bumpSemver('0.1.0', '1.0.0-rc.2+build.9')).toBe('1.0.0-rc.2+build.9');
    });

    it('throws on invalid current version or target spec', () => {
      expect(() => bumpSemver('0.1', 'patch')).toThrow();
      expect(() => bumpSemver('0.1.0', '')).toThrow();
      expect(() => bumpSemver('0.1.0', 'v0.2.0')).toThrow();
      expect(() => bumpSemver('0.1.0', '01.2.0')).toThrow();
      expect(() => bumpSemver('0.1.0', 'invalid')).toThrow();
    });
  });

  describe('extractChangelogSection', () => {
    const sampleMd = [
      '# 更新日志',
      '',
      '## [v0.2.0] - 2026-12-10',
      '- 新增一键原地更新能力',
      '- 优化酒馆助手脚本树合并逻辑',
      '',
      '## v0.1.1 - 2026-12-09',
      '* 修复 CI 构建路径问题',
      '',
      '## 0.1.0',
      '- 首个公开测试版本',
      '- 支持双形态打包分发',
      '',
    ].join('\n');

    it('extracts matching sections for [vX.Y.Z], vX.Y.Z, and bare X.Y.Z headings', () => {
      const v020 = extractChangelogSection(sampleMd, '0.2.0');
      expect(v020.entries).toEqual(['新增一键原地更新能力', '优化酒馆助手脚本树合并逻辑']);
      expect(v020.body).toContain('新增一键原地更新能力');
      expect(v020.body).not.toContain('修复 CI 构建路径问题');

      const v011 = extractChangelogSection(sampleMd, 'v0.1.1');
      expect(v011.entries).toEqual(['修复 CI 构建路径问题']);
      expect(v011.body).toBe('* 修复 CI 构建路径问题');

      const v010 = extractChangelogSection(sampleMd, '0.1.0');
      expect(v010.entries).toEqual(['首个公开测试版本', '支持双形态打包分发']);
    });

    it('returns empty entries and body when version or markdown is missing', () => {
      expect(extractChangelogSection(sampleMd, '9.9.9')).toEqual({ entries: [], body: '' });
      expect(extractChangelogSection('', '0.1.0')).toEqual({ entries: [], body: '' });
    });
  });
});
