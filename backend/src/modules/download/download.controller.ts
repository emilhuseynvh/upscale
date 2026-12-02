import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Response } from 'express';
import { DownloadService } from './download.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('download')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('api/download')
export class DownloadController {
  constructor(private download: DownloadService) {}

  @Get(':jobId')
  @ApiOperation({ summary: 'Get presigned download URL for completed job' })
  getDownloadUrl(
    @Param('jobId') jobId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.download.getDownloadUrl(jobId, userId);
  }

  @Get(':jobId/file')
  @ApiOperation({ summary: 'Download completed video file (local storage)' })
  async downloadFile(
    @Param('jobId') jobId: string,
    @CurrentUser('id') userId: string,
    @Res() res: Response,
  ) {
    const { path, filename } = await this.download.getLocalFile(jobId, userId);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'video/mp4');
    res.sendFile(path);
  }
}
