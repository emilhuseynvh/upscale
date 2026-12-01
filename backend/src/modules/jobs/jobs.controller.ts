import { Controller, Get, Post, Body, Param, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JobsService } from './jobs.service';
import { CreateJobDto } from './dto/create-job.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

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

  @Get(':id')
  @ApiOperation({ summary: 'Get job details and progress' })
  findOne(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.jobs.findOne(id, userId);
  }
}
