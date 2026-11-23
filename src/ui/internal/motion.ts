/** 读取系统的减弱动效偏好；缺省读取当前 document，任何宿主差异都按「未启用」处理。 */
export function prefersReducedMotion(doc: Document | null = globalThis.document): boolean {
  const view = doc?.defaultView;
  if (view === null || view === undefined) {
    return false;
  }
  try {
    const query = view.matchMedia?.('(prefers-reduced-motion: reduce)');
    return query?.matches === true;
  } catch {
    return false;
  }
}
