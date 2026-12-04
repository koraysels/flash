import { join } from 'path'
import { existsSync, mkdirSync, writeFileSync } from 'fs'

// Selectable detection models. Switch with the FLASH_MODEL env var; default is the
// custom UA-DETRAC traffic_detector. Each profile lists ONLY the classes we want to
// track (truck / van / car) — other detections (bus, motorcycle, person, …) are
// dropped by index, so a generic COCO model still only yields the vehicle types we
// care about. COCO has no separate "van" class, so on yolov8* vans surface as
// car/truck; the custom model keeps a real "van" class.
export type ModelProfile = {
  name: string
  file: string
  numClasses: number
  classMap: Record<number, string>
  url: string
  /** Exported with a dynamic input size: can run at the camera's own resolution. */
  dynamic?: boolean
}

const REGISTRY: Record<string, ModelProfile> = {
  traffic_detector: {
    name: 'traffic_detector',
    file: 'traffic_detector.onnx',
    numClasses: 4,
    classMap: { 0: 'truck', 1: 'car', 2: 'truck', 3: 'van' },
    url: 'https://github.com/koraysels/flash/releases/download/v0.1.0-models/traffic_detector.onnx',
  },
  yolov8s: {
    name: 'yolov8s',
    file: 'yolov8s.onnx',
    numClasses: 80,
    classMap: { 2: 'car', 7: 'truck' }, // COCO: car=2, truck=7 (bus/motorcycle excluded on purpose)
    url: 'https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8s.onnx',
  },
  yolov8s_native: {
    name: 'yolov8s_native',
    file: 'yolov8s_native.onnx',
    numClasses: 80,
    classMap: { 2: 'car', 7: 'truck' },
    url: 'https://github.com/koraysels/flash/releases/download/v0.2.0-models/yolov8s_native.onnx',
    dynamic: true,
  },
  // Bigger model, dynamic input: on a fogged Kleine Bareel frame it found 24
  // cars (15 confident) where yolov8s_native found 14 (6); same by day.
  yolov8m_native: {
    name: 'yolov8m_native',
    file: 'yolov8m_native.onnx',
    numClasses: 80,
    classMap: { 2: 'car', 7: 'truck' },
    url: 'https://github.com/koraysels/flash/releases/download/v0.2.0-models/yolov8m_native.onnx',
    dynamic: true,
  },
  // yolov8m fine-tuned on our own cameras, day and infrared night
  // (training/). Lives only in the models volume: train.py writes it there.
  yolov8m_flash: {
    name: 'yolov8m_flash',
    file: 'yolov8m_flash.onnx',
    numClasses: 2,
    classMap: { 0: 'car', 1: 'truck' },
    url: '',
    dynamic: true,
  },
  // YOLO11l trained in round 3 (training/kdg) on teacher-v3 labels. On the
  // 30 hand-counted holdout frames at conf 0.55 it found 289/295 vehicles at
  // night where yolov8m_flash found 262. Same (1, 6, N) output layout.
  flitser_11l_v3c: {
    name: 'flitser_11l_v3c',
    file: 'flitser_11l_v3c.onnx',
    numClasses: 2,
    classMap: { 0: 'car', 1: 'truck' },
    url: 'https://github.com/koraysels/flash/releases/download/v0.3.0-models/flitser_11l_v3c.onnx',
    dynamic: true,
  },
  yolov8m: {
    name: 'yolov8m',
    file: 'yolov8m.onnx',
    numClasses: 80,
    classMap: { 2: 'car', 7: 'truck' },
    url: 'https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8m.onnx',
  },
}

export function activeModel(): ModelProfile {
  const key = process.env.FLASH_MODEL || 'traffic_detector'
  return REGISTRY[key] ?? REGISTRY.traffic_detector
}

/** Model for one camera. FLASH_MODEL_CAMERAS="<cameraId>=<model>,..." overrides
 *  FLASH_MODEL per camera, so a new model can run next to the old one (A/B). */
export function modelFor(cameraId: string, env: NodeJS.ProcessEnv = process.env): ModelProfile {
  for (const pair of (env.FLASH_MODEL_CAMERAS ?? '').split(',')) {
    const [id, key] = pair.split('=').map((s) => s.trim())
    if (id === cameraId && key && REGISTRY[key]) return REGISTRY[key]
  }
  return REGISTRY[env.FLASH_MODEL || 'traffic_detector'] ?? REGISTRY.traffic_detector
}

/** Every model the env asks for: FLASH_MODEL plus the per-camera overrides. */
export function wantedModels(env: NodeJS.ProcessEnv = process.env): ModelProfile[] {
  const keys = new Set([env.FLASH_MODEL || 'traffic_detector'])
  for (const pair of (env.FLASH_MODEL_CAMERAS ?? '').split(',')) {
    const key = pair.split('=')[1]?.trim()
    if (key && REGISTRY[key]) keys.add(key)
  }
  return [...keys].map((k) => REGISTRY[k] ?? REGISTRY.traffic_detector)
}

/** Download any wanted model missing from models/ (the Dockerfile only fetches
 *  FLASH_MODEL). A failed download is logged; that camera's worker then fails
 *  to load and the others keep running. */
export async function ensureModels(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  for (const p of wantedModels(env)) {
    const path = modelPath(p)
    if (existsSync(path) || !p.url) continue
    try {
      const res = await fetch(p.url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      mkdirSync(join(process.cwd(), 'models'), { recursive: true })
      writeFileSync(path, Buffer.from(await res.arrayBuffer()))
      console.log(`[model] downloaded ${p.file}`)
    } catch (err) {
      console.error(`[model] could not download ${p.file}:`, err)
    }
  }
}

export function modelPath(p: ModelProfile = activeModel()): string {
  return join(process.cwd(), 'models', p.file)
}
