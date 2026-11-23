// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera } from '../../src/ui/camera';
import { prefersReducedMotion } from '../../src/ui/internal/motion';
import { createTransitions } from '../../src/ui/transitions';

function stubMatchMedia(matches: boolean): void {
  const query = {
    matches,
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => query),
  );
}

describe('prefersReducedMotion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('系统偏好为 reduce 时返回 true（默认 document 与显式传入等价）', () => {
    stubMatchMedia(true);

    expect(prefersReducedMotion()).toBe(true);
    expect(prefersReducedMotion(document)).toBe(true);
  });

  it('matchMedia 缺失时按未启用处理', () => {
    vi.stubGlobal('matchMedia', undefined);

    expect(prefersReducedMotion(document)).toBe(false);
  });
});

describe('系统偏好接入（不注入 reducedMotion）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('matches:true 时 shake 不产生抖动位移', () => {
    stubMatchMedia(true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const camera = createCamera(host);

    camera.shake({ amplitude: 30, durationMs: 200 });

    expect(host.style.transform).not.toContain('translate3d');
    expect(host.style.transform).toBe('');
    camera.dispose();
  });

  it('matches:true 时 fade 仍按零时长立即完成', async () => {
    stubMatchMedia(true);
    const overlay = document.createElement('div');
    const transitions = createTransitions({ doc: document, overlay });

    await transitions.fade({ direction: 'out', color: '#000000', durationMs: 500 });

    expect(overlay.style.transition).toBe('none');
    expect(overlay.style.opacity).toBe('1');
    transitions.dispose();
  });
});
