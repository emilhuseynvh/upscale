import { execFile } from 'child_process';
import { promisify } from 'util';

const run = promisify(execFile);

export interface VideoMeta {
  width: number;
  height: number;
  fps: number;
  duration: number;
  hasAudio: boolean;
  hdr: boolean;
}

export async function probeVideo(path: string): Promise<VideoMeta> {
  const { stdout } = await run(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', path],
    { maxBuffer: 10 * 1024 * 1024 },
  );
  const info = JSON.parse(stdout);
  const v = info.streams.find((s: any) => s.codec_type === 'video');
  if (!v) throw new Error('No video stream');

  let width = Number(v.width);
  let height = Number(v.height);
  let rotation = Number(v.tags?.rotate || 0);
  for (const sd of v.side_data_list || []) {
    if (sd.rotation !== undefined) rotation = Number(sd.rotation);
  }
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];

  const [num, den] = String(v.avg_frame_rate || v.r_frame_rate || '30/1').split('/').map(Number);
  let fps = den ? num / den : 30;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) fps = 30;

  return {
    width,
    height,
    fps,
    duration: Number(info.format?.duration || v.duration || 0),
    hasAudio: info.streams.some((s: any) => s.codec_type === 'audio'),
    hdr: v.color_transfer === 'arib-std-b67' || v.color_transfer === 'smpte2084',
  };
}
