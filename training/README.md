# Fine-tuning the Flash detector

Goal: a detector that knows these four cameras by day and by night (infrared).

1. **Collect**: Komodo stack `flash-collect` saves one frame per camera every
   ~20 s to volume `flash_train_data` at `/data/frames/<camera>/<YYYYMMDD>/`.
2. **Label**: `label.py`, a teacher ensemble (RF-DETR Large, YOLO11x with
   TTA, OWLv2 large) fused with Weighted Box Fusion; see below. Newest 15% per
   camera = validation. Older frames from `flash-camera-annotatie/frames` go
   in via `--extra`.
3. **Train**: `train.py`, a COCO YOLO (v2: YOLO11l and YOLO11x) at imgsz 736,
   exports a dynamic-input ONNX for the backend.
4. **Switch**: `FLASH_MODEL=<model>` only after a live A/B shows more
   confirmed tracks and trap measurements than `yolov8m_native`.

Labels are machine-made, so they are noisy: they teach the model these
cameras' angles and the night picture, but a human-checked validation set in
Label Studio would make the numbers trustworthy.

## Running on the KdG Komodo (v2: teacher ensemble, two students)

`kdg/compose.yaml` is a one-shot job on both GPUs of a KdG node: copy frames
from S3, label them with the teacher ensemble, set the human-checked frames
aside, train two students side by side (one per GPU), evaluate, upload. The
image is built from this branch on GitHub (`kdg/Dockerfile`, script
`kdg/run.sh`).

### Teacher (label.py)

Labels only have to be as good as possible, speed does not matter. Per frame:

- RF-DETR Large (`rfdetr`, Apache-2.0, 56.5 COCO AP).
- YOLO11x at 1.5x the frame size with test-time augmentation.
- OWLv2 large, "a car" / "a truck" (the only one that sees much on infrared).

Boxes are fused with Weighted Box Fusion (`ensemble-boxes`), class-agnostic,
weights per light mode; the class is the score-weighted vote of the source
boxes, so a van one model calls car and another truck stays one box. Classes:
COCO car -> car; bus, truck -> truck; motorcycles and bicycles are dropped.
The old filters stay: per-class floors, max box area (25% of the frame in
colour, 3% on infrared), aspect 0.25-4, a box that swallows 2+ others goes.

Light mode: `ir` when the frame is colourless (kleine-bareel at night),
`dark` when it is colour but mean brightness V < 110 (antwerpen-noord, leonard
and zelzate under street lights sit at V 80-104, daylight at 117+), else `day`.
The suggested `V < 60` would not have caught any of their night frames.

License: RF-DETR XL and 2XL (`rfdetr_plus`) are under the Roboflow Platform
Model License 1.0, which requires a Roboflow platform plan. They are not used.
With such a plan, `TEACHER_RFDETR=xlarge` or `2xlarge` switches the teacher.
The teacher is only used to make labels for internal training.

### Students (train.py)

`STUDENTS` lists `name=base=batch`, trained in parallel, one per GPU:
`flitser_11l_v2` (YOLO11l, batch 32) and `flitser_11x_v2` (YOLO11x, batch 20),
imgsz 736, 80 epochs, patience 20, cosine LR. Each exports a dynamic-input
ONNX (opset 17, output `(1, 6, N)`, like YOLOv8 with 2 classes), so the
backend's `decodeYolo` reads it unchanged.

### Eval (eval.py)

Compares COCO yolov8m (car+truck only, like `yolov8m_native`), v1
(`runs/yolov8m_flash`) and the students on: the v2 val split (teacher
labels), the 30 human-counted holdout frames (`truth.json`, conf 0.45, day vs
night) and ONNX Runtime CUDA ms/frame at 736x576 on the L40.

### Stack

Environment of stack `flitser-train`:

```
S3_ENDPOINT=[[OCDI_S3_INTERNAL_ENDPOINT]]
S3_ACCESS_KEY=[[KDG_S3_ACCESS_KEY]]
S3_SECRET_KEY=[[KDG_S3_SECRET_KEY]]
S3_BUCKET=flitser
S3_PREFIX=flash
STAGES=sync label holdout labels_up train eval upload
```

Stages (`STAGES`, space separated, rerun any subset):

- `sync`: `rclone copy` of `flash/frames`, `flash/extra` and the v1 weights.
- `label`: `label.py`, one shard per GPU, into `/data/dataset_v2`. Labelled
  frames are skipped on a rerun.
- `holdout`: moves the 30 frames in `truth.json` (stem -> number of vehicles a
  human counted) out of train/val into `/data/holdout_v2`.
- `refuse`: redo only the fusion from the raw per-model detections stored by
  `label` (after changing weights or thresholds in `label.py`), no GPU.
- `labels_up`: 400 random labelled frames and the holdout to
  `flash/runs/teacher_v2/` for review, with `raw_v2.tgz` (all raw detections).
- `train`: both students in parallel. A restarted container resumes from
  `last.pt`.
- `eval`: `eval.py`, report in `/data/eval_v2`.
- `upload`: `flash/runs/<student>/` (weights/best.pt, `<student>.onnx`,
  results.csv, plots, val) and `flash/runs/eval_v2/` (report.md,
  report.json, the timed ONNX files).

Overridable: `STUDENTS`, `EPOCHS`, `PATIENCE`, `IMGSZ`, `WORKERS`, `GPUS`,
`TEACHER_RFDETR`, `S3_REGION` (default `garage`).
