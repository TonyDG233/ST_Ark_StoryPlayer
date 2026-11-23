/**
 * 可注入计时器：UI 模块一律通过它安排延时，便于测试用假时钟推进，
 * 不直接依赖真实时间。句柄类型保持不透明。
 */

export interface TimerClock {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** 优先使用文档所属窗口的计时器，缺失时退回全局计时器。 */
export function createTimerClock(doc?: Document): TimerClock {
  const view = doc?.defaultView ?? null;
  if (view !== null) {
    return {
      setTimeout: (handler, ms) => view.setTimeout(handler, ms),
      clearTimeout: (handle) => {
        view.clearTimeout(handle as number);
      },
    };
  }
  return {
    setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
    clearTimeout: (handle) => {
      globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}
