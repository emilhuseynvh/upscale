"use client";
import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { ChevronsLeftRight, Clapperboard, House, Sparkles, Tag, Zap, type LucideIcon } from "lucide-react";
import type { Lang } from "../lib/i18n";

export type Kind = "ai" | "tiktok";
export type Tile = Kind | "home" | "videos" | "price";

const TILES: Record<Tile, LucideIcon> = { home: House, tiktok: Zap, ai: Sparkles, videos: Clapperboard, price: Tag };

/** Small icon tile. */
export function AppIcon({ tile, size = 24 }: { tile: Tile; size?: number }) {
  const Icon = TILES[tile];
  return (
    <span className="inline-flex items-center justify-center shrink-0 rounded-lg border border-line bg-raised text-accent" style={{ width: size, height: size }} aria-hidden="true">
      <Icon size={size * 0.58} strokeWidth={2.2} />
    </span>
  );
}

export function Bar({ pct }: { pct: number }) {
  return (
    <div className="bg-hover rounded-full h-1.5 overflow-hidden">
      <div className="bg-linear-to-r from-blue-500 to-cyan-300 h-full rounded-full transition-all duration-500" style={{ width: `${Math.min(100, Math.max(2, pct))}%` }} />
    </div>
  );
}

export function LangToggle({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <div className="inline-flex bg-raised border border-line rounded-lg p-0.5 text-xs">
      {(["az", "en"] as Lang[]).map((l) => (
        <button
          key={l} onClick={() => onChange(l)} aria-pressed={lang === l}
          className={`px-2.5 h-7 rounded-md font-medium transition-colors ${lang === l ? "bg-hover text-white" : "text-dim hover:text-white"}`}
        >{l.toUpperCase()}</button>
      ))}
    </div>
  );
}

/** A looping muted clip that only plays while it is on screen. */
export function Loop({ src, poster, className = "" }: { src: string; poster: string; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const io = new IntersectionObserver(([e]) => (e.isIntersecting ? v.play().catch(() => {}) : v.pause()), { threshold: 0.2 });
    io.observe(v);
    return () => io.disconnect();
  }, []);
  return <video ref={ref} src={src} poster={poster} muted loop playsInline preload="metadata" className={className} />;
}

export type Sample = { id: string; label: string };

/** Before / after of the same clip: the original under, our AI result on top, split by a draggable line. */
export function Compare({ samples, before, after, hint }: { samples: Sample[]; before: string; after: string; hint: string }) {
  const [index, setIndex] = useState(0);
  const [split, setSplit] = useState(50);
  const a = useRef<HTMLVideoElement>(null);
  const b = useRef<HTMLVideoElement>(null);
  const id = samples[index].id;

  useEffect(() => {
    const va = a.current, vb = b.current;
    if (!va || !vb) return;
    va.play().catch(() => {});
    vb.play().catch(() => {});
    // Two decoders drift apart; nudge the lower clip back onto the upper one.
    const sync = () => {
      if (Math.abs(va.currentTime - vb.currentTime) > 0.06) vb.currentTime = va.currentTime;
    };
    va.addEventListener("timeupdate", sync);
    return () => va.removeEventListener("timeupdate", sync);
  }, [id]);

  return (
    <div>
      <div className="relative overflow-hidden rounded-2xl border border-line bg-black aspect-[9/16] select-none">
        <video ref={b} key={`b-${id}`} src={`/demo/${id}_before.mp4?v=2`} poster={`/demo/${id}.jpg`} muted loop playsInline className="absolute inset-0 w-full h-full object-cover" />
        <video ref={a} key={`a-${id}`} src={`/demo/${id}_after.mp4`} poster={`/demo/${id}.jpg`} muted loop playsInline className="absolute inset-0 w-full h-full object-cover" style={{ clipPath: `inset(0 0 0 ${split}%)` }} />
        <span className="chip-dark absolute left-3 top-3">{before}</span>
        <span className="chip absolute right-3 top-3">{after}</span>
        <div className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-linear-to-b from-transparent via-blue-400 to-transparent shadow-[0_0_24px_4px_rgb(59_130_246/0.7)] pointer-events-none" style={{ left: `${split}%` }}>
          <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-lg bg-neutral-900 border border-white/20 text-white flex items-center justify-center shadow-lg">
            <ChevronsLeftRight size={18} />
          </span>
        </div>
        <input
          type="range" min={0} max={100} step={0.5} value={split} aria-label={hint}
          onChange={(e) => setSplit(Number(e.target.value))}
          className="compare-range absolute inset-0 w-full h-full"
        />
      </div>
      <div className="flex gap-1.5 mt-3">
        {samples.map((s, i) => (
          <button
            key={s.id} onClick={() => setIndex(i)} aria-pressed={i === index}
            className={`btn h-9 px-3.5 text-xs ${i === index ? "btn-white" : "btn-quiet"}`}
          >{s.label}</button>
        ))}
      </div>
    </div>
  );
}

/** Miqyas mark: the letter m whose second arch is the first one scaled up. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 256 256" aria-hidden="true">
        <rect width="256" height="256" rx="56" fill="#2563eb" />
        <path d="M58 200V148a31 31 0 0 1 62 0V200M120 200V118a39 39 0 0 1 78 0V200" fill="none" stroke="#fff" strokeWidth="32" strokeLinejoin="round" />
      </svg>
      <span className="text-[1.2rem] font-semibold tracking-[-0.02em] leading-none text-white">miqyas</span>
    </span>
  );
}

const OFFER_KEY = "miqyas.offerEnds";
const OFFER_MS = 30 * 60 * 1000;

/** Seconds left of the visitor's 30-minute offer window; null before mount and 0 once it has passed. */
export function useOfferCountdown() {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    let ends = 0;
    try { ends = Number(localStorage.getItem(OFFER_KEY) || 0); } catch {}
    if (!ends) {
      ends = Date.now() + OFFER_MS;
      try { localStorage.setItem(OFFER_KEY, String(ends)); } catch {}
    }
    const update = () => setLeft(Math.max(0, Math.ceil((ends - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);
  return left;
}

export function Countdown({ seconds, boxed = false }: { seconds: number; boxed?: boolean }) {
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  const box = "inline-flex items-center justify-center overflow-hidden w-[1.15em] h-[1.5em] rounded-xl border border-line bg-black/60 backdrop-blur shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]";
  const cell = (value: string) =>
    value.split("").map((d, i) => (
      <span key={i} className={boxed ? box : "inline-flex justify-center overflow-hidden"}>
        <span key={d} className="digit">{d}</span>
      </span>
    ));
  return (
    <span className={`stat inline-flex items-center ${boxed ? "gap-[0.12em]" : ""}`} role="timer" aria-label={`${mm}:${ss}`}>
      {cell(mm)}
      <span className="opacity-50 mx-[0.04em]">:</span>
      {cell(ss)}
    </span>
  );
}

/** Words fade in one after another out of a blur. */
export function TextGenerate({ text }: { text: string }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <span key={`${text}-${i}`}>
          <motion.span
            initial={{ opacity: 0, filter: "blur(10px)", y: 8 }}
            animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 + i * 0.09, ease: "easeOut" }}
            className="inline-block whitespace-nowrap grad-text"
          >{word}</motion.span>{" "}
        </span>
      ))}
    </>
  );
}

/** A card whose glow follows the pointer. */
export function Glow({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      className={`glow ${className}`}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
      }}
    >{children}</div>
  );
}

export function Meteors({ count = 14 }: { count?: number }) {
  return (
    <span aria-hidden="true" className="absolute inset-0 overflow-hidden pointer-events-none">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className="meteor" style={{ left: `${10 + ((i * 37) % 100)}%`, animationDelay: `${(i * 0.73) % 6}s`, animationDuration: `${4 + ((i * 1.3) % 5)}s` }} />
      ))}
    </span>
  );
}

/** Nav links with a pill that slides to the hovered one. */
export function NavLinks({ items }: { items: { label: string; href: string }[] }) {
  const [hover, setHover] = useState<string | null>(null);
  return (
    <nav className="hidden md:flex items-center text-sm text-dim" onMouseLeave={() => setHover(null)}>
      {items.map((n) => (
        <a key={n.href} href={n.href} onMouseEnter={() => setHover(n.href)} className="relative px-3 h-8 inline-flex items-center hover:text-white transition-colors">
          {hover === n.href && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-md bg-white/10" transition={{ type: "spring", stiffness: 400, damping: 32 }} />}
          <span className="relative">{n.label}</span>
        </a>
      ))}
    </nav>
  );
}
