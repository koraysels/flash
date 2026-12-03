FROM nvidia/cuda:12.8.0-cudnn-runtime-ubuntu22.04

# Node.js 22 + jellyfin-ffmpeg7 (a modern, NVENC-enabled standalone ffmpeg build —
# NOT the media server; installs only ffmpeg/ffprobe under /usr/lib/jellyfin-ffmpeg)
# + openssl for Prisma. Distro ffmpeg (4.4) lacks -fps_mode and has weaker NVENC.
RUN apt-get update && apt-get install -y --no-install-recommends \
      curl gnupg ca-certificates openssl python-is-python3 fonts-dejavu-core \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg \
    && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/ubuntu jammy main" > /etc/apt/sources.list.d/jellyfin.list \
    && apt-get update && apt-get install -y --no-install-recommends jellyfin-ffmpeg7 \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@9

# Download onnxruntime-node's CUDA 12 execution-provider binaries (not bundled in
# the npm package — too large for the registry). Without this the backend silently
# runs ONNX on CPU and the requested 'cuda' provider crashes/falls back.
ENV ONNXRUNTIME_NODE_INSTALL=cuda12

# NVENC (h264_nvenc) needs the `video` driver capability; the CUDA base only sets compute,utility.
ENV NVIDIA_DRIVER_CAPABILITIES=all
ENV NVIDIA_VISIBLE_DEVICES=all

WORKDIR /app

# Workspace manifests — all three needed for pnpm workspace resolution
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

# Install backend deps only (frontend skipped)
RUN pnpm install --frozen-lockfile --filter flash-backend

# Source + assets
COPY backend/src ./backend/src
COPY backend/tsconfig.json ./backend/
COPY backend/prisma ./backend/prisma

# Generate Prisma client for debian-openssl-3.0.x (already in binaryTargets)
RUN pnpm --filter flash-backend exec prisma generate

WORKDIR /app/backend

EXPOSE 3001

# models/ is a named volume. Download the FLASH_MODEL-selected onnx on first start
# if absent (inline so no extra files need copying), then migrate and start.
# DATABASE_URL must be set at runtime. Default model = the custom traffic_detector.
CMD ["sh", "-c", "\
  M=\"${FLASH_MODEL:-traffic_detector}\"; \
  case \"$M\" in \
    yolov8s) U=\"https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8s.onnx\"; F=yolov8s.onnx;; \
    yolov8s_native) U=\"https://github.com/koraysels/flash/releases/download/v0.2.0-models/yolov8s_native.onnx\"; F=yolov8s_native.onnx;; \
    yolov8m_native) U=\"https://github.com/koraysels/flash/releases/download/v0.2.0-models/yolov8m_native.onnx\"; F=yolov8m_native.onnx;; \
    yolov8m_flash) U=\"\"; F=yolov8m_flash.onnx;; \
    yolov8m) U=\"https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8m.onnx\"; F=yolov8m.onnx;; \
    *) U=\"https://github.com/koraysels/flash/releases/download/v0.1.0-models/traffic_detector.onnx\"; F=traffic_detector.onnx;; \
  esac; \
  mkdir -p models; \
  [ -f \"models/$F\" ] || [ -z \"$U\" ] || curl -fsSL -o \"models/$F\" \"$U\"; \
  if [ \"$FLASH_ENHANCE\" = on ]; then for d in 0 50 100; do E=realesr_general_x4v3_dn${d}_rgba.onnx; \
    [ -f \"models/$E\" ] || curl -fsSL -o \"models/$E\" \"https://github.com/koraysels/flash/releases/download/v0.2.0-models/$E\" || echo \"[enhance] $E missing\"; done; fi; \
  echo \"[model] using $F\"; \
  pnpm exec prisma migrate deploy && \
  pnpm exec tsx src/index.ts"]
