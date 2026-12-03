import { describe, it, expect, vi, afterEach } from 'vitest'
import { AnnotatedEncoder } from '../stream/annotated-encoder'

describe('AnnotatedEncoder', () => {
  afterEach(() => { vi.useRealTimers() })

  it('exposes a playlist path under the out dir', () => {
    const enc = new AnnotatedEncoder('camA', '/tmp/flash-hls/camA')
    expect(enc.playlistPath).toBe('/tmp/flash-hls/camA/index.m3u8')
  })

  it('stays active until stop() (always-on, no idle auto-stop)', () => {
    vi.useFakeTimers()
    const enc = new AnnotatedEncoder('camA', '/tmp/flash-hls/camA')
    enc.start()
    expect(enc.isActive()).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(enc.isActive()).toBe(true)   // never idle-stops
    enc.stop()
    expect(enc.isActive()).toBe(false)
  })
})

import { pickOutFps } from '../stream/annotated-encoder'

describe('pickOutFps', () => {
  it('drops to 15 fps for a ~14 fps source (Leonard), so no frame is shown twice in a row pattern', () => {
    expect(pickOutFps(14.2, 20)).toBe(15)
  })
  it('stays at 20 for a 20+ fps source', () => {
    expect(pickOutFps(23.5, 20)).toBe(20)
  })
  it('goes back up to 20 when the source speeds up', () => {
    expect(pickOutFps(21, 15)).toBe(20)
  })
  it('has a dead band so a source near 17-18 fps does not flip-flop', () => {
    expect(pickOutFps(17.5, 20)).toBe(20)
    expect(pickOutFps(17.5, 15)).toBe(15)
  })
  it('ignores a stalled feed (0 fps) instead of switching', () => {
    expect(pickOutFps(0, 20)).toBe(20)
  })
})
