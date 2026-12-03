"use client";
import { useState, useRef, useEffect, useCallback } from "react";
import { MotionConfig } from "motion/react";
import { ArrowRight, AudioLines, Check, LogOut, X, MonitorPlay, Smartphone, Sun, Timer, Upload, Wand, type LucideIcon } from "lucide-react";
import { readLocalMeta } from "../lib/browserUpscale";
import { strings, detectLang, formatDuration, type Lang } from "../lib/i18n";
import { AppIcon, Bar, Compare, Countdown, Glow, LangToggle, Logo, Loop, Meteors, NavLinks, TextGenerate, useOfferCountdown } from "./ui";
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
  const [focused, setFocused] = useState<string | null>(null);
  const [barOn, setBarOn] = useState(false);
  const [barClosed, setBarClosed] = useState(false);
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

  // The floating offer bar shows once the hero is scrolled past and steps aside while a buy button is on screen.
  useEffect(() => {
    if (!ready) return;
    const update = () => {
      const blocks = [document.getElementById("offer"), document.getElementById("cta")];
      const inView = blocks.some((el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top < innerHeight * 0.75 && r.bottom > innerHeight * 0.25;
      });
      setBarOn(scrollY > 520 && !inView);
    };
    update();
    addEventListener("scroll", update, { passive: true });
    return () => removeEventListener("scroll", update);
  }, [ready]);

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
  const oldPrice = money(pack.oldPrice, pack.currency);
  const saved = money(pack.oldPrice - pack.price, pack.currency);
  const each = money(pack.price / pack.credits, pack.currency);
  const sizes = picked?.meta ? tiktokSize(picked.meta.width, picked.meta.height) : null;
  const nav = [
    { label: t.navExamples, href: "#examples" },
    ...(token ? [{ label: t.navVideos, href: "#videos" }] : []),
    { label: t.navPrice, href: "#offer" },
  ];
  const features: [LucideIcon, string, string, string, string][] = [
    [Timer, "text-blue-400", "md:col-span-2", t.feat1, t.feat1d],
    [Smartphone, "text-emerald-400", "", t.feat2, t.feat2d],
    [MonitorPlay, "text-violet-400", "", t.feat3, t.feat3d],
    [Sun, "text-amber-400", "md:col-span-2", t.feat4, t.feat4d],
    [Wand, "text-cyan-300", "md:col-span-2", t.feat5, t.feat5d],
    [AudioLines, "text-pink-400", "", t.feat6, t.feat6d],
  ];
  const examples = [
    { id: "city", title: t.ex1, desc: t.ex1d },
    { id: "flower", title: t.ex2, desc: t.ex2d },
    { id: "style", title: t.ex3, desc: t.ex3d },
  ];
  const offerOn = offerLeft !== null && offerLeft > 0;
  const wrap = "max-w-[1120px] mx-auto px-4 md:px-8";

  const clock = offerOn ? `${String(Math.floor(offerLeft / 60)).padStart(2, "0")}:${String(offerLeft % 60).padStart(2, "0")}` : "";
  const onBuy = token ? buy : () => goAuth("register");

  const buyButton = (className: string) => (
    <button onClick={token ? buy : () => goAuth("register")} disabled={buying} className={`btn btn-primary ${className}`}>
      {t.priceBuy(pack.credits, price)}
    </button>
  );

  return (
    <MotionConfig reducedMotion="user">
    <div className="min-h-dvh overflow-x-clip" id="top">
      <header className="fixed top-3 inset-x-0 z-40 px-3">
        <div className="max-w-[920px] mx-auto h-14 pl-4 pr-2.5 flex items-center gap-4 rounded-2xl border border-line bg-black/60 backdrop-blur-xl shadow-[0_8px_32px_rgb(0_0_0/0.6),inset_0_1px_0_rgb(255_255_255/0.06)]">
          <a href="#top" aria-label="Miqyas"><Logo size={26} /></a>
          <NavLinks items={nav} />
          <div className="ml-auto flex items-center gap-2">
            {token && billing?.enabled && <span className="hidden sm:inline text-xs text-dim tabular-nums mr-1">{t.balance(billing.credits)}</span>}
            <LangToggle lang={lang} onChange={changeLang} />
            {token ? (
              <button onClick={logout} aria-label={t.logout} title={t.logout} className="btn btn-quiet h-8 w-8 px-0"><LogOut size={15} /></button>
            ) : (
              <>
                <button onClick={() => goAuth("login")} className="hidden sm:inline-flex btn h-8 px-3 text-dim hover:text-white">{t.login}</button>
                <button onClick={() => goAuth("register")} className="btn btn-primary h-8 px-3 text-xs">{t.register}</button>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        <section className="relative">
          <div className="absolute inset-0 bg-grid" aria-hidden="true" />
          <div className="spotlight" aria-hidden="true" />
          <div className={`${wrap} relative pt-28 md:pt-40 pb-16 md:pb-24 grid gap-12 lg:grid-cols-[minmax(0,1fr)_440px] lg:gap-14 items-center`}>
            <div>
              <a href="#offer" className="pill">
                <span className="badge-off !h-6 !text-xs">−{off}%</span>
                <span>{t.offerLead}</span>
                {offerOn && <span className="font-mono text-white tabular-nums">{clock}</span>}
                <ArrowRight size={13} />
              </a>
              <h1 className="display mt-6 max-w-[14ch]"><TextGenerate text={t.heroTitle} /></h1>
              <p className="lead mt-5 max-w-[44ch]">{t.heroSub}</p>
              <ul className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-sm text-fg">
                {[t.feat1, t.feat2, t.feat3].map((f) => (
                  <li key={f} className="inline-flex items-center gap-1.5"><Check size={15} className="text-accent" />{f}</li>
                ))}
              </ul>
              <div className="mt-9 flex flex-wrap items-center gap-x-5 gap-y-4">
                <div className="flex items-baseline gap-3">
                  <span className="stat was text-2xl md:text-3xl">{oldPrice}</span>
                  <span className="stat text-white text-5xl md:text-6xl">{price}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-2"><span className="badge-off">−{off}%</span><span className="text-sm text-fg">{t.priceVideos(pack.credits)}</span></span>
                  <span className="text-xs text-dim">{t.perVideo(each)} · {t.save(saved)}</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-3 mt-7">
                <button onClick={onBuy} disabled={buying} className="btn btn-primary h-11 px-5">{t.priceBuy(pack.credits, price)}<ArrowRight size={15} /></button>
                <a href="#examples" className="btn btn-quiet h-11 px-5">{t.navExamples}</a>
              </div>
            </div>

            <div>
              <div className="beam rounded-2xl bg-panel border border-line shadow-[0_24px_80px_-20px_rgb(59_130_246/0.35)]">
                <div className="flex items-center gap-1.5 h-10 px-4 border-b border-line">
                  <span className="w-2.5 h-2.5 rounded-full bg-neutral-700" /><span className="w-2.5 h-2.5 rounded-full bg-neutral-700" /><span className="w-2.5 h-2.5 rounded-full bg-neutral-700" />
                  <span className="ml-2 text-xs text-faint font-mono">miqyas.site</span>
                </div>
                <div className="p-4">
                {!token ? (
                  <form onSubmit={handleAuth} id="auth" className="scroll-mt-28">
                    <p className="text-lg font-semibold text-primary mb-4">{t.authLead}</p>
                    <div className="flex mb-3 bg-raised border border-line rounded-lg p-0.5">
                      {(["login", "register"] as const).map((m) => (
                        <button
                          key={m} type="button" aria-pressed={authMode === m}
                          onClick={() => { setAuthMode(m); setAuthError(""); }}
                          className={`flex-1 h-9 rounded-md text-sm font-medium transition-colors ${authMode === m ? "bg-hover text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]" : "text-dim hover:text-white"}`}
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
                    <button type="submit" disabled={authBusy} className="btn btn-primary w-full h-11 mt-4">
                      {authMode === "login" ? t.login : t.register}<ArrowRight size={15} />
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
                        className={`group relative w-full overflow-hidden rounded-xl border border-dashed py-12 px-4 text-center transition-colors ${dragging ? "border-blue bg-blue/10" : "border-line-strong hover:bg-white/[0.03]"}`}
                      >
                        <span className="absolute inset-0 bg-dots" aria-hidden="true" />
                        <span className="relative mx-auto flex items-center justify-center w-14 h-14 rounded-xl border border-line bg-raised text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.1)] transition-transform group-hover:-translate-y-1"><Upload size={22} /></span>
                        <span className="relative block text-primary font-medium mt-4">{t.dropTitle}</span>
                        <span className="relative block text-faint text-sm mt-1">{t.dropHint}</span>
                      </button>
                    )}

                    {!uploading && picked && (
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <AppIcon tile="tiktok" size={40} />
                            <div className="min-w-0">
                              <p className="font-medium text-primary truncate">{picked.file.name}</p>
                              <p className="text-faint text-sm mt-0.5">
                                {[formatSize(picked.file.size), picked.reading ? t.reading : picked.meta ? formatDuration(t, picked.meta.duration) : ""].filter(Boolean).join(", ")}
                              </p>
                            </div>
                          </div>
                          <button onClick={() => fileRef.current?.click()} className="btn btn-quiet h-8 px-3 text-xs">{t.chooseOther}</button>
                        </div>

                        {sizes && picked.meta && (
                          <div className="mt-4 flex items-center justify-between gap-3 bg-raised border border-line rounded-lg px-4 py-3 font-mono tabular-nums text-sm">
                            <span className="text-dim">{picked.meta.width}×{picked.meta.height}</span>
                            <span className="h-px flex-1 bg-linear-to-r from-line-strong to-blue" aria-hidden="true" />
                            <span className="font-medium text-accent">{sizes.outW}×{sizes.outH}</span>
                          </div>
                        )}

                        {pickedError && <p className="text-bad text-sm mt-4" role="alert">{pickedError}</p>}
                        {!pickedError && outOfCredits && <p className="text-warn text-sm mt-4">{t.noCredits}</p>}

                        {outOfCredits ? buyButton("w-full h-11 mt-5") : (
                          <button onClick={start} disabled={picked.reading || !!pickedError} className="btn btn-primary w-full h-11 mt-5">{t.start}<ArrowRight size={15} /></button>
                        )}
                      </div>
                    )}

                    {uploading && (
                      <div aria-live="polite">
                        <div className="flex items-end justify-between gap-3">
                          <span className="text-dim text-sm pb-1.5">{t.stepUpload}</span>
                          <span className="stat text-5xl text-primary">{uploadPct}<span className="text-2xl text-faint">%</span></span>
                        </div>
                        <div className="mt-4"><Bar pct={uploadPct ?? 0} /></div>
                        <p className="text-warn text-sm mt-3">{t.uploadNote}</p>
                      </div>
                    )}
                  </>
                )}
                </div>
              </div>

              <a href="#offer" className="mt-3 flex items-center justify-center gap-2 text-sm text-dim hover:text-white transition-colors">
                <span>{t.priceVideos(pack.credits)}</span>
                <span className="font-mono was">{oldPrice}</span>
                <span className="font-mono text-white font-medium">{price}</span>
                <span className="badge-off !h-5 !px-2 !text-[11px]">−{off}%</span>
              </a>

              {error && (
                <div className="mt-3 flex justify-between items-start gap-3 rounded-lg border border-bad/40 bg-bad/10 px-4 py-3 text-sm" role="alert">
                  <span>{error}</span>
                  <button onClick={() => setError("")} className="text-dim hover:text-white text-xs whitespace-nowrap pt-0.5">{t.dismiss}</button>
                </div>
              )}
              {notice && (
                <div className="mt-3 flex justify-between items-start gap-3 rounded-lg border border-blue/40 bg-blue/10 px-4 py-3 text-sm" role="status">
                  <span>{notice}</span>
                  <button onClick={() => setNotice("")} className="text-dim hover:text-white text-xs whitespace-nowrap pt-0.5">{t.dismiss}</button>
                </div>
              )}
            </div>
          </div>
        </section>

        {token && <Videos jobs={jobs} t={t} api={API} downloading={downloading} onDownload={download} onRemove={remove} />}

        <section id="offer" className={`${wrap} py-10 md:py-16 scroll-mt-24`}>
          <div className="relative overflow-hidden rounded-3xl border border-line bg-panel px-5 py-14 md:py-20 text-center">
            <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[46rem] h-[26rem] rounded-full bg-blue-600/35 blur-[110px]" aria-hidden="true" />
            <div className="absolute -bottom-48 -left-24 w-[30rem] h-[24rem] rounded-full bg-violet-600/25 blur-[110px]" aria-hidden="true" />
            <div className="absolute -bottom-48 -right-24 w-[30rem] h-[24rem] rounded-full bg-cyan-500/20 blur-[110px]" aria-hidden="true" />
            <div className="absolute inset-0 bg-grid" aria-hidden="true" />
            <Meteors />
            <div className="relative">
              <span className="badge-off !h-8 !px-4 !text-sm">{t.offerLead} · −{off}%</span>
              <div className="mt-10 flex flex-wrap items-center justify-center gap-x-8 gap-y-6 md:gap-x-12">
                <div>
                  <p className="stat was text-[2.75rem] md:text-[5rem]">{oldPrice}</p>
                  <p className="label mt-4">{t.wasPrice}</p>
                </div>
                <ArrowRight className="hidden sm:block text-faint shrink-0" size={40} strokeWidth={1.5} aria-hidden="true" />
                <div>
                  <p className="stat grad-color text-[5.5rem] md:text-[10rem]">{price}</p>
                  <p className="label mt-4 !text-white">{t.nowPrice} · {t.priceVideos(pack.credits)}</p>
                </div>
              </div>
              <div className="mt-8 flex flex-wrap justify-center gap-2">
                <span className="badge-soft">{t.save(saved)}</span>
                <span className="badge-soft">{t.perVideo(each)}</span>
              </div>
              {offerOn && (
                <div className="mt-10 flex flex-col items-center">
                  <span className="text-[2.5rem] md:text-[3.5rem] text-white"><Countdown seconds={offerLeft} boxed /></span>
                  <span className="label mt-4">{t.offerEnds}</span>
                </div>
              )}
              <div className="mt-10">{buyButton("h-12 px-7 text-base")}</div>
              <p className="mt-5 text-sm text-dim max-w-[52ch] mx-auto">{t.priceNote}</p>
            </div>
          </div>
        </section>

        <section className={`${wrap} py-16 md:py-24 grid gap-10 lg:grid-cols-[1fr_340px] lg:gap-20 items-center`}>
          <div>
            <span className="label">240p → 1080p</span>
            <h2 className="heading text-balance mt-4">{t.compareTitle}</h2>
            <p className="lead mt-5 max-w-[46ch]">{t.compareNote}</p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <a href="#top" className="btn btn-white h-11 px-5">{t.start}<ArrowRight size={15} /></a>
              <span className="text-sm text-dim">{t.priceVideos(pack.credits)} <span className="font-mono was mx-1">{oldPrice}</span> <span className="font-mono text-white font-medium">{price}</span></span>
            </div>
          </div>
          <div className="relative max-w-[340px] w-full mx-auto">
            <div className="absolute -inset-10 rounded-full bg-blue-600/20 blur-[80px]" aria-hidden="true" />
            <div className="relative">
              <Compare
                before="240p" after="1080p" hint={t.compareHint}
                samples={[{ id: "face", label: t.sampleFace }, { id: "eye", label: t.sampleEye }, { id: "cat", label: t.sampleCat }]}
              />
            </div>
          </div>
        </section>

        <section className={`${wrap} py-16 md:py-24`}>
          <h2 className="heading text-center mb-10 md:mb-14">{t.featTitle}</h2>
          <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-4">
            {features.map(([Icon, tone, span, title, desc]) => (
              <Glow key={title} className={`card p-6 min-h-[11rem] flex flex-col transition-colors ${span}`}>
                <span className="absolute inset-0 bg-dots -z-10" aria-hidden="true" />
                <span className={`inline-flex items-center justify-center w-10 h-10 rounded-lg border border-line bg-raised shadow-[inset_0_1px_0_rgb(255_255_255/0.1)] ${tone}`}><Icon size={20} /></span>
                <p className="text-lg font-semibold text-primary mt-auto pt-8">{title}</p>
                <p className="text-dim mt-1">{desc}</p>
              </Glow>
            ))}
          </div>
        </section>

        <section id="examples" className={`${wrap} py-16 md:py-24 scroll-mt-24`}>
          <h2 className="heading text-center mb-10 md:mb-14">{t.examplesTitle}</h2>
          <div className="grid sm:grid-cols-3 gap-4" onMouseLeave={() => setFocused(null)}>
            {examples.map((ex) => (
              <div
                key={ex.id} onMouseEnter={() => setFocused(ex.id)}
                className={`relative overflow-hidden rounded-2xl border border-line bg-panel transition-all duration-300 ${focused && focused !== ex.id ? "blur-[3px] scale-[0.98] opacity-70" : ""}`}
              >
                <Loop src={`/demo/${ex.id}.mp4`} poster={`/demo/${ex.id}.jpg`} className="w-full aspect-[4/5] object-cover bg-black" />
                <div className="absolute inset-x-0 bottom-0 p-5 pt-16 bg-linear-to-t from-black via-black/70 to-transparent">
                  <p className="text-xl font-semibold text-white">{ex.title}</p>
                  <p className="mt-1 text-sm text-neutral-300">{ex.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section id="cta" className={`${wrap} pb-16 md:pb-24`}>
          <Glow className="card px-6 py-10 md:px-12 md:py-14 flex flex-col md:flex-row md:items-center gap-8">
            <span className="absolute inset-0 bg-dots -z-10" aria-hidden="true" />
            <div className="flex-1">
              <h2 className="heading !text-[1.6rem] md:!text-[2.25rem] text-balance">{t.ctaTitle}</h2>
              <p className="text-dim mt-3 max-w-[48ch]">{t.priceNote}</p>
            </div>
            <div className="shrink-0 md:text-right">
              <div className="flex items-baseline md:justify-end gap-3">
                <span className="stat was text-2xl">{oldPrice}</span>
                <span className="stat text-white text-5xl">{price}</span>
                <span className="badge-off self-center">−{off}%</span>
              </div>
              <p className="text-xs text-dim mt-2">{t.priceVideos(pack.credits)} · {t.perVideo(each)}{offerOn && <> · <span className="font-mono text-white">{clock}</span></>}</p>
              {buyButton("h-11 px-6 mt-5 w-full md:w-auto")}
            </div>
          </Glow>
        </section>
      </main>

      {barOn && !barClosed && offerOn && (
        <div className="bar-in fixed bottom-3 inset-x-0 z-40 px-3 pointer-events-none">
          <div className="pointer-events-auto max-w-[560px] mx-auto h-14 pl-3 pr-2 flex items-center gap-3 rounded-2xl border border-line-strong bg-black/75 backdrop-blur-xl shadow-[0_8px_40px_rgb(0_0_0/0.7),0_0_40px_-12px_rgb(244_63_94/0.6)]">
            <span className="badge-off shrink-0">−{off}%</span>
            <span className="flex items-baseline gap-2 min-w-0">
              <span className="font-mono text-sm was hidden sm:inline-block">{oldPrice}</span>
              <span className="font-mono text-white font-medium">{price}</span>
              <span className="font-mono text-sm text-dim tabular-nums">{clock}</span>
            </span>
            <button onClick={onBuy} disabled={buying} className="btn btn-primary h-9 px-3.5 ml-auto">{t.buyShort}</button>
            <button onClick={() => setBarClosed(true)} aria-label={t.close} className="btn h-9 w-8 px-0 text-faint hover:text-white"><X size={15} /></button>
          </div>
        </div>
      )}

      <footer className="relative border-t border-line overflow-hidden">
        <div className={`${wrap} py-8 flex items-center justify-between text-sm text-faint`}>
          <Logo size={24} />
          <span>{t.credit}</span>
        </div>
        <p aria-hidden="true" className="select-none text-center font-semibold tracking-[-0.05em] leading-[0.8] text-[26vw] md:text-[18rem] -mb-[0.16em] bg-linear-to-b from-neutral-800 to-transparent bg-clip-text text-transparent">miqyas</p>
      </footer>
    </div>
    </MotionConfig>
  );
}
