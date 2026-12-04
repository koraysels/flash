import * as ort from 'onnxruntime-node'

export type DetectionResult = {
  x1: number
  y1: number
  x2: number
  y2: number
  confidence: number
  class: string
}

// ByteTrack-style: keep low-confidence boxes so the tracker's stage-2 matching
// can recover occluded/distant vehicles. New tracks still require
// TrackerConfig.highConfidence, and only confirmed tracks are ever reported.
const CONF_THRESHOLD = 0.15
const IOU_THRESHOLD = 0.4     // slightly tighter than default: side-by-side vehicles in lanes
// A box that lies almost wholly inside a more confident one is a part of that
// vehicle (a headlight pair, the grille), not a second vehicle, whatever class
// it got: the new model boxes truck headlights as "car". Plain IoU misses it
// because the small box barely moves the union. A real car in front of a truck
// is lower in the frame and sticks out below the truck's box, so it stays.
const CONTAIN_THRESHOLD = 0.85

export class Detector {
  private session: ort.InferenceSession | null = null

  // numClasses + classMap come from the model profile (models.ts). classMap only
  // contains the vehicle indices we want to keep; others are dropped.
  constructor(
    private readonly modelPath: string,
    private readonly numClasses: number,
    private readonly classMap: Record<number, string>,
  ) {}

  async init(): Promise<void> {
    this.session = await ort.InferenceSession.create(this.modelPath, {
      executionProviders: [{ name: 'cuda', deviceId: 0 }, 'cpu'],
      graphOptimizationLevel: 'all',
    })
  }

  async dispose(): Promise<void> {
    if (this.session) {
      ;(this.session as unknown as { dispose?: () => void }).dispose?.()
      this.session = null
    }
  }

  /**
   * Detect vehicles in a pre-letterboxed inW×inH RGBA frame (640×640 unless the
   * model is dynamic and native input is on).
   * padX/padY are the pixel offsets added during letterboxing, scale is the
   * uniform scale factor applied to the source image before padding.
   */
  async detect(
    rgba640: Uint8ClampedArray,
    padX: number,
    padY: number,
    scale: number,
    srcWidth: number,
    srcHeight: number,
    inW = 640,
    inH = 640,
  ): Promise<DetectionResult[]> {
    if (!this.session) throw new Error('Detector not initialized')

    const inputTensor = this.preprocess(rgba640, inW, inH)
    const inputName = this.session.inputNames[0]
    const results = await this.session.run({ [inputName]: inputTensor })
    const out = results['output0']

    return decodeYolo(out.data as Float32Array, out.dims, this.numClasses, this.classMap, padX, padY, scale, srcWidth, srcHeight)
  }

  // Convert inW×inH RGBA → CHW Float32 tensor, normalised to [0, 1]
  private preprocess(rgba: Uint8ClampedArray, inW: number, inH: number): ort.Tensor {
    const n = inW * inH
    const floatData = new Float32Array(3 * n)
    for (let i = 0; i < n; i++) {
      floatData[i]         = rgba[i * 4]     / 255  // R
      floatData[n + i]     = rgba[i * 4 + 1] / 255  // G
      floatData[2 * n + i] = rgba[i * 4 + 2] / 255  // B
    }
    return new ort.Tensor('float32', floatData, [1, 3, inH, inW])
  }
}

/**
 * YOLOv8 output [1, 4 + numClasses, anchors] (transposed): rows 0-3 are cx, cy,
 * w, h in model-input pixels, the rest class scores. The anchor count follows
 * the input size (8400 at 640x640), so it is read from the output dims.
 */
export function decodeYolo(
  output: Float32Array,
  dims: readonly number[],
  numClasses: number,
  classMap: Record<number, string>,
  padX: number,
  padY: number,
  scale: number,
  srcWidth: number,
  srcHeight: number,
): DetectionResult[] {
  const anchors = dims[2]
  const results: DetectionResult[] = []

  for (let i = 0; i < anchors; i++) {
    let maxScore = 0
    let maxClassIdx = -1
    for (let c = 0; c < numClasses; c++) {
      const score = output[(4 + c) * anchors + i]
      if (score > maxScore) { maxScore = score; maxClassIdx = c }
    }

    if (maxScore < CONF_THRESHOLD) continue
    if (!classMap[maxClassIdx]) continue   // keep only the wanted vehicle classes

    // Un-letterbox: subtract padding, divide by uniform scale
    const cx = (output[i] - padX) / scale
    const cy = (output[anchors + i] - padY) / scale
    const w  = output[2 * anchors + i] / scale
    const h  = output[3 * anchors + i] / scale

    results.push({
      x1: Math.max(0, Math.min(srcWidth,  cx - w / 2)),
      y1: Math.max(0, Math.min(srcHeight, cy - h / 2)),
      x2: Math.max(0, Math.min(srcWidth,  cx + w / 2)),
      y2: Math.max(0, Math.min(srcHeight, cy + h / 2)),
      confidence: maxScore,
      class: classMap[maxClassIdx],
    })
  }

  return nms(results, IOU_THRESHOLD)
}

export function nms(boxes: DetectionResult[], iouThreshold: number): DetectionResult[] {
  const sorted = [...boxes].sort((a, b) => b.confidence - a.confidence)
  const kept: DetectionResult[] = []
  for (const box of sorted) {
    if (kept.some((k) => iou(box, k) > iouThreshold || containedIn(box, k) > CONTAIN_THRESHOLD)) continue
    kept.push(box)
  }
  return kept
}

/** Fraction of `a`'s area that lies inside `b`. */
function containedIn(a: DetectionResult, b: DetectionResult): number {
  const inter = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const aArea = (a.x2 - a.x1) * (a.y2 - a.y1)
  return aArea > 0 ? inter / aArea : 0
}

function iou(a: DetectionResult, b: DetectionResult): number {
  const ix1 = Math.max(a.x1, b.x1)
  const iy1 = Math.max(a.y1, b.y1)
  const ix2 = Math.min(a.x2, b.x2)
  const iy2 = Math.min(a.y2, b.y2)
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1)
  const aArea = (a.x2 - a.x1) * (a.y2 - a.y1)
  const bArea = (b.x2 - b.x1) * (b.y2 - b.y1)
  return inter / (aArea + bArea - inter)
}
