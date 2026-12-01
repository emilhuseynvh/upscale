import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PrismaService } from '../prisma/prisma.service';
import { createS3Client } from '../../config/storage.config';

@Injectable()
export class DownloadService {
  private s3;
  private bucket: string;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {
    this.s3 = createS3Client(config);
    this.bucket = config.get('S3_BUCKET', 'upscale-videos');
  }

  async getDownloadUrl(jobId: string, userId: string): Promise<{ url: string; filename: string }> {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    if (job.status !== 'COMPLETED' || !job.outputKey) {
      throw new NotFoundException('Output not ready');
    }

    const url = await getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.bucket, Key: job.outputKey }),
      { expiresIn: 3600 },
    );

    const baseName = job.inputFilename.replace(/\.[^.]+$/, '');
    return { url, filename: `${baseName}_4k.mp4` };
  }
}
