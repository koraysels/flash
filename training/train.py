"""Fine-tune yolov8m on the auto-labelled Flash dataset and export it for the backend.

Starts from COCO yolov8m (what runs live), trains on our cameras at their own
resolution, then exports a dynamic-input ONNX (FLASH_MODEL=yolov8m_flash,
classes 0=car 1=truck) next to the live models.

    python train.py --data /data/dataset/data.yaml --models /models
"""
import argparse
import os
import shutil
import time
from pathlib import Path

import ultralytics.data.build as _build
from ultralytics import YOLO

# WSL caps pinned host memory, so cuMemHostAlloc fails with "out of memory"
# in the dataloaders (train and val). Off unless PIN_MEMORY=1 (fine on a
# normal Linux GPU host such as the KdG nodes).
_build.PIN_MEMORY = os.environ.get("PIN_MEMORY", "0") == "1"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--models", required=True, help="backend models volume")
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--imgsz", type=int, default=736)   # 704x576 / 720x576 frames, 32 grid
    ap.add_argument("--pause", type=float, default=0.0,
                    help="seconds to idle after each batch; the GPU is shared with live detection")
    ap.add_argument("--name", default="yolov8m_flash", help="run name and exported model name")
    ap.add_argument("--workers", type=int, default=2, help="dataloader workers")
    ap.add_argument("--project", default="/data/runs", help="parent dir of the run dir")
    args = ap.parse_args()

    model = YOLO("yolov8m.pt")
    if args.pause:
        model.add_callback("on_train_batch_end", lambda _trainer: time.sleep(args.pause))
    model.train(data=args.data, epochs=args.epochs, imgsz=args.imgsz, batch=args.batch, device=0,
                workers=args.workers, patience=15, project=args.project, name=args.name, exist_ok=True,
                hsv_v=0.5, fliplr=0.5, mosaic=1.0, close_mosaic=10)
    best = Path(args.project) / args.name / "weights" / "best.pt"
    metrics = YOLO(best).val(data=args.data, imgsz=args.imgsz, device=0)
    print("val mAP50", metrics.box.map50, "mAP50-95", metrics.box.map, flush=True)
    onnx = YOLO(best).export(format="onnx", dynamic=True, simplify=True, opset=17, imgsz=640)
    # New file name only; never overwrite a model the backend may be using.
    target = Path(args.models) / f"{args.name}.onnx"
    if target.exists():
        target = Path(args.models) / f"{args.name}_{best.stat().st_mtime:.0f}.onnx"
    shutil.copy(onnx, target)
    print("exported", target, flush=True)


if __name__ == "__main__":
    main()
