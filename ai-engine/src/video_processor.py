from __future__ import annotations

import json
import os
import shutil
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from .config import config


@dataclass
class VideoInfo:
    width: int
    height: int
    fps: float
    duration: float
    codec: str
    has_audio: bool
    audio_codec: Optional[str]
    total_frames: int
    bitrate: int


class VideoProcessor:
    def __init__(self):
        self.ffmpeg = config.ffmpeg_path
        self.ffprobe = config.ffprobe_path

    def probe(self, input_path: str) -> VideoInfo:
        cmd = [
            self.ffprobe, "-v", "quiet",
            "-print_format", "json",
            "-show_format", "-show_streams",
            input_path
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, check=True)
        data = json.loads(result.stdout)

        video_stream = next(
            (s for s in data["streams"] if s["codec_type"] == "video"), None
        )
        if not video_stream:
            raise ValueError("No video stream found")

        audio_stream = next(
            (s for s in data["streams"] if s["codec_type"] == "audio"), None
        )

        fps_parts = video_stream.get("r_frame_rate", "30/1").split("/")
        fps = float(fps_parts[0]) / float(fps_parts[1]) if len(fps_parts) == 2 else float(fps_parts[0])

        duration = float(data["format"].get("duration", 0))
        total_frames = int(float(video_stream.get("nb_frames", duration * fps)))

        return VideoInfo(
            width=int(video_stream["width"]),
            height=int(video_stream["height"]),
            fps=fps,
            duration=duration,
            codec=video_stream["codec_name"],
            has_audio=audio_stream is not None,
            audio_codec=audio_stream["codec_name"] if audio_stream else None,
            total_frames=total_frames,
            bitrate=int(data["format"].get("bit_rate", 0)),
        )

    def extract_frames(self, input_path: str, output_dir: str, info: VideoInfo) -> int:
        os.makedirs(output_dir, exist_ok=True)
        cmd = [
            self.ffmpeg, "-i", input_path,
            "-qscale:v", "1", "-qmin", "1",
            "-vsync", "0",
            os.path.join(output_dir, "frame_%08d.png")
        ]
        subprocess.run(cmd, capture_output=True, check=True)
        return len([f for f in os.listdir(output_dir) if f.endswith(".png")])

    def extract_audio(self, input_path: str, output_path: str) -> str:
        os.makedirs(os.path.dirname(output_path), exist_ok=True)
        cmd = [
            self.ffmpeg, "-i", input_path,
            "-vn", "-acodec", "copy",
            output_path
        ]
        subprocess.run(cmd, capture_output=True, check=True)
        return output_path

    def reassemble_video(
        self,
        frames_dir: str,
        audio_path: Optional[str],
        output_path: str,
        info: VideoInfo,
        target_width: int,
        target_height: int,
    ) -> str:
        os.makedirs(os.path.dirname(output_path), exist_ok=True)
        cmd = [
            self.ffmpeg, "-y",
            "-framerate", str(info.fps),
            "-i", os.path.join(frames_dir, "frame_%08d.png"),
        ]

        if audio_path and os.path.exists(audio_path):
            cmd.extend(["-i", audio_path])

        cmd.extend([
            "-c:v", "libx264",
            "-preset", "slow",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-vf", f"scale={target_width}:{target_height}:flags=lanczos",
        ])

        if audio_path and os.path.exists(audio_path):
            cmd.extend(["-c:a", "aac", "-b:a", "192k", "-shortest"])

        cmd.append(output_path)
        subprocess.run(cmd, capture_output=True, check=True)
        return output_path

    def create_work_dir(self, job_id: str) -> dict:
        base = os.path.join(config.temp_dir, job_id)
        dirs = {
            "base": base,
            "input_frames": os.path.join(base, "input_frames"),
            "output_frames": os.path.join(base, "output_frames"),
            "audio": os.path.join(base, "audio"),
            "output": os.path.join(base, "output"),
        }
        for d in dirs.values():
            os.makedirs(d, exist_ok=True)
        return dirs

    def cleanup_work_dir(self, job_id: str):
        base = os.path.join(config.temp_dir, job_id)
        if os.path.exists(base):
            shutil.rmtree(base)
