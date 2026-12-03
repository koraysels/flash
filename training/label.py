"""Auto-label collected camera frames for fine-tuning the Flash detector.

Day: YOLO11x and RT-DETR-x (both at 1.5x input) find most cars; their boxes
are merged. Night (infrared, grey): COCO models find almost nothing, so OWLv2
large ("a car", "a truck") supplies the boxes.
Both run on every frame and are merged; OWLv2 junk (boxes around whole queues,
columns of lights) is filtered by size, shape and containment.

Output: YOLO dataset at OUT (images/{train,val}, labels/{train,val}, data.yaml),
classes 0=car 1=truck. Validation = the newest 15% of each camera's frames, so
it is never a near-duplicate of a training frame.

    python label.py --frames /data/frames --extra /data/extra --out /data/dataset
"""
import argparse
import os
import shutil
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from transformers import Owlv2ForObjectDetection, Owlv2Processor
from ultralytics import RTDETR, YOLO

COCO_TO_OURS = {2: 0, 5: 1, 7: 1}          # car -> car, bus/truck -> truck
YOLO_CONF = 0.40
# OWLv2 thresholds: by day it only fills gaps YOLO left, so it must be sure; at
# night it is the only labeler. Its "truck" fires on signs and gantries, so it
# needs more confidence than "car".
OWL_DAY = {0: 0.30, 1: 0.45}
OWL_NIGHT = {0: 0.12, 1: 0.30}
# Largest box, as a share of the frame (day, night). By day a truck close to the
# camera is big, so only the night cap (where OWLv2 draws group boxes) is tight;
# 8% by day dropped tankers and trucks in the human review (2026-12-02).
MAX_AREA = {False: 0.25, True: 0.03}
NMS_IOU = 0.5


def iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter + 1e-9)


def contains(outer, inner):
    """True when most (60%+) of inner lies inside outer."""
    ix = max(0.0, min(outer[2], inner[2]) - max(outer[0], inner[0]))
    iy = max(0.0, min(outer[3], inner[3]) - max(outer[1], inner[1]))
    return ix * iy >= 0.6 * (inner[2] - inner[0]) * (inner[3] - inner[1])


def is_night(img):
    a = np.asarray(img.convert("HSV"))
    return a[..., 1].mean() < 12            # infrared frames are colourless


def plausible(box, w, h, night):
    bw, bh = box[2] - box[0], box[3] - box[1]
    if bw < 6 or bh < 6:
        return False
    if bw * bh > MAX_AREA[night] * w * h:
        return False
    return 0.25 <= bw / bh <= 4.0


def nms(boxes):
    """boxes: (x1,y1,x2,y2,score,cls,source); YOLO wins ties against OWLv2."""
    boxes = sorted(boxes, key=lambda b: (b[6] == "yolo", b[4]), reverse=True)
    kept = []
    for b in boxes:
        if all(iou(b, k) < NMS_IOU for k in kept):
            kept.append(b)
    # Drop any box that swallows 2+ others (a queue or a pair, not a vehicle).
    def area(b):
        return (b[2] - b[0]) * (b[3] - b[1])
    return [b for b in kept if sum(contains(b, o) for o in kept if o is not b and area(o) < area(b)) < 2]


class Labeler:
    def __init__(self, device):
        self.device = device
        self.day_models = [YOLO("yolo11x.pt"), RTDETR("rtdetr-x.pt")]
        owl = os.environ.get("OWL_MODEL", "google/owlv2-large-patch14-ensemble")
        self.proc = Owlv2Processor.from_pretrained(owl)
        self.owl = Owlv2ForObjectDetection.from_pretrained(owl).to(device).eval()

    def label(self, img):
        w, h = img.size
        boxes = []
        night = is_night(img)
        if not night:
            for model in self.day_models:
                r = model.predict(img, imgsz=int(max(w, h) * 1.5) // 32 * 32, conf=YOLO_CONF,
                                  classes=list(COCO_TO_OURS), device=self.device, verbose=False)[0]
                for (x1, y1, x2, y2), s, c in zip(r.boxes.xyxy.tolist(), r.boxes.conf.tolist(), r.boxes.cls.tolist()):
                    boxes.append((x1, y1, x2, y2, s, COCO_TO_OURS[int(c)], "yolo"))
        inp = self.proc(text=[["a car", "a truck"]], images=img, return_tensors="pt").to(self.device)
        with torch.no_grad():
            out = self.owl(**inp)
        side = max(w, h)                    # OWLv2 pads to a square
        res = self.proc.post_process_grounded_object_detection(
            outputs=out, threshold=min(OWL_NIGHT.values()), target_sizes=torch.tensor([[side, side]]))[0]
        floor = OWL_NIGHT if night else OWL_DAY
        for (x1, y1, x2, y2), s, c in zip(res["boxes"].tolist(), res["scores"].tolist(), res["labels"].tolist()):
            if s >= floor[int(c)]:
                boxes.append((max(0, x1), max(0, y1), min(w, x2), min(h, y2), s, int(c), "owl"))
        boxes = [b for b in boxes if plausible(b, w, h, night)]
        return nms(boxes), night


def frames_by_camera(root):
    cams = {}
    for p in sorted(Path(root).rglob("*.jpg")):
        cam = p.relative_to(root).parts[0]
        cams.setdefault(cam, []).append(p)
    return cams


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", required=True)
    ap.add_argument("--extra", default=None, help="older frame folders, same treatment")
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0, help="per camera, 0 = all")
    ap.add_argument("--every", type=int, default=1, help="keep every Nth frame")
    ap.add_argument("--pause", type=float, default=0.0,
                    help="seconds to idle after each frame; the GPU is shared with live detection")
    args = ap.parse_args()

    device = "cuda" if torch.cuda.is_available() else "cpu"
    lab = Labeler(device)
    out = Path(args.out)
    for split in ("train", "val"):
        (out / "images" / split).mkdir(parents=True, exist_ok=True)
        (out / "labels" / split).mkdir(parents=True, exist_ok=True)

    cams = frames_by_camera(args.frames)
    if args.extra:
        for cam, files in frames_by_camera(args.extra).items():
            cams.setdefault(f"extra-{cam}", []).extend(files)

    stats = {"frames": 0, "boxes": 0, "night": 0}
    for cam, files in cams.items():
        files = files[:: args.every]
        if args.limit:
            files = files[: args.limit]
        n_val = max(1, int(len(files) * 0.15))
        for i, path in enumerate(files):
            split = "val" if i >= len(files) - n_val else "train"
            stem = f"{cam}_{path.parent.name}_{path.stem}"
            if (out / "labels" / split / f"{stem}.txt").exists():
                continue                    # labelled in an earlier run
            img = Image.open(path).convert("RGB")
            boxes, night = lab.label(img)
            w, h = img.size
            shutil.copy(path, out / "images" / split / f"{stem}.jpg")
            with open(out / "labels" / split / f"{stem}.txt", "w") as f:
                for x1, y1, x2, y2, _s, c, _src in boxes:
                    f.write(f"{c} {(x1 + x2) / 2 / w:.6f} {(y1 + y2) / 2 / h:.6f} {(x2 - x1) / w:.6f} {(y2 - y1) / h:.6f}\n")
            stats["frames"] += 1
            stats["boxes"] += len(boxes)
            stats["night"] += night
            if args.pause:
                time.sleep(args.pause)
            if stats["frames"] % 200 == 0:
                print(stats, flush=True)

    (out / "data.yaml").write_text(f"path: {out}\ntrain: images/train\nval: images/val\nnames:\n  0: car\n  1: truck\n")
    print("done", stats, flush=True)


if __name__ == "__main__":
    main()
