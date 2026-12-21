import { GoogleGenAI } from "@google/genai";
import { INDIAN_LANGUAGES } from "@notesync/shared";
import { env } from "../../config/env.js";
import { blobStore as defaultBlobStore, type BlobStore } from "../../lib/blobStore.js";
import { decryptString } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { formatTimestamp } from "./stitcher.js";

export interface TranscribeAudioInput {
  audioBuffer: Buffer;
  mimeType: string;
  startOffsetSec: number;
  durationSec: number;
  languageHints?: string[];
  apiKey?: string;
  model?: string;
  enableSpeakerLabels?: boolean;
}

export interface TranscribeAudioResult {
  transcriptText: string;
  language: string | null;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export type TranscriberFn = (input: TranscribeAudioInput) => Promise<TranscribeAudioResult>;

/**
 * Supported speech recognition languages: English + all 9 Indian languages from `@notesync/shared`.
 * When `languageHints` is omitted, `gemini-transcribe-1` performs automatic language detection
 * including mixed-language / code-switched lectures (e.g., Hindi + English).
 */
export const SUPPORTED_TRANSCRIBE_LANGUAGE_CODES: readonly string[] = [
  "en",
  ...INDIAN_LANGUAGES.map((l) => l.code),
];

let globalTranscriberOverride: TranscriberFn | null = null;

/**
 * Allows unit/integration tests to inject a mock speech-to-text implementation
 * without calling external APIs. Pass `null` to restore the default Gemini transcriber.
 */
export function setTranscriberOverride(fn: TranscriberFn | null): void {
  globalTranscriberOverride = fn;
}

function normalizeAudioMime(mime: string | undefined): string {
  const clean = (mime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  switch (clean) {
    case "audio/webm":
    case "video/webm":
      return "audio/webm";
    case "audio/mp3":
    case "audio/mpeg":
      return "audio/mp3";
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return "audio/m4a";
    case "audio/wav":
    case "audio/x-wav":
      return "audio/wav";
    case "audio/ogg":
    case "audio/opus":
      return "audio/ogg";
    case "audio/flac":
      return "audio/flac";
    case "audio/aac":
      return "audio/aac";
    default:
      return "audio/webm";
  }
}

function inferMimeFromBlobKey(blobKey: string | null): string {
  const lower = (blobKey ?? "").toLowerCase();
  if (lower.includes(".wav")) return "audio/wav";
  if (lower.includes(".mp3")) return "audio/mp3";
  if (lower.includes(".m4a") || lower.includes(".mp4")) return "audio/m4a";
  if (lower.includes(".ogg") || lower.includes(".opus")) return "audio/ogg";
  if (lower.includes(".flac")) return "audio/flac";
  if (lower.includes(".aac")) return "audio/aac";
  return "audio/webm";
}

/**
 * Lightweight Unicode script heuristic used when the STT response doesn't explicitly
 * populate a detected language tag.
 */
export function detectLanguagesFromText(text: string): string | null {
  const detected: string[] = [];
  if (/[A-Za-z]{2,}/.test(text)) detected.push("en");
  if (/[\u0900-\u097F]/.test(text)) detected.push("hi"); // Devanagari (Hindi/Marathi)
  if (/[\u0980-\u09FF]/.test(text)) detected.push("bn");
  if (/[\u0A80-\u0AFF]/.test(text)) detected.push("gu");
  if (/[\u0A00-\u0A7F]/.test(text)) detected.push("pa");
  if (/[\u0B80-\u0BFF]/.test(text)) detected.push("ta");
  if (/[\u0C00-\u0C7F]/.test(text)) detected.push("te");
  if (/[\u0C80-\u0CFF]/.test(text)) detected.push("kn");
  if (/[\u0D00-\u0D7F]/.test(text)) detected.push("ml");
  return detected.length > 0 ? detected.join(",") : null;
}

function estimateTranscribeCostUsd(durationSec: number): number {
  // Approximate display estimate per audio minute
  const minutes = Math.max(0, durationSec) / 60;
  return Number((minutes * 0.006).toFixed(6));
}

function scrubErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "Transcription failed");
  // Never leak long text, base64 payloads, or audio-like strings into DB/logs
  const scrubbed = raw
    .replace(/[A-Za-z0-9+/]{80,}={0,2}/g, "[REDACTED_DATA]")
    .replace(/[\r\n]+/g, " ")
    .trim();
  return scrubbed.slice(0, 200) || "Transcription failed";
}

function ensureTimestampedLines(text: string, startOffsetSec: number): string {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return "";
  const lines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const tsPrefix = formatTimestamp(startOffsetSec);
  return lines
    .map((line) => (/^\[\d{1,2}:\d{2}(?::\d{2})?\]/.test(line) ? line : `${tsPrefix} ${line}`))
    .join("\n");
}

async function resolveGeminiApiKey(userId: string): Promise<string | null> {
  const userGemini = await prisma.userProviderConfig.findUnique({
    where: { userId_provider: { userId, provider: "gemini" } },
  });
  if (userGemini?.enabled && userGemini.encryptedApiKey) {
    try {
      return decryptString(userGemini.encryptedApiKey);
    } catch {
      // Fall through to server key
    }
  }
  return env.GEMINI_API_KEY || null;
}

/**
 * Default Gemini STT implementation using `env.TRANSCRIBE_MODEL` (`gemini-transcribe-1`)
 * on `apiVersion: "v1beta"` with `store: false` for zero-retention alignment.
 */
export async function transcribeAudioWithGemini(input: TranscribeAudioInput): Promise<TranscribeAudioResult> {
  const apiKey = input.apiKey || env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is required for audio transcription. Configure it in .env or add a Gemini BYOK key in Settings."
    );
  }

  const model = input.model || env.TRANSCRIBE_MODEL;
  const ai = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });
  const mimeType = normalizeAudioMime(input.mimeType);

  const interaction = await ai.interactions.create({
    model,
    input: [
      {
        type: "audio",
        data: input.audioBuffer.toString("base64"),
        mime_type: mimeType,
      },
    ],
    generation_config: {
      transcription_config: {
        // Empty/omitted language_codes enables auto-detection incl. Indian languages & code-switching
        ...(input.languageHints && input.languageHints.length > 0
          ? { language_codes: input.languageHints }
          : {}),
        mode: {
          type: "verbatim",
          timestamp_granularities: ["word"],
          ...(input.enableSpeakerLabels !== false ? { diarization_mode: "speaker" } : {}),
        },
      },
    },
    store: false,
  });

  const rawText = (interaction.output_text ?? "").trim();
  const transcriptText = ensureTimestampedLines(rawText, input.startOffsetSec);
  const usage = (interaction as { usage?: { input_tokens?: number; output_tokens?: number } }).usage;

  return {
    transcriptText,
    language: detectLanguagesFromText(rawText),
    provider: input.apiKey ? "gemini" : "server_gemini",
    model,
    inputTokens: usage?.input_tokens ?? Math.ceil(input.audioBuffer.length / 100),
    outputTokens: usage?.output_tokens ?? Math.ceil(rawText.length / 4),
    estimatedCostUsd: estimateTranscribeCostUsd(input.durationSec),
  };
}

export interface ProcessChunkOptions {
  transcriberOverride?: TranscriberFn;
  blobStoreOverride?: BlobStore;
  mimeType?: string;
  languageHints?: string[];
  enableSpeakerLabels?: boolean;
  now?: () => Date;
}

/**
 * Transcribes a stored `LectureChunk` and strictly enforces the **zero-retention invariant**:
 *
 * - **On success**: immediately deletes the raw audio blob from `blobStore`, nulls `tempBlobKey`,
 *   marks `status: "audio_deleted"` + `audioDeletedAt`, and writes a content-free `DeletionLog`
 *   (`entityType: "audio_chunk"`, `reason: "stt_complete"`).
 * - **On failure**: retains the encrypted temp blob with `audioExpiresAt <= now + TEMP_AUDIO_TTL_HOURS`
 *   (24h max) so retries can succeed before the cleanup worker sweeps it.
 *
 * Privacy rule: NEVER logs transcript text or audio bytes.
 */
export async function processLectureChunkTranscription(
  chunkId: string,
  options: ProcessChunkOptions = {}
) {
  const store = options.blobStoreOverride ?? defaultBlobStore;
  const nowFn = options.now ?? (() => new Date());

  const chunk = await prisma.lectureChunk.findUnique({
    where: { id: chunkId },
    include: {
      session: {
        select: {
          id: true,
          ownerId: true,
          notebookId: true,
        },
      },
    },
  });

  if (!chunk) return null;

  // Idempotent guard: already transcribed and raw audio physically deleted
  if (chunk.status === "audio_deleted" && !chunk.tempBlobKey) {
    return chunk;
  }

  const blobKey = chunk.tempBlobKey;
  if (!blobKey) {
    const failedChunk = await prisma.lectureChunk.update({
      where: { id: chunk.id },
      data: {
        status: "failed",
        retries: { increment: 1 },
        error: "Audio blob missing for transcription",
      },
    });
    logger.warn(
      { chunkId: chunk.id, lectureSessionId: chunk.lectureSessionId, sequence: chunk.sequence },
      "lecture.chunk_blob_missing"
    );
    return failedChunk;
  }

  await prisma.lectureChunk.update({
    where: { id: chunk.id },
    data: { status: "transcribing", error: null },
  });

  const transcriber = options.transcriberOverride ?? globalTranscriberOverride ?? transcribeAudioWithGemini;

  try {
    const audioBuffer = await store.get(blobKey);
    const apiKey =
      options.transcriberOverride || globalTranscriberOverride
        ? undefined
        : (await resolveGeminiApiKey(chunk.session.ownerId)) ?? undefined;

    const result = await transcriber({
      audioBuffer,
      mimeType: options.mimeType ?? inferMimeFromBlobKey(blobKey),
      startOffsetSec: chunk.startOffsetSec,
      durationSec: chunk.durationSec,
      languageHints: options.languageHints,
      apiKey,
      model: env.TRANSCRIBE_MODEL,
      enableSpeakerLabels: options.enableSpeakerLabels ?? true,
    });

    // ZERO-RETENTION INVARIANT: physically delete raw audio immediately after STT succeeds
    await store.delete(blobKey);
    const deletedAt = nowFn();

    const updated = await prisma.lectureChunk.update({
      where: { id: chunk.id },
      data: {
        tempBlobKey: null,
        status: "audio_deleted",
        audioDeletedAt: deletedAt,
        transcriptText: result.transcriptText,
        language: result.language ?? detectLanguagesFromText(result.transcriptText),
        error: null,
      },
    });

    await prisma.deletionLog.create({
      data: {
        entityType: "audio_chunk",
        entityId: chunk.id,
        notebookId: chunk.session.notebookId,
        reason: "stt_complete",
        deletedAt,
      },
    });

    await prisma.usageRecord
      .create({
        data: {
          userId: chunk.session.ownerId,
          notebookId: chunk.session.notebookId,
          provider: result.provider,
          operation: "transcribe_chunk",
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          estimatedCostUsd: result.estimatedCostUsd,
        },
      })
      .catch(() => {
        // Usage telemetry must never block zero-retention deletion flow
      });

    logger.info(
      {
        chunkId: chunk.id,
        lectureSessionId: chunk.lectureSessionId,
        sequence: chunk.sequence,
        durationSec: chunk.durationSec,
        language: updated.language,
        status: "audio_deleted",
      },
      "lecture.chunk_stt_complete_audio_deleted"
    );

    return updated;
  } catch (err) {
    const now = nowFn();
    const maxExpiresAt = new Date(now.getTime() + env.TEMP_AUDIO_TTL_HOURS * 60 * 60 * 1000);
    // Keep blob for retry, never extending TTL beyond 24h from now (and preserving earlier valid TTL)
    const audioExpiresAt =
      chunk.audioExpiresAt && chunk.audioExpiresAt.getTime() > now.getTime() && chunk.audioExpiresAt <= maxExpiresAt
        ? chunk.audioExpiresAt
        : maxExpiresAt;

    const safeError = scrubErrorMessage(err);
    await prisma.lectureChunk.update({
      where: { id: chunk.id },
      data: {
        status: "failed",
        retries: { increment: 1 },
        error: safeError,
        audioExpiresAt,
      },
    });

    logger.warn(
      {
        chunkId: chunk.id,
        lectureSessionId: chunk.lectureSessionId,
        sequence: chunk.sequence,
        retries: chunk.retries + 1,
        audioExpiresAt: audioExpiresAt.toISOString(),
        err: safeError,
      },
      "lecture.chunk_stt_failed_retained_for_retry"
    );

    throw err;
  }
}
