# Fine-tuning the Flash detector

Goal: a yolov8m that knows these four cameras by day and by night (infrared).

1. **Collect** — Komodo stack `flash-collect` saves one frame per camera every
   ~20 s to volume `flash_train_data` at `/data/frames/<camera>/<YYYYMMDD>/`.
2. **Label** — `label.py`: YOLO11x at 1.5x by day; OWLv2 at night (COCO models
   find ~0 cars on the IR picture, OWLv2 finds most headlight pairs). OWLv2
   junk is filtered by score per class, box size (8% day / 3% night of the
   frame), aspect and containment. Newest 15% per camera = validation.
   Older frames from `flash-camera-annotatie/frames` go in via `--extra`.
3. **Train** — `train.py`: yolov8m from COCO, imgsz 736, 60 epochs, exports
   `yolov8m_flash.onnx` (dynamic input) into the backend models volume.
4. **Switch** — `FLASH_MODEL=yolov8m_flash` only after a live A/B shows more
   confirmed tracks and trap measurements than `yolov8m_native`.

Labels are machine-made, so they are noisy: they teach the model these
cameras' angles and the night picture, but a human-checked validation set in
Label Studio would make the numbers trustworthy.

## Running on the KdG Komodo

`kdg/compose.yaml` is a one-shot GPU job: copy frames from S3, label, set the
human-checked frames aside, train, upload the results. Image is built from
this branch on GitHub (`kdg/Dockerfile`, script `kdg/run.sh`).

1. In KdG Komodo, create the variables `KDG_S3_ACCESS_KEY` and
   `KDG_S3_SECRET_KEY` (mark them secret). `OCDI_S3_INTERNAL_ENDPOINT`
   already exists.
2. New stack `flitser-train` on a GPU node, paste `kdg/compose.yaml` as the
   compose file and this as the environment:

   ```
   S3_ENDPOINT=[[OCDI_S3_INTERNAL_ENDPOINT]]
   S3_ACCESS_KEY=[[KDG_S3_ACCESS_KEY]]
   S3_SECRET_KEY=[[KDG_S3_SECRET_KEY]]
   S3_BUCKET=flitser
   S3_PREFIX=flash
   RUN_NAME=flitser_8m_v2
   STAGES=sync label holdout train upload
   ```

3. Deploy and follow the log. The container exits when it is done.

Stages (`STAGES`, space separated, rerun any subset):

- `sync`: `rclone copy` of `flash/frames` and `flash/extra` to the volume.
  Only new files are fetched, so a rerun picks up whatever was uploaded since.
- `label`: `label.py`; frames that already have a label are skipped.
- `holdout`: moves the 30 frames in `truth.json` (stem -> number of vehicles a human counted)
  out of train/val into `/data/holdout`, so they stay a clean test.
- `train`: `train.py --name $RUN_NAME --epochs 60 --batch 16 --imgsz 736`,
  pinned memory on (this is not WSL).
- `upload`: to `s3://flitser/flash/runs/$RUN_NAME/`.

Results in `flash/runs/flitser_8m_v2/`:

- `weights/best.pt`, `flitser_8m_v2.onnx` (drop into the backend models
  volume, `FLASH_MODEL=flitser_8m_v2`)
- `results.csv` (per epoch losses and val mAP50 / mAP50-95), plots, `args.yaml`
- `labels_sample/`: 200 random val frames with their machine labels
- `holdout/`: the 30 truth frames, `truth.json` and the machine labels for
  them, to compare against the human counts

Variables you can override in the environment: `EPOCHS`, `BATCH`, `IMGSZ`,
`WORKERS`, `S3_REGION` (default `garage`). Adding frames and relabelling keeps
the old train/val split for frames labelled earlier.

Known issue: antwerpen-noord stays in colour at night, so `is_night` (mean
saturation < 12) calls its night frames day and OWLv2 runs with the stricter
day thresholds. Likely fix: also call a frame night when it is dark, e.g.
`a[..., 1].mean() < 12 or a[..., 2].mean() < 60`, with the brightness
threshold checked against a few antwerpen-noord evening frames first.
