import { useEffect, useState } from "react";
import {
  HardDrive,
  ExternalLink,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Link2,
  Unlink,
} from "lucide-react";
import { api } from "../../lib/api";

interface DriveExportFileStatus {
  id: string;
  fileName: string;
  relativePath?: string;
  status: string;
  error?: string | null;
  bytesUploaded?: number;
  totalBytes?: number;
}

interface DriveExportState {
  connected: boolean;
  googleEmail?: string | null;
  uploadMode: "auto" | "manual";
  export?: {
    id: string;
    status: string;
    folderName: string;
    folderUrl?: string | null;
    completedAt?: string | null;
    files: DriveExportFileStatus[];
  } | null;
}

interface Props {
  notebookId: string;
  driveFolderUrl?: string | null;
  onExported?: () => void;
}

export function DriveConnectionCard() {
  const [connected, setConnected] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    try {
      const s = await api<{ settings?: { driveUploadMode?: "auto" | "manual"; driveConnected?: boolean; driveEmail?: string | null } }>("/settings");
      if (s.settings?.driveUploadMode) setMode(s.settings.driveUploadMode);
      if (typeof s.settings?.driveConnected === "boolean") setConnected(s.settings.driveConnected);
      if (s.settings?.driveEmail) setEmail(s.settings.driveEmail);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const connectDrive = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ url?: string; authUrl?: string; connected?: boolean }>("/auth/drive/start");
      const target = res.url ?? res.authUrl;
      if (target) {
        window.open(target, "_blank", "noopener,noreferrer");
        setMsg("Complete Google Drive authorization (drive.file scope only) in the opened tab.");
      } else if (res.connected) {
        setConnected(true);
        setMsg("Drive connected (mock dev adapter).");
      }
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disconnectDrive = async () => {
    if (!confirm("Disconnect Google Drive? NoteSync will revoke its narrow drive.file token.")) return;
    setBusy(true);
    setMsg(null);
    try {
      await api("/auth/drive/disconnect", { method: "POST" });
      setConnected(false);
      setEmail(null);
      setMsg("Disconnected.");
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleMode = async (next: "auto" | "manual") => {
    setMode(next);
    try {
      await api("/settings", { method: "PATCH", body: JSON.stringify({ driveUploadMode: next }) });
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  return (
    <div className="rounded-2xl bg-[#131316] border border-white/8 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-indigo-300" />
            <h3 className="text-sm font-semibold text-white">Google Drive Export</h3>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full ${
                connected ? "bg-emerald-500/15 text-emerald-300" : "bg-white/8 text-[#989aa6]"
              }`}
            >
              {connected ? `Connected${email ? ` (${email})` : ""}` : "Not connected"}
            </span>
          </div>
          <p className="text-xs text-[#989aa6] mt-1">
            Requests only the narrow <code className="text-indigo-200">drive.file</code> scope — NoteSync can only access files it creates.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {connected ? (
            <button
              onClick={() => void disconnectDrive()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-200 text-xs font-medium cursor-pointer"
            >
              <Unlink className="w-3.5 h-3.5" /> Disconnect
            </button>
          ) : (
            <button
              onClick={() => void connectDrive()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-medium cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" /> Connect Google Drive
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 text-xs pt-2 border-t border-white/6">
        <span className="text-[#c7c9d6]">Upload mode</span>
        <div className="inline-flex rounded-lg bg-[#1b1c20] border border-white/8 p-0.5">
          {(["auto", "manual"] as const).map((m) => (
            <button
              key={m}
              onClick={() => void toggleMode(m)}
              className={`px-3 py-1 rounded-md capitalize transition cursor-pointer ${
                mode === m ? "bg-indigo-500/25 text-indigo-100 font-medium" : "text-[#989aa6] hover:text-white"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {msg && <div className="text-xs text-indigo-200">{msg}</div>}
    </div>
  );
}

export function DriveExportBar({ notebookId, driveFolderUrl, onExported }: Props) {
  const [state, setState] = useState<DriveExportState | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const res = await api<DriveExportState & { driveExport?: DriveExportState["export"] }>(
        `/notebooks/${notebookId}/drive-export`
      );
      setState({
        connected: Boolean(res.connected),
        googleEmail: res.googleEmail ?? null,
        uploadMode: res.uploadMode ?? "auto",
        export: res.export ?? res.driveExport ?? null,
      });
    } catch {
      // ignore if uninitialized
    }
  };

  useEffect(() => {
    void loadStatus();
  }, [notebookId]);

  const startExport = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/notebooks/${notebookId}/drive-export`, { method: "POST" });
      await loadStatus();
      setExpanded(true);
      onExported?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const retryFailed = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/notebooks/${notebookId}/drive-export/retry`, { method: "POST" });
      await loadStatus();
      onExported?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const connectDrive = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ url?: string; authUrl?: string; connected?: boolean }>("/auth/drive/start");
      const target = res.url ?? res.authUrl;
      if (target) window.open(target, "_blank", "noopener,noreferrer");
      await loadStatus();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disconnectDrive = async () => {
    setBusy(true);
    try {
      await api("/auth/drive/disconnect", { method: "POST" });
      await loadStatus();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleMode = async () => {
    const next = state?.uploadMode === "auto" ? "manual" : "auto";
    setState((s) => (s ? { ...s, uploadMode: next } : s));
    try {
      await api("/settings", { method: "PATCH", body: JSON.stringify({ driveUploadMode: next }) });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const files = state?.export?.files ?? [];
  const failedCount = files.filter((f) => f.status === "failed").length;
  const uploadedCount = files.filter((f) => f.status === "uploaded" || f.status === "completed").length;
  const folderUrl = state?.export?.folderUrl ?? driveFolderUrl ?? null;

  return (
    <div className="rounded-xl bg-[#16171c] border border-white/8 p-2.5 text-xs space-y-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
        >
          <HardDrive className="w-4 h-4 text-indigo-300 shrink-0" />
          <div className="min-w-0">
            <div className="font-medium text-white truncate">Google Drive</div>
            <div className="text-[10px] text-[#8d90a0] truncate">
              {state?.connected
                ? files.length > 0
                  ? `${uploadedCount}/${files.length} uploaded${failedCount > 0 ? ` • ${failedCount} failed` : ""}`
                  : `Connected • ${state.uploadMode}`
                : "Not connected (ZIP fallback ready)"}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {folderUrl && (
            <a
              href={folderUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="Open in Google Drive"
              aria-label="Open in Google Drive"
              className="p-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          <a
            href={`/api/v1/notebooks/${notebookId}/export-zip`}
            download
            title="Download notebook ZIP fallback"
            aria-label="Download notebook ZIP"
            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[#c7c9d6] hover:text-white"
          >
            <Download className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {expanded && (
        <div className="pt-2 border-t border-white/6 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {state?.connected ? (
              <>
                <button
                  onClick={() => void startExport()}
                  disabled={busy}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white font-medium cursor-pointer"
                >
                  {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <HardDrive className="w-3 h-3" />}
                  Export now
                </button>
                <button
                  onClick={() => void toggleMode()}
                  className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[#c7c9d6] cursor-pointer"
                >
                  Mode: {state.uploadMode}
                </button>
                <button
                  onClick={() => void disconnectDrive()}
                  className="px-2 py-1 rounded-lg hover:bg-red-500/15 text-red-300 cursor-pointer"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button
                onClick={() => void connectDrive()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white font-medium cursor-pointer"
              >
                <Link2 className="w-3 h-3" /> Connect Drive (drive.file)
              </button>
            )}
          </div>

          {failedCount > 0 && (
            <button
              onClick={() => void retryFailed()}
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/30 text-amber-200 font-medium cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
              Retry {failedCount} failed upload{failedCount === 1 ? "" : "s"}
            </button>
          )}

          {files.length > 0 && (
            <div className="max-h-36 overflow-y-auto space-y-1">
              {files.map((f) => (
                <div
                  key={f.id}
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#131316] text-[11px]"
                >
                  <span className="truncate text-[#d6d7e2]">{f.fileName}</span>
                  <span className="inline-flex items-center gap-1 shrink-0">
                    {f.status === "uploaded" || f.status === "completed" ? (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    ) : f.status === "failed" ? (
                      <AlertCircle className="w-3 h-3 text-red-400" />
                    ) : (
                      <Loader2 className="w-3 h-3 animate-spin text-amber-300" />
                    )}
                    <span
                      className={
                        f.status === "failed"
                          ? "text-red-300"
                          : f.status === "uploaded" || f.status === "completed"
                            ? "text-emerald-300"
                            : "text-[#989aa6]"
                      }
                    >
                      {f.status}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}

          {error && <div className="text-[11px] text-red-300">{error}</div>}
        </div>
      )}
    </div>
  );
}
