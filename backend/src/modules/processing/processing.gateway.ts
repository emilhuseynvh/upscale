import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class ProcessingGateway implements OnModuleInit {
  private readonly logger = new Logger(ProcessingGateway.name);
  private subscriber: Redis;
  private listeners = new Map<string, Set<(data: any) => void>>();

  constructor(private config: ConfigService) {
    const host = config.get('REDIS_HOST', 'localhost');
    const port = config.get<number>('REDIS_PORT', 6379);
    this.subscriber = new Redis({ host, port });
  }

  onModuleInit() {
    this.subscriber.on('pmessage', (_pattern: string, channel: string, message: string) => {
      const jobId = channel.split(':')[1];
      const callbacks = this.listeners.get(jobId);
      if (callbacks) {
        const data = JSON.parse(message);
        callbacks.forEach((cb) => cb(data));
      }
    });
    this.subscriber.psubscribe('job:*:progress');
  }

  subscribe(jobId: string, callback: (data: any) => void) {
    if (!this.listeners.has(jobId)) {
      this.listeners.set(jobId, new Set());
    }
    this.listeners.get(jobId)!.add(callback);
    return () => {
      const set = this.listeners.get(jobId);
      if (set) {
        set.delete(callback);
        if (set.size === 0) this.listeners.delete(jobId);
      }
    };
  }
}
