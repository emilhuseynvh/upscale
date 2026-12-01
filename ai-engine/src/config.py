import os
from dataclasses import dataclass, field
from dotenv import load_dotenv

load_dotenv()


@dataclass
class Config:
    redis_url: str = field(default_factory=lambda: os.getenv("REDIS_URL", "redis://localhost:6379"))
    redis_queue: str = field(default_factory=lambda: os.getenv("REDIS_QUEUE", "video:upscale"))
    redis_result_queue: str = field(default_factory=lambda: os.getenv("REDIS_RESULT_QUEUE", "video:results"))

    s3_endpoint: str = field(default_factory=lambda: os.getenv("S3_ENDPOINT", ""))
    s3_access_key: str = field(default_factory=lambda: os.getenv("S3_ACCESS_KEY", ""))
    s3_secret_key: str = field(default_factory=lambda: os.getenv("S3_SECRET_KEY", ""))
    s3_bucket: str = field(default_factory=lambda: os.getenv("S3_BUCKET", "upscale-videos"))
    s3_region: str = field(default_factory=lambda: os.getenv("S3_REGION", "auto"))

    model_name: str = field(default_factory=lambda: os.getenv("MODEL_NAME", "RealESRGAN_x4plus"))
    model_path: str = field(default_factory=lambda: os.getenv("MODEL_PATH", "models/"))
    target_resolution: int = field(default_factory=lambda: int(os.getenv("TARGET_RESOLUTION", "2160")))
    tile_size: int = field(default_factory=lambda: int(os.getenv("TILE_SIZE", "512")))
    gpu_id: int = field(default_factory=lambda: int(os.getenv("GPU_ID", "0")))

    temp_dir: str = field(default_factory=lambda: os.getenv("TEMP_DIR", "/tmp/upscale"))
    ffmpeg_path: str = field(default_factory=lambda: os.getenv("FFMPEG_PATH", "ffmpeg"))
    ffprobe_path: str = field(default_factory=lambda: os.getenv("FFPROBE_PATH", "ffprobe"))

    max_concurrent_jobs: int = field(default_factory=lambda: int(os.getenv("MAX_CONCURRENT_JOBS", "1")))


config = Config()
