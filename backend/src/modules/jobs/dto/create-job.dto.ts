import { IsString, IsNumber, IsOptional, IsBoolean, IsIn, Min, Max, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateJobDto {
  @ApiProperty()
  @IsString()
  inputKey: string;

  @ApiProperty()
  @IsString()
  @MaxLength(255)
  inputFilename: string;

  @ApiProperty()
  @IsNumber()
  inputSize: number;

  @ApiProperty({ required: false, description: 'Upscaled in the browser (WebGPU) instead of the server worker' })
  @IsOptional()
  @IsBoolean()
  clientSide?: boolean;

  @ApiProperty({ required: false, description: "'ai' upscales to 4K; 'tiktok' makes a clean 1080p file for TikTok" })
  @IsOptional()
  @IsIn(['ai', 'tiktok'])
  kind?: 'ai' | 'tiktok';
}

export class ClientProgressDto {
  @ApiProperty()
  @IsNumber()
  @Min(0)
  @Max(100)
  progress: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  message?: string;
}
