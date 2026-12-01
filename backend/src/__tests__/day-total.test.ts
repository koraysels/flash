import { beforeEach, describe, expect, it, vi } from 'vitest'

let t: typeof import('../flash/day-total')
beforeEach(async () => { vi.resetModules(); t = await import('../flash/day-total') })

describe('dayTotal', () => {
  it('is unknown until the stored total is loaded', () => {
    expect(t.dayTotal('a', 3)).toBeUndefined()
  })
  it('continues from the database after a backend restart', () => {
    t.loadStored([{ cameraId: 'a', speeders: 40 }])
    expect(t.dayTotal('a', 1)).toBe(41)
    expect(t.dayTotal('b', 1)).toBe(1)
  })
  it('does not count a flush twice', () => {
    t.loadStored([{ cameraId: 'a', speeders: 40 }])
    t.markFlushed('a', 5)
    expect(t.dayTotal('a', 5)).toBe(45)
    expect(t.dayTotal('a', 6)).toBe(46)
  })
  it('keeps counting when a worker restart zeroes the live counter', () => {
    t.loadStored([])
    t.markFlushed('a', 5)
    expect(t.dayTotal('a', 1)).toBe(6)
    t.markFlushed('a', 1)
    expect(t.dayTotal('a', 2)).toBe(7)
  })
  it('drops what could not be written, like History does', () => {
    t.loadStored([{ cameraId: 'a', speeders: 40 }])
    t.markFlushed('a', 5)
    t.undoFlush('a', 5)
    expect(t.dayTotal('a', 5)).toBe(40)
  })
  it('starts at one on a new day', () => {
    t.loadStored([{ cameraId: 'a', speeders: 40 }])
    t.startNewDay()
    expect(t.dayTotal('a', 1)).toBe(1)
  })
})
