// A/B check for frame enhancement: compare the speeds Flash publishes with the
// restorer on vs off. Enhancement ships on a camera only if it does not move
// the readings (mean < 1 km/h, over-limit share < 2 percentage points).

export type SpeedSample = { feed: string; speedKmh: number; maxSpeedKmh: number | null }
export type Stats = { n: number; mean: number; median: number; overShare: number }

export function speedStats(samples: SpeedSample[]): Record<string, Stats> {
  const byFeed = new Map<string, SpeedSample[]>()
  for (const s of samples) byFeed.set(s.feed, [...(byFeed.get(s.feed) ?? []), s])
  const out: Record<string, Stats> = {}
  for (const [feed, list] of byFeed) {
    const v = list.map((s) => s.speedKmh).sort((a, b) => a - b)
    const mid = Math.floor(v.length / 2)
    out[feed] = {
      n: v.length,
      mean: v.reduce((a, b) => a + b, 0) / v.length,
      median: v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2,
      overShare: list.filter((s) => s.maxSpeedKmh !== null && s.speedKmh > s.maxSpeedKmh).length / v.length,
    }
  }
  return out
}

export function abVerdict(off: Stats, on: Stats): boolean {
  return Math.abs(on.mean - off.mean) < 1 && Math.abs(on.overShare - off.overShare) < 0.02
}
