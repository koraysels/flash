/**
 * Vehicle crop for the MQTT speed event.
 *
 * Consumed by flash-ticket-printer, which prints it on a thermal ticket. Kept
 * small on purpose: the broker carries it as base64 inside a QoS-0 message, and
 * the print head is only ~288 dots wide for the photo column.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'

export type Box = { x1: number; y1: number; x2: number; y2: number }

/** Padding around the box, as a fraction of its size — context around the car. */
const PAD_FRACTION = 0.35
/** Crop is downscaled to this width; the ticket prints it at 288 dots. */
const OUT_WIDTH = 480
const JPEG_QUALITY = 72

/**
 * Crop `box` (frame pixels) out of an annotated JPEG frame, with padding, and
 * return a small JPEG. Widens a tall crop towards 4:3 so the ticket's photo
 * column is not a narrow strip.
 */
export async function cropVehicle(frameJpeg: Buffer, box: Box): Promise<Buffer> {
  const img = await loadImage(frameJpeg)

  const bw = box.x2 - box.x1
  const bh = box.y2 - box.y1
  const px = bw * PAD_FRACTION
  const py = bh * PAD_FRACTION

  let sx = Math.max(0, box.x1 - px)
  let sy = Math.max(0, box.y1 - py)
  let sw = Math.min(img.width - sx, bw + px * 2)
  let sh = Math.min(img.height - sy, bh + py * 2)

  if (sw / sh < 4 / 3) {
    const grow = Math.min(img.width - sw, (sh * 4) / 3 - sw)
    sx = Math.max(0, sx - grow / 2)
    sw = Math.min(img.width - sx, sw + grow)
  }

  const outW = Math.min(OUT_WIDTH, Math.round(sw))
  const outH = Math.max(1, Math.round(outW * (sh / sw)))
  const canvas = createCanvas(outW, outH)
  canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH)
  return canvas.toBuffer('image/jpeg', JPEG_QUALITY)
}
