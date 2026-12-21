import { useState, useRef, type FormEvent } from "react";
import { X, Upload, Globe, PlayCircle, FileText, Mic, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";

interface Props {
  notebookId: string;
  onClose: () => void;
  onAdded: () => void;
  onStartRecording?: () => void;
}

export function AddSourceModal({ notebookId, onClose, onAdded, onStartRecording }: Props) {
  const [tab, setTab] = useState<"upload" | "url" | "youtube" | "text" | "record">("upload");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      Array.from(files).forEach((f) => form.append("files", f));
      await api(`/notebooks/${notebookId}/sources/upload`, { method: "POST", body: form });
      onAdded();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitForm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (tab === "url") {
        await api(`/notebooks/${notebookId}/sources/url`, {
          method: "POST",
          body: JSON.stringify({ url, title: title || undefined }),
        });
      } else if (tab === "youtube") {
        await api(`/notebooks/${notebookId}/sources/youtube`, {
          method: "POST",
          body: JSON.stringify({ url, title: title || undefined }),
        });
      } else if (tab === "text") {
        await api(`/notebooks/${notebookId}/sources/text`, {
          method: "POST",
          body: JSON.stringify({ title: title || "Pasted note", text }),
        });
      }
      onAdded();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-3xl bg-[#1b1c20] border border-white/10 p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-white">Add sources</h2>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-[#131316] mb-5 border border-white/5">
          {[
            { id: "upload", label: "Upload", icon: Upload },
            { id: "url", label: "Website", icon: Globe },
            { id: "youtube", label: "YouTube", icon: PlayCircle },
            { id: "text", label: "Paste text", icon: FileText },
            { id: "record", label: "Record", icon: Mic },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id as typeof tab);
                setError(null);
              }}
              className={`flex items-center justify-center gap-1 px-1.5 py-2 text-[11px] sm:text-xs font-medium rounded-lg transition cursor-pointer whitespace-nowrap ${
                tab === id
                  ? id === "record"
                    ? "bg-rose-500/20 text-rose-200 border border-rose-500/30"
                    : "bg-[#26272f] text-white"
                  : "text-[#989aa6] hover:text-white"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>

        {tab === "record" ? (
          <div className="rounded-2xl bg-[#131316] border border-white/10 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 flex items-center justify-center shrink-0">
                <Mic className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">Record a lecture or voice note</h3>
                <p className="text-xs text-[#989aa6] mt-1 leading-relaxed">
                  See an <span className="text-white font-medium">instant live transcript</span> as you speak while 30-second offline-safe chunks transcribe in the background.
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-emerald-500/8 border border-emerald-400/20 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-emerald-200/95">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-300" />
              <span>
                Zero audio retention after STT — raw audio chunks are wiped from the server and browser IndexedDB as soon as transcription completes.
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                onClose();
                onStartRecording?.();
              }}
              className="w-full py-3 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <Mic className="w-4 h-4" />
              Start Recording
            </button>
          </div>
        ) : tab === "upload" ? (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void uploadFiles(e.dataTransfer.files);
            }}
            onClick={() => fileRef.current?.click()}
            className="rounded-2xl border-2 border-dashed border-white/15 hover:border-indigo-400/60 bg-[#131316] p-12 text-center cursor-pointer transition"
          >
            <Upload className="w-8 h-8 text-indigo-400 mx-auto mb-3" />
            <p className="text-sm font-medium text-white">
              {busy ? "Uploading & queuing ingestion…" : "Drop files here or click to browse"}
            </p>
            <p className="text-xs text-[#989aa6] mt-2">
              PDF, DOCX, PPTX, TXT, MD, CSV, EPUB, Images, Audio (MP3/WAV/M4A), Video
            </p>
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => void uploadFiles(e.target.files)}
            />
          </div>
        ) : (
          <form onSubmit={submitForm} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#989aa6] mb-1">
                {tab === "text" ? "Title" : "Optional custom title"}
              </label>
              <input
                type="text"
                required={tab === "text"}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={tab === "text" ? "e.g., Chapter 4 Notes" : "Auto-detected if left blank"}
                className="w-full rounded-xl bg-[#131316] border border-white/10 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-indigo-400"
              />
            </div>

            {tab !== "text" ? (
              <div>
                <label className="block text-xs font-medium text-[#989aa6] mb-1">
                  {tab === "youtube" ? "YouTube URL" : "Website URL"}
                </label>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={tab === "youtube" ? "https://www.youtube.com/watch?v=…" : "https://example.com/article"}
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-indigo-400"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-[#989aa6] mb-1">Content</label>
                <textarea
                  required
                  rows={6}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Paste articles, notes, or transcripts here…"
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-indigo-400"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-60 text-white text-sm font-medium py-2.5 transition cursor-pointer"
            >
              {busy ? "Adding…" : "Add source"}
            </button>
          </form>
        )}

        {error && (
          <div className="mt-4 rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2 text-xs text-red-300">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
