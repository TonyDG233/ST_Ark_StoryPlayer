// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { createCamera } from '../../src/ui/camera';
import type { TimerClock } from '../../src/ui/internal/clock';
import { createTransitions } from '../../src/ui/transitions';

interface FakeClock {
  readonly clock: TimerClock;
  advance(ms: number): void;
  pending(): number;
}

function createFakeClock(): FakeClock {
  let nextId = 1;
  let now = 0;
  const tasks = new Map<number, { at: number; handler: () => void }>();
  return {
    clock: {
      setTimeout(handler, ms) {
        const id = nextId;
        nextId += 1;
        tasks.set(id, { at: now + ms, handler });
        return id;
      },
      clearTimeout(handle) {
        tasks.delete(handle as number);
      },
    },
    advance(ms) {
      now += ms;
      for (const [id, task] of [...tasks]) {
        if (task.at <= now) {
          tasks.delete(id);
          task.handler();
        }
      }
    },
    pending() {
      return tasks.size;
    },
  };
}

function createHost(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

describe('Camera', () => {
  it('zoom 只写 transform 并带时长过渡', () => {
    const fake = createFakeClock();
    const host = createHost();
    const camera = createCamera(host, { doc: document, clock: fake.clock, reducedMotion: false });

    camera.zoom({ scale: 1.5, durationMs: 300 });

    expect(host.style.transform).toBe('translate3d(0.00px, 0.00px, 0) scale(1.5000)');
    expect(host.style.transition).toContain('300ms');
    expect(host.style.transition).toContain('transform');

    fake.advance(300);
    expect(host.style.transition).toBe('none');
    camera.dispose();
  });

  it('shake 写入 translate3d 偏移，reset 还原', () => {
    const fake = createFakeClock();
    const host = createHost();
    const camera = createCamera(host, { doc: document, clock: fake.clock, reducedMotion: false });

    camera.shake({ amplitude: 20, durationMs: 200 });

    expect(host.style.transform).toMatch(/translate3d\(/);
    expect(host.style.transform).toContain('scale(1.0000)');
    expect(host.style.transition).toBe('none');

    camera.reset();
    expect(host.style.transform).toBe('');
    camera.dispose();
  });

  it('减弱动效下不抖动，缩放瞬时完成', () => {
    const host = createHost();
    const camera = createCamera(host, { doc: document, reducedMotion: true });

    camera.shake({ amplitude: 30, durationMs: 200 });
    expect(host.style.transform).toBe('');

    camera.zoom({ scale: 2, durationMs: 500 });
    expect(host.style.transform).toContain('scale(2.0000)');
    expect(host.style.transition).toBe('none');
    camera.dispose();
  });
});

describe('Transitions', () => {
  it('fade 完整写入颜色、时长与目标透明度', async () => {
    const fake = createFakeClock();
    const overlay = document.createElement('div');
    const controller = createTransitions({
      doc: document,
      overlay,
      clock: fake.clock,
      reducedMotion: false,
    });

    const pending = controller.fade({ direction: 'out', color: '#123456', durationMs: 250 });

    expect(overlay.style.background).toMatch(/#123456|rgb\(18, 52, 86\)/);
    expect(overlay.style.transition).toContain('250ms');
    expect(overlay.style.opacity).toBe('1');
    expect(fake.pending()).toBe(1);

    fake.advance(250);
    await pending;
    expect(fake.pending()).toBe(0);
    controller.dispose();
  });

  it('flash 支持颜色与时长：先亮后灭', async () => {
    const fake = createFakeClock();
    const overlay = document.createElement('div');
    const controller = createTransitions({
      doc: document,
      overlay,
      clock: fake.clock,
      reducedMotion: false,
    });

    const pending = controller.flash({ color: '#ffffff', durationMs: 100 });
    expect(overlay.style.background).toMatch(/#ffffff|rgb\(255, 255, 255\)/);
    expect(overlay.style.transition).toContain('100ms');
    expect(overlay.style.opacity).toBe('1');

    fake.advance(100);
    await pending;
    expect(overlay.style.opacity).toBe('0');
    controller.dispose();
  });

  it('背景双层交叉：只改 opacity，不隐藏任一层', async () => {
    const a = document.createElement('div');
    const b = document.createElement('div');
    const controller = createTransitions({
      doc: document,
      overlay: document.createElement('div'),
      backgrounds: { a, b },
      clock: createFakeClock().clock,
    });

    expect(a.style.opacity).toBe('0');
    expect(b.style.opacity).toBe('0');

    await controller.crossfadeBackground('https://cdn.test/bg-a.png', { durationMs: 0 });
    expect(a.style.backgroundImage).toContain('https://cdn.test/bg-a.png');
    expect(a.style.opacity).toBe('1');
    expect(b.style.opacity).toBe('0');
    expect(a.style.display).not.toBe('none');
    expect(b.style.display).not.toBe('none');
    expect(controller.getBackgroundSide()).toBe('a');

    await controller.crossfadeBackground('https://cdn.test/bg-b.png', { durationMs: 0 });
    expect(b.style.backgroundImage).toContain('https://cdn.test/bg-b.png');
    expect(b.style.opacity).toBe('1');
    expect(a.style.opacity).toBe('0');
    expect(a.style.display).not.toBe('none');
    expect(b.style.display).not.toBe('none');
    expect(controller.getBackgroundSide()).toBe('b');
    controller.dispose();
  });

  it('duration 为 0 时状态同步落地且不排计时器', async () => {
    const fake = createFakeClock();
    const overlay = document.createElement('div');
    const controller = createTransitions({ doc: document, overlay, clock: fake.clock });

    const fade = controller.fade({ direction: 'out', durationMs: 0 });
    expect(overlay.style.opacity).toBe('1');
    expect(overlay.style.transition).toBe('none');
    expect(fake.pending()).toBe(0);
    await fade;

    const flash = controller.flash({ color: 'red', durationMs: 0 });
    expect(overlay.style.opacity).toBe('0');
    expect(fake.pending()).toBe(0);
    await flash;
    controller.dispose();
  });

  it('减弱动效下 fade 关闭过渡并立即完成', async () => {
    const fake = createFakeClock();
    const overlay = document.createElement('div');
    const controller = createTransitions({
      doc: document,
      overlay,
      clock: fake.clock,
      reducedMotion: true,
    });

    await controller.fade({ direction: 'out', durationMs: 500 });
    expect(overlay.style.transition).toBe('none');
    expect(overlay.style.opacity).toBe('1');
    expect(fake.pending()).toBe(0);
    controller.dispose();
  });
});
