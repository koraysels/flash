import { describe, it, expect } from 'vitest'
import { FlashHandoff } from '../ai/flash-handoff'

const box = (x: number, y: number, w = 80, h = 60) => ({ x1: x, y1: y, x2: x + w, y2: y + h })

describe('FlashHandoff', () => {
  it('a new id right where a flashed car was is the same car', () => {
    const h = new FlashHandoff()
    h.note(7, box(300, 200), 1000)
    expect(h.continues(box(320, 230), 1200)).toBe(true)
  })

  it('a car far away is a different car', () => {
    const h = new FlashHandoff()
    h.note(7, box(300, 200), 1000)
    expect(h.continues(box(600, 50), 1200)).toBe(false)
  })

  it('forgets a flashed car after the window', () => {
    const h = new FlashHandoff(1500)
    h.note(7, box(300, 200), 1000)
    expect(h.continues(box(305, 205), 3000)).toBe(false)
  })

  it('a much smaller box at the same spot is not the same car', () => {
    const h = new FlashHandoff()
    h.note(7, box(300, 200, 200, 150), 1000)
    expect(h.continues(box(380, 260, 40, 30), 1100)).toBe(false)
  })

  it('clear forgets everything', () => {
    const h = new FlashHandoff()
    h.note(7, box(300, 200), 1000)
    h.clear()
    expect(h.continues(box(300, 200), 1001)).toBe(false)
  })
})
