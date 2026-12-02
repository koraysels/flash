import { describe, it, expect } from 'vitest'
import { TicketRelease } from '../tickets/timing'

function fakeClock() {
  let now = 1_000_000
  const timers = new Map<number, { at: number; fn: () => void }>()
  let id = 0
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => { timers.set(++id, { at: now + ms, fn }); return id },
    clearTimeout: (t: unknown) => { timers.delete(t as number) },
    advance(ms: number) {
      now += ms
      for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); t.fn() }
    },
  }
}

describe('TicketRelease', () => {
  it('releases on the flash, not before', () => {
    const clock = fakeClock()
    const r = new TicketRelease(clock)
    let out = 0
    r.hold('cam', 7, clock.now() + 8_000, () => out++)
    clock.advance(5_000)
    expect(out).toBe(0)
    r.onFired('cam', 7)
    expect(out).toBe(1)
    clock.advance(60_000)
    expect(out).toBe(1)
  })

  it('releases right away when the flash came first', () => {
    const clock = fakeClock()
    const r = new TicketRelease(clock)
    let out = 0
    r.onFired('cam', 7)
    r.hold('cam', 7, clock.now(), () => out++)
    expect(out).toBe(1)
  })

  it('still releases without a flash, shortly after it was due', () => {
    const clock = fakeClock()
    const r = new TicketRelease(clock)
    let out = 0
    r.hold('cam', 7, clock.now() + 8_000, () => out++)
    clock.advance(10_999)
    expect(out).toBe(0)
    clock.advance(1)
    expect(out).toBe(1)
  })

  it('keys on feed and track together', () => {
    const clock = fakeClock()
    const r = new TicketRelease(clock)
    let out = 0
    r.hold('a', 7, clock.now() + 8_000, () => out++)
    r.onFired('b', 7)
    expect(out).toBe(0)
  })
})
