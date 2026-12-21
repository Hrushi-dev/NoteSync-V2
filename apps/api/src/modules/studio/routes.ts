import type { FastifyInstance } from "fastify";
import { blobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { jobQueue } from "../../queue/jobQueue.js";
import { requireUser } from "../auth/routes.js";
import { generateCoreArtifact, loadNotebookSourcesForStudio } from "./coreGenerators.js";
import { exportStructuredArtifact } from "./exporters.js";
import {
  defaultFormatsForType,
  defaultTitleForType,
  DOWNLOAD_FORMATS,
  InteractiveArtifactSchema,
  isCoreStudioType,
  isMediaStudioType,
  isValidStudioType,
  RenameArtifactSchema,
  StudioGenerateOptionsSchema,
  type InteractiveHookFn,
  type MediaGeneratorFn,
  type MediaStudioType,
  type StudioGenerateOptions,
  type StudioGenerationContext,
} from "./types.js";

// ── Pluggable Media & Interactive Registry ─────────────────────

const mediaGenerators = new Map<MediaStudioType, MediaGeneratorFn>();
const interactiveHooks = new Map<string, InteractiveHookFn>();

export function registerMediaGenerator(type: MediaStudioType, fn: MediaGeneratorFn): void {
  mediaGenerators.set(type, fn);
}

export function getMediaGenerator(type: string): MediaGeneratorFn | undefined {
  if (!isMediaStudioType(type)) return undefined;
  return mediaGenerators.get(type);
}

export function clearMediaGenerators(): void {
  mediaGenerators.clear();
}

export function registerInteractiveHook(type: string, fn: InteractiveHookFn): void {
  interactiveHooks.set(type, fn);
}

export function getInteractiveHook(type: string): InteractiveHookFn | undefined {
  return interactiveHooks.get(type);
}

export function clearInteractiveHooks(): void {
  interactiveHooks.clear();
}

// ── Duration Estimates ─────────────────────────────────────────

const BASE_STUDIO_SECONDS: Record<string, number> = {
  mind_map: 25,
  flashcards: 20,
  quiz: 25,
  report: 35,
  slides: 45,
  infographic: 40,
  site: 35,
  comic: 70,
  audio: 90,
  video: 180,
};

export function estimateStudioSeconds(type: string, wordCount = 0): number {
  const base = BASE_STUDIO_SECONDS[type] ?? 30;
  const words = Math.max(0, Number.isFinite(wordCount) ? wordCount : 0);
  const scale = 1 + Math.min(0.6, Math.max(0, words - 5_000) / 100_000);
  return Math.round(base * scale);
}

async function getNotebookSelectedWordCount(notebookId: string): Promise<number> {
  try {
    if (typeof prisma.source?.aggregate === "function") {
      const agg = await prisma.source.aggregate({
        where: { notebookId, selected: true, status: { not: "purged" }, purgedAt: null },
        _sum: { wordCount: true },
      });
      return agg._sum?.wordCount ?? 0;
    }
  } catch {
    // Gracefully default to 0 if aggregate fails
  }
  return 0;
}

// ── Serialization Helpers ──────────────────────────────────────

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function serializeArtifact(
  row: {
    id: string;
    notebookId: string;
    type: string;
    subtype: string | null;
    title: string;
    status: string;
    optionsJson: string;
    blobKeysJson: string | null;
    contentJson: string | null;
    driveFileIdsJson: string | null;
    error: string | null;
    createdAt: Date;
    updatedAt: Date;
    purgedAt: Date | null;
  },
  includeContent: boolean,
  wordCount = 0
) {
  const isPurged = row.status === "purged" || row.purgedAt !== null;
  const blobKeys = isPurged ? [] : safeJsonParse<string[]>(row.blobKeysJson, []);
  const contentMeta = !isPurged
    ? safeJsonParse<{ provider?: string; model?: string } | null>(row.contentJson, null)
    : null;
  const content =
    !isPurged && includeContent ? safeJsonParse<Record<string, unknown> | null>(row.contentJson, null) : null;

  return {
    id: row.id,
    notebookId: row.notebookId,
    type: row.type,
    subtype: row.subtype,
    title: row.title,
    status: row.status,
    options: safeJsonParse<Record<string, unknown>>(row.optionsJson, {}),
    ...(includeContent ? { content } : {}),
    provider: contentMeta?.provider ?? null,
    model: contentMeta?.model ?? null,
    hasBlobs: blobKeys.length > 0,
    availableFormats: isPurged || row.status !== "ready" ? [] : defaultFormatsForType(row.type),
    estimatedSeconds: estimateStudioSeconds(row.type, wordCount),
    driveFileIds: safeJsonParse<string[] | null>(row.driveFileIdsJson, null),
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    purgedAt: row.purgedAt,
  };
}

function sanitizeDownloadFilename(title: string, ext: string): string {
  const base = title
    .replace(/[^a-zA-Z0-9._ -]+/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .slice(0, 80);
  return `${base || "artifact"}.${ext}`;
}

function mimeTypeForMediaExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case "mp3":
      return "audio/mpeg";
    case "mp4":
      return "video/mp4";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "png":
      return "image/png";
    case "svg":
      return "image/svg+xml; charset=utf-8";
    case "html":
      return "text/html; charset=utf-8";
    case "wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

async function deleteBlobKeys(blobKeysJson: string | null): Promise<number> {
  const keys = safeJsonParse<string[]>(blobKeysJson, []);
  let deleted = 0;
  for (const key of keys) {
    if (await blobStore.delete(key).catch(() => false)) {
      deleted++;
    }
  }
  return deleted;
}

// ── Background Job Handler ─────────────────────────────────────

export async function runStudioGenerationJob(params: {
  userId: string;
  notebookId: string;
  artifactId: string;
  updateProgress?: (progress: number, stage: string) => Promise<void>;
}): Promise<Record<string, unknown>> {
  const artifact = await prisma.studioArtifact.findUnique({ where: { id: params.artifactId } });
  if (!artifact) throw new Error(`Studio artifact ${params.artifactId} not found`);
  if (artifact.status === "purged" || artifact.purgedAt) {
    throw new Error("Cannot generate content for a purged artifact");
  }

  await prisma.studioArtifact.update({
    where: { id: artifact.id },
    data: { status: "generating", error: null },
  });
  await params.updateProgress?.(10, "loading_sources");

  try {
    const options = StudioGenerateOptionsSchema.parse(
      safeJsonParse<Record<string, unknown>>(artifact.optionsJson, {})
    );
    const { sources, sourcesPrompt } = await loadNotebookSourcesForStudio(params.notebookId);

    const ctx: StudioGenerationContext = {
      userId: params.userId,
      notebookId: params.notebookId,
      artifactId: artifact.id,
      title: artifact.title,
      options,
      sources,
      sourcesPrompt,
      updateProgress: params.updateProgress,
    };

    let contentJson: Record<string, unknown>;
    let blobKeys: string[] = [];

    if (isCoreStudioType(artifact.type)) {
      const generated = await generateCoreArtifact(artifact.type, ctx);
      contentJson = generated as unknown as Record<string, unknown>;
    } else if (isMediaStudioType(artifact.type)) {
      const handler = getMediaGenerator(artifact.type);
      if (!handler) {
        throw new Error(`Media generator for "${artifact.type}" is not registered`);
      }
      const result = await handler(ctx);
      contentJson = {
        ...result.contentJson,
        downloadMimeType: result.downloadMimeType,
        downloadExt: result.downloadExt,
      };
      blobKeys = result.blobKeys;
    } else {
      throw new Error(`Unsupported studio artifact type: ${artifact.type}`);
    }

    await prisma.studioArtifact.update({
      where: { id: artifact.id },
      data: {
        status: "ready",
        contentJson: JSON.stringify(contentJson),
        blobKeysJson: blobKeys.length > 0 ? JSON.stringify(blobKeys) : null,
        error: null,
      },
    });
    await params.updateProgress?.(100, "ready");
    logger.info(
      { artifactId: artifact.id, notebookId: params.notebookId, type: artifact.type, blobs: blobKeys.length },
      "studio.artifact_ready"
    );

    return { artifactId: artifact.id, type: artifact.type, status: "ready" };
  } catch (err) {
    const message = (err as Error).message || "Studio generation failed";
    await prisma.studioArtifact.update({
      where: { id: artifact.id },
      data: { status: "failed", error: message },
    });
    logger.warn(
      { artifactId: artifact.id, notebookId: params.notebookId, type: artifact.type, err: message },
      "studio.artifact_failed"
    );
    throw err;
  }
}

export function registerCoreStudioJobs(): void {
  jobQueue.register("studio.generate", async (job) => {
    const artifactId = String(job.payload.artifactId ?? "");
    if (!artifactId || !job.notebookId) {
      throw new Error("Missing artifactId or notebookId");
    }
    return runStudioGenerationJob({
      userId: job.userId,
      notebookId: job.notebookId,
      artifactId,
      updateProgress: job.updateProgress,
    });
  });
}

// ── Fastify Routes ─────────────────────────────────────────────

export async function studioRoutes(app: FastifyInstance): Promise<void> {
  app.get("/notebooks/:id/studio", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const [rows, wordCount] = await Promise.all([
      prisma.studioArtifact.findMany({
        where: { notebookId, status: { not: "purged" }, purgedAt: null },
        orderBy: { createdAt: "desc" },
      }),
      getNotebookSelectedWordCount(notebookId),
    ]);

    return {
      artifacts: rows.map((row) => serializeArtifact(row, false, wordCount)),
    };
  });

  app.get("/studio/:artifactId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const artifactId = (req.params as { artifactId: string }).artifactId;
    const row = await prisma.studioArtifact.findFirst({
      where: { id: artifactId, notebook: { ownerId: user.id } },
    });
    if (!row) return reply.code(404).send({ error: "Studio artifact not found" });
    const wordCount = await getNotebookSelectedWordCount(row.notebookId);
    return { artifact: serializeArtifact(row, true, wordCount) };
  });

  app.patch("/studio/:artifactId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const artifactId = (req.params as { artifactId: string }).artifactId;
    const existing = await prisma.studioArtifact.findFirst({
      where: { id: artifactId, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Studio artifact not found" });

    const parsed = RenameArtifactSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid title" });
    }

    const updated = await prisma.studioArtifact.update({
      where: { id: artifactId },
      data: { title: parsed.data.title },
    });
    return { artifact: serializeArtifact(updated, false) };
  });

  app.delete("/studio/:artifactId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const artifactId = (req.params as { artifactId: string }).artifactId;
    const existing = await prisma.studioArtifact.findFirst({
      where: { id: artifactId, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Studio artifact not found" });

    const deletedBlobs = await deleteBlobKeys(existing.blobKeysJson);
    await prisma.$transaction([
      prisma.deletionLog.create({
        data: {
          entityType: "artifact",
          entityId: artifactId,
          notebookId: existing.notebookId,
          reason: "user_purge",
        },
      }),
      prisma.studioArtifact.delete({ where: { id: artifactId } }),
    ]);

    return { ok: true, deletedBlobs };
  });

  app.post("/notebooks/:id/studio/:type/generate", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id: notebookId, type } = req.params as { id: string; type: string };
    if (!isValidStudioType(type)) {
      return reply.code(400).send({ error: `Unsupported studio artifact type: ${type}` });
    }

    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = StudioGenerateOptionsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid options" });
    }
    const opts: StudioGenerateOptions = parsed.data;
    const title = opts.title?.trim() || defaultTitleForType(type, opts.subtype);

    const artifact = await prisma.studioArtifact.create({
      data: {
        notebookId,
        type,
        subtype: opts.subtype ?? null,
        title,
        status: "queued",
        optionsJson: JSON.stringify(opts),
      },
    });

    const [job, wordCount] = await Promise.all([
      jobQueue.enqueue({
        userId: user.id,
        notebookId,
        type: "studio.generate",
        payload: { artifactId: artifact.id },
      }),
      getNotebookSelectedWordCount(notebookId),
    ]);

    return reply.code(201).send({
      artifact: serializeArtifact(artifact, false, wordCount),
      job: { id: job.id, type: job.type, status: job.status, progress: job.progress, stage: job.stage },
    });
  });

  app.post("/studio/:artifactId/regenerate", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const artifactId = (req.params as { artifactId: string }).artifactId;
    const existing = await prisma.studioArtifact.findFirst({
      where: { id: artifactId, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Studio artifact not found" });
    if (existing.status === "purged" || existing.purgedAt) {
      return reply.code(409).send({ error: "Cannot regenerate a purged artifact" });
    }

    const prevOptions = safeJsonParse<Record<string, unknown>>(existing.optionsJson, {});
    const incomingBody = (req.body ?? {}) as Record<string, unknown>;
    const mergedParsed = StudioGenerateOptionsSchema.safeParse({ ...prevOptions, ...incomingBody });
    if (!mergedParsed.success) {
      return reply.code(400).send({ error: mergedParsed.error.issues[0]?.message ?? "Invalid options" });
    }

    await deleteBlobKeys(existing.blobKeysJson);

    const opts = mergedParsed.data;
    const updated = await prisma.studioArtifact.update({
      where: { id: artifactId },
      data: {
        title: opts.title?.trim() || existing.title,
        subtype: opts.subtype ?? existing.subtype,
        optionsJson: JSON.stringify(opts),
        blobKeysJson: null,
        contentJson: null,
        status: "queued",
        error: null,
      },
    });

    const [job, wordCount] = await Promise.all([
      jobQueue.enqueue({
        userId: user.id,
        notebookId: existing.notebookId,
        type: "studio.generate",
        payload: { artifactId: existing.id },
      }),
      getNotebookSelectedWordCount(existing.notebookId),
    ]);

    return {
      artifact: serializeArtifact(updated, false, wordCount),
      job: { id: job.id, type: job.type, status: job.status, progress: job.progress, stage: job.stage },
    };
  });

  app.get("/studio/:artifactId/download", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const artifactId = (req.params as { artifactId: string }).artifactId;
    const rawFormat = String((req.query as { format?: string }).format ?? "json").toLowerCase();

    if (!(DOWNLOAD_FORMATS as readonly string[]).includes(rawFormat)) {
      return reply.code(400).send({ error: `Unsupported download format: ${rawFormat}` });
    }

    const row = await prisma.studioArtifact.findFirst({
      where: { id: artifactId, notebook: { ownerId: user.id } },
    });
    if (!row) return reply.code(404).send({ error: "Studio artifact not found" });
    if (row.status === "purged" || row.purgedAt) {
      return reply.code(410).send({ error: "Artifact content has been purged" });
    }
    if (row.status !== "ready" || !row.contentJson) {
      return reply.code(409).send({ error: `Artifact is not ready yet (status: ${row.status})` });
    }

    const content = safeJsonParse<Record<string, unknown>>(row.contentJson, {});
    const blobKeys = safeJsonParse<string[]>(row.blobKeysJson, []);

    // Binary media formats served directly from encrypted blobStore
    if (["mp3", "mp4", "pptx", "png"].includes(rawFormat)) {
      const matchedKey =
        blobKeys.find((k) => k.toLowerCase().includes(`.${rawFormat}.`) || k.toLowerCase().endsWith(`.${rawFormat}`)) ??
        (String(content.downloadExt ?? "").toLowerCase() === rawFormat ? blobKeys[0] : undefined);

      if (!matchedKey) {
        return reply
          .code(404)
          .send({ error: `No "${rawFormat}" binary asset is available for this artifact` });
      }
      const buffer = await blobStore.get(matchedKey);
      const mimeType =
        (typeof content.downloadMimeType === "string" && String(content.downloadExt ?? "").toLowerCase() === rawFormat
          ? content.downloadMimeType
          : undefined) ?? mimeTypeForMediaExt(rawFormat);
      const filename = sanitizeDownloadFilename(row.title, rawFormat);
      return reply
        .header("Content-Type", mimeType)
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .send(buffer);
    }

    const exported = await exportStructuredArtifact(row.type, content, rawFormat);
    if (!exported) {
      return reply
        .code(400)
        .send({ error: `Format "${rawFormat}" is not supported for "${row.type}" artifacts` });
    }

    const filename = sanitizeDownloadFilename(row.title, exported.ext);
    return reply
      .header("Content-Type", exported.mimeType)
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .send(exported.buffer);
  });

  app.post("/studio/:artifactId/interactive", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const artifactId = (req.params as { artifactId: string }).artifactId;
    const parsed = InteractiveArtifactSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Question is required" });
    }

    const row = await prisma.studioArtifact.findFirst({
      where: { id: artifactId, notebook: { ownerId: user.id } },
    });
    if (!row) return reply.code(404).send({ error: "Studio artifact not found" });
    if (row.status === "purged" || row.purgedAt) {
      return reply.code(410).send({ error: "Artifact content has been purged" });
    }

    const hook = getInteractiveHook(row.type);
    if (!hook) {
      return reply.code(501).send({
        error: `Interactive mode is not available for "${row.type}" artifacts yet.`,
      });
    }

    const { sourcesPrompt } = await loadNotebookSourcesForStudio(row.notebookId);
    const artifactContent = safeJsonParse<Record<string, unknown>>(row.contentJson, {});
    const result = await hook({
      artifactId: row.id,
      artifactType: row.type,
      artifactContent,
      sourcesText: sourcesPrompt,
      question: parsed.data.question,
      userId: user.id,
      notebookId: row.notebookId,
    });

    return { ok: true, response: result };
  });
}
