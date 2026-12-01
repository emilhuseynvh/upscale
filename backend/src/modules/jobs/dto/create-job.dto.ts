import { IsString, IsNumber, IsOptional } from 'class-validator';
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
}
