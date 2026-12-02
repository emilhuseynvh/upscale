"use client";
import { useState, useRef, useEffect, useCallback } from "react";
import { AudioLines, Check, LogOut, MonitorPlay, Smartphone, Sun, Timer, Upload, Wand, type LucideIcon } from "lucide-react";
import { readLocalMeta } from "../lib/browserUpscale";
import { strings, detectLang, formatDuration, type Lang } from "../lib/i18n";
import { AppIcon, Bar, Compare, Countdown, LangToggle, Logo, Loop, useOfferCountdown } from "./ui";
import { Videos, formatSize, type Job } from "./videos";

const API = process.env.NEXT_PUBLIC_API_URL || "";
const MAX_BYTES = 1024 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|mpe?g|3gp)$/i;

type Billing = { enabled: boolean; credits: number; pack: { credits: number; price: number; oldPrice: number; currency: string } };
type UploadResult = { inputKey: string; inputSize: number; inputFilename: string };
type Picked = { file: File; meta: { width: number; height: number; duration: number } | null; reading: boolean };

const DEFAULT_PACK: Billing["pack"] = { credits: 3, price: 0.99, oldPrice: 5.29, currency: "USD" };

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
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(new ApiError(messageOf(body, ""), xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("", 0));
    xhr.send(form);
  });
}

const money = (n: number, currency: string) => (currency === "USD" ? `$${n.toFixed(2)}` : `${n.toFixed(2)} ${currency}`);

const evenSize = (n: number) => {
  const r = Math.round(n);
  return r % 2 === 0 ? r : r + 1;
};

// Mirrors the server: the video is fitted into 1080x1920 (or 1920x1080).
function tiktokSize(w: number, h: number) {
  const scale = Math.min(1080 / Math.min(w, h), 1920 / Math.max(w, h));
  return { outW: evenSize(w * scale), outH: evenSize(h * scale) };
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

  const [maxSeconds, setMaxSeconds] = useState(600);
  const [billing, setBilling] = useState<Billing | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;
  const uploading = uploadPct !== null;
  const offerLeft = useOfferCountdown();

  useEffect(() => {
    setLang(detectLang());
    setToken(localStorage.getItem("token"));
    setReady(true);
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
    setBilling(null);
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
  const fetchBilling = useCallback(async () => {
    if (!tokenRef.current) return;
    try { setBilling(await api("/api/billing")); } catch {}
  }, [api]);

  const hasActive = jobs.some((j) => j.status !== "COMPLETED" && j.status !== "FAILED");
  useEffect(() => {
    if (!token) return;
    fetchJobs();
    api("/api/jobs/limits").then((l) => l?.tiktokMaxSeconds && setMaxSeconds(l.tiktokMaxSeconds)).catch(() => {});

    // Returning from the payment page: confirm the payment before showing the balance.
    const params = new URLSearchParams(location.search);
    if (params.get("payment") === "return") {
      history.replaceState(null, "", location.pathname);
      api("/api/billing/sync", { body: {} })
        .then((b: Billing) => { setBilling(b); setNotice(b.credits > 0 ? t.payDone(b.credits) : t.payPending); })
        .catch(() => fetchBilling());
    } else {
      fetchBilling();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, fetchJobs, fetchBilling, api]);
  useEffect(() => {
    if (!token) return;
    const interval = setInterval(fetchJobs, hasActive ? 1500 : 15000);
    return () => clearInterval(interval);
  }, [token, hasActive, fetchJobs]);
  // A failed video is refunded, so the balance can change when a job settles.
  useEffect(() => {
    if (!hasActive) fetchBilling();
  }, [hasActive, fetchBilling]);

  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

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

  function validate(p: Picked | null): string {
    if (!p) return "";
    if (p.file.size > MAX_BYTES) return t.tooBig;
    if (!p.file.type.startsWith("video/") && !VIDEO_EXT.test(p.file.name)) return t.notVideo;
    if (p.meta && p.meta.duration > maxSeconds) return t.tooLong(maxSeconds);
    return "";
  }
  const pickedError = validate(picked);
  const outOfCredits = !!billing?.enabled && billing.credits <= 0;

  async function pick(file: File | undefined | null) {
    if (!file || uploading) return;
    setError("");
    setNotice("");
    setPicked({ file, meta: null, reading: true });
    const meta = await readLocalMeta(file);
    setPicked((cur) => (cur?.file === file ? { file, meta, reading: false } : cur));
  }

  async function buy() {
    if (buying) return;
    setError("");
    setBuying(true);
    try {
      const data = await api("/api/billing/checkout", { body: { language: lang } });
      window.location.assign(data.paymentUrl);
    } catch (e: any) {
      if (e.status === 503) setNotice(t.paySoon);
      else setError(e.status === 0 ? t.networkError : t.payFailed);
      setBuying(false);
    }
  }

  async function start() {
    if (!picked || picked.reading || pickedError || uploading || !token) return;
    const { file } = picked;
    setError("");
    setNotice("");
    setUploadPct(0);
    try {
      const form = new FormData();
      form.append("video", file);
      const up = await xhrUpload<UploadResult>(`${API}/api/upload`, token, form, setUploadPct);
      await api("/api/jobs", { body: { inputKey: up.inputKey, inputSize: up.inputSize, inputFilename: up.inputFilename, kind: "tiktok" } });
      setPicked(null);
      if (fileRef.current) fileRef.current.value = "";
      setNotice(t.started);
      document.getElementById("videos")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e: any) {
      if (e.status === 0) setError(t.networkError);
      else if (e.status === 402) setError(t.noCredits);
      else if (/up to \d+ seconds/i.test(e.message)) setError(t.tooLong(maxSeconds));
      else if (/not supported|could not be read/i.test(e.message)) setError(t.notVideo);
      else if (e.status === 413) setError(t.tooBig);
      else setError(t.uploadFailed);
    } finally {
      setUploadPct(null);
      fetchJobs();
      fetchBilling();
    }
  }

  async function download(jobId: string) {
    setDownloading(jobId);
    try {
      const data = await api(`/api/download/${jobId}`);
      const url = data.url.startsWith("/") ? `${API}${data.url}` : data.url;
      if (uploading) {
        // A hidden frame downloads without leaving the page while an upload is still running.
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
    if (!confirm(t.removeConfirm)) return false;
    await api(`/api/jobs/${jobId}`, { method: "DELETE" }).catch(() => {});
    fetchJobs();
    return true;
  }

  function goAuth(mode: "login" | "register") {
    setAuthMode(mode);
    setAuthError("");
    document.getElementById("auth")?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => document.getElementById("auth-email")?.focus({ preventScroll: true }), 350);
  }

  if (!ready) return <div className="min-h-dvh" />;

  const pack = billing?.pack || DEFAULT_PACK;
  const price = money(pack.price, pack.currency);
  const off = Math.round((1 - pack.price / pack.oldPrice) * 100);
  const sizes = picked?.meta ? tiktokSize(picked.meta.width, picked.meta.height) : null;
  const nav = [
    { label: t.navExamples, href: "#examples" },
    ...(token ? [{ label: t.navVideos, href: "#videos" }] : []),
    { label: t.navPrice, href: "#offer" },
  ];
  const features: [LucideIcon, string, string, string][] = [
    [Timer, "bg-sun", t.feat1, t.feat1d],
    [Smartphone, "bg-sky", t.feat2, t.feat2d],
    [MonitorPlay, "bg-iris", t.feat3, t.feat3d],
    [Sun, "bg-ember", t.feat4, t.feat4d],
    [Wand, "bg-rose", t.feat5, t.feat5d],
    [AudioLines, "bg-ok", t.feat6, t.feat6d],
  ];
  const examples = [
    { id: "city", title: t.ex1, desc: t.ex1d, tint: "from-[#1c2a5a]" },
    { id: "flower", title: t.ex2, desc: t.ex2d, tint: "from-[#4a1f5c]" },
    { id: "style", title: t.ex3, desc: t.ex3d, tint: "from-[#5a3a12]" },
  ];

  const buyButton = (className: string) => (
    <button onClick={token ? buy : () => goAuth("register")} disabled={buying} className={`btn btn-primary ${className}`}>
      {t.priceBuy(pack.credits, price)}
    </button>
  );

  return (
    <div className="min-h-dvh" id="top">
      <header className="sticky top-0 z-40 bg-canvas/80 backdrop-blur-md border-b border-line">
        <div className="max-w-[1180px] mx-auto px-4 md:px-8 h-14 flex items-center gap-6">
          <a href="#top" aria-label="Miqyas"><Logo /></a>
          <nav className="hidden md:flex items-center gap-1 text-sm">
            {nav.map((n) => (
              <a key={n.href} href={n.href} className="px-3 h-8 inline-flex items-center rounded-full text-dim hover:text-fg hover:bg-raised transition-colors">{n.label}</a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {token && billing?.enabled && <span className="hidden sm:inline text-sm text-dim tabular-nums mr-1">{t.balance(billing.credits)}</span>}
            <LangToggle lang={lang} onChange={changeLang} />
            {token ? (
              <a href="#offer" className="btn btn-primary h-8 px-3.5 text-xs hidden sm:inline-flex">-{off}%</a>
            ) : (
              <>
                <button onClick={() => goAuth("login")} className="btn btn-quiet h-8 px-3.5 text-xs hidden sm:inline-flex">{t.login}</button>
                <button onClick={() => goAuth("register")} className="btn btn-primary h-8 px-3.5 text-xs">{t.register}</button>
              </>
            )}
            {token && <button onClick={logout} aria-label={t.logout} title={t.logout} className="btn h-8 w-8 px-0 text-dim hover:text-fg hover:bg-raised"><LogOut size={16} /></button>}
          </div>
        </div>
      </header>

      <main className="max-w-[1180px] mx-auto px-4 md:px-8 pt-5 pb-16">
        <section id="offer" className="panel relative overflow-hidden scroll-mt-20">
          <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
            <div className="blob-a absolute -left-[10%] top-[10%] w-[55%] h-[120%] rounded-full bg-iris/60 blur-[90px]" />
            <div className="blob-b absolute right-[-8%] -top-[30%] w-[50%] h-[110%] rounded-full bg-ember/60 blur-[90px]" />
            <div className="blob-a absolute left-[35%] bottom-[-60%] w-[45%] h-[110%] rounded-full bg-sky/50 blur-[90px]" />
            <div className="absolute inset-0 bg-black/35" />
          </div>
          <div className="relative grid gap-6 md:grid-cols-[auto_1fr] md:items-center px-5 py-8 md:px-12 md:py-12">
            <div className="promo-pop justify-self-center md:justify-self-start">
              <div className="mark font-semibold leading-[0.95] text-[5.5rem] md:text-[9.5rem] px-[0.14em] py-[0.04em] tabular-nums shadow-[10px_10px_0_0_rgb(0_0_0/0.55)]">-{off}%</div>
            </div>
            <div className="text-center md:text-left md:pl-6">
              <p className="text-lg md:text-2xl font-medium uppercase">{t.offerLead}</p>
              <p className="mt-2 text-3xl md:text-5xl font-semibold uppercase leading-[1.08]">
                {t.offerFor(pack.credits)} <span className="mark bg-white promo-wiggle">{price}</span>
              </p>
              <p className="mt-3 text-base md:text-xl font-medium uppercase text-white/85">
                <span className="line-through decoration-2 decoration-ember">{money(pack.oldPrice, pack.currency)}</span> {t.offerInstead}
              </p>
              {offerLeft !== null && offerLeft > 0 && (
                <p className="mt-5 text-xl md:text-3xl font-semibold uppercase flex flex-wrap items-center justify-center md:justify-start gap-x-3 gap-y-2">
                  <span>{t.offerEnds}</span>
                  <Countdown seconds={offerLeft} />
                </p>
              )}
              <div className="mt-6 flex flex-wrap items-center justify-center md:justify-start gap-x-4 gap-y-3">
                {buyButton("h-12 px-8 text-[15px]")}
                <span className="text-white/75 text-sm flex items-center gap-1.5"><Check size={15} className="text-ok" />{t.priceNote}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="grid gap-8 lg:grid-cols-[1fr_340px] lg:gap-12 items-start mt-12">
          <div>
            <h1 className="text-[2rem] md:text-5xl leading-[1.05] font-[450] text-balance">{t.heroTitle}</h1>
            <p className="text-dim text-base leading-relaxed mt-4 max-w-[52ch]">{t.heroSub}</p>

            <div className="panel p-3 mt-7">
              {!token ? (
                <form onSubmit={handleAuth} id="auth" className="p-2 scroll-mt-24">
                  <p className="text-lg font-medium mb-4">{t.authLead}</p>
                  <div className="flex mb-3 bg-raised border border-line rounded-full p-0.5">
                    {(["login", "register"] as const).map((m) => (
                      <button
                        key={m} type="button" aria-pressed={authMode === m}
                        onClick={() => { setAuthMode(m); setAuthError(""); }}
                        className={`flex-1 h-9 rounded-full text-sm font-medium transition-colors ${authMode === m ? "bg-white text-black" : "text-dim hover:text-fg"}`}
                      >{m === "login" ? t.login : t.register}</button>
                    ))}
                  </div>
                  <div className="space-y-2.5">
                    {authMode === "register" && (
                      <input type="text" placeholder={t.name} aria-label={t.name} value={name} required autoComplete="name" onChange={(e) => setName(e.target.value)} className="field" />
                    )}
                    <input id="auth-email" type="email" placeholder={t.email} aria-label={t.email} value={email} required autoComplete="email" onChange={(e) => setEmail(e.target.value)} className="field" />
                    <input
                      type="password" placeholder={t.password} aria-label={t.password} value={password} required
                      minLength={authMode === "register" ? 8 : undefined}
                      autoComplete={authMode === "register" ? "new-password" : "current-password"}
                      onChange={(e) => setPassword(e.target.value)} className="field"
                    />
                  </div>
                  {authMode === "register" && <p className="text-faint text-xs mt-2">{t.passwordHint}</p>}
                  {authError && <p className="text-bad text-sm mt-3" role="alert">{authError}</p>}
                  <button type="submit" disabled={authBusy} className="btn btn-primary w-full h-12 mt-4 text-[15px]">
                    {authMode === "login" ? t.login : t.register}
                  </button>
                </form>
              ) : (
                <>
                  <input ref={fileRef} type="file" accept="video/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />

                  {!uploading && !picked && (
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0]); }}
                      className={`w-full rounded-[14px] border border-dashed py-12 px-4 text-center transition-colors ${dragging ? "border-white bg-raised" : "border-line-strong hover:bg-raised"}`}
                    >
                      <span className="btn btn-primary h-12 px-7 text-[15px] pointer-events-none"><Upload size={17} />{t.dropTitle}</span>
                      <span className="block text-faint text-sm mt-4">{t.dropHint}</span>
                    </button>
                  )}

                  {!uploading && picked && (
                    <div className="p-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <AppIcon tile="tiktok" size={40} />
                          <div className="min-w-0">
                            <p className="font-medium truncate">{picked.file.name}</p>
                            <p className="text-faint text-sm mt-0.5">
                              {[formatSize(picked.file.size), picked.reading ? t.reading : picked.meta ? formatDuration(t, picked.meta.duration) : ""].filter(Boolean).join(", ")}
                            </p>
                          </div>
                        </div>
                        <button onClick={() => fileRef.current?.click()} className="btn btn-quiet h-8 px-3 text-xs">{t.chooseOther}</button>
                      </div>

                      {sizes && picked.meta && (
                        <div className="mt-4 flex items-center justify-between gap-3 bg-raised rounded-[14px] px-4 py-3 tabular-nums text-sm">
                          <span className="text-dim">{picked.meta.width}×{picked.meta.height}</span>
                          <span className="h-px flex-1 bg-line-strong" aria-hidden="true" />
                          <span className="font-medium">{sizes.outW}×{sizes.outH}</span>
                        </div>
                      )}

                      {pickedError && <p className="text-bad text-sm mt-4" role="alert">{pickedError}</p>}
                      {!pickedError && outOfCredits && <p className="text-warn text-sm mt-4">{t.noCredits}</p>}

                      {outOfCredits ? buyButton("w-full h-12 mt-5 text-[15px]") : (
                        <button onClick={start} disabled={picked.reading || !!pickedError} className="btn btn-primary w-full h-12 mt-5 text-[15px]">{t.start}</button>
                      )}
                    </div>
                  )}

                  {uploading && (
                    <div className="p-3" aria-live="polite">
                      <div className="flex items-end justify-between gap-3">
                        <span className="text-dim text-sm pb-1.5">{t.stepUpload}</span>
                        <span className="text-5xl font-medium tabular-nums leading-none">{uploadPct}<span className="text-2xl text-faint">%</span></span>
                      </div>
                      <div className="mt-4"><Bar pct={uploadPct ?? 0} /></div>
                      <p className="text-warn text-sm mt-3">{t.uploadNote}</p>
                    </div>
                  )}
                </>
              )}
            </div>

            {error && (
              <div className="mt-3 flex justify-between items-start gap-3 rounded-[14px] border border-bad/30 bg-bad/10 px-4 py-3 text-sm" role="alert">
                <span>{error}</span>
                <button onClick={() => setError("")} className="text-dim hover:text-fg text-xs whitespace-nowrap pt-0.5">{t.dismiss}</button>
              </div>
            )}
            {notice && (
              <div className="mt-3 flex justify-between items-start gap-3 rounded-[14px] border border-line bg-raised px-4 py-3 text-sm" role="status">
                <span>{notice}</span>
                <button onClick={() => setNotice("")} className="text-dim hover:text-fg text-xs whitespace-nowrap pt-0.5">{t.dismiss}</button>
              </div>
            )}
          </div>

          <div className="max-w-[340px] w-full mx-auto">
            <Compare
              before="480p" after="1080p" hint={t.compareHint}
              samples={[{ id: "face", label: t.sampleFace }, { id: "eye", label: t.sampleEye }, { id: "cat", label: t.sampleCat }]}
            />
            <p className="text-faint text-xs mt-3">{t.compareNote}</p>
          </div>
        </section>

        {token && <Videos jobs={jobs} t={t} api={API} downloading={downloading} onDownload={download} onRemove={remove} />}

        <section className="mt-14">
          <h2 className="text-2xl font-[450] mb-4">{t.featTitle}</h2>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {features.map(([Icon, bg, title, desc]) => (
              <div key={title} className="bg-raised border border-line rounded-2xl p-4">
                <span className={`inline-flex items-center justify-center w-9 h-9 rounded-[10px] text-black ${bg}`}><Icon size={19} strokeWidth={2.2} /></span>
                <p className="font-medium mt-6">{title}</p>
                <p className="text-dim text-sm mt-0.5">{desc}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="examples" className="mt-14 scroll-mt-20">
          <h2 className="text-2xl font-[450] mb-4">{t.examplesTitle}</h2>
          <div className="grid sm:grid-cols-3 gap-3">
            {examples.map((ex) => (
              <div key={ex.id} className="relative overflow-hidden rounded-[20px] border border-line aspect-[4/5] sm:aspect-[3/4]">
                <Loop src={`/demo/${ex.id}.mp4`} poster={`/demo/${ex.id}.jpg`} className="absolute inset-0 w-full h-full object-cover" />
                <div className={`absolute inset-0 bg-gradient-to-t ${ex.tint} via-transparent to-transparent`} />
                <div className="absolute inset-x-0 bottom-0 p-5">
                  <p className="text-2xl font-medium">{ex.title}</p>
                  <p className="text-white/75 text-sm mt-1">{ex.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <footer className="mt-12 flex items-center justify-between text-faint text-xs">
          <span>Miqyas</span>
          <span>{t.credit}</span>
        </footer>
      </main>
    </div>
  );
}
