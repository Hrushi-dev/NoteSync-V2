import type { FastifyInstance } from "fastify";
import { TextSourceSchema, UpdateSourceSchema, UrlSourceSchema } from "@notesync/shared";
import { env } from "../../config/env.js";
import { blobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import { assertSafePublicUrl, countWords, sanitizeText } from "../../lib/security.js";
import { jobQueue } from "../../queue/jobQueue.js";
import { requireUser } from "../auth/routes.js";
import { detectSourceType, extractYouTubeVideoId } from "../ingestion/extractors.js";

export async function sourceRoutes(app: FastifyInstance) {
  app.get("/notebooks/:id/sources", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const sources = await prisma.source.findMany({
      where: { notebookId },
      select: {
        id: true,
        notebookId: true,
        type: true,
        title: true,
        originalUrl: true,
        selected: true,
        status: true,
        mimeType: true,
        sizeBytes: true,
        wordCount: true,
        pageCount: true,
        durationSec: true,
        summary: true,
        topicsJson: true,
        lectureTimestampSec: true,
        error: true,
        createdAt: true,
        updatedAt: true,
        purgedAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    return {
      sources: sources.map((s) => ({
        ...s,
        topics: s.topicsJson ? JSON.parse(s.topicsJson) : [],
      })),
    };
  });

  app.get("/sources/:id/view", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const source = await prisma.source.findFirst({
      where: { id, notebook: { ownerId: user.id } },
      include: { chunks: { orderBy: { chunkIndex: "asc" }, select: { id: true, chunkIndex: true, content: true, pageNumber: true, startSec: true, endSec: true } } },
    });
    if (!source) return reply.code(404).send({ error: "Source not found" });
    return {
      source: {
        id: source.id,
        title: source.title,
        type: source.type,
        status: source.status,
        summary: source.summary,
        topics: source.topicsJson ? JSON.parse(source.topicsJson) : [],
        wordCount: source.wordCount,
        pageCount: source.pageCount,
        extractedText: source.extractedText,
        originalUrl: source.originalUrl,
        chunks: source.chunks,
      },
    };
  });

  app.patch("/sources/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const existing = await prisma.source.findFirst({
      where: { id, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Source not found" });
    const parsed = UpdateSourceSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });

    const updated = await prisma.source.update({
      where: { id },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.selected !== undefined ? { selected: parsed.data.selected } : {}),
        ...(parsed.data.extractedText !== undefined
          ? { extractedText: sanitizeText(parsed.data.extractedText), wordCount: countWords(parsed.data.extractedText) }
          : {}),
      },
    });
    return { source: updated };
  });

  app.delete("/sources/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const existing = await prisma.source.findFirst({
      where: { id, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Source not found" });
    if (existing.blobKey) await blobStore.delete(existing.blobKey).catch(() => {});
    await prisma.deletionLog.create({
      data: { entityType: "source", entityId: id, notebookId: existing.notebookId, reason: "user_purge" },
    });
    await prisma.source.delete({ where: { id } });
    return { ok: true };
  });

  // ── Upload file(s) ────────────────────────────────────────────
  app.post("/notebooks/:id/sources/upload", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const count = await prisma.source.count({ where: { notebookId } });
    if (count >= env.MAX_SOURCES_PER_NOTEBOOK) {
      return reply.code(400).send({ error: `Maximum ${env.MAX_SOURCES_PER_NOTEBOOK} sources per notebook` });
    }

    const parts = req.files();
    const created = [];
    for await (const part of parts) {
      const buffer = await part.toBuffer();
      const filename = part.filename || "uploaded-file.txt";
      const type = detectSourceType(filename, part.mimetype);
      const ext = filename.includes(".") ? filename.split(".").pop() || "bin" : "bin";
      const blobKey = await blobStore.put(`nb_${notebookId}`, buffer, ext);

      const source = await prisma.source.create({
        data: {
          notebookId,
          type,
          title: filename.slice(0, 240),
          blobKey,
          mimeType: part.mimetype,
          sizeBytes: buffer.length,
          status: "queued",
        },
      });
      await jobQueue.enqueue({
        userId: user.id,
        notebookId,
        type: "source.ingest",
        payload: { sourceId: source.id },
      });
      created.push(source);
    }

    if (created.length === 0) return reply.code(400).send({ error: "No file uploaded" });
    return reply.code(201).send({ sources: created });
  });

  // ── Website URL ───────────────────────────────────────────────
  app.post("/notebooks/:id/sources/url", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = UrlSourceSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    try {
      await assertSafePublicUrl(parsed.data.url);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    const source = await prisma.source.create({
      data: {
        notebookId,
        type: "url",
        title: parsed.data.title || parsed.data.url.slice(0, 200),
        originalUrl: parsed.data.url,
        status: "queued",
      },
    });
    await jobQueue.enqueue({
      userId: user.id,
      notebookId,
      type: "source.ingest",
      payload: { sourceId: source.id },
    });
    return reply.code(201).send({ source });
  });

  // ── YouTube URL ───────────────────────────────────────────────
  app.post("/notebooks/:id/sources/youtube", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = UrlSourceSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const videoId = extractYouTubeVideoId(parsed.data.url);
    if (!videoId) return reply.code(400).send({ error: "Invalid YouTube URL" });

    const source = await prisma.source.create({
      data: {
        notebookId,
        type: "youtube",
        title: parsed.data.title || `YouTube (${videoId})`,
        originalUrl: parsed.data.url,
        extractedText: `[YouTube video "${videoId}" added. Transcript fetching and Gemini audio-transcription fallback are scheduled.]`,
        status: "queued",
      },
    });
    await jobQueue.enqueue({
      userId: user.id,
      notebookId,
      type: "source.ingest",
      payload: { sourceId: source.id },
    });
    return reply.code(201).send({ source });
  });

  // ── Pasted Text ───────────────────────────────────────────────
  app.post("/notebooks/:id/sources/text", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = TextSourceSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const text = sanitizeText(parsed.data.text);
    const source = await prisma.source.create({
      data: {
        notebookId,
        type: "text",
        title: parsed.data.title.trim(),
        extractedText: text,
        wordCount: countWords(text),
        status: "queued",
      },
    });
    await jobQueue.enqueue({
      userId: user.id,
      notebookId,
      type: "source.ingest",
      payload: { sourceId: source.id },
    });
    return reply.code(201).send({ source });
  });
}
