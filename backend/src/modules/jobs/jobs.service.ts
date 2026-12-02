import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { CreateJobDto, ClientProgressDto } from './dto/create-job.dto';
import { probeVideo } from '../../common/video-probe';

const run = promisify(execFile);

@Injectable()
export class JobsService {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    @InjectQueue('video-upscale') private upscaleQueue: Queue,
  ) {}

  async create(userId: string, dto: CreateJobDto) {
    if (!dto.inputKey.startsWith(`input/${userId}/`) || dto.inputKey.includes('..')) {
      throw new ForbiddenException('Invalid input key');
    }

    const job = await this.prisma.job.create({
      data: {
        userId,
        inputKey: dto.inputKey,
        inputFilename: dto.inputFilename,
        inputSize: BigInt(dto.inputSize),
        outputKey: `output/${userId}/${Date.now()}_upscaled.mp4`,
        ...(dto.clientSide
          ? { status: 'UPSCALING', progressMessage: 'Processing in browser', startedAt: new Date() }
          : {}),
      },
    });

    if (dto.clientSide) return this.serialize(job);

    await this.upscaleQueue.add('upscale', {
      jobId: job.id,
      inputKey: job.inputKey,
      outputKey: job.outputKey,
    });

    return this.serialize(job);
  }

  async findAllByUser(userId: string) {
    const jobs = await this.prisma.job.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return jobs.map(this.serialize);
  }

  async findOne(jobId: string, userId: string) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    return this.serialize(job);
  }

  async updateProgress(
    jobId: string,
    status: string,
    progress: number,
    message?: string,
  ) {
    await this.prisma.job.update({
      where: { id: jobId },
      data: {
        status: status as any,
        progress,
        progressMessage: message,
        ...(status === 'UPSCALING' && progress === 0
          ? { startedAt: new Date() }
          : {}),
      },
    });
  }

  async complete(
    jobId: string,
    data: {
      outputKey: string;
      width: number;
      height: number;
      fileSize: number;
      duration?: number;
    },
  ) {
    await this.prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        progress: 100,
        outputKey: data.outputKey,
        outputWidth: data.width,
        outputHeight: data.height,
        outputSize: BigInt(data.fileSize),
        duration: data.duration,
        completedAt: new Date(),
      },
    });
  }

  async clientProgress(jobId: string, userId: string, dto: ClientProgressDto) {
    const job = await this.ownedActiveJob(jobId, userId);
    if (dto.failed) return this.fail(job.id, dto.message || 'Browser processing failed');
    await this.updateProgress(job.id, 'UPSCALING', dto.progress, dto.message);
  }

  async saveClientResult(jobId: string, userId: string, file: Express.Multer.File) {
    const job = await this.ownedActiveJob(jobId, userId);
    if (!file?.buffer?.length) throw new BadRequestException('No video uploaded');

    const outputDir = this.config.get('OUTPUT_DIR', '/opt/upscale/outputs');
    const uploadDir = this.config.get('UPLOAD_DIR', '/opt/upscale/uploads');
    const tmpPath = path.join(outputDir, 'tmp', `${job.id}-browser.mp4`);
    const outPath = path.join(outputDir, job.outputKey!);
    fs.mkdirSync(path.dirname(tmpPath), { recursive: true });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(tmpPath, file.buffer);

    try {
      await this.updateProgress(job.id, 'ENCODING', 99, 'Adding original audio...');
      await probeVideo(tmpPath).catch(() => {
        throw new BadRequestException('Uploaded result is not a valid video');
      });
      await run('ffmpeg', [
        '-v', 'error', '-y',
        '-i', tmpPath,
        '-i', path.join(uploadDir, job.inputKey),
        '-map', '0:v:0', '-map', '1:a:0?',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
        '-shortest', '-movflags', '+faststart',
        outPath,
      ]);
      const out = await probeVideo(outPath);
      await this.complete(job.id, {
        outputKey: job.outputKey!,
        width: out.width,
        height: out.height,
        duration: out.duration,
        fileSize: fs.statSync(outPath).size,
      });
    } catch (e: any) {
      await this.fail(job.id, `Finalizing failed: ${String(e.message || e).slice(0, 300)}`);
      throw e instanceof BadRequestException ? e : new BadRequestException('Finalizing failed');
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }

    return this.findOne(job.id, userId);
  }

  private async ownedActiveJob(jobId: string, userId: string) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    if (job.status === 'COMPLETED' || job.status === 'FAILED') {
      throw new BadRequestException('Job already finished');
    }
    return job;
  }

  async fail(jobId: string, error: string) {
    await this.prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        errorMessage: error,
        completedAt: new Date(),
      },
    });
  }

  private serialize(job: any) {
    return {
      ...job,
      inputSize: Number(job.inputSize),
      outputSize: job.outputSize ? Number(job.outputSize) : null,
    };
  }
}
