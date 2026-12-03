import { describe, expect, it } from 'vitest'
import { LoginGuard, OVERALL, PER_CLIENT, WINDOW_MS, passwordMatches } from '../login-guard'

describe('LoginGuard', () => {
  it('blocks a client after too many failures, until the window passes', () => {
    const g = new LoginGuard()
    for (let i = 0; i < PER_CLIENT; i++) { expect(g.retryAfter('a', i)).toBe(0); g.failed('a', i) }
    expect(g.retryAfter('a', PER_CLIENT)).toBeGreaterThan(0)
    expect(g.retryAfter('b', PER_CLIENT)).toBe(0)
    expect(g.retryAfter('a', WINDOW_MS + 1)).toBe(0)
  })
  it('blocks everyone when guesses come from many addresses', () => {
    const g = new LoginGuard()
    for (let i = 0; i < OVERALL; i++) g.failed(`ip${i}`, i)
    expect(g.retryAfter('fresh', OVERALL)).toBeGreaterThan(0)
  })
})

describe('passwordMatches', () => {
  it.each([
    ['correct horse', 'correct horse', true],
    ['correct', 'correct horse', false],
    ['', 'x', false],
    [undefined, 'x', false],
    ['x', undefined, false],
    [123, '123', false],
  ])('%s vs %s -> %s', (given, expected, ok) => {
    expect(passwordMatches(given, expected as string | undefined)).toBe(ok)
  })
})
