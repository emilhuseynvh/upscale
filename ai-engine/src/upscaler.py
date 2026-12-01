import os
import glob
import numpy as np
import cv2
import torch
from basicsr.archs.rrdbnet_arch import RRDBNet
from realesrgan import RealESRGANer
from tqdm import tqdm

from .config import config


class Upscaler:
    def __init__(self):
        self.model = None
        self.device = None

    def load_model(self):
        if self.model is not None:
            return

        self.device = torch.device(
            f"cuda:{config.gpu_id}" if torch.cuda.is_available() else "cpu"
        )

        if config.model_name == "RealESRGAN_x4plus":
            model = RRDBNet(
                num_in_ch=3, num_out_ch=3, num_feat=64,
                num_block=23, num_grow_ch=32, scale=4,
            )
            netscale = 4
            model_url = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth"
        elif config.model_name == "RealESRGAN_x4plus_anime_6B":
            model = RRDBNet(
                num_in_ch=3, num_out_ch=3, num_feat=64,
                num_block=6, num_grow_ch=32, scale=4,
            )
            netscale = 4
            model_url = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth"
        elif config.model_name == "RealESRGAN_x2plus":
            model = RRDBNet(
                num_in_ch=3, num_out_ch=3, num_feat=64,
                num_block=23, num_grow_ch=32, scale=2,
            )
            netscale = 2
            model_url = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth"
        else:
            raise ValueError(f"Unsupported model: {config.model_name}")

        model_path = os.path.join(config.model_path, f"{config.model_name}.pth")

        self.model = RealESRGANer(
            scale=netscale,
            model_path=model_path if os.path.exists(model_path) else model_url,
            model=model,
            tile=config.tile_size,
            tile_pad=10,
            pre_pad=0,
            half=torch.cuda.is_available(),
            device=self.device,
        )

    def upscale_frame(self, img: np.ndarray) -> np.ndarray:
        output, _ = self.model.enhance(img, outscale=4)
        return output

    def upscale_frames(
        self,
        input_dir: str,
        output_dir: str,
        progress_callback=None,
    ) -> int:
        self.load_model()
        os.makedirs(output_dir, exist_ok=True)

        frame_files = sorted(glob.glob(os.path.join(input_dir, "*.png")))
        total = len(frame_files)

        for i, frame_path in enumerate(tqdm(frame_files, desc="Upscaling")):
            img = cv2.imread(frame_path, cv2.IMREAD_UNCHANGED)
            if img is None:
                continue

            output = self.upscale_frame(img)

            filename = os.path.basename(frame_path)
            output_path = os.path.join(output_dir, filename)
            cv2.imwrite(output_path, output)

            if progress_callback:
                progress_callback(i + 1, total)

        return total

    def calculate_target_resolution(
        self, width: int, height: int, target_height: int = None
    ) -> tuple[int, int]:
        target_h = target_height or config.target_resolution
        scale = target_h / height
        target_w = int(width * scale)
        target_w = target_w + (target_w % 2)
        target_h = target_h + (target_h % 2)
        return target_w, target_h
