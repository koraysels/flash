import { describe, it, expect } from 'vitest'
import { onRoad, ROAD_MARGIN } from '../analysis/road-mask'

// Leonard's two zones (normalised), as drawn in the dashboard.
const ZONES = [
  [0.4875, 0.2736, 0.7125, 0.2903, 0.5969, 0.9736, 0.0047, 0.9875, 0.0047, 0.7514],
  [0.2703, 0.2236, 0.4719, 0.2542, 0.0016, 0.7264, -0.0016, 0.4097],
]

describe('onRoad', () => {
  it('keeps a ground point inside a zone', () => {
    expect(onRoad(0.5, 0.6, ZONES)).toBe(true)
  })

  it('keeps cars just outside a zone edge (lane edge, median gap, leaving the frame)', () => {
    expect(onRoad(0.36, 0.39, ZONES)).toBe(true)   // median gap, conf 0.94 on the live frame
    expect(onRoad(0.65, 0.74, ZONES)).toBe(true)   // right of the right edge, conf 0.91
    expect(onRoad(0.50, 1.00, ZONES)).toBe(true)   // box cut off at the bottom of the frame
  })

  it('still drops the separate carriageway and the verge', () => {
    expect(onRoad(0.78, 0.15, ZONES)).toBe(false)  // exit lanes behind the barrier
    expect(onRoad(0.90, 0.80, ZONES)).toBe(false)  // verge
  })

  it('keeps everything when no zones are drawn', () => {
    expect(onRoad(0.9, 0.1, [])).toBe(true)
  })

  it('uses a small margin', () => {
    expect(ROAD_MARGIN).toBeLessThanOrEqual(0.05)
  })
})
