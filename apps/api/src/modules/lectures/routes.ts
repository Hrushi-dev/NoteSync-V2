import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import { blobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { generateText } from "../../lib/providers.js";
import { countWords, PROMPT_INJECTION_GUARD, sanitizeText, wrapUntrustedSource } from "../../lib/security.js";
import { jobQueue } from "../../queue/jobQueue.js";
import { requireUser } from "../auth/routes.js";
import { chunkDocument } from "../ingestion/extractors.js";
import {
  formatBoardSnapshotText,
  parseBoardSnapshotSections,
  processBoardPhotoOcr,
  wrapBoardSourceForPrompt,
} from "./boardVision.js";
import { formatTimestamp, parseTimestampToSeconds, stitchLectureChunks } from "./stitcher.js";
import { processLectureChunkTranscription } from "./transcriber.js";

export const DEFAULT_AUTO_PACKAGES = [
  "summary",
  "study_guide",
  "flashcards",
  "quiz",
  "mind_map",
  "slides",
  "audio",
] as const;

const ALLOWED_AUTO_PACKAGES = new Set<string>([
  "summary",
  "study_guide",
  "flashcards",
  "quiz",
  "mind_map",
  "slides",
  "audio",
  "infographic",
  "comic",
  "site",
  "video",
]);

const PACKAGE_TO_ARTIFACT: Record<string, { type: string; subtype?: string; title: string }> = {
  summary: { type: "report", subtype: "briefing", title: "Lecture Summary" },
  study_guide: { type: "report", subtype: "study_guide", title: "Study Guide" },
  flashcards: { type: "flashcards", title: "Lecture Flashcards" },
  quiz: { type: "quiz", title: "Lecture Quiz" },
  mind_map: { type: "mind_map", title: "Lecture Mind Map" },
  slides: { type: "slides", title: "Lecture Slide Deck" },
  audio: { type: "audio", title: "Lecture Audio Overview" },
  infographic: { type: "infographic", title: "Lecture Infographic" },
  comic: { type: "comic", title: "Lecture Comic" },
  site: { type: "site", title: "Lecture Site" },
  video: { type: "video", title: "Lecture Video Overview" },
};

export interface LectureExtractions {
  keyTerms: Array<{ term: string; definition: string }>;
  topicTimeline: Array<{ timestamp: string; timestampSec: number; topic: string; summary: string }>;
  actionItems: string[];
  studentQuestions: string[];
}

const CreateLectureSchema = z.object({
  title: z.string().trim().min(1).max(120).default("Lecture"),
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  consentConfirmed: z.boolean().optional(),
  autoPackages: z.array(z.string()).optional(),
  retentionMode: z.enum(["zero", "days"]).optional(),
});

const UpdateLectureSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  autoPackages: z.array(z.string()).optional(),
});

const FinishLectureSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    autoPackages: z.array(z.string()).optional(),
    durationSec: z.number().finite().min(0).max(86_400).optional(),
    liveTranscript: z.string().max(2_000_000).optional(),
  })
  .optional();

const UpdateBoardSnapshotSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  extractedText: z.string().max(2_000_000).optional(),
  text: z.string().max(2_000_000).optional(),
  equationsLatex: z.array(z.string().max(2000)).max(200).optional(),
  diagramDescriptions: z.array(z.string().max(4000)).max(100).optional(),
});

/**
 * Sanitizes characters rejected by filesystems or Google Drive folder names.
 */
export function sanitizeFilenameSegment(raw: string): string {
  const cleaned = raw
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 100) || "Lecture";
}

function validateTimezone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/**
 * Formats a lecture notebook name as `"{title} - {YYYY-MM-DD} {HH-mm}"` in the user's timezone.
 */
export function formatLectureNotebookTitle(title: string, date: Date, timezone = "UTC"): string {
  const safeTitle = sanitizeFilenameSegment(title);
  const safeTz = validateTimezone(timezone);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${safeTitle} - ${get("year")}-${get("month")}-${get("day")} ${hour}-${get("minute")}`;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function filterAutoPackages(input: string[] | undefined): string[] {
  if (!input) return [...DEFAULT_AUTO_PACKAGES];
  return Array.from(new Set(input.filter((k) => ALLOWED_AUTO_PACKAGES.has(k))));
}

function serializeChunkSafe(chunk: {
  id: string;
  lectureSessionId: string;
  sequence: number;
  startOffsetSec: number;
  durationSec: number;
  overlapSec: number;
  status: string;
  language: string | null;
  retries: number;
  audioExpiresAt: Date;
  audioDeletedAt: Date | null;
  error: string | null;
  transcriptText: string | null;
  createdAt: Date;
}) {
  return {
    id: chunk.id,
    lectureSessionId: chunk.lectureSessionId,
    sequence: chunk.sequence,
    startOffsetSec: chunk.startOffsetSec,
    durationSec: chunk.durationSec,
    overlapSec: chunk.overlapSec,
    status: chunk.status,
    language: chunk.language,
    retries: chunk.retries,
    audioExpiresAt: chunk.audioExpiresAt,
    audioDeletedAt: chunk.audioDeletedAt,
    error: chunk.error,
    hasTranscript: Boolean(chunk.transcriptText && chunk.transcriptText.trim().length > 0),
    createdAt: chunk.createdAt,
  };
}

function serializeBoardSnapshot(source: {
  id: string;
  notebookId: string;
  title: string;
  status: string;
  mimeType: string | null;
  sizeBytes: number | null;
  wordCount: number;
  summary: string | null;
  extractedText: string | null;
  lectureTimestampSec: number | null;
  blobKey: string | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  purgedAt: Date | null;
}) {
  const sections = parseBoardSnapshotSections(source.extractedText);
  return {
    id: source.id,
    notebookId: source.notebookId,
    title: source.title,
    status: source.status,
    mimeType: source.mimeType,
    sizeBytes: source.sizeBytes,
    wordCount: source.wordCount,
    summary: source.summary,
    lectureTimestampSec: source.lectureTimestampSec,
    timestampLabel:
      typeof source.lectureTimestampSec === "number" ? formatTimestamp(source.lectureTimestampSec) : null,
    extractedText: source.extractedText,
    text: sections.text,
    equationsLatex: sections.equationsLatex,
    diagramDescriptions: sections.diagramDescriptions,
    hasImageBlob: Boolean(source.blobKey),
    error: source.error,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    purgedAt: source.purgedAt,
  };
}

function parseNonNegativeInt(raw: string | undefined, fallback = 0): number | null {
  if (raw === undefined || raw.trim() === "") return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.floor(num);
}

/**
 * Deterministic fallback used when no AI provider is configured during Finish.
 */
export function extractLectureInsightsFallback(
  transcriptText: string,
  segments: Array<{ timestampLabel: string; timestampSec: number; speaker: string | null; text: string }>
): LectureExtractions {
  const lines = transcriptText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const actionItems = lines
    .filter((l) => /\b(homework|assignment|submit|due|read chapter|deadline|exercise|quiz next|prepare)\b/i.test(l))
    .slice(0, 8)
    .map((l) => l.replace(/^\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/, "").slice(0, 220));

  const studentQuestions = segments
    .filter((s) => (s.speaker && /student/i.test(s.speaker)) || s.text.includes("?"))
    .slice(0, 8)
    .map((s) => `${s.timestampLabel} ${s.text}`.slice(0, 220));

  const topicTimeline = segments
    .filter((_, idx) => idx === 0 || idx % Math.max(1, Math.floor(segments.length / 5)) === 0)
    .slice(0, 6)
    .map((s, idx) => ({
      timestamp: s.timestampLabel,
      timestampSec: s.timestampSec,
      topic: idx === 0 ? "Introduction" : `Segment ${idx + 1}`,
      summary: s.text.slice(0, 140),
    }));

  return {
    keyTerms: [],
    topicTimeline,
    actionItems,
    studentQuestions,
  };
}

async function generateLectureExtractions(params: {
  userId: string;
  notebookId: string;
  transcriptSourceId: string;
  transcriptTitle: string;
  transcriptText: string;
  boardSources: Array<{ id: string; title: string; extractedText: string | null; lectureTimestampSec: number | null }>;
  segments: Array<{ timestampLabel: string; timestampSec: number; speaker: string | null; text: string }>;
}): Promise<LectureExtractions> {
  const fallback = extractLectureInsightsFallback(params.transcriptText, params.segments);
  const contentBlocks: string[] = [];

  if (params.transcriptText.trim()) {
    contentBlocks.push(
      wrapUntrustedSource(params.transcriptSourceId, params.transcriptTitle, params.transcriptText.slice(0, 24_000))
    );
  }
  for (const board of params.boardSources) {
    if (!board.extractedText?.trim()) continue;
    contentBlocks.push(wrapBoardSourceForPrompt(board.id, board.title, board.extractedText.slice(0, 4_000)));
  }

  if (contentBlocks.length === 0) return fallback;

  try {
    const res = await generateText({
      userId: params.userId,
      notebookId: params.notebookId,
      task: "summary",
      systemInstruction: `${PROMPT_INJECTION_GUARD}
Analyze this lecture transcript and board notes. Return ONLY valid JSON with these exact keys:
{
  "keyTerms": [{"term": "...", "definition": "..."}],
  "topicTimeline": [{"timestamp": "[MM:SS]", "timestampSec": 0, "topic": "...", "summary": "..."}],
  "actionItems": ["homework or action items mentioned"],
  "studentQuestions": ["questions asked by students with timestamp if known"]
}`,
      prompt: `Extract structured lecture insights from the sources below:\n\n${contentBlocks.join("\n\n")}`,
      jsonMode: true,
      temperature: 0.2,
    });

    const cleaned = res.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const parsed = JSON.parse(cleaned) as Partial<LectureExtractions>;

    return {
      keyTerms: Array.isArray(parsed.keyTerms)
        ? parsed.keyTerms
            .filter((k) => k && typeof k.term === "string")
            .slice(0, 25)
            .map((k) => ({ term: String(k.term).trim(), definition: String(k.definition ?? "").trim() }))
        : [],
      topicTimeline: Array.isArray(parsed.topicTimeline)
        ? parsed.topicTimeline
            .filter((t) => t && typeof t.topic === "string")
            .slice(0, 20)
            .map((t) => ({
              timestamp: String(t.timestamp ?? "[00:00]"),
              timestampSec:
                typeof t.timestampSec === "number" && Number.isFinite(t.timestampSec)
                  ? t.timestampSec
                  : parseTimestampToSeconds(String(t.timestamp ?? "00:00")) ?? 0,
              topic: String(t.topic).trim(),
              summary: String(t.summary ?? "").trim(),
            }))
        : fallback.topicTimeline,
      actionItems: Array.isArray(parsed.actionItems)
        ? parsed.actionItems.map((i) => String(i).trim()).filter(Boolean).slice(0, 20)
        : fallback.actionItems,
      studentQuestions: Array.isArray(parsed.studentQuestions)
        ? parsed.studentQuestions.map((q) => String(q).trim()).filter(Boolean).slice(0, 20)
        : fallback.studentQuestions,
    };
  } catch {
    return fallback;
  }
}

async function rechunkSourceWithTimestamps(
  sourceId: string,
  notebookId: string,
  text: string,
  fixedStartSec?: number | null
) {
  await prisma.sourceChunk.deleteMany({ where: { sourceId } });
  const chunks = chunkDocument({ text, pageCount: 1 });
  if (chunks.length === 0) return;

  await prisma.sourceChunk.createMany({
    data: chunks.map((c) => {
      const tsMatch = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]/.exec(c.content);
      const parsedStart = fixedStartSec ?? (tsMatch ? parseTimestampToSeconds(tsMatch[1]) : c.startSec);
      return {
        sourceId,
        notebookId,
        chunkIndex: c.chunkIndex,
        content: c.content,
        tokenCount: c.tokenCount,
        pageNumber: c.pageNumber ?? 1,
        startSec: parsedStart,
        endSec: fixedStartSec ?? c.endSec,
        heading: c.heading,
      };
    }),
  });
}

async function readMultipartFileAndFields(req: {
  parts: () => AsyncIterable<{
    type: string;
    fieldname: string;
    filename?: string;
    mimetype?: string;
    value?: unknown;
    toBuffer?: () => Promise<Buffer>;
  }>;
}): Promise<{
  file: { buffer: Buffer; filename: string; mimetype: string } | null;
  fields: Record<string, string>;
}> {
  let file: { buffer: Buffer; filename: string; mimetype: string } | null = null;
  const fields: Record<string, string> = {};

  for await (const part of req.parts()) {
    if (part.type === "file" && part.toBuffer) {
      const buffer = await part.toBuffer();
      if (!file) {
        file = {
          buffer,
          filename: part.filename || "upload.bin",
          mimetype: part.mimetype || "application/octet-stream",
        };
      }
    } else if (part.type === "field") {
      fields[part.fieldname] = String(part.value ?? "");
    }
  }

  return { file, fields };
}

function getFileExtension(filename: string, mimeType: string, fallback: string): string {
  if (filename.includes(".")) {
    const ext = filename.split(".").pop()?.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    if (ext) return ext;
  }
  const sub = mimeType.split("/")[1]?.split(";")[0]?.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (sub === "jpeg") return "jpg";
  if (sub === "mpeg") return "mp3";
  return sub || fallback;
}

/**
 * Registers background job handlers for chunked STT transcription (zero-retention)
 * and Gemini Vision board photo OCR.
 */
export function registerLectureJobs() {
  jobQueue.register("lecture.transcribe_chunk", async (job) => {
    const chunkId = String(job.payload.chunkId ?? "");
    if (!chunkId) throw new Error("Missing chunkId in lecture.transcribe_chunk payload");
    await job.updateProgress(15, "transcribing");
    const result = await processLectureChunkTranscription(chunkId);
    await job.updateProgress(100, result?.status ?? "completed");
    return { chunkId, status: result?.status ?? "missing" };
  });

  jobQueue.register("lecture.ocr_board_photo", async (job) => {
    const sourceId = String(job.payload.sourceId ?? "");
    if (!sourceId) throw new Error("Missing sourceId in lecture.ocr_board_photo payload");
    await job.updateProgress(20, "running_vision_ocr");
    const result = await processBoardPhotoOcr(sourceId);
    await job.updateProgress(100, result?.status ?? "completed");
    return { sourceId, status: result?.status ?? "missing" };
  });
}

export async function lectureRoutes(app: FastifyInstance) {
  // ── Start a new Lecture session (mandatory consent gate) ──────────────
  app.post("/lectures", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;

    const parsed = CreateLectureSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid lecture payload" });
    }

    if (parsed.data.consentConfirmed !== true) {
      return reply.code(400).send({
        error:
          "Recording consent must be confirmed before starting a lecture (make sure everyone present knows this lecture is being recorded).",
      });
    }

    const now = new Date();
    const timezone = validateTimezone(parsed.data.timezone);
    const title = sanitizeFilenameSegment(parsed.data.title);
    const notebookTitle = formatLectureNotebookTitle(title, now, timezone);
    const autoPackages = filterAutoPackages(parsed.data.autoPackages);

    const settings = await prisma.userSettings.findUnique({ where: { userId: user.id } });
    const retentionMode = parsed.data.retentionMode ?? (settings?.retentionMode === "days" ? "days" : env.DEFAULT_RETENTION_MODE);

    if (settings && !settings.recordingConsentAcceptedAt) {
      await prisma.userSettings
        .update({
          where: { userId: user.id },
          data: { recordingConsentAcceptedAt: now },
        })
        .catch(() => {});
    }

    const notebook = await prisma.notebook.create({
      data: {
        ownerId: user.id,
        title: notebookTitle,
        type: "lecture",
        lectureDate: now,
        timezone,
        retentionMode,
      },
    });

    const lecture = await prisma.lectureSession.create({
      data: {
        notebookId: notebook.id,
        ownerId: user.id,
        title,
        status: "recording",
        startedAt: now,
        timezone,
        autoPackagesJson: JSON.stringify(autoPackages),
        consentConfirmedAt: now,
      },
    });

    logger.info({ lectureSessionId: lecture.id, notebookId: notebook.id, retentionMode }, "lecture.session_created");

    return reply.code(201).send({
      lecture: {
        ...lecture,
        autoPackages,
        extractions: null,
      },
      notebook,
    });
  });

  // ── Get Lecture session details ───────────────────────────────────────
  app.get("/lectures/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const lecture = await prisma.lectureSession.findFirst({
      where: { id, ownerId: user.id },
      include: {
        notebook: true,
        chunks: { orderBy: { sequence: "asc" } },
      },
    });
    if (!lecture) return reply.code(404).send({ error: "Lecture not found" });

    const boardPhotos = await prisma.source.findMany({
      where: { notebookId: lecture.notebookId, type: "board_photo" },
      orderBy: [{ lectureTimestampSec: "asc" }, { createdAt: "asc" }],
    });

    return {
      lecture: {
        id: lecture.id,
        notebookId: lecture.notebookId,
        ownerId: lecture.ownerId,
        title: lecture.title,
        status: lecture.status,
        startedAt: lecture.startedAt,
        endedAt: lecture.endedAt,
        timezone: lecture.timezone,
        durationSec: lecture.durationSec,
        expectedChunks: lecture.expectedChunks,
        stitchStatus: lecture.stitchStatus,
        autoPackages: safeParseJson<string[]>(lecture.autoPackagesJson, [...DEFAULT_AUTO_PACKAGES]),
        extractions: safeParseJson<LectureExtractions | null>(lecture.extractionsJson, null),
        consentConfirmedAt: lecture.consentConfirmedAt,
        createdAt: lecture.createdAt,
        updatedAt: lecture.updatedAt,
        chunks: lecture.chunks.map(serializeChunkSafe),
      },
      notebook: lecture.notebook,
      boardPhotos: boardPhotos.map(serializeBoardSnapshot),
    };
  });

  // ── Update Lecture title / autoPackages ───────────────────────────────
  app.patch("/lectures/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const existing = await prisma.lectureSession.findFirst({ where: { id, ownerId: user.id } });
    if (!existing) return reply.code(404).send({ error: "Lecture not found" });

    const parsed = UpdateLectureSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid update payload" });
    }

    const nextTitle = parsed.data.title ? sanitizeFilenameSegment(parsed.data.title) : undefined;
    const nextPackages = parsed.data.autoPackages ? filterAutoPackages(parsed.data.autoPackages) : undefined;

    const lecture = await prisma.lectureSession.update({
      where: { id },
      data: {
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        ...(nextPackages !== undefined ? { autoPackagesJson: JSON.stringify(nextPackages) } : {}),
      },
    });

    let notebook = await prisma.notebook.findUnique({ where: { id: existing.notebookId } });
    if (nextTitle !== undefined && notebook) {
      const formatted = formatLectureNotebookTitle(nextTitle, existing.startedAt, existing.timezone);
      notebook = await prisma.notebook.update({
        where: { id: existing.notebookId },
        data: { title: formatted },
      });
    }

    return {
      lecture: {
        ...lecture,
        autoPackages: safeParseJson<string[]>(lecture.autoPackagesJson, [...DEFAULT_AUTO_PACKAGES]),
        extractions: safeParseJson<LectureExtractions | null>(lecture.extractionsJson, null),
      },
      notebook,
    };
  });

  // ── Upload encrypted audio chunk & enqueue STT job ────────────────────
  app.post("/lectures/:id/chunks", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const lecture = await prisma.lectureSession.findFirst({ where: { id, ownerId: user.id } });
    if (!lecture) return reply.code(404).send({ error: "Lecture not found" });

    const { file, fields } = await readMultipartFileAndFields(req);
    if (!file || file.buffer.length === 0) {
      return reply.code(400).send({ error: "Audio chunk file is required" });
    }

    const sequence = parseNonNegativeInt(fields.sequence);
    const startOffsetSec = parseNonNegativeInt(fields.startOffsetSec, 0);
    const durationSec = parseNonNegativeInt(fields.durationSec, 30);
    const overlapSec = parseNonNegativeInt(fields.overlapSec, 0);

    if (sequence === null || startOffsetSec === null || durationSec === null || overlapSec === null) {
      return reply.code(400).send({ error: "sequence, startOffsetSec, durationSec, and overlapSec must be valid non-negative numbers" });
    }

    const ext = getFileExtension(file.filename, file.mimetype, "webm");
    const tempBlobKey = await blobStore.put(`lec_${lecture.id}`, file.buffer, ext);
    const audioExpiresAt = new Date(Date.now() + env.TEMP_AUDIO_TTL_HOURS * 60 * 60 * 1000);

    // If re-uploading an existing sequence (e.g. offline retry), clean up old temp blob
    const prev = await prisma.lectureChunk.findUnique({
      where: { lectureSessionId_sequence: { lectureSessionId: lecture.id, sequence } },
    });
    if (prev?.tempBlobKey) {
      await blobStore.delete(prev.tempBlobKey).catch(() => {});
    }

    const chunk = prev
      ? await prisma.lectureChunk.update({
          where: { id: prev.id },
          data: {
            startOffsetSec,
            durationSec,
            overlapSec,
            tempBlobKey,
            status: "uploading",
            audioExpiresAt,
            audioDeletedAt: null,
            error: null,
          },
        })
      : await prisma.lectureChunk.create({
          data: {
            lectureSessionId: lecture.id,
            sequence,
            startOffsetSec,
            durationSec,
            overlapSec,
            tempBlobKey,
            status: "uploading",
            audioExpiresAt,
          },
        });

    const projectedDuration = Math.max(lecture.durationSec, startOffsetSec + durationSec);
    const projectedExpected = Math.max(lecture.expectedChunks, sequence + 1);
    if (projectedDuration !== lecture.durationSec || projectedExpected !== lecture.expectedChunks) {
      await prisma.lectureSession.update({
        where: { id: lecture.id },
        data: { durationSec: projectedDuration, expectedChunks: projectedExpected },
      });
    }

    const job = await jobQueue.enqueue({
      userId: user.id,
      notebookId: lecture.notebookId,
      type: "lecture.transcribe_chunk",
      payload: { chunkId: chunk.id, lectureSessionId: lecture.id },
      maxAttempts: 3,
    });

    logger.info(
      { lectureSessionId: lecture.id, chunkId: chunk.id, sequence, sizeBytes: file.buffer.length },
      "lecture.chunk_uploaded"
    );

    return reply.code(201).send({
      chunk: serializeChunkSafe(chunk),
      jobId: job.id,
    });
  });

  // ── Live stitched transcript view ─────────────────────────────────────
  app.get("/lectures/:id/transcript", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const lecture = await prisma.lectureSession.findFirst({
      where: { id, ownerId: user.id },
      include: { chunks: { orderBy: { sequence: "asc" } } },
    });
    if (!lecture) return reply.code(404).send({ error: "Lecture not found" });

    const stitched = stitchLectureChunks(
      lecture.chunks.map((c) => ({
        sequence: c.sequence,
        startOffsetSec: c.startOffsetSec,
        durationSec: c.durationSec,
        overlapSec: c.overlapSec,
        transcriptText: c.transcriptText ?? "",
        language: c.language,
      }))
    );

    const transcribedCount = lecture.chunks.filter((c) => Boolean(c.transcriptText?.trim())).length;
    const failedCount = lecture.chunks.filter((c) => c.status === "failed").length;
    const pendingCount = lecture.chunks.filter((c) => c.status === "uploading" || c.status === "transcribing").length;

    return {
      lectureId: lecture.id,
      notebookId: lecture.notebookId,
      status: lecture.status,
      stitchStatus: lecture.stitchStatus,
      chunkCount: lecture.chunks.length,
      transcribedCount,
      pendingCount,
      failedCount,
      ...stitched,
    };
  });

  // ── Shared board-photo ingestion helper ───────────────────────────────
  async function handleBoardPhotoUpload(
    userId: string,
    notebookId: string,
    lectureSessionId: string | undefined,
    req: Parameters<typeof readMultipartFileAndFields>[0],
    reply: { code: (n: number) => { send: (body: unknown) => unknown } }
  ) {
    const { file, fields } = await readMultipartFileAndFields(req);
    if (!file || file.buffer.length === 0) {
      return reply.code(400).send({ error: "Board photo image file is required" });
    }
    if (file.mimetype && !file.mimetype.startsWith("image/")) {
      return reply.code(400).send({ error: "Only image uploads are supported for board photos" });
    }

    const lectureTimestampSec =
      fields.lectureTimestampSec !== undefined && fields.lectureTimestampSec.trim() !== ""
        ? parseNonNegativeInt(fields.lectureTimestampSec)
        : null;
    if (lectureTimestampSec === null && fields.lectureTimestampSec !== undefined && fields.lectureTimestampSec.trim() !== "") {
      return reply.code(400).send({ error: "lectureTimestampSec must be a valid non-negative number" });
    }

    const ext = getFileExtension(file.filename, file.mimetype, "jpg");
    const blobKey = await blobStore.put(`board_${notebookId}`, file.buffer, ext);

    const tsLabel = lectureTimestampSec !== null ? ` (${formatTimestamp(lectureTimestampSec)})` : "";
    const rawTitle = fields.title?.trim() || `Board photo${tsLabel}`;
    const title = sanitizeFilenameSegment(rawTitle).slice(0, 240);

    const source = await prisma.source.create({
      data: {
        notebookId,
        type: "board_photo",
        title,
        blobKey,
        mimeType: file.mimetype || `image/${ext}`,
        sizeBytes: file.buffer.length,
        lectureTimestampSec,
        status: "queued",
      },
    });

    const job = await jobQueue.enqueue({
      userId,
      notebookId,
      type: "lecture.ocr_board_photo",
      payload: { sourceId: source.id, ...(lectureSessionId ? { lectureSessionId } : {}) },
      maxAttempts: 3,
    });

    logger.info({ sourceId: source.id, notebookId, lectureTimestampSec }, "lecture.board_photo_uploaded");

    return reply.code(201).send({
      source: serializeBoardSnapshot(source),
      jobId: job.id,
    });
  }

  // ── Capture board photo during a lecture ──────────────────────────────
  app.post("/lectures/:id/board-photos", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const lecture = await prisma.lectureSession.findFirst({ where: { id, ownerId: user.id } });
    if (!lecture) return reply.code(404).send({ error: "Lecture not found" });

    return handleBoardPhotoUpload(user.id, lecture.notebookId, lecture.id, req, reply);
  });

  // ── Capture board photo directly into any notebook ────────────────────
  app.post("/notebooks/:id/sources/board-photo", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;

    const notebook = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    return handleBoardPhotoUpload(user.id, notebook.id, undefined, req, reply);
  });

  // ── Finish lecture: stitch, save sources, auto-extract, enqueue Studio ─
  app.post("/lectures/:id/finish", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const lecture = await prisma.lectureSession.findFirst({
      where: { id, ownerId: user.id },
      include: { chunks: { orderBy: { sequence: "asc" } } },
    });
    if (!lecture) return reply.code(404).send({ error: "Lecture not found" });

    const parsed = FinishLectureSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid finish payload" });
    }

    const body = parsed.data ?? {};
    const now = new Date();
    const finalTitle = body.title ? sanitizeFilenameSegment(body.title) : lecture.title;
    const notebookTitle = formatLectureNotebookTitle(finalTitle, lecture.startedAt, lecture.timezone);
    const autoPackages = body.autoPackages
      ? filterAutoPackages(body.autoPackages)
      : filterAutoPackages(safeParseJson<string[]>(lecture.autoPackagesJson, [...DEFAULT_AUTO_PACKAGES]));

    await prisma.lectureSession.update({
      where: { id: lecture.id },
      data: {
        title: finalTitle,
        status: "processing",
        stitchStatus: "stitching",
        endedAt: now,
        autoPackagesJson: JSON.stringify(autoPackages),
      },
    });

    const stitched = stitchLectureChunks(
      lecture.chunks.map((c) => ({
        sequence: c.sequence,
        startOffsetSec: c.startOffsetSec,
        durationSec: c.durationSec,
        overlapSec: c.overlapSec,
        transcriptText: c.transcriptText ?? "",
        language: c.language,
      }))
    );

    // Fallback to browser live Web Speech API transcript when server chunks haven't produced text yet
    const sanitizedLiveTranscript =
      !stitched.text.trim() && body.liveTranscript?.trim() ? sanitizeText(body.liveTranscript) : "";
    const usedLiveTranscriptFallback = sanitizedLiveTranscript.length > 0;

    const finalTranscriptText = usedLiveTranscriptFallback ? sanitizedLiveTranscript : stitched.text;
    const finalPlainText = usedLiveTranscriptFallback
      ? sanitizedLiveTranscript.replace(/^\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/gm, "").trim()
      : stitched.plainText;
    const finalWordCount = usedLiveTranscriptFallback ? countWords(finalPlainText) : stitched.wordCount;
    const finalSegments = usedLiveTranscriptFallback
      ? sanitizedLiveTranscript
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const match = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.*)$/.exec(line);
            const timestampLabel = match ? `[${match[1]}]` : "[00:00]";
            const timestampSec = match ? parseTimestampToSeconds(match[1]) ?? 0 : 0;
            const text = (match ? match[2] : line).trim();
            return { timestampLabel, timestampSec, speaker: null as string | null, text };
          })
          .filter((seg) => seg.text.length > 0)
      : stitched.segments;

    const chunkDurationMax = lecture.chunks.reduce(
      (max, c) => Math.max(max, c.startOffsetSec + c.durationSec),
      0
    );
    const durationSec = Math.max(
      body.durationSec !== undefined ? Math.floor(body.durationSec) : 0,
      chunkDurationMax,
      lecture.durationSec
    );

    const transcriptTitle = `${finalTitle} (Transcript)`;
    const existingTranscript = await prisma.source.findFirst({
      where: { notebookId: lecture.notebookId, type: "lecture_transcript" },
    });

    const transcriptSource = existingTranscript
      ? await prisma.source.update({
          where: { id: existingTranscript.id },
          data: {
            title: transcriptTitle,
            status: "ready",
            extractedText: finalTranscriptText,
            wordCount: finalWordCount,
            durationSec,
            summary: finalPlainText.slice(0, 280) || "Lecture transcript saved.",
            topicsJson: JSON.stringify(stitched.languages),
            error: null,
          },
        })
      : await prisma.source.create({
          data: {
            notebookId: lecture.notebookId,
            type: "lecture_transcript",
            title: transcriptTitle,
            selected: true,
            status: "ready",
            extractedText: finalTranscriptText,
            wordCount: finalWordCount,
            durationSec,
            summary: finalPlainText.slice(0, 280) || "Lecture transcript saved.",
            topicsJson: JSON.stringify(stitched.languages),
          },
        });

    if (finalTranscriptText.trim()) {
      await rechunkSourceWithTimestamps(transcriptSource.id, lecture.notebookId, finalTranscriptText);
    }

    const boardSources = await prisma.source.findMany({
      where: { notebookId: lecture.notebookId, type: "board_photo" },
      orderBy: [{ lectureTimestampSec: "asc" }, { createdAt: "asc" }],
    });

    const extractions = await generateLectureExtractions({
      userId: user.id,
      notebookId: lecture.notebookId,
      transcriptSourceId: transcriptSource.id,
      transcriptTitle,
      transcriptText: finalTranscriptText,
      boardSources,
      segments: finalSegments,
    });

    const queuedArtifacts: Array<{ id: string; type: string; subtype: string | null; title: string; jobId: string }> = [];
    for (const pkg of autoPackages) {
      const spec = PACKAGE_TO_ARTIFACT[pkg];
      if (!spec) continue;
      const artifact = await prisma.studioArtifact.create({
        data: {
          notebookId: lecture.notebookId,
          type: spec.type,
          subtype: spec.subtype ?? null,
          title: `${finalTitle} — ${spec.title}`,
          status: "queued",
          optionsJson: JSON.stringify({
            source: "lecture_finish",
            lectureSessionId: lecture.id,
            ...(spec.subtype ? { subtype: spec.subtype } : {}),
            ...(stitched.languages[0] ? { language: stitched.languages[0] } : {}),
          }),
        },
      });
      const job = await jobQueue.enqueue({
        userId: user.id,
        notebookId: lecture.notebookId,
        type: "studio.generate",
        payload: { artifactId: artifact.id, type: spec.type },
      });
      queuedArtifacts.push({
        id: artifact.id,
        type: artifact.type,
        subtype: artifact.subtype,
        title: artifact.title,
        jobId: job.id,
      });
    }

    const notebook = await prisma.notebook.update({
      where: { id: lecture.notebookId },
      data: {
        title: notebookTitle,
        durationSec,
        languagesJson: JSON.stringify(stitched.languages),
      },
    });

    const finishedLecture = await prisma.lectureSession.update({
      where: { id: lecture.id },
      data: {
        status: "ready",
        stitchStatus: "completed",
        durationSec,
        extractionsJson: JSON.stringify(extractions),
      },
    });

    logger.info(
      {
        lectureSessionId: lecture.id,
        notebookId: lecture.notebookId,
        wordCount: finalWordCount,
        usedLiveTranscriptFallback,
        boardPhotoCount: boardSources.length,
        queuedArtifactsCount: queuedArtifacts.length,
      },
      "lecture.finished"
    );

    return {
      lecture: {
        ...finishedLecture,
        autoPackages,
        extractions,
      },
      notebook,
      transcriptSource: {
        id: transcriptSource.id,
        title: transcriptSource.title,
        type: transcriptSource.type,
        status: transcriptSource.status,
        wordCount: transcriptSource.wordCount,
        durationSec: transcriptSource.durationSec,
      },
      overlapMatches: stitched.overlapMatches,
      boardPhotoCount: boardSources.length,
      extractions,
      queuedArtifacts,
    };
  });

  // ── Board Snapshots gallery ───────────────────────────────────────────
  app.get("/notebooks/:id/board-snapshots", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;

    const notebook = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    const sources = await prisma.source.findMany({
      where: { notebookId, type: "board_photo" },
      orderBy: [{ lectureTimestampSec: "asc" }, { createdAt: "asc" }],
    });

    return {
      snapshots: sources.map(serializeBoardSnapshot),
    };
  });

  // ── Correct extracted OCR text before regenerating ────────────────────
  app.patch("/board-snapshots/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;

    const existing = await prisma.source.findFirst({
      where: { id, type: "board_photo", notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Board snapshot not found" });

    const parsed = UpdateBoardSnapshotSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid snapshot update payload" });
    }

    const currentSections = parseBoardSnapshotSections(existing.extractedText);
    let nextExtractedText = existing.extractedText ?? "";

    if (parsed.data.extractedText !== undefined) {
      nextExtractedText = sanitizeText(parsed.data.extractedText);
    } else if (
      parsed.data.text !== undefined ||
      parsed.data.equationsLatex !== undefined ||
      parsed.data.diagramDescriptions !== undefined
    ) {
      nextExtractedText = formatBoardSnapshotText(
        {
          text: parsed.data.text !== undefined ? sanitizeText(parsed.data.text) : currentSections.text,
          equationsLatex: parsed.data.equationsLatex ?? currentSections.equationsLatex,
          diagramDescriptions: parsed.data.diagramDescriptions ?? currentSections.diagramDescriptions,
        },
        existing.lectureTimestampSec
      );
    }

    const nextWordCount = countWords(nextExtractedText);
    const updated = await prisma.source.update({
      where: { id },
      data: {
        ...(parsed.data.title !== undefined ? { title: sanitizeFilenameSegment(parsed.data.title).slice(0, 240) } : {}),
        extractedText: nextExtractedText,
        wordCount: nextWordCount,
      },
    });

    if (
      parsed.data.extractedText !== undefined ||
      parsed.data.text !== undefined ||
      parsed.data.equationsLatex !== undefined ||
      parsed.data.diagramDescriptions !== undefined
    ) {
      await rechunkSourceWithTimestamps(updated.id, updated.notebookId, nextExtractedText, updated.lectureTimestampSec);
    }

    logger.info({ sourceId: updated.id, notebookId: updated.notebookId, wordCount: nextWordCount }, "lecture.board_snapshot_updated");

    return {
      snapshot: serializeBoardSnapshot(updated),
    };
  });
}
