import { describe, expect, it } from 'vitest'
import { BestShots, MAX_TRACKS, MAX_WAIT_MS } from '../stream/best-shot'

const j = (n: number) => Buffer.from([n])
const box = (id: number, size: number, at = 100) => ({ id, x1: at, y1: at, x2: at + size, y2: at + size })
const feed = (b: BestShots, n: number, boxes: ReturnType<typeof box>[], now: number, sp: number[] = []) =>
  b.update(boxes, j(n), 720, 576, now, sp)

describe('BestShots', () => {
  it('uses the earlier, larger view of a vehicle driving away', () => {
    const b = new BestShots()
    feed(b, 1, [box(1, 100)], 0)
    feed(b, 2, [box(1, 60)], 50)
    expect(feed(b, 3, [box(1, 40)], 100, [1])).toMatchObject([{ trackId: 1, jpeg: j(1) }])
  })
  it('waits for an approaching vehicle and takes the last full view', () => {
    const b = new BestShots()
    expect(feed(b, 1, [box(1, 40)], 0, [1])).toEqual([])
    expect(feed(b, 2, [box(1, 90)], 50)).toEqual([])
    expect(feed(b, 3, [], 100)).toMatchObject([{ trackId: 1, jpeg: j(2) }])
  })
  it('never waits longer than the limit, and prints once', () => {
    const b = new BestShots()
    feed(b, 1, [box(1, 40)], 0, [1])
    expect(feed(b, 2, [box(1, 41)], MAX_WAIT_MS)).toHaveLength(1)
    expect(feed(b, 3, [box(1, 42)], MAX_WAIT_MS + 50)).toEqual([])
  })
  it('prefers a full view over a larger cut-off one', () => {
    const b = new BestShots()
    feed(b, 1, [box(1, 80)], 0, [1])
    feed(b, 2, [box(1, 200, 0)], 50)
    expect(feed(b, 3, [], 100)).toMatchObject([{ jpeg: j(1) }])
  })
  it('replaces a cut-off first view by a full one', () => {
    const b = new BestShots()
    feed(b, 1, [box(1, 200, 0)], 0, [1])
    feed(b, 2, [box(1, 80)], 50)
    expect(feed(b, 3, [], 100)).toMatchObject([{ jpeg: j(2) }])
  })
  it('still has a photo when every view is cut off', () => {
    const b = new BestShots()
    feed(b, 1, [box(1, 200, 0)], 0, [1])
    expect(feed(b, 2, [], 50)).toHaveLength(1)
  })
  it('keeps memory bounded but never drops a pending ticket', () => {
    const b = new BestShots()
    const many = Array.from({ length: 200 }, (_, i) => box(i, 40))
    feed(b, 1, many, 0, [0])
    expect((b as unknown as { best: Map<number, unknown> }).best.size).toBe(MAX_TRACKS)
    expect(feed(b, 2, [], 50)).toMatchObject([{ trackId: 0 }])
  })
})
