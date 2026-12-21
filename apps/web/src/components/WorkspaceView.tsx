import { useEffect, useState } from "react";
import {
  Sparkles,
  Plus,
  Share2,
  MoreVertical,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Upload,
  FileText,
  Trash2,
  Eye,
  Send,
  SlidersHorizontal,
  ArrowLeft,
  Headphones,
  Presentation,
  Video,
  GitBranch,
  FileSpreadsheet,
  Layers,
  CheckSquare,
  Image as ImageIcon,
  Globe,
  BookMarked,
  ShieldAlert,
} from "lucide-react";
import { INDIAN_LANGUAGES, STUDIO_TILES } from "@notesync/shared";
import { api, type NotebookItem, type NoteItem, type SourceItem, type User } from "../lib/api";
import { AddSourceModal } from "./AddSourceModal";
import { SourceViewerModal } from "./SourceViewerModal";

interface Props {
  user: User;
  notebook: NotebookItem;
  onBack: () => void;
  onNotebookUpdated: (nb: NotebookItem) => void;
  onNotebookDeleted: () => void;
  onCreateNotebook: () => void;
  onOpenSettings: (tab?: "providers" | "local" | "privacy" | "usage") => void;
}

const TILE_ICONS: Record<string, typeof Headphones> = {
  audio: Headphones,
  slides: Presentation,
  video: Video,
  mind_map: GitBranch,
  report: FileSpreadsheet,
  flashcards: Layers,
  quiz: CheckSquare,
  infographic: ImageIcon,
  site: Globe,
  comic: BookMarked,
};

export function WorkspaceView({
  user,
  notebook,
  onBack,
  onNotebookUpdated,
  onNotebookDeleted,
  onCreateNotebook,
  onOpenSettings,
}: Props) {
  const [title, setTitle] = useState(notebook.title);
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showAddSource, setShowAddSource] = useState(false);
  const [viewSourceId, setViewSourceId] = useState<string | null>(null);
  const [searchSource, setSearchSource] = useState("");
  const [searchOrigin, setSearchOrigin] = useState<"web" | "drive">("web");
  const [searchMode, setSearchMode] = useState<"fast" | "deep">("fast");
  const [chatInput, setChatInput] = useState("");
  const [chatBanner, setChatBanner] = useState<string | null>(null);
  const [showChatConfig, setShowChatConfig] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const loadData = async () => {
    const [sRes, nRes] = await Promise.all([
      api<{ sources: SourceItem[] }>(`/notebooks/${notebook.id}/sources`),
      api<{ notes: NoteItem[] }>(`/notebooks/${notebook.id}/notes`),
    ]);
    setSources(sRes.sources);
    setNotes(nRes.notes);
  };

  useEffect(() => {
    setTitle(notebook.title);
    void loadData();

    const es = new EventSource(`/api/v1/events/stream?notebookId=${notebook.id}`, {
      withCredentials: true,
    });
    es.addEventListener("job", () => {
      void loadData();
    });
    return () => es.close();
  }, [notebook.id]);

  // Poll gently while any source is queued/processing
  useEffect(() => {
    const active = sources.some((s) => s.status === "queued" || s.status === "processing");
    if (!active) return;
    const t = setInterval(() => void loadData(), 2000);
    return () => clearInterval(t);
  }, [sources]);

  const selectedCount = sources.filter((s) => s.selected).length;

  const commitTitle = async () => {
    const trimmed = title.trim();
    if (!trimmed || trimmed === notebook.title) {
      setTitle(notebook.title);
      return;
    }
    const res = await api<{ notebook: NotebookItem }>(`/notebooks/${notebook.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: trimmed }),
    });
    onNotebookUpdated(res.notebook);
  };

  const toggleSource = async (s: SourceItem) => {
    setSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, selected: !x.selected } : x)));
    await api(`/sources/${s.id}`, {
      method: "PATCH",
      body: JSON.stringify({ selected: !s.selected }),
    });
  };

  const deleteSource = async (s: SourceItem) => {
    await api(`/sources/${s.id}`, { method: "DELETE" });
    void loadData();
  };

  const createNote = async () => {
    const noteTitle = prompt("Note title:", "New note");
    if (!noteTitle) return;
    await api(`/notebooks/${notebook.id}/notes`, {
      method: "POST",
      body: JSON.stringify({ title: noteTitle, content: "" }),
    });
    void loadData();
  };

  const handleDropFiles = async (files: FileList | null) => {
    setDragOver(false);
    if (!files || files.length === 0) return;
    const form = new FormData();
    Array.from(files).forEach((f) => form.append("files", f));
    await api(`/notebooks/${notebook.id}/sources/upload`, { method: "POST", body: form });
    void loadData();
  };

  const purgeNotebook = async () => {
    if (
      !confirm(
        "Delete everything now? This permanently wipes all sources, extracted text, chunks, notes, chat messages, and generated outputs from the server, keeping only minimal metadata and deletion log IDs."
      )
    ) {
      return;
    }
    await api(`/notebooks/${notebook.id}/purge`, { method: "POST" });
    setMenuOpen(false);
    void loadData();
  };

  const handleChatSend = (promptText?: string) => {
    const q = (promptText ?? chatInput).trim();
    if (!q) return;
    setChatInput("");
    setChatBanner(
      `Ready for Milestone 2: Grounded RAG Chat & inline clickable citations will answer "${q}" across ${selectedCount} selected source(s).`
    );
  };

  return (
    <div className="h-screen flex flex-col bg-[#131316] text-[#ececf1] overflow-hidden">
      {/* ── Header ── */}
      <header className="h-14 shrink-0 px-4 border-b border-white/8 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            onClick={onBack}
            title="All notebooks"
            className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="h-7 w-7 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-white" />
          </div>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void commitTitle()}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            aria-label="Notebook title"
            className="bg-transparent text-base font-medium text-white truncate max-w-sm px-2 py-1 rounded-lg hover:bg-white/5 focus:bg-[#1b1c20] focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={onCreateNotebook}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-[#1f2027] hover:bg-[#2a2b34] border border-white/10 px-3 py-1.5 text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Create notebook
          </button>
          <button
            onClick={() =>
              alert(
                notebook.retentionMode === "zero"
                  ? "Zero retention is active: share outputs directly from Google Drive once Drive export runs (Milestone 10). Switch to N-day retention in Settings to enable in-app share links."
                  : "In-app share links are enabled in Milestone 7."
              )
            }
            className="inline-flex items-center gap-1.5 rounded-full bg-[#1f2027] hover:bg-[#2a2b34] border border-white/10 px-3 py-1.5 text-xs font-medium cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share
          </button>
          <button
            onClick={() => onOpenSettings("providers")}
            title="Settings, BYOK & Local GPU Mode"
            className="p-2 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
          <div className="relative">
            <button
              onClick={() => setMenuOpen((o) => !o)}
              title="More options"
              className="p-2 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-1 w-52 rounded-2xl bg-[#22232a] border border-white/10 shadow-2xl p-1.5 z-40 text-xs">
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    const el = document.querySelector<HTMLInputElement>('input[aria-label="Notebook title"]');
                    el?.focus();
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/8 cursor-pointer"
                >
                  Rename notebook
                </button>
                <button
                  onClick={async () => {
                    setMenuOpen(false);
                    await api(`/notebooks/${notebook.id}/duplicate`, { method: "POST" });
                    onBack();
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/8 cursor-pointer"
                >
                  Duplicate notebook
                </button>
                <button
                  onClick={() => void purgeNotebook()}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-amber-500/15 text-amber-300 flex items-center gap-2 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Delete everything now
                </button>
                <button
                  onClick={async () => {
                    setMenuOpen(false);
                    if (!confirm(`Delete "${notebook.title}" permanently?`)) return;
                    await api(`/notebooks/${notebook.id}`, { method: "DELETE" });
                    onNotebookDeleted();
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-red-500/15 text-red-300 cursor-pointer"
                >
                  Delete notebook
                </button>
              </div>
            )}
          </div>
          <div
            className="h-7 w-7 rounded-full bg-indigo-500/25 border border-indigo-400/30 flex items-center justify-center text-xs font-semibold text-indigo-200 ml-1"
            title={user.email}
          >
            {user.name.slice(0, 1).toUpperCase()}
          </div>
        </div>
      </header>

      {/* ── Three-column workspace ── */}
      <div className="flex-1 flex gap-3 p-3 min-h-0 overflow-hidden">
        {/* Left panel: Sources */}
        {leftOpen ? (
          <aside
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              void handleDropFiles(e.dataTransfer.files);
            }}
            className={`w-80 shrink-0 rounded-2xl bg-[#1b1c20] border flex flex-col min-h-0 transition ${
              dragOver ? "border-indigo-400 bg-indigo-500/5" : "border-white/8"
            }`}
          >
            <div className="px-4 py-3 border-b border-white/6 flex items-center justify-between">
              <span className="text-sm font-medium text-white">Sources</span>
              <button
                onClick={() => setLeftOpen(false)}
                title="Collapse sources"
                className="p-1 rounded-lg hover:bg-white/10 text-[#989aa6] cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setShowAddSource(true)}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 py-2 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add sources
                </button>
                <button
                  onClick={() => void createNote()}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 py-2 text-xs font-medium cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Create note
                </button>
              </div>

              <div className="rounded-xl bg-[#131316] border border-white/8 p-2 space-y-2">
                <div className="flex items-center gap-2 px-1.5">
                  <Search className="w-3.5 h-3.5 text-[#989aa6] shrink-0" />
                  <input
                    value={searchSource}
                    onChange={(e) => setSearchSource(e.target.value)}
                    placeholder="Search the web for new sources"
                    className="bg-transparent text-xs text-white w-full focus:outline-none placeholder:text-[#707382]"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && searchSource.trim()) {
                        setChatBanner(
                          `Research discovery (${searchOrigin} • ${searchMode}) is wired in Milestone 7. Use "Add sources" now to upload files, URLs, YouTube links, or pasted text.`
                        );
                      }
                    }}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    value={searchOrigin}
                    onChange={(e) => setSearchOrigin(e.target.value as "web" | "drive")}
                    className="rounded-lg bg-[#1f2027] text-[11px] text-[#c8cad6] px-2 py-1 border border-white/5 focus:outline-none"
                  >
                    <option value="web">Web</option>
                    <option value="drive">Drive</option>
                  </select>
                  <select
                    value={searchMode}
                    onChange={(e) => setSearchMode(e.target.value as "fast" | "deep")}
                    className="rounded-lg bg-[#1f2027] text-[11px] text-[#c8cad6] px-2 py-1 border border-white/5 focus:outline-none"
                  >
                    <option value="fast">Fast research</option>
                    <option value="deep">Deep research</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-1.5">
              {sources.length === 0 ? (
                <div
                  onClick={() => setShowAddSource(true)}
                  className="h-full min-h-[180px] rounded-xl border border-dashed border-white/10 flex flex-col items-center justify-center text-center p-4 cursor-pointer hover:border-indigo-400/50 transition"
                >
                  <Upload className="w-6 h-6 text-[#757888] mb-2" />
                  <p className="text-xs font-medium text-[#b5b7c4]">Drop sources here</p>
                  <p className="text-[11px] text-[#757888] mt-1">PDF, DOCX, PPTX, TXT, MD, CSV, EPUB, audio, video</p>
                </div>
              ) : (
                sources.map((s) => (
                  <div
                    key={s.id}
                    className="group rounded-xl bg-[#16171b] hover:bg-[#22232b] border border-white/6 px-2.5 py-2 flex items-start gap-2.5 transition"
                  >
                    <input
                      type="checkbox"
                      checked={s.selected}
                      onChange={() => void toggleSource(s)}
                      className="mt-1 accent-indigo-500 cursor-pointer"
                      aria-label={`Include ${s.title}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-white truncate">{s.title}</div>
                      <div className="flex items-center gap-1.5 text-[10px] text-[#8d90a0] mt-0.5">
                        <span className="uppercase">{s.type}</span>
                        <span>•</span>
                        <span
                          className={
                            s.status === "ready"
                              ? "text-emerald-400"
                              : s.status === "failed"
                                ? "text-red-400"
                                : "text-amber-300"
                          }
                        >
                          {s.status}
                        </span>
                        {s.wordCount > 0 && (
                          <>
                            <span>•</span>
                            <span>{s.wordCount.toLocaleString()}w</span>
                          </>
                        )}
                      </div>
                      {s.error && <div className="text-[10px] text-red-300 mt-1 truncate">{s.error}</div>}
                    </div>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition">
                      <button
                        onClick={() => setViewSourceId(s.id)}
                        title="View source"
                        className="p-1 rounded hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => void deleteSource(s)}
                        title="Delete source"
                        className="p-1 rounded hover:bg-red-500/15 text-[#989aa6] hover:text-red-300 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}

              {notes.length > 0 && (
                <div className="pt-3 mt-3 border-t border-white/8 space-y-1.5">
                  <div className="text-[11px] font-medium text-[#8d90a0] px-1">Notes ({notes.length})</div>
                  {notes.map((n) => (
                    <div key={n.id} className="rounded-xl bg-[#16171b] border border-white/6 px-2.5 py-2 text-xs text-[#d6d7e2] truncate">
                      {n.title}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        ) : (
          <button
            onClick={() => setLeftOpen(true)}
            title="Expand sources"
            className="w-10 shrink-0 rounded-2xl bg-[#1b1c20] border border-white/8 flex items-start justify-center pt-3 hover:bg-[#23242a] cursor-pointer"
          >
            <PanelLeftOpen className="w-4 h-4 text-[#989aa6]" />
          </button>
        )}

        {/* Center panel: Chat */}
        <main className="flex-1 rounded-2xl bg-[#1b1c20] border border-white/8 flex flex-col min-w-0 min-h-0">
          <div className="px-5 py-3 border-b border-white/6 flex items-center justify-between">
            <span className="text-sm font-medium text-white">Chat</span>
            <button
              onClick={() => setShowChatConfig((v) => !v)}
              title="Customize chat style"
              className="p-1.5 rounded-lg hover:bg-white/10 text-[#989aa6] cursor-pointer"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          </div>

          {showChatConfig && (
            <div className="mx-5 mt-3 rounded-xl bg-[#131316] border border-white/10 p-3 text-xs text-[#b8bac6]">
              Chat customization (conversational style, response length & custom persona) saves per notebook in Milestone 2.
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-6 py-8 flex flex-col items-center justify-center">
            <div className="max-w-xl w-full text-center space-y-6">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight text-white">
                  Let&apos;s start your notebook…
                </h2>
                <p className="text-sm text-[#989aa6] mt-1.5">
                  Upload sources on the left, configure Gemini / BYOK / Local GPU in Settings, and ask grounded questions.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
                {[
                  { title: "Learn about a new topic", prompt: "Give me a structured overview and key concepts from these sources." },
                  { title: "Create something new", prompt: "Draft a clear outline and executive summary from my selected sources." },
                  { title: "Make progress on a project", prompt: "List open questions, action items, and next steps from these notes." },
                ].map((card) => (
                  <button
                    key={card.title}
                    onClick={() => handleChatSend(card.prompt)}
                    className="rounded-2xl bg-[#23242b] hover:bg-[#2b2d36] border border-white/8 p-4 transition cursor-pointer"
                  >
                    <div className="text-xs font-medium text-white leading-snug">{card.title}</div>
                  </button>
                ))}
              </div>

              {chatBanner && (
                <div className="rounded-2xl bg-indigo-500/10 border border-indigo-400/30 px-4 py-3 text-xs text-indigo-200 text-left">
                  {chatBanner}
                </div>
              )}
            </div>
          </div>

          <div className="px-5 pb-4 pt-2">
            <div className="rounded-2xl bg-[#131316] border border-white/12 px-4 py-2.5 flex items-center gap-3 focus-within:border-indigo-400/60 transition">
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleChatSend()}
                placeholder="Ask a question or create something"
                className="flex-1 bg-transparent text-sm text-white focus:outline-none placeholder:text-[#787b8a]"
              />
              <span className="text-xs text-[#8d90a0] whitespace-nowrap">
                {selectedCount} {selectedCount === 1 ? "source" : "sources"}
              </span>
              <button
                onClick={() => handleChatSend()}
                disabled={!chatInput.trim()}
                aria-label="Send message"
                className="h-8 w-8 rounded-full bg-indigo-500 hover:bg-indigo-400 disabled:opacity-35 flex items-center justify-center transition cursor-pointer"
              >
                <Send className="w-3.5 h-3.5 text-white" />
              </button>
            </div>
            <p className="text-[11px] text-center text-[#757888] mt-2">
              NoteSync V2 can make mistakes, so double-check it.
            </p>
          </div>
        </main>

        {/* Right panel: Studio */}
        {rightOpen ? (
          <aside className="w-80 xl:w-96 shrink-0 rounded-2xl bg-[#1b1c20] border border-white/8 flex flex-col min-h-0">
            <div className="px-4 py-3 border-b border-white/6 flex items-center justify-between">
              <span className="text-sm font-medium text-white">Studio</span>
              <button
                onClick={() => setRightOpen(false)}
                title="Collapse studio"
                className="p-1 rounded-lg hover:bg-white/10 text-[#989aa6] cursor-pointer"
              >
                <PanelRightClose className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 overflow-y-auto flex-1 space-y-4">
              <div className="rounded-xl bg-gradient-to-br from-indigo-500/15 via-violet-500/10 to-transparent border border-indigo-400/20 p-3 text-[11px] text-indigo-100 leading-relaxed">
                <strong className="font-semibold">Create an Audio Overview in:</strong>{" "}
                {INDIAN_LANGUAGES.map((l) => l.label).join(", ")}
              </div>

              <div className="grid grid-cols-2 gap-2">
                {STUDIO_TILES.map((tile) => {
                  const Icon = TILE_ICONS[tile.key] ?? Sparkles;
                  return (
                    <button
                      key={tile.key}
                      onClick={() =>
                        setChatBanner(
                          `${tile.label} generation runs as a background job starting in Milestone ${tile.milestone}. Configure your Gemini/BYOK/Local GPU provider in Settings.`
                        )
                      }
                      className="rounded-xl bg-[#23242b] hover:bg-[#2c2d36] border border-white/6 p-3 text-left transition cursor-pointer"
                    >
                      <div className="flex items-center justify-between mb-1.5">
                        <Icon className="w-4 h-4 text-indigo-300" />
                        <span className="text-[10px] text-[#7c7f8f]">M{tile.milestone}</span>
                      </div>
                      <div className="text-xs font-medium text-white">{tile.label}</div>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-[#7c7f8f]">
                Things you create will land here
              </div>
            </div>
          </aside>
        ) : (
          <button
            onClick={() => setRightOpen(true)}
            title="Expand studio"
            className="w-10 shrink-0 rounded-2xl bg-[#1b1c20] border border-white/8 flex items-start justify-center pt-3 hover:bg-[#23242a] cursor-pointer"
          >
            <PanelRightOpen className="w-4 h-4 text-[#989aa6]" />
          </button>
        )}
      </div>

      {showAddSource && (
        <AddSourceModal
          notebookId={notebook.id}
          onClose={() => setShowAddSource(false)}
          onAdded={() => void loadData()}
        />
      )}
      {viewSourceId && <SourceViewerModal sourceId={viewSourceId} onClose={() => setViewSourceId(null)} />}
    </div>
  );
}
