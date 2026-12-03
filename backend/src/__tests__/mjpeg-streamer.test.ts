import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import type { PassThrough } from 'stream'

class FakeFfmpeg extends EventEmitter {
  pass!: PassThrough
  signals: string[] = []
  inputOptions() { return this }
  outputOptions() { return this }
  output(p: PassThrough) { this.pass = p; return this }
  run() { this.emit('start') }
  kill(signal: string) { this.signals.push(signal) }
}

const { procs, factory } = vi.hoisted(() => {
  const procs: unknown[] = []
  return { procs, factory: { make: (): unknown => null } }
})

vi.mock('fluent-ffmpeg', () => ({
  default: Object.assign(() => { const p = factory.make(); procs.push(p); return p }, { setFfmpegPath: () => {} }),
}))
vi.mock('../socket/server', () => ({ emitFrame: () => {} }))
vi.mock('../db', () => ({ db: {} }))
vi.mock('../mqtt/publisher', () => ({ publishSpeed: () => {}, HLS_LATENCY_S: 0 }))
vi.mock('../stream/annotated-encoder', () => ({
  AnnotatedEncoder: class { start() {} stop() {} pushFrame() {} },
}))

import { MJPEGStreamer } from '../stream/mjpeg-streamer'

const JPEG = Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9])
const proc = (i: number) => procs[i] as FakeFfmpeg

describe('MJPEGStreamer ingest stall watchdog', () => {
  let streamer: MJPEGStreamer

  beforeEach(() => {
    vi.useFakeTimers()
    procs.length = 0
    factory.make = () => new FakeFfmpeg()
    streamer = new MJPEGStreamer('cam', 'https://example.test/live.m3u8', 0, 0, null)
    streamer.start()
  })

  afterEach(() => {
    streamer.stop()
    vi.useRealTimers()
  })

  it('kills a silent ffmpeg and respawns it through the retry path', async () => {
    await vi.advanceTimersByTimeAsync(40_000)
    expect(proc(0).signals).toContain('SIGKILL')
    proc(0).emit('error', new Error('killed with signal SIGKILL'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(procs).toHaveLength(2)
    expect(proc(1).signals).toEqual([])
  })

  it('detects a stall after frames have already flowed', async () => {
    proc(0).pass.write(JPEG)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(proc(0).signals).toContain('SIGKILL')
  })

  it('leaves ffmpeg alone while frames keep arriving across HLS segment gaps', async () => {
    for (let i = 0; i < 8; i++) {
      proc(0).pass.write(JPEG)
      await vi.advanceTimersByTimeAsync(11_000)
    }
    expect(proc(0).signals).toEqual([])
  })

  it('does not kill anything while waiting in retry backoff', async () => {
    for (let i = 0; i < 6; i++) {
      proc(procs.length - 1).emit('error', new Error('404'))
      if (i < 5) await vi.advanceTimersByTimeAsync([0, 500, 2_000, 5_000, 15_000][i] + 1)
    }
    await vi.advanceTimersByTimeAsync(29_000)
    expect(procs.flatMap((p) => (p as FakeFfmpeg).signals)).toEqual([])
  })

  it('stops watching after stop()', async () => {
    streamer.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(proc(0).signals).toEqual(['SIGTERM'])
  })
})
