import { diskStorage } from 'multer';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

// Uploads are streamed to disk (same volume as their final location) instead of being buffered in RAM.
export function diskUpload(maxBytes: number) {
  const dir = path.join(process.env.UPLOAD_DIR || '/opt/upscale/uploads', 'tmp');
  return {
    storage: diskStorage({
      destination: (_req, _file, cb) => {
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (_req, _file, cb) => cb(null, randomUUID()),
    }),
    limits: { fileSize: maxBytes },
  };
}
