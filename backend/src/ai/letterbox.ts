// Where the frame goes in the model input. Native: the frame at 1:1, padded up
// to YOLO's 32-pixel grid (needs a dynamic-shape model). Otherwise the classic
// 640x640 letterbox.

export type Letterbox = { inW: number; inH: number; scale: number; padX: number; padY: number; drawW: number; drawH: number }

const STRIDE = 32
const FIXED = 640

export function letterboxSize(w: number, h: number, native: boolean): Letterbox {
  if (native) {
    const inW = Math.ceil(w / STRIDE) * STRIDE
    const inH = Math.ceil(h / STRIDE) * STRIDE
    return { inW, inH, scale: 1, padX: Math.round((inW - w) / 2), padY: Math.round((inH - h) / 2), drawW: w, drawH: h }
  }
  const scale = Math.min(FIXED / w, FIXED / h)
  const drawW = Math.round(w * scale)
  const drawH = Math.round(h * scale)
  return { inW: FIXED, inH: FIXED, scale, padX: Math.round((FIXED - drawW) / 2), padY: Math.round((FIXED - drawH) / 2), drawW, drawH }
}

/** Native input only when FLASH_YOLO_NATIVE=1 and the model takes any size. */
export function nativeInput(env: NodeJS.ProcessEnv, model: { dynamic?: boolean }): boolean {
  return env.FLASH_YOLO_NATIVE === '1' && model.dynamic === true
}
