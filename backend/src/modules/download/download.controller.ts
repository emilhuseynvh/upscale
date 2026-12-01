import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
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
}
