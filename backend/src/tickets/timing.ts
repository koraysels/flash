// The ticket is ready seconds before the strobe fires: the flash waits for the
// delayed HLS picture. Live tickets are released when the strobe reports that
// flash on flash/fired, so the website, the paper and the lamp move together.
// Virtual tickets always appear: without a flash (cooldown skip, strobe down)
// they are released shortly after the moment the flash was due.

export const FIRED_TOPIC = 'flash/fired'
const GRACE_MS = 3_000
const FIRED_TTL_MS = 60_000

type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void }
const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
}

export class TicketRelease {
  private held = new Map<string, { release: () => void; timer: unknown }>()
  private fired = new Map<string, number>()

  constructor(private clock: Clock = realClock) {}

  /** Hold `release` until the flash for feed/trackId, or until dueAt + grace. */
  hold(feed: string, trackId: number, dueAtMs: number, release: () => void): void {
    const key = `${feed}|${trackId}`
    this.prune()
    if (this.fired.delete(key)) { release(); return }
    const wait = Math.max(0, dueAtMs + GRACE_MS - this.clock.now())
    const timer = this.clock.setTimeout(() => this.take(key)?.(), wait)
    this.held.set(key, { release, timer })
  }

  /** Strobe reported a flash. Either message may arrive first. */
  onFired(feed: string, trackId: number): void {
    const key = `${feed}|${trackId}`
    const release = this.take(key)
    if (release) release()
    else this.fired.set(key, this.clock.now())
  }

  private take(key: string): (() => void) | undefined {
    const h = this.held.get(key)
    if (!h) return undefined
    this.held.delete(key)
    this.clock.clearTimeout(h.timer)
    return h.release
  }

  private prune(): void {
    const now = this.clock.now()
    for (const [k, t] of this.fired) if (now - t > FIRED_TTL_MS) this.fired.delete(k)
  }
}
