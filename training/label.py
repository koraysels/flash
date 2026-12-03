"""Auto-label collected camera frames for fine-tuning the Flash detector (teacher).

Three detectors run on every frame and their boxes are fused with Weighted Box
Fusion (ensemble-boxes):

- RF-DETR Large (Apache-2.0, 56.5 COCO AP). XL and 2XL are better but sit in
  rfdetr_plus under the Roboflow Platform Model License, which needs a paid
  Roboflow plan, so they are only used when TEACHER_RFDETR=2xlarge is set by
  someone who has that plan.
- YOLO11x at 1.5x the frame size with test-time augmentation.
- OWLv2 large ("a car", "a truck"). COCO models find almost nothing on the grey
  infrared picture of kleine-bareel at night, OWLv2 finds most headlight pairs.

Classes: 0=car, 1=truck. COCO car -> car; bus and truck -> truck. Motorcycles
and bicycles are left out (too few on these motorways to learn, and they would
teach the student car-shaped boxes on a rider). Vans have no COCO class; they
keep whatever the models vote (mostly car), the class of a fused box is the
score-weighted vote of the boxes that went into it.

Light mode per frame: "ir" (colourless infrared), "dark" (colour but dark,
antwerpen-noord, leonard and zelzate under street lights) and "day". Mean
brightness separates dark from day: night frames of the three colour cameras
are at V 80-104, daylight at 117+ (checked on 2026-12-02/03 frames).

Output: YOLO dataset at OUT (images/{train,val}, labels/{train,val}, data.yaml).
Validation = the newest 15% of each camera's frames, so it is never a
near-duplicate of a training frame.

    python label.py --frames /data/frames --extra /data/extra --out /data/dataset
    python label.py ... --shard 0/2      # one process per GPU
"""
import argparse
import json
import os
import shutil
import time
from pathlib import Path

import numpy as np
import torch
from ensemble_boxes import weighted_boxes_fusion
from PIL import Image
from transformers import Owlv2ForObjectDetection, Owlv2Processor
from ultralytics import YOLO

# COCO class names -> ours. Index ids differ between ultralytics (0-based) and
# RF-DETR (COCO category ids), so the map goes through names.
NAME_TO_OURS = {"car": 0, "bus": 1, "truck": 1}

# Lowest score each model contributes to the fusion; the fused score decides.
FLOOR = {"rfdetr": 0.20, "yolo": 0.20, "owl": 0.10, "v1": 0.20}
# Model weights per light mode. RF-DETR is the strongest COCO model, OWLv2 the
# only one that sees anything on infrared. "v1" is our first fine-tuned
# yolov8m_flash (runs/yolov8m_flash): it knows these cameras and is strongest
# on the lit colour cameras at night, so it weighs most in "dark".
WEIGHTS = {
    "day":  {"rfdetr": 3.0, "yolo": 2.0, "owl": 1.0, "v1": 1.0},
    "dark": {"rfdetr": 3.0, "yolo": 2.0, "owl": 1.0, "v1": 2.0},
    "ir":   {"rfdetr": 1.0, "yolo": 1.0, "owl": 3.0, "v1": 1.0},
}
# A fused box is kept when its weighted mean score (absent model = 0) reaches
# KEEP, or when one model alone is this sure of it.
KEEP = {"day": 0.30, "dark": 0.25, "ir": 0.08}
SOLO = {"rfdetr": 0.40, "yolo": 0.75, "owl": 0.30, "v1": 0.50}
# OWLv2 "truck" fires on signs and gantries; it must be surer of a truck.
OWL_TRUCK_FLOOR = {"day": 0.40, "dark": 0.35, "ir": 0.25}
V1_IMGSZ = 736                          # what v1 was trained at
WBF_IOU = 0.55
DUP_IOU = 0.45
STATIC_SHARE = 0.1
STATIC_EXACT_SHARE = 0.08
# Largest box, as a share of the frame. A truck close to the camera is big by
# day; on infrared OWLv2 draws boxes around whole queues of lights.
MAX_AREA = {"day": 0.25, "dark": 0.25, "ir": 0.03}


def light_mode(img):
    a = np.asarray(img.convert("HSV"))
    if a[..., 1].mean() < 12:
        return "ir"                         # infrared frames are colourless
    if a[..., 2].mean() < 110:
        return "dark"
    return "day"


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


def plausible(box, w, h, mode):
    bw, bh = box[2] - box[0], box[3] - box[1]
    if bw < 6 or bh < 6:
        return False
    if bw * bh > MAX_AREA[mode] * w * h:
        return False
    return 0.25 <= bw / bh <= 4.0


def fuse(dets, w, h, mode):
    """dets: {model: [(x1,y1,x2,y2,score,cls)]} -> [(x1,y1,x2,y2,score,cls,models)].

    WBF runs class-agnostic (a van called car by one model and truck by another
    is one vehicle). Models often give one box both a car and a truck/bus score,
    so each model casts one vote, for its best class in the cluster.
    """
    wts = WEIGHTS[mode]
    models = [m for m in dets if dets[m] and m in wts]
    if not models:
        return []
    boxes = [[[b[0] / w, b[1] / h, b[2] / w, b[3] / h] for b in dets[m]] for m in models]
    scores = [[b[4] for b in dets[m]] for m in models]
    labels = [[0] * len(dets[m]) for m in models]
    fb, _fs, _fl = weighted_boxes_fusion(boxes, scores, labels, weights=[wts[m] for m in models],
                                         iou_thr=WBF_IOU, skip_box_thr=0.0, conf_type="avg")
    total = sum(wts.values())
    out = []
    for nb in fb:
        box = (nb[0] * w, nb[1] * h, nb[2] * w, nb[3] * h)
        best = {}                           # model -> (score, cls) of its best box here
        for m in models:
            for b in dets[m]:
                if iou(box, b) >= WBF_IOU and b[4] > best.get(m, (0.0, 0))[0]:
                    best[m] = (b[4], b[5])
        if not best:
            continue
        score = sum(wts[m] * s for m, (s, _c) in best.items()) / total
        solo = any(s >= SOLO[m] for m, (s, _c) in best.items())
        if score >= KEEP[mode] or solo:
            votes = [0.0, 0.0]
            for m, (s, c) in best.items():
                votes[c] += wts[m] * s
            out.append((*box, max(score, max(s for s, _c in best.values())), int(votes[1] > votes[0]),
                        sorted(best)))
    return out


def drop_groups(boxes):
    """Drop any box that swallows 2+ others (a queue or a pair, not a vehicle)."""
    def area(b):
        return (b[2] - b[0]) * (b[3] - b[1])
    return [b for b in boxes if sum(contains(b, o) for o in boxes if o is not b and area(o) < area(b)) < 2]


def drop_duplicates(boxes, mode):
    """One vehicle, two boxes: overlapping boxes that WBF did not merge (glare,
    a headlight pair next to the car). Keeps the higher score. At night a box
    mostly inside a better one goes too; by day that would hit queued cars."""
    kept = []
    for b in sorted(boxes, key=lambda b: b[4], reverse=True):
        if any(iou(b, k) > DUP_IOU or (mode == "dark" and (contains(k, b) or contains(b, k)) and iou(b, k) > 0.2)
               for k in kept):
            continue
        kept.append(b)
    return kept


class Labeler:
    def __init__(self, device):
        self.device = device
        size = os.environ.get("TEACHER_RFDETR", "large")
        if size == "large":
            from rfdetr import RFDETRLarge
            self.rfdetr = RFDETRLarge(device=device)
        else:
            # Platform Model License: only with a Roboflow plan that covers it.
            import rfdetr_plus
            cls = {"xlarge": rfdetr_plus.RFDETRXLarge, "2xlarge": rfdetr_plus.RFDETR2XLarge}[size]
            self.rfdetr = cls(device=device, accept_platform_model_license=True)
        try:
            self.rfdetr.optimize_for_inference()
        except Exception as e:              # optional speed-up, not needed for correctness
            print("rfdetr optimize_for_inference skipped:", e, flush=True)
        from rfdetr.assets.coco_classes import COCO_CLASSES
        self.rf_map = {cid: NAME_TO_OURS[n] for cid, n in COCO_CLASSES.items() if n in NAME_TO_OURS}
        self.yolo = YOLO(os.environ.get("TEACHER_YOLO", "yolo11x.pt"))
        self.yolo_map = {i: NAME_TO_OURS[n] for i, n in self.yolo.names.items() if n in NAME_TO_OURS}
        owl = os.environ.get("OWL_MODEL", "google/owlv2-large-patch14-ensemble")
        self.proc = Owlv2Processor.from_pretrained(owl)
        self.owl = Owlv2ForObjectDetection.from_pretrained(owl).to(device).eval()

    def run_rfdetr(self, img):
        d = self.rfdetr.predict(img, threshold=FLOOR["rfdetr"])
        return [(*xyxy, float(s), self.rf_map[int(c)]) for xyxy, s, c in
                zip(d.xyxy.tolist(), d.confidence.tolist(), d.class_id.tolist()) if int(c) in self.rf_map]

    def run_yolo(self, img):
        w, h = img.size
        r = self.yolo.predict(img, imgsz=int(max(w, h) * 1.5) // 32 * 32, conf=FLOOR["yolo"], augment=True,
                              classes=list(self.yolo_map), device=self.device, verbose=False)[0]
        return [(*xyxy, s, self.yolo_map[int(c)]) for xyxy, s, c in
                zip(r.boxes.xyxy.tolist(), r.boxes.conf.tolist(), r.boxes.cls.tolist())]

    def run_owl(self, img, mode):
        w, h = img.size
        inp = self.proc(text=[["a car", "a truck"]], images=img, return_tensors="pt").to(self.device)
        with torch.no_grad():
            out = self.owl(**inp)
        side = max(w, h)                    # OWLv2 pads to a square
        res = self.proc.post_process_grounded_object_detection(
            outputs=out, threshold=FLOOR["owl"], target_sizes=torch.tensor([[side, side]]))[0]
        labels = res.get("labels", res.get("text_labels"))
        boxes = []
        for (x1, y1, x2, y2), s, c in zip(res["boxes"].tolist(), res["scores"].tolist(), labels.tolist()):
            if int(c) == 1 and s < OWL_TRUCK_FLOOR[mode]:
                continue
            boxes.append((max(0.0, x1), max(0.0, y1), min(w, x2), min(h, y2), s, int(c)))
        return boxes

    def raw(self, img):
        mode = light_mode(img)
        return {"rfdetr": self.run_rfdetr(img), "yolo": self.run_yolo(img), "owl": self.run_owl(img, mode)}, mode



def fuse_frame(dets, mode, w, h):
    dets = {m: [tuple(b) for b in bs if plausible(b, w, h, mode)] for m, bs in dets.items()}
    boxes = [b for b in fuse(dets, w, h, mode) if plausible(b, w, h, mode)]
    return drop_duplicates(drop_groups(boxes), mode)


def static_cells(frames):
    """Grid cells (8 px, centre + size) of boxes that keep coming back at the
    same spot in one camera's frames: signs, lamps, gantries. Two tiers:
    OWLv2-only boxes in 10% of the frames (near cells counted together), and
    any box in exactly the same cell in 8% of the frames. Far queues of real
    traffic also come back, but they wander between cells and stay below that.
    Only for cameras with 1000+ frames; the small extra sets have parked
    vehicles that are real."""
    if len(frames) < 1000:
        return set()
    exact = {}
    for boxes in frames:
        for c in {cell(b) for b in boxes}:
            exact[c] = exact.get(c, 0) + 1
    static = {c for c, n in exact.items() if n >= STATIC_EXACT_SHARE * len(frames)}
    counts = {}
    for boxes in frames:
        seen = set()
        for b in boxes:
            if b[6] == ["owl"]:
                seen.add(cell(b))
        for c in seen:
            counts[c] = counts.get(c, 0) + 1
    limit = max(5, STATIC_SHARE * len(frames))
    near = {}
    for (x, y, bw, bh), n in counts.items():
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                k = (x + dx, y + dy, bw, bh)
                near[k] = near.get(k, 0) + n
    return static | {c for c, n in near.items() if n >= limit}


def cell(b):
    return (int((b[0] + b[2]) / 16), int((b[1] + b[3]) / 16), int((b[2] - b[0]) / 16), int((b[3] - b[1]) / 16))


def run_v1(model, img, device):
    r = model.predict(img, imgsz=V1_IMGSZ, conf=FLOOR["v1"], device=device, verbose=False)[0]
    return [(*xyxy, s, int(c)) for xyxy, s, c in
            zip(r.boxes.xyxy.tolist(), r.boxes.conf.tolist(), r.boxes.cls.tolist()) if int(c) in (0, 1)]


def add_v1(out, holdout, weights, shard, nshards):
    """Add v1's boxes to the stored raw detections; the other models are not rerun."""
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = YOLO(weights)
    n = 0
    for i, raw in enumerate(sorted((out / "raw").glob("*.json"))):
        if i % nshards != shard:
            continue
        r = json.loads(raw.read_text())
        if "v1" in r["dets"]:
            continue
        img_path = out / "images" / r["split"] / f"{raw.stem}.jpg"
        if not img_path.exists() and holdout:
            img_path = Path(holdout) / "images" / f"{raw.stem}.jpg"
        if not img_path.exists():
            continue
        r["dets"]["v1"] = run_v1(model, Image.open(img_path).convert("RGB"), device)
        raw.write_text(json.dumps(r))
        n += 1
    print(f"v1 added to {n} frames (shard {shard})", flush=True)


def frames_by_camera(root):
    cams = {}
    for p in sorted(Path(root).rglob("*.jpg")):
        cam = p.relative_to(root).parts[0]
        cams.setdefault(cam, []).append(p)
    return cams


def write_labels(path, boxes, w, h):
    with open(path, "w") as f:
        for x1, y1, x2, y2, _s, c, *_ in boxes:
            f.write(f"{c} {(x1 + x2) / 2 / w:.6f} {(y1 + y2) / 2 / h:.6f} {(x2 - x1) / w:.6f} {(y2 - y1) / h:.6f}\n")


def refuse(out, holdout=None):
    """Fuse again from the stored raw detections, then drop static OWLv2-only
    boxes per camera. Writes every label file that exists for a raw frame."""
    by_cam = {}
    for raw in sorted((out / "raw").glob("*.json")):
        r = json.loads(raw.read_text())
        w, h = r["size"]
        by_cam.setdefault(raw.stem.split("_")[0], []).append((raw.stem, r, fuse_frame(r["dets"], r["mode"], w, h)))
    n = dropped = 0
    for cam, frames in by_cam.items():
        static = static_cells([f[2] for f in frames])
        for stem, r, boxes in frames:
            keep = [b for b in boxes if cell(b) not in static]
            dropped += len(boxes) - len(keep)
            w, h = r["size"]
            for lab in (out / "labels" / r["split"] / f"{stem}.txt", Path(holdout or out) / "labels" / f"{stem}.txt"):
                if lab.exists():
                    write_labels(lab, keep, w, h)
                    n += 1
    print("refused", n, "frames, static boxes dropped:", dropped, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", default=None)
    ap.add_argument("--extra", default=None, help="older frame folders, same treatment")
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0, help="per camera, 0 = all")
    ap.add_argument("--every", type=int, default=1, help="keep every Nth frame")
    ap.add_argument("--shard", default="0/1", help="i/n: this process labels every nth frame, offset i")
    ap.add_argument("--refuse", action="store_true",
                    help="only redo the fusion from the stored raw detections (no models, no GPU)")
    ap.add_argument("--holdout", default=None, help="with --refuse/--add-v1: also the frames moved here")
    ap.add_argument("--add-v1", default=None, metavar="WEIGHTS",
                    help="only run v1 (yolov8m_flash best.pt) and add its boxes to the stored raw detections")
    ap.add_argument("--pause", type=float, default=0.0,
                    help="seconds to idle after each frame; the GPU is shared with live detection")
    args = ap.parse_args()
    shard, nshards = (int(x) for x in args.shard.split("/"))

    out = Path(args.out)
    if args.add_v1:
        add_v1(out, args.holdout, args.add_v1, shard, nshards)
        return
    if args.refuse:
        refuse(out, args.holdout)
        return
    device = "cuda" if torch.cuda.is_available() else "cpu"
    lab = Labeler(device)
    for split in ("train", "val"):
        (out / "images" / split).mkdir(parents=True, exist_ok=True)
        (out / "labels" / split).mkdir(parents=True, exist_ok=True)
    (out / "raw").mkdir(parents=True, exist_ok=True)

    cams = frames_by_camera(args.frames)
    if args.extra:
        for cam, files in frames_by_camera(args.extra).items():
            cams.setdefault(f"extra-{cam}", []).extend(files)

    stats = {"frames": 0, "boxes": 0, "day": 0, "dark": 0, "ir": 0}
    t0 = time.time()
    k = 0
    for cam, files in cams.items():
        files = files[:: args.every]
        if args.limit:
            files = files[: args.limit]
        n_val = max(1, int(len(files) * 0.15))
        for i, path in enumerate(files):
            k += 1
            if k % nshards != shard:
                continue
            split = "val" if i >= len(files) - n_val else "train"
            stem = f"{cam}_{path.parent.name}_{path.stem}"
            if (out / "labels" / split / f"{stem}.txt").exists():
                continue                    # labelled in an earlier run
            img = Image.open(path).convert("RGB")
            w, h = img.size
            dets, mode = lab.raw(img)
            # Raw per-model boxes, so the fusion can be retuned without the GPU.
            (out / "raw" / f"{stem}.json").write_text(json.dumps({"mode": mode, "size": [w, h], "split": split,
                                                                  "dets": dets}))
            boxes = fuse_frame(dets, mode, w, h)
            shutil.copy(path, out / "images" / split / f"{stem}.jpg")
            write_labels(out / "labels" / split / f"{stem}.txt", boxes, w, h)
            stats["frames"] += 1
            stats["boxes"] += len(boxes)
            stats[mode] += 1
            if args.pause:
                time.sleep(args.pause)
            if stats["frames"] % 200 == 0:
                print(f"shard {shard}", stats, f"{(time.time() - t0) / stats['frames']:.2f}s/frame", flush=True)

    (out / "data.yaml").write_text(f"path: {out}\ntrain: images/train\nval: images/val\nnames:\n  0: car\n  1: truck\n")
    print(f"done shard {shard}", stats, flush=True)


if __name__ == "__main__":
    main()
