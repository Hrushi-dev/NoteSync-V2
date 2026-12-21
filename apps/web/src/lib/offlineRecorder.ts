/**
 * Offline-resilient IndexedDB chunk store & upload retry queue for Lecture Mode.
 * Stores 30–60s MediaRecorder audio chunks locally so recordings survive crashes,
 * tab refreshes, and flaky classroom Wi-Fi. Chunks are deleted from IndexedDB
 * immediately after the server confirms upload.
 */

export interface LiveTranscriptSegment {
  id: string;
  timestampSec: number;
  text: string;
  createdAt: number;
}

export interface StoredLectureMeta {
  lectureId: string;
  notebookId: string;
  title: string;
  timezone: string;
  startedAt: number;
  elapsedSec: number;
  consentConfirmed: boolean;
  status: "recording" | "paused" | "interrupted" | "finishing" | "completed";
  liveTranscriptSegments?: LiveTranscriptSegment[];
  updatedAt: number;
}

export interface StoredAudioChunk {
  key: string; // `${lectureId}:${sequence}`
  lectureId: string;
  sequence: number;
  startOffsetSec: number;
  durationSec: number;
  overlapSec: number;
  mimeType: string;
  blob: Blob;
  uploaded: boolean;
  retries: number;
  lastError?: string;
  createdAt: number;
}

const DB_NAME = "notesync_lecture_offline_v1";
const DB_VERSION = 1;
const META_STORE = "lectures";
const CHUNK_STORE = "chunks";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "lectureId" });
      }
      if (!db.objectStoreNames.contains(CHUNK_STORE)) {
        const store = db.createObjectStore(CHUNK_STORE, { keyPath: "key" });
        store.createIndex("by_lecture", "lectureId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
}

function txPromise<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB transaction failed"));
  });
}

export async function saveLectureMeta(meta: StoredLectureMeta): Promise<void> {
  const db = await openDb();
  try {
    await txPromise(db, META_STORE, "readwrite", (s) => s.put({ ...meta, updatedAt: Date.now() }));
  } finally {
    db.close();
  }
}

export async function getLectureMeta(lectureId: string): Promise<StoredLectureMeta | null> {
  const db = await openDb();
  try {
    const res = await txPromise<StoredLectureMeta | undefined>(db, META_STORE, "readonly", (s) =>
      s.get(lectureId)
    );
    return res ?? null;
  } finally {
    db.close();
  }
}

export async function listUnfinishedLectures(): Promise<StoredLectureMeta[]> {
  try {
    const db = await openDb();
    try {
      const all = await txPromise<StoredLectureMeta[]>(db, META_STORE, "readonly", (s) => s.getAll());
      return all
        .filter((l) => l.status !== "completed")
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function saveAudioChunk(chunk: Omit<StoredAudioChunk, "key" | "createdAt">): Promise<StoredAudioChunk> {
  const record: StoredAudioChunk = {
    ...chunk,
    key: `${chunk.lectureId}:${chunk.sequence}`,
    createdAt: Date.now(),
  };
  const db = await openDb();
  try {
    await txPromise(db, CHUNK_STORE, "readwrite", (s) => s.put(record));
    return record;
  } finally {
    db.close();
  }
}

export async function getPendingChunks(lectureId: string): Promise<StoredAudioChunk[]> {
  const db = await openDb();
  try {
    const all = await new Promise<StoredAudioChunk[]>((resolve, reject) => {
      const tx = db.transaction(CHUNK_STORE, "readonly");
      const idx = tx.objectStore(CHUNK_STORE).index("by_lecture");
      const req = idx.getAll(lectureId);
      req.onsuccess = () => resolve(req.result as StoredAudioChunk[]);
      req.onerror = () => reject(req.error ?? new Error("Failed reading chunks"));
    });
    return all.filter((c) => !c.uploaded).sort((a, b) => a.sequence - b.sequence);
  } finally {
    db.close();
  }
}

export async function getAllChunksForLecture(lectureId: string): Promise<StoredAudioChunk[]> {
  const db = await openDb();
  try {
    const all = await new Promise<StoredAudioChunk[]>((resolve, reject) => {
      const tx = db.transaction(CHUNK_STORE, "readonly");
      const idx = tx.objectStore(CHUNK_STORE).index("by_lecture");
      const req = idx.getAll(lectureId);
      req.onsuccess = () => resolve(req.result as StoredAudioChunk[]);
      req.onerror = () => reject(req.error ?? new Error("Failed reading chunks"));
    });
    return all.sort((a, b) => a.sequence - b.sequence);
  } finally {
    db.close();
  }
}

export async function deleteChunk(key: string): Promise<void> {
  const db = await openDb();
  try {
    await txPromise(db, CHUNK_STORE, "readwrite", (s) => s.delete(key));
  } finally {
    db.close();
  }
}

export async function markChunkRetryError(key: string, errorMsg: string): Promise<void> {
  const db = await openDb();
  try {
    const existing = await txPromise<StoredAudioChunk | undefined>(db, CHUNK_STORE, "readonly", (s) =>
      s.get(key)
    );
    if (!existing) return;
    await txPromise(db, CHUNK_STORE, "readwrite", (s) =>
      s.put({
        ...existing,
        retries: existing.retries + 1,
        lastError: errorMsg,
      })
    );
  } finally {
    db.close();
  }
}

export async function saveLiveTranscriptSegments(
  lectureId: string,
  segments: LiveTranscriptSegment[],
  elapsedSec?: number
): Promise<void> {
  try {
    const db = await openDb();
    try {
      const existing = await txPromise<StoredLectureMeta | undefined>(db, META_STORE, "readonly", (s) =>
        s.get(lectureId)
      );
      if (!existing) return;
      await txPromise(db, META_STORE, "readwrite", (s) =>
        s.put({
          ...existing,
          ...(typeof elapsedSec === "number" ? { elapsedSec } : {}),
          liveTranscriptSegments: segments,
          updatedAt: Date.now(),
        })
      );
    } finally {
      db.close();
    }
  } catch {
    // ignore offline transcript persistence errors so recording keeps running
  }
}

export function formatTranscriptTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatLiveTranscriptSegments(segments: LiveTranscriptSegment[]): string {
  return segments
    .map((seg) => ({ ...seg, text: seg.text.trim() }))
    .filter((seg) => seg.text.length > 0)
    .map((seg) => `[${formatTranscriptTimestamp(seg.timestampSec)}] ${seg.text}`)
    .join("\n");
}

export async function deleteRecordingSession(lectureId: string): Promise<void> {
  await clearLectureOfflineData(lectureId);
}

export async function clearUnfinishedRecordings(): Promise<number> {
  const unfinished = await listUnfinishedLectures();
  for (const item of unfinished) {
    await clearLectureOfflineData(item.lectureId);
  }
  return unfinished.length;
}

export async function clearLectureOfflineData(lectureId: string): Promise<void> {
  try {
    const db = await openDb();
    try {
      const chunks = await new Promise<StoredAudioChunk[]>((resolve, reject) => {
        const tx = db.transaction(CHUNK_STORE, "readonly");
        const idx = tx.objectStore(CHUNK_STORE).index("by_lecture");
        const req = idx.getAll(lectureId);
        req.onsuccess = () => resolve(req.result as StoredAudioChunk[]);
        req.onerror = () => reject(req.error ?? new Error("Failed listing chunks"));
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([CHUNK_STORE, META_STORE], "readwrite");
        const cs = tx.objectStore(CHUNK_STORE);
        for (const c of chunks) cs.delete(c.key);
        tx.objectStore(META_STORE).delete(lectureId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("Failed clearing lecture offline data"));
      });
    } finally {
      db.close();
    }
  } catch {
    // ignore cleanup errors
  }
}

export function chooseSupportedAudioMimeType(): string {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];
  if (typeof MediaRecorder === "undefined") return "audio/webm";
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "audio/webm";
}

export function formatExtensionForMime(mimeType: string): string {
  if (mimeType.includes("mp4")) return "m4a";
  if (mimeType.includes("ogg")) return "ogg";
  return "webm";
}

export async function uploadChunkToServer(chunk: StoredAudioChunk): Promise<boolean> {
  const form = new FormData();
  const ext = formatExtensionForMime(chunk.mimeType);
  form.append("file", chunk.blob, `chunk-${String(chunk.sequence).padStart(4, "0")}.${ext}`);
  form.append("sequence", String(chunk.sequence));
  form.append("startOffsetSec", String(Math.round(chunk.startOffsetSec)));
  form.append("durationSec", String(Math.max(1, Math.round(chunk.durationSec))));
  form.append("overlapSec", String(Math.max(0, Math.round(chunk.overlapSec))));

  const res = await fetch(`/api/v1/lectures/${chunk.lectureId}/chunks`, {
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

  // Server has persisted encrypted temp chunk for STT; remove local copy immediately
  await deleteChunk(chunk.key);
  return true;
}

export async function flushPendingChunks(
  lectureId: string,
  onProgress?: (info: { uploaded: number; failed: number; remaining: number }) => void
): Promise<{ uploaded: number; failed: number; remaining: number }> {
  const pending = await getPendingChunks(lectureId);
  let uploaded = 0;
  let failed = 0;

  for (const chunk of pending) {
    try {
      await uploadChunkToServer(chunk);
      uploaded += 1;
    } catch (err) {
      failed += 1;
      await markChunkRetryError(chunk.key, (err as Error).message);
    }
    onProgress?.({ uploaded, failed, remaining: Math.max(0, pending.length - uploaded - failed) });
  }

  const left = await getPendingChunks(lectureId);
  return { uploaded, failed, remaining: left.length };
}
