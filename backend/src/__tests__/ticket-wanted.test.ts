import { describe, expect, it } from 'vitest'
import { ticketWanted } from '../flash/settings'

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
