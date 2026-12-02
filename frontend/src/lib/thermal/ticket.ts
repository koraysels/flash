// Ported from flash-ticket-printer (src/ticket.ts). Keep the two in step: this is
// the same ticket the Pi prints, rendered in the browser instead of @napi-rs/canvas.
/**
 * Renders a speeding ticket as a single 1-bit bitmap for the thermal printer.
 *
 * ESC/POS cannot flow text beside an image — text and raster graphics are
 * separate print modes stacked vertically. So the whole ticket is composed on
 * one canvas (photo left, data right) and sent as one raster block.
 *
 * Deliberately blunt: one monospace font at one size, everything flush left in
 * a single column, photo full width, no boxes, no rules, no barcode.
 */
import { PRINT_WIDTH } from './escpos'

type Canvas = HTMLCanvasElement

function createCanvas(width: number, height: number): Canvas {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`photo ${url} did not load`))
    img.src = url
  })
}

export type TicketData = {
  cameraId: string
  location: string
  timestamp: Date
  direction: 'AB' | 'BA' | null
  vehicleClass: string
  speedKmh: number
  maxSpeedKmh: number | null
  trackId: number
  /** How many tickets have been printed today, this one included. */
  dailyCount: number
  frameWidth: number
  frameHeight: number
  /** URL of the vehicle crop. */
  photoUrl: string
}

const PAD = 4                     // ticket margin
const FONT_PX = 19
const LINE_H = 22
const FONT = `${FONT_PX}px "DejaVu Sans Mono", "Menlo", monospace`
const TITLE = 'REGISTERED BY FLASH! @ MfAMA'
/** The title is the one larger line; 28 characters just fit the paper width. */
const TITLE_PX = Math.floor((PRINT_WIDTH - PAD * 2) / (TITLE.length * 0.61))
const TITLE_H = TITLE_PX + 4

/** Fraction of the printable width the photo takes; the rest is margin. */
const PHOTO_SCALE = 0.5

const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']

const CLASS_LABEL: Record<string, string> = {
  car: 'CAR',
  truck: 'TRUCK',
  bus: 'BUS',
  motorcycle: 'MOTORCYCLE',
}

type Ctx = CanvasRenderingContext2D

/**
 * Floyd–Steinberg dither of the photo to pure black/white.
 *
 * A thermal head prints a dot or no dot; a plain threshold turns a car into
 * black mush, so the photo gets error diffusion. Text stays thresholded.
 */
function ditherInPlace(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  const img = ctx.getImageData(x, y, w, h)
  const d = img.data
  const grey = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    grey[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
  }
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const i = py * w + px
      const old = grey[i]
      const nu = old < 128 ? 0 : 255
      const err = old - nu
      grey[i] = nu
      if (px + 1 < w) grey[i + 1] += (err * 7) / 16
      if (py + 1 < h) {
        if (px > 0) grey[i + w - 1] += (err * 3) / 16
        grey[i + w] += (err * 5) / 16
        if (px + 1 < w) grey[i + w + 1] += (err * 1) / 16
      }
    }
  }
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = grey[i]
    d[i * 4 + 3] = 255
  }
  ctx.putImageData(img, x, y)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export async function renderTicket(data: TicketData): Promise<Canvas> {
  const limit = data.maxSpeedKmh
  const ts = data.timestamp
  const photo = await loadImage(data.photoUrl)

  // Photo is flush left with the text; the source crop is small, so blowing it
  // up to the full 576 dots only magnifies the dither.
  const photoW = Math.round((PRINT_WIDTH - PAD * 2) * PHOTO_SCALE)
  const photoH = Math.round(photoW * (photo.height / photo.width))
  const photoX = PAD

  const dateLine = `${WEEKDAYS[ts.getDay()]} ${pad2(ts.getDate())}-${pad2(ts.getMonth() + 1)}-${ts.getFullYear()} ${pad2(ts.getHours())}:${pad2(ts.getMinutes())}:${pad2(ts.getSeconds())}`

  const dirTxt = data.direction === 'AB' ? 'A > B' : data.direction === 'BA' ? 'B > A' : 'DIRECTION ?'
  const lines = [
    `MEASURED ${data.speedKmh.toFixed(0)} KM/H`,
    `LIMIT ${limit ?? '--'} KM/H`,
    data.location.toUpperCase(),
    `${dirTxt}  ${CLASS_LABEL[data.vehicleClass] ?? data.vehicleClass.toUpperCase()}`,
    `TICKET #${data.dailyCount}  CAM ${data.cameraId.slice(-6).toUpperCase()} TRK ${data.trackId}`,
  ]

  // Just enough that the photo does not touch the text.
  const GAP = 4
  const height = TITLE_H + LINE_H + LINE_H + GAP + photoH + GAP
    + lines.length * LINE_H + LINE_H

  const canvas = createCanvas(PRINT_WIDTH, height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, PRINT_WIDTH, height)
  ctx.fillStyle = '#000'
  ctx.font = FONT
  ctx.textAlign = 'left'

  // Dashes, not a drawn rule: on paper it reads as a tear line.
  const charW = ctx.measureText('0').width
  const dashes = '- '.repeat(Math.floor((PRINT_WIDTH - PAD * 2) / charW / 2)).trimEnd()

  // Ink starts at the first dot row: the printer itself already leaves the
  // head-to-cutter distance blank at the top.
  ctx.font = FONT.replace(`${FONT_PX}px`, `${TITLE_PX}px`)
  ctx.fillText(TITLE, PAD, Math.ceil(ctx.measureText(TITLE).actualBoundingBoxAscent))
  ctx.font = FONT
  let y = TITLE_H + FONT_PX - 4

  ctx.fillText(dashes, PAD, y)
  y += LINE_H

  ctx.fillText(dateLine, PAD, y)
  y += LINE_H - FONT_PX + GAP

  ctx.drawImage(photo, photoX, y, photoW, photoH)
  ditherInPlace(ctx, photoX, y, photoW, photoH)
  ctx.fillStyle = '#000'
  y += photoH + GAP + FONT_PX

  for (const line of lines) {
    if (line) ctx.fillText(line, PAD, y)
    y += LINE_H
  }

  // Tear line: the printer cuts here, but it keeps the ticket readable as one
  // unit when the cutter is off or the paper is torn by hand.
  ctx.fillText(dashes, PAD, y)

  return canvas
}
