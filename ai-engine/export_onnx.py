"""Export realesr-general-x4v3 to ONNX for in-browser (WebGPU) inference.

Usage: python export_onnx.py [out.onnx]
"""

import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cpu_worker import load_model  # noqa: E402

out_path = sys.argv[1] if len(sys.argv) > 1 else "realesr-general-x4v3.onnx"

model = load_model().to(memory_format=torch.contiguous_format)
dummy = torch.rand(1, 3, 64, 64)

torch.onnx.export(
    model,
    dummy,
    out_path,
    input_names=["input"],
    output_names=["output"],
    dynamic_axes={"input": {2: "h", 3: "w"}, "output": {2: "H", 3: "W"}},
    opset_version=17,
    dynamo=False,
)

import onnxruntime as ort  # noqa: E402

sess = ort.InferenceSession(out_path, providers=["CPUExecutionProvider"])
x = torch.rand(1, 3, 48, 80)
ref = model(x).detach().numpy()
got = sess.run(None, {"input": x.numpy()})[0]
print("shape", got.shape, "max abs diff", float(np.abs(ref - got).max()))
print("size MB", round(os.path.getsize(out_path) / 1e6, 2))
