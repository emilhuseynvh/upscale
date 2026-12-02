import { IsString, IsNumber, IsOptional, IsBoolean, Min, Max, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateJobDto {
  @ApiProperty()
  @IsString()
  inputKey: string;

  @ApiProperty()
  @IsString()
  inputFilename: string;

  @ApiProperty()
  @IsNumber()
  inputSize: number;

  @ApiProperty({ required: false, description: 'Upscaled in the browser (WebGPU) instead of the server worker' })
  @IsOptional()
  @IsBoolean()
  clientSide?: boolean;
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

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  failed?: boolean;
}
