// Ported from flash-ticket-printer (src/escpos.ts). Keep the two in step: this is
// the same ticket the Pi prints, rendered in the browser instead of @napi-rs/canvas.
/**
 * ESC/POS encoding of a rendered ticket, exactly as sent to the printer.
 */

/** Printer dot width of an 80mm head. 58mm paper would be 384. */
export const PRINT_WIDTH = 576

const ESC = 0x1b
const GS = 0x1d

/**
 * Pack a canvas into the GS v 0 raster bitmap command.
 *
 * Pixels are thresholded, not dithered: ticket.ts already dithers the photo
 * region, and dithering text would only smear it.
 */
export function canvasToRaster(canvas: HTMLCanvasElement, threshold = 128): Uint8Array {
  const { width, height } = canvas
  if (width > PRINT_WIDTH) throw new Error(`canvas ${width}px wider than printer ${PRINT_WIDTH}px`)

  const rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
  const bytesPerRow = Math.ceil(width / 8)
  const bitmap = new Uint8Array(bytesPerRow * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      // Un-premultiply against white: a transparent pixel is paper, not ink.
      const a = rgba[i + 3] / 255
      const lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a)
      if (lum < threshold) bitmap[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }

  return concat([
    Uint8Array.from([ESC, 0x40]),                                   // ESC @   — init
    Uint8Array.from([GS, 0x76, 0x30, 0x00,                          // GS v 0  — raster
      bytesPerRow & 0xff, (bytesPerRow >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff]),
    bitmap,
    // No extra feed: GS V B already feeds the paper to the cutter.
    Uint8Array.from([GS, 0x56, 0x42, 0x00]),                        // GS V B  — full cut
  ])
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
