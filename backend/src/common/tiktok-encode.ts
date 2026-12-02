import { spawn } from 'child_process';
import { VideoMeta } from './video-probe';

// TikTok delivers at most 1080p and re-compresses every upload, so the best input is a clean 1080p H.264 file.
const SHORT_SIDE = 1080;
const LONG_SIDE = 1920;
const MAX_FPS = 60;

const even = (n: number) => {
  const r = Math.round(n);
  return r % 2 === 0 ? r : r + 1;
};

export function tiktokSize(width: number, height: number) {
  const scale = Math.min(SHORT_SIDE / Math.min(width, height), LONG_SIDE / Math.max(width, height));
  return { width: even(width * scale), height: even(height * scale) };
}

export function tiktokArgs(input: string, output: string, meta: VideoMeta) {
  const { width, height } = tiktokSize(meta.width, meta.height);
  const fps = Math.min(MAX_FPS, meta.fps);
  const filters: string[] = [];
  if (meta.hdr) {
    // Phone HDR (HLG/PQ) looks washed out once TikTok treats it as SDR, so tone-map it properly first.
    filters.push(
      'zscale=t=linear:npl=100',
      'format=gbrpf32le',
      'zscale=p=bt709',
      'tonemap=tonemap=hable:desat=0',
      'zscale=t=bt709:m=bt709:r=tv',
    );
  }
  filters.push(`scale=${width}:${height}:flags=lanczos`, 'cas=0.3', 'format=yuv420p');

  return [
    '-v', 'error', '-y', '-progress', 'pipe:1', '-nostats',
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', filters.join(','),
    ...(meta.fps > MAX_FPS ? ['-r', String(MAX_FPS)] : []),
    '-c:v', 'libx264', '-preset', 'fast', '-profile:v', 'high', '-level', '4.2', '-crf', '17',
    '-g', String(Math.max(1, Math.round(fps * 2))),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-map_metadata', '-1', '-movflags', '+faststart',
    output,
  ];
}

/** Runs ffmpeg and reports 0-100 progress from its `-progress` output. */
export function runEncode(args: string[], duration: number, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args);
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      const last = [...chunk.toString().matchAll(/out_time_us=(\d+)/g)].pop();
      if (last && duration > 0) onProgress(Math.min(99, (Number(last[1]) / 1e6 / duration) * 100));
    });
    proc.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `ffmpeg exited with ${code}`))));
  });
}
