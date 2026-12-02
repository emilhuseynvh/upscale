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
];

const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB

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

  validateFile(file: Express.Multer.File) {
    if (!ALLOWED_MIMETYPES.includes(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported format: ${file.mimetype}. Allowed: ${ALLOWED_MIMETYPES.join(', ')}`,
      );
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException(
        `File too large. Maximum: ${MAX_FILE_SIZE / (1024 * 1024)} MB`,
      );
    }
  }

  async uploadToStorage(
    file: Express.Multer.File,
    userId: string,
  ): Promise<{ key: string; size: number; meta: VideoMeta | null }> {
    this.validateFile(file);

    const ext = (file.originalname.split('.').pop() || 'mp4').replace(/[^a-zA-Z0-9]/g, '').slice(0, 5) || 'mp4';
    const key = `input/${userId}/${uuid()}.${ext}`;

    if (this.useLocal) {
      const fullPath = path.join(this.localDir, key);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, file.buffer);
      const meta = await probeVideo(fullPath).catch(() => null);
      if (!meta) {
        fs.rmSync(fullPath, { force: true });
        throw new BadRequestException('Could not read video file');
      }
      return { key, size: file.size, meta };
    } else {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
        }),
      );
    }

    return { key, size: file.size, meta: null };
  }
}
