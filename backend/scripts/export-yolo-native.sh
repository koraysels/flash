#!/usr/bin/env bash
# Export yolov8s as ONNX with a dynamic input size, so YOLO can run at the
# camera's own resolution (FLASH_YOLO_NATIVE=1). Output: yolov8s_native.onnx in
# the current directory. Publish it as a release asset (v0.2.0-models).
set -euo pipefail
OUT_DIR="${1:-.}"
MODEL="${2:-yolov8s}"   # yolov8s or yolov8m
WORK="$(mktemp -d)"
cd "$WORK"
uvx --from 'ultralytics==8.3.*' --with onnx --with onnxslim --with 'onnxruntime' \
  yolo export model=$MODEL.pt format=onnx dynamic=True simplify=True opset=17 imgsz=640
uvx --with onnx python -I -c "
import onnx; m = onnx.load('$MODEL.onnx')
for t in list(m.graph.input) + list(m.graph.output):
    print(t.name, [d.dim_value or d.dim_param for d in t.type.tensor_type.shape.dim])
"
mv "$MODEL.onnx" "$OLDPWD/$OUT_DIR/${MODEL}_native.onnx"
