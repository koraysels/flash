# Labelling + training job for the KdG Komodo (stack flitser-train).
# Build context is training/, so label.py, train.py, eval.py and truth.json are in reach.
FROM pytorch/pytorch:2.9.1-cuda12.8-cudnn9-runtime
ARG RCLONE_VERSION=1.68.2
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 curl unzip ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL -o /tmp/rclone.zip "https://downloads.rclone.org/v${RCLONE_VERSION}/rclone-v${RCLONE_VERSION}-linux-amd64.zip" \
 && unzip -q /tmp/rclone.zip -d /tmp \
 && install -m 755 "/tmp/rclone-v${RCLONE_VERSION}-linux-amd64/rclone" /usr/local/bin/rclone \
 && rm -rf /tmp/rclone*
# rfdetr needs transformers 5; OWLv2 runs on it too. onnxruntime-gpu times the exports;
# 1.23 is the last line built for CUDA 12 (newer ones look for CUDA 13 libraries).
RUN pip install --no-cache-dir "ultralytics==8.4.*" "rfdetr==1.12.*" "transformers>=5.1,<6" ensemble-boxes timm \
      onnx onnxslim "onnxruntime-gpu==1.23.*"
WORKDIR /app
COPY label.py train.py eval.py truth.json ./
COPY kdg/run.sh ./run.sh
RUN chmod +x run.sh
CMD ["/app/run.sh"]
