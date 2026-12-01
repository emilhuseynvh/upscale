"""Tests for VideoProcessor — runs against ffmpeg, no GPU needed."""
import os
import subprocess
import tempfile
import unittest

from src.video_processor import VideoProcessor


def _create_test_video(path: str, duration: float = 2, width: int = 320, height: int = 240):
    subprocess.run([
        "ffmpeg", "-y", "-f", "lavfi",
        "-i", f"testsrc=duration={duration}:size={width}x{height}:rate=24",
        "-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}",
        "-c:v", "libx264", "-preset", "ultrafast",
        "-c:a", "aac", "-b:a", "64k",
        "-shortest", path,
    ], capture_output=True, check=True)


class TestVideoProcessor(unittest.TestCase):
    def setUp(self):
        self.processor = VideoProcessor()
        self.tmp = tempfile.mkdtemp()
        self.test_video = os.path.join(self.tmp, "test.mp4")
        _create_test_video(self.test_video)

    def test_probe(self):
        info = self.processor.probe(self.test_video)
        self.assertEqual(info.width, 320)
        self.assertEqual(info.height, 240)
        self.assertAlmostEqual(info.fps, 24, places=0)
        self.assertTrue(info.has_audio)
        self.assertGreater(info.total_frames, 0)

    def test_extract_frames(self):
        frames_dir = os.path.join(self.tmp, "frames")
        count = self.processor.extract_frames(self.test_video, frames_dir, self.processor.probe(self.test_video))
        self.assertGreater(count, 0)
        self.assertTrue(any(f.endswith(".png") for f in os.listdir(frames_dir)))

    def test_extract_audio(self):
        audio_path = os.path.join(self.tmp, "audio.aac")
        self.processor.extract_audio(self.test_video, audio_path)
        self.assertTrue(os.path.exists(audio_path))
        self.assertGreater(os.path.getsize(audio_path), 0)

    def test_roundtrip(self):
        info = self.processor.probe(self.test_video)
        frames_dir = os.path.join(self.tmp, "frames")
        self.processor.extract_frames(self.test_video, frames_dir, info)

        audio_path = os.path.join(self.tmp, "audio.aac")
        self.processor.extract_audio(self.test_video, audio_path)

        output_path = os.path.join(self.tmp, "output.mp4")
        self.processor.reassemble_video(frames_dir, audio_path, output_path, info, 320, 240)

        self.assertTrue(os.path.exists(output_path))
        out_info = self.processor.probe(output_path)
        self.assertEqual(out_info.width, 320)
        self.assertEqual(out_info.height, 240)
        self.assertTrue(out_info.has_audio)


if __name__ == "__main__":
    unittest.main()
