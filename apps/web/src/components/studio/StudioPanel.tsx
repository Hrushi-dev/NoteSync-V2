import { useEffect, useState } from "react";
import {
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
  Sparkles,
  PanelRightClose,
  Trash2,
  RefreshCw,
  Pencil,
  Loader2,
  AlertCircle,
  Camera,
  Check,
  X,
} from "lucide-react";
import { INDIAN_LANGUAGES, STUDIO_TILES } from "@notesync/shared";
import { api } from "../../lib/api";
import { StudioCustomizeModal, type StudioGenerateOptions } from "./StudioCustomizeModal";
import {
  BoardSnapshotsModal,
  StudioArtifactViewerModal,
  type StudioArtifactRecord,
} from "./StudioViewers";

interface Props {
  notebookId: string;
  onCollapse: () => void;
  onAskChat: (question: string) => void;
  onOpenCamera?: () => void;
  refreshSignal?: number;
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

type StudioArtifactWithEta = StudioArtifactRecord & {
  estimatedSeconds?: number;
  updatedAt?: string;
  provider?: string | null;
  model?: string | null;
};

function formatProviderBadge(provider?: string | null, model?: string | null): {
  label: string;
  cls: string;
} | null {
  if (!provider && !model) return null;
  const p = (provider ?? "").toLowerCase();
  const isLocal = p === "ollama";
  const prefix = isLocal
    ? "Local"
    : p === "gemini" || p === "server_gemini"
      ? "Gemini"
      : p === "openrouter"
        ? "OpenRouter"
        : p || "AI";
  return {
    label: model ? `${prefix} · ${model}` : prefix,
    cls: isLocal
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/25"
      : p === "openrouter"
        ? "bg-violet-500/15 text-violet-200 border-violet-400/25"
        : "bg-indigo-500/15 text-indigo-200 border-indigo-400/25",
  };
}

const DEFAULT_STUDIO_ETA: Record<string, { label: string; targetSec: number }> = {
  mind_map: { label: "~15–30s", targetSec: 25 },
  quiz: { label: "~15–30s", targetSec: 25 },
  flashcards: { label: "~15–25s", targetSec: 20 },
  report: { label: "~20–45s", targetSec: 35 },
  slides: { label: "~30–60s", targetSec: 45 },
  infographic: { label: "~25–50s", targetSec: 40 },
  site: { label: "~25–45s", targetSec: 35 },
  comic: { label: "~45–90s", targetSec: 70 },
  audio: { label: "~60–120s", targetSec: 90 },
  video: { label: "~2–5 min", targetSec: 180 },
};

function getArtifactEta(a: StudioArtifactWithEta): { label: string; targetSec: number } {
  if (typeof a.estimatedSeconds === "number" && Number.isFinite(a.estimatedSeconds) && a.estimatedSeconds > 0) {
    const secs = Math.round(a.estimatedSeconds);
    const label = secs >= 120 ? `~${Math.round(secs / 60)} min` : `~${secs}s`;
    return { label, targetSec: Math.max(5, secs) };
  }
  return DEFAULT_STUDIO_ETA[a.type] ?? { label: "~20–45s", targetSec: 35 };
}

function formatElapsed(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export function StudioPanel({ notebookId, onCollapse, onAskChat, onOpenCamera, refreshSignal }: Props) {
  const [artifacts, setArtifacts] = useState<StudioArtifactWithEta[]>([]);
  const [customizeTile, setCustomizeTile] = useState<(typeof STUDIO_TILES)[number] | null>(null);
  const [viewingArtifact, setViewingArtifact] = useState<StudioArtifactWithEta | null>(null);
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasBusyArtifacts = artifacts.some((a) => a.status === "queued" || a.status === "generating");

  const loadArtifacts = async () => {
    try {
      const res = await api<{ artifacts: StudioArtifactWithEta[] }>(`/notebooks/${notebookId}/studio`);
      setArtifacts(res.artifacts ?? []);
    } catch {
      // keep UI calm if endpoint hasn't loaded yet
    }
  };

  useEffect(() => {
    void loadArtifacts();
  }, [notebookId, refreshSignal]);

  // Poll gently while any artifact is queued or generating
  useEffect(() => {
    if (!hasBusyArtifacts) return;
    const t = setInterval(() => void loadArtifacts(), 2500);
    return () => clearInterval(t);
  }, [hasBusyArtifacts, notebookId]);

  // Smooth 1s elapsed timer tick while any artifact is running
  useEffect(() => {
    if (!hasBusyArtifacts) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasBusyArtifacts]);

  const handleGenerate = async (type: string, options: StudioGenerateOptions) => {
    setError(null);
    await api(`/notebooks/${notebookId}/studio/${type}/generate`, {
      method: "POST",
      body: JSON.stringify(options),
    });
    await loadArtifacts();
  };

  const openArtifact = async (a: StudioArtifactRecord) => {
    if (a.status !== "ready") return;
    try {
      const res = await api<{ artifact: StudioArtifactRecord }>(`/studio/${a.id}`);
      setViewingArtifact(res.artifact ?? a);
    } catch {
      setViewingArtifact(a);
    }
  };

  const deleteArtifact = async (id: string) => {
    if (!confirm("Delete this Studio artifact?")) return;
    try {
      await api(`/studio/${id}`, { method: "DELETE" });
      setArtifacts((prev) => prev.filter((a) => a.id !== id));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const regenerateArtifact = async (id: string) => {
    try {
      await api(`/studio/${id}/regenerate`, { method: "POST" });
      setViewingArtifact(null);
      await loadArtifacts();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const commitRename = async (id: string) => {
    const trimmed = editTitle.trim();
    setEditingId(null);
    if (!trimmed) return;
    try {
      const res = await api<{ artifact?: StudioArtifactRecord }>(`/studio/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: trimmed }),
      });
      setArtifacts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, title: res.artifact?.title ?? trimmed } : a))
      );
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <aside
      className="w-full lg:w-80 xl:w-96 shrink-0 rounded-2xl bg-[#1b1c20] border border-white/8 flex flex-col min-h-0"
      aria-label="Studio generators and outputs"
    >
      <div className="px-4 py-3 border-b border-white/6 flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-white">Studio</span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setShowSnapshots(true)}
            title="Board snapshots & OCR review"
            aria-label="Board snapshots & OCR review"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-[#c7c9d6] hover:text-white cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            Boards
          </button>
          <button
            onClick={onCollapse}
            title="Collapse studio"
            aria-label="Collapse studio"
            className="p-1 rounded-lg hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <PanelRightClose className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-3 overflow-y-auto flex-1 space-y-4">
        <div className="rounded-xl bg-gradient-to-br from-indigo-500/15 via-violet-500/10 to-transparent border border-indigo-400/20 p-3 text-[11px] text-indigo-100 leading-relaxed">
          <strong className="font-semibold">Audio Overviews in 10 languages:</strong>{" "}
          {INDIAN_LANGUAGES.map((l) => l.label).join(", ")}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {STUDIO_TILES.map((tile) => {
            const Icon = TILE_ICONS[tile.key] ?? Sparkles;
            return (
              <button
                key={tile.key}
                onClick={() => setCustomizeTile(tile)}
                title={tile.description}
                className="rounded-xl bg-[#23242b] hover:bg-[#2c2d36] border border-white/6 hover:border-indigo-400/35 p-3 text-left transition cursor-pointer"
              >
                <div className="flex items-center justify-between mb-1.5">
                  <Icon className="w-4 h-4 text-indigo-300" />
                </div>
                <div className="text-xs font-medium text-white">{tile.label}</div>
              </button>
            );
          })}
        </div>

        {onOpenCamera && (
          <button
            onClick={onOpenCamera}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#23242b] hover:bg-[#2c2d36] border border-dashed border-white/15 py-2 text-xs text-[#d6d7e2] cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5 text-indigo-300" />
            Snap whiteboard / slide
          </button>
        )}

        {error && (
          <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-2.5 text-[11px] text-red-200 flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button onClick={() => setError(null)} className="cursor-pointer">
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-medium text-[#8d90a0]">
              Generated outputs ({artifacts.length})
            </span>
          </div>

          {hasBusyArtifacts && (
            <div className="rounded-xl bg-indigo-500/10 border border-indigo-400/20 px-2.5 py-2 text-[11px] text-indigo-100/90 leading-snug flex items-center gap-2">
              <Loader2 className="w-3 h-3 animate-spin text-indigo-300 shrink-0" />
              <span>Runs in the background — feel free to keep working or come back when done.</span>
            </div>
          )}

          {artifacts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-[#7c7f8f]">
              Click any tile above to generate reports, flashcards, quizzes, mind maps, audio, slides & more.
            </div>
          ) : (
            <div className="space-y-1.5">
              {artifacts.map((a) => {
                const Icon = TILE_ICONS[a.type] ?? Sparkles;
                const busy = a.status === "queued" || a.status === "generating";
                const failed = a.status === "failed";
                const eta = getArtifactEta(a);
                const createdMs = Date.parse(a.createdAt);
                const elapsedSec =
                  busy && Number.isFinite(createdMs)
                    ? Math.max(0, Math.floor((nowMs - createdMs) / 1000))
                    : 0;
                const progressPct = busy
                  ? a.status === "queued"
                    ? Math.min(18, Math.max(5, Math.round((elapsedSec / eta.targetSec) * 100)))
                    : Math.min(95, Math.max(8, Math.round((elapsedSec / eta.targetSec) * 100)))
                  : 0;
                const overEta = busy && elapsedSec > eta.targetSec;
                return (
                  <div
                    key={a.id}
                    className={`group rounded-xl border px-2.5 py-2 flex items-start gap-2.5 transition ${
                      busy
                        ? "bg-[#1a1b24] border-indigo-400/25"
                        : "bg-[#16171b] hover:bg-[#22232b] border-white/6"
                    }`}
                  >
                    <div className="h-7 w-7 rounded-lg bg-indigo-500/15 text-indigo-300 flex items-center justify-center shrink-0 mt-0.5">
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
                    </div>

                    <div className="min-w-0 flex-1">
                      {editingId === a.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            autoFocus
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void commitRename(a.id);
                              if (e.key === "Escape") setEditingId(null);
                            }}
                            className="w-full rounded bg-[#131316] border border-indigo-400/50 px-1.5 py-0.5 text-xs text-white focus:outline-none"
                          />
                          <button onClick={() => void commitRename(a.id)} className="text-emerald-300 cursor-pointer" aria-label="Save name">
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void openArtifact(a)}
                          disabled={a.status !== "ready"}
                          className="w-full text-left disabled:cursor-default cursor-pointer"
                        >
                          <div className="text-xs font-medium text-white truncate">{a.title}</div>
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[#8d90a0] mt-0.5">
                            <span className="uppercase">{a.type.replace("_", " ")}</span>
                            <span>•</span>
                            <span
                              className={`tabular-nums ${
                                a.status === "ready"
                                  ? "text-emerald-400"
                                  : failed
                                    ? "text-red-400"
                                    : "text-amber-300"
                              }`}
                            >
                              {busy
                                ? `${a.status} · ${eta.label} (${formatElapsed(elapsedSec)} elapsed)`
                                : a.status}
                            </span>
                            {(() => {
                              const badge = formatProviderBadge(a.provider, a.model);
                              if (!badge) return null;
                              return (
                                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-medium ${badge.cls}`}>
                                  {badge.label}
                                </span>
                              );
                            })()}
                          </div>
                          {busy && (
                            <div className="mt-1.5 space-y-1">
                              <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-400 transition-all duration-700 ease-out"
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                              {overEta && (
                                <div className="text-[10px] text-amber-200/80">
                                  Taking a bit longer than usual · still running
                                </div>
                              )}
                            </div>
                          )}
                          {failed && a.error && (
                            <div className="text-[10px] text-red-300 mt-0.5 truncate">{a.error}</div>
                          )}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
                      <button
                        onClick={() => {
                          setEditingId(a.id);
                          setEditTitle(a.title);
                        }}
                        title="Rename"
                        aria-label={`Rename ${a.title}`}
                        className="p-1 rounded hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => void regenerateArtifact(a.id)}
                        title="Regenerate"
                        aria-label={`Regenerate ${a.title}`}
                        className="p-1 rounded hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => void deleteArtifact(a.id)}
                        title="Delete"
                        aria-label={`Delete ${a.title}`}
                        className="p-1 rounded hover:bg-red-500/15 text-[#989aa6] hover:text-red-300 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {customizeTile && (
        <StudioCustomizeModal
          type={customizeTile.key}
          label={customizeTile.label}
          description={customizeTile.description}
          onClose={() => setCustomizeTile(null)}
          onGenerate={(opts) => handleGenerate(customizeTile.key, opts)}
        />
      )}

      {viewingArtifact && (
        <StudioArtifactViewerModal
          artifact={viewingArtifact}
          onClose={() => setViewingArtifact(null)}
          onRegenerate={(id) => void regenerateArtifact(id)}
          onAskChat={onAskChat}
        />
      )}

      {showSnapshots && (
        <BoardSnapshotsModal
          notebookId={notebookId}
          onClose={() => setShowSnapshots(false)}
          onUpdated={() => void loadArtifacts()}
        />
      )}
    </aside>
  );
}
