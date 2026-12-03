#!/usr/bin/env bash
# One-shot job: pull frames from S3, label (teacher ensemble), set the
# human-checked frames aside, train two students in parallel (one per GPU),
# evaluate, push the results back. Every stage can be rerun; labelled frames are
# skipped, the S3 copy only fetches new files, a stopped training resumes.
set -euo pipefail

: "${S3_ENDPOINT:?set S3_ENDPOINT}"
: "${S3_ACCESS_KEY:?set S3_ACCESS_KEY}"
: "${S3_SECRET_KEY:?set S3_SECRET_KEY}"
S3_BUCKET="${S3_BUCKET:-flitser}"
S3_PREFIX="${S3_PREFIX:-flash}"
S3_REGION="${S3_REGION:-garage}"
# Students: "name=base_checkpoint=batch", one per GPU, trained side by side.
# The base can be an earlier run's best.pt to fine-tune from it.
STUDENTS="${STUDENTS:-flitser_11l_v2=yolo11l.pt=32 flitser_11x_v2=yolo11x.pt=20}"
TEACHER_NAME="${TEACHER_NAME:-teacher_v2}"
EVAL_NAME="${EVAL_NAME:-eval_v2}"
EPOCHS="${EPOCHS:-80}"
PATIENCE="${PATIENCE:-20}"
IMGSZ="${IMGSZ:-736}"
WORKERS="${WORKERS:-8}"
GPUS="${GPUS:-2}"
STAGES="${STAGES:-sync label holdout refuse labels_up train eval upload}"
DATA="${DATA:-/data}"
DATASET="$DATA/dataset_v2"
HOLDOUT="$DATA/holdout_v2"

# rclone remote "s3" built from env only, no config file with secrets on disk.
export RCLONE_CONFIG_S3_TYPE=s3
export RCLONE_CONFIG_S3_PROVIDER=Other
export RCLONE_CONFIG_S3_ENDPOINT="$S3_ENDPOINT"
export RCLONE_CONFIG_S3_REGION="$S3_REGION"
export RCLONE_CONFIG_S3_ACCESS_KEY_ID="$S3_ACCESS_KEY"
export RCLONE_CONFIG_S3_SECRET_ACCESS_KEY="$S3_SECRET_KEY"
export RCLONE_CONFIG_S3_FORCE_PATH_STYLE=true
export RCLONE_CONFIG_S3_NO_CHECK_BUCKET=true
REMOTE="s3:${S3_BUCKET}/${S3_PREFIX}"
RC=(rclone --transfers 32 --checkers 32 --fast-list --stats 60s --stats-one-line)

has() { [[ " $STAGES " == *" $1 "* ]]; }
log() { echo "[$(date -u +%H:%M:%S)] $*"; }
# Run "$@" per GPU in the background with a log prefix; fail if any fails.
pids=()
bg() { local tag="$1"; shift; ( "$@" 2>&1 | sed -u "s/^/[$tag] /"; exit "${PIPESTATUS[0]}" ) & pids+=($!); }
waitall() { local rc=0; for p in "${pids[@]}"; do wait "$p" || rc=1; done; pids=(); return $rc; }

# Weights downloaded by ultralytics land in the working dir, HF models in HF_HOME.
mkdir -p "$DATA/cache"
cd "$DATA/cache"

if has sync; then
  log "sync frames + extra + v1 from $REMOTE"
  "${RC[@]}" copy "$REMOTE/frames" "$DATA/frames" --include "*.jpg"
  "${RC[@]}" copy "$REMOTE/extra" "$DATA/extra" --include "*.jpg"
  "${RC[@]}" copy "$REMOTE/runs/yolov8m_flash/weights" "$DATA/v1"
  log "frames: $(find "$DATA/frames" -name '*.jpg' | wc -l), extra: $(find "$DATA/extra" -name '*.jpg' | wc -l)"
fi

if has label; then
  log "label into $DATASET on $GPUS GPUs"
  EXTRA_ARG=()
  [[ -d "$DATA/extra" ]] && EXTRA_ARG=(--extra "$DATA/extra")
  for ((g = 0; g < GPUS; g++)); do
    bg "label$g" env CUDA_VISIBLE_DEVICES=$g python /app/label.py --frames "$DATA/frames" "${EXTRA_ARG[@]}" \
      --out "$DATASET" --shard "$g/$GPUS"
  done
  waitall
fi

if has add_v1; then
  # Teacher v3: v1 (yolov8m_flash) joins the ensemble; only v1 runs, the
  # stored raw detections of the other models are reused.
  log "add v1 to the raw detections"
  for ((g = 0; g < GPUS; g++)); do
    bg "v1_$g" env CUDA_VISIBLE_DEVICES=$g python /app/label.py --out "$DATASET" --holdout "$HOLDOUT" \
      --add-v1 "$DATA/v1/best.pt" --shard "$g/$GPUS"
  done
  waitall
fi

if has holdout; then
  # The 30 human-checked frames must never be trained on or used for val.
  log "move truth frames to $HOLDOUT"
  mkdir -p "$HOLDOUT/images" "$HOLDOUT/labels"
  cp /app/truth.json "$HOLDOUT/truth.json"
  python - "$DATASET" "$HOLDOUT" <<'EOF'
import json, shutil, sys
from pathlib import Path
dataset, holdout = Path(sys.argv[1]), Path(sys.argv[2])
stems = json.load(open("/app/truth.json"))
moved = 0
for stem in stems:
    for split in ("train", "val"):
        img = dataset / "images" / split / f"{stem}.jpg"
        lab = dataset / "labels" / split / f"{stem}.txt"
        if img.exists():
            shutil.move(img, holdout / "images" / img.name)
            moved += 1
        if lab.exists():
            shutil.move(lab, holdout / "labels" / lab.name)
held = len(list((holdout / "images").glob("*.jpg")))
print(f"moved {moved} now, {held}/{len(stems)} truth frames in holdout")
EOF
  # ultralytics caches the file list; a stale cache would still list moved frames.
  rm -f "$DATASET"/labels/*.cache
  log "dataset: train $(ls "$DATASET/labels/train" | wc -l), val $(ls "$DATASET/labels/val" | wc -l)"
fi

if has refuse; then
  # Fusion settings changed: relabel from the stored raw detections, no GPU.
  log "refuse"
  python /app/label.py --out "$DATASET" --holdout "$HOLDOUT" --refuse
  rm -f "$DATASET"/labels/*.cache
fi

if has labels_up; then
  # Teacher output for review: 400 random frames with labels, plus the holdout.
  DEST="$REMOTE/runs/$TEACHER_NAME"
  SAMPLE="$DATA/sample_v2"
  rm -rf "$SAMPLE" && mkdir -p "$SAMPLE/images" "$SAMPLE/labels"
  for split in train val; do
    find "$DATASET/labels/$split" -name '*.txt' -printf "$split/%f\n"
  done | shuf -n 400 --random-source=<(yes) > "$SAMPLE/list.txt" || true
  while read -r f; do
    cp "$DATASET/labels/$f" "$SAMPLE/labels/"
    cp "$DATASET/images/${f%.txt}.jpg" "$SAMPLE/images/"
  done < "$SAMPLE/list.txt"
  cp "$DATASET/data.yaml" "$SAMPLE/"
  log "upload teacher sample to $DEST"
  "${RC[@]}" copy "$SAMPLE" "$DEST/labels_sample"
  "${RC[@]}" copy "$HOLDOUT" "$DEST/holdout"
  # Raw per-model detections (small json), to retune the fusion offline.
  (cd "$DATASET" && tar czf "$DATA/raw_v2.tgz" raw)
  "${RC[@]}" copyto "$DATA/raw_v2.tgz" "$DEST/raw_v2.tgz"
fi

if has train; then
  mkdir -p "$DATA/out"
  g=0
  for s in $STUDENTS; do
    IFS== read -r name base batch <<< "$s"
    log "train $name from $base (batch $batch) on GPU $g"
    bg "$name" env CUDA_VISIBLE_DEVICES=$g python /app/train.py --data "$DATASET/data.yaml" --models "$DATA/out" \
      --project "$DATA/runs" --base "$base" --name "$name" --epochs "$EPOCHS" --patience "$PATIENCE" \
      --batch "$batch" --imgsz "$IMGSZ" --workers "$WORKERS" --device 0
    g=$(( (g + 1) % GPUS ))
  done
  waitall
fi

if has eval; then
  log "eval"
  # EVAL_MODELS: extra "name=weights" pairs (earlier students) next to the baselines.
  MODELS=(--model yolov8m_coco=yolov8m.pt --model yolov8m_flash_v1="$DATA/v1/best.pt")
  for m in ${EVAL_MODELS:-}; do MODELS+=(--model "$m"); done
  for s in $STUDENTS; do
    IFS== read -r name _ _ <<< "$s"
    MODELS+=(--model "$name=$DATA/runs/$name/weights/best.pt")
  done
  CUDA_VISIBLE_DEVICES=0 python /app/eval.py --dataset "$DATASET" --holdout "$HOLDOUT" --out "$DATA/$EVAL_NAME" \
    --imgsz "$IMGSZ" --device 0 "${MODELS[@]}"
fi

if has upload; then
  for s in $STUDENTS; do
    IFS== read -r name _ _ <<< "$s"
    DEST="$REMOTE/runs/$name"
    log "upload $name to $DEST"
    # Run dir: results.csv, args.yaml, plots, weights/best.pt (last.pt is only for resuming).
    "${RC[@]}" copy "$DATA/runs/$name" "$DEST" --exclude "weights/last.pt" --exclude "weights/epoch*.pt"
    [[ -f "$DATA/out/$name.onnx" ]] && "${RC[@]}" copyto "$DATA/out/$name.onnx" "$DEST/$name.onnx"
    [[ -d "$DATA/runs/${name}_val" ]] && "${RC[@]}" copy "$DATA/runs/${name}_val" "$DEST/val"
  done
  # Eval report and the ONNX files it timed (also the COCO and v1 baselines).
  [[ -d "$DATA/$EVAL_NAME" ]] && "${RC[@]}" copy "$DATA/$EVAL_NAME" "$REMOTE/runs/$EVAL_NAME"
fi

log "done"
