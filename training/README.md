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
