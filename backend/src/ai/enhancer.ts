import * as ort from 'onnxruntime-node'

// AI restoration (Real-ESRGAN general x4v3: denoise, deblock, sharpen) on the
// decoded frame, before YOLO. The model returns the frame at its own size, so
// frame coordinates, calibration and counting lines are unaffected.
// backend/scripts/export-realesr.py makes the models.

/** FLASH_ENHANCE=on and the camera listed in FLASH_ENHANCE_CAMERAS (or "all"). */
export function enhanceEnabledFor(cameraId: string, env: NodeJS.ProcessEnv): boolean {
  if (env.FLASH_ENHANCE !== 'on') return false
  const list = (env.FLASH_ENHANCE_CAMERAS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return list.includes('all') || list.includes(cameraId)
}

const STRENGTHS = [0, 50, 100]

/** Model file for FLASH_ENHANCE_DENOISE (0-1): the nearest exported strength. */
export function enhancerFile(env: NodeJS.ProcessEnv): string {
  const raw = Number(env.FLASH_ENHANCE_DENOISE)
  const pct = env.FLASH_ENHANCE_DENOISE !== undefined && raw >= 0 && raw <= 1 ? raw * 100 : 50
  const nearest = STRENGTHS.reduce((a, b) => (Math.abs(b - pct) < Math.abs(a - pct) ? b : a))
  return `realesr_general_x4v3_dn${nearest}.onnx`
}

export class Enhancer {
  private constructor(private readonly session: ort.InferenceSession) {}

  /** null when the model cannot load: the worker then runs on the raw frame. */
  static async load(path: string): Promise<Enhancer | null> {
    try {
      // CUDA only: on CPU this model takes seconds per frame, which would stall
      // the worker. A broken GPU must switch enhancement off, not slow it down.
      const session = await ort.InferenceSession.create(path, {
        executionProviders: [{ name: 'cuda', deviceId: 0 }],
        graphOptimizationLevel: 'all',
      })
      return new Enhancer(session)
    } catch (err) {
      console.warn(`[enhancer] not loaded (${path}): ${(err as Error).message}`)
      return null
    }
  }

  /** RGBA in, RGBA out, same w×h. */
  async enhance(rgba: Uint8ClampedArray, w: number, h: number): Promise<Uint8ClampedArray> {
    const n = w * h
    const input = new Float32Array(3 * n)
    for (let i = 0; i < n; i++) {
      input[i] = rgba[i * 4] / 255
      input[n + i] = rgba[i * 4 + 1] / 255
      input[2 * n + i] = rgba[i * 4 + 2] / 255
    }
    const name = this.session.inputNames[0]
    const result = await this.session.run({ [name]: new ort.Tensor('float32', input, [1, 3, h, w]) })
    const out = result[this.session.outputNames[0]].data as Float32Array
    const rgbaOut = new Uint8ClampedArray(4 * n)
    for (let i = 0; i < n; i++) {
      rgbaOut[i * 4] = out[i] * 255 + 0.5
      rgbaOut[i * 4 + 1] = out[n + i] * 255 + 0.5
      rgbaOut[i * 4 + 2] = out[2 * n + i] * 255 + 0.5
      rgbaOut[i * 4 + 3] = 255
    }
    return rgbaOut
  }
}
