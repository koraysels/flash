// Ported from flash-ticket-printer (src/emulator.ts). Keep the two in step: this is
// the same ticket the Pi prints, rendered in the browser instead of @napi-rs/canvas.
/**
 * Thermal printer emulator: turns the exact bytes the real printer would get
 * back into an image of the paper.
 *
 * It decodes the bytes, not the canvas, so a bug in canvasToRaster shows up
 * here too. Only the commands escpos.ts sends are understood; anything else
 * throws, so a new command cannot slip past the emulator unnoticed.
 */

type Canvas = HTMLCanvasElement

function createCanvas(width: number, height: number): Canvas {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}

/** 80mm paper at 203 dpi. The head prints the middle 576 dots of it. */
export const PAPER_DOTS = 640
/** Blank paper between print head and cutter, left above every ticket. Estimated. */
export const HEAD_TO_CUTTER_DOTS = 96
/** Paper a line feed advances. */
const LINE_FEED_DOTS = 30

type Raster = { width: number; height: number; bits: Uint8Array }

export function emulate(bytes: Uint8Array): Canvas {
  const rows: Array<Raster | number> = []
  let i = 0
  const need = (n: number) => {
    if (i + n > bytes.length) throw new Error(`truncated command at byte ${i}`)
  }

  while (i < bytes.length) {
    const b = bytes[i]
    if (b === 0x1b && bytes[i + 1] === 0x40) {                      // ESC @ init
      i += 2
    } else if (b === 0x0a) {                                        // LF
      rows.push(LINE_FEED_DOTS)
      i += 1
    } else if (b === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) {  // GS v 0 raster
      need(8)
      const bytesPerRow = bytes[i + 4] | (bytes[i + 5] << 8)
      const height = bytes[i + 6] | (bytes[i + 7] << 8)
      need(8 + bytesPerRow * height)
      rows.push({ width: bytesPerRow * 8, height, bits: bytes.subarray(i + 8, i + 8 + bytesPerRow * height) })
      i += 8 + bytesPerRow * height
    } else if (b === 0x1d && bytes[i + 1] === 0x56) {               // GS V cut
      // Mode 65/66 take an extra feed byte; 0/1/48/49 do not.
      const mode = bytes[i + 2]
      i += mode === 65 || mode === 66 ? 4 : 3
      break
    } else {
      throw new Error(`unsupported byte 0x${b.toString(16)} at ${i}`)
    }
  }

  const height = HEAD_TO_CUTTER_DOTS
    + rows.reduce<number>((h, r) => h + (typeof r === 'number' ? r : r.height), 0)
  const canvas = createCanvas(PAPER_DOTS, height)
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(PAPER_DOTS, height)
  img.data.fill(255)

  let y = HEAD_TO_CUTTER_DOTS
  for (const r of rows) {
    if (typeof r === 'number') { y += r; continue }
    const left = Math.floor((PAPER_DOTS - r.width) / 2)
    const bytesPerRow = r.width / 8
    for (let row = 0; row < r.height; row++) {
      for (let x = 0; x < r.width; x++) {
        if (!(r.bits[row * bytesPerRow + (x >> 3)] & (0x80 >> (x & 7)))) continue
        const p = ((y + row) * PAPER_DOTS + left + x) * 4
        // Thermal black is a dark grey, never pure black.
        img.data[p] = 34; img.data[p + 1] = 32; img.data[p + 2] = 38
      }
    }
    y += r.height
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}
