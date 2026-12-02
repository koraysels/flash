# GPU image for labelling and fine-tuning (flash-train Komodo stack).
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir ultralytics==8.3.* transformers==4.* timm onnx onnxslim onnxruntime
WORKDIR /app
COPY label.py train.py ./
