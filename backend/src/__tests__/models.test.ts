import { describe, it, expect } from 'vitest'
import { modelFor, wantedModels } from '../ai/models'

describe('modelFor', () => {
  it('uses FLASH_MODEL when the camera has no override', () => {
    expect(modelFor('cam1', { FLASH_MODEL: 'yolov8m_flash' }).name).toBe('yolov8m_flash')
  })

  it('uses the per-camera override', () => {
    const env = { FLASH_MODEL: 'yolov8m_flash', FLASH_MODEL_CAMERAS: 'cam1=flitser_11l_v3c, cam2=yolov8s' }
    expect(modelFor('cam1', env).name).toBe('flitser_11l_v3c')
    expect(modelFor('cam2', env).name).toBe('yolov8s')
    expect(modelFor('cam3', env).name).toBe('yolov8m_flash')
  })

  it('ignores an unknown model in the override', () => {
    expect(modelFor('cam1', { FLASH_MODEL: 'yolov8m_flash', FLASH_MODEL_CAMERAS: 'cam1=nope' }).name).toBe('yolov8m_flash')
  })

  it('falls back to traffic_detector without FLASH_MODEL', () => {
    expect(modelFor('cam1', {}).name).toBe('traffic_detector')
  })
})

describe('wantedModels', () => {
  it('lists FLASH_MODEL and each override once', () => {
    const env = { FLASH_MODEL: 'yolov8m_flash', FLASH_MODEL_CAMERAS: 'a=flitser_11l_v3c,b=flitser_11l_v3c,c=bogus' }
    expect(wantedModels(env).map((m) => m.name)).toEqual(['yolov8m_flash', 'flitser_11l_v3c'])
  })
})
