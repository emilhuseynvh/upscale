import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { v4 as uuid } from 'uuid';
import { createS3Client } from '../../config/storage.config';
import * as fs from 'fs';
import * as path from 'path';
import { probeVideo, VideoMeta } from '../../common/video-probe';

const ALLOWED_MIMETYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-msvideo',
  'video/x-matroska',
  'video/mpeg',
  'video/3gpp',
  'video/x-m4v',
];

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

@Injectable()
export class UploadService {
  private s3;
  private bucket: string;
  private useLocal: boolean;
  private localDir: string;

  constructor(private config: ConfigService) {
    this.s3 = createS3Client(config);
    this.bucket = config.get('S3_BUCKET', 'upscale-videos');
    this.useLocal = !config.get('S3_ENDPOINT');
    this.localDir = config.get('UPLOAD_DIR', '/opt/upscale/uploads');
  }

  async uploadToStorage(
    file: Express.Multer.File,
    userId: string,
  ): Promise<{ key: string; size: number; meta: VideoMeta | null }> {
    if (!file?.path) throw new BadRequestException('No video uploaded');
    try {
      if (!ALLOWED_MIMETYPES.includes(file.mimetype)) {
        throw new BadRequestException('This file type is not supported. Please upload a video (MP4, MOV, WebM, MKV, AVI).');
      }
      const meta = await probeVideo(file.path).catch(() => null);
      if (!meta || !meta.width || !meta.duration) {
        throw new BadRequestException('This file could not be read as a video.');
      }

      const ext = (file.originalname.split('.').pop() || 'mp4').replace(/[^a-zA-Z0-9]/g, '').slice(0, 5) || 'mp4';
      const key = `input/${userId}/${uuid()}.${ext}`;

      if (this.useLocal) {
        const fullPath = path.join(this.localDir, key);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.renameSync(file.path, fullPath);
      } else {
        await this.s3.send(
          new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: fs.createReadStream(file.path),
            ContentLength: file.size,
            ContentType: file.mimetype,
          }),
        );
      }
      return { key, size: file.size, meta };
    } finally {
      fs.rmSync(file.path, { force: true });
    }
  }
}
