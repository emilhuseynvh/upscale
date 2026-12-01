"""Standalone CLI for testing the upscaling pipeline without Redis/S3."""
import argparse
import os
import sys
import time

from .upscaler import Upscaler
from .video_processor import VideoProcessor


def main():
    parser = argparse.ArgumentParser(description="Upscale a video to 4K using Real-ESRGAN")
    parser.add_argument("input", help="Input video path")
    parser.add_argument("-o", "--output", help="Output video path", default=None)
    parser.add_argument("--model", help="Model name", default="RealESRGAN_x4plus")
    parser.add_argument("--tile", type=int, help="Tile size for processing", default=512)
    parser.add_argument("--target-height", type=int, help="Target height in pixels", default=2160)
    args = parser.parse_args()

    if not os.path.exists(args.input):
        print(f"Error: Input file not found: {args.input}")
        sys.exit(1)

    output = args.output or os.path.splitext(args.input)[0] + "_4k.mp4"

    from .config import config
    config.model_name = args.model
    config.tile_size = args.tile
    config.target_resolution = args.target_height

    processor = VideoProcessor()
    upscaler = Upscaler()

    print(f"Analyzing: {args.input}")
    info = processor.probe(args.input)
    target_w, target_h = upscaler.calculate_target_resolution(info.width, info.height)
    print(f"  Resolution: {info.width}x{info.height} -> {target_w}x{target_h}")
    print(f"  FPS: {info.fps}, Duration: {info.duration:.1f}s, Frames: {info.total_frames}")
    print(f"  Audio: {info.audio_codec or 'none'}")

    job_id = f"cli_{int(time.time())}"
    dirs = processor.create_work_dir(job_id)

    try:
        print("Extracting frames...")
        count = processor.extract_frames(args.input, dirs["input_frames"], info)
        print(f"  Extracted {count} frames")

        audio_path = None
        if info.has_audio:
            print("Extracting audio...")
            ext = "aac" if info.audio_codec == "aac" else "mka"
            audio_path = os.path.join(dirs["audio"], f"audio.{ext}")
            processor.extract_audio(args.input, audio_path)

        def on_progress(current, total):
            pct = current / total * 100
            print(f"\rUpscaling: {current}/{total} ({pct:.1f}%)", end="", flush=True)

        print("Loading AI model...")
        start = time.time()
        upscaler.upscale_frames(dirs["input_frames"], dirs["output_frames"], on_progress)
        elapsed = time.time() - start
        print(f"\nUpscaling done in {elapsed:.1f}s ({count / elapsed:.1f} fps)")

        print("Encoding final video...")
        processor.reassemble_video(
            dirs["output_frames"], audio_path, output,
            info, target_w, target_h,
        )

        output_info = processor.probe(output)
        output_size = os.path.getsize(output) / (1024 * 1024)
        print(f"\nDone: {output}")
        print(f"  Resolution: {output_info.width}x{output_info.height}")
        print(f"  Size: {output_size:.1f} MB")

    finally:
        processor.cleanup_work_dir(job_id)


if __name__ == "__main__":
    main()
