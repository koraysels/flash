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
