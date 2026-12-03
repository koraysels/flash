// Picture quality knobs for the ingest and the kiosk stream. Unset or invalid
// values give today's behaviour, so a typo in the stack env never breaks ffmpeg.

export type StreamQuality = { ingestQv: number; kioskHeight: number; kioskBitrateK: number }

const DEFAULTS: StreamQuality = { ingestQv: 4, kioskHeight: 480, kioskBitrateK: 1200 }

function int(raw: string | undefined, min: number, max: number, fallback: number, even = false): number {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return fallback
  const n = Number(raw.trim())
  if (n < min || n > max || (even && n % 2 !== 0)) return fallback
  return n
}

export function streamQuality(env: NodeJS.ProcessEnv): StreamQuality {
  return {
    // ffmpeg mjpeg -q:v: 2 = best, 31 = worst.
    ingestQv: int(env.FLASH_INGEST_QV, 2, 31, DEFAULTS.ingestQv),
    // H.264 4:2:0 needs an even height.
    kioskHeight: int(env.FLASH_KIOSK_HEIGHT, 240, 1080, DEFAULTS.kioskHeight, true),
    kioskBitrateK: int(env.FLASH_KIOSK_BITRATE?.replace(/k$/i, ''), 300, 8000, DEFAULTS.kioskBitrateK),
  }
}

function listed(cameraId: string, raw: string | undefined): boolean {
  const ids = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return ids.includes('all') || ids.includes(cameraId)
}

// Zelzate's feed is interlaced (comb lines on moving cars): bwdif rebuilds full
// frames. Dehaze is local contrast ("clarity", wide unsharp) plus a little
// contrast/saturation and a fine sharpen; picked on a fogged Kleine Bareel frame.
const DEINTERLACE = 'bwdif=mode=send_frame:parity=auto:deint=all'
const DEHAZE = 'unsharp=lx=13:ly=13:la=1.6,eq=contrast=1.15:saturation=1.25,unsharp=5:5:0.8'

/** ffmpeg -vf chain for this camera's ingest, or null for none. */
export function cameraFilter(cameraId: string, env: NodeJS.ProcessEnv): string | null {
  const chain = [
    listed(cameraId, env.FLASH_DEINTERLACE_CAMERAS) ? DEINTERLACE : null,
    listed(cameraId, env.FLASH_DEHAZE_CAMERAS) ? DEHAZE : null,
  ].filter(Boolean)
  return chain.length ? chain.join(',') : null
}
