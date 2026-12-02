import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import Redis from 'ioredis';
import { JobsService } from '../jobs/jobs.service';

@Processor('video-upscale')
export class ProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(ProcessingProcessor.name);
  private redis: Redis;
  private subscriber: Redis;

  constructor(
    private jobsService: JobsService,
    private config: ConfigService,
  ) {
    super();
    const host = config.get('REDIS_HOST', 'localhost');
    const port = config.get<number>('REDIS_PORT', 6379);
    this.redis = new Redis({ host, port });
    this.subscriber = new Redis({ host, port });
  }

  async process(job: Job<{ jobId: string; inputKey: string; outputKey: string }>) {
    const { jobId, inputKey, outputKey } = job.data;
    this.logger.log(`Dispatching job ${jobId} to AI worker`);

    this.redis.lpush(
      this.config.get('REDIS_QUEUE', 'video:upscale'),
      JSON.stringify({ jobId, inputKey, outputKey }),
    );

    const channel = `job:${jobId}:progress`;
    await this.subscriber.subscribe(channel);

    const onMessage = async (ch: string, message: string) => {
      if (ch !== channel) return;
      try {
        const data = JSON.parse(message);
        const statusMap: Record<string, string> = {
          downloading: 'DOWNLOADING',
          analyzing: 'ANALYZING',
          extracting: 'EXTRACTING',
          extracting_audio: 'EXTRACTING',
          upscaling: 'UPSCALING',
          encoding: 'ENCODING',
          uploading: 'UPLOADING',
        };
        const status = statusMap[data.stage] || 'PENDING';
        await this.jobsService.updateProgress(
          jobId, status, data.progress, data.message,
        );
      } catch (e) {
        this.logger.error(`Progress parse error: ${e}`);
      }
    };
    this.subscriber.on('message', onMessage);

    const cleanup = () => {
      this.subscriber.off('message', onMessage);
      this.subscriber.unsubscribe(channel);
    };

    return new Promise<void>((resolve, reject) => {
      const checkInterval = setInterval(async () => {
        const raw = await this.redis.get(`job:${jobId}:status`);
        if (!raw) return;

        clearInterval(checkInterval);
        clearTimeout(timeout);
        cleanup();

        const result = JSON.parse(raw);
        if (result.status === 'completed') {
          await this.jobsService.complete(jobId, result.data);
          resolve();
        } else {
          await this.jobsService.fail(jobId, result.error || 'Unknown error');
          reject(new Error(result.error));
        }
      }, 2000);

      const timeout = setTimeout(() => {
        clearInterval(checkInterval);
        cleanup();
        this.jobsService.fail(jobId, 'Job timed out after 6 hours');
        reject(new Error('Timeout'));
      }, 6 * 60 * 60 * 1000);
    });
  }
}
