"use client";
import { useState, useRef, useEffect, useCallback } from "react";
import { checkBrowserSupport, upscaleInBrowser, type VideoMeta } from "../lib/browserUpscale";

const API = process.env.NEXT_PUBLIC_API_URL || "";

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
  createdAt: string;
};

type UploadResult = {
  inputKey: string;
  inputSize: number;
  inputFilename: string;
  meta: VideoMeta | null;
};

type LocalWork = { jobId: string; stage: string; progress: number; detail: string };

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
      else reject(new Error(body?.message || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed (network error)"));
    xhr.send(form);
  });
}

function formatEta(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export default function Home() {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authError, setAuthError] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [engine, setEngine] = useState<{ mode: "checking" | "browser" | "server"; reason?: string }>({ mode: "checking" });
  const [local, setLocal] = useState<LocalWork | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const saved = localStorage.getItem("token");
    if (saved) setToken(saved);
    checkBrowserSupport().then((r) => setEngine(r.ok ? { mode: "browser" } : { mode: "server", reason: r.reason }));
  }, []);

  const fetchJobs = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API}/api/jobs`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) return logout();
      if (res.ok) setJobs(await res.json());
    } catch {}
  }, [token]);

  useEffect(() => {
    if (!token) return;
    fetchJobs();
    const interval = setInterval(fetchJobs, 3000);
    return () => clearInterval(interval);
  }, [token, fetchJobs]);

  useEffect(() => {
    if (!local) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [local]);

  async function handleAuth() {
    setAuthError("");
    try {
      const body = authMode === "register" ? { email, password, name } : { email, password };
      const res = await fetch(`${API}/api/auth/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(Array.isArray(data.message) ? data.message.join(", ") : data.message || "Auth failed");
      setToken(data.accessToken);
      localStorage.setItem("token", data.accessToken);
    } catch (e: any) {
      setAuthError(e.message);
    }
  }

  function logout() {
    setToken(null);
    localStorage.removeItem("token");
    setJobs([]);
  }

  async function api(path: string, body: unknown) {
    const res = await fetch(`${API}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message || `Request failed (${res.status})`);
    return data;
  }

  async function runInBrowser(jobId: string, file: File, meta: VideoMeta) {
    let lastReport = 0;
    try {
      setLocal({ jobId, stage: "AI upscaling in your browser", progress: 0, detail: "Loading AI model..." });
      const blob = await upscaleInBrowser(file, meta, (p) => {
        const pct = (p.done / p.total) * 100;
        const detail = `Frame ${p.done}/${p.total} · ${p.secPerFrame.toFixed(2)}s/frame · ~${formatEta(p.etaSec)} left`;
        setLocal({ jobId, stage: "AI upscaling in your browser", progress: pct, detail });
        if (Date.now() - lastReport > 5000) {
          lastReport = Date.now();
          api(`/api/jobs/${jobId}/progress`, { progress: Math.min(98, pct), message: detail }).catch(() => {});
        }
      });

      const form = new FormData();
      form.append("video", blob, "upscaled.mp4");
      await xhrUpload(`${API}/api/jobs/${jobId}/result`, token!, form, (pct) =>
        setLocal({ jobId, stage: "Uploading result", progress: pct, detail: `${(blob.size / 1e6).toFixed(1)} MB` }),
      );
    } catch (e: any) {
      await api(`/api/jobs/${jobId}/progress`, { progress: 0, failed: true, message: String(e.message).slice(0, 190) }).catch(() => {});
      alert(`Processing failed: ${e.message}`);
    } finally {
      setLocal(null);
      fetchJobs();
    }
  }

  async function handleUpload() {
    const file = fileRef.current?.files?.[0];
    if (!file || !token) return;

    setBusy(true);
    setUploadProgress(0);
    try {
      const form = new FormData();
      form.append("video", file);
      const up = await xhrUpload<UploadResult>(`${API}/api/upload`, token, form, setUploadProgress);

      const clientSide = engine.mode === "browser" && !!up.meta;
      const job: Job = await api("/api/jobs", {
        inputKey: up.inputKey,
        inputSize: up.inputSize,
        inputFilename: up.inputFilename,
        clientSide,
      });
      if (fileRef.current) fileRef.current.value = "";
      setUploadProgress(0);
      fetchJobs();

      if (clientSide) await runInBrowser(job.id, file, up.meta!);
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusy(false);
      setUploadProgress(0);
    }
  }

  async function handleDownload(jobId: string) {
    try {
      const res = await fetch(`${API}/api/download/${jobId}`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `Download failed (${res.status})`);

      if (!data.url.startsWith("/api/")) {
        window.open(data.url, "_blank");
        return;
      }
      const fileRes = await fetch(`${API}${data.url}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!fileRes.ok) throw new Error(`Download failed (${fileRes.status})`);
      const blobUrl = URL.createObjectURL(await fileRes.blob());
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = data.filename || "video_4k.mp4";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (e: any) {
      alert(e.message);
    }
  }

  function formatSize(bytes: number) {
    if (bytes > 1e9) return (bytes / 1e9).toFixed(1) + " GB";
    if (bytes > 1e6) return (bytes / 1e6).toFixed(1) + " MB";
    return (bytes / 1e3).toFixed(0) + " KB";
  }

  function statusColor(s: string) {
    if (s === "COMPLETED") return "text-green-400";
    if (s === "FAILED") return "text-red-400";
    if (s === "PENDING") return "text-gray-400";
    return "text-blue-400";
  }

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="bg-gray-900 rounded-2xl p-8 w-full max-w-sm border border-gray-800">
          <h1 className="text-2xl font-bold mb-1 text-center">Upscale</h1>
          <p className="text-gray-500 text-sm text-center mb-6">AI Video Upscaling to 4K</p>

          <div className="flex mb-4 bg-gray-800 rounded-lg p-1">
            <button
              onClick={() => setAuthMode("login")}
              className={`flex-1 py-2 rounded-md text-sm font-medium transition ${authMode === "login" ? "bg-gray-700 text-white" : "text-gray-400"}`}
            >Login</button>
            <button
              onClick={() => setAuthMode("register")}
              className={`flex-1 py-2 rounded-md text-sm font-medium transition ${authMode === "register" ? "bg-gray-700 text-white" : "text-gray-400"}`}
            >Register</button>
          </div>

          {authMode === "register" && (
            <input
              type="text" placeholder="Name" value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 mb-3 text-sm focus:outline-none focus:border-blue-500"
            />
          )}
          <input
            type="email" placeholder="Email" value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 mb-3 text-sm focus:outline-none focus:border-blue-500"
          />
          <input
            type="password" placeholder="Password" value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAuth()}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 mb-4 text-sm focus:outline-none focus:border-blue-500"
          />

          {authError && <p className="text-red-400 text-sm mb-3">{authError}</p>}

          <button
            onClick={handleAuth}
            className="w-full bg-blue-600 hover:bg-blue-700 py-3 rounded-lg font-medium transition"
          >{authMode === "login" ? "Login" : "Register"}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen p-4 md:p-8 max-w-4xl mx-auto">
      <div className="flex justify-between items-center mb-8">
        <div>
          <h1 className="text-2xl font-bold">Upscale</h1>
          <p className="text-gray-500 text-sm">AI Video Upscaling to 4K</p>
        </div>
        <button onClick={logout} className="text-gray-500 hover:text-white text-sm transition">Logout</button>
      </div>

      <div className="bg-gray-900 rounded-2xl p-6 border border-gray-800 mb-8">
        <div className="flex justify-between items-center mb-4">
          <h2 className="font-semibold">Upload Video</h2>
          <span className={`text-xs px-2 py-1 rounded-md ${engine.mode === "browser" ? "bg-green-900/40 text-green-400" : "bg-gray-800 text-gray-400"}`}>
            {engine.mode === "checking" && "Checking GPU..."}
            {engine.mode === "browser" && "AI runs on your GPU"}
            {engine.mode === "server" && "Server queue (slower)"}
          </span>
        </div>
        <div className="flex gap-3 items-center">
          <input
            ref={fileRef} type="file" accept="video/*" disabled={busy}
            className="flex-1 text-sm file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-gray-800 file:text-gray-300 hover:file:bg-gray-700 file:cursor-pointer"
          />
          <button
            onClick={handleUpload}
            disabled={busy || engine.mode === "checking"}
            className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-700 disabled:text-gray-500 px-6 py-2 rounded-lg font-medium text-sm transition whitespace-nowrap"
          >{uploadProgress > 0 ? `Uploading ${uploadProgress}%` : busy ? "Processing..." : "Upload & Upscale"}</button>
        </div>
        {engine.mode === "server" && engine.reason && (
          <p className="text-gray-500 text-xs mt-3">{engine.reason}. Use a recent Chrome or Edge for fast in-browser AI.</p>
        )}
        {uploadProgress > 0 && (
          <div className="mt-3 bg-gray-800 rounded-full h-2 overflow-hidden">
            <div className="bg-blue-500 h-full transition-all duration-300" style={{ width: `${uploadProgress}%` }} />
          </div>
        )}
        {local && (
          <div className="mt-4 bg-gray-800/60 rounded-xl p-4">
            <div className="flex justify-between text-sm mb-2">
              <span className="font-medium">{local.stage}</span>
              <span>{local.progress.toFixed(0)}%</span>
            </div>
            <div className="bg-gray-800 rounded-full h-2 overflow-hidden mb-2">
              <div className="bg-blue-500 h-full transition-all duration-300" style={{ width: `${local.progress}%` }} />
            </div>
            <p className="text-gray-400 text-xs">{local.detail}</p>
            <p className="text-yellow-500/80 text-xs mt-1">Keep this tab open until processing finishes.</p>
          </div>
        )}
      </div>

      <div>
        <h2 className="font-semibold mb-4">Jobs</h2>
        {jobs.length === 0 ? (
          <p className="text-gray-600 text-sm">No jobs yet. Upload a video to get started.</p>
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => (
              <div key={job.id} className="bg-gray-900 rounded-xl p-4 border border-gray-800">
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <p className="font-medium text-sm">{job.inputFilename}</p>
                    <p className="text-gray-500 text-xs">{formatSize(job.inputSize)} &middot; {new Date(job.createdAt).toLocaleString()}</p>
                  </div>
                  <span className={`text-xs font-medium ${statusColor(job.status)}`}>{job.status}</span>
                </div>

                {job.status !== "PENDING" && job.status !== "COMPLETED" && job.status !== "FAILED" && local?.jobId !== job.id && (
                  <div className="mt-2">
                    <div className="flex justify-between text-xs text-gray-500 mb-1">
                      <span>{job.progressMessage || job.status}</span>
                      <span>{Math.round(job.progress)}%</span>
                    </div>
                    <div className="bg-gray-800 rounded-full h-1.5 overflow-hidden">
                      <div className="bg-blue-500 h-full transition-all duration-500" style={{ width: `${job.progress}%` }} />
                    </div>
                  </div>
                )}

                {job.status === "FAILED" && job.errorMessage && (
                  <p className="text-red-400/80 text-xs mt-1">{job.errorMessage}</p>
                )}

                {job.status === "COMPLETED" && (
                  <div className="mt-2 flex justify-between items-center">
                    <span className="text-green-400 text-xs">{job.outputWidth}x{job.outputHeight}</span>
                    <button
                      onClick={() => handleDownload(job.id)}
                      className="bg-green-600 hover:bg-green-700 px-4 py-1.5 rounded-lg text-xs font-medium transition"
                    >Download 4K</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
