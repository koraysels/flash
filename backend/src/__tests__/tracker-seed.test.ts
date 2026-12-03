import { describe, it, expect } from 'vitest'
import { Tracker, DEFAULT_TRACKER_CONFIG } from '../ai/tracker'

type Internal = { tracks: Array<{ kf: { vx: number; vy: number } }> }
const det = (cx: number, y2: number) => ({ x1: cx - 20, y1: y2 - 30, x2: cx + 20, y2, confidence: 0.9, class: 'car' })

function tracker() {
  const t = new Tracker({ ...DEFAULT_TRACKER_CONFIG, motionGated: true, highConfidence: 0.5 })
  t.setFrameSize(640, 360)
  // Left half: traffic moves up the frame; right half: no zone.
  t.setDirectionZones([{ polygon: [0, 0, 0.5, 0, 0.5, 1, 0, 1], arrow: [0.25, 0.9, 0.25, 0.1] }])
  return t
}

describe('new track velocity seed', () => {
  it('starts a track inside a zone moving along the zone heading', () => {
    const t = tracker()
    t.update([det(100, 300)], 1000)
    const kf = (t as unknown as Internal).tracks[0].kf
    expect(kf.vy).toBeLessThan(0)                 // heading is up the frame
    expect(Math.abs(kf.vx)).toBeLessThan(1e-6)
    expect(-kf.vy).toBeCloseTo(3 * 40, 0)         // 3 box sizes (max(w,h)=40) per second
  })

  it('starts at rest outside every zone', () => {
    const t = tracker()
    t.update([det(500, 300)], 1000)
    const kf = (t as unknown as Internal).tracks[0].kf
    expect(kf.vx).toBe(0)
    expect(kf.vy).toBe(0)
  })
})
