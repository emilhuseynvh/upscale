import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { createS3Client } from '../../config/storage.config';
import * as fs from 'fs';
import * as path from 'path';

const TICKET_TTL_MS = 15 * 60 * 1000;

@Injectable()
export class DownloadService {
  private s3;
  private bucket: string;
  private useLocal: boolean;
  private outputDir: string;
  private secret: string;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {
    this.s3 = createS3Client(config);
    this.bucket = config.get('S3_BUCKET', 'upscale-videos');
    this.useLocal = !config.get('S3_ENDPOINT');
    this.outputDir = config.get('OUTPUT_DIR', '/opt/upscale/outputs');
    this.secret = config.get('JWT_SECRET', 'dev-secret-change-me');
  }

  private sign(payload: string) {
    return createHmac('sha256', this.secret).update(`download:${payload}`).digest('base64url');
  }

  /** A short-lived signed link lets the browser download natively, without auth headers or buffering in memory. */
  async getDownloadUrl(jobId: string, userId: string): Promise<{ url: string; filename: string }> {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    if (job.status !== 'COMPLETED' || !job.outputKey) {
      throw new NotFoundException('Output not ready');
    }

    const filename = this.filenameFor(job.inputFilename);
    if (this.useLocal) {
      const payload = `${job.id}.${Date.now() + TICKET_TTL_MS}`;
      return { url: `/api/download/file/${payload}.${this.sign(payload)}`, filename };
    }

    const url = await getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.bucket, Key: job.outputKey }),
      { expiresIn: 3600 },
    );
    return { url, filename };
  }

  async resolveTicket(ticket: string): Promise<{ path: string; filename: string }> {
    const [jobId, expires, signature] = ticket.split('.');
    if (!jobId || !expires || !signature) throw new ForbiddenException('Invalid link');
    const expected = Buffer.from(this.sign(`${jobId}.${expires}`));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new ForbiddenException('Invalid link');
    }
    if (Number(expires) < Date.now()) throw new ForbiddenException('This download link has expired');

    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job || job.status !== 'COMPLETED' || !job.outputKey) throw new NotFoundException('Output not ready');
    const filePath = path.join(this.outputDir, job.outputKey);
    if (!fs.existsSync(filePath)) throw new NotFoundException('Output file missing');
    return { path: filePath, filename: this.filenameFor(job.inputFilename) };
  }

  private filenameFor(inputFilename: string) {
    const base = inputFilename.replace(/\.[^.]+$/, '').replace(/[^\w\-. ]+/g, '_').slice(0, 80) || 'video';
    return `${base}_4k.mp4`;
  }
}
