import { spawn, ChildProcess } from 'child_process'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { streamQuality } from './quality'

const QUALITY = streamQuality(process.env)
import { resolveFfmpegPath } from './ffmpeg-path'

const IDLE_MS = 15_000
const DEFAULT_OUT_FPS = 20
// How often the encoder re-checks the incoming frame rate, and how many windows
// in a row must agree before it re-spawns ffmpeg at a new output rate.
const RATE_WINDOW_MS = 10_000
const RATE_AGREE_WINDOWS = 2

/** Output fps for the kiosk stream given the measured rate of annotated frames.
 *  A ~15 fps source (Leonard) written out at 20 fps repeats every third frame,
 *  which reads as a steady judder; 15 out keeps one source frame per output frame.
 *  The dead band between 16.5 and 18.5 stops it from flip-flopping. */
export function pickOutFps(measuredFps: number, current: number): number {
  if (measuredFps < 5) return current   // stalled or starting feed: no signal
  if (measuredFps <= 16.5) return 15
  if (measuredFps >= 18.5) return 20
  return current
}

type Codec = 'nvenc' | 'libx264'

export class AnnotatedEncoder {
  private proc: ChildProcess | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private writeTimer: ReturnType<typeof setInterval> | null = null
  private active = false
  private triedFallback = false
  private lastStderr = ''
  private lastFrame: Buffer | null = null
  private outFps = DEFAULT_OUT_FPS
  private codec: Codec = 'nvenc'
  private pushCount = 0
  private rateTimer: ReturnType<typeof setInterval> | null = null
  private pendingFps: number | null = null
  private pendingWindows = 0
  readonly playlistPath: string

  constructor(private readonly cameraId: string, private readonly outDir: string) {
    this.playlistPath = join(outDir, 'index.m3u8')
  }

  isActive(): boolean { return this.active }

  start(): void {
    if (this.active) { this.armIdle(); return }
    this.active = true
    this.triedFallback = false
    this.armIdle()
    try { mkdirSync(this.outDir, { recursive: true }) } catch { /* dir may exist */ }
    this.spawnEncoder('nvenc')
    this.armWriteTimer()
    if (!this.rateTimer) this.rateTimer = setInterval(() => this.checkRate(), RATE_WINDOW_MS)
  }

  private armWriteTimer(): void {
    if (this.writeTimer) clearInterval(this.writeTimer)
    this.writeTimer = setInterval(() => {
      if (this.active && this.proc?.stdin?.writable && this.lastFrame) {
        this.proc.stdin.write(this.lastFrame)
      }
    }, 1000 / this.outFps)
  }

  // Follow the source: if the annotated frames keep arriving at a rate that wants
  // another output fps, re-spawn ffmpeg at that rate. Players see one short
  // discontinuity; it normally happens once, shortly after the camera starts.
  private checkRate(): void {
    const measured = this.pushCount / (RATE_WINDOW_MS / 1000)
    this.pushCount = 0
    if (!this.active) return
    const want = pickOutFps(measured, this.outFps)
    if (want === this.outFps) { this.pendingFps = null; this.pendingWindows = 0; return }
    if (this.pendingFps === want) this.pendingWindows++
    else { this.pendingFps = want; this.pendingWindows = 1 }
    if (this.pendingWindows < RATE_AGREE_WINDOWS) return
    console.log(`[annotated:${this.cameraId}] source ~${measured.toFixed(1)} fps: output ${this.outFps} -> ${want} fps`)
    this.outFps = want
    this.pendingFps = null
    this.pendingWindows = 0
    const old = this.proc
    this.proc = null
    // Start the new ffmpeg only once the old one has closed its last segment,
    // so the two never write the playlist at the same time.
    let respawned = false
    const respawn = () => {
      if (respawned || !this.active) return
      respawned = true
      this.spawnEncoder(this.codec)
      this.armWriteTimer()
    }
    if (old) {
      old.once('exit', respawn)
      setTimeout(respawn, 3_000)
      old.stdin?.end()
      old.kill('SIGTERM')
    } else {
      respawn()
    }
  }

  private codecArgs(codec: Codec): string[] {
    // Pi-friendly H.264: High profile @ level 4.0, NO B-frames, bounded CBR
    // bitrate, one keyframe per 1s segment. Raspberry Pi 4/5 hardware-decode this
    // reliably; NVENC defaults (B-frames, unbounded rate) push the Pi into slow
    // software decode → stutter.
    // Pi-decode-friendly H.264 (no B-frames, High@4.0); smooth default VBR.
    // -no-scenecut/-sc_threshold 0 keeps keyframes ONLY on the GOP boundary so 2s
    // segments align to keyframes (scene-change keyframes break segment alignment).
    // Bitrate from FLASH_KIOSK_BITRATE (default 1200k), capped at 1.25x.
    const k = QUALITY.kioskBitrateK
    const rate = ['-b:v', `${k}k`, '-maxrate', `${Math.round(k * 1.25)}k`, '-bufsize', `${Math.round(k * 2.5)}k`]
    const enc = codec === 'nvenc'
      ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-profile:v', 'high', '-level', '4.0', '-bf', '0', '-no-scenecut', '1',
         '-rc', 'vbr', ...rate]
      : ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'high', '-level', '4.0', '-bf', '0', '-sc_threshold', '0',
         ...rate.slice(2)]
    return [
      // Stamp frames by real ARRIVAL time + force constant-fps real-time output.
      // Without this, image2pipe assumes a fixed input fps while the JS feed timer
      // drifts → the stream timeline runs ahead of wall-clock → the player races
      // the live edge and stutters. This pins output to real time.
      '-f', 'image2pipe', '-use_wallclock_as_timestamps', '1', '-i', 'pipe:0',
      // Kiosk panels are 1024x600; FLASH_KIOSK_HEIGHT (default 480) sets the stream height.
      '-vf', `scale=-2:${QUALITY.kioskHeight}`,
      ...enc, '-r', String(this.outFps), '-fps_mode', 'cfr', '-pix_fmt', 'yuv420p', '-g', String(this.outFps * 2),
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '6',
      '-hls_flags', 'delete_segments+append_list+omit_endlist+independent_segments',
      '-hls_segment_filename', join(this.outDir, 'seg_%05d.ts'),
      this.playlistPath,
    ]
  }

  private spawnEncoder(codec: Codec): void {
    if (!this.active) return
    this.lastStderr = ''
    this.codec = codec
    try {
      const ff = resolveFfmpegPath()
      const proc = spawn(ff, this.codecArgs(codec), { stdio: ['pipe', 'ignore', 'pipe'] })
      this.proc = proc
      proc.stderr?.on('data', (d: Buffer) => { this.lastStderr = (this.lastStderr + d.toString()).slice(-2000) })
      // Ignore the exit of an ffmpeg we replaced on purpose (fps change).
      proc.on('error', (err) => { if (this.proc === proc) this.onExit(codec, `spawn error: ${err}`) })
      proc.on('exit', (code, signal) => { if (this.proc === proc) this.onExit(codec, `exit code=${code} signal=${signal}`) })
    } catch (err) {
      this.onExit(codec, `spawn threw: ${err}`)
    }
  }

  private onExit(codec: Codec, reason: string): void {
    this.proc = null
    if (!this.active) return  // normal stop()
    const tail = this.lastStderr.trim().split('\n').slice(-3).join(' | ')
    if (codec === 'nvenc' && !this.triedFallback) {
      this.triedFallback = true
      console.warn(`[annotated:${this.cameraId}] nvenc failed (${reason}); stderr: ${tail}; falling back to libx264`)
      this.spawnEncoder('libx264')
      return
    }
    this.active = false
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
    if (this.writeTimer) { clearInterval(this.writeTimer); this.writeTimer = null }
    if (this.rateTimer) { clearInterval(this.rateTimer); this.rateTimer = null }
    console.warn(`[annotated:${this.cameraId}] encoder exited (${reason}); stderr: ${tail}; will restart on next request`)
  }

  pushFrame(jpeg: Buffer): void {
    this.lastFrame = jpeg
    this.pushCount++
  }

  touch(): void { if (this.active) this.armIdle() }

  private armIdle(): void {
    // Always-on: the encoder runs for the camera's lifetime (stopped only by
    // stop()). The previous idle auto-stop desynced with the worker's annotate
    // flag and produced a frozen "static frame". No idle timer now.
  }

  stop(): void {
    this.active = false
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
    if (this.writeTimer) { clearInterval(this.writeTimer); this.writeTimer = null }
    if (this.rateTimer) { clearInterval(this.rateTimer); this.rateTimer = null }
    this.proc?.stdin?.end()
    this.proc?.kill('SIGTERM')
    this.proc = null
  }
}
