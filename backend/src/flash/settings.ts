export type FlashSettings = {
  flashSpeed: number
  flashLevel: number
  flashDuration: number
  cooldown: number
  dedupWindow: number
  hlsLatency: number
  flashMargin: number
  flashEnabled: boolean
  ticketsEnabled: boolean
}

export type Limit = { min: number; max: number; integer?: boolean }

/** Everything except the on/off switches, which have no range to check. */
export type NumericKey = Exclude<keyof FlashSettings, 'flashEnabled' | 'ticketsEnabled'>

// Photosensitivity guard (< 3 flashes/s). The Pi enforces the same limits
// independently (flash_settings.py); raise them only after measuring the lamp.
export const LIMITS: Record<NumericKey, Limit> = {
  flashSpeed: { min: 1, max: 230, integer: true },
  flashLevel: { min: 1, max: 255, integer: true },
  flashDuration: { min: 0.1, max: 0.5 },
  cooldown: { min: 1, max: 60 },
  dedupWindow: { min: 1, max: 60 },
  hlsLatency: { min: 0, max: 60 },
  flashMargin: { min: 0, max: 50, integer: true },
}

export const NUMERIC_KEYS = Object.keys(LIMITS) as NumericKey[]
export const TOGGLE_KEYS = ['flashEnabled', 'ticketsEnabled'] as const
export const KEYS = [...NUMERIC_KEYS, ...TOGGLE_KEYS] as Array<keyof FlashSettings>

/** A flash-worthy speed: over the limit by more than the tolerance. */
export function overMargin(speedKmh: number, maxSpeedKmh: number | null, margin: number): boolean {
  return maxSpeedKmh !== null && speedKmh > maxSpeedKmh + margin
}

/** Same rule as the flash, so every flash gets its ticket. */
export function ticketWanted(enabled: boolean, speedKmh: number, maxSpeedKmh: number | null, margin = 0): boolean {
  return enabled && overMargin(speedKmh, maxSpeedKmh, margin)
}

/** Returns the validated settings, or the name of the first invalid field. */
export function parseSettings(body: unknown): { settings: FlashSettings } | { invalid: string } {
  const input = (body ?? {}) as Record<string, unknown>
  const settings = {} as FlashSettings
  for (const key of NUMERIC_KEYS) {
    const value = input[key]
    const { min, max, integer } = LIMITS[key]
    if (typeof value !== 'number' || !(value >= min && value <= max)) return { invalid: key }
    if (integer && !Number.isInteger(value)) return { invalid: key }
    settings[key] = value
  }
  for (const key of TOGGLE_KEYS) {
    const value = input[key]
    if (typeof value !== 'boolean') return { invalid: key }
    settings[key] = value
  }
  return { settings }
}
