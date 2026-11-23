import { describe, expect, it } from 'vitest';
import manifest from '../manifest.json';
import pkg from '../package.json';
import { VERSION } from '../src/version';

describe('version 单一来源', () => {
  it('package.json 与 manifest.json 的 version 一致', () => {
    expect(pkg.version).toBe(manifest.version);
  });

  it('VERSION 形如 semver', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
