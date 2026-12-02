import { describe, it, expect, vi } from 'vitest'
vi.mock('onnxruntime-node', () => ({
  InferenceSession: { create: vi.fn(async () => { throw new Error('no such file') }) },
}))
import { enhanceEnabledFor, enhancerFile, Enhancer } from '../ai/enhancer'

describe('enhanceEnabledFor', () => {
  it('is off unless switched on', () => {
    expect(enhanceEnabledFor('a', {})).toBe(false)
    expect(enhanceEnabledFor('a', { FLASH_ENHANCE_CAMERAS: 'a' })).toBe(false)
  })

  it('takes a comma list with spaces, or all', () => {
    const env = { FLASH_ENHANCE: 'on', FLASH_ENHANCE_CAMERAS: 'a, b' }
    expect(enhanceEnabledFor('a', env)).toBe(true)
    expect(enhanceEnabledFor('b', env)).toBe(true)
    expect(enhanceEnabledFor('c', env)).toBe(false)
    expect(enhanceEnabledFor('c', { FLASH_ENHANCE: 'on', FLASH_ENHANCE_CAMERAS: 'all' })).toBe(true)
    expect(enhanceEnabledFor('a', { FLASH_ENHANCE: 'on' })).toBe(false)
  })

  it('the master switch wins over the list', () => {
    expect(enhanceEnabledFor('a', { FLASH_ENHANCE: 'off', FLASH_ENHANCE_CAMERAS: 'all' })).toBe(false)
  })
})

describe('enhancerFile', () => {
  it('picks the nearest exported denoise strength, default 50', () => {
    expect(enhancerFile({})).toBe('realesr_general_x4v3_dn50.onnx')
    expect(enhancerFile({ FLASH_ENHANCE_DENOISE: '0' })).toBe('realesr_general_x4v3_dn0.onnx')
    expect(enhancerFile({ FLASH_ENHANCE_DENOISE: '0.2' })).toBe('realesr_general_x4v3_dn0.onnx')
    expect(enhancerFile({ FLASH_ENHANCE_DENOISE: '0.8' })).toBe('realesr_general_x4v3_dn100.onnx')
    expect(enhancerFile({ FLASH_ENHANCE_DENOISE: 'lots' })).toBe('realesr_general_x4v3_dn50.onnx')
    expect(enhancerFile({ FLASH_ENHANCE_DENOISE: '7' })).toBe('realesr_general_x4v3_dn50.onnx')
  })
})

describe('Enhancer.load', () => {
  it('returns null instead of throwing when the model cannot load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(Enhancer.load('/nonexistent.onnx')).resolves.toBeNull()
    expect(warn).toHaveBeenCalled()
  })
})
