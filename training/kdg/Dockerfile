# Labelling + training job for the KdG Komodo (stack flitser-train).
# Build context is training/, so label.py, train.py and truth.json are in reach.
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime
ARG RCLONE_VERSION=1.68.2
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 curl unzip ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL -o /tmp/rclone.zip "https://downloads.rclone.org/v${RCLONE_VERSION}/rclone-v${RCLONE_VERSION}-linux-amd64.zip" \
 && unzip -q /tmp/rclone.zip -d /tmp \
 && install -m 755 "/tmp/rclone-v${RCLONE_VERSION}-linux-amd64/rclone" /usr/local/bin/rclone \
 && rm -rf /tmp/rclone*
RUN pip install --no-cache-dir "ultralytics==8.3.*" "transformers==4.*" timm onnx onnxslim onnxruntime
WORKDIR /app
COPY label.py train.py truth.json ./
COPY kdg/run.sh ./run.sh
RUN chmod +x run.sh
CMD ["/app/run.sh"]
