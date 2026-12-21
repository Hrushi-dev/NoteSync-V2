import { useEffect, useState } from "react";
import {
  Sparkles,
  Plus,
  Share2,
  MoreVertical,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Search,
  Upload,
  FileText,
  Trash2,
  Eye,
  ArrowLeft,
  ShieldAlert,
  Camera,
  Mic,
  Loader2,
  ExternalLink,
} from "lucide-react";
import { api, type NotebookItem, type NoteItem, type SourceItem, type User } from "../lib/api";
import { AddSourceModal } from "./AddSourceModal";
import { SourceViewerModal } from "./SourceViewerModal";
import { ChatPanel, type CitationItem } from "./chat/ChatPanel";
import { StudioPanel } from "./studio/StudioPanel";
import { CameraModal } from "./camera/CameraModal";
import { LectureRecorderModal } from "./lecture/LectureRecorderModal";
import { DriveExportBar } from "./drive/DriveExportBar";

interface Props {
  user: User;
  notebook: NotebookItem;
  onBack: () => void;
  onNotebookUpdated: (nb: NotebookItem) => void;
  onNotebookDeleted: () => void;
  onCreateNotebook: () => void;
  onOpenSettings: (tab?: "providers" | "local" | "privacy" | "usage") => void;
}

interface ResearchResult {
  title: string;
  url: string;
  snippet?: string;
}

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
  const [mobilePane, setMobilePane] = useState<"sources" | "chat" | "studio">("chat");
  const [menuOpen, setMenuOpen] = useState(false);
  const [showAddSource, setShowAddSource] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [showLectureModal, setShowLectureModal] = useState(false);
  const [viewSource, setViewSource] = useState<{
    sourceId: string;
    highlightQuote?: string | null;
    highlightPage?: number | null;
    highlightTimestampSec?: number | null;
  } | null>(null);
  const [searchSource, setSearchSource] = useState("");
  const [searchOrigin, setSearchOrigin] = useState<"web" | "drive">("web");
  const [searchMode, setSearchMode] = useState<"fast" | "deep">("fast");
  const [researchBusy, setResearchBusy] = useState(false);
  const [researchResults, setResearchResults] = useState<ResearchResult[]>([]);
  const [researchMsg, setResearchMsg] = useState<string | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<{ id: number; text: string } | null>(null);
  const [studioRefresh, setStudioRefresh] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [shareMsg, setShareMsg] = useState<string | null>(null);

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
    setResearchResults([]);
    setResearchMsg(null);
    setShareMsg(null);
    void loadData();

    const es = new EventSource(`/api/v1/events/stream?notebookId=${notebook.id}`, {
      withCredentials: true,
    });
    es.addEventListener("job", () => {
      void loadData();
      setStudioRefresh((c) => c + 1);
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

  const runResearch = async () => {
    const q = searchSource.trim();
    if (!q || researchBusy) return;
    setResearchBusy(true);
    setResearchMsg(null);
    setResearchResults([]);
    try {
      const endpoint =
        searchMode === "deep"
          ? `/notebooks/${notebook.id}/research/deep`
          : `/notebooks/${notebook.id}/research/fast`;
      const res = await api<{
        results?: ResearchResult[];
        candidates?: ResearchResult[];
        message?: string;
        status?: string;
        jobId?: string;
      }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ query: q, origin: searchOrigin }),
      });
      const list = res.results ?? res.candidates ?? [];
      if (list.length > 0) {
        setResearchResults(list);
      } else if (searchMode === "deep") {
        setResearchMsg(res.message ?? "Deep research job queued — results will appear in Sources automatically.");
      } else {
        setResearchMsg(res.message ?? "No candidate results returned.");
      }
      void loadData();
    } catch (err) {
      setResearchMsg((err as Error).message);
    } finally {
      setResearchBusy(false);
    }
  };

  const importResearchUrl = async (item: ResearchResult) => {
    try {
      await api(`/notebooks/${notebook.id}/sources/url`, {
        method: "POST",
        body: JSON.stringify({ url: item.url, title: item.title }),
      });
      setResearchResults((prev) => prev.filter((r) => r.url !== item.url));
      void loadData();
    } catch (err) {
      setResearchMsg((err as Error).message);
    }
  };

  const handleShare = async () => {
    setShareMsg(null);
    try {
      const res = await api<{ shareUrl?: string; url?: string; token?: string }>(
        `/notebooks/${notebook.id}/share`,
        { method: "POST", body: JSON.stringify({ role: "viewer" }) }
      );
      const url = res.shareUrl ?? res.url ?? (res.token ? `${window.location.origin}/share/${res.token}` : null);
      if (url) {
        await navigator.clipboard?.writeText(url).catch(() => {});
        setShareMsg(`Share link copied: ${url}`);
      } else {
        setShareMsg("Share link created.");
      }
    } catch (err) {
      setShareMsg((err as Error).message);
    }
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

  const handleOpenCitation = (cite: CitationItem) => {
    setViewSource({
      sourceId: cite.sourceId,
      highlightQuote: cite.quote,
      highlightPage: cite.pageNumber ?? null,
      highlightTimestampSec: cite.startSec ?? null,
    });
  };

  const handleAskChatFromStudio = (question: string) => {
    setMobilePane("chat");
    setPendingQuestion({ id: Date.now(), text: question });
  };

  return (
    <div className="h-screen flex flex-col bg-[#131316] text-[#ececf1] overflow-hidden">
      {/* ── Header ── */}
      <header className="h-14 shrink-0 px-3 sm:px-4 border-b border-white/8 flex items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            onClick={onBack}
            title="All notebooks"
            aria-label="Back to all notebooks"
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
            className="bg-transparent text-sm sm:text-base font-medium text-white truncate max-w-[180px] sm:max-w-sm px-2 py-1 rounded-lg hover:bg-white/5 focus:bg-[#1b1c20] focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setShowLectureModal(true)}
            title="Record a lecture"
            className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 px-3 py-1.5 text-xs font-medium cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Record lecture</span>
          </button>
          <button
            onClick={onCreateNotebook}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-[#1f2027] hover:bg-[#2a2b34] border border-white/10 px-3 py-1.5 text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New
          </button>
          <button
            onClick={() => void handleShare()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#1f2027] hover:bg-[#2a2b34] border border-white/10 px-3 py-1.5 text-xs font-medium cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Share</span>
          </button>
          <button
            onClick={() => onOpenSettings("providers")}
            title="Settings, BYOK & Local GPU Mode"
            aria-label="Open settings"
            className="p-2 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
          <div className="relative">
            <button
              onClick={() => setMenuOpen((o) => !o)}
              title="More options"
              aria-label="More notebook options"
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
            className="h-7 w-7 rounded-full bg-indigo-500/25 border border-indigo-400/30 hidden sm:flex items-center justify-center text-xs font-semibold text-indigo-200 ml-1"
            title={user.email}
          >
            {user.name.slice(0, 1).toUpperCase()}
          </div>
        </div>
      </header>

      {shareMsg && (
        <div className="mx-3 mt-2 rounded-xl bg-indigo-500/12 border border-indigo-400/30 px-4 py-2 text-xs text-indigo-100 flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{shareMsg}</span>
          <button onClick={() => setShareMsg(null)} className="underline shrink-0 cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Mobile pane switcher */}
      <nav className="lg:hidden px-3 pt-2.5 flex gap-1.5 shrink-0" aria-label="Workspace panels">
        {(["sources", "chat", "studio"] as const).map((pane) => (
          <button
            key={pane}
            onClick={() => setMobilePane(pane)}
            className={`flex-1 py-1.5 rounded-xl text-xs font-medium capitalize border transition cursor-pointer ${
              mobilePane === pane
                ? "bg-indigo-500/20 border-indigo-400/40 text-white"
                : "bg-[#1b1c20] border-white/8 text-[#989aa6]"
            }`}
          >
            {pane} {pane === "sources" ? `(${sources.length})` : ""}
          </button>
        ))}
      </nav>

      {/* ── Three-column workspace ── */}
      <div className="flex-1 flex gap-3 p-3 min-h-0 overflow-hidden">
        {/* Left panel: Sources */}
        <div className={`${mobilePane === "sources" ? "flex w-full" : "hidden"} lg:flex min-h-0`}>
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
              aria-label="Sources panel"
              className={`w-full lg:w-80 shrink-0 rounded-2xl bg-[#1b1c20] border flex flex-col min-h-0 transition ${
                dragOver ? "border-indigo-400 bg-indigo-500/5" : "border-white/8"
              }`}
            >
              <div className="px-4 py-3 border-b border-white/6 flex items-center justify-between">
                <span className="text-sm font-medium text-white">Sources</span>
                <button
                  onClick={() => setLeftOpen(false)}
                  title="Collapse sources"
                  aria-label="Collapse sources"
                  className="hidden lg:block p-1 rounded-lg hover:bg-white/10 text-[#989aa6] cursor-pointer"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 space-y-2.5">
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    onClick={() => setShowAddSource(true)}
                    className="flex items-center justify-center gap-1 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 py-2 text-[11px] font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add
                  </button>
                  <button
                    onClick={() => setShowCamera(true)}
                    className="flex items-center justify-center gap-1 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 py-2 text-[11px] font-medium cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Board
                  </button>
                  <button
                    onClick={() => void createNote()}
                    className="flex items-center justify-center gap-1 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 py-2 text-[11px] font-medium cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Note
                  </button>
                </div>

                {/* Research search bar */}
                <div className="rounded-xl bg-[#131316] border border-white/8 p-2 space-y-2">
                  <div className="flex items-center gap-2 px-1.5">
                    {researchBusy ? (
                      <Loader2 className="w-3.5 h-3.5 text-indigo-300 animate-spin shrink-0" />
                    ) : (
                      <Search className="w-3.5 h-3.5 text-[#989aa6] shrink-0" />
                    )}
                    <input
                      value={searchSource}
                      onChange={(e) => setSearchSource(e.target.value)}
                      placeholder="Research web or Drive for sources"
                      aria-label="Research query"
                      className="bg-transparent text-xs text-white w-full focus:outline-none placeholder:text-[#707382]"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void runResearch();
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <select
                        value={searchOrigin}
                        onChange={(e) => setSearchOrigin(e.target.value as "web" | "drive")}
                        aria-label="Research origin"
                        className="rounded-lg bg-[#1f2027] text-[11px] text-[#c8cad6] px-2 py-1 border border-white/5 focus:outline-none"
                      >
                        <option value="web">Web</option>
                        <option value="drive">Drive</option>
                      </select>
                      <select
                        value={searchMode}
                        onChange={(e) => setSearchMode(e.target.value as "fast" | "deep")}
                        aria-label="Research mode"
                        className="rounded-lg bg-[#1f2027] text-[11px] text-[#c8cad6] px-2 py-1 border border-white/5 focus:outline-none"
                      >
                        <option value="fast">Fast</option>
                        <option value="deep">Deep</option>
                      </select>
                    </div>
                    <button
                      onClick={() => void runResearch()}
                      disabled={!searchSource.trim() || researchBusy}
                      className="px-2.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-35 text-[11px] font-medium text-white cursor-pointer"
                    >
                      Search
                    </button>
                  </div>
                </div>

                {researchMsg && (
                  <div className="rounded-xl bg-indigo-500/10 border border-indigo-400/25 px-2.5 py-2 text-[11px] text-indigo-100">
                    {researchMsg}
                  </div>
                )}

                {researchResults.length > 0 && (
                  <div className="rounded-xl bg-[#131316] border border-white/10 p-2 space-y-1.5 max-h-48 overflow-y-auto">
                    <div className="text-[10px] font-semibold text-[#8d90a0] px-1">Select sources to import</div>
                    {researchResults.map((r) => (
                      <div key={r.url} className="rounded-lg bg-[#1b1c20] p-2 text-[11px] space-y-1">
                        <div className="font-medium text-white truncate">{r.title}</div>
                        {r.snippet && <p className="text-[10px] text-[#989aa6] line-clamp-2">{r.snippet}</p>}
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <a
                            href={r.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[10px] text-indigo-300 hover:underline truncate"
                          >
                            <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                            Preview
                          </a>
                          <button
                            onClick={() => void importResearchUrl(r)}
                            className="px-2 py-0.5 rounded bg-indigo-500/25 hover:bg-indigo-500/40 text-indigo-100 text-[10px] font-medium cursor-pointer"
                          >
                            Import
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-1.5">
                {sources.length === 0 ? (
                  <div
                    onClick={() => setShowAddSource(true)}
                    className="h-full min-h-[160px] rounded-xl border border-dashed border-white/10 flex flex-col items-center justify-center text-center p-4 cursor-pointer hover:border-indigo-400/50 transition"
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
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
                        <button
                          onClick={() => setViewSource({ sourceId: s.id })}
                          title="View source"
                          aria-label={`View ${s.title}`}
                          className="p-1 rounded hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void deleteSource(s)}
                          title="Delete source"
                          aria-label={`Delete ${s.title}`}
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

              <div className="p-3 border-t border-white/6">
                <DriveExportBar
                  notebookId={notebook.id}
                  driveFolderUrl={notebook.driveFolderUrl}
                  onExported={() => void loadData()}
                />
              </div>
            </aside>
          ) : (
            <button
              onClick={() => setLeftOpen(true)}
              title="Expand sources"
              aria-label="Expand sources"
              className="hidden lg:flex w-10 shrink-0 rounded-2xl bg-[#1b1c20] border border-white/8 items-start justify-center pt-3 hover:bg-[#23242a] cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4 text-[#989aa6]" />
            </button>
          )}
        </div>

        {/* Center panel: Grounded RAG Chat */}
        <div className={`${mobilePane === "chat" ? "flex" : "hidden"} lg:flex flex-1 min-w-0 min-h-0`}>
          <ChatPanel
            notebook={notebook}
            selectedCount={selectedCount}
            pendingQuestion={pendingQuestion}
            onPendingQuestionConsumed={() => setPendingQuestion(null)}
            onOpenCitation={handleOpenCitation}
            onNoteSaved={() => void loadData()}
            onNotebookUpdated={onNotebookUpdated}
          />
        </div>

        {/* Right panel: Studio */}
        <div className={`${mobilePane === "studio" ? "flex w-full" : "hidden"} lg:flex min-h-0`}>
          {rightOpen ? (
            <StudioPanel
              notebookId={notebook.id}
              onCollapse={() => setRightOpen(false)}
              onAskChat={handleAskChatFromStudio}
              onOpenCamera={() => setShowCamera(true)}
              refreshSignal={studioRefresh}
            />
          ) : (
            <button
              onClick={() => setRightOpen(true)}
              title="Expand studio"
              aria-label="Expand studio"
              className="hidden lg:flex w-10 shrink-0 rounded-2xl bg-[#1b1c20] border border-white/8 items-start justify-center pt-3 hover:bg-[#23242a] cursor-pointer"
            >
              <PanelRightOpen className="w-4 h-4 text-[#989aa6]" />
            </button>
          )}
        </div>
      </div>

      {showAddSource && (
        <AddSourceModal
          notebookId={notebook.id}
          onClose={() => setShowAddSource(false)}
          onAdded={() => void loadData()}
          onStartRecording={() => setShowLectureModal(true)}
        />
      )}

      {showCamera && (
        <CameraModal
          notebookId={notebook.id}
          onClose={() => setShowCamera(false)}
          onUploaded={() => void loadData()}
        />
      )}

      {showLectureModal && (
        <LectureRecorderModal
          onClose={() => setShowLectureModal(false)}
          onFinished={() => {
            void loadData();
            setStudioRefresh((c) => c + 1);
          }}
        />
      )}

      {viewSource && (
        <SourceViewerModal
          sourceId={viewSource.sourceId}
          highlightQuote={viewSource.highlightQuote}
          highlightPage={viewSource.highlightPage}
          highlightTimestampSec={viewSource.highlightTimestampSec}
          onClose={() => setViewSource(null)}
        />
      )}
    </div>
  );
}
