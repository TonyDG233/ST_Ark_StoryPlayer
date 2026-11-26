/**
 * 酒馆助手（TavernHelper / JS-Slash-Runner）单体自包含打包入口：
 * - 由 `scripts/build.mjs` 通过虚拟模块 `ark:embedded-assets` 注入内嵌 CSS 与 gzip+Base64 压缩运行目录；
 * - 运行时自动穿透同源 iframe 绑定宿主 `window.parent` / `window.parent.document`；
 * - 幂等热重载：重复加载自动销毁旧实例；脚本卸载（`pagehide`）时自动清理样式、浮层与楼层按钮。
 */

import {
  EMBEDDED_BG_SEMANTICS_GZIP_B64,
  EMBEDDED_FACE_EMOTIONS_GZIP_B64,
  EMBEDDED_INLINE_CSS,
  EMBEDDED_RUNTIME_CATALOGS_GZIP_B64,
} from 'ark:embedded-assets';
import {
  bootstrapSelfContained,
  getMountedExtensionRuntime,
  type StExtensionRuntime,
} from './app/mount';
import { VERSION } from './version';

export { getMountedExtensionRuntime, VERSION };

export function startTavernHelperBundle(): StExtensionRuntime | null {
  return bootstrapSelfContained({
    version: VERSION,
    inlineCss: EMBEDDED_INLINE_CSS,
    embeddedAssets: {
      runtimeCatalogsGzipB64: EMBEDDED_RUNTIME_CATALOGS_GZIP_B64,
      faceEmotionsGzipB64: EMBEDDED_FACE_EMOTIONS_GZIP_B64,
      backgroundSemanticsGzipB64: EMBEDDED_BG_SEMANTICS_GZIP_B64,
    },
  });
}

if (typeof document !== 'undefined') {
  const runtime = startTavernHelperBundle();
  if (runtime !== null) {
    try {
      const targetWin = runtime.root.ownerDocument.defaultView;
      if (targetWin !== null) {
        (targetWin as unknown as Record<string, unknown>).ArkStoryPlayerTavernHelper = {
          VERSION,
          getRuntime: () => getMountedExtensionRuntime(runtime.root.ownerDocument),
          reload: startTavernHelperBundle,
        };
      }
    } catch {
      // 忽略宿主全局挂载受限
    }
  }
}
