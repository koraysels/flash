"""Compare detectors on the Flash data: val mAP, human-counted holdout, ONNX speed.

    python eval.py --dataset /data/dataset --holdout /data/holdout --out /data/eval \
        --model yolov8m_coco=yolov8m.pt --model flitser_11l_v2=/data/runs/flitser_11l_v2/weights/best.pt

A COCO model is scored on car and truck only (like yolov8m_native in the
backend). Val labels come from the teacher, so val mAP measures agreement with
the teacher; the holdout counts are human.
"""
import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from ultralytics import YOLO
from ultralytics.utils.metrics import ap_per_class, box_iou

from label import light_mode

IOUV = np.linspace(0.5, 0.95, 10)
HOLDOUT_CONF = 0.45
SWEEP_CONF = (0.25, 0.35, 0.45, 0.55)


def class_map(model):
    names = model.names
    if len(names) == 2 and names[0] == "car":
        return {0: 0, 1: 1}
    return {i: {"car": 0, "truck": 1}[n] for i, n in names.items() if n in ("car", "truck")}


def read_labels(path, w, h):
    rows = []
    if path.exists():
        for line in path.read_text().split("\n"):
            if line.strip():
                c, cx, cy, bw, bh = (float(x) for x in line.split())
                rows.append((int(c), (cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h))
    return rows


def match(pred_cls, gt_cls, iou):
    """Ultralytics-style greedy matching: (npred, 10) bool."""
    correct = np.zeros((len(pred_cls), len(IOUV)), dtype=bool)
    if not len(pred_cls) or not len(gt_cls):
        return correct
    iou = iou * (gt_cls[:, None] == pred_cls[None, :])
    for i, t in enumerate(IOUV):
        m = np.array(np.nonzero(iou >= t)).T
        if m.shape[0]:
            if m.shape[0] > 1:
                m = m[iou[m[:, 0], m[:, 1]].argsort()[::-1]]
                m = m[np.unique(m[:, 1], return_index=True)[1]]
                m = m[np.unique(m[:, 0], return_index=True)[1]]
            correct[m[:, 1], i] = True
    return correct


def predict(model, cmap, img, imgsz, conf, device):
    r = model.predict(img, imgsz=imgsz, conf=conf, iou=0.6, max_det=300, device=device, verbose=False)[0]
    cls = r.boxes.cls.tolist()
    keep = [i for i, c in enumerate(cls) if int(c) in cmap]
    xyxy = r.boxes.xyxy.cpu().numpy()[keep].reshape(-1, 4)
    sc = r.boxes.conf.cpu().numpy()[keep]
    cl = np.array([cmap[int(cls[i])] for i in keep], dtype=int)
    return xyxy, sc, cl


def val_map(model, cmap, dataset, imgsz, device):
    stats = []
    for img_path in sorted((dataset / "images" / "val").glob("*.jpg")):
        img = Image.open(img_path).convert("RGB")
        w, h = img.size
        gt = read_labels(dataset / "labels" / "val" / f"{img_path.stem}.txt", w, h)
        gt_cls = np.array([g[0] for g in gt], dtype=int)
        gt_box = np.array([g[1:] for g in gt], dtype=np.float32).reshape(-1, 4)
        xyxy, sc, cl = predict(model, cmap, img, imgsz, 0.001, device)
        iou = box_iou(torch.tensor(gt_box), torch.tensor(xyxy, dtype=torch.float32)).numpy() if len(gt) and len(cl) \
            else np.zeros((len(gt), len(cl)))
        stats.append((match(cl, gt_cls, iou), sc, cl, gt_cls))
    tp, conf, pcls, tcls = (np.concatenate([s[i] for s in stats]) for i in range(4))
    res = ap_per_class(tp, conf, pcls, tcls, names={0: "car", 1: "truck"})
    ap, classes = res[5], res[6]
    out = {"mAP50": float(ap[:, 0].mean()), "mAP50-95": float(ap.mean())}
    for k, c in enumerate(classes):
        name = {0: "car", 1: "truck"}[int(c)]
        out[f"{name}_mAP50"] = float(ap[k, 0])
        out[f"{name}_mAP50-95"] = float(ap[k].mean())
    return out


def holdout_counts(count_fn, holdout):
    truth = json.load(open(holdout / "truth.json"))
    rows = {}
    for stem, true in truth.items():
        path = holdout / "images" / f"{stem}.jpg"
        if not path.exists():
            continue
        img = Image.open(path).convert("RGB")
        night = light_mode(img) != "day"
        rows[stem] = {"true": true, "found": count_fn(img, stem), "night": night}
    summary = {}
    for part, sel in (("all", lambda r: True), ("day", lambda r: not r["night"]), ("night", lambda r: r["night"])):
        rs = [r for r in rows.values() if sel(r)]
        if rs:
            summary[part] = {"frames": len(rs), "found": sum(r["found"] for r in rs), "true": sum(r["true"] for r in rs),
                             "mae": float(np.mean([abs(r["found"] - r["true"]) for r in rs]))}
    return summary, rows


def torch_speed(path, h=576, w=736, runs=200):
    """GPU time of the PyTorch model, in case ONNX Runtime has no CUDA here."""
    if not torch.cuda.is_available():
        return {}
    net = YOLO(path).model.cuda().eval()
    out = {}
    for name, dtype in (("fp32", torch.float32), ("fp16", torch.float16)):
        m = net.half() if dtype == torch.float16 else net.float()
        x = torch.rand(1, 3, h, w, device="cuda", dtype=dtype)
        with torch.no_grad():
            for _ in range(20):
                m(x)
            torch.cuda.synchronize()
            t = time.perf_counter()
            for _ in range(runs):
                m(x)
            torch.cuda.synchronize()
        out[f"torch_{name}_ms"] = round((time.perf_counter() - t) / runs * 1000, 2)
    out["gpu"] = torch.cuda.get_device_name(0)
    return out


def onnx_speed(onnx_path, h=576, w=736, runs=200):
    import onnxruntime as ort
    try:
        ort.preload_dlls()
    except Exception:
        pass
    sess = ort.InferenceSession(str(onnx_path), providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
    x = np.random.rand(1, 3, h, w).astype(np.float32)
    name = sess.get_inputs()[0].name
    for _ in range(20):
        out = sess.run(None, {name: x})
    t = time.perf_counter()
    for _ in range(runs):
        sess.run(None, {name: x})
    ms = (time.perf_counter() - t) / runs * 1000
    return {"ms_per_frame": round(ms, 2), "input": [1, 3, h, w], "output_shape": list(out[0].shape),
            "provider": sess.get_providers()[0], "inputs_dynamic": [str(d) for d in sess.get_inputs()[0].shape]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", required=True)
    ap.add_argument("--holdout", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", action="append", required=True, help="name=path to .pt")
    ap.add_argument("--imgsz", type=int, default=736)
    ap.add_argument("--device", default="0")
    args = ap.parse_args()
    dataset, holdout, out = Path(args.dataset), Path(args.holdout), Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    report = {}
    teacher_sum, teacher_rows = holdout_counts(
        lambda img, stem: len(read_labels(holdout / "labels" / f"{stem}.txt", *img.size)), holdout)
    report["teacher_labels"] = {"holdout": teacher_sum, "holdout_frames": teacher_rows}

    for spec in args.model:
        name, path = spec.split("=", 1)
        print("eval", name, flush=True)
        model = YOLO(path)
        cmap = class_map(model)
        r = {"weights": path}
        r["val"] = val_map(model, cmap, dataset, args.imgsz, args.device)
        # One low-threshold pass, then count per confidence.
        scores = {}
        r["holdout_sweep"] = {}
        for conf in SWEEP_CONF:
            def count(img, stem, conf=conf):
                if stem not in scores:
                    scores[stem] = predict(model, cmap, img, args.imgsz, min(SWEEP_CONF), args.device)[1]
                return int((scores[stem] >= conf).sum())
            summ, rows = holdout_counts(count, holdout)
            r["holdout_sweep"][str(conf)] = summ
            if conf == HOLDOUT_CONF:
                r["holdout"], r["holdout_frames"] = summ, rows
        onnx = out / f"{name}.onnx"
        if not onnx.exists():
            exported = YOLO(path).export(format="onnx", dynamic=True, simplify=True, opset=17, imgsz=args.imgsz)
            Path(exported).replace(onnx)
        r["onnx"] = onnx_speed(onnx)
        r["torch"] = torch_speed(path)
        report[name] = r
        print(name, json.dumps({k: r[k] for k in ("val", "holdout", "onnx")}), flush=True)
        (out / "report.json").write_text(json.dumps(report, indent=2))

    lines = ["| model | val mAP50 | val mAP50-95 | car 50-95 | truck 50-95 | holdout found/true day | night | MAE | ms/frame (ORT, 736x576) | output |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for name, r in report.items():
        if name == "teacher_labels":
            continue
        v, hsum, o = r["val"], r["holdout"], r["onnx"]
        d, n = hsum.get("day", {}), hsum.get("night", {})
        lines.append(f"| {name} | {v['mAP50']:.3f} | {v['mAP50-95']:.3f} | {v.get('car_mAP50-95', 0):.3f} | "
                     f"{v.get('truck_mAP50-95', 0):.3f} | {d.get('found')}/{d.get('true')} | {n.get('found')}/{n.get('true')} | "
                     f"{hsum['all']['mae']:.2f} | {o['ms_per_frame']} ({o['provider']}) | {o['output_shape']} |")
    lines.append("\nHoldout per confidence (found/true day, night, per-frame MAE):\n")
    lines.append("| model | " + " | ".join(f"conf {c}" for c in SWEEP_CONF) + " |")
    lines.append("|---|" + "---|" * len(SWEEP_CONF))
    for name, r in report.items():
        if name == "teacher_labels":
            continue
        cells = []
        for c in SWEEP_CONF:
            h = r["holdout_sweep"][str(c)]
            cells.append(f"{h['day']['found']}/{h['day']['true']}, {h['night']['found']}/{h['night']['true']}, "
                         f"MAE {h['all']['mae']:.2f}")
        lines.append(f"| {name} | " + " | ".join(cells) + " |")
    lines.append("\nGPU timing, PyTorch at 1x3x576x736 (fp32 / fp16 ms): " + ", ".join(
        f"{n} {r['torch'].get('torch_fp32_ms')}/{r['torch'].get('torch_fp16_ms')}"
        for n, r in report.items() if n != "teacher_labels" and r.get("torch")))
    t = report["teacher_labels"]["holdout"]
    lines.append(f"\nTeacher labels on the holdout: day {t.get('day', {}).get('found')}/{t.get('day', {}).get('true')}, "
                 f"night {t.get('night', {}).get('found')}/{t.get('night', {}).get('true')}, MAE {t['all']['mae']:.2f}")
    lines.append(f"\nHoldout: {HOLDOUT_CONF} confidence, car+truck counted, human counts in truth.json. "
                 "Val labels are teacher labels.")
    (out / "report.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines), flush=True)


if __name__ == "__main__":
    main()
