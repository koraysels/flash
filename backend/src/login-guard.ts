import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Slows down password guessing on POST /api/auth.
 *
 * Per client and, as a backstop for a client that spoofs its address, for all
 * clients together. Counts only failed attempts; a correct password still works
 * once the window has passed.
 */
export const PER_CLIENT = 5
export const OVERALL = 30
export const WINDOW_MS = 60_000

export class LoginGuard {
  private failures = new Map<string, number[]>()
  private all: number[] = []

  /** Milliseconds to wait before this client may try again; 0 = allowed. */
  retryAfter(client: string, now: number): number {
    const mine = this.recent(this.failures.get(client) ?? [], now)
    this.all = this.recent(this.all, now)
    if (mine.length >= PER_CLIENT) return mine[0] + WINDOW_MS - now
    if (this.all.length >= OVERALL) return this.all[0] + WINDOW_MS - now
    return 0
  }

  failed(client: string, now: number): void {
    this.failures.set(client, [...this.recent(this.failures.get(client) ?? [], now), now])
    this.all.push(now)
    if (this.failures.size > 10_000) this.failures.clear()   // memory bound under a flood
  }

  private recent(times: number[], now: number): number[] {
    return times.filter((t) => now - t < WINDOW_MS)
  }
}

/** Constant-time comparison, so response time does not leak how much matched. */
export function passwordMatches(given: unknown, expected: string | undefined): boolean {
  if (typeof given !== 'string' || !given || !expected) return false
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}
