import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  HttpException,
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
import { probeVideo, VideoMeta } from '../../common/video-probe';
import { DownloadService } from '../download/download.service';
import { BillingService } from '../billing/billing.service';
import { tiktokArgs, runEncode } from '../../common/tiktok-encode';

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
  readonly tiktokMaxSeconds: number;
  // TikTok jobs are plain ffmpeg encodes: they run here one at a time and never wait behind AI jobs.
  private tiktokChain: Promise<void> = Promise.resolve();

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private billing: BillingService,
    private downloads: DownloadService,
    @InjectQueue('video-upscale') private upscaleQueue: Queue,
  ) {
    this.uploadDir = config.get('UPLOAD_DIR', '/opt/upscale/uploads');
    this.outputDir = config.get('OUTPUT_DIR', '/opt/upscale/outputs');
    this.cloudMaxSeconds = Number(config.get('CLOUD_MAX_SECONDS', 60));
    this.tiktokMaxSeconds = Number(config.get('TIKTOK_MAX_SECONDS', 600));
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
    if (dto.kind === 'tiktok') return this.createTiktok(userId, dto, meta);
    if (!dto.clientSide && meta && meta.duration > this.cloudMaxSeconds) {
      fs.rmSync(path.join(this.uploadDir, dto.inputKey), { force: true });
      throw new BadRequestException(
        `Cloud processing supports videos up to ${this.cloudMaxSeconds} seconds. This video is ${Math.round(meta.duration)} seconds.`,
      );
    }

    const charged = await this.charge(userId, dto.inputKey);
    const job = await this.prisma.job.create({
      data: {
        userId,
        charged,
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

  /** Takes one video from the balance; a no-op while payments are switched off. */
  private async charge(userId: string, inputKey: string) {
    if (!this.billing.enabled) return false;
    const taken = await this.prisma.user.updateMany({
      where: { id: userId, credits: { gt: 0 } },
      data: { credits: { decrement: 1 } },
    });
    if (taken.count === 0) {
      fs.rmSync(path.join(this.uploadDir, inputKey), { force: true });
      throw new HttpException('No videos left', 402);
    }
    return true;
  }

  private async createTiktok(userId: string, dto: CreateJobDto, meta: VideoMeta | null) {
    const inputPath = path.join(this.uploadDir, dto.inputKey);
    const reject = (message: string) => {
      fs.rmSync(inputPath, { force: true });
      return new BadRequestException(message);
    };
    if (!meta) throw reject('This video could not be read');
    if (meta.duration > this.tiktokMaxSeconds) {
      throw reject(`TikTok mode supports videos up to ${this.tiktokMaxSeconds} seconds.`);
    }

    const charged = await this.charge(userId, dto.inputKey);
    const job = await this.prisma.job.create({
      data: {
        userId,
        charged,
        kind: 'tiktok',
        inputKey: dto.inputKey,
        inputFilename: dto.inputFilename,
        inputSize: BigInt(dto.inputSize),
        inputWidth: meta.width,
        inputHeight: meta.height,
        duration: meta.duration,
        fps: meta.fps,
        outputKey: `output/${userId}/${Date.now()}_tiktok.mp4`,
        status: 'UPSCALING',
        startedAt: new Date(),
      },
    });
    this.tiktokChain = this.tiktokChain.then(() => this.runTiktok(job.id, inputPath, job.outputKey!, meta));
    return this.serialize(job);
  }

  private async runTiktok(jobId: string, inputPath: string, outputKey: string, meta: VideoMeta) {
    const outPath = path.join(this.outputDir, outputKey);
    try {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      let lastSaved = 0;
      await runEncode(tiktokArgs(inputPath, outPath, meta), meta.duration, (pct) => {
        if (Date.now() - lastSaved < 1500) return;
        lastSaved = Date.now();
        this.prisma.job
          .updateMany({ where: { id: jobId, status: 'UPSCALING' }, data: { progress: pct } })
          .catch(() => {});
      });
      const out = await probeVideo(outPath);
      await this.complete(jobId, {
        outputKey,
        width: out.width,
        height: out.height,
        duration: out.duration,
        fileSize: fs.statSync(outPath).size,
      });
    } catch (e: any) {
      this.logger.error(`TikTok job ${jobId} failed: ${e?.message || e}`);
      fs.rmSync(outPath, { force: true });
      await this.fail(jobId, 'Processing failed. Please try again.').catch(() => {});
    }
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
          where: { clientSide: false, kind: 'ai', status: { in: [...ACTIVE] } },
          orderBy: { updatedAt: 'asc' },
          select: { id: true, status: true },
        })
      : [];
    const ordered = [...queue.filter((q) => q.status !== 'PENDING'), ...queue.filter((q) => q.status === 'PENDING')];
    const position = new Map(ordered.map((q, i) => [q.id, i + 1]));

    return jobs.map((j) => ({
      ...this.serialize(j),
      ...(j.status === 'COMPLETED' ? this.downloads.viewLinks(j.id) : null),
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

  /** A failed video is never paid for: the status flip is claimed once, and only that claim refunds. */
  async fail(jobId: string, error: string) {
    const claimed = await this.prisma.job.updateMany({
      where: { id: jobId, status: { notIn: ['FAILED', 'COMPLETED'] } },
      data: { status: 'FAILED', errorMessage: error, completedAt: new Date() },
    });
    if (claimed.count === 0) return;
    const job = await this.prisma.job.findUnique({ where: { id: jobId }, select: { userId: true, charged: true } });
    if (job?.charged) {
      await this.prisma.$transaction([
        this.prisma.job.update({ where: { id: jobId }, data: { charged: false } }),
        this.prisma.user.update({ where: { id: job.userId }, data: { credits: { increment: 1 } } }),
      ]);
    }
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
    const dead = await this.prisma.job.findMany({
      where: {
        clientSide: false,
        status: { in: ['UPSCALING', 'ENCODING'] },
        updatedAt: { lt: new Date(Date.now() - 15 * 60 * 1000) },
      },
      select: { id: true },
    });
    for (const job of dead) await this.fail(job.id, 'Processing stopped unexpectedly. Please try again.');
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
    if (job.outputKey) {
      fs.rmSync(path.join(this.outputDir, job.outputKey), { force: true });
      fs.rmSync(path.join(this.outputDir, `${job.outputKey}.jpg`), { force: true });
    }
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
