import os

import boto3
from botocore.config import Config as BotoConfig

from .config import config


class Storage:
    def __init__(self):
        self.client = boto3.client(
            "s3",
            endpoint_url=config.s3_endpoint,
            aws_access_key_id=config.s3_access_key,
            aws_secret_access_key=config.s3_secret_key,
            region_name=config.s3_region,
            config=BotoConfig(signature_version="s3v4"),
        )
        self.bucket = config.s3_bucket

    def download(self, key: str, local_path: str) -> str:
        os.makedirs(os.path.dirname(local_path), exist_ok=True)
        self.client.download_file(self.bucket, key, local_path)
        return local_path

    def upload(self, local_path: str, key: str, content_type: str = "video/mp4") -> str:
        self.client.upload_file(
            local_path, self.bucket, key,
            ExtraArgs={"ContentType": content_type},
        )
        return key

    def generate_presigned_url(self, key: str, expires_in: int = 3600) -> str:
        return self.client.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket, "Key": key},
            ExpiresIn=expires_in,
        )

    def delete(self, key: str):
        self.client.delete_object(Bucket=self.bucket, Key=key)
