import { useEffect, useMemo, useRef, useState } from "react";
import { X, FileText, Hash, Quote, Clock, BookOpen } from "lucide-react";
import { api } from "../lib/api";

interface Props {
  sourceId: string;
  highlightQuote?: string | null;
  highlightPage?: number | null;
  highlightTimestampSec?: number | null;
  onClose: () => void;
}

interface SourceDetail {
  id: string;
  title: string;
  type: string;
  status: string;
  summary: string | null;
  topics: string[];
  wordCount: number;
  pageCount: number | null;
  extractedText: string | null;
  originalUrl: string | null;
  chunks: Array<{
    id: string;
    chunkIndex: number;
    content: string | null;
    pageNumber: number | null;
    startSec?: number | null;
    endSec?: number | null;
  }>;
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const h = Math.floor(m / 60);
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function SourceViewerModal({
  sourceId,
  highlightQuote,
  highlightPage,
  highlightTimestampSec,
  onClose,
}: Props) {
  const [source, setSource] = useState<SourceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const markRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setSource(null);
    setError(null);
    api<{ source: SourceDetail }>(`/sources/${sourceId}/view`)
      .then((res) => setSource(res.source))
      .catch((err) => setError((err as Error).message));
  }, [sourceId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (source && markRef.current) {
      markRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [source, highlightQuote]);

  const highlightedParts = useMemo(() => {
    const text = source?.extractedText ?? "";
    const quote = (highlightQuote ?? "").trim();
    if (!text || !quote) return null;

    // Try direct case-insensitive substring match first
    const lowerText = text.toLowerCase();
    const lowerQuote = quote.toLowerCase();
    let idx = lowerText.indexOf(lowerQuote);
    let matchLen = quote.length;

    // Fallback: match the first substantial fragment if full quote spans whitespace differences
    if (idx === -1 && quote.length > 32) {
      const prefix = quote.slice(0, Math.min(48, quote.length)).trim().toLowerCase();
      idx = lowerText.indexOf(prefix);
      matchLen = Math.min(quote.length, text.length - Math.max(0, idx));
    }

    if (idx === -1) return null;
    return {
      before: text.slice(0, idx),
      match: text.slice(idx, idx + matchLen),
      after: text.slice(idx + matchLen),
    };
  }, [source?.extractedText, highlightQuote]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={source?.title ? `Source viewer: ${source.title}` : "Source viewer"}
    >
      <div className="w-full max-w-3xl max-h-[85vh] rounded-3xl bg-[#1b1c20] border border-white/10 flex flex-col shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="w-5 h-5 text-indigo-400 shrink-0" />
            <h2 className="text-base font-semibold text-white truncate">{source?.title ?? "Loading source…"}</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close source viewer"
            className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {error && <div className="text-sm text-red-300">{error}</div>}
          {!source && !error && <div className="text-sm text-[#989aa6]">Loading extracted content…</div>}

          {source && (
            <>
              <div className="flex flex-wrap gap-2 text-xs text-[#989aa6]">
                <span className="px-2.5 py-1 rounded-full bg-white/5 uppercase">{source.type}</span>
                <span className="px-2.5 py-1 rounded-full bg-white/5">{source.wordCount.toLocaleString()} words</span>
                {source.pageCount && (
                  <span className="px-2.5 py-1 rounded-full bg-white/5">{source.pageCount} page(s)</span>
                )}
                <span className="px-2.5 py-1 rounded-full bg-white/5">{source.chunks.length} chunk(s)</span>
                {highlightPage != null && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-200">
                    <BookOpen className="w-3 h-3" />
                    Page {highlightPage}
                  </span>
                )}
                {highlightTimestampSec != null && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-violet-500/20 text-violet-200">
                    <Clock className="w-3 h-3" />
                    {formatSec(highlightTimestampSec)}
                  </span>
                )}
              </div>

              {highlightQuote && (
                <div className="rounded-2xl bg-amber-500/10 border border-amber-400/30 p-4">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-amber-300 mb-1.5">
                    <Quote className="w-3.5 h-3.5" />
                    Cited passage
                  </div>
                  <blockquote className="text-sm text-amber-50 leading-relaxed border-l-2 border-amber-400/60 pl-3">
                    {highlightQuote}
                  </blockquote>
                  {!highlightedParts && (
                    <p className="text-[11px] text-amber-200/70 mt-2">
                      Exact snippet shown above (source formatting differs slightly from extracted text).
                    </p>
                  )}
                </div>
              )}

              {source.summary && (
                <div className="rounded-2xl bg-[#131316] border border-white/8 p-4">
                  <div className="text-xs font-medium text-indigo-300 mb-1.5">Auto-generated summary</div>
                  <p className="text-sm text-[#dedee6] leading-relaxed">{source.summary}</p>
                  {source.topics.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-3">
                      {source.topics.map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-200 text-xs"
                        >
                          <Hash className="w-3 h-3" />
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div>
                <div className="text-xs font-medium text-[#989aa6] mb-2">Extracted text</div>
                <pre className="whitespace-pre-wrap font-sans text-sm text-[#d4d5df] leading-relaxed rounded-2xl bg-[#131316] border border-white/8 p-4">
                  {highlightedParts ? (
                    <>
                      {highlightedParts.before}
                      <mark
                        ref={markRef}
                        className="bg-amber-400/35 text-amber-50 rounded px-1 py-0.5 ring-1 ring-amber-400/60"
                      >
                        {highlightedParts.match}
                      </mark>
                      {highlightedParts.after}
                    </>
                  ) : (
                    source.extractedText || "(Content purged or empty)"
                  )}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
