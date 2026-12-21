import { useEffect, useRef, useState } from "react";
import {
  X,
  Mic,
  Pause,
  Play,
  Camera,
  Square,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  FileText,
  WifiOff,
  ShieldCheck,
} from "lucide-react";
import { api } from "../../lib/api";
import {
  chooseSupportedAudioMimeType,
  clearLectureOfflineData,
  flushPendingChunks,
  formatLiveTranscriptSegments,
  formatTranscriptTimestamp,
  getPendingChunks,
  listUnfinishedLectures,
  saveAudioChunk,
  saveLectureMeta,
  saveLiveTranscriptSegments,
  type LiveTranscriptSegment,
  type StoredLectureMeta,
} from "../../lib/offlineRecorder";
import { CameraModal } from "../camera/CameraModal";

interface Props {
  onClose: () => void;
  onFinished?: (result: { lectureId: string; notebookId: string }) => void;
}

const CHUNK_DURATION_MS = 30_000; // 30s chunks saved straight to IndexedDB

const AUTO_PACKAGE_OPTIONS = [
  { key: "report", label: "Report / Briefing", defaultOn: true },
  { key: "study_guide", label: "Study guide", defaultOn: true },
  { key: "flashcards", label: "Flashcards", defaultOn: true },
  { key: "quiz", label: "Quiz", defaultOn: true },
  { key: "mind_map", label: "Mind Map", defaultOn: true },
  { key: "slides", label: "Slide deck", defaultOn: true },
  { key: "audio", label: "Audio Overview", defaultOn: true },
  { key: "infographic", label: "Infographic (optional)", defaultOn: false },
  { key: "site", label: "Summary Site (optional)", defaultOn: false },
  { key: "comic", label: "Comic (optional)", defaultOn: false },
];

type Stage = "setup" | "recording" | "finish" | "processing" | "done";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const SPEECH_UNAVAILABLE_MSG =
  "Instant preview unavailable in this browser — 30s server transcription is still running";

function formatTimer(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function LectureRecorderModal({ onClose, onFinished }: Props) {
  const [stage, setStage] = useState<Stage>("setup");
  const [title, setTitle] = useState("Lecture");
  const [consentChecked, setConsentChecked] = useState(false);
  const [lectureId, setLectureId] = useState<string | null>(null);
  const [notebookId, setNotebookId] = useState<string | null>(null);
  const [recoverable, setRecoverable] = useState<StoredLectureMeta[]>([]);

  // Audio / recording state
  const [elapsedSec, setElapsedSec] = useState(0);
  const [paused, setPaused] = useState(false);
  const [micLevel, setMicLevel] = useState(0); // 0..100
  const [silenceSec, setSilenceSec] = useState(0);
  const [wakeLockWarn, setWakeLockWarn] = useState<string | null>(null);
  const [offlinePendingCount, setOfflinePendingCount] = useState(0);
  const [uploadedCount, setUploadedCount] = useState(0);
  const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);
  const [showLiveTranscript, setShowLiveTranscript] = useState(true);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [liveSegments, setLiveSegments] = useState<LiveTranscriptSegment[]>([]);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [speechActive, setSpeechActive] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [boardPhotoCount, setBoardPhotoCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Finish dialog
  const [selectedPackages, setSelectedPackages] = useState<string[]>(
    AUTO_PACKAGE_OPTIONS.filter((p) => p.defaultOn).map((p) => p.key)
  );
  const [processSteps, setProcessSteps] = useState<Array<{ label: string; status: "pending" | "active" | "done" | "error" }>>([]);

  // Refs
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const chunkTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const clockTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const seqRef = useRef(0);
  const elapsedRef = useRef(0);
  const pausedRef = useRef(false);
  const mimeRef = useRef("audio/webm");
  const lectureIdRef = useRef<string | null>(null);
  const chunkStartOffsetRef = useRef(0);
  const stageRef = useRef<Stage>("setup");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shouldListenRef = useRef(false);
  const speechConsecutiveErrorsRef = useRef(0);
  const liveSegmentsRef = useRef<LiveTranscriptSegment[]>([]);
  const interimTranscriptRef = useRef("");
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    elapsedRef.current = elapsedSec;
  }, [elapsedSec]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    lectureIdRef.current = lectureId;
  }, [lectureId]);
  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);
  useEffect(() => {
    liveSegmentsRef.current = liveSegments;
  }, [liveSegments]);
  useEffect(() => {
    interimTranscriptRef.current = interimTranscript;
  }, [interimTranscript]);
  useEffect(() => {
    if (showLiveTranscript && transcriptBoxRef.current) {
      transcriptBoxRef.current.scrollTop = transcriptBoxRef.current.scrollHeight;
    }
  }, [showLiveTranscript, liveSegments, interimTranscript, liveTranscript]);

  useEffect(() => {
    void listUnfinishedLectures().then(setRecoverable);
    const onOnline = () => {
      setIsOnline(true);
      if (lectureIdRef.current) void retryOfflineQueue(lectureIdRef.current);
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      cleanupMedia();
    };
  }, []);

  // Start mic level meter preview on setup screen
  useEffect(() => {
    if (stage === "setup") {
      void startMicPreview();
    }
  }, [stage]);

  // Poll live transcript when toggled on during recording
  useEffect(() => {
    if (!showLiveTranscript || !lectureId || stage !== "recording") return;
    const load = () => {
      api<{ transcript?: string; text?: string }>(`/lectures/${lectureId}/transcript`)
        .then((res) => setLiveTranscript(res.transcript ?? res.text ?? ""))
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 6000);
    return () => clearInterval(t);
  }, [showLiveTranscript, lectureId, stage]);

  const stopSpeechRecognition = (flushInterim = false) => {
    shouldListenRef.current = false;
    if (speechRestartTimerRef.current) {
      clearTimeout(speechRestartTimerRef.current);
      speechRestartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    setSpeechActive(false);

    if (flushInterim) {
      const pending = interimTranscriptRef.current.trim();
      const last = liveSegmentsRef.current[liveSegmentsRef.current.length - 1];
      if (pending && (!last || last.text.trim() !== pending)) {
        const seg: LiveTranscriptSegment = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestampSec: elapsedRef.current,
          text: pending,
          createdAt: Date.now(),
        };
        const next = [...liveSegmentsRef.current, seg];
        liveSegmentsRef.current = next;
        setLiveSegments(next);
        if (lectureIdRef.current) {
          void saveLiveTranscriptSegments(lectureIdRef.current, next, elapsedRef.current);
        }
      }
    }
    interimTranscriptRef.current = "";
    setInterimTranscript("");
  };

  const startSpeechRecognition = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSpeechNotice(SPEECH_UNAVAILABLE_MSG);
      setSpeechActive(false);
      return;
    }

    stopSpeechRecognition(false);
    shouldListenRef.current = true;
    speechConsecutiveErrorsRef.current = 0;
    setSpeechNotice(null);

    const launch = () => {
      if (!shouldListenRef.current || stageRef.current !== "recording" || pausedRef.current) return;
      try {
        const rec = new Ctor();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";

        rec.onresult = (event) => {
          speechConsecutiveErrorsRef.current = 0;
          setSpeechNotice(null);
          let interim = "";
          const newlyFinal: LiveTranscriptSegment[] = [];

          for (let i = event.resultIndex; i < event.results.length; i++) {
            const result = event.results[i];
            const piece = result?.[0]?.transcript ?? "";
            if (!piece) continue;
            if (result.isFinal) {
              const trimmed = piece.trim();
              if (trimmed) {
                newlyFinal.push({
                  id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
                  timestampSec: elapsedRef.current,
                  text: trimmed,
                  createdAt: Date.now(),
                });
              }
            } else {
              interim += piece;
            }
          }

          if (newlyFinal.length > 0) {
            const next = [...liveSegmentsRef.current, ...newlyFinal];
            liveSegmentsRef.current = next;
            setLiveSegments(next);
            if (lectureIdRef.current) {
              void saveLiveTranscriptSegments(lectureIdRef.current, next, elapsedRef.current);
            }
          }
          const trimmedInterim = interim.trim();
          interimTranscriptRef.current = trimmedInterim;
          setInterimTranscript(trimmedInterim);
        };

        rec.onerror = (event) => {
          const code = event?.error ?? "";
          if (code === "not-allowed" || code === "service-not-allowed") {
            setSpeechNotice(SPEECH_UNAVAILABLE_MSG);
            shouldListenRef.current = false;
            setSpeechActive(false);
            return;
          }
          if (code === "no-speech" || code === "aborted") {
            return;
          }
          speechConsecutiveErrorsRef.current += 1;
          if (speechConsecutiveErrorsRef.current >= 3) {
            setSpeechNotice(SPEECH_UNAVAILABLE_MSG);
            shouldListenRef.current = false;
            setSpeechActive(false);
          }
        };

        rec.onend = () => {
          interimTranscriptRef.current = "";
          setInterimTranscript("");
          if (recognitionRef.current === rec) {
            recognitionRef.current = null;
          }
          if (shouldListenRef.current && stageRef.current === "recording" && !pausedRef.current) {
            setSpeechActive(false);
            speechRestartTimerRef.current = setTimeout(() => {
              launch();
            }, 250);
          } else {
            setSpeechActive(false);
          }
        };

        recognitionRef.current = rec;
        rec.start();
        setSpeechActive(true);
      } catch {
        setSpeechNotice(SPEECH_UNAVAILABLE_MSG);
        shouldListenRef.current = false;
        setSpeechActive(false);
      }
    };

    launch();
  };

  const cleanupMedia = () => {
    stopSpeechRecognition(false);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (chunkTimerRef.current) clearInterval(chunkTimerRef.current);
    chunkTimerRef.current = null;
    if (clockTimerRef.current) clearInterval(clockTimerRef.current);
    clockTimerRef.current = null;
    try {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
    } catch {
      // ignore
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    void wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
  };

  const attachLevelMeter = (stream: MediaStream) => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        const pct = Math.min(100, Math.round(rms * 320));
        setMicLevel(pct);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // ignore meter error
    }
  };

  const startMicPreview = async () => {
    if (streamRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      attachLevelMeter(stream);
    } catch (err) {
      setError(`Microphone access needed: ${(err as Error).message}`);
    }
  };

  const requestWakeLock = async () => {
    setWakeLockWarn(null);
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } };
    if (!nav.wakeLock) {
      setWakeLockWarn("Screen Wake Lock isn't supported here — keep your screen awake during long lectures.");
      return;
    }
    try {
      wakeLockRef.current = await nav.wakeLock.request("screen");
    } catch {
      setWakeLockWarn("Screen Wake Lock was blocked — keep your device unlocked while recording.");
    }
  };

  const retryOfflineQueue = async (id: string) => {
    const res = await flushPendingChunks(id, (info) => {
      setOfflinePendingCount(info.remaining);
      if (info.uploaded > 0) setUploadedCount((c) => c + 1);
    });
    setOfflinePendingCount(res.remaining);
  };

  const startChunkRecorder = (id: string, stream: MediaStream) => {
    const mimeType = chooseSupportedAudioMimeType();
    mimeRef.current = mimeType;
    const rec = new MediaRecorder(stream, { mimeType });
    const parts: BlobPart[] = [];

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) parts.push(ev.data);
    };

    rec.onstop = async () => {
      if (parts.length === 0) return;
      const blob = new Blob(parts, { type: mimeType });
      const sequence = seqRef.current;
      seqRef.current += 1;
      const startOffset = chunkStartOffsetRef.current;
      const dur = Math.max(1, elapsedRef.current - startOffset);
      chunkStartOffsetRef.current = Math.max(0, elapsedRef.current - 2);

      await saveAudioChunk({
        lectureId: id,
        sequence,
        startOffsetSec: startOffset,
        durationSec: dur,
        overlapSec: sequence === 0 ? 0 : 2,
        mimeType,
        blob,
        uploaded: false,
        retries: 0,
      });

      const pending = await getPendingChunks(id);
      setOfflinePendingCount(pending.length);
      if (navigator.onLine) {
        const res = await flushPendingChunks(id);
        setOfflinePendingCount(res.remaining);
        setUploadedCount((c) => c + res.uploaded);
      }
    };

    rec.start();
    recorderRef.current = rec;
  };

  const rotateChunk = () => {
    const id = lectureIdRef.current;
    const stream = streamRef.current;
    if (!id || !stream || pausedRef.current) return;
    if (recorderRef.current && recorderRef.current.state === "recording") {
      recorderRef.current.stop();
    }
    startChunkRecorder(id, stream);
  };

  const beginRecording = async (resumeMeta?: StoredLectureMeta) => {
    setError(null);
    if (!resumeMeta && !consentChecked) {
      setError("Please confirm everyone present knows this lecture is being recorded.");
      return;
    }

    try {
      let id = resumeMeta?.lectureId ?? null;
      let nbId = resumeMeta?.notebookId ?? null;
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

      if (!id) {
        const res = await api<{ lecture?: { id: string; notebookId: string }; id?: string; notebookId?: string }>(
          "/lectures",
          {
            method: "POST",
            body: JSON.stringify({
              title: title.trim() || "Lecture",
              consentConfirmed: true,
              timezone: tz,
            }),
          }
        );
        id = res.lecture?.id ?? res.id ?? null;
        nbId = res.lecture?.notebookId ?? res.notebookId ?? null;
      }
      if (!id || !nbId) throw new Error("Server did not return a lecture session ID");

      const restoredSegments = resumeMeta?.liveTranscriptSegments ?? [];
      liveSegmentsRef.current = restoredSegments;
      setLiveSegments(restoredSegments);
      setLiveTranscript("");
      setInterimTranscript("");
      interimTranscriptRef.current = "";
      setSpeechNotice(null);
      setPaused(false);
      pausedRef.current = false;

      setLectureId(id);
      setNotebookId(nbId);
      lectureIdRef.current = id;
      setElapsedSec(resumeMeta?.elapsedSec ?? 0);
      elapsedRef.current = resumeMeta?.elapsedSec ?? 0;
      chunkStartOffsetRef.current = resumeMeta?.elapsedSec ?? 0;

      if (!streamRef.current) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        attachLevelMeter(stream);
      }

      await saveLectureMeta({
        lectureId: id,
        notebookId: nbId,
        title: resumeMeta?.title ?? (title.trim() || "Lecture"),
        timezone: tz,
        startedAt: resumeMeta?.startedAt ?? Date.now(),
        elapsedSec: resumeMeta?.elapsedSec ?? 0,
        consentConfirmed: true,
        status: "recording",
        liveTranscriptSegments: restoredSegments,
        updatedAt: Date.now(),
      });

      await requestWakeLock();
      startChunkRecorder(id, streamRef.current);

      chunkTimerRef.current = setInterval(() => rotateChunk(), CHUNK_DURATION_MS);
      clockTimerRef.current = setInterval(() => {
        if (!pausedRef.current) {
          setElapsedSec((prev) => prev + 1);
          setSilenceSec((s) => (micLevelRef.current < 4 ? s + 1 : 0));
        }
      }, 1000);

      stageRef.current = "recording";
      setStage("recording");
      startSpeechRecognition();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const micLevelRef = useRef(0);
  useEffect(() => {
    micLevelRef.current = micLevel;
  }, [micLevel]);

  const togglePause = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (paused) {
      if (rec.state === "paused") rec.resume();
      pausedRef.current = false;
      setPaused(false);
      startSpeechRecognition();
    } else {
      if (rec.state === "recording") rec.pause();
      pausedRef.current = true;
      setPaused(true);
      stopSpeechRecognition(true);
    }
  };

  const stopAndReviewFinish = () => {
    stopSpeechRecognition(true);
    if (chunkTimerRef.current) clearInterval(chunkTimerRef.current);
    if (clockTimerRef.current) clearInterval(clockTimerRef.current);
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    stageRef.current = "finish";
    setStage("finish");
  };

  const finalizeLecture = async () => {
    if (!lectureId || !notebookId) return;
    setStage("processing");
    setError(null);
    setProcessSteps([
      { label: "Uploading buffered offline audio chunks", status: "active" },
      { label: "Stitching transcripts & deleting raw audio", status: "pending" },
      { label: "Extracting key terms, timeline & action items", status: "pending" },
      { label: "Queuing selected Studio packages", status: "pending" },
    ]);

    try {
      await flushPendingChunks(lectureId);
      setProcessSteps((s) => s.map((st, i) => (i === 0 ? { ...st, status: "done" } : i === 1 ? { ...st, status: "active" } : st)));

      await api(`/lectures/${lectureId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: title.trim() || "Lecture", autoPackages: selectedPackages }),
      }).catch(() => {});

      setProcessSteps((s) => s.map((st, i) => (i <= 1 ? { ...st, status: "done" } : i === 2 ? { ...st, status: "active" } : st)));

      const liveTranscriptText = formatLiveTranscriptSegments(liveSegmentsRef.current);
      await api(`/lectures/${lectureId}/finish`, {
        method: "POST",
        body: JSON.stringify({
          title: title.trim() || "Lecture",
          autoPackages: selectedPackages,
          ...(liveTranscriptText ? { liveTranscript: liveTranscriptText } : {}),
        }),
      });

      setProcessSteps((s) => s.map((st) => ({ ...st, status: "done" })));
      await clearLectureOfflineData(lectureId);
      cleanupMedia();
      setStage("done");
      onFinished?.({ lectureId, notebookId });
    } catch (err) {
      setError((err as Error).message);
      setProcessSteps((s) => s.map((st) => (st.status === "active" ? { ...st, status: "error" } : st)));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Lecture Mode recorder"
    >
      <div className="w-full max-w-2xl max-h-[92vh] rounded-3xl bg-[#1b1c20] border border-white/10 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className={`h-8 w-8 rounded-xl flex items-center justify-center ${stage === "recording" && !paused ? "bg-rose-500/25 text-rose-300 animate-pulse" : "bg-rose-500/15 text-rose-300"}`}>
              <Mic className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Lecture Mode</h2>
              <p className="text-[11px] text-[#989aa6]">30s IndexedDB chunks • Zero audio retention after STT</p>
            </div>
          </div>
          <button
            onClick={() => {
              if (stage === "recording" && !confirm("Stop recording and close? Unfinished chunks remain saved locally for recovery.")) return;
              cleanupMedia();
              onClose();
            }}
            aria-label="Close lecture recorder"
            className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {/* Recovery banner */}
          {stage === "setup" && recoverable.length > 0 && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-400/35 p-4 text-xs text-amber-100 space-y-2">
              <div className="font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-300" />
                Unfinished recording found
              </div>
              <p>Resume or recover &ldquo;{recoverable[0].title}&rdquo; ({formatTimer(recoverable[0].elapsedSec)}).</p>
              <div className="flex gap-2 pt-1">
                <button
                  onClick={() => void beginRecording(recoverable[0])}
                  className="px-3 py-1.5 rounded-lg bg-amber-400 text-[#131316] font-semibold cursor-pointer"
                >
                  Resume / Recover
                </button>
                <button
                  onClick={async () => {
                    await clearLectureOfflineData(recoverable[0].lectureId);
                    setRecoverable((r) => r.slice(1));
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white/10 text-white cursor-pointer"
                >
                  Discard
                </button>
              </div>
            </div>
          )}

          {stage === "setup" && (
            <div className="space-y-4">
              <div>
                <label htmlFor="lecture-title" className="block text-xs font-medium text-[#989aa6] mb-1.5">
                  Lecture title
                </label>
                <input
                  id="lecture-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Operating Systems — Virtual Memory"
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-rose-400"
                />
              </div>

              {/* Mic check meter */}
              <div className="rounded-2xl bg-[#131316] border border-white/8 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-white">Microphone check</span>
                  <span className={micLevel < 5 ? "text-amber-300" : "text-emerald-300"}>
                    {micLevel < 5 ? "Low / silent — speak to test" : "Good signal"}
                  </span>
                </div>
                <div className="h-3 rounded-full bg-white/8 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-75 ${micLevel > 65 ? "bg-rose-400" : micLevel > 12 ? "bg-emerald-400" : "bg-amber-400"}`}
                    style={{ width: `${Math.max(2, micLevel)}%` }}
                  />
                </div>
              </div>

              {/* Mandatory consent */}
              <label className="flex items-start gap-3 rounded-2xl bg-rose-500/8 border border-rose-400/25 p-4 text-xs text-rose-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-rose-500 shrink-0"
                />
                <span>
                  <strong className="text-white block mb-0.5">Recording consent required</strong>
                  Make sure everyone present knows this lecture is being recorded. Raw audio chunks are deleted immediately after transcription completes.
                </span>
              </label>

              <button
                onClick={() => void beginRecording()}
                disabled={!consentChecked}
                className="w-full py-3.5 rounded-2xl bg-rose-500 hover:bg-rose-400 disabled:opacity-35 text-white text-sm font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <Mic className="w-5 h-5" />
                Start Recording Lecture
              </button>
            </div>
          )}

          {stage === "recording" && (
            <div className="space-y-5">
              {wakeLockWarn && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 px-3.5 py-2 text-xs text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {wakeLockWarn}
                </div>
              )}

              {silenceSec >= 60 && (
                <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 px-3.5 py-2 text-xs text-amber-100 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  No audio detected for {silenceSec}s — check your microphone or unmute.
                </div>
              )}

              {!isOnline && (
                <div className="rounded-xl bg-orange-500/15 border border-orange-400/35 px-3.5 py-2 text-xs text-orange-100 flex items-center gap-2">
                  <WifiOff className="w-4 h-4 shrink-0" />
                  Offline — chunks are safely buffered in IndexedDB and will auto-upload when reconnected.
                </div>
              )}

              <div className="text-center space-y-2 py-2">
                <div className="text-5xl sm:text-6xl font-mono font-semibold tracking-tight text-white">
                  {formatTimer(elapsedSec)}
                </div>
                <div className="flex items-center justify-center gap-3 text-xs text-[#989aa6]">
                  <span className={paused ? "text-amber-300" : "text-rose-300 font-medium"}>
                    {paused ? "Paused" : "● Recording"}
                  </span>
                  <span>•</span>
                  <span>{uploadedCount} chunk{uploadedCount === 1 ? "" : "s"} uploaded</span>
                  {offlinePendingCount > 0 && (
                    <>
                      <span>•</span>
                      <button
                        onClick={() => lectureId && void retryOfflineQueue(lectureId)}
                        className="inline-flex items-center gap-1 text-amber-300 underline cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        {offlinePendingCount} buffered
                      </button>
                    </>
                  )}
                  {boardPhotoCount > 0 && (
                    <>
                      <span>•</span>
                      <span className="text-indigo-300">{boardPhotoCount} board photo{boardPhotoCount === 1 ? "" : "s"}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="h-3 rounded-full bg-white/8 overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${paused ? "bg-amber-400/60" : "bg-rose-400"}`}
                  style={{ width: `${paused ? 0 : Math.max(2, micLevel)}%` }}
                />
              </div>

              {/* Big touch-friendly controls */}
              <div className="grid grid-cols-3 gap-3">
                <button
                  onClick={togglePause}
                  className="py-4 rounded-2xl bg-[#262730] hover:bg-[#31323d] border border-white/10 flex flex-col items-center gap-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  {paused ? <Play className="w-6 h-6 text-emerald-300" /> : <Pause className="w-6 h-6 text-amber-300" />}
                  {paused ? "Resume" : "Pause"}
                </button>

                <button
                  onClick={() => setShowCamera(true)}
                  className="py-4 rounded-2xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/35 flex flex-col items-center gap-1.5 text-xs font-medium text-indigo-100 cursor-pointer"
                >
                  <Camera className="w-6 h-6 text-indigo-300" />
                  Snap board
                </button>

                <button
                  onClick={stopAndReviewFinish}
                  className="py-4 rounded-2xl bg-rose-500 hover:bg-rose-400 flex flex-col items-center gap-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <Square className="w-6 h-6 fill-current" />
                  Finish
                </button>
              </div>

              <button
                onClick={() => setShowLiveTranscript((v) => !v)}
                className="w-full py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-[#c7c9d6] flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                {showLiveTranscript ? "Hide live transcript" : "Show live transcript"}
              </button>

              {showLiveTranscript && (
                <div className="space-y-2">
                  <div
                    ref={transcriptBoxRef}
                    className="rounded-2xl bg-[#131316] border border-white/8 p-4 max-h-48 overflow-y-auto text-xs text-[#dcdde7] leading-relaxed space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 pb-1.5 mb-1 border-b border-white/6 text-[10px] text-[#8d90a0]">
                      <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wide">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            paused
                              ? "bg-amber-400"
                              : speechActive
                                ? "bg-emerald-400 animate-pulse"
                                : "bg-[#6d7080]"
                          }`}
                        />
                        {paused ? "Paused" : speechActive ? "Live transcript" : "Server transcript"}
                      </span>
                      {liveSegments.length > 0 && (
                        <span>{liveSegments.length} line{liveSegments.length === 1 ? "" : "s"} saved offline</span>
                      )}
                    </div>

                    {liveSegments.length > 0 || interimTranscript ? (
                      <>
                        {liveSegments.map((seg) => (
                          <div key={seg.id} className="whitespace-pre-wrap break-words">
                            <span className="font-mono text-[10px] text-rose-300/80 mr-1.5">
                              [{formatTranscriptTimestamp(seg.timestampSec)}]
                            </span>
                            <span>{seg.text}</span>
                          </div>
                        ))}
                        {interimTranscript && (
                          <div className="text-[#989aa6] italic opacity-75 whitespace-pre-wrap break-words">
                            {interimTranscript}
                          </div>
                        )}
                      </>
                    ) : liveTranscript ? (
                      <div className="whitespace-pre-wrap break-words">{liveTranscript}</div>
                    ) : (
                      <div className="text-[#8d90a0] italic">
                        {speechNotice
                          ? "Waiting for the first 30s chunk to transcribe…"
                          : "Listening… start speaking and your words will appear here instantly."}
                      </div>
                    )}
                  </div>

                  {speechNotice && (
                    <p className="text-[11px] text-amber-200/85 px-1">
                      {speechNotice}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {stage === "finish" && (
            <div className="space-y-4">
              <div>
                <label htmlFor="finish-title" className="block text-xs text-[#989aa6] mb-1">
                  Final lecture title
                </label>
                <input
                  id="finish-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-400"
                />
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-white">Auto-generate study packages</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {AUTO_PACKAGE_OPTIONS.map((pkg) => {
                    const checked = selectedPackages.includes(pkg.key);
                    return (
                      <label
                        key={pkg.key}
                        className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs cursor-pointer transition ${
                          checked ? "bg-indigo-500/15 border-indigo-400/50 text-white" : "bg-[#131316] border-white/8 text-[#a9acb9]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedPackages((prev) =>
                              e.target.checked ? [...prev, pkg.key] : prev.filter((k) => k !== pkg.key)
                            )
                          }
                          className="accent-indigo-500"
                        />
                        {pkg.label}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2 text-[11px] text-emerald-300/90">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                Raw audio chunks are wiped from the server & IndexedDB once transcription finishes.
              </div>

              <button
                onClick={() => void finalizeLecture()}
                className="w-full py-3 rounded-2xl bg-indigo-500 hover:bg-indigo-400 text-sm font-semibold text-white cursor-pointer"
              >
                Process Lecture & Build Study Pack
              </button>
            </div>
          )}

          {(stage === "processing" || stage === "done") && (
            <div className="space-y-4">
              <div className="space-y-2.5">
                {processSteps.map((step, i) => (
                  <div key={i} className="flex items-center gap-3 rounded-xl bg-[#131316] border border-white/8 px-4 py-3 text-xs">
                    {step.status === "done" ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : step.status === "active" ? (
                      <Loader2 className="w-4 h-4 text-indigo-400 animate-spin shrink-0" />
                    ) : step.status === "error" ? (
                      <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                    ) : (
                      <div className="w-4 h-4 rounded-full border border-white/20 shrink-0" />
                    )}
                    <span className={step.status === "done" ? "text-white" : "text-[#b9bcc9]"}>{step.label}</span>
                  </div>
                ))}
              </div>

              {stage === "done" && (
                <div className="rounded-2xl bg-emerald-500/10 border border-emerald-400/30 p-4 text-xs text-emerald-100 space-y-3">
                  <div className="font-semibold text-sm">Lecture ready!</div>
                  <p>
                    Transcript stitched, key extractions saved, and {selectedPackages.length} Studio package(s) queued.
                  </p>
                  <button
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#131316] font-semibold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-200">
              {error}
            </div>
          )}
        </div>
      </div>

      {showCamera && notebookId && (
        <CameraModal
          notebookId={notebookId}
          lectureId={lectureId}
          lectureTimestampSec={elapsedSec}
          onClose={() => setShowCamera(false)}
          onUploaded={(n) => setBoardPhotoCount((c) => c + n)}
        />
      )}
    </div>
  );
}
