import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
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

// A browser job that stops reporting (tab closed, phone asleep, GPU hang) is finished by the server worker.
const CLIENT_SILENCE_MS = 75_000;
const SCAN_INTERVAL_MS = 20_000;
const ACTIVE = ['PENDING', 'DOWNLOADING', 'ANALYZING', 'EXTRACTING', 'UPSCALING', 'ENCODING', 'UPLOADING'] as const;

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private scanTimer?: NodeJS.Timeout;
  private readonly uploadDir: string;
  private readonly outputDir: string;
  readonly cloudMaxSeconds: number;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    @InjectQueue('video-upscale') private upscaleQueue: Queue,
  ) {
    this.uploadDir = config.get('UPLOAD_DIR', '/opt/upscale/uploads');
    this.outputDir = config.get('OUTPUT_DIR', '/opt/upscale/outputs');
    this.cloudMaxSeconds = Number(config.get('CLOUD_MAX_SECONDS', 60));
  }

  onModuleInit() {
    this.scanTimer = setInterval(
      () => this.takeOverSilentClientJobs().catch((e) => this.logger.error(`Takeover scan failed: ${e}`)),
      SCAN_INTERVAL_MS,
    );
  }

  onModuleDestroy() {
    if (this.scanTimer) clearInterval(this.scanTimer);
  }

  async create(userId: string, dto: CreateJobDto) {
    if (!dto.inputKey.startsWith(`input/${userId}/`) || dto.inputKey.includes('..')) {
      throw new ForbiddenException('Invalid input key');
    }

    const meta = await probeVideo(path.join(this.uploadDir, dto.inputKey)).catch(() => null);
    if (!dto.clientSide && meta && meta.duration > this.cloudMaxSeconds) {
      fs.rmSync(path.join(this.uploadDir, dto.inputKey), { force: true });
      throw new BadRequestException(
        `Cloud processing supports videos up to ${this.cloudMaxSeconds} seconds. This video is ${Math.round(meta.duration)} seconds.`,
      );
    }

    const job = await this.prisma.job.create({
      data: {
        userId,
        inputKey: dto.inputKey,
        inputFilename: dto.inputFilename,
        inputSize: BigInt(dto.inputSize),
        inputWidth: meta?.width,
        inputHeight: meta?.height,
        duration: meta?.duration,
        fps: meta?.fps,
        outputKey: `output/${userId}/${Date.now()}_upscaled.mp4`,
        clientSide: !!dto.clientSide,
        ...(dto.clientSide
          ? { status: 'UPSCALING', progressMessage: 'Starting', startedAt: new Date() }
          : { progressMessage: 'Waiting in queue' }),
      },
    });

    if (!dto.clientSide) await this.enqueue(job);
    return this.serialize(job);
  }

  private enqueue(job: { id: string; inputKey: string; outputKey: string | null }) {
    return this.upscaleQueue.add('upscale', {
      jobId: job.id,
      inputKey: job.inputKey,
      outputKey: job.outputKey,
    });
  }

  async findAllByUser(userId: string) {
    const jobs = await this.prisma.job.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    const waiting = jobs.some((j) => j.status === 'PENDING');
    // Running jobs come first; waiting ones follow in the order they entered the queue (updatedAt is set then).
    const queue = waiting
      ? await this.prisma.job.findMany({
          where: { clientSide: false, status: { in: [...ACTIVE] } },
          orderBy: { updatedAt: 'asc' },
          select: { id: true, status: true },
        })
      : [];
    const ordered = [...queue.filter((q) => q.status !== 'PENDING'), ...queue.filter((q) => q.status === 'PENDING')];
    const position = new Map(ordered.map((q, i) => [q.id, i + 1]));

    return jobs.map((j) => ({
      ...this.serialize(j),
      queuePosition: j.status === 'PENDING' ? position.get(j.id) ?? null : null,
    }));
  }

  async findOne(jobId: string, userId: string) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    return this.serialize(job);
  }

  async updateProgress(jobId: string, status: string, progress: number, message?: string) {
    await this.prisma.job.update({
      where: { id: jobId },
      data: {
        status: status as any,
        progress,
        progressMessage: message,
        ...(status === 'UPSCALING' && progress === 0 ? { startedAt: new Date() } : {}),
      },
    });
  }

  async complete(
    jobId: string,
    data: { outputKey: string; width: number; height: number; fileSize: number; duration?: number },
  ) {
    await this.prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        progress: 100,
        progressMessage: null,
        outputKey: data.outputKey,
        outputWidth: data.width,
        outputHeight: data.height,
        outputSize: BigInt(data.fileSize),
        duration: data.duration,
        completedAt: new Date(),
      },
    });
  }

  async fail(jobId: string, error: string) {
    await this.prisma.job.update({
      where: { id: jobId },
      data: { status: 'FAILED', errorMessage: error, completedAt: new Date() },
    });
  }

  /** Heartbeat from the browser. `takenOver` tells the browser to stop: the server owns the job now. */
  async clientProgress(jobId: string, userId: string, dto: ClientProgressDto) {
    const job = await this.ownedJob(jobId, userId);
    if (!job.clientSide || job.status !== 'UPSCALING') return { takenOver: true };
    await this.updateProgress(job.id, 'UPSCALING', dto.progress, dto.message);
    return { takenOver: false };
  }

  /** The browser gave up (GPU hang, unsupported device, error): continue on the server worker. */
  async fallbackToCloud(jobId: string, userId: string) {
    const job = await this.ownedJob(jobId, userId);
    if (job.clientSide && job.status === 'UPSCALING') await this.moveToCloud(job);
    return this.findOne(jobId, userId);
  }

  private async moveToCloud(job: { id: string; inputKey: string; outputKey: string | null; duration: number | null }) {
    // Claim atomically so a late browser upload and the scanner cannot both act on the job.
    const claimed = await this.prisma.job.updateMany({
      where: { id: job.id, clientSide: true, status: 'UPSCALING' },
      data: { clientSide: false, status: 'PENDING', progress: 0, progressMessage: 'Waiting in queue' },
    });
    if (claimed.count === 0) return;

    if (job.duration && job.duration > this.cloudMaxSeconds) {
      await this.fail(
        job.id,
        `Processing was interrupted. Videos longer than ${this.cloudMaxSeconds} seconds need the browser tab to stay open on a computer.`,
      );
      return;
    }
    await this.enqueue(job);
    this.logger.log(`Job ${job.id} moved to the server worker`);
  }

  private async takeOverSilentClientJobs() {
    const silent = await this.prisma.job.findMany({
      where: {
        clientSide: true,
        status: 'UPSCALING',
        updatedAt: { lt: new Date(Date.now() - CLIENT_SILENCE_MS) },
      },
    });
    for (const job of silent) await this.moveToCloud(job);

    // The server worker reports every few seconds; a long silence means the job is dead, so free the queue.
    await this.prisma.job.updateMany({
      where: {
        clientSide: false,
        status: { in: ['UPSCALING', 'ENCODING'] },
        updatedAt: { lt: new Date(Date.now() - 15 * 60 * 1000) },
      },
      data: {
        status: 'FAILED',
        errorMessage: 'Processing stopped unexpectedly. Please try again.',
        completedAt: new Date(),
      },
    });
  }

  async saveClientResult(jobId: string, userId: string, file: Express.Multer.File) {
    if (!file?.path) throw new BadRequestException('No video uploaded');
    const discard = () => fs.rmSync(file.path, { force: true });

    const job = await this.ownedJob(jobId, userId).catch((e) => {
      discard();
      throw e;
    });
    const claimed = await this.prisma.job.updateMany({
      where: { id: job.id, clientSide: true, status: 'UPSCALING' },
      data: { status: 'ENCODING', progress: 99, progressMessage: 'Finishing' },
    });
    if (claimed.count === 0) {
      discard();
      throw new BadRequestException('This video is already being processed in the cloud');
    }

    const outPath = path.join(this.outputDir, job.outputKey!);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    try {
      await probeVideo(file.path);
      await run('ffmpeg', [
        '-v', 'error', '-y',
        '-i', file.path,
        '-i', path.join(this.uploadDir, job.inputKey),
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
      this.logger.error(`Finalizing job ${job.id} failed: ${e?.message || e}`);
      // Give the job back to the server worker instead of losing it.
      await this.prisma.job.update({ where: { id: job.id }, data: { status: 'UPSCALING' } });
      await this.moveToCloud(job);
    } finally {
      discard();
    }

    return this.findOne(job.id, userId);
  }

  async remove(jobId: string, userId: string) {
    const job = await this.ownedJob(jobId, userId);
    if (job.status !== 'COMPLETED' && job.status !== 'FAILED') {
      throw new BadRequestException('This video is still being processed');
    }
    await this.deleteJobAndFiles(job);
    return { deleted: true };
  }

  private async deleteJobAndFiles(job: { id: string; inputKey: string; outputKey: string | null }) {
    fs.rmSync(path.join(this.uploadDir, job.inputKey), { force: true });
    if (job.outputKey) fs.rmSync(path.join(this.outputDir, job.outputKey), { force: true });
    await this.prisma.job.delete({ where: { id: job.id } });
  }

  private async ownedJob(jobId: string, userId: string) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    if (job.userId !== userId) throw new ForbiddenException();
    return job;
  }

  private serialize(job: any) {
    return {
      ...job,
      inputSize: Number(job.inputSize),
      outputSize: job.outputSize ? Number(job.outputSize) : null,
    };
  }
}
