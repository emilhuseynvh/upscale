import { S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';

export function createS3Client(config: ConfigService): S3Client {
  return new S3Client({
    endpoint: config.get('S3_ENDPOINT'),
    region: config.get('S3_REGION', 'auto'),
    credentials: {
      accessKeyId: config.get('S3_ACCESS_KEY', ''),
      secretAccessKey: config.get('S3_SECRET_KEY', ''),
    },
    forcePathStyle: true,
  });
}
