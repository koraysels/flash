/** Box in pixels, same frame as the tracker output. */
export type Box = { x1: number; y1: number; x2: number; y2: number }

type Seen = { box: Box; t: number }

/**
 * Remembers where vehicles that already got their speed event were last seen.
 * When the tracker loses a car for a few frames it can hand the same car a new
 * id, and every new id gets its own speed event, so the strobe fired twice. A
 * new track that starts right where a flashed one just was is that same car.
 */
export class FlashHandoff {
  private seen = new Map<number, Seen>()

  constructor(private windowMs = 1500, private reach = 1.0) {}

  /** Last measured box of a vehicle that already had its speed event. */
  note(id: number, box: Box, t: number): void {
    this.seen.set(id, { box, t })
  }

  /** True when a track that just appeared continues a vehicle in `note`. */
  continues(box: Box, t: number): boolean {
    const w = box.x2 - box.x1
    const h = box.y2 - box.y1
    const cx = (box.x1 + box.x2) / 2
    const cy = (box.y1 + box.y2) / 2
    for (const [id, s] of this.seen) {
      if (t - s.t > this.windowMs) { this.seen.delete(id); continue }
      const sw = s.box.x2 - s.box.x1
      const sh = s.box.y2 - s.box.y1
      const ratio = (w * h) / Math.max(1, sw * sh)
      if (ratio < 0.4 || ratio > 2.5) continue
      const d = Math.hypot(cx - (s.box.x1 + s.box.x2) / 2, cy - (s.box.y1 + s.box.y2) / 2)
      if (d <= this.reach * Math.max(sw, sh)) return true
    }
    return false
  }

  clear(): void {
    this.seen.clear()
  }
}
