import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ProcessingProcessor } from './processing.processor';
import { ProcessingGateway } from './processing.gateway';
import { JobsModule } from '../jobs/jobs.module';

@Module({
  imports: [
    BullModule.registerQueue({ name: 'video-upscale' }),
    JobsModule,
  ],
  providers: [ProcessingProcessor, ProcessingGateway],
})
export class ProcessingModule {}
