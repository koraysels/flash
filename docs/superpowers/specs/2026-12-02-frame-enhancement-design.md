# Frame enhancement: native-res YOLO, AI restoration, frame generation

Date: 2026-12-02 · Status: draft for approval

## Intent

Sharper, cleaner pictures everywhere, starting with the three Pi screens. The
owner wants the enhancement to happen **right before YOLO**, so detection, the
annotated kiosk stream and (later) ticket photos all use the same improved frame.
YOLO must look at the source resolution instead of a 640×640 downscale.

Hard requirement: at any moment we can return to today's working state
(tag `stable-2026-12-02-pre-enhance` = `3a48dd4`) with one switch, without a
code revert.

## Current state (measured 2026-12-02)

Sources (verkeerscentrum HLS, one variant each, anamorphic PAL SD):

| Camera | coded | display | fps |
|---|---|---|---|
| Antwerpen-Noord R1 | 720×576 | 1024×576 | 25 |
| Zelzatetunnel A11 (Pi 2) | 704×576 | 768×576 | 25 |
| Kleine Bareel E19 (Pi 3) | 704×576 | 768×576 | 25 |
| Leonard R0 (Pi 1) | 640×360 | 640×360 | 15 |
| Antwerpen-West | upstream 404 | | |

Our own pipeline loses quality before any AI:

1. Ingest ffmpeg re-encodes each frame to JPEG at `-q:v 4` (`mjpeg-streamer.ts`).
2. Worker letterboxes to 640×640 for YOLO (`ai-worker.ts`, `detector.ts` `INPUT_SIZE = 640`).
3. Annotated encoder scales to **480p**, NVENC 1.2–1.5 Mbit (`annotated-encoder.ts`,
   comment still says "kiosk screens are 800x480"; the Pis are 1024×600).
4. Models (`traffic_detector`, `yolov8s`, `yolov8m`) are ONNX exported at a
   fixed 640×640 input. ONNX runs on CUDA (RTX 4090) via onnxruntime-node.

## Goals

- G1 Pi screens visibly sharper and cleaner.
- G2 YOLO runs at source resolution.
- G3 AI restoration (denoise + deblock + sharpen) on every frame before YOLO.
- G4 Frame generation for smoother Pi playback (display only).
- G5 Every step individually switchable, default off, master off-switch.

## Non-goals

- Changing calibration, tracker logic or DB schema.
- Ticket photos and website in this round (they come after the Pi screens; the
  enhanced frame makes them a small follow-up).
- Upscaling the output beyond what the Pi screens show.

## Anti-goals (failure even if it "works")

- Speed readings drift because the model invents edges. Any enhancement that
  changes trap speeds beyond noise is not shipped on that camera.
- Interpolated (generated) frames ever reach YOLO, the tracker or speed math.
- Latency or frame drops that make the strobe/ticket timing (`hls_latency_s`) wrong.
- Pis falling back to software decode (stutter) because of a heavier stream.
- Rollback that needs a code revert or a DB edit.

## Approaches considered

- **A. Classic ffmpeg GPU filters** (denoise + unsharp, no AI). Cheap,
  deterministic, no hallucination; modest gain, does not really remove blocking.
  Kept as phase 1's companion fallback only.
- **B. AI restoration model in the existing worker** (Real-ESRGAN
  `realesr-general-x4v3` + its `wdn` denoise twin, ONNX on CUDA). One small
  model (~1.2 M params) does denoise, deblock and sharpen, with a tunable
  denoise strength. Same runtime as YOLO, no new infra. **Chosen** (owner left
  the how to us).
- **C. NVIDIA RTX Video / Maxine VFX SDK.** Best quality, but the box runs
  Linux Docker under WSL2, no Node binding, licensing friction. Rejected for now.

## Design

### Switches (rollback)

All in the Komodo stack env, passed through `docker-compose.yml`. Unset = today.

| env | values | effect |
|---|---|---|
| `FLASH_ENHANCE` | `off` (default) / `on` | master switch for phases 2–4 |
| `FLASH_ENHANCE_CAMERAS` | comma list of camera ids, or `all` | which cameras get restoration |
| `FLASH_YOLO_NATIVE` | `0` (default) / `1` | native-res YOLO input |
| `FLASH_KIOSK_HEIGHT` | default `480` | annotated stream height |
| `FLASH_KIOSK_BITRATE` | default `1200k` | annotated stream bitrate |
| `FLASH_INGEST_QV` | default `4` | ingest JPEG quality |
| `FLASH_FRAMEGEN` | `off` (default) / `on` | phase 4 |

Rollback = set `FLASH_ENHANCE=off` (or remove the vars) and redeploy. Last
resort: redeploy tag `stable-2026-12-02-pre-enhance`. Model files are only added
to the `flash_models` volume, never replaced.

### Phase 1: stop losing quality (no AI)

- Ingest `-q:v` from env (target 2).
- Annotated encoder height and bitrate from env (target 576p, ~2.5 Mbit).
  Keep High@4.0, no B-frames, so the Pi still hardware-decodes.
- Check: Pi decode stays smooth (no dropped frames at 576p); pixel-diff on the
  Pi confirms motion; side-by-side screenshot old vs new.

### Phase 2: YOLO at source resolution

- Export each model with a dynamic (or per-size) input via Ultralytics
  (`imgsz` multiple of 32). Store as new files (`*_native.onnx`) next to the
  640 ones; registry chooses by `FLASH_YOLO_NATIVE`.
- Worker letterboxes to the frame size rounded up to a multiple of 32 instead of
  640 (768×576 → 768×576, 1024×576 → 1024×576, 640×360 → 640×384).
  `detector.ts` takes input size as a parameter; un-letterbox math unchanged.
- Check: inference ms per frame logged; detections per frame and trap speeds
  compared to 640 on the same recorded clip.

### Phase 3: AI restoration before YOLO

- New `backend/src/ai/enhancer.ts`, loaded in the worker when the camera is
  enabled. Runs `realesr-general-x4v3` on the decoded RGB frame; denoise
  strength `FLASH_ENHANCE_DENOISE` (0–1, blends with the `wdn` variant weights at
  export time, so one ONNX per strength step).
- Output is resized back to the **source size**, so frame coordinates,
  homography, counting lines and the kiosk overlay stay exactly as they are.
  Order in the worker: decode → enhance → letterbox → YOLO → track → annotate
  (on the enhanced frame) → encoder.
- Performance budget: enhance + YOLO must keep the camera at its current AI fps
  (~22). If not, fall back per camera (disable) rather than lower fps. Measure
  first with a benchmark script on the box before wiring it in.
- Speed safety gate: offline script replays a recorded 10-minute clip per Pi
  camera through the pipeline with and without enhancement and compares trap
  speeds per matched track. Ship on a camera only if the mean difference is
  under 1 km/h and no track flips across the speed limit.

### Phase 4: frame generation (display only)

- Interpolate between annotated frames in the encoder path (RIFE ONNX, or
  ffmpeg `minterpolate` as fallback) to double output fps for the Pis.
- Never feeds back into analysis. Separate design pass before building, after
  phases 1–3 are live.

## Left to the builder

- Exact ONNX export settings (fp16 vs fp32, static vs dynamic shapes) after the
  benchmark.
- Whether the encoder runs at 576p or 600p.
- Ordering of PRs (one per phase is the default).

## Builder check (done inline)

- Does enhancement change frame size? No, resized back to source; stated above.
- Where does the ticket photo come from? Unchanged this round (raw frame).
- What if the enhancer model is missing? Worker logs and runs without it.
