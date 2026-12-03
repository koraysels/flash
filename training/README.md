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
with weights per light mode. A fused box stays when its weighted mean score
passes the mode's floor or one model alone is sure (RF-DETR 0.40, OWLv2 0.30,
YOLO11x 0.75: YOLO11x alone kept firing on a gantry foot in antwerpen-noord).
Each model casts one class vote per box, for its best class, so a van one
model calls car and another truck stays one box. Classes: COCO car -> car;
bus, truck -> truck; motorcycles and bicycles are dropped. Vans mostly come out
as car, white delivery vans and pickups often as truck.

Filters: max box area (25% of the frame in colour, 3% on infrared), aspect
0.25-4, a box that swallows 2+ others goes, overlapping duplicates go (IoU >
0.45; in the dark colour mode also a box mostly inside a better one, which is
what headlight glare produces), and per camera the boxes that sit at the same
spot in many frames (signs, lamps: an exact 8 px cell in 8% of the frames, or
an OWLv2-only box near it in 10%). The static pass needs all frames of a
camera, so it runs in the `refuse` stage after `label`.

Tuned against the 30 human-counted frames (teacher found/true: day 138/140,
dark 70/67, infrared 208/228) and checked by eye on contact sheets of every
camera by day and night. Because the teacher was tuned on them, the holdout
favours the teacher a little; the students never see those frames.

Light mode: `ir` when the frame is colourless (kleine-bareel at night),
`dark` when it is colour but mean brightness V < 110 (antwerpen-noord, leonard
and zelzate under street lights sit at V 80-104, daylight at 117+), else `day`.
The suggested `V < 60` would not have caught any of their night frames.

License: RF-DETR XL and 2XL (`rfdetr_plus`) are under the Roboflow Platform
Model License 1.0, which requires a Roboflow platform plan. They are not used.
With such a plan, `TEACHER_RFDETR=xlarge` or `2xlarge` switches the teacher.
The teacher is only used to make labels for internal training.

### Teacher v3

v1 (`runs/yolov8m_flash/weights/best.pt`, our first fine-tuned yolov8m) is a
fifth ensemble member: WBF weight 2 in `dark` (where it is strongest), 1 by
day and on infrared, alone it counts from 0.50. The `add_v1` stage runs only v1
and adds its boxes to the stored raw detections; `refuse` then relabels.
v1's dark weight was picked from 1/2/3 on the holdout (1 and 2 gave the same
counts); nothing else was tuned on it. v1-only boxes were checked by eye on
non-holdout frames: mostly real headlight pairs on infrared, plus lamps and a
sign that the static filter removes.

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
STAGES=sync label holdout refuse labels_up train eval upload
```

Stages (`STAGES`, space separated, rerun any subset):

- `sync`: `rclone copy` of `flash/frames`, `flash/extra` and the v1 weights.
- `label`: `label.py`, one shard per GPU, into `/data/dataset_v2`. Labelled
  frames are skipped on a rerun.
- `add_v1`: teacher v3, adds v1's boxes to the raw detections (GPU, one shard
  per GPU).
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

Overridable: `STUDENTS` (base may be an earlier best.pt), `EVAL_MODELS`,
`TEACHER_NAME`, `EVAL_NAME`, `EPOCHS`, `PATIENCE`, `IMGSZ`, `WORKERS`, `GPUS`,
`TEACHER_RFDETR`, `S3_REGION` (default `garage`).
