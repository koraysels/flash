export type FlashSettings = {
  flashSpeed: number
  flashLevel: number
  flashDuration: number
  cooldown: number
  dedupWindow: number
  hlsLatency: number
}

export type Limit = { min: number; max: number; integer?: boolean }

// Photosensitivity guard (< 3 flashes/s). The Pi enforces the same limits
// independently (flash_settings.py); raise them only after measuring the lamp.
export const LIMITS: Record<keyof FlashSettings, Limit> = {
  flashSpeed: { min: 1, max: 230, integer: true },
  flashLevel: { min: 1, max: 255, integer: true },
  flashDuration: { min: 0.1, max: 0.5 },
  cooldown: { min: 1, max: 60 },
  dedupWindow: { min: 1, max: 60 },
  hlsLatency: { min: 0, max: 60 },
}

export const KEYS = Object.keys(LIMITS) as Array<keyof FlashSettings>

/** Returns the validated settings, or the name of the first invalid field. */
export function parseSettings(body: unknown): { settings: FlashSettings } | { invalid: string } {
  const input = (body ?? {}) as Record<string, unknown>
  const settings = {} as FlashSettings
  for (const key of KEYS) {
    const value = input[key]
    const { min, max, integer } = LIMITS[key]
    if (typeof value !== 'number' || !(value >= min && value <= max)) return { invalid: key }
    if (integer && !Number.isInteger(value)) return { invalid: key }
    settings[key] = value
  }
  return { settings }
}
