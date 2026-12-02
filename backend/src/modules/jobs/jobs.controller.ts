import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { JobsService } from './jobs.service';
import { CreateJobDto, ClientProgressDto } from './dto/create-job.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { diskUpload } from '../../common/disk-upload';

@ApiTags('jobs')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('api/jobs')
export class JobsController {
  constructor(private jobs: JobsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new upscaling job' })
  create(@Body() dto: CreateJobDto, @CurrentUser('id') userId: string) {
    return this.jobs.create(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List all jobs for the current user' })
  findAll(@CurrentUser('id') userId: string) {
    return this.jobs.findAllByUser(userId);
  }

  @Get('limits')
  @ApiOperation({ summary: 'Processing limits' })
  limits() {
    return { cloudMaxSeconds: this.jobs.cloudMaxSeconds, tiktokMaxSeconds: this.jobs.tiktokMaxSeconds };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get job details and progress' })
  findOne(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.jobs.findOne(id, userId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a finished job and its files' })
  remove(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.jobs.remove(id, userId);
  }

  @Post(':id/progress')
  @ApiOperation({ summary: 'Heartbeat and progress of a browser-side job' })
  progress(
    @Param('id') id: string,
    @Body() dto: ClientProgressDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.jobs.clientProgress(id, userId, dto);
  }

  @Post(':id/fallback')
  @ApiOperation({ summary: 'Hand a browser-side job over to the server worker' })
  fallback(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.jobs.fallbackToCloud(id, userId);
  }

  @Post(':id/result')
  @ApiOperation({ summary: 'Upload the browser-upscaled video; server adds original audio' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('video', diskUpload(3 * 1024 * 1024 * 1024)))
  result(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser('id') userId: string,
  ) {
    return this.jobs.saveClientResult(id, userId, file);
  }
}
