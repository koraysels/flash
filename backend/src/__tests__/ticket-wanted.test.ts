import { describe, expect, it } from 'vitest'
import { overMargin, parseSettings, ticketWanted } from '../flash/settings'

describe('ticketWanted', () => {
  it.each([
    [true, 120.1, 120, true],
    [true, 121, 120, true],
    [true, 120, 120, false],
    [true, 90, 120, false],
    [true, 200, null, false],
    [false, 200, 120, false],
  ])('enabled=%s, %s km/h at limit %s -> %s', (enabled, speed, limit, expected) => {
    expect(ticketWanted(enabled, speed, limit)).toBe(expected)
  })
})

describe('flash tolerance', () => {
  it.each([
    [125, 120, 10, false],
    [130, 120, 10, false],
    [130.1, 120, 10, true],
    [121, 120, 0, true],
    [200, null, 10, false],
  ])('%s km/h at limit %s with %s km/h tolerance -> %s', (speed, limit, margin, expected) => {
    expect(overMargin(speed, limit, margin)).toBe(expected)
    expect(ticketWanted(true, speed, limit, margin)).toBe(expected)
  })
})

describe('parseSettings', () => {
  const base = { flashSpeed: 230, flashLevel: 255, flashDuration: 0.5, cooldown: 1, dedupWindow: 10, hlsLatency: 6, flashMargin: 10, flashEnabled: true, ticketsEnabled: false }
  it('accepts a tolerance of 0 to 50 km/h', () => {
    expect(parseSettings(base)).toEqual({ settings: base })
    expect(parseSettings({ ...base, flashMargin: 51 })).toEqual({ invalid: 'flashMargin' })
    expect(parseSettings({ ...base, flashMargin: 2.5 })).toEqual({ invalid: 'flashMargin' })
  })
})
