import { describe, it, expect } from 'vitest'
import { nms } from '../ai/detector'

const box = (x1: number, y1: number, x2: number, y2: number, confidence: number, cls = 'car') =>
  ({ x1, y1, x2, y2, confidence, class: cls })

describe('nms', () => {
  it('drops a same-class box nested inside a more confident one (headlights of the same car)', () => {
    const car = box(100, 100, 160, 150, 0.9)
    const lights = box(105, 130, 155, 148, 0.6)
    expect(nms([lights, car], 0.4)).toEqual([car])
  })

  it('keeps a car inside a truck box: different class', () => {
    const truck = box(100, 50, 200, 200, 0.9, 'truck')
    const car = box(120, 150, 170, 195, 0.7, 'car')
    expect(nms([truck, car], 0.4)).toHaveLength(2)
  })

  it('keeps two cars that only partly overlap', () => {
    const a = box(100, 100, 160, 150, 0.9)
    const b = box(130, 120, 190, 170, 0.8)
    expect(nms([a, b], 0.4)).toHaveLength(2)
  })

  it('still drops plain high-IoU duplicates', () => {
    const a = box(100, 100, 160, 150, 0.9)
    const b = box(102, 101, 161, 151, 0.5)
    expect(nms([a, b], 0.4)).toEqual([a])
  })
})
