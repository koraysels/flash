// Direction zones double as the road mask: a detection passes if its ground
// point (bottom centre, normalised) is on the road. Zones are hand-drawn, so
// a car on the outer lane, in the gap between two zones or leaving the frame
// has its ground point just outside them. Within ROAD_MARGIN of a zone counts
// as on the road; the verge and a separate carriageway are further away.

export const ROAD_MARGIN = 0.04   // of the frame size

function inside(x: number, y: number, poly: number[]): boolean {
  if (poly.length < 6) return false
  let hit = false
  const n = poly.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2], yi = poly[i * 2 + 1], xj = poly[j * 2], yj = poly[j * 2 + 1]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

function distToEdges(x: number, y: number, poly: number[]): number {
  let best = Infinity
  const n = poly.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = poly[j * 2], ay = poly[j * 2 + 1], bx = poly[i * 2], by = poly[i * 2 + 1]
    const dx = bx - ax, dy = by - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)))
  }
  return best
}

/** No zones drawn = no mask. */
export function onRoad(nx: number, ny: number, zones: number[][], margin = ROAD_MARGIN): boolean {
  const polys = zones.filter((p) => p.length >= 6)
  if (!polys.length) return true
  return polys.some((p) => inside(nx, ny, p) || distToEdges(nx, ny, p) <= margin)
}
