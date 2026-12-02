/**
 * Picks the frame in which a speeder is largest, for the ticket photo.
 *
 * Cheap on purpose: it keeps references to JPEGs that are already in memory.
 * Nothing is decoded or copied until the one crop per speeder.
 */
export type ShotBox = { id: number; x1: number; y1: number; x2: number; y2: number }
export type Shot = { trackId: number; jpeg: Buffer; box: ShotBox }

/** How long a ticket may wait for a better photo, in ms. */
export const MAX_WAIT_MS = 2000
/** Cap on remembered vehicles (a JPEG each, ~60-110 kB). */
export const MAX_TRACKS = 40
/** A box this close to the edge is a vehicle that is partly out of frame. */
const EDGE_PX = 2

export class BestShots {
  private best = new Map<number, Shot & { area: number }>()
  private deadline = new Map<number, number>()

  /** Feed every frame. Returns the photos that are final. */
  update(boxes: ShotBox[], jpeg: Buffer, width: number, height: number, now: number, speeders: number[]): Shot[] {
    const visible = new Map(boxes.map((b) => [b.id, (b.x2 - b.x1) * (b.y2 - b.y1)]))
    for (const id of speeders) this.deadline.set(id, now + MAX_WAIT_MS)

    for (const box of boxes) {
      const area = visible.get(box.id)!
      const prev = this.best.get(box.id)
      const cut = box.x1 < EDGE_PX || box.y1 < EDGE_PX || box.x2 > width - EDGE_PX || box.y2 > height - EDGE_PX
      // A cut-off vehicle is only better than no photo at all.
      if (prev && (cut || area <= prev.area)) continue
      this.best.set(box.id, { trackId: box.id, jpeg, box, area: cut ? 0 : area })
    }

    const done: Shot[] = []
    for (const [id, until] of this.deadline) {
      const shot = this.best.get(id)
      const area = visible.get(id)
      // Final once it is gone, clearly getting smaller, or out of time.
      if (area !== undefined && shot && area >= shot.area * 0.7 && now < until) continue
      this.deadline.delete(id)
      this.best.delete(id)
      if (shot) done.push({ trackId: id, jpeg: shot.jpeg, box: shot.box })
    }

    for (const id of this.best.keys()) if (!visible.has(id)) this.best.delete(id)
    for (const id of this.best.keys()) {
      if (this.best.size <= MAX_TRACKS) break
      if (!this.deadline.has(id)) this.best.delete(id)
    }
    return done
  }
}
