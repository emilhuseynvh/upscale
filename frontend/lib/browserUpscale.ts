import type { InferenceSession, Tensor } from "onnxruntime-web";

export type VideoMeta = {
  width: number;
  height: number;
  fps: number;
  duration: number;
  hasAudio: boolean;
};

export type Progress = { done: number; total: number; etaSec: number };
export type Stage = "engine" | "model" | "video" | "first";
export type EngineChoice = { mode: "browser" } | { mode: "cloud"; reason: "mobile" | "unsupported" | "failed-before" };

type Ort = typeof import("onnxruntime-web");

const MODEL_URL = "/models/realesr-general-x4v3.onnx";
const ORT_BASE = "/ort/";
const TARGET_SHORT_SIDE = 2160;
// AI time grows with input pixels, and 4x of 540p is exactly 4K: anything larger would be computed and thrown away.
const MAX_AI_INPUT = TARGET_SHORT_SIDE / 4;
// Frames are split into equal tiles no larger than this, so a 960x540 frame is two tiles with little overlap.
const MAX_TILE = 540;
const PAD = 12;
const CODECS = ["avc1.640034", "avc1.640033", "avc1.4d0034"];
const GPU_FAIL_KEY = "upscale.gpuFailedAt";
const GPU_FAIL_TTL_MS = 7 * 24 * 3600 * 1000;

// The finished video is held in memory until upload, so browser mode is capped.
export const BROWSER_MAX_SECONDS = 180;

export class StalledError extends Error {}

let ortPromise: Promise<Ort> | null = null;
let sessionPromise: Promise<InferenceSession> | null = null;
let selfTestPromise: Promise<void> | null = null;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new StalledError(`${what} timed out`)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

function loadOrt(): Promise<Ort> {
  ortPromise ??= new Promise<Ort>((resolve, reject) => {
    const w = window as unknown as { ort?: Ort };
    if (w.ort) return resolve(w.ort);
    const s = document.createElement("script");
    s.src = `${ORT_BASE}ort.webgpu.min.js`;
    s.onload = () => {
      w.ort!.env.wasm.wasmPaths = ORT_BASE;
      resolve(w.ort!);
    };
    s.onerror = () => reject(new Error("AI engine failed to load"));
    document.head.appendChild(s);
  });
  ortPromise.catch(() => (ortPromise = null));
  return ortPromise;
}

function loadSession(): Promise<InferenceSession> {
  sessionPromise ??= loadOrt().then((ort) =>
    ort.InferenceSession.create(MODEL_URL, {
      executionProviders: ["webgpu"],
      graphOptimizationLevel: "all",
    }),
  );
  sessionPromise.catch(() => (sessionPromise = null));
  return sessionPromise;
}

async function runTile(ort: Ort, session: InferenceSession, data: Float32Array, w: number, h: number) {
  const input = new ort.Tensor("float32", data, [1, 3, h, w]);
  const result = await session.run({ input });
  const out = result.output as Tensor;
  const pixels = (await out.getData()) as Float32Array;
  input.dispose();
  out.dispose();
  return pixels;
}

/** Runs one real tile through the GPU so a device that hangs or returns garbage is caught before any job starts. */
function selfTest(onStage: (s: Stage) => void): Promise<void> {
  selfTestPromise ??= (async () => {
    onStage("engine");
    const ort = await withTimeout(loadOrt(), 120_000, "Loading AI engine");
    onStage("model");
    const session = await withTimeout(loadSession(), 120_000, "Preparing AI model");
    const size = 96;
    const data = new Float32Array(3 * size * size).fill(0.5);
    const out = await withTimeout(runTile(ort, session, data, size, size), 60_000, "GPU test");
    const mid = out[Math.floor(out.length / 2)];
    if (out.length !== 3 * size * 4 * size * 4 || !Number.isFinite(mid) || Math.abs(mid - 0.5) > 0.2) {
      throw new Error("GPU produced an invalid result");
    }
  })();
  selfTestPromise.catch(() => (selfTestPromise = null));
  return selfTestPromise;
}

const even = (n: number) => {
  const r = Math.round(n);
  return r % 2 === 0 ? r : r + 1;
};

export function planSizes(w: number, h: number) {
  const pre = Math.min(1, MAX_AI_INPUT / Math.min(w, h));
  const inW = even(w * pre);
  const inH = even(h * pre);
  const scale = TARGET_SHORT_SIDE / (Math.min(inW, inH) * 4);
  return { inW, inH, outW: even(inW * 4 * scale), outH: even(inH * 4 * scale) };
}

async function pickEncoderConfig(width: number, height: number, fps: number) {
  const bitrate = Math.min(60e6, Math.round(width * height * fps * 0.1));
  for (const codec of CODECS) {
    const config: VideoEncoderConfig = { codec, width, height, bitrate, framerate: fps, avc: { format: "avc" } };
    const res = await withTimeout(VideoEncoder.isConfigSupported(config), 5000, "Encoder check").catch(() => null);
    if (res?.supported) return config;
  }
  return null;
}

export function isMobileDevice() {
  const ua = navigator.userAgent;
  const iPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || iPadOS;
}

export function markGpuFailed() {
  try { localStorage.setItem(GPU_FAIL_KEY, String(Date.now())); } catch {}
}

/** Phones and tablets go to the cloud: their GPUs and memory limits make in-browser 4K unreliable. */
export async function chooseEngine(): Promise<EngineChoice> {
  if (new URLSearchParams(location.search).get("mode") === "cloud") return { mode: "cloud", reason: "unsupported" };
  if (isMobileDevice()) return { mode: "cloud", reason: "mobile" };
  try {
    const failedAt = Number(localStorage.getItem(GPU_FAIL_KEY) || 0);
    if (failedAt && Date.now() - failedAt < GPU_FAIL_TTL_MS) return { mode: "cloud", reason: "failed-before" };
  } catch {}

  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu || typeof VideoEncoder === "undefined" || typeof OffscreenCanvas === "undefined") {
    return { mode: "cloud", reason: "unsupported" };
  }
  const adapter = await withTimeout(gpu.requestAdapter(), 5000, "GPU check").catch(() => null);
  if (!adapter) return { mode: "cloud", reason: "unsupported" };
  if (!(await pickEncoderConfig(3840, 2160, 30))) return { mode: "cloud", reason: "unsupported" };
  return { mode: "browser" };
}

function once(el: EventTarget, ev: string, ms: number, what: string) {
  return withTimeout(
    new Promise<void>((resolve, reject) => {
      const ok = () => { cleanup(); resolve(); };
      const fail = () => { cleanup(); reject(new Error("Video could not be decoded in this browser")); };
      const cleanup = () => {
        el.removeEventListener(ev, ok);
        el.removeEventListener("error", fail);
      };
      el.addEventListener(ev, ok, { once: true });
      el.addEventListener("error", fail, { once: true });
    }),
    ms,
    what,
  );
}

// Some browsers won't fetch media for a detached, never-played <video>; attach it and briefly play (muted inline play is allowed).
async function openVideo(url: string, needData: boolean) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.setAttribute("muted", "");
  video.preload = needData ? "auto" : "metadata";
  video.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
  document.body.appendChild(video);
  try {
    const ready = once(video, needData ? "loadeddata" : "loadedmetadata", needData ? 30_000 : 8000, "Loading video");
    video.src = url;
    video.load();
    await video.play().catch(() => {});
    await ready;
    video.pause();
    return video;
  } catch (e) {
    closeVideo(video);
    throw e;
  }
}

function closeVideo(video: HTMLVideoElement) {
  video.removeAttribute("src");
  video.load();
  video.remove();
}

/** Reads duration and size locally before uploading; null when this browser cannot decode the file. */
export async function readLocalMeta(file: File): Promise<{ width: number; height: number; duration: number } | null> {
  const url = URL.createObjectURL(file);
  try {
    const video = await openVideo(url, false);
    const meta = { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
    closeVideo(video);
    return meta.width && Number.isFinite(meta.duration) ? meta : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function upscaleFrame(
  ort: Ort,
  session: InferenceSession,
  src: Uint8ClampedArray,
  inW: number,
  inH: number,
  dst: Uint8ClampedArray,
) {
  const outW = inW * 4;
  const tileW = Math.ceil(inW / Math.ceil(inW / MAX_TILE));
  const tileH = Math.ceil(inH / Math.ceil(inH / MAX_TILE));
  for (let y0 = 0; y0 < inH; y0 += tileH) {
    for (let x0 = 0; x0 < inW; x0 += tileW) {
      const x1 = Math.min(inW, x0 + tileW);
      const y1 = Math.min(inH, y0 + tileH);
      const px0 = Math.max(0, x0 - PAD);
      const py0 = Math.max(0, y0 - PAD);
      const px1 = Math.min(inW, x1 + PAD);
      const py1 = Math.min(inH, y1 + PAD);
      const tw = px1 - px0;
      const th = py1 - py0;
      const plane = tw * th;

      const data = new Float32Array(3 * plane);
      for (let y = 0; y < th; y++) {
        let si = ((py0 + y) * inW + px0) * 4;
        let di = y * tw;
        for (let x = 0; x < tw; x++, si += 4, di++) {
          data[di] = src[si] / 255;
          data[plane + di] = src[si + 1] / 255;
          data[2 * plane + di] = src[si + 2] / 255;
        }
      }

      const o = await runTile(ort, session, data, tw, th);

      const ow = tw * 4;
      const oPlane = ow * th * 4;
      const offX = (x0 - px0) * 4;
      const offY = (y0 - py0) * 4;
      const cw = (x1 - x0) * 4;
      const ch = (y1 - y0) * 4;
      for (let y = 0; y < ch; y++) {
        let si = (offY + y) * ow + offX;
        let di = ((y0 * 4 + y) * outW + x0 * 4) * 4;
        for (let x = 0; x < cw; x++, si++, di += 4) {
          dst[di] = o[si] * 255;
          dst[di + 1] = o[oPlane + si] * 255;
          dst[di + 2] = o[2 * oPlane + si] * 255;
          dst[di + 3] = 255;
        }
      }
    }
  }
}

export async function upscaleInBrowser(
  file: File,
  meta: VideoMeta,
  hooks: { onProgress: (p: Progress) => void; onStage: (s: Stage) => void; signal: AbortSignal },
): Promise<Blob> {
  const { onProgress, onStage, signal } = hooks;
  const aborted = () => {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  };

  await selfTest(onStage);
  aborted();
  const [ort, session, { Muxer, ArrayBufferTarget }] = await Promise.all([loadOrt(), loadSession(), import("mp4-muxer")]);

  onStage("video");
  const url = URL.createObjectURL(file);
  let video: HTMLVideoElement | null = null;
  let encoder: VideoEncoder | null = null;
  try {
    video = await openVideo(url, true);
    aborted();
    onStage("first");
    const fps = meta.fps || 30;
    const duration = video.duration && Number.isFinite(video.duration) ? video.duration : meta.duration;
    const total = Math.max(1, Math.floor(duration * fps));
    const { inW, inH, outW, outH } = planSizes(video.videoWidth, video.videoHeight);

    const config = await pickEncoderConfig(outW, outH, fps);
    if (!config) throw new Error(`Encoding ${outW}x${outH} is not supported in this browser`);

    const inCanvas = new OffscreenCanvas(inW, inH);
    const inCtx = inCanvas.getContext("2d", { willReadFrequently: true })!;
    inCtx.imageSmoothingQuality = "high";
    const aiCanvas = new OffscreenCanvas(inW * 4, inH * 4);
    const aiCtx = aiCanvas.getContext("2d")!;
    const aiImage = aiCtx.createImageData(inW * 4, inH * 4);
    const outCanvas = new OffscreenCanvas(outW, outH);
    const outCtx = outCanvas.getContext("2d")!;
    outCtx.imageSmoothingQuality = "high";

    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: "avc", width: outW, height: outH, frameRate: fps },
      fastStart: "in-memory",
    });
    let encodeError: Error | null = null;
    encoder = new VideoEncoder({
      output: (chunk, m) => muxer.addVideoChunk(chunk, m),
      error: (e) => (encodeError = e as Error),
    });
    encoder.configure(config);

    const keyEvery = Math.max(1, Math.round(fps * 2));
    const frameUs = 1e6 / fps;
    let started = performance.now();

    for (let i = 0; i < total; i++) {
      aborted();
      if (encodeError) throw encodeError;

      const seeked = once(video, "seeked", 20_000, "Reading a frame");
      video.currentTime = Math.min((i + 0.5) / fps, Math.max(0, duration - 0.001));
      await seeked;

      inCtx.drawImage(video, 0, 0, inW, inH);
      const src = inCtx.getImageData(0, 0, inW, inH).data;
      // The first frame also compiles GPU shaders, so it gets more time.
      await withTimeout(upscaleFrame(ort, session, src, inW, inH, aiImage.data), i === 0 ? 60_000 : 30_000, "AI processing");
      aiCtx.putImageData(aiImage, 0, 0);
      outCtx.drawImage(aiCanvas, 0, 0, outW, outH);

      const frame = new VideoFrame(outCanvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 3) {
        await new Promise((r) => {
          encoder!.addEventListener("dequeue", r, { once: true });
          setTimeout(r, 50);
        });
      }

      // Exclude the shader-compiling first frame from the speed estimate.
      if (i === 0) started = performance.now();
      const perFrame = i === 0 ? 1 : (performance.now() - started) / 1000 / i;
      onProgress({ done: i + 1, total, etaSec: Math.round(perFrame * (total - i - 1)) });
    }

    await withTimeout(encoder.flush(), 60_000, "Finishing the video");
    if (encodeError) throw encodeError;
    muxer.finalize();
    return new Blob([muxer.target.buffer], { type: "video/mp4" });
  } finally {
    if (encoder && encoder.state !== "closed") encoder.close();
    if (video) closeVideo(video);
    URL.revokeObjectURL(url);
  }
}
