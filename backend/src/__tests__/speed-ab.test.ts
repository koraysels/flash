import { describe, it, expect } from 'vitest'
import { speedStats, abVerdict } from '../analysis/speed-ab'

describe('speedStats', () => {
  it('counts, means, medians and over-limit share per camera', () => {
    const s = speedStats([
      { feed: 'a', speedKmh: 90, maxSpeedKmh: 100 },
      { feed: 'a', speedKmh: 110, maxSpeedKmh: 100 },
      { feed: 'a', speedKmh: 100, maxSpeedKmh: 100 },
      { feed: 'b', speedKmh: 50, maxSpeedKmh: null },
    ])
    expect(s.a).toEqual({ n: 3, mean: 100, median: 100, overShare: 1 / 3 })
    expect(s.b).toEqual({ n: 1, mean: 50, median: 50, overShare: 0 })
  })
})

describe('abVerdict', () => {
  it('passes under 1 km/h and 2 points of over-limit share', () => {
    const off = { n: 100, mean: 100, median: 100, overShare: 0.2 }
    expect(abVerdict(off, { n: 100, mean: 100.9, median: 101, overShare: 0.215 })).toBe(true)
    expect(abVerdict(off, { n: 100, mean: 101.1, median: 101, overShare: 0.2 })).toBe(false)
    expect(abVerdict(off, { n: 100, mean: 100, median: 100, overShare: 0.23 })).toBe(false)
  })
})
