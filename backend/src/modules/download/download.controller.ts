import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Response } from 'express';
import { DownloadService } from './download.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('download')
@Controller('api/download')
export class DownloadController {
  constructor(private download: DownloadService) {}

  @Get('file/:ticket')
  @ApiOperation({ summary: 'Download a completed video using a signed, short-lived link' })
  async downloadFile(@Param('ticket') ticket: string, @Res() res: Response) {
    const { path, filename } = await this.download.resolveTicket(ticket);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(path);
  }

  @Get('view/:ticket')
  @ApiOperation({ summary: 'Play a completed video inline using a signed link' })
  async view(@Param('ticket') ticket: string, @Res() res: Response) {
    const { path } = await this.download.resolveTicket(ticket);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(path);
  }

  @Get('thumb/:ticket')
  @ApiOperation({ summary: 'Thumbnail of a completed video using a signed link' })
  async thumb(@Param('ticket') ticket: string, @Res() res: Response) {
    const file = await this.download.resolveThumb(ticket);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=21600');
    res.sendFile(file);
  }

  @Get(':jobId')
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @ApiOperation({ summary: 'Get a download link for a completed job' })
  getDownloadUrl(@Param('jobId') jobId: string, @CurrentUser('id') userId: string) {
    return this.download.getDownloadUrl(jobId, userId);
  }
}
