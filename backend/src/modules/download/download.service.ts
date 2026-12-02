import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PrismaService } from '../prisma/prisma.service';
import { createS3Client } from '../../config/storage.config';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class DownloadService {
  private s3;
  private bucket: string;
  private useLocal: boolean;
  private outputDir: string;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {
    this.s3 = createS3Client(config);
    this.bucket = config.get('S3_BUCKET', 'upscale-videos');
    this.useLocal = !config.get('S3_ENDPOINT');
    this.outputDir = config.get('OUTPUT_DIR', '/opt/upscale/outputs');
  }

  async getDownloadUrl(jobId: string, userId: string): Promise<{ url: string; filename: string }> {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    if (job.status !== 'COMPLETED' || !job.outputKey) {
      throw new NotFoundException('Output not ready');
    }

    const baseName = job.inputFilename.replace(/\.[^.]+$/, '');
    const filename = `${baseName}_4k.mp4`;

    if (this.useLocal) {
      return { url: `/api/download/${jobId}/file`, filename };
    }

    const url = await getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.bucket, Key: job.outputKey }),
      { expiresIn: 3600 },
    );

    return { url, filename };
  }

  async getLocalFile(jobId: string, userId: string): Promise<{ path: string; filename: string }> {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    if (job.status !== 'COMPLETED' || !job.outputKey) {
      throw new NotFoundException('Output not ready');
    }

    const filePath = path.join(this.outputDir, job.outputKey);
    if (!fs.existsSync(filePath)) throw new NotFoundException('Output file missing');

    const baseName = job.inputFilename.replace(/\.[^.]+$/, '');
    return { path: filePath, filename: `${baseName}_4k.mp4` };
  }
}
