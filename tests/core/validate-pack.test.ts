import { describe, expect, it } from 'vitest';
import {
  classifyAssetRef,
  PackValidationError,
  validatePack,
} from '../../src/core/pack/validate-pack';
import { makeStoryPack } from '../fixtures/synthetic/pack';

function captureError(run: () => unknown): PackValidationError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(PackValidationError);
    if (error instanceof PackValidationError) {
      return error;
    }
  }
  throw new Error('期望抛出 PackValidationError，但没有捕获到');
}

describe('validatePack', () => {
  it('接受合法 pack 并原样返回字段', () => {
    const pack = makeStoryPack();
    expect(validatePack(pack)).toEqual(pack);
  });

  it('拒绝多余字段（strict）', () => {
    const error = captureError(() => validatePack({ ...makeStoryPack(), extra: true }));
    expect(error.issues.length).toBeGreaterThan(0);
  });

  it('拒绝缺失 schemaVersion 与 schemaVersion !== 1', () => {
    const { schemaVersion: _ignored, ...withoutVersion } = makeStoryPack();
    expect(withoutVersion).not.toHaveProperty('schemaVersion');
    captureError(() => validatePack(withoutVersion));
    captureError(() => validatePack({ ...makeStoryPack(), schemaVersion: 2 }));
  });

  it('拒绝非法 id', () => {
    for (const id of ['', '-leading', 'has space', 'a', 'x'.repeat(65), '中文包']) {
      captureError(() => validatePack({ ...makeStoryPack(), id }));
    }
  });

  it('接受首字符为字母 / 数字且含 . _ - 的 id', () => {
    for (const id of ['ab', 'A1', 'pack.v1_test-01']) {
      expect(validatePack({ ...makeStoryPack(), id }).id).toBe(id);
    }
  });

  it('拒绝负 revision、非整数 revision 与非数组字段', () => {
    captureError(() => validatePack({ ...makeStoryPack(), revision: -1 }));
    captureError(() => validatePack({ ...makeStoryPack(), revision: 1.5 }));
    captureError(() => validatePack({ ...makeStoryPack(), characters: 'char-a' }));
  });

  it('拒绝数组元素为空字符串', () => {
    captureError(() => validatePack({ ...makeStoryPack(), characters: [''] }));
    captureError(() => validatePack({ ...makeStoryPack(), backgrounds: ['bg-a', ''] }));
    captureError(() =>
      validatePack({ ...makeStoryPack(), chapters: [{ id: '', asset: 'a.json' }] }),
    );
  });

  it('chapters asset 必须可分类，issue 含 chapters[i].asset', () => {
    const error = captureError(() =>
      validatePack({
        ...makeStoryPack(),
        chapters: [
          { id: 'ch-01', asset: 'stories/ch-01.json' },
          { id: 'ch-02', asset: 'http://example.com/ch-02.json' },
        ],
      }),
    );
    expect(error.issues.some((issue) => issue.includes('chapters[1].asset'))).toBe(true);
  });
});

describe('classifyAssetRef', () => {
  it('接受 https URL', () => {
    expect(classifyAssetRef('https://example.com/a/b.json')).toEqual({
      kind: 'url',
      url: 'https://example.com/a/b.json',
    });
    expect(classifyAssetRef('HTTPS://example.com/a.json')).toEqual({
      kind: 'url',
      url: 'HTTPS://example.com/a.json',
    });
  });

  it('拒绝 http 与不可解析 URL', () => {
    expect(classifyAssetRef('http://example.com/a.json')).toBeNull();
    expect(classifyAssetRef('https://')).toBeNull();
    expect(classifyAssetRef('https://exa mple.com/a')).toBeNull();
  });

  it('拒绝 javascript / data / file 等协议', () => {
    for (const ref of [
      'javascript:alert(1)',
      'data:application/json,{}',
      'file:///C:/a.json',
      'ftp://example.com/a.json',
      'blob:https://example.com/x',
    ]) {
      expect(classifyAssetRef(ref)).toBeNull();
    }
  });

  it('接受安全的相对路径', () => {
    expect(classifyAssetRef('stories/ch-01.json')).toEqual({
      kind: 'local',
      path: 'stories/ch-01.json',
    });
    expect(classifyAssetRef('./assets/bg.webp')).toEqual({
      kind: 'local',
      path: './assets/bg.webp',
    });
    expect(classifyAssetRef('a.b-c_d.json')).toEqual({ kind: 'local', path: 'a.b-c_d.json' });
  });

  it('拒绝目录穿越、绝对路径、盘符与反斜杠', () => {
    for (const ref of [
      '../secret.json',
      'a/../b.json',
      'a/..',
      '..',
      '%2e%2e/secret.json',
      '%2E%2E/secret.json',
      '/abs/path.json',
      '\\\\server\\share\\a.json',
      'a\\b.json',
      'C:\\a.json',
      'C:/a.json',
    ]) {
      expect(classifyAssetRef(ref)).toBeNull();
    }
  });

  it('拒绝空串、首尾空白与控制字符', () => {
    expect(classifyAssetRef('')).toBeNull();
    expect(classifyAssetRef('   ')).toBeNull();
    expect(classifyAssetRef(' a.json')).toBeNull();
    expect(classifyAssetRef('a.json ')).toBeNull();
    expect(classifyAssetRef('a\u0000b.json')).toBeNull();
    expect(classifyAssetRef('a\u001fb.json')).toBeNull();
    expect(classifyAssetRef('a\u007fb.json')).toBeNull();
  });

  it('PackValidationError 携带 issues 与可读 message', () => {
    const error = captureError(() => validatePack(null));
    expect(error.issues.length).toBeGreaterThan(0);
    expect(error.message).toContain('Pack 校验失败');
    expect(error.name).toBe('PackValidationError');
  });
});
