import { describe, it, expect, vi } from 'vitest'
vi.mock('onnxruntime-node', () => ({}))
import { decodeYolo } from '../ai/detector'

// [1, 4 + numClasses, N] transposed layout, N anchors (not fixed at 8400).
function output(numClasses: number, anchors: Array<{ cx: number; cy: number; w: number; h: number; cls: number; score: number }>) {
  const n = anchors.length
  const out = new Float32Array((4 + numClasses) * n)
  anchors.forEach((a, i) => {
    out[0 * n + i] = a.cx; out[1 * n + i] = a.cy; out[2 * n + i] = a.w; out[3 * n + i] = a.h
    out[(4 + a.cls) * n + i] = a.score
  })
  return { out, dims: [1, 4 + numClasses, n] }
}

describe('decodeYolo', () => {
  it('reads the anchor count from the output, un-letterboxes and maps the class', () => {
    const { out, dims } = output(80, [
      { cx: 100, cy: 50, w: 20, h: 10, cls: 2, score: 0.9 },  // car
      { cx: 300, cy: 300, w: 20, h: 10, cls: 0, score: 0.9 }, // person: dropped
      { cx: 200, cy: 200, w: 20, h: 10, cls: 2, score: 0.05 }, // too weak
      { cx: 0, cy: 0, w: 0, h: 0, cls: 0, score: 0 },
    ])
    const r = decodeYolo(out, dims, 80, { 2: 'car', 7: 'truck' }, 8, 0, 1, 720, 576)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ x1: 82, y1: 45, x2: 102, y2: 55, class: 'car' })
  })

  it('keeps boxes inside the source frame', () => {
    const { out, dims } = output(80, [{ cx: 715, cy: 5, w: 30, h: 20, cls: 7, score: 0.8 }])
    const r = decodeYolo(out, dims, 80, { 2: 'car', 7: 'truck' }, 0, 0, 1, 720, 576)
    expect(r[0]).toMatchObject({ x1: 700, y1: 0, x2: 720, y2: 15, class: 'truck' })
  })
})
