# Flash — Traffic Monitoring System

Flash monitors road traffic from live camera streams. It detects vehicles using AI, counts them by direction, and measures their speed. You see everything in a web dashboard.

## What it does

- **Pulls live HLS streams** from traffic cameras (supports verkeerscentrum.be and any direct HLS/RTSP URL)
- **Detects vehicles** with a YOLO model on the GPU (`FLASH_MODEL`) — cars, vans, trucks
- **Counts direction** — how many vehicles crossed from line A to line B vs B to A
- **Measures speed** — requires a one-time calibration step that maps camera pixels to real-world metres
- **Flags speeders** — fires a strobe lamp, prints a paper ticket and adds a ticket to the public roll
- **Pi kiosks** — three Raspberry Pi screens show the annotated stream of their camera
- **Live dashboard** — shows the video stream and AI-annotated view side by side

---

## Running locally (development)

### Prerequisites

- Node.js 20+
- pnpm (`npm install -g pnpm`)
- ffmpeg via Homebrew: `brew install ffmpeg`
- A PostgreSQL database (e.g. [Neon](https://neon.tech) — free tier works)

### 1. Clone and install

```bash
git clone <repo>
cd flash
pnpm install
```

### 2. Configure the backend

Create `backend/.env`:

```env
DATABASE_URL=postgresql://user:pass@host/dbname
PORT=3001
```

Run migrations:

```bash
pnpm --filter flash-backend exec prisma migrate deploy
```

Download the YOLOv8n ONNX model:

```bash
mkdir -p backend/models
curl -L -o backend/models/yolov8n.onnx \
  https://github.com/ultralytics/assets/releases/download/v0.0.0/yolov8n.onnx
```

### 3. Configure the frontend (optional — only needed for calibration map)

Create `frontend/.env`:

```env
VITE_GOOGLE_MAPS_API_KEY=your_key_here
```

Get a key at [Google Cloud Console](https://console.cloud.google.com) → Maps JavaScript API + Places API.

### 4. Start everything

```bash
pnpm dev
```

Opens:
- Frontend: http://localhost:5174
- Backend API: http://localhost:3001

---

## Adding your first camera

1. Go to **Cameras** → **Add camera**
2. Paste a stream URL. Supported formats:
   - `https://players.media.verkeerscentrum.be/?name=WEB_1__...` (verkeerscentrum.be player page)
   - `https://hls.media.verkeerscentrum.be/....stream/playlist.m3u8` (direct HLS)
   - Any `.m3u8`, `.m3u`, `rtsp://`, `rtmp://` URL
3. Save. The camera starts capturing within ~30 seconds.

---

## Calibrating for speed measurement

Speed requires knowing how pixels in the camera image correspond to real-world distances. This one-time calibration step sets that up.

1. Go to **Cameras** → **Calibrate** on the camera
2. A snapshot from the live feed loads automatically (or upload a screenshot)
3. Use the map search bar to navigate to the camera location on satellite view
4. Click a recognisable point in the camera image (road marking, lamp post, etc.)
5. Click the **same physical point** on the satellite map
6. Repeat at least 4 times — spread across the frame
7. Set the speed limit and counting line positions
8. Click **Save calibration**

The more calibration pairs you add, and the more spread across the frame they are, the more accurate the speed readings will be.

### Counting lines

Two horizontal lines (A and B) cross the frame. A vehicle is counted when it crosses from one line to the other:
- **A → B** = moving from the upper line to the lower line
- **B → A** = moving from the lower line to the upper line

Set their position as a fraction of frame height (0 = top, 1 = bottom). Default: A at 0.4, B at 0.6.

---

## Dashboard

Each camera card shows:

| Element | What it means |
|---|---|
| **AI active · N fps** | Backend is processing frames, N per second |
| **📺 Live stream** | Smooth HLS video (~30s buffer, no AI overlay) |
| **🤖 AI view** | 2fps annotated frames with bounding boxes and counting lines |
| **Line A → B** | Vehicles counted moving top-to-bottom through the frame |
| **Line B → A** | Vehicles counted moving bottom-to-top |
| **Currently in frame** | Vehicle tags showing class and speed (if calibrated) |

---

## Architecture

Three repos work together. This one is the brain. The two others run on a
Raspberry Pi and only listen to MQTT.

| Repo | Runs on | Does |
|---|---|---|
| `flash` (this one) | GPU box (RTX 4090, Docker via Komodo) | ingest, AI, website, kiosk streams, MQTT publisher |
| `flash-artnet` (`flash-artnet-python`) | FLASH-PI-02 | strobe lamp over Art-Net, `fleet.py` to manage all Pis |
| `flash-ticket-printer` | FLASH-PI-02 | thermal ticket printer on USB |

### System

```mermaid
flowchart LR
  subgraph src[verkeerscentrum.be]
    CAM[(HLS camera streams<br/>SD 704/720x576, 25 fps<br/>Leonard 640x360, 15 fps)]
  end

  subgraph box[GPU box · Docker stack 'flash']
    ING[Ingest per camera<br/>ffmpeg → JPEG frames<br/>stall watchdog 30 s]
    AI[AI worker thread<br/>YOLO ONNX on CUDA<br/>track · count · speed<br/>best ticket photo]
    ENC[Annotated encoder<br/>NVENC H.264 → HLS<br/>boxes drawn in]
    API[Fastify API + Socket.io<br/>nginx in front]
    DB[(Postgres<br/>cameras · daily counts<br/>tickets · settings)]
    PUB[MQTT publisher]
  end

  subgraph broker[MQTT broker on the GPU box]
    T1[[krocky/speed]]
    T2[[krocky/ticket]]
    T3[[flash/settings<br/>retained]]
    T4[[flash/fired]]
  end

  subgraph pi2[FLASH-PI-02]
    STR[strobe.service<br/>Art-Net → BOTEX lamp]
    PRN[flash-ticket-printer<br/>USB thermal 80 mm]
  end

  subgraph kiosks[FLASH-PI-01/02/03]
    K[Chromium kiosk<br/>loader → /display/FLASH-PI-0X]
  end

  WEB[Browser<br/>/ = public ticket roll<br/>/admin = dashboard]

  CAM --> ING --> AI --> ENC --> API
  AI --> DB
  AI --> PUB
  PUB --> T1 & T2 & T3
  T1 --> STR
  T3 --> STR
  STR --> T4
  T2 --> PRN
  T4 --> PRN
  T4 --> API
  API --> K
  API --> WEB
  DB --> API
```

### One speeder, from camera to paper

The kiosk screens run about `hlsLatency` seconds (default 8) behind real time,
because HLS buffers. Everything that the public sees (lamp, paper, live
ticket on the website) is lined up with **the screen**, not with the moment
the AI measured the speed.

```mermaid
sequenceDiagram
  autonumber
  participant AI as AI worker (box)
  participant BE as Backend (box)
  participant MQ as MQTT broker
  participant ST as Strobe (Pi 2)
  participant PR as Printer (Pi 2)
  participant WB as Website / ticket roll

  AI->>BE: speed confident for track (ts)
  BE->>MQ: krocky/speed {feed, trackId, speedKmh, maxSpeedKmh, ts, hls_latency_s}
  MQ->>ST: speed event
  Note over ST: over the limit? dedup per (feed, trackId)?<br/>schedule fire_at = ts + hls_latency_s
  AI->>BE: best photo of that car (track ends)
  BE->>BE: crop + save Ticket row (DB)
  BE->>MQ: krocky/ticket {... + snapshot} (only if Tickets = Aan)
  MQ->>PR: ticket, rendered right away and HELD
  Note over BE: live ticket HELD until flash/fired<br/>or fire_at + 3 s
  ST->>ST: fire_at reached, cooldown check
  ST->>MQ: flash/fired {feed, trackId, lamp}
  Note over ST: lamp lights only if Flits = Aan
  MQ->>PR: fired → print the held ticket now
  MQ->>BE: fired → release live ticket
  BE->>WB: socket: new ticket (same moment)
```

### The rules

**Speeder.** `speedKmh > maxSpeedKmh` of that camera. A camera without a
limit (not calibrated) never flashes and never makes a ticket.

**Strobe (`flash-artnet/strobe_service.py`).**
1. Ignore the event if the speed is not over the limit.
2. Ignore the same `(feed, trackId)` again within `dedupWindow` seconds.
3. Schedule the flash at `ts + hls_latency_s`, so it hits when the car is on screen.
4. At that moment, skip it if the last flash was less than `cooldown` seconds ago.
   This is the photosensitivity guard (< 3 flashes/s); the Pi enforces the
   limits itself, whatever the website sends.
5. Publish `flash/fired`. Light the lamp only if `flashEnabled`.

**Printer (`flash-ticket-printer`).** Prints one ticket per `flash/fired`
that has a ticket waiting. A ticket whose flash never comes (cooldown skip)
is dropped after `PRINT_HOLD_S` (60 s). Also capped at `PRINT_MAX_PER_MIN`.
`PRINT_ON_FLASH=0` brings back print-on-arrival.

**Website ticket roll (`/`).** Every speeder gets a virtual ticket, always,
whatever the switches say. It is stored at once and pushed live on
`flash/fired`, or 3 s after the flash was due if no flash comes.

### Switches (admin → Strobo & tickets)

Both switches travel to the Pi in the retained `flash/settings` message; the
strobe confirms with `flash/settings/applied` (shown as "Toegepast door Pi 2").

| Flits | Tickets printen | Lamp | Paper | Website roll |
|---|---|---|---|---|
| Aan | Aan | yes | yes, with the flash | yes, with the flash |
| Aan | Uit | yes | no | yes, with the flash |
| Uit | Aan | no | yes, at the moment the flash would be | yes, same moment |
| Uit | Uit | no | no | yes, same moment |

### MQTT topics

| Topic | From → to | Retained | Payload |
|---|---|---|---|
| `krocky/speed` | backend → strobe | no | speed event, see `docs/mqtt-speed-format.md` |
| `krocky/ticket` | backend → printer | no | speed event + `snapshot` (base64 JPEG crop) |
| `flash/settings` | backend → strobe | yes | `{rev, flashSpeed, flashLevel, flashDuration, cooldown, dedupWindow, flashEnabled}` |
| `flash/settings/applied` | strobe → backend | yes | `{rev, ok, appliedAt}` |
| `flash/fired` | strobe → printer, backend | no | `{feed, trackId, speedKmh, at, lamp}` |

### The Pis

| Pi | Roles | Kiosk shows |
|---|---|---|
| FLASH-PI-01 | kiosk | slot camera set in the dashboard |
| FLASH-PI-02 | kiosk, strobe, ticket-printer | idem |
| FLASH-PI-03 | kiosk | idem |

Addresses (Tailscale IPs, public host) are not in this repo. They live in
local, untracked files: `fleet.local.toml` in `flash-artnet`, and
`~/FLASH/kiosk.env` on each Pi.

Manage them from `flash-artnet-python`: `uv run fleet.py status`,
`uv run fleet.py deploy strobe`, `uv run fleet.py deploy ticket-printer`.
The kiosk (`~/FLASH/flash-kiosk/deploy/kiosk.sh`) is not deployed by fleet;
Pi 3 has a local fix in it.

**Kiosk path.** Chromium opens a local loader
(`http://127.0.0.1:8099/loader.html`) that shows black until the site is
reachable, then loads `/display/FLASH-PI-0X` in an iframe.

**Network: Tailscale first, Cloudflare as fallback.** `kiosk.sh` gives the
loader two URLs, best first: `http://<server-tailscale-ip>:8080/display/…`
over Tailscale, which runs direct over the LAN, and
`https://<public-host>/display/…` through the Cloudflare tunnel. On
the Pis a 2 s HLS segment took about 0.3 s over Tailscale and 3 to 8 s through
Cloudflare, so the player never got a buffer and the stream stuttered.

If Tailscale fails two checks in a row (about 6 s), the loader switches
straight to Cloudflare. The old picture stays up until then, so the screen
does not go black in between. It moves back to Tailscale only after ten good
checks in a row (about 30 s), which stops a flaky link from making it bounce.
With both down the screen is black, and it shows whichever comes back first.

Both come from `KIOSK_BASES` in `~/FLASH/kiosk.env` on the Pi, e.g.
`KIOSK_BASES="http://<server-tailscale-ip>:8080/display/ https://<public-host>/display/"`.
The code is in the `flash-artnet` repo: `deploy/kiosk.sh` and `deploy/loader.html`.
annotated HLS stream of the camera assigned to the slot. The dashboard
"Systeemstatus" shows per Pi whether the page is alive (heartbeat) and
streaming (segment fetches).

**Black screens after a reboot.** nginx serves `index.html` with
`Cache-Control: no-cache` and returns 404 for a missing `/assets/` file, so a
kiosk can no longer start an old build. If a screen is black while the Pi is
online anyway: kill `kiosk.sh` and Chromium, `rm -rf ~/.cache/chromium`, start
`kiosk.sh` again (or reboot).

### Rolling back

- Restore tags on `main`: `stable-2026-12-02-pre-enhance` is the last
  known-good state before the frame-enhancement work. Redeploy a tag from
  Komodo, or `git revert` and push (`main` auto-deploys).
- Detection model: `FLASH_MODEL` in the Komodo stack env.
- Printer timing: `PRINT_ON_FLASH=0` in the printer's `.env`.
- Lamp: the Flits switch. Tickets: the Tickets switch.

### Own detection models

We fine-tune our own YOLO on frames from our own cameras, day and infrared
night. Stock COCO models find almost no cars on the night picture. You pick
the model name yourself (lowercase, digits and `_`, e.g. `krocky_v2`), and the
same name shows up in five places:

| Where | What |
|---|---|
| ONNX file | `<name>.onnx` in the models volume `flash_flash_models` |
| GitHub release | `https://github.com/koraysels/flash/releases/download/<tag>/<name>.onnx` |
| `backend/src/ai/models.ts` | registry entry: file, `numClasses`, `classMap`, `url`, `dynamic: true` |
| `backend/Dockerfile` | `case` line, so a fresh volume downloads the file on first start |
| Komodo `flash` stack env | `FLASH_MODEL=<name>` picks the model |

```mermaid
flowchart LR
  C[1 Collect<br/>flash-collect] --> L[2 Label<br/>label.py] --> V[3 Check labels<br/>human sample]
  V --> T[4 Train<br/>train.py] --> E[5 Compare<br/>vs live model] --> R[6 Release<br/>GitHub asset]
  R --> P[7 Register<br/>PR: models.ts + Dockerfile] --> S[8 Switch<br/>FLASH_MODEL]
```

1. Collect. Komodo stack `flash-collect` saves a frame per camera every
   ~20 s to volume `flash_train_data`, under `/data/frames/<camera>/<YYYYMMDD>/`.
   It keeps running, so each round has more frames to work with. Older frames
   are in the `training-data` release (`extra-frames.tar`).
2. Label. `training/label.py` runs as a one-shot job in Komodo stack
   `flash-train` on the GPU box. Daytime frames get YOLO11x plus RT-DETR-x,
   night frames OWLv2-large, and the boxes are filtered on score per class,
   size, aspect and containment. Empty `/data/dataset/labels` first: the script
   skips frames that already have a label, so old mistakes would stick. The
   newest 15% of each camera becomes the validation set.
3. Check labels. Someone counts the real cars on a random sample of frames.
   In round 1 the labels scored 98% precision and 95% recall; the misses were
   big trucks, after which the day max-area filter went up to 25%.
4. Train. `training/train.py` fine-tunes yolov8m from COCO at imgsz 736 with
   two classes, `car` and `truck`, and exports a dynamic-input ONNX. On WSL
   `PIN_MEMORY` has to be off or CUDA host allocation runs out of memory.
   Live detection keeps using the same GPU while it trains.
5. Compare. Run the new and the live model on the validation split (mAP50
   per class) and on the hand-checked frames (cars found out of cars present,
   day and night apart, conf 0.45). In round 1 stock yolov8m found 26% and
   `yolov8m_flash` 92%.
6. Release. Upload `<name>.onnx` to a GitHub release on this repo, with a tag
   like `v0.3.0-models`. Don't replace a file the live backend downloads.
7. Register. Open a PR that adds the `models.ts` entry and the `Dockerfile`
   line. Merging it changes nothing live.
8. Switch. Set `FLASH_MODEL=<name>` in the Komodo `flash` stack env and
   redeploy, then keep an eye on the AI fps and the counts. Start from the raw
   env value: it contains Komodo variable refs such as `[[FLASH_PASSWORD]]`,
   and rewriting it from the resolved values breaks the login.

To roll back, set `FLASH_MODEL` to the previous name and redeploy. Old models
stay in the volume and in their release, so it is one restart.

| Model | What | Where |
|---|---|---|
| `yolov8m_native` | stock COCO yolov8m, dynamic input | release `v0.2.0-models` |
| `yolov8m_flash` | round 1, own day and night frames, 2 classes | models volume only |

### Key files

```
backend/src/
  index.ts                 Fastify + Socket.io + MQTT startup
  stream/
    mjpeg-streamer.ts      per camera: ffmpeg ingest, stall watchdog, worker, events, tickets
    ai-worker.ts           worker thread: decode → YOLO → track → count → speed → annotate
    annotated-encoder.ts   annotated frames → NVENC H.264 → HLS for the kiosks
    snapshot.ts            ticket photo crop
    extractor.ts           verkeerscentrum player URL → HLS URL
  ai/
    detector.ts            YOLO ONNX (CUDA, CPU fallback)
    models.ts              FLASH_MODEL registry
    tracker.ts             Kalman tracker
  analysis/                homography, counting lines, speed, trap speed (A→B)
  mqtt/publisher.ts        shared MQTT client, krocky/speed + krocky/ticket
  flash/                   strobe settings + switches (DB → flash/settings)
  tickets/
    store.ts               ticket rows, live push to the roll
    timing.ts              hold live tickets until flash/fired
  routes/cameras.ts        REST, HLS proxy, health, daily history

frontend/src/pages/
  Tickets.tsx              public ticket roll on /
  Dashboard.tsx            /admin overview + Systeemstatus
  Flash.tsx                /admin/flash: Strobo & tickets
  History.tsx              /admin/history
  PiDisplay.tsx            /display/:slug, the kiosk page
  CameraCalibrate.tsx      homography + counting lines
frontend/nginx.conf        SPA + API proxy + cache headers
```

---

## Production (Docker)

```bash
docker compose up --build
```

Set environment variables in `backend/.env`. The frontend Dockerfile builds a static bundle served by nginx.

The model is downloaded automatically during the Docker build.

---

## Deploying with Komodo (NVIDIA GPU server)

Flash ships with a Docker Compose setup designed for Komodo + Traefik. The backend runs ONNX inference via the CUDA execution provider; it falls back to CPU if no GPU is present.

### Prerequisites on the target server

**1. NVIDIA Container Toolkit**

```bash
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list | \
  sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' | \
  sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt-get update && sudo apt-get install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
```

On WSL2, also generate CDI specs after installing the toolkit:

```bash
sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml
```

Verify GPU passthrough works:

```bash
docker run --rm --gpus all nvidia/cuda:12.8.0-base-ubuntu22.04 nvidia-smi
```

### Accessing Flash via Tailscale

With the default compose setup Flash binds to port 80 on the host. Once deployed, open `http://<ryzen-tailscale-ip>` from any device on your Tailscale network.

To use a different port set `FLASH_PORT` in the Stack environment, e.g. `FLASH_PORT=3000`.

### Setting up Komodo

**1. Run Komodo Core** (the management UI — can be on the same server)

```yaml
# ~/komodo/compose.yaml
services:
  komodo:
    image: ghcr.io/moghtech/komodo/core:latest
    restart: unless-stopped
    depends_on:
      - mongo
    ports:
      - 9120:9120
    env_file: ./core.env
    volumes:
      - repo-cache:/repo-cache

  mongo:
    image: mongo
    restart: unless-stopped
    volumes:
      - mongo-data:/data/db
    environment:
      MONGO_INITDB_ROOT_USERNAME: admin
      MONGO_INITDB_ROOT_PASSWORD: changeme

volumes:
  repo-cache:
  mongo-data:
```

```
# ~/komodo/core.env
KOMODO_DATABASE_ADDRESS=mongodb://admin:changeme@mongo:27017
KOMODO_PASSKEY=pick-a-strong-passkey
KOMODO_JWT_SECRET=pick-a-jwt-secret
```

```bash
cd ~/komodo && docker compose up -d
```

Open `http://<server-ip>:9120` and create your admin account.

**2. Run Komodo Periphery** on each managed server

```yaml
# ~/komodo-periphery/compose.yaml
services:
  periphery:
    image: ghcr.io/moghtech/komodo/periphery:latest
    restart: unless-stopped
    ports:
      - 8120:8120
    env_file: ./periphery.env
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /proc:/proc
      - stacks:/stacks

volumes:
  stacks:
```

```
# ~/komodo-periphery/periphery.env
PERIPHERY_PASSKEY=same-passkey-as-core
PERIPHERY_ROOT_DIRECTORY=/stacks
```

```bash
cd ~/komodo-periphery && docker compose up -d
```

### Deploying Flash as a Komodo Stack

1. In the Komodo UI go to **Servers** → **New Server**, set address to `http://<server-ip>:8120` and the passkey.
2. Go to **Stacks** → **New Stack** and configure:
   - **Server**: the server you just added
   - **Repo**: this repository's URL
   - **Branch**: `main`
   - **Compose file path**: `docker-compose.yml`
3. Under **Environment** add:
   ```
   DATABASE_URL=postgresql://user:pass@host/dbname
   FLASH_DOMAIN=flash.yourdomain.com
   NODE_ENV=production
   VITE_GOOGLE_MAPS_API_KEY=        # optional
   ```
4. Click **Deploy**. Komodo clones the repo, builds both images on the server, and starts the stack.

The backend image is built from `nvidia/cuda:12.8.0-cudnn-runtime-ubuntu22.04` and uses the CUDA execution provider for ONNX inference. GPU utilisation should be visible in `nvidia-smi` while a camera is active.

### Automatic deploys on push

Komodo can redeploy the stack automatically whenever you push to `main`.

**1. Enable webhook in Komodo**

In the Stack settings, open the **Webhooks** tab. Komodo shows you a generated URL in this format:

```
https://<komodo-core-url>/listener/github/<stack-id>?secret=<webhook-secret>
```

Copy that URL and the secret.

**2. Add the webhook in GitHub**

Go to your repo → **Settings** → **Webhooks** → **Add webhook**:

| Field | Value |
|---|---|
| Payload URL | the URL from Komodo |
| Content type | `application/json` |
| Secret | the secret from Komodo |
| Events | Just the **push** event |

**3. Enable auto-redeploy on the Stack**

In the Stack settings, turn on **Auto redeploy**. Komodo will trigger a `docker compose up --build --pull` on every push to the configured branch.

**What happens on each push:**
1. GitHub sends a webhook to Komodo Core (on the VPS)
2. Komodo Core instructs the Periphery on the Ryzen machine
3. Periphery pulls the latest commit, rebuilds both images, and restarts the stack
4. Logs are visible live in the Komodo UI under the Stack's **Logs** tab

**Tip:** if a deploy breaks the app, the **Stack** page has a one-click **Redeploy** that lets you pick any previous commit to roll back to.

---

## Known limitations / next steps

- Speed measurement requires calibration — uncalibrated cameras show "calibrate for speed" in the dashboard
- The YOLOv8n model is fast but small — upgrade to YOLOv8s or YOLOv8m for better accuracy in difficult conditions
- No persistent traffic event storage UI yet (data is stored in `TrafficEvent` table but not shown)
- verkeerscentrum.be HLS segments are ~9s long → ~30s buffering before smooth playback starts
