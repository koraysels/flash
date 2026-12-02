import { describe, it, expect } from 'vitest'
import { wantsDetection } from '../detect-scope'

describe('wantsDetection', () => {
  it('runs only cameras on a Pi screen by default', () => {
    expect(wantsDetection({ active: true, displaySlot: 'FLASH-PI-01' }, {})).toBe(true)
    expect(wantsDetection({ active: true, displaySlot: null }, {})).toBe(false)
  })

  it('never runs an inactive camera', () => {
    expect(wantsDetection({ active: false, displaySlot: 'FLASH-PI-01' }, {})).toBe(false)
    expect(wantsDetection({ active: false, displaySlot: null }, { FLASH_DETECT_ALL: '1' })).toBe(false)
  })

  it('FLASH_DETECT_ALL=1 brings back every active camera', () => {
    expect(wantsDetection({ active: true, displaySlot: null }, { FLASH_DETECT_ALL: '1' })).toBe(true)
  })
})
