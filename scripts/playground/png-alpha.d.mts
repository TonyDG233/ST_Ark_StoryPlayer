export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly colorType: number;
  readonly bpp: number;
  readonly data: Uint8Array;
}

export function decodePng(buffer: Buffer): DecodedPng;
export function encodePng(
  width: number,
  height: number,
  pixels: Uint8Array,
  colorType?: number,
): Buffer;
export function encodeRgbaPng(width: number, height: number, rgbaPixels: Uint8Array): Buffer;
export function compositeRgbAndAlphaPng(rgbPngBuffer: Buffer, alphaPngBuffer: Buffer): Buffer;
