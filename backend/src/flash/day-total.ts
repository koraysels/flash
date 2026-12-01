/**
 * Speeders per camera today, exactly as the History page counts them: what is
 * stored in DailyCount plus what the live counter has seen since the last flush.
 * The live counter alone restarts at 0 with the worker, so it cannot be printed.
 */
const flushed = new Map<string, number>()
const stored = new Map<string, number>()
let loaded = false

/** New speeders since the last flush. A lower live value means the worker restarted. */
export function speederDelta(cameraId: string, live: number): number {
  const last = flushed.get(cameraId) ?? 0
  return live >= last ? live - last : live
}

/** Totals already in DailyCount for today, read once at startup. */
export function loadStored(rows: Array<{ cameraId: string; speeders: number }>): void {
  for (const r of rows) stored.set(r.cameraId, r.speeders)
  loaded = true
}

export function isLoaded(): boolean {
  return loaded
}

/** Move the live count into the stored total. Call together with the DB write. */
export function markFlushed(cameraId: string, live: number): void {
  stored.set(cameraId, (stored.get(cameraId) ?? 0) + speederDelta(cameraId, live))
  flushed.set(cameraId, live)
}

/** The DB write failed, so History will not have these either. */
export function undoFlush(cameraId: string, delta: number): void {
  stored.set(cameraId, (stored.get(cameraId) ?? 0) - delta)
}

/** Today's number, or undefined while the stored total is still unknown. */
export function dayTotal(cameraId: string, live: number): number | undefined {
  return loaded ? (stored.get(cameraId) ?? 0) + speederDelta(cameraId, live) : undefined
}

export function startNewDay(): void {
  flushed.clear()
  stored.clear()
  loaded = true
}
