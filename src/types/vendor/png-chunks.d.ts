/**
 * `png-chunks-extract@1` 与 `png-chunk-text@1` 都是 CJS 包且不带类型声明。
 * 这里手写最小声明：仅覆盖本项目 CLI 实际用到的 API。
 */
declare module 'png-chunks-extract' {
  interface PngChunk {
    name: string;
    data: Uint8Array;
  }
  function extract(data: Uint8Array): PngChunk[];
  export default extract;
}

declare module 'png-chunk-text' {
  interface TextChunkData {
    name: 'tEXt';
    data: Uint8Array;
  }
  interface DecodedTextChunk {
    keyword: string;
    text: string;
  }
  export function decode(data: Uint8Array): DecodedTextChunk;
  export function encode(keyword: string, text: string): TextChunkData;
}
