import { useState, useRef, type FormEvent } from "react";
import { X, Upload, Globe, PlayCircle, FileText } from "lucide-react";
import { api } from "../lib/api";

interface Props {
  notebookId: string;
  onClose: () => void;
  onAdded: () => void;
}

export function AddSourceModal({ notebookId, onClose, onAdded }: Props) {
  const [tab, setTab] = useState<"upload" | "url" | "youtube" | "text">("upload");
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

        <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#131316] mb-5 border border-white/5">
          {[
            { id: "upload", label: "Upload", icon: Upload },
            { id: "url", label: "Website", icon: Globe },
            { id: "youtube", label: "YouTube", icon: PlayCircle },
            { id: "text", label: "Paste text", icon: FileText },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id as typeof tab);
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-lg transition cursor-pointer ${
                tab === id ? "bg-[#26272f] text-white" : "text-[#989aa6] hover:text-white"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {tab === "upload" ? (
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
