import {
  Controller,
  Post,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { UploadService, MAX_UPLOAD_BYTES } from './upload.service';
import { diskUpload } from '../../common/disk-upload';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('upload')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('api/upload')
export class UploadController {
  constructor(private uploadService: UploadService) {}

  @Post()
  @ApiOperation({ summary: 'Upload a video for upscaling' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('video', diskUpload(MAX_UPLOAD_BYTES)))
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser('id') userId: string,
  ) {
    const { key, size, meta } = await this.uploadService.uploadToStorage(file, userId);
    return { inputKey: key, inputSize: size, inputFilename: file.originalname, meta };
  }
}
