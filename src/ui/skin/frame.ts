/**
 * 1280×720 设计基准舞台框：只负责等比缩放与居中，
 * 不承载任何私有皮肤或业务渲染逻辑。
 */

export interface StageFrameOptions {
  readonly doc: Document;
  readonly container: HTMLElement;
  readonly width?: number;
  readonly height?: number;
}

export interface StageFrame {
  readonly element: HTMLElement;
  setScale(scale: number): void;
  fit(): void;
  dispose(): void;
}

/** 纯函数：按容器可用面积取最小缩放比；容器无尺寸时保持 1。 */
export function computeFitScale(
  containerWidth: number,
  containerHeight: number,
  width: number,
  height: number,
): number {
  if (!(containerWidth > 0) || !(containerHeight > 0) || !(width > 0) || !(height > 0)) {
    return 1;
  }
  return Math.min(containerWidth / width, containerHeight / height);
}

type ResizeObserverCtor = new (
  callback: () => void,
) => {
  observe(target: Element): void;
  disconnect(): void;
};

function resolveResizeObserver(doc: Document): ResizeObserverCtor | null {
  const view = doc.defaultView as (Window & { ResizeObserver?: ResizeObserverCtor }) | null;
  if (view !== null && typeof view.ResizeObserver === 'function') {
    return view.ResizeObserver;
  }
  const globalCtor = (globalThis as { ResizeObserver?: ResizeObserverCtor }).ResizeObserver;
  return typeof globalCtor === 'function' ? globalCtor : null;
}

export function createStageFrame(options: StageFrameOptions): StageFrame {
  const { doc, container } = options;
  const width = options.width ?? 1280;
  const height = options.height ?? 720;

  const element = doc.createElement('div');
  element.className = 'ark-sp-frame';
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;

  function setScale(scale: number): void {
    const safe = Number.isFinite(scale) && scale > 0 ? scale : 1;
    element.style.transform = `translate(-50%, -50%) scale(${safe})`;
  }

  function fit(): void {
    setScale(computeFitScale(container.clientWidth, container.clientHeight, width, height));
  }

  setScale(1);
  container.appendChild(element);
  // biome-ignore lint/suspicious/noFocusedTests: 舞台缩放 API 固定命名为 fit()
  fit();

  let observer: InstanceType<ResizeObserverCtor> | null = null;
  const ctor = resolveResizeObserver(doc);
  if (ctor !== null) {
    observer = new ctor(() => {
      // biome-ignore lint/suspicious/noFocusedTests: 舞台缩放 API 固定命名为 fit()
      fit();
    });
    observer.observe(container);
  }

  function dispose(): void {
    if (observer !== null) {
      observer.disconnect();
      observer = null;
    }
    element.remove();
  }

  return { element, setScale, fit, dispose };
}
