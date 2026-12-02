# Frame Enhancement Implementation Plan (phases 1–3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sharper Pi screens: stop losing quality in our own pipeline, run YOLO at source resolution, and restore every frame with an AI model right before YOLO, each step behind a default-off switch.

**Architecture:** All changes live in the backend's per-camera path (`mjpeg-streamer.ts` ingest → `ai-worker.ts` → `annotated-encoder.ts`). New pure helpers carry the decisions (env parsing, letterbox size, downscale) so they are unit-tested; ONNX models are produced by scripts and published as GitHub release assets, downloaded into the `flash_models` volume like the existing ones. Phase 4 (frame generation) is out of this plan.

**Tech Stack:** Node 22, TypeScript, onnxruntime-node (CUDA), @napi-rs/canvas, ffmpeg/NVENC, vitest; Python via `uvx` for model export (ultralytics, torch).

**Spec:** `docs/superpowers/specs/2026-12-02-frame-enhancement-design.md`

## Global Constraints

- Unset env = today's behaviour, exactly. Restore tag: `stable-2026-12-02-pre-enhance` (`3a48dd4`).
- Switches: `FLASH_INGEST_QV` (default 4), `FLASH_KIOSK_HEIGHT` (default 480), `FLASH_KIOSK_BITRATE` (default `1200k`), `FLASH_YOLO_NATIVE` (`0`/`1`, default 0), `FLASH_ENHANCE` (`off`/`on`, default off), `FLASH_ENHANCE_CAMERAS` (comma ids or `all`), `FLASH_ENHANCE_DENOISE` (0–1).
- All new env vars are passed through `docker-compose.yml` `backend.environment` with the default above.
- Existing model files in `flash_models` are never overwritten; new models get new file names.
- Frame coordinates stay in source pixels: calibration, lines, zones, homography untouched.
- Generated frames never reach analysis (phase 4, not here).
- Live model is `FLASH_MODEL=yolov8s` (Komodo env). Merging to `main` deploys; every merge needs the owner's explicit OK.
- Kiosk stream stays Pi-decodable: H.264 High@4.0, no B-frames.
- pnpm only. Tests in `backend/src/__tests__/`. Run without DB: `pnpm exec vitest run --config <file with { test: { environment: 'node' } }> <test>`.

## Review Focus

1. Env var set to garbage (`FLASH_KIOSK_HEIGHT=abc`, `FLASH_INGEST_QV=0`) → falls back to the default, never crashes ffmpeg. Test in Task 1.
2. Odd source sizes (720×576, 640×360) with native YOLO → input rounded **up** to a multiple of 32, detections map back inside the frame. Test in Task 3.
3. Enhancer model file missing or CUDA session fails → worker logs once and runs without enhancement. Test in Task 5.
4. `FLASH_ENHANCE_CAMERAS` with spaces or an unknown id → only listed ids enabled; `all` enables every camera; `FLASH_ENHANCE=off` wins over the list. Test in Task 5.
5. Native model selected while `FLASH_YOLO_NATIVE=0` (or vice versa) → 640 letterbox path works with the dynamic model too. Test in Task 3.

---

## Phase 1: stop losing quality

### Task 1: Configurable ingest quality and kiosk stream

**Files:**
- Create: `backend/src/stream/quality.ts`
- Modify: `backend/src/stream/mjpeg-streamer.ts:380-384` (`-q:v`)
- Modify: `backend/src/stream/annotated-encoder.ts:52-63` (bitrate, `-vf scale`)
- Modify: `docker-compose.yml` (backend env passthrough)
- Test: `backend/src/__tests__/quality.test.ts`

**Interfaces:**
- Produces: `streamQuality(env: NodeJS.ProcessEnv): { ingestQv: number; kioskHeight: number; kioskBitrateK: number }`
  - `ingestQv` int 2–31, default 4. `kioskHeight` even int 240–1080, default 480. `kioskBitrateK` int 300–8000 from `"2500k"` or `"2500"`, default 1200.
  - maxrate = round(1.25 × bitrate), bufsize = 2.5 × bitrate (today 1200/1500/3000).

- [ ] **Step 1: Write failing tests** `quality.test.ts`:
  - `streamQuality({})` → `{ ingestQv: 4, kioskHeight: 480, kioskBitrateK: 1200 }`
  - `{ FLASH_INGEST_QV: '2', FLASH_KIOSK_HEIGHT: '576', FLASH_KIOSK_BITRATE: '2500k' }` → `{ 2, 576, 2500 }`
  - garbage → defaults: `FLASH_INGEST_QV: '0'`, `'abc'`; `FLASH_KIOSK_HEIGHT: '577'` (odd), `'5000'`; `FLASH_KIOSK_BITRATE: '-1'`.
- [ ] **Step 2: Run, expect FAIL** (module missing).
- [ ] **Step 3: Implement `streamQuality`; read it once at module load in both files.** Encoder args use `scale=-2:${kioskHeight}` and `-b:v ${k}k -maxrate ${1.25k}k -bufsize ${2.5k}k` for NVENC and libx264. Fix the "800x480" comment (Pis are 1024×600).
- [ ] **Step 4: Run tests, PASS; `pnpm exec tsc --noEmit` clean.**
- [ ] **Step 5: Commit** `feat(stream): env-tunable ingest quality and kiosk resolution/bitrate`.
- [ ] **Step 6 (after merge, owner OK):** set Komodo env `FLASH_INGEST_QV=2`, `FLASH_KIOSK_HEIGHT=576`, `FLASH_KIOSK_BITRATE=2500k`, redeploy. Verify on each Pi: grim screenshot side-by-side with the pre-change one, pixel-diff shows motion, `/api/health` all green for 10 min, no stutter (pageAlive + streaming stay true).

## Phase 2: YOLO at source resolution

### Task 2: Dynamic-shape yolov8s model

**Files:**
- Create: `backend/scripts/export-yolo-native.sh`
- Modify: `backend/src/ai/models.ts` (registry entry)
- Modify: `backend/Dockerfile:49-62` (download case)

**Interfaces:**
- Produces: registry key `yolov8s_native` → `{ file: 'yolov8s_native.onnx', numClasses: 80, classMap: { 2: 'car', 7: 'truck' }, dynamic: true, url: '<release v0.2.0-models>/yolov8s_native.onnx' }`. `ModelProfile` gains `dynamic?: boolean`.

- [ ] **Step 1:** script runs `uvx --from ultralytics yolo export model=yolov8s.pt format=onnx dynamic=True simplify=True opset=17` and prints input/output shapes (expect `[batch?,3,h?,w?]`, `[?,84,?]`).
- [ ] **Step 2:** run it; upload with `gh release create v0.2.0-models backend/models/yolov8s_native.onnx` (owner OK: it is a public release).
- [ ] **Step 3:** add registry entry + Dockerfile case; existing entries unchanged.
- [ ] **Step 4: Commit** `feat(models): dynamic-shape yolov8s for native-resolution input`.

### Task 3: Detector and worker at native size

**Files:**
- Create: `backend/src/ai/letterbox.ts`
- Modify: `backend/src/ai/detector.ts` (input size per call, anchor count from output dims)
- Modify: `backend/src/stream/ai-worker.ts:208-222` (letterbox via helper)
- Test: `backend/src/__tests__/letterbox.test.ts`, `backend/src/__tests__/detector-decode.test.ts`

**Interfaces:**
- Produces: `letterboxSize(w: number, h: number, native: boolean): { inW: number; inH: number; scale: number; padX: number; padY: number; drawW: number; drawH: number }`
- Produces: `Detector.detect(rgba: Uint8ClampedArray, inW: number, inH: number, padX, padY, scale, srcW, srcH)`; postprocess reads anchors as `dims[2]`, channels `dims[1]`.
- Native is used only when `FLASH_YOLO_NATIVE=1` **and** the active profile is `dynamic`; otherwise 640×640 as today.

- [ ] **Step 1: Failing tests** `letterbox.test.ts`:
  - `(704,576,true)` → inW 704, inH 576, scale 1, pad 0,0
  - `(720,576,true)` → inW 736, inH 576, scale 1, padX 8, padY 0
  - `(640,360,true)` → 640×384, padY 12
  - `(704,576,false)` → 640×640, scale 640/704, padX 0, padY round((640-523.6)/2)
- [ ] **Step 2: Failing test** `detector-decode.test.ts`: synthetic output `[1, 4+80, N]` with N=4 (not 8400), one car box at (cx 100, cy 50, w 20, h 10) in input pixels, pad 8,0, scale 1 → decoded box x1 82, y1 45, x2 102, y2 55, class `car`. Export the decode as a pure function `decodeYolo(output, dims, numClasses, classMap, padX, padY, scale, srcW, srcH, confThreshold)` from `detector.ts` so it is testable.
- [ ] **Step 3: Run, FAIL. Implement.** Worker builds the canvas at `inW×inH`, fill `#727272`, draws at `padX,padY,drawW,drawH`.
- [ ] **Step 4: Run all backend tests that run without DB, PASS; tsc clean.**
- [ ] **Step 5: Commit** `feat(ai): run YOLO at source resolution when the model allows it`.
- [ ] **Step 6 (after merge, owner OK):** Komodo env `FLASH_MODEL=yolov8s_native`, `FLASH_YOLO_NATIVE=1`. Compare for 30 min vs the same half hour yesterday: AI fps per camera (dashboard), flash count per hour, `inferenceMs` from `FLASH_AI_TIMING=1` logs. Rollback: unset both.

## Phase 3: AI restoration right before YOLO

### Task 4: Restoration model

**Files:**
- Create: `backend/scripts/export-realesr.py` (run with `uvx --with torch --with onnx python -I`)

**Interfaces:**
- Produces: `realesr_general_x4v3_dn{N}.onnx` for N in 0, 50, 100 (denoise strength %), dynamic H/W, fp16 weights, input `[1,3,H,W]` float 0–1 RGB, output `[1,3,4H,4W]`. Uploaded to release `v0.2.0-models`.

- [ ] **Step 1:** script defines `SRVGGNetCompact(num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=32, upscale=4, act_type='prelu')` inline (no basicsr dependency), downloads `realesr-general-x4v3.pth` and `realesr-general-wdn-x4v3.pth` from the Real-ESRGAN v0.2.5.0 release, blends weights `dn = N/100`: `w = dn·w_main + (1-dn)·w_wdn` (as Real-ESRGAN's `--denoise_strength` does), exports ONNX opset 17.
- [ ] **Step 2:** sanity: run onnxruntime on a 704×576 frame grabbed from a live camera, save PNG of output downscaled to 704×576 next to the input; visually check.
- [ ] **Step 3: Commit script; upload models (owner OK).**

### Task 5: Enhancer in the worker

**Files:**
- Create: `backend/src/ai/enhancer.ts`
- Modify: `backend/src/stream/ai-worker.ts` (decode → enhance → letterbox; annotate on enhanced canvas; timing `enhanceMs`)
- Modify: `backend/src/stream/mjpeg-streamer.ts` (pass `enhance: boolean` in `WorkerInitData`)
- Modify: `backend/Dockerfile` (download enhancer model when `FLASH_ENHANCE=on`)
- Test: `backend/src/__tests__/enhancer.test.ts`

**Interfaces:**
- Produces: `enhanceEnabledFor(cameraId: string, env: NodeJS.ProcessEnv): boolean`
- Produces: `downscale4(rgb: Uint8Array, w4: number, h4: number): Uint8ClampedArray` (4×4 box average → RGBA at w4/4 × h4/4)
- Produces: `class Enhancer { static async load(path: string): Promise<Enhancer | null>; enhance(rgba: Uint8ClampedArray, w: number, h: number): Promise<Uint8ClampedArray> }` — returns RGBA at the **same** w×h.
- Ticket photos keep using the raw frame (`msg.jpeg`) this round.

- [ ] **Step 1: Failing tests:**
  - `enhanceEnabledFor('a', {})` false; `{FLASH_ENHANCE:'on', FLASH_ENHANCE_CAMERAS:'a, b'}` → 'a' true, 'c' false; `CAMERAS:'all'` → true; `FLASH_ENHANCE:'off', CAMERAS:'all'` → false.
  - `downscale4` of an 8×4 image whose left 4×4 block is 0 and right block is 200 → 2×1 RGBA `[0,0,0,255, 200,200,200,255]`.
  - `Enhancer.load('/nonexistent.onnx')` resolves `null` (no throw).
- [ ] **Step 2: Run, FAIL. Implement.** Worker: if `enhance` and enhancer loaded, `getImageData` of the decoded frame → `enhance` → `putImageData` on a frame-size canvas that replaces `img` for letterbox, annotate and the encoder; on enhancer error log once per minute and use the raw frame.
- [ ] **Step 3: Run tests PASS; tsc clean.**
- [ ] **Step 4: Commit** `feat(ai): optional AI restoration before YOLO, per camera`.
- [ ] **Step 5 (after merge, owner OK):** `FLASH_ENHANCE=on`, `FLASH_ENHANCE_CAMERAS=<Zelzate id>` (Pi 2) first, `FLASH_ENHANCE_DENOISE=50`, `FLASH_AI_TIMING=1`. Budget: AI fps on that camera stays ≥ 20 (today ~22). If not, try fp16 / `dn` variant; else leave off.

### Task 6: Speed safety gate

**Files:**
- Create: `backend/scripts/speed-ab.ts`

**Interfaces:**
- Consumes: `/api/daily` speed stats and MQTT `krocky/speed`.

- [ ] **Step 1:** script subscribes to `krocky/speed` for N minutes and logs per camera: count of events, mean/median `speedKmh`, share over the limit.
- [ ] **Step 2:** run 30 min with enhancement on for the test camera, then 30 min off (same time window next day or alternating 10-min blocks). Ship on that camera only if mean speed differs < 1 km/h and over-limit share differs < 2 percentage points. Record the numbers in the PR.
- [ ] **Step 3:** repeat per Pi camera before adding it to `FLASH_ENHANCE_CAMERAS`.

(The spec's offline replay is replaced by this live A/B: the worker needs the GPU box, which we cannot run scripts on directly. Same pass/fail thresholds.)
