import { join } from 'path'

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

export function modelPath(p: ModelProfile = activeModel()): string {
  return join(process.cwd(), 'models', p.file)
}
