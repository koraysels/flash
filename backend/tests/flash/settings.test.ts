import { describe, it, expect } from 'vitest'
import { parseSettings } from '../../src/flash/settings'

const current = {
  flashSpeed: 230, flashLevel: 255, flashDuration: 0.5, cooldown: 1, dedupWindow: 10, hlsLatency: 8, flashMargin: 0,
  flashEnabled: true,
  ticketsEnabled: false,
}

describe('parseSettings', () => {
  it('accepts the current settings and drops unknown fields', () => {
    expect(parseSettings({ ...current, id: 2 })).toEqual({ settings: current })
  })

  it.each([
    ['flashSpeed', 231], ['flashSpeed', 100.5], ['flashLevel', 0], ['flashDuration', 0.51],
    ['cooldown', 0.99], ['cooldown', NaN], ['dedupWindow', '10'], ['hlsLatency', undefined],
    ['ticketsEnabled', 'yes'], ['ticketsEnabled', 1], ['flashEnabled', 'no'], ['flashEnabled', 0], ['flashEnabled', undefined],
  ])('rejects %s = %s', (key, value) => {
    expect(parseSettings({ ...current, [key]: value })).toEqual({ invalid: key })
  })

  it('takes the ticket switch as a boolean, not a truthy value', () => {
    expect(parseSettings({ ...current, ticketsEnabled: true })).toEqual({
      settings: { ...current, ticketsEnabled: true },
    })
  })

  it('takes the flash switch as a boolean', () => {
    expect(parseSettings({ ...current, flashEnabled: false })).toEqual({
      settings: { ...current, flashEnabled: false },
    })
  })

  it('rejects a missing body', () => {
    expect(parseSettings(undefined)).toEqual({ invalid: 'flashSpeed' })
  })
})
