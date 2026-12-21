import { useEffect, useRef, useState } from "react";
import {
  X,
  Camera,
  RotateCcw,
  Upload,
  CheckCircle2,
  SlidersHorizontal,
  ImagePlus,
  Loader2,
  AlertCircle,
  Clock,
} from "lucide-react";
import {
  DEFAULT_CLEANUP_OPTIONS,
  processBoardImage,
  type ImageCleanupOptions,
} from "../../lib/imageCleanup";

interface CapturedPhoto {
  id: string;
  rawBlob: Blob;
  previewUrl: string;
  blob: Blob;
  timestampSec?: number;
  options: ImageCleanupOptions;
  status: "pending" | "uploading" | "uploaded" | "error";
  error?: string;
}

interface Props {
  notebookId: string;
  lectureId?: string | null;
  lectureTimestampSec?: number | null;
  onClose: () => void;
  onUploaded?: (count: number) => void;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}:${String(m % 60).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function CameraModal({
  notebookId,
  lectureId,
  lectureTimestampSec,
  onClose,
  onUploaded,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [options, setOptions] = useState<ImageCleanupOptions>({ ...DEFAULT_CLEANUP_OPTIONS });
  const [processing, setProcessing] = useState(false);
  const [uploadingAll, setUploadingAll] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const activePhoto = photos.find((p) => p.id === activeId) ?? null;

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraReady(false);
  };

  const startCamera = async () => {
    setCameraError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("Live camera API unavailable — use the file/camera button below.");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);
    } catch (err) {
      setCameraError(
        `Could not open camera (${(err as Error).message}). You can still capture or pick photos using the fallback button.`
      );
    }
  };

  useEffect(() => {
    void startCamera();
    return () => stopCamera();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const addRawBlob = async (rawBlob: Blob) => {
    setProcessing(true);
    setGlobalError(null);
    try {
      const cleaned = await processBoardImage(rawBlob, options);
      const id = `photo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const photo: CapturedPhoto = {
        id,
        rawBlob,
        previewUrl: cleaned.dataUrl,
        blob: cleaned.blob,
        timestampSec: lectureTimestampSec ?? undefined,
        options: { ...options },
        status: "pending",
      };
      setPhotos((prev) => [...prev, photo]);
      setActiveId(id);
    } catch (err) {
      setGlobalError((err as Error).message);
    } finally {
      setProcessing(false);
    }
  };

  const captureFromVideo = async () => {
    const v = videoRef.current;
    if (!v || !cameraReady) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth || 1280;
    canvas.height = v.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (blob) await addRawBlob(blob);
  };

  const handleFilePicked = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) {
      await addRawBlob(f);
    }
  };

  const reapplyCleanup = async (photo: CapturedPhoto, nextOpts: ImageCleanupOptions) => {
    setOptions(nextOpts);
    setProcessing(true);
    try {
      const cleaned = await processBoardImage(photo.rawBlob, nextOpts);
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === photo.id
            ? { ...p, previewUrl: cleaned.dataUrl, blob: cleaned.blob, options: { ...nextOpts } }
            : p
        )
      );
    } catch (err) {
      setGlobalError((err as Error).message);
    } finally {
      setProcessing(false);
    }
  };

  const removeActiveAndRetake = () => {
    if (!activeId) return;
    setPhotos((prev) => {
      const rest = prev.filter((p) => p.id !== activeId);
      setActiveId(rest.length > 0 ? rest[rest.length - 1].id : null);
      return rest;
    });
  };

  const uploadSingle = async (photo: CapturedPhoto): Promise<boolean> => {
    setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, status: "uploading", error: undefined } : p)));
    const form = new FormData();
    form.append("file", photo.blob, `board-${Date.now()}.jpg`);
    if (photo.timestampSec != null) {
      form.append("lectureTimestampSec", String(Math.round(photo.timestampSec)));
    }

    const endpoint = lectureId
      ? `/api/v1/lectures/${lectureId}/board-photos`
      : `/api/v1/notebooks/${notebookId}/sources/board-photo`;

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        body: form,
      });
      if (!res.ok) {
        let msg = `Upload failed (${res.status})`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, status: "uploaded" } : p)));
      return true;
    } catch (err) {
      setPhotos((prev) =>
        prev.map((p) => (p.id === photo.id ? { ...p, status: "error", error: (err as Error).message } : p))
      );
      return false;
    }
  };

  const uploadAllPending = async () => {
    const pending = photos.filter((p) => p.status === "pending" || p.status === "error");
    if (pending.length === 0) return;
    setUploadingAll(true);
    let okCount = 0;
    for (const p of pending) {
      const ok = await uploadSingle(p);
      if (ok) okCount += 1;
    }
    setUploadingAll(false);
    if (okCount > 0) onUploaded?.(okCount);
  };

  const pendingCount = photos.filter((p) => p.status === "pending" || p.status === "error").length;

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Capture whiteboard or slide photo"
    >
      <div className="w-full max-w-4xl max-h-[92vh] rounded-3xl bg-[#1b1c20] border border-white/10 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Camera className="w-5 h-5 text-indigo-400" />
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-white">Board & Slide Capture</h2>
              {lectureTimestampSec != null && (
                <div className="inline-flex items-center gap-1 text-[11px] text-indigo-300">
                  <Clock className="w-3 h-3" /> Stamped at {formatClock(lectureTimestampSec)}
                </div>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close camera modal"
            className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-5 gap-4">
          {/* Preview / viewfinder */}
          <div className="lg:col-span-3 space-y-3">
            <div className="relative rounded-2xl bg-[#0d0d10] border border-white/10 overflow-hidden aspect-video flex items-center justify-center">
              {activePhoto ? (
                <img
                  src={activePhoto.previewUrl}
                  alt="Captured board preview"
                  className="w-full h-full object-contain"
                />
              ) : (
                <>
                  <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${cameraReady ? "" : "hidden"}`} />
                  {!cameraReady && (
                    <div className="p-6 text-center space-y-3">
                      <Camera className="w-9 h-9 text-[#6e7180] mx-auto" />
                      <p className="text-xs text-[#989aa6] max-w-sm">
                        {cameraError ?? "Initializing rear camera…"}
                      </p>
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-indigo-500 hover:bg-indigo-400 text-xs font-medium text-white cursor-pointer"
                      >
                        <ImagePlus className="w-4 h-4" /> Take photo / Choose image
                      </button>
                    </div>
                  )}
                </>
              )}
              {processing && (
                <div className="absolute inset-0 bg-black/55 flex items-center justify-center gap-2 text-xs text-white">
                  <Loader2 className="w-4 h-4 animate-spin" /> Cleaning image…
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {activePhoto ? (
                  <>
                    <button
                      onClick={() => setActiveId(null)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-indigo-500 hover:bg-indigo-400 text-xs font-medium text-white cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5" /> Snap another
                    </button>
                    <button
                      onClick={removeActiveAndRetake}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 text-xs text-white cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Retake
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => void captureFromVideo()}
                    disabled={!cameraReady || processing}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Camera className="w-4 h-4" /> Capture photo
                  </button>
                )}

                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#262730] hover:bg-[#31323d] border border-white/10 text-xs text-[#e2e3ec] cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" /> Upload file
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleFilePicked(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>

            {photos.length > 0 && (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {photos.map((p, idx) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setActiveId(p.id);
                      setOptions(p.options);
                    }}
                    className={`relative w-20 h-14 rounded-xl overflow-hidden shrink-0 border transition cursor-pointer ${
                      activeId === p.id ? "border-indigo-400 ring-2 ring-indigo-400/40" : "border-white/10 opacity-80 hover:opacity-100"
                    }`}
                  >
                    <img src={p.previewUrl} alt={`Shot ${idx + 1}`} className="w-full h-full object-cover" />
                    {p.status === "uploaded" && (
                      <div className="absolute inset-0 bg-emerald-950/55 flex items-center justify-center">
                        <CheckCircle2 className="w-5 h-5 text-emerald-300" />
                      </div>
                    )}
                    {p.status === "error" && (
                      <div className="absolute inset-0 bg-red-950/65 flex items-center justify-center">
                        <AlertCircle className="w-5 h-5 text-red-300" />
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Cleanup controls */}
          <div className="lg:col-span-2 rounded-2xl bg-[#131316] border border-white/8 p-4 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <SlidersHorizontal className="w-4 h-4 text-indigo-300" />
                Image cleanup (for better OCR)
              </div>

              <div className="space-y-2.5 text-xs">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-[#d6d7e2]">Auto-crop border trim</span>
                  <input
                    type="checkbox"
                    checked={options.autoCrop}
                    onChange={(e) => {
                      const next = { ...options, autoCrop: e.target.checked };
                      if (activePhoto) void reapplyCleanup(activePhoto, next);
                      else setOptions(next);
                    }}
                    className="accent-indigo-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-[#d6d7e2]">Glare & contrast boost</span>
                  <input
                    type="checkbox"
                    checked={options.glareBoost}
                    onChange={(e) => {
                      const next = { ...options, glareBoost: e.target.checked };
                      if (activePhoto) void reapplyCleanup(activePhoto, next);
                      else setOptions(next);
                    }}
                    className="accent-indigo-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-[#d6d7e2]">Grayscale / ink mode</span>
                  <input
                    type="checkbox"
                    checked={options.grayscale}
                    onChange={(e) => {
                      const next = { ...options, grayscale: e.target.checked };
                      if (activePhoto) void reapplyCleanup(activePhoto, next);
                      else setOptions(next);
                    }}
                    className="accent-indigo-500"
                  />
                </label>

                <div>
                  <div className="flex justify-between text-[11px] text-[#989aa6] mb-1">
                    <span>Contrast</span>
                    <span>{Math.round(options.contrast * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1.8}
                    step={0.05}
                    value={options.contrast}
                    onChange={(e) => {
                      const next = { ...options, contrast: Number(e.target.value) };
                      if (activePhoto) void reapplyCleanup(activePhoto, next);
                      else setOptions(next);
                    }}
                    className="w-full accent-indigo-500"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-[#989aa6] mb-1">
                    <span>Brightness</span>
                    <span>{options.brightness > 0 ? `+${options.brightness}` : options.brightness}</span>
                  </div>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    step={2}
                    value={options.brightness}
                    onChange={(e) => {
                      const next = { ...options, brightness: Number(e.target.value) };
                      if (activePhoto) void reapplyCleanup(activePhoto, next);
                      else setOptions(next);
                    }}
                    className="w-full accent-indigo-500"
                  />
                </div>
              </div>

              <p className="text-[11px] text-[#7f8292] leading-relaxed">
                NoteSync extracts text, LaTeX equations, and diagram descriptions via Gemini Vision. Under zero retention, raw photos are deleted after OCR & Drive export.
              </p>

              {globalError && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-2.5 text-xs text-red-200">
                  {globalError}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <button
                onClick={() => void uploadAllPending()}
                disabled={pendingCount === 0 || uploadingAll}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 py-2.5 text-xs font-semibold text-white cursor-pointer"
              >
                {uploadingAll ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Uploading…
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4" />
                    Upload {pendingCount > 0 ? `${pendingCount} photo${pendingCount === 1 ? "" : "s"}` : "photos"} for OCR
                  </>
                )}
              </button>
              <button
                onClick={onClose}
                className="w-full rounded-xl bg-white/5 hover:bg-white/10 py-2 text-xs text-[#c7c9d6] cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
