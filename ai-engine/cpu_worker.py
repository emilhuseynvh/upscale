#!/usr/bin/env python3
"""CPU video upscale worker using the compact Real-ESRGAN model (realesr-general-x4v3, ONNX).

Usage:
  python cpu_worker.py                        # Redis worker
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
import onnxruntime as ort

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("cpu_worker")

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
REDIS_QUEUE = os.getenv("REDIS_QUEUE", "video:upscale")
UPLOAD_DIR = os.getenv("UPLOAD_DIR", "/opt/upscale/uploads")
OUTPUT_DIR = os.getenv("OUTPUT_DIR", "/opt/upscale/outputs")
MODEL_PATH = os.getenv("MODEL_PATH", "/opt/upscale/models/realesr-general-x4v3.onnx")
TARGET_SHORT_SIDE = int(os.getenv("TARGET_SHORT_SIDE", "2160"))
# AI time grows with input pixels, and 4x of 540p is exactly 4K: anything larger would be computed and thrown away.
MAX_AI_INPUT = int(os.getenv("MAX_AI_INPUT", str(TARGET_SHORT_SIDE // 4)))
THREADS = int(os.getenv("ORT_THREADS", str(os.cpu_count() or 4)))
MAX_DURATION = float(os.getenv("MAX_DURATION_SEC", "60"))

running = True


def load_model():
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    session = ort.InferenceSession(MODEL_PATH, opts, providers=["CPUExecutionProvider"])
    logger.info(f"Model loaded ({THREADS} threads)")
    return session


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

    # Untagged video is BT.601 when SD and BT.709 when HD; ffmpeg alone would assume 601 for both.
    tagged = v.get("color_space")
    if tagged in ("bt709", "bt2020nc", "smpte170m", "bt470bg"):
        matrix = {"smpte170m": "bt601", "bt470bg": "bt601", "bt2020nc": "bt2020"}.get(tagged, "bt709")
    else:
        matrix = "bt709" if min(w, h) >= 720 else "bt601"

    return {"w": w, "h": h, "fps": fps, "duration": duration, "frames": total,
            "audio": has_audio, "matrix": matrix}


def plan_sizes(w, h):
    short = min(w, h)
    pre = min(1.0, MAX_AI_INPUT / short)
    in_w, in_h = even(w * pre), even(h * pre)
    out_scale = TARGET_SHORT_SIDE / min(in_w * 4, in_h * 4)
    out_w, out_h = even(in_w * 4 * out_scale), even(in_h * 4 * out_scale)
    return in_w, in_h, out_w, out_h


def upscale_frame(session, frame):
    x = np.ascontiguousarray(frame.transpose(2, 0, 1)[None], dtype=np.float32) / 255.0
    out = session.run(None, {"input": x})[0][0]
    out = np.clip(out * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return np.ascontiguousarray(out.transpose(1, 2, 0))


def upscale_video(session, input_path, output_path, on_progress=None):
    meta = probe(input_path)
    if MAX_DURATION and meta["duration"] > MAX_DURATION:
        raise ValueError(f"Video is {meta['duration']:.0f}s; cloud processing supports up to {MAX_DURATION:.0f}s")
    in_w, in_h, out_w, out_h = plan_sizes(meta["w"], meta["h"])
    fps = meta["fps"]
    logger.info(
        f"{meta['w']}x{meta['h']} @ {fps:.2f}fps, ~{meta['frames']} frames "
        f"-> AI {in_w}x{in_h}->{in_w*4}x{in_h*4} -> {out_w}x{out_h}"
    )

    decoder = subprocess.Popen([
        "ffmpeg", "-v", "error", "-i", input_path,
        "-vf", f"scale={in_w}:{in_h}:flags=area:in_color_matrix={meta['matrix']}:out_range=pc",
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
        "-vf", f"scale={out_w}:{out_h}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p",
        "-c:v", "libx264", "-preset", "medium", "-crf", "17",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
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
            encoder.stdin.write(upscale_frame(session, frame).tobytes())
            done += 1
            now = time.time()
            if on_progress and now - last_report > 2:
                last_report = now
                per = (now - started) / done
                total = max(meta["frames"], done)
                on_progress(done, total, per, int(per * (total - done)))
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

    r = redis.from_url(REDIS_URL, decode_responses=True, socket_timeout=30)
    session = load_model()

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
        except redis.TimeoutError:
            # An idle queue: newer redis-py raises instead of returning None.
            continue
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
            publish(job_id, "upscaling", min(99, done / total * 100), json.dumps(
                {"done": done, "total": total, "etaSec": eta}))

        try:
            logger.info(f"Job {job_id}: {input_path}")
            publish(job_id, "upscaling", 0, "")
            data = upscale_video(session, input_path, output_path, on_progress)
            data["outputKey"] = output_key
            result(job_id, "completed", data)
            logger.info(f"Job {job_id} completed: {data['width']}x{data['height']}")
        except Exception as e:
            r.delete(f"job:{job_id}:lock")
            if not running:
                # Interrupted by a restart/deploy: hand the job back so it resumes instead of failing.
                r.rpush(REDIS_QUEUE, item[1])
                logger.info(f"Job {job_id} requeued after shutdown")
            else:
                logger.exception(f"Job {job_id} failed")
                result(job_id, "failed", error=str(e)[:500])


def main():
    def stop(*_):
        global running
        running = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    if len(sys.argv) == 4 and sys.argv[1] == "--file":
        session = load_model()
        upscale_video(session, sys.argv[2], sys.argv[3],
                      lambda d, t, per, eta: logger.info(f"{d}/{t} frames, {per:.2f}s/frame, eta {eta}s"))
    else:
        run_worker()


if __name__ == "__main__":
    main()
