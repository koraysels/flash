import { describe, it, expect } from 'vitest'
import { streamQuality } from '../stream/quality'

describe('streamQuality', () => {
  it('defaults to today', () => {
    expect(streamQuality({})).toEqual({ ingestQv: 4, kioskHeight: 480, kioskBitrateK: 1200 })
  })

  it('reads the env', () => {
    expect(streamQuality({ FLASH_INGEST_QV: '2', FLASH_KIOSK_HEIGHT: '576', FLASH_KIOSK_BITRATE: '2500k' }))
      .toEqual({ ingestQv: 2, kioskHeight: 576, kioskBitrateK: 2500 })
    expect(streamQuality({ FLASH_KIOSK_BITRATE: '1800' }).kioskBitrateK).toBe(1800)
  })

  it.each([
    ['FLASH_INGEST_QV', '0', 'ingestQv', 4],
    ['FLASH_INGEST_QV', 'abc', 'ingestQv', 4],
    ['FLASH_INGEST_QV', '2.5', 'ingestQv', 4],
    ['FLASH_KIOSK_HEIGHT', '577', 'kioskHeight', 480],
    ['FLASH_KIOSK_HEIGHT', '5000', 'kioskHeight', 480],
    ['FLASH_KIOSK_BITRATE', '-1', 'kioskBitrateK', 1200],
    ['FLASH_KIOSK_BITRATE', 'fast', 'kioskBitrateK', 1200],
  ] as const)('%s=%s falls back to the default', (key, value, field, expected) => {
    expect(streamQuality({ [key]: value })[field]).toBe(expected)
  })
})

describe('cameraFilter', () => {
  it('is null when no filter is switched on for the camera', async () => {
    const { cameraFilter } = await import('../stream/quality')
    expect(cameraFilter('a', {})).toBeNull()
    expect(cameraFilter('a', { FLASH_DEHAZE_CAMERAS: 'b' })).toBeNull()
  })

  it('deinterlaces first, then dehazes, per listed camera', async () => {
    const { cameraFilter } = await import('../stream/quality')
    expect(cameraFilter('z', { FLASH_DEINTERLACE_CAMERAS: 'z' })).toBe('bwdif=mode=send_frame:parity=auto:deint=all')
    expect(cameraFilter('k', { FLASH_DEHAZE_CAMERAS: 'x, k' })).toBe(
      'unsharp=lx=13:ly=13:la=1.6,eq=contrast=1.15:saturation=1.25,unsharp=5:5:0.8')
    expect(cameraFilter('k', { FLASH_DEHAZE_CAMERAS: 'all', FLASH_DEINTERLACE_CAMERAS: 'k' })).toBe(
      'bwdif=mode=send_frame:parity=auto:deint=all,unsharp=lx=13:ly=13:la=1.6,eq=contrast=1.15:saturation=1.25,unsharp=5:5:0.8')
  })
})
