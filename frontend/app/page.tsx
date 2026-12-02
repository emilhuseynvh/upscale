"use client";
import { useState, useRef, useEffect, useCallback } from "react";
import {
  chooseEngine,
  upscaleInBrowser,
  readLocalMeta,
  planSizes,
  markGpuFailed,
  BROWSER_MAX_SECONDS,
  type VideoMeta,
  type EngineChoice,
  type Stage,
  type Progress,
} from "../lib/browserUpscale";
import { strings, detectLang, formatDuration, type Lang, type Strings } from "../lib/i18n";

const API = process.env.NEXT_PUBLIC_API_URL || "";
const MAX_BYTES = 1024 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|mpe?g|3gp)$/i;

type Job = {
  id: string;
  status: string;
  progress: number;
  progressMessage: string | null;
  errorMessage: string | null;
  inputFilename: string;
  inputSize: number;
  outputWidth: number | null;
  outputHeight: number | null;
  outputSize: number | null;
  queuePosition: number | null;
  createdAt: string;
};

type UploadResult = { inputKey: string; inputSize: number; inputFilename: string; meta: VideoMeta | null };
type Picked = { file: File; meta: { width: number; height: number; duration: number } | null; reading: boolean };
type Work =
  | { phase: "upload"; pct: number }
  | { phase: "process"; jobId: string; stage: Stage | null; progress: Progress | null }
  | { phase: "finish"; jobId: string; pct: number };

class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

function messageOf(body: any, fallback: string) {
  const m = body?.message;
  return Array.isArray(m) ? m.join(", ") : m || fallback;
}

function xhrUpload<T>(url: string, token: string, form: FormData, onProgress: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new ApiError(messageOf(body, ""), xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("", 0));
    xhr.send(form);
  });
}

function formatSize(bytes: number) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + " GB";
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + " MB";
  return Math.max(1, Math.round(bytes / 1e3)) + " KB";
}

function parseProgress(message: string | null): Progress | null {
  if (!message || message[0] !== "{") return null;
  try {
    const p = JSON.parse(message);
    return typeof p.done === "number" && typeof p.total === "number" ? p : null;
  } catch {
    return null;
  }
}

function Bar({ pct, tone = "blue" }: { pct: number; tone?: "blue" | "green" }) {
  return (
    <div className="bg-gray-800 rounded-full h-2 overflow-hidden">
      <div
        className={`${tone === "green" ? "bg-green-500" : "bg-blue-500"} h-full transition-all duration-500`}
        style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
      />
    </div>
  );
}

function LangToggle({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <div className="flex bg-gray-800 rounded-lg p-0.5 text-xs">
      {(["az", "en"] as Lang[]).map((l) => (
        <button
          key={l}
          onClick={() => onChange(l)}
          className={`px-2.5 py-1 rounded-md font-medium transition ${lang === l ? "bg-gray-600 text-white" : "text-gray-400 hover:text-white"}`}
        >{l.toUpperCase()}</button>
      ))}
    </div>
  );
}

export default function Home() {
  const [lang, setLang] = useState<Lang>("az");
  const t = strings[lang];
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  const [engine, setEngine] = useState<EngineChoice | null>(null);
  const [cloudMax, setCloudMax] = useState(60);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;

  useEffect(() => {
    setLang(detectLang());
    setToken(localStorage.getItem("token"));
    setReady(true);
    chooseEngine().then(setEngine).catch(() => setEngine({ mode: "cloud", reason: "unsupported" }));
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  function changeLang(l: Lang) {
    setLang(l);
    try { localStorage.setItem("upscale.lang", l); } catch {}
  }

  const logout = useCallback(() => {
    setToken(null);
    localStorage.removeItem("token");
    setJobs([]);
    setPicked(null);
  }, []);

  const api = useCallback(async (path: string, init?: { method?: string; body?: unknown }) => {
    let res: Response;
    try {
      res = await fetch(`${API}${path}`, {
        method: init?.method || (init?.body !== undefined ? "POST" : "GET"),
        headers: {
          ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {}),
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    } catch {
      throw new ApiError("", 0);
    }
    const data = await res.json().catch(() => null);
    if (res.status === 401 && tokenRef.current && !path.startsWith("/api/auth")) logout();
    if (!res.ok) throw new ApiError(messageOf(data, ""), res.status);
    return data;
  }, [logout]);

  const fetchJobs = useCallback(async () => {
    if (!tokenRef.current) return;
    try { setJobs(await api("/api/jobs")); } catch {}
  }, [api]);

  const hasActive = jobs.some((j) => j.status !== "COMPLETED" && j.status !== "FAILED");
  useEffect(() => {
    if (!token) return;
    fetchJobs();
    api("/api/jobs/limits").then((l) => l?.cloudMaxSeconds && setCloudMax(l.cloudMaxSeconds)).catch(() => {});
  }, [token, fetchJobs, api]);
  useEffect(() => {
    if (!token) return;
    const interval = setInterval(fetchJobs, hasActive ? 3000 : 15000);
    return () => clearInterval(interval);
  }, [token, hasActive, fetchJobs]);

  useEffect(() => {
    if (!work) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [work]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    try {
      const body = authMode === "register" ? { email, password, name } : { email, password };
      const data = await api(`/api/auth/${authMode}`, { body });
      localStorage.setItem("token", data.accessToken);
      setToken(data.accessToken);
      setPassword("");
    } catch (err: any) {
      const m = String(err.message || "").toLowerCase();
      if (err.status === 0) setAuthError(t.networkError);
      else if (m.includes("already")) setAuthError(t.authExists);
      else if (m.includes("password must")) setAuthError(t.authWeak);
      else if (m.includes("email must")) setAuthError(t.authEmail);
      else if (m.includes("name")) setAuthError(t.authName);
      else setAuthError(t.authInvalid);
    } finally {
      setAuthBusy(false);
    }
  }

  // A file this browser cannot decode locally can still be processed in the cloud.
  const mode: "browser" | "cloud" =
    engine?.mode === "browser" && !(picked && !picked.reading && !picked.meta) ? "browser" : "cloud";

  function validate(p: Picked | null): string {
    if (!p) return "";
    if (p.file.size > MAX_BYTES) return t.tooBig;
    if (!p.file.type.startsWith("video/") && !VIDEO_EXT.test(p.file.name)) return t.notVideo;
    if (p.meta) {
      if (mode === "cloud" && p.meta.duration > cloudMax) return t.tooLongCloud(cloudMax);
      if (mode === "browser" && p.meta.duration > BROWSER_MAX_SECONDS) return t.tooLongBrowser(BROWSER_MAX_SECONDS);
    }
    return "";
  }
  const pickedError = validate(picked);

  async function pick(file: File | undefined | null) {
    if (!file || work) return;
    setError("");
    setNotice("");
    setPicked({ file, meta: null, reading: true });
    const meta = await readLocalMeta(file);
    setPicked((cur) => (cur?.file === file ? { file, meta, reading: false } : cur));
  }

  async function runInBrowser(jobId: string, file: File, meta: VideoMeta) {
    const controller = new AbortController();
    let lastMessage = "";
    let lastPct = 0;
    let takenOver = false;
    let gpuPhase = true;
    const beat = async () => {
      try {
        const r = await api(`/api/jobs/${jobId}/progress`, { body: { progress: Math.min(98, lastPct), message: lastMessage } });
        if (r?.takenOver) {
          takenOver = true;
          controller.abort();
        }
      } catch {}
    };
    const heartbeat = setInterval(beat, 10_000);
    const wakeLock = await (navigator as any).wakeLock?.request("screen").catch(() => null);

    const toCloud = async () => {
      await api(`/api/jobs/${jobId}/fallback`, { body: {} }).catch(() => {});
      setNotice(t.movedToCloud);
    };

    try {
      setWork({ phase: "process", jobId, stage: null, progress: null });
      const blob = await upscaleInBrowser(file, meta, {
        signal: controller.signal,
        onStage: (stage) => setWork({ phase: "process", jobId, stage, progress: null }),
        onProgress: (progress) => {
          lastPct = (progress.done / progress.total) * 100;
          lastMessage = JSON.stringify(progress);
          setWork({ phase: "process", jobId, stage: null, progress });
        },
      });

      gpuPhase = false;
      lastPct = 98;
      setWork({ phase: "finish", jobId, pct: 0 });
      const form = new FormData();
      form.append("video", blob, "upscaled.mp4");
      await xhrUpload(`${API}/api/jobs/${jobId}/result`, tokenRef.current!, form, (pct) => setWork({ phase: "finish", jobId, pct }));
    } catch (e: any) {
      if (takenOver) {
        setNotice(t.movedToCloud);
      } else {
        // Only a failure of the GPU step itself means this device should use the cloud from now on.
        const videoProblem = /decoded|Loading video|Reading a frame/i.test(String(e?.message));
        if (gpuPhase && !videoProblem) {
          markGpuFailed();
          setEngine({ mode: "cloud", reason: "failed-before" });
        }
        await toCloud();
      }
    } finally {
      clearInterval(heartbeat);
      wakeLock?.release?.().catch(() => {});
      setWork(null);
      fetchJobs();
    }
  }

  async function start() {
    if (!picked || picked.reading || pickedError || work || !token) return;
    const { file } = picked;
    const useBrowser = mode === "browser";
    setError("");
    setNotice("");
    setWork({ phase: "upload", pct: 0 });

    let job: Job;
    let up: UploadResult;
    try {
      const form = new FormData();
      form.append("video", file);
      up = await xhrUpload<UploadResult>(`${API}/api/upload`, token, form, (pct) => setWork({ phase: "upload", pct }));
      job = await api("/api/jobs", {
        body: { inputKey: up.inputKey, inputSize: up.inputSize, inputFilename: up.inputFilename, clientSide: useBrowser && !!up.meta },
      });
    } catch (e: any) {
      setWork(null);
      if (e.status === 0) setError(t.networkError);
      else if (/up to \d+ seconds/i.test(e.message)) setError(t.tooLongCloud(cloudMax));
      else if (/not supported|could not be read/i.test(e.message)) setError(t.notVideo);
      else if (e.status === 413) setError(t.tooBig);
      else setError(t.uploadFailed);
      return;
    }

    setPicked(null);
    if (fileRef.current) fileRef.current.value = "";
    fetchJobs();
    if (useBrowser && up.meta) await runInBrowser(job.id, file, up.meta);
    else setWork(null);
  }

  async function download(jobId: string) {
    setDownloading(jobId);
    try {
      const data = await api(`/api/download/${jobId}`);
      const url = data.url.startsWith("/") ? `${API}${data.url}` : data.url;
      if (work) {
        // A hidden frame downloads without leaving the page while a video is still processing here.
        const frame = document.createElement("iframe");
        frame.style.display = "none";
        frame.src = url;
        document.body.appendChild(frame);
        setTimeout(() => frame.remove(), 5 * 60_000);
      } else {
        window.location.assign(url);
      }
    } catch (e: any) {
      setError(e.status === 0 ? t.networkError : t.failedGeneric);
    } finally {
      setTimeout(() => setDownloading(null), 1500);
    }
  }

  async function remove(jobId: string) {
    if (!confirm(t.removeConfirm)) return;
    await api(`/api/jobs/${jobId}`, { method: "DELETE" }).catch(() => {});
    fetchJobs();
  }

  if (!ready) return <div className="min-h-screen" />;

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <div className="flex justify-end mb-3"><LangToggle lang={lang} onChange={changeLang} /></div>
          <form onSubmit={handleAuth} className="bg-gray-900 rounded-2xl p-8 border border-gray-800">
            <h1 className="text-2xl font-bold mb-1 text-center">Upscale</h1>
            <p className="text-gray-400 text-sm text-center mb-6">{t.tagline}</p>

            <div className="flex mb-4 bg-gray-800 rounded-lg p-1">
              {(["login", "register"] as const).map((m) => (
                <button
                  key={m} type="button"
                  onClick={() => { setAuthMode(m); setAuthError(""); }}
                  className={`flex-1 py-2 rounded-md text-sm font-medium transition ${authMode === m ? "bg-gray-700 text-white" : "text-gray-400"}`}
                >{m === "login" ? t.login : t.register}</button>
              ))}
            </div>

            {authMode === "register" && (
              <input
                type="text" placeholder={t.name} value={name} required autoComplete="name"
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 mb-3 text-base focus:outline-none focus:border-blue-500"
              />
            )}
            <input
              type="email" placeholder={t.email} value={email} required autoComplete="email"
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 mb-3 text-base focus:outline-none focus:border-blue-500"
            />
            <input
              type="password" placeholder={t.password} value={password} required
              minLength={authMode === "register" ? 8 : undefined}
              autoComplete={authMode === "register" ? "new-password" : "current-password"}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 text-base focus:outline-none focus:border-blue-500"
            />
            {authMode === "register" && <p className="text-gray-500 text-xs mt-1.5">{t.passwordHint}</p>}

            {authError && <p className="text-red-400 text-sm mt-3" role="alert">{authError}</p>}

            <button
              type="submit" disabled={authBusy}
              className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-60 py-3 rounded-lg font-medium transition mt-4"
            >{authMode === "login" ? t.login : t.register}</button>
          </form>
        </div>
      </div>
    );
  }

  const sizes = picked?.meta ? planSizes(picked.meta.width, picked.meta.height) : null;
  const eta = (p: Progress | null) => (p && p.done > 1 ? t.left(formatDuration(t, p.etaSec)) : "");
  const stageText = (s: Stage | null) =>
    s === "engine" ? t.stageEngine : s === "model" ? t.stageModel : s === "video" ? t.stageVideo : t.stageFirst;

  return (
    <div className="min-h-screen p-4 md:p-8 max-w-3xl mx-auto">
      <header className="flex justify-between items-center mb-8 gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">Upscale</h1>
          <p className="text-gray-400 text-sm">{t.tagline}</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <LangToggle lang={lang} onChange={changeLang} />
          <button onClick={logout} className="text-gray-400 hover:text-white text-sm transition">{t.logout}</button>
        </div>
      </header>

      <section className="bg-gray-900 rounded-2xl p-5 md:p-6 border border-gray-800 mb-8">
        <input
          ref={fileRef} type="file" accept="video/*" className="hidden"
          onChange={(e) => pick(e.target.files?.[0])}
        />

        {!work && !picked && (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0]); }}
            className={`w-full border-2 border-dashed rounded-xl py-12 px-4 text-center transition ${dragging ? "border-blue-500 bg-blue-500/10" : "border-gray-700 hover:border-gray-500"}`}
          >
            <svg className="mx-auto mb-3 text-gray-500" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 16V4m0 0l-4 4m4-4l4 4" /><path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
            </svg>
            <p className="font-medium">{t.dropTitle}</p>
            <p className="text-gray-500 text-sm mt-1">{t.dropHint}</p>
          </button>
        )}

        {!work && picked && (
          <div>
            <div className="flex items-start justify-between gap-3 bg-gray-800/60 rounded-xl p-4">
              <div className="min-w-0">
                <p className="font-medium text-sm truncate">{picked.file.name}</p>
                <p className="text-gray-400 text-xs mt-1">
                  {formatSize(picked.file.size)}
                  {picked.reading && ` · ${t.reading}`}
                  {picked.meta && ` · ${formatDuration(t, picked.meta.duration)}`}
                </p>
                {sizes && picked.meta && (
                  <p className="text-xs mt-2">
                    <span className="text-gray-400">{picked.meta.width}×{picked.meta.height}</span>
                    <span className="text-gray-500 mx-2">→</span>
                    <span className="text-green-400 font-medium">{sizes.outW}×{sizes.outH} · 4K</span>
                  </p>
                )}
              </div>
              <button onClick={() => fileRef.current?.click()} className="text-blue-400 hover:text-blue-300 text-xs whitespace-nowrap">{t.chooseOther}</button>
            </div>

            {pickedError ? (
              <p className="text-red-400 text-sm mt-3" role="alert">{pickedError}</p>
            ) : (
              <div className="mt-3 text-xs text-gray-400">
                <span className={`inline-block px-2 py-0.5 rounded-md mr-2 font-medium ${mode === "browser" ? "bg-green-900/40 text-green-400" : "bg-blue-900/40 text-blue-300"}`}>
                  {mode === "browser" ? t.modeBrowserTitle : t.modeCloudTitle}
                </span>
                {mode === "browser"
                  ? t.modeBrowserDesc
                  : engine?.mode === "cloud" && engine.reason === "mobile"
                    ? `${t.modeCloudDesc(cloudMax)} ${t.modeCloudMobile}`
                    : t.modeCloudDesc(cloudMax)}
              </div>
            )}

            <button
              onClick={start}
              disabled={picked.reading || !!pickedError || !engine}
              className="w-full mt-4 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-700 disabled:text-gray-500 py-3 rounded-lg font-medium transition"
            >{t.start}</button>
          </div>
        )}

        {work && (
          <div aria-live="polite">
            <div className="flex justify-between text-sm mb-2">
              <span className="font-medium">
                {work.phase === "upload" ? t.stepUpload : work.phase === "process" ? t.stepProcess : t.stepFinish}
              </span>
              <span className="text-gray-300">
                {work.phase === "upload" && `${work.pct}%`}
                {work.phase === "process" && work.progress && `${Math.floor((work.progress.done / work.progress.total) * 100)}%`}
                {work.phase === "finish" && `${work.pct}%`}
              </span>
            </div>
            <Bar pct={work.phase === "process" ? (work.progress ? (work.progress.done / work.progress.total) * 100 : 0) : work.pct} />
            <p className="text-gray-400 text-xs mt-2 min-h-4">
              {work.phase === "process" && !work.progress && stageText(work.stage)}
              {work.phase === "process" && work.progress && [t.frames(work.progress.done, work.progress.total), eta(work.progress)].filter(Boolean).join(" · ")}
            </p>
            {work.phase !== "upload" && <p className="text-yellow-500/90 text-xs mt-1">{t.keepOpen}</p>}
          </div>
        )}

        {error && (
          <div className="mt-4 flex justify-between gap-3 bg-red-950/50 border border-red-900/60 rounded-lg px-4 py-3 text-sm text-red-300" role="alert">
            <span>{error}</span>
            <button onClick={() => setError("")} className="text-red-400 hover:text-red-200 text-xs whitespace-nowrap">{t.dismiss}</button>
          </div>
        )}
        {notice && (
          <div className="mt-4 flex justify-between gap-3 bg-blue-950/50 border border-blue-900/60 rounded-lg px-4 py-3 text-sm text-blue-200" role="status">
            <span>{notice}</span>
            <button onClick={() => setNotice("")} className="text-blue-300 hover:text-white text-xs whitespace-nowrap">{t.dismiss}</button>
          </div>
        )}
      </section>

      <section>
        <h2 className="font-semibold mb-4">{t.jobs}</h2>
        {jobs.length === 0 ? (
          <p className="text-gray-500 text-sm">{t.noJobs}</p>
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => <JobCard key={job.id} job={job} t={t} cloudMax={cloudMax} local={work && "jobId" in work && work.jobId === job.id} downloading={downloading === job.id} onDownload={download} onRemove={remove} />)}
          </div>
        )}
      </section>
    </div>
  );
}

function JobCard({ job, t, cloudMax, local, downloading, onDownload, onRemove }: {
  job: Job;
  t: Strings;
  cloudMax: number;
  local: boolean | null;
  downloading: boolean;
  onDownload: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const done = job.status === "COMPLETED";
  const failed = job.status === "FAILED";
  const queued = job.status === "PENDING";
  const finishing = job.status === "ENCODING";
  const progress = parseProgress(job.progressMessage);

  const label = done ? t.stDone : failed ? t.stFailed : queued
    ? (job.queuePosition && job.queuePosition > 1 ? t.stQueuedPos(job.queuePosition) : t.stQueued)
    : finishing ? t.stFinishing : t.stProcessing;
  const tone = done ? "bg-green-900/40 text-green-400" : failed ? "bg-red-900/40 text-red-400" : queued ? "bg-gray-800 text-gray-300" : "bg-blue-900/40 text-blue-300";

  return (
    <div className="bg-gray-900 rounded-xl p-4 border border-gray-800">
      <div className="flex justify-between items-start gap-3">
        <div className="min-w-0">
          <p className="font-medium text-sm truncate">{job.inputFilename}</p>
          <p className="text-gray-500 text-xs mt-0.5">{formatSize(job.inputSize)} · {new Date(job.createdAt).toLocaleString()}</p>
        </div>
        <span className={`text-xs font-medium px-2 py-1 rounded-md whitespace-nowrap ${tone}`}>{label}</span>
      </div>

      {!done && !failed && !queued && (
        <div className="mt-3">
          {local ? (
            <p className="text-gray-400 text-xs">{t.inThisTab}</p>
          ) : (
            <>
              <Bar pct={finishing ? 99 : job.progress} />
              <p className="text-gray-400 text-xs mt-1.5">
                {progress
                  ? [t.frames(progress.done, progress.total), progress.done > 1 ? t.left(formatDuration(t, progress.etaSec)) : ""].filter(Boolean).join(" · ")
                  : `${Math.round(job.progress)}%`}
              </p>
            </>
          )}
        </div>
      )}

      {failed && (
        <div className="mt-3 flex justify-between items-center gap-3">
          <p className="text-red-300/90 text-xs">
            {/longer than \d+ seconds|up to \d+s/i.test(job.errorMessage || "") ? t.failedTooLong(cloudMax) : t.failedGeneric}
          </p>
          <button onClick={() => onRemove(job.id)} className="text-gray-500 hover:text-red-400 text-xs whitespace-nowrap">{t.remove}</button>
        </div>
      )}

      {done && (
        <div className="mt-3 flex justify-between items-center gap-3">
          <span className="text-gray-400 text-xs">
            {job.outputWidth}×{job.outputHeight}{job.outputSize ? ` · ${formatSize(job.outputSize)}` : ""}
          </span>
          <div className="flex items-center gap-3">
            <button onClick={() => onRemove(job.id)} className="text-gray-500 hover:text-red-400 text-xs">{t.remove}</button>
            <button
              onClick={() => onDownload(job.id)} disabled={downloading}
              className="bg-green-600 hover:bg-green-700 disabled:opacity-60 px-4 py-2 rounded-lg text-sm font-medium transition"
            >{downloading ? t.preparing : t.download}</button>
          </div>
        </div>
      )}
    </div>
  );
}
