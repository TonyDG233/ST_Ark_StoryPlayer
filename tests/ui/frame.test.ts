// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { computeFitScale, createStageFrame } from '../../src/ui/skin/frame';

describe('computeFitScale', () => {
  it('容器与设计基准同尺寸时缩放为 1', () => {
    expect(computeFitScale(1280, 720, 1280, 720)).toBe(1);
  });

  it('取宽高缩放比的较小值', () => {
    expect(computeFitScale(640, 720, 1280, 720)).toBe(0.5);
    expect(computeFitScale(1280, 360, 1280, 720)).toBe(0.5);
    expect(computeFitScale(2000, 720, 1280, 720)).toBe(1);
    expect(computeFitScale(3840, 1080, 1280, 720)).toBe(1.5);
  });

  it('非法尺寸回退为 1', () => {
    expect(computeFitScale(0, 720, 1280, 720)).toBe(1);
    expect(computeFitScale(1280, 0, 1280, 720)).toBe(1);
    expect(computeFitScale(1280, 720, 0, 720)).toBe(1);
  });
});

describe('createStageFrame', () => {
  it('创建 1280×720 居中舞台框并按容器尺寸 fit', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 640 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 360 });
    document.body.appendChild(container);

    const frame = createStageFrame({ doc: document, container });
    expect(frame.element.className).toBe('ark-sp-frame');
    expect(frame.element.style.width).toBe('1280px');
    expect(frame.element.style.height).toBe('720px');
    expect(frame.element.style.transform).toContain('translate(-50%, -50%)');
    expect(frame.element.style.transform).toContain('scale(0.5)');
    expect(container.contains(frame.element)).toBe(true);

    frame.setScale(0.75);
    expect(frame.element.style.transform).toContain('scale(0.75)');

    frame.dispose();
    expect(container.contains(frame.element)).toBe(false);
    container.remove();
  });
});
