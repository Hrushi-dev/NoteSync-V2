import { useEffect, useState } from "react";
import {
  Plus,
  Search,
  Sparkles,
  Settings,
  LogOut,
  Mic,
  Trash2,
  BookOpen,
  ShieldCheck,
  AlertTriangle,
} from "lucide-react";
import type { NotebookItem, User } from "../lib/api";
import { clearUnfinishedRecordings, listUnfinishedLectures } from "../lib/offlineRecorder";
import { LectureRecorderModal } from "./lecture/LectureRecorderModal";

interface Props {
  user: User;
  notebooks: NotebookItem[];
  onCreateNotebook: (title?: string) => void;
  onOpenNotebook: (id: string) => void;
  onOpenNewNotebook?: (id: string) => void;
  onDeleteNotebook: (id: string) => void;
  onOpenSettings: (tab?: "providers" | "local" | "privacy" | "usage") => void;
  onLogout: () => void;
}

export function HomeView({
  user,
  notebooks,
  onCreateNotebook,
  onOpenNotebook,
  onOpenNewNotebook,
  onDeleteNotebook,
  onOpenSettings,
  onLogout,
}: Props) {
  const [query, setQuery] = useState("");
  const [showLectureModal, setShowLectureModal] = useState(false);
  const [unfinishedCount, setUnfinishedCount] = useState(0);
  const [deletingUnfinished, setDeletingUnfinished] = useState(false);
  const [createdLectureId, setCreatedLectureId] = useState<string | null>(null);

  useEffect(() => {
    void listUnfinishedLectures().then((items) => setUnfinishedCount(items.length));
  }, [showLectureModal]);

  const handleDeleteUnfinished = async () => {
    if (deletingUnfinished || unfinishedCount === 0) return;
    const msg =
      unfinishedCount === 1
        ? "Delete this unfinished offline recording? This cannot be undone."
        : `Delete all ${unfinishedCount} unfinished offline recordings? This cannot be undone.`;
    if (!confirm(msg)) return;
    setDeletingUnfinished(true);
    try {
      await clearUnfinishedRecordings();
      const remaining = await listUnfinishedLectures();
      setUnfinishedCount(remaining.length);
    } finally {
      setDeletingUnfinished(false);
    }
  };

  const filtered = notebooks.filter((n) =>
    n.title.toLowerCase().includes(query.trim().toLowerCase())
  );

  return (
    <div className="min-h-screen bg-[#131316] text-[#ececf1]">
      <header className="h-16 border-b border-white/8 px-6 flex items-center justify-between max-w-7xl mx-auto">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <span className="text-lg font-semibold tracking-tight">NoteSync V2</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => onOpenSettings("providers")}
            className="flex items-center gap-2 rounded-full bg-[#1f2027] hover:bg-[#2a2b34] border border-white/10 px-3.5 py-1.5 text-xs font-medium transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Settings & AI Keys</span>
          </button>
          <div className="h-8 w-8 rounded-full bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-xs font-semibold text-indigo-300" title={user.email}>
            {user.name.slice(0, 1).toUpperCase()}
          </div>
          <button
            onClick={onLogout}
            title="Sign out"
            aria-label="Sign out"
            className="p-2 rounded-full hover:bg-white/5 text-[#989aa6] hover:text-white transition cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-10">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Your notebooks</h1>
            <p className="text-sm text-[#989aa6] mt-1">
              Bring your own Gemini / OpenRouter keys or run Local GPU models — zero retention by default.
            </p>
          </div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              onClick={() => setShowLectureModal(true)}
              className="flex items-center gap-2 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 px-4 py-2 text-sm font-medium transition cursor-pointer"
            >
              <Mic className="w-4 h-4" />
              Record a lecture
            </button>
            <button
              onClick={() => onCreateNotebook("Untitled notebook")}
              className="flex items-center gap-2 rounded-full bg-white text-[#131316] hover:bg-neutral-200 px-4 py-2 text-sm font-medium transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create notebook
            </button>
          </div>
        </div>

        {unfinishedCount > 0 && (
          <div className="mb-6 rounded-2xl bg-amber-500/10 border border-amber-400/30 px-4 py-3 text-sm text-amber-100 flex flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
              You have {unfinishedCount} unfinished lecture recording{unfinishedCount === 1 ? "" : "s"} saved offline.
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowLectureModal(true)}
                className="px-3 py-1 rounded-full bg-amber-400 hover:bg-amber-300 text-[#131316] text-xs font-semibold transition cursor-pointer"
              >
                Resume or recover
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteUnfinished()}
                disabled={deletingUnfinished}
                title="Delete unfinished recording"
                aria-label="Delete unfinished recording"
                className="p-1.5 rounded-full bg-red-500/15 hover:bg-red-500/25 border border-red-400/30 text-red-200 hover:text-red-100 disabled:opacity-50 transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {createdLectureId && (
          <div className="mb-6 rounded-2xl bg-emerald-500/10 border border-emerald-400/30 px-4 py-3 text-sm text-emerald-100 flex flex-wrap items-center justify-between gap-3">
            <span>Lecture processed and saved as a new notebook.</span>
            <button
              onClick={() => {
                if (onOpenNewNotebook) {
                  onOpenNewNotebook(createdLectureId);
                } else {
                  window.location.reload();
                }
              }}
              className="px-3 py-1 rounded-full bg-emerald-400 text-[#131316] text-xs font-semibold cursor-pointer"
            >
              {onOpenNewNotebook ? "Open notebook" : "Refresh to open"}
            </button>
          </div>
        )}

        <div className="relative max-w-md mb-6">
          <Search className="w-4 h-4 text-[#989aa6] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notebooks…"
            aria-label="Search notebooks"
            className="w-full rounded-full bg-[#1b1c20] border border-white/10 pl-10 pr-4 py-2 text-sm text-white focus:outline-none focus:border-indigo-400"
          />
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-3xl bg-[#1b1c20] border border-dashed border-white/12 p-16 text-center">
            <BookOpen className="w-10 h-10 text-[#6d7080] mx-auto mb-3" />
            <h2 className="text-base font-medium text-white">No notebooks yet</h2>
            <p className="text-sm text-[#989aa6] mt-1 mb-5">
              Create your first notebook to upload PDFs, docs, URLs, or pasted notes.
            </p>
            <button
              onClick={() => onCreateNotebook("Untitled notebook")}
              className="inline-flex items-center gap-2 rounded-full bg-indigo-500 hover:bg-indigo-400 text-white px-5 py-2.5 text-sm font-medium transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create notebook
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((nb) => (
              <div
                key={nb.id}
                onClick={() => onOpenNotebook(nb.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenNotebook(nb.id);
                  }
                }}
                className="group rounded-2xl bg-[#1b1c20] hover:bg-[#22232a] border border-white/8 hover:border-indigo-400/40 p-5 cursor-pointer transition flex flex-col justify-between min-h-[156px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="h-9 w-9 rounded-xl bg-indigo-500/15 text-indigo-300 flex items-center justify-center shrink-0">
                    {nb.type === "lecture" ? <Mic className="w-4 h-4 text-rose-300" /> : <BookOpen className="w-4 h-4" />}
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(`Delete "${nb.title}"?`)) onDeleteNotebook(nb.id);
                    }}
                    title="Delete notebook"
                    aria-label={`Delete ${nb.title}`}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 rounded-lg hover:bg-red-500/15 text-[#989aa6] hover:text-red-300 transition cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="mt-4">
                  <h3 className="font-medium text-base text-white truncate">{nb.title}</h3>
                  <div className="flex items-center gap-3 text-xs text-[#989aa6] mt-1.5">
                    <span>{nb._count?.sources ?? 0} sources</span>
                    <span>•</span>
                    <span>{nb._count?.notes ?? 0} notes</span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1 text-emerald-400/90">
                      <ShieldCheck className="w-3 h-3" />
                      {nb.retentionMode === "zero" ? "Zero retention" : "Retained"}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {showLectureModal && (
        <LectureRecorderModal
          onClose={() => setShowLectureModal(false)}
          onFinished={({ notebookId }) => {
            setCreatedLectureId(notebookId);
          }}
        />
      )}
    </div>
  );
}
