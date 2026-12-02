"""Export realesr-general-x4v3 (.pth) to ONNX. The same file serves the browser (WebGPU) and the CPU worker.

Usage: python export_onnx.py realesr-general-x4v3.pth realesr-general-x4v3.onnx
Needs: torch, onnx, onnxruntime, numpy
"""

import os
import sys

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


class SRVGGNetCompact(nn.Module):
    def __init__(self, num_feat=64, num_conv=32, upscale=4):
        super().__init__()
        self.upscale = upscale
        body = [nn.Conv2d(3, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        for _ in range(num_conv):
            body += [nn.Conv2d(num_feat, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        body.append(nn.Conv2d(num_feat, 3 * upscale * upscale, 3, 1, 1))
        self.body = nn.ModuleList(body)
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        out = self.upsampler(out)
        return out + F.interpolate(x, scale_factor=self.upscale, mode="nearest")


src, dst = sys.argv[1], sys.argv[2]
state = torch.load(src, map_location="cpu", weights_only=True)
state = state.get("params_ema") or state.get("params") or state
model = SRVGGNetCompact()
model.load_state_dict(state, strict=True)
model.eval()

torch.onnx.export(
    model,
    torch.rand(1, 3, 64, 64),
    dst,
    input_names=["input"],
    output_names=["output"],
    dynamic_axes={"input": {2: "h", 3: "w"}, "output": {2: "H", 3: "W"}},
    opset_version=17,
    dynamo=False,
)

import onnxruntime as ort  # noqa: E402

sess = ort.InferenceSession(dst, providers=["CPUExecutionProvider"])
x = torch.rand(1, 3, 48, 80)
with torch.inference_mode():
    ref = model(x).numpy()
got = sess.run(None, {"input": x.numpy()})[0]
print("shape", got.shape, "max abs diff", float(np.abs(ref - got).max()))
print("size MB", round(os.path.getsize(dst) / 1e6, 2))
