"""Fine-tune a COCO YOLO model on the auto-labelled Flash dataset (student) and
export it for the backend.

Trains on our cameras at their own resolution, then exports a dynamic-input ONNX
(opset 17, output (1, 4+nc, N) like YOLOv8, classes 0=car 1=truck) as
<models>/<name>.onnx.

    python train.py --data /data/dataset/data.yaml --models /models --base yolo11l.pt --name flitser_11l_v2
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
    ap.add_argument("--models", required=True, help="where the exported onnx goes")
    ap.add_argument("--base", default="yolov8m.pt", help="COCO checkpoint to start from")
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--patience", type=int, default=20)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--imgsz", type=int, default=736)   # 704x576 / 720x576 frames, 32 grid
    ap.add_argument("--device", default="0")
    ap.add_argument("--pause", type=float, default=0.0,
                    help="seconds to idle after each batch; the GPU is shared with live detection")
    ap.add_argument("--name", default="yolov8m_flash", help="run name and exported model name")
    ap.add_argument("--workers", type=int, default=2, help="dataloader workers")
    ap.add_argument("--project", default="/data/runs", help="parent dir of the run dir")
    args = ap.parse_args()

    model = YOLO(args.base)
    if args.pause:
        model.add_callback("on_train_batch_end", lambda _trainer: time.sleep(args.pause))
    run = Path(args.project) / args.name
    done = run / "trained.ok"
    if done.exists():
        pass
    elif (run / "weights" / "last.pt").exists():
        # A container restart mid-run picks up where it stopped.
        YOLO(run / "weights" / "last.pt").train(resume=True)
    else:
        model.train(data=args.data, epochs=args.epochs, imgsz=args.imgsz, batch=args.batch, device=args.device,
                    workers=args.workers, patience=args.patience, project=args.project, name=args.name,
                    exist_ok=True, cos_lr=True, hsv_v=0.5, fliplr=0.5, mosaic=1.0, close_mosaic=10)
    done.touch()
    best = run / "weights" / "best.pt"
    metrics = YOLO(best).val(data=args.data, imgsz=args.imgsz, device=args.device, project=args.project,
                             name=f"{args.name}_val", exist_ok=True)
    print("val mAP50", metrics.box.map50, "mAP50-95", metrics.box.map, flush=True)
    onnx = YOLO(best).export(format="onnx", dynamic=True, simplify=True, opset=17, imgsz=args.imgsz)
    target = Path(args.models) / f"{args.name}.onnx"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(onnx, target)
    print("exported", target, flush=True)


if __name__ == "__main__":
    main()
