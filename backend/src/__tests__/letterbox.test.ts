import { describe, it, expect } from 'vitest'
import { letterboxSize } from '../ai/letterbox'

describe('letterboxSize', () => {
  it('uses the frame as is when it already fits the 32 grid', () => {
    expect(letterboxSize(704, 576, true)).toEqual({ inW: 704, inH: 576, scale: 1, padX: 0, padY: 0, drawW: 704, drawH: 576 })
  })

  it('rounds up to the 32 grid and centres the frame', () => {
    expect(letterboxSize(720, 576, true)).toEqual({ inW: 736, inH: 576, scale: 1, padX: 8, padY: 0, drawW: 720, drawH: 576 })
    expect(letterboxSize(640, 360, true)).toEqual({ inW: 640, inH: 384, scale: 1, padX: 0, padY: 12, drawW: 640, drawH: 360 })
  })

  it('keeps the 640x640 letterbox when native is off', () => {
    const scale = 640 / 704
    expect(letterboxSize(704, 576, false)).toEqual({
      inW: 640, inH: 640, scale, padX: 0, padY: Math.round((640 - Math.round(576 * scale)) / 2),
      drawW: 640, drawH: Math.round(576 * scale),
    })
  })
})

describe('nativeInput', () => {
  it('needs both the switch and a dynamic model', async () => {
    const { nativeInput } = await import('../ai/letterbox')
    expect(nativeInput({ FLASH_YOLO_NATIVE: '1' }, { dynamic: true })).toBe(true)
    expect(nativeInput({ FLASH_YOLO_NATIVE: '1' }, { dynamic: false })).toBe(false)
    expect(nativeInput({ FLASH_YOLO_NATIVE: '1' }, {})).toBe(false)
    expect(nativeInput({}, { dynamic: true })).toBe(false)
    expect(nativeInput({ FLASH_YOLO_NATIVE: 'yes' }, { dynamic: true })).toBe(false)
  })
})
