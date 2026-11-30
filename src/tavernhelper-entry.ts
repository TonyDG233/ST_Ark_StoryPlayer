/**
 * 酒馆助手（TavernHelper / JS-Slash-Runner）单体自包含打包入口：
 * - 由 `scripts/build.mjs` 通过虚拟模块 `ark:embedded-assets` 注入内嵌 CSS 与 gzip+Base64 压缩运行目录；
 * - 运行时自动穿透同源 iframe 绑定宿主 `window.parent` / `window.parent.document`；
 * - 统一输出 `[ArkStoryPlayer vX.Y.Z]` 结构化日志供酒馆助手日志面板捕获，严禁静默吞错；
 * - 幂等热重载与 `pagehide` 卸载自动清理宿主样式、浮层、事件监听与最新楼底栏按钮。
 */

import {
  EMBEDDED_BG_SEMANTICS_GZIP_B64,
  EMBEDDED_BGM_SEMANTICS_GZIP_B64,
  EMBEDDED_FACE_EMOTIONS_GZIP_B64,
  EMBEDDED_GENERIC_NPC_SEMANTICS_GZIP_B64,
  EMBEDDED_INLINE_CSS,
  EMBEDDED_RUNTIME_CATALOGS_GZIP_B64,
  EMBEDDED_SFX_SEMANTICS_GZIP_B64,
  EMBEDDED_WORLDBOOK_PORTRAIT_MAP_GZIP_B64,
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
      bgmSemanticsGzipB64: EMBEDDED_BGM_SEMANTICS_GZIP_B64,
      genericNpcSemanticsGzipB64: EMBEDDED_GENERIC_NPC_SEMANTICS_GZIP_B64,
      sfxSemanticsGzipB64: EMBEDDED_SFX_SEMANTICS_GZIP_B64,
      worldbookPortraitMapGzipB64: EMBEDDED_WORLDBOOK_PORTRAIT_MAP_GZIP_B64,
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
    } catch (error) {
      runtime.logger.warn('boot', '挂载宿主全局诊断句柄受限', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
