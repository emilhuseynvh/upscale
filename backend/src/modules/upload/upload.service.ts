import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { v4 as uuid } from 'uuid';
import { createS3Client } from '../../config/storage.config';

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

  constructor(private config: ConfigService) {
    this.s3 = createS3Client(config);
    this.bucket = config.get('S3_BUCKET', 'upscale-videos');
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
  ): Promise<{ key: string; size: number }> {
    this.validateFile(file);

    const ext = file.originalname.split('.').pop() || 'mp4';
    const key = `input/${userId}/${uuid()}.${ext}`;

    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );

    return { key, size: file.size };
  }
}
