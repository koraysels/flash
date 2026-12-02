"""Export Real-ESRGAN realesr-general-x4v3 as ONNX for the frame enhancer.

One file per denoise strength (FLASH_ENHANCE_DENOISE): the model weights are
blended with the "wdn" (weak denoise) twin the way Real-ESRGAN's
--denoise_strength does. Input and output are RGBA uint8 [1,H,W,4] at the same
size: the 4x result is averaged back to the source size inside the model, on
the GPU, so frame coordinates stay the same and no 4x image crosses to the CPU.
Weights are fp16.

    uvx --with torch --with onnx python -I backend/scripts/export-realesr.py OUT_DIR
"""
import sys
import urllib.request
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F

BASE = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/"
STRENGTHS = (0, 50, 100)


class SRVGGNetCompact(nn.Module):
    """Same layout as basicsr's SRVGGNetCompact, so the official weights load."""

    def __init__(self, num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=32, upscale=4):
        super().__init__()
        self.upscale = upscale
        body = [nn.Conv2d(num_in_ch, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        for _ in range(num_conv):
            body += [nn.Conv2d(num_feat, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        body.append(nn.Conv2d(num_feat, num_out_ch * upscale * upscale, 3, 1, 1))
        self.body = nn.ModuleList(body)
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        out = self.upsampler(out)
        return out + F.interpolate(x, scale_factor=self.upscale, mode="nearest")


class Restore(nn.Module):
    """RGBA uint8 [1,H,W,4] in, RGBA uint8 out at the same size.

    The colour conversion lives in the graph so it runs on the GPU and the
    worker hands canvas bytes straight in: no per-pixel JavaScript loops, and a
    quarter of the bytes crossing to the GPU compared with float32 CHW.
    """

    def __init__(self, sr):
        super().__init__()
        self.sr = sr

    def forward(self, rgba):
        x = rgba[..., :3].permute(0, 3, 1, 2).half() / 255
        y = torch.clamp(F.avg_pool2d(self.sr(x), 4), 0, 1)
        rgb = torch.round(y * 255).to(torch.uint8).permute(0, 2, 3, 1)
        return torch.cat([rgb, rgba[..., 3:]], dim=3)


def weights(name: str, cache: Path) -> dict:
    path = cache / name
    if not path.exists():
        urllib.request.urlretrieve(BASE + name, path)
    state = torch.load(path, map_location="cpu", weights_only=True)
    return state.get("params", state)


def main(out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    main_w = weights("realesr-general-x4v3.pth", out)
    wdn_w = weights("realesr-general-wdn-x4v3.pth", out)
    for strength in STRENGTHS:
        dn = strength / 100
        blended = {k: dn * main_w[k] + (1 - dn) * wdn_w[k] for k in main_w}
        model = SRVGGNetCompact()
        model.load_state_dict(blended, strict=True)
        model = Restore(model.half()).eval()
        dummy = torch.randint(0, 256, (1, 64, 64, 4), dtype=torch.uint8)
        target = out / f"realesr_general_x4v3_dn{strength}_rgba.onnx"
        torch.onnx.export(
            model, dummy, target, opset_version=17, input_names=["rgba"], output_names=["rgba_out"],
            dynamic_axes={"rgba": {1: "height", 2: "width"}, "rgba_out": {1: "height", 2: "width"}},
            dynamo=False,
        )
        print(target, target.stat().st_size)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".")
