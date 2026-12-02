#!/usr/bin/env python3
"""CPU video upscale worker using the compact Real-ESRGAN model (realesr-general-x4v3).

Usage:
  python cpu_worker.py                      # Redis worker
  python cpu_worker.py --file in.mp4 out.mp4  # one-off / benchmark
"""

import json
import logging
import os
import signal
import subprocess
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("cpu_worker")

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
REDIS_QUEUE = os.getenv("REDIS_QUEUE", "video:upscale")
UPLOAD_DIR = os.getenv("UPLOAD_DIR", "/opt/upscale/uploads")
OUTPUT_DIR = os.getenv("OUTPUT_DIR", "/opt/upscale/outputs")
MODEL_PATH = os.getenv("MODEL_PATH", "/opt/upscale/models/realesr-general-x4v3.pth")
TARGET_SHORT_SIDE = int(os.getenv("TARGET_SHORT_SIDE", "2160"))
# Caps CPU cost: larger inputs are downscaled to this short side before the 4x model.
MAX_AI_INPUT = int(os.getenv("MAX_AI_INPUT", "720"))
THREADS = int(os.getenv("TORCH_THREADS", str(os.cpu_count() or 4)))
MAX_DURATION = float(os.getenv("MAX_DURATION_SEC", "60"))

running = True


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


def load_model():
    torch.set_num_threads(THREADS)
    state = torch.load(MODEL_PATH, map_location="cpu", weights_only=True)
    state = state.get("params_ema") or state.get("params") or state
    model = SRVGGNetCompact()
    model.load_state_dict(state, strict=True)
    model.eval()
    model = model.to(memory_format=torch.channels_last)
    logger.info(f"Model loaded ({THREADS} threads)")
    return model


def even(n):
    n = int(round(n))
    return n if n % 2 == 0 else n + 1


def probe(path):
    out = subprocess.check_output([
        "ffprobe", "-v", "quiet", "-print_format", "json",
        "-show_format", "-show_streams", path,
    ])
    info = json.loads(out)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    has_audio = any(s["codec_type"] == "audio" for s in info["streams"])
    w, h = int(v["width"]), int(v["height"])

    rotation = int(v.get("tags", {}).get("rotate", 0) or 0)
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            rotation = int(sd["rotation"])
    if abs(rotation) % 180 == 90:
        w, h = h, w

    num, den = (v.get("avg_frame_rate") or v.get("r_frame_rate") or "30/1").split("/")
    fps = float(num) / float(den) if float(den) else 30.0
    if fps <= 0 or fps > 240:
        fps = 30.0
    duration = float(info["format"].get("duration") or v.get("duration") or 0)
    total = int(v.get("nb_frames") or 0) or int(duration * fps) or 1
    return {"w": w, "h": h, "fps": fps, "duration": duration, "frames": total, "audio": has_audio}


def plan_sizes(w, h):
    short = min(w, h)
    pre = min(1.0, MAX_AI_INPUT / short)
    in_w, in_h = even(w * pre), even(h * pre)
    out_scale = TARGET_SHORT_SIDE / min(in_w * 4, in_h * 4)
    out_w, out_h = even(in_w * 4 * out_scale), even(in_h * 4 * out_scale)
    return in_w, in_h, out_w, out_h


@torch.inference_mode()
def upscale_frame(model, frame):
    t = torch.from_numpy(frame).permute(2, 0, 1).unsqueeze(0).float().div_(255.0)
    t = t.contiguous(memory_format=torch.channels_last)
    out = model(t).clamp_(0, 1).mul_(255.0).round_().byte()
    return out.squeeze(0).permute(1, 2, 0).contiguous().numpy()


def upscale_video(model, input_path, output_path, on_progress=None):
    meta = probe(input_path)
    if MAX_DURATION and meta["duration"] > MAX_DURATION:
        raise ValueError(f"Video is {meta['duration']:.0f}s; max allowed is {MAX_DURATION:.0f}s for now")
    in_w, in_h, out_w, out_h = plan_sizes(meta["w"], meta["h"])
    fps = meta["fps"]
    logger.info(
        f"{meta['w']}x{meta['h']} @ {fps:.2f}fps, ~{meta['frames']} frames "
        f"-> AI {in_w}x{in_h}->{in_w*4}x{in_h*4} -> {out_w}x{out_h}"
    )

    decoder = subprocess.Popen([
        "ffmpeg", "-v", "error", "-i", input_path,
        "-vf", f"scale={in_w}:{in_h}:flags=area",
        "-fps_mode", "cfr", "-r", f"{fps}",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ], stdout=subprocess.PIPE)

    enc_cmd = [
        "ffmpeg", "-v", "error", "-y",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{in_w*4}x{in_h*4}", "-r", f"{fps}", "-i", "-",
    ]
    if meta["audio"]:
        enc_cmd += ["-i", input_path, "-map", "0:v", "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-shortest"]
    enc_cmd += [
        "-vf", f"scale={out_w}:{out_h}:flags=lanczos",
        "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p",
        "-map_metadata", "-1", "-movflags", "+faststart", output_path,
    ]
    encoder = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE)

    frame_bytes = in_w * in_h * 3
    done, started, last_report = 0, time.time(), 0.0
    try:
        while running:
            buf = decoder.stdout.read(frame_bytes)
            if len(buf) < frame_bytes:
                break
            frame = np.frombuffer(buf, dtype=np.uint8).reshape(in_h, in_w, 3)
            encoder.stdin.write(upscale_frame(model, frame).tobytes())
            done += 1
            now = time.time()
            if on_progress and now - last_report > 2:
                last_report = now
                per = (now - started) / done
                total = max(meta["frames"], done)
                eta = int(per * (total - done))
                on_progress(done, total, per, eta)
    finally:
        encoder.stdin.close()
        decoder.stdout.close()
        decoder.wait()
        enc_rc = encoder.wait()

    if not running:
        raise RuntimeError("Worker stopped during processing")
    if enc_rc != 0 or done == 0:
        raise RuntimeError(f"Encoding failed (rc={enc_rc}, frames={done})")

    elapsed = time.time() - started
    logger.info(f"Done {done} frames in {elapsed:.0f}s ({elapsed/done:.2f}s/frame)")
    out = probe(output_path)
    return {"width": out["w"], "height": out["h"], "duration": out["duration"],
            "fileSize": os.path.getsize(output_path)}


def run_worker():
    import redis

    r = redis.from_url(REDIS_URL, decode_responses=True)
    model = load_model()

    def publish(job_id, stage, progress, message=""):
        r.publish(f"job:{job_id}:progress", json.dumps(
            {"jobId": job_id, "stage": stage, "progress": round(progress, 2), "message": message}))

    def result(job_id, status, data=None, error=None):
        payload = {"jobId": job_id, "status": status, "timestamp": time.time()}
        if data:
            payload["data"] = data
        if error:
            payload["error"] = error
        r.set(f"job:{job_id}:status", json.dumps(payload), ex=86400)

    logger.info("CPU AI worker waiting for jobs...")
    while running:
        try:
            item = r.brpop(REDIS_QUEUE, timeout=5)
        except redis.ConnectionError:
            logger.warning("Redis unavailable, retrying in 5s")
            time.sleep(5)
            continue
        if not item:
            continue

        job = json.loads(item[1])
        job_id = job["jobId"]
        # Backend restarts can re-dispatch the same job; process each one once.
        if r.exists(f"job:{job_id}:status") or not r.set(f"job:{job_id}:lock", "1", nx=True, ex=6 * 3600):
            logger.info(f"Skipping duplicate job {job_id}")
            continue

        input_path = os.path.join(UPLOAD_DIR, job["inputKey"])
        output_key = job.get("outputKey") or f"output/{job_id}/upscaled.mp4"
        output_path = os.path.join(OUTPUT_DIR, output_key)
        os.makedirs(os.path.dirname(output_path), exist_ok=True)

        def on_progress(done, total, per, eta):
            mins, secs = divmod(eta, 60)
            publish(job_id, "upscaling", min(99, done / total * 100),
                    f"AI upscaling {done}/{total} frames, ~{mins}m {secs}s left")

        try:
            logger.info(f"Job {job_id}: {input_path}")
            publish(job_id, "analyzing", 0, "Analyzing video...")
            data = upscale_video(model, input_path, output_path, on_progress)
            data["outputKey"] = output_key
            result(job_id, "completed", data)
            logger.info(f"Job {job_id} completed: {data['width']}x{data['height']}")
        except Exception as e:
            logger.exception(f"Job {job_id} failed")
            r.delete(f"job:{job_id}:lock")
            result(job_id, "failed", error=str(e)[:500])


def main():
    def stop(*_):
        global running
        running = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    if len(sys.argv) == 4 and sys.argv[1] == "--file":
        model = load_model()
        upscale_video(model, sys.argv[2], sys.argv[3],
                      lambda d, t, per, eta: logger.info(f"{d}/{t} frames, {per:.2f}s/frame, eta {eta}s"))
    else:
        run_worker()


if __name__ == "__main__":
    main()
