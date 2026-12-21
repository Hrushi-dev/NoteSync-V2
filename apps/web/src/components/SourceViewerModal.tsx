import { useEffect, useState } from "react";
import { X, FileText, Hash } from "lucide-react";
import { api } from "../lib/api";

interface Props {
  sourceId: string;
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
  chunks: Array<{ id: string; chunkIndex: number; content: string | null; pageNumber: number | null }>;
}

export function SourceViewerModal({ sourceId, onClose }: Props) {
  const [source, setSource] = useState<SourceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ source: SourceDetail }>(`/sources/${sourceId}/view`)
      .then((res) => setSource(res.source))
      .catch((err) => setError((err as Error).message));
  }, [sourceId]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[85vh] rounded-3xl bg-[#1b1c20] border border-white/10 flex flex-col shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="w-5 h-5 text-indigo-400 shrink-0" />
            <h2 className="text-base font-semibold text-white truncate">{source?.title ?? "Loading source…"}</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] cursor-pointer">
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
              </div>

              {source.summary && (
                <div className="rounded-2xl bg-[#131316] border border-white/8 p-4">
                  <div className="text-xs font-medium text-indigo-300 mb-1.5">Auto-generated summary</div>
                  <p className="text-sm text-[#dedee6] leading-relaxed">{source.summary}</p>
                  {source.topics.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-3">
                      {source.topics.map((t) => (
                        <span key={t} className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-200 text-xs">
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
                  {source.extractedText || "(Content purged or empty)"}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
