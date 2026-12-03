#!/usr/bin/env bash
# One-shot job: pull frames from S3, label, set the human-checked frames aside,
# train, push the results back. Every stage can be rerun; labelled frames are
# skipped, the S3 copy only fetches new files.
set -euo pipefail

: "${S3_ENDPOINT:?set S3_ENDPOINT}"
: "${S3_ACCESS_KEY:?set S3_ACCESS_KEY}"
: "${S3_SECRET_KEY:?set S3_SECRET_KEY}"
S3_BUCKET="${S3_BUCKET:-flitser}"
S3_PREFIX="${S3_PREFIX:-flash}"
S3_REGION="${S3_REGION:-garage}"
RUN_NAME="${RUN_NAME:-flitser_8m_v2}"
EPOCHS="${EPOCHS:-60}"
BATCH="${BATCH:-16}"
IMGSZ="${IMGSZ:-736}"
WORKERS="${WORKERS:-8}"
STAGES="${STAGES:-sync label holdout train upload}"
DATA="${DATA:-/data}"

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

# Weights downloaded by ultralytics land in the working dir, HF models in HF_HOME.
mkdir -p "$DATA/cache"
cd "$DATA/cache"

if has sync; then
  log "sync frames + extra from $REMOTE"
  "${RC[@]}" copy "$REMOTE/frames" "$DATA/frames" --include "*.jpg"
  "${RC[@]}" copy "$REMOTE/extra" "$DATA/extra" --include "*.jpg"
  log "frames: $(find "$DATA/frames" -name '*.jpg' | wc -l), extra: $(find "$DATA/extra" -name '*.jpg' | wc -l)"
fi

if has label; then
  log "label"
  EXTRA_ARG=()
  [[ -d "$DATA/extra" ]] && EXTRA_ARG=(--extra "$DATA/extra")
  python /app/label.py --frames "$DATA/frames" "${EXTRA_ARG[@]}" --out "$DATA/dataset"
fi

if has holdout; then
  # The 30 human-checked frames must never be trained on or used for val.
  log "move truth frames to $DATA/holdout"
  mkdir -p "$DATA/holdout/images" "$DATA/holdout/labels"
  cp /app/truth.json "$DATA/holdout/truth.json"
  python - "$DATA" <<'EOF'
import json, shutil, sys
from pathlib import Path
data = Path(sys.argv[1])
stems = json.load(open("/app/truth.json"))
moved = 0
for stem in stems:
    for split in ("train", "val"):
        img = data / "dataset" / "images" / split / f"{stem}.jpg"
        lab = data / "dataset" / "labels" / split / f"{stem}.txt"
        if img.exists():
            shutil.move(img, data / "holdout" / "images" / img.name)
            moved += 1
        if lab.exists():
            shutil.move(lab, data / "holdout" / "labels" / lab.name)
held = len(list((data / "holdout" / "images").glob("*.jpg")))
print(f"moved {moved} now, {held}/{len(stems)} truth frames in holdout")
EOF
  # ultralytics caches the file list; a stale cache would still list moved frames.
  rm -f "$DATA"/dataset/labels/*.cache
fi

if has train; then
  log "train $RUN_NAME"
  mkdir -p "$DATA/out"
  python /app/train.py --data "$DATA/dataset/data.yaml" --models "$DATA/out" --project "$DATA/runs" \
    --name "$RUN_NAME" --epochs "$EPOCHS" --batch "$BATCH" --imgsz "$IMGSZ" --workers "$WORKERS"
fi

if has upload; then
  DEST="$REMOTE/runs/$RUN_NAME"
  RUN="$DATA/runs/$RUN_NAME"
  log "upload to $DEST"
  # Run dir: results.csv, args.yaml, plots, weights/best.pt (last.pt is only for resuming).
  "${RC[@]}" copy "$RUN" "$DEST" --exclude "weights/last.pt" --exclude "weights/epoch*.pt"
  ONNX="$(ls -t "$DATA/out/$RUN_NAME"*.onnx 2>/dev/null | head -1 || true)"
  if [[ -n "$ONNX" ]]; then "${RC[@]}" copyto "$ONNX" "$DEST/$RUN_NAME.onnx"; fi
  # Label sample: 200 val frames + labels, and the holdout with machine labels.
  SAMPLE="$DATA/sample"
  rm -rf "$SAMPLE" && mkdir -p "$SAMPLE/images" "$SAMPLE/labels"
  find "$DATA/dataset/labels/val" -name '*.txt' -printf '%f\n' | shuf -n 200 > "$SAMPLE/list.txt" || true
  while read -r f; do
    cp "$DATA/dataset/labels/val/$f" "$SAMPLE/labels/"
    cp "$DATA/dataset/images/val/${f%.txt}.jpg" "$SAMPLE/images/"
  done < "$SAMPLE/list.txt"
  cp "$DATA/dataset/data.yaml" "$SAMPLE/"
  "${RC[@]}" copy "$SAMPLE" "$DEST/labels_sample"
  if [[ -d "$DATA/holdout" ]]; then "${RC[@]}" copy "$DATA/holdout" "$DEST/holdout"; fi
  log "dataset: train $(ls "$DATA/dataset/labels/train" | wc -l), val $(ls "$DATA/dataset/labels/val" | wc -l)"
fi

log "done"
