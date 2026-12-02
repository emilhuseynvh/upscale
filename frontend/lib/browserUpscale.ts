import type { InferenceSession, Tensor } from "onnxruntime-web";

export type VideoMeta = {
  width: number;
  height: number;
  fps: number;
  duration: number;
  hasAudio: boolean;
};

export type Progress = {
  done: number;
  total: number;
  secPerFrame: number;
  etaSec: number;
};

type Ort = typeof import("onnxruntime-web");

const MODEL_URL = "/models/realesr-general-x4v3.onnx";
const ORT_BASE = "/ort/";
const TARGET_SHORT_SIDE = 2160;
// Larger inputs are downscaled first; 4x of 720p already exceeds 4K.
const MAX_AI_INPUT = 720;
const TILE = 360;
const PAD = 12;
const CODECS = ["avc1.640034", "avc1.640033", "avc1.4d0034"];

let ortPromise: Promise<Ort> | null = null;
let sessionPromise: Promise<InferenceSession> | null = null;

function loadOrt(): Promise<Ort> {
  ortPromise ??= new Promise((resolve, reject) => {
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
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: "avc" },
    };
    const res = await VideoEncoder.isConfigSupported(config).catch(() => null);
    if (res?.supported) return config;
  }
  return null;
}

export async function checkBrowserSupport(): Promise<{ ok: boolean; reason?: string }> {
  if (typeof window === "undefined") return { ok: false, reason: "No window" };
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return { ok: false, reason: "WebGPU not supported in this browser" };
  const adapter = await gpu.requestAdapter().catch(() => null);
  if (!adapter) return { ok: false, reason: "No GPU adapter available" };
  if (typeof VideoEncoder === "undefined") return { ok: false, reason: "Video encoding not supported" };
  if (!(await pickEncoderConfig(3840, 2160, 30))) return { ok: false, reason: "4K H.264 encoding not supported" };
  return { ok: true };
}

function once(el: EventTarget, ev: string) {
  return new Promise<void>((resolve, reject) => {
    const ok = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("Video could not be decoded in this browser")); };
    const cleanup = () => {
      el.removeEventListener(ev, ok);
      el.removeEventListener("error", fail);
    };
    el.addEventListener(ev, ok, { once: true });
    el.addEventListener("error", fail, { once: true });
  });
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
  for (let y0 = 0; y0 < inH; y0 += TILE) {
    for (let x0 = 0; x0 < inW; x0 += TILE) {
      const x1 = Math.min(inW, x0 + TILE);
      const y1 = Math.min(inH, y0 + TILE);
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

      const input = new ort.Tensor("float32", data, [1, 3, th, tw]);
      const result = await session.run({ input });
      const out = result.output as Tensor;
      const o = (await out.getData()) as Float32Array;
      input.dispose();
      out.dispose();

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
  onProgress: (p: Progress) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const [ort, session, { Muxer, ArrayBufferTarget }] = await Promise.all([
    loadOrt(),
    loadSession(),
    import("mp4-muxer"),
  ]);

  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;

  let encoder: VideoEncoder | null = null;
  try {
    await once(video, "loadeddata");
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
    const started = performance.now();

    for (let i = 0; i < total; i++) {
      if (signal?.aborted) throw new Error("Cancelled");
      if (encodeError) throw encodeError;

      video.currentTime = Math.min((i + 0.5) / fps, Math.max(0, duration - 0.001));
      await once(video, "seeked");

      inCtx.drawImage(video, 0, 0, inW, inH);
      const src = inCtx.getImageData(0, 0, inW, inH).data;
      await upscaleFrame(ort, session, src, inW, inH, aiImage.data);
      aiCtx.putImageData(aiImage, 0, 0);
      outCtx.drawImage(aiCanvas, 0, 0, outW, outH);

      const frame = new VideoFrame(outCanvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 3) {
        await new Promise((r) => encoder!.addEventListener("dequeue", r, { once: true }));
      }

      const secPerFrame = (performance.now() - started) / 1000 / (i + 1);
      onProgress({ done: i + 1, total, secPerFrame, etaSec: Math.round(secPerFrame * (total - i - 1)) });
    }

    await encoder.flush();
    if (encodeError) throw encodeError;
    muxer.finalize();
    return new Blob([muxer.target.buffer], { type: "video/mp4" });
  } finally {
    if (encoder && encoder.state !== "closed") encoder.close();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
