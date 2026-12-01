import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { CreateJobDto } from './dto/create-job.dto';

@Injectable()
export class JobsService {
  constructor(
    private prisma: PrismaService,
    @InjectQueue('video-upscale') private upscaleQueue: Queue,
  ) {}

  async create(userId: string, dto: CreateJobDto) {
    const job = await this.prisma.job.create({
      data: {
        userId,
        inputKey: dto.inputKey,
        inputFilename: dto.inputFilename,
        inputSize: BigInt(dto.inputSize),
        outputKey: `output/${userId}/${Date.now()}_upscaled.mp4`,
      },
    });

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
