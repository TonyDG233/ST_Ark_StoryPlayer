/** 构建期虚拟模块声明：由 `scripts/build.mjs` 在打包酒馆助手单体版时注入内嵌 CSS 与压缩目录。 */
declare module 'ark:embedded-assets' {
  export const EMBEDDED_INLINE_CSS: string;
  export const EMBEDDED_RUNTIME_CATALOGS_GZIP_B64: string;
  export const EMBEDDED_FACE_EMOTIONS_GZIP_B64: string | null;
  export const EMBEDDED_BG_SEMANTICS_GZIP_B64: string | null;
  export const EMBEDDED_BGM_SEMANTICS_GZIP_B64: string | null;
  export const EMBEDDED_GENERIC_NPC_SEMANTICS_GZIP_B64: string | null;
  export const EMBEDDED_SFX_SEMANTICS_GZIP_B64: string | null;
  export const EMBEDDED_WORLDBOOK_PORTRAIT_MAP_GZIP_B64: string | null;
}
