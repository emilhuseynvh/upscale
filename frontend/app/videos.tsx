"use client";
import { useEffect, useMemo, useState } from "react";
import { Download, Play, Search, Trash2, X } from "lucide-react";
import { formatDuration, type Strings } from "../lib/i18n";
import { Bar } from "./ui";

export type Job = {
  id: string;
  status: string;
  progress: number;
  errorMessage: string | null;
  kind: "ai" | "tiktok";
  inputFilename: string;
  inputSize: number;
  inputWidth: number | null;
  inputHeight: number | null;
  outputWidth: number | null;
  outputHeight: number | null;
  outputSize: number | null;
  duration: number | null;
  createdAt: string;
  previewUrl?: string;
  thumbUrl?: string;
};

type Filter = "all" | "done" | "work" | "failed";

export function formatSize(bytes: number) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + " GB";
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + " MB";
  return Math.max(1, Math.round(bytes / 1e3)) + " KB";
}

const groupOf = (j: Job): Exclude<Filter, "all"> => (j.status === "COMPLETED" ? "done" : j.status === "FAILED" ? "failed" : "work");
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function Videos({ jobs, t, api, downloading, onDownload, onRemove }: {
  jobs: Job[];
  t: Strings;
  api: string;
  downloading: string | null;
  onDownload: (id: string) => void;
  onRemove: (id: string) => Promise<boolean>;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const counts = useMemo(() => {
    const c = { all: jobs.length, done: 0, work: 0, failed: 0 };
    for (const j of jobs) c[groupOf(j)]++;
    return c;
  }, [jobs]);
  const shown = jobs.filter((j) => (filter === "all" || groupOf(j) === filter) && j.inputFilename.toLowerCase().includes(query.trim().toLowerCase()));
  const open = jobs.find((j) => j.id === openId) || null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenId(null);
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  const filters: [Filter, string][] = [["all", t.filterAll], ["done", t.filterDone], ["work", t.filterWork], ["failed", t.filterFailed]];

  return (
    <section id="videos" className="max-w-[1180px] mx-auto px-4 md:px-8 py-12 md:py-16 scroll-mt-24">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
        <h2 className="heading !text-[1.6rem] md:!text-[2.25rem]">{t.jobs}</h2>
        {jobs.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1">
              {filters.filter(([f]) => f === "all" || counts[f] > 0).map(([f, label]) => (
                <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className={`btn h-9 px-3.5 text-xs ${filter === f ? "btn-white" : "btn-quiet"}`}>
                  {label}<span className={filter === f ? "text-black/50" : "text-faint"}>{counts[f]}</span>
                </button>
              ))}
            </div>
            {jobs.length > 4 && (
              <label className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.search} aria-label={t.search} className="h-9 w-44 rounded-lg bg-black border border-line pl-8 pr-3 text-xs placeholder:text-faint text-fg focus:outline-2 focus:outline-blue/50 focus:border-blue" />
              </label>
            )}
          </div>
        )}
      </div>

      {jobs.length === 0 ? (
        <div className="card border-dashed py-12 text-center text-faint text-sm">{t.noJobs}</div>
      ) : shown.length === 0 ? (
        <p className="text-faint text-sm">{t.noMatch}</p>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {shown.map((job) => {
            const group = groupOf(job);
            return (
              <div key={job.id} className="group relative overflow-hidden card hover:border-line-strong transition-colors">
                <button
                  onClick={() => group === "done" && setOpenId(job.id)} disabled={group !== "done"}
                  aria-label={`${t.open}: ${job.inputFilename}`}
                  className="relative block w-full aspect-[3/4] bg-raised disabled:cursor-default"
                >
                  {group === "done" && job.thumbUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`${api}${job.thumbUrl}`} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" />
                  )}
                  {group === "done" && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
                      <span className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"><Play size={20} className="ml-0.5" fill="currentColor" /></span>
                    </span>
                  )}
                  {group === "work" && (
                    <span className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-5">
                      <span className="stat text-4xl text-primary">{Math.round(job.status === "PENDING" ? 0 : job.progress)}<span className="text-xl text-faint">%</span></span>
                      <span className="w-full"><Bar pct={job.status === "PENDING" ? 0 : job.progress} /></span>
                      <span className="text-xs text-dim">{job.status === "PENDING" ? t.stQueued : t.stProcessing}</span>
                    </span>
                  )}
                  {group === "failed" && (
                    <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-bad">{t.failedGeneric}</span>
                  )}
                  {group === "done" && job.outputWidth && <span className="chip-dark absolute left-2 top-2 tabular-nums">{job.outputWidth}×{job.outputHeight}</span>}
                  {group === "done" && job.duration ? <span className="chip-dark absolute right-2 top-2 tabular-nums">{formatDuration(t, job.duration)}</span> : null}
                </button>
                <div className="p-3.5">
                  <p className="text-sm font-medium text-primary truncate">{job.inputFilename}</p>
                  <p className="text-faint text-xs mt-0.5 tabular-nums">{when(job.createdAt)}</p>
                  <div className="flex items-center gap-1 mt-2.5">
                    {group === "done" ? (
                      <button onClick={() => onDownload(job.id)} disabled={downloading === job.id} className="btn btn-primary h-9 px-3 text-xs flex-1 min-w-0">
                        <Download size={14} />{downloading === job.id ? t.preparing : t.download}
                      </button>
                    ) : <span className="flex-1" />}
                    {group !== "work" && (
                      <button onClick={() => onRemove(job.id)} aria-label={t.remove} className="btn h-9 w-9 px-0 text-faint hover:text-bad hover:bg-raised"><Trash2 size={15} /></button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {open && open.previewUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md" onClick={() => setOpenId(null)} role="dialog" aria-modal="true" aria-label={open.inputFilename}>
          <div className="modal-in bg-panel border border-line-strong rounded-2xl w-full max-w-3xl max-h-[92dvh] overflow-auto grid md:grid-cols-[minmax(0,1fr)_260px]" onClick={(e) => e.stopPropagation()}>
            <video src={`${api}${open.previewUrl}`} poster={open.thumbUrl ? `${api}${open.thumbUrl}` : undefined} controls autoPlay playsInline loop className="w-full max-h-[70dvh] md:max-h-[84dvh] bg-black md:rounded-l-2xl object-contain" />
            <div className="p-5 flex flex-col">
              <div className="flex items-start justify-between gap-3">
                <p className="font-semibold text-primary break-words min-w-0">{open.inputFilename}</p>
                <button onClick={() => setOpenId(null)} aria-label={t.close} className="btn h-9 w-9 px-0 btn-quiet shrink-0"><X size={16} /></button>
              </div>
              <dl className="mt-5 text-sm divide-y divide-line">
                {([
                  [t.dResolution, open.inputWidth ? `${open.inputWidth}×${open.inputHeight}` : "", `${open.outputWidth}×${open.outputHeight}`],
                  [t.dSize, formatSize(open.inputSize), open.outputSize ? formatSize(open.outputSize) : ""],
                  [t.dDuration, "", open.duration ? formatDuration(t, open.duration) : ""],
                  [t.dDate, "", when(open.createdAt)],
                ] as [string, string, string][]).filter((r) => r[2]).map(([label, from, to]) => (
                  <div key={label} className="flex justify-between gap-3 py-2.5">
                    <dt className="text-dim">{label}</dt>
                    <dd className="tabular-nums text-right">{from && <span className="text-faint">{from} → </span>}{to}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-auto pt-6 flex gap-2">
                <button onClick={() => onDownload(open.id)} disabled={downloading === open.id} className="btn btn-primary flex-1 h-11"><Download size={16} />{downloading === open.id ? t.preparing : t.download}</button>
                <button onClick={async () => { if (await onRemove(open.id)) setOpenId(null); }} aria-label={t.remove} className="btn btn-quiet h-11 w-11 px-0 hover:text-bad"><Trash2 size={16} /></button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
