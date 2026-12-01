import json
import logging
import os
import signal
import sys
import time
import traceback

import redis

from .config import config
from .storage import Storage
from .upscaler import Upscaler
from .video_processor import VideoProcessor

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger(__name__)


class Worker:
    def __init__(self):
        self.redis = redis.from_url(config.redis_url, decode_responses=True)
        self.storage = Storage()
        self.video_processor = VideoProcessor()
        self.upscaler = Upscaler()
        self.running = True

        signal.signal(signal.SIGTERM, self._shutdown)
        signal.signal(signal.SIGINT, self._shutdown)

    def _shutdown(self, signum, frame):
        logger.info("Shutting down worker...")
        self.running = False

    def _publish_progress(self, job_id: str, stage: str, progress: float, message: str = ""):
        self.redis.publish(
            f"job:{job_id}:progress",
            json.dumps({
                "jobId": job_id,
                "stage": stage,
                "progress": round(progress, 2),
                "message": message,
                "timestamp": time.time(),
            }),
        )

    def _publish_result(self, job_id: str, status: str, data: dict = None, error: str = None):
        result = {
            "jobId": job_id,
            "status": status,
            "timestamp": time.time(),
        }
        if data:
            result["data"] = data
        if error:
            result["error"] = error

        self.redis.lpush(config.redis_result_queue, json.dumps(result))
        self.redis.set(f"job:{job_id}:status", json.dumps(result), ex=86400)

    def process_job(self, job_data: dict):
        job_id = job_data["jobId"]
        input_key = job_data["inputKey"]
        output_key = job_data.get("outputKey", f"output/{job_id}/upscaled.mp4")

        logger.info(f"Processing job {job_id}: {input_key}")
        dirs = self.video_processor.create_work_dir(job_id)

        try:
            self._publish_progress(job_id, "downloading", 0, "Downloading video...")
            input_path = os.path.join(dirs["base"], "input_video")
            self.storage.download(input_key, input_path)
            self._publish_progress(job_id, "downloading", 100, "Download complete")

            self._publish_progress(job_id, "analyzing", 0, "Analyzing video...")
            info = self.video_processor.probe(input_path)
            target_w, target_h = self.upscaler.calculate_target_resolution(
                info.width, info.height
            )
            logger.info(
                f"Video: {info.width}x{info.height} -> {target_w}x{target_h}, "
                f"{info.total_frames} frames @ {info.fps}fps"
            )
            self._publish_progress(job_id, "analyzing", 100, "Analysis complete")

            self._publish_progress(job_id, "extracting", 0, "Extracting frames...")
            frame_count = self.video_processor.extract_frames(
                input_path, dirs["input_frames"], info
            )
            logger.info(f"Extracted {frame_count} frames")
            self._publish_progress(job_id, "extracting", 100, "Frames extracted")

            audio_path = None
            if info.has_audio:
                self._publish_progress(job_id, "extracting_audio", 0, "Extracting audio...")
                ext = "aac" if info.audio_codec == "aac" else "mka"
                audio_path = os.path.join(dirs["audio"], f"audio.{ext}")
                self.video_processor.extract_audio(input_path, audio_path)
                self._publish_progress(job_id, "extracting_audio", 100, "Audio extracted")

            def on_frame_progress(current, total):
                pct = (current / total) * 100
                self._publish_progress(
                    job_id, "upscaling", pct,
                    f"Upscaling frame {current}/{total}",
                )

            self._publish_progress(job_id, "upscaling", 0, "Starting AI upscaling...")
            self.upscaler.upscale_frames(
                dirs["input_frames"], dirs["output_frames"], on_frame_progress
            )
            self._publish_progress(job_id, "upscaling", 100, "Upscaling complete")

            self._publish_progress(job_id, "encoding", 0, "Encoding final video...")
            output_path = os.path.join(dirs["output"], "upscaled.mp4")
            self.video_processor.reassemble_video(
                dirs["output_frames"], audio_path, output_path,
                info, target_w, target_h,
            )
            self._publish_progress(job_id, "encoding", 100, "Encoding complete")

            self._publish_progress(job_id, "uploading", 0, "Uploading result...")
            self.storage.upload(output_path, output_key)
            self._publish_progress(job_id, "uploading", 100, "Upload complete")

            output_info = self.video_processor.probe(output_path)
            self._publish_result(job_id, "completed", {
                "outputKey": output_key,
                "width": output_info.width,
                "height": output_info.height,
                "duration": output_info.duration,
                "fileSize": os.path.getsize(output_path),
            })
            logger.info(f"Job {job_id} completed: {output_key}")

        except Exception as e:
            logger.error(f"Job {job_id} failed: {e}\n{traceback.format_exc()}")
            self._publish_result(job_id, "failed", error=str(e))
        finally:
            self.video_processor.cleanup_work_dir(job_id)

    def run(self):
        logger.info("Worker started, waiting for jobs...")
        self.upscaler.load_model()
        logger.info("Model loaded, ready to process")

        while self.running:
            try:
                result = self.redis.brpop(config.redis_queue, timeout=5)
                if result is None:
                    continue

                _, raw = result
                job_data = json.loads(raw)
                self.process_job(job_data)
            except redis.ConnectionError:
                logger.warning("Redis connection lost, retrying in 5s...")
                time.sleep(5)
            except Exception as e:
                logger.error(f"Worker error: {e}\n{traceback.format_exc()}")
                time.sleep(1)

        logger.info("Worker stopped")


def main():
    worker = Worker()
    worker.run()


if __name__ == "__main__":
    main()
