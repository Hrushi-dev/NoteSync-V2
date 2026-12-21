import type { FastifyInstance } from "fastify";
import { CreateNotebookSchema, UpdateNotebookSchema } from "@notesync/shared";
import { blobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import {
  deleteNotebookMetaFromFirestore,
  syncDeletionLogToFirestore,
  syncNotebookMetaToFirestore,
} from "../../lib/firebaseAdmin.js";
import { countWords } from "../../lib/security.js";
import { jobQueue } from "../../queue/jobQueue.js";
import { requireUser } from "../auth/routes.js";

export async function notebookRoutes(app: FastifyInstance) {
  app.get("/notebooks", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const q = ((req.query as { q?: string }).q ?? "").trim();
    const notebooks = await prisma.notebook.findMany({
      where: {
        ownerId: user.id,
        ...(q ? { title: { contains: q } } : {}),
      },
      include: {
        _count: { select: { sources: true, notes: true, studioArtifacts: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    return {
      notebooks: notebooks.map((n) => ({
        ...n,
        chatConfig: JSON.parse(n.chatConfigJson || "{}"),
      })),
    };
  });

  app.post("/notebooks", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = CreateNotebookSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const settings = await prisma.userSettings.findUnique({ where: { userId: user.id } });
    const notebook = await prisma.notebook.create({
      data: {
        ownerId: user.id,
        title: parsed.data.title.trim(),
        type: parsed.data.type,
        retentionMode: settings?.retentionMode ?? "zero",
      },
      include: { _count: { select: { sources: true, notes: true, studioArtifacts: true } } },
    });
    if (user.firebaseUid) {
      void syncNotebookMetaToFirestore({ ...notebook, ownerFirebaseUid: user.firebaseUid });
    }
    return reply.code(201).send({
      notebook: { ...notebook, chatConfig: JSON.parse(notebook.chatConfigJson || "{}") },
    });
  });

  app.get("/notebooks/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const notebook = await prisma.notebook.findFirst({
      where: { id, ownerId: user.id },
      include: {
        _count: { select: { sources: true, notes: true, studioArtifacts: true, messages: true } },
      },
    });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });
    return {
      notebook: { ...notebook, chatConfig: JSON.parse(notebook.chatConfigJson || "{}") },
    };
  });

  app.patch("/notebooks/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const existing = await prisma.notebook.findFirst({ where: { id, ownerId: user.id } });
    if (!existing) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = UpdateNotebookSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const currentChat = JSON.parse(existing.chatConfigJson || "{}");
    const updated = await prisma.notebook.update({
      where: { id },
      data: {
        ...(parsed.data.title ? { title: parsed.data.title.trim() } : {}),
        ...(parsed.data.retentionMode ? { retentionMode: parsed.data.retentionMode } : {}),
        ...(parsed.data.chatConfig
          ? { chatConfigJson: JSON.stringify({ ...currentChat, ...parsed.data.chatConfig }) }
          : {}),
      },
    });
    if (user.firebaseUid) {
      void syncNotebookMetaToFirestore({ ...updated, ownerFirebaseUid: user.firebaseUid });
    }
    return { notebook: { ...updated, chatConfig: JSON.parse(updated.chatConfigJson || "{}") } };
  });

  app.delete("/notebooks/:id", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const existing = await prisma.notebook.findFirst({
      where: { id, ownerId: user.id },
      include: { sources: { select: { id: true, blobKey: true } } },
    });
    if (!existing) return reply.code(404).send({ error: "Notebook not found" });

    for (const s of existing.sources) {
      if (s.blobKey) await blobStore.delete(s.blobKey).catch(() => {});
    }
    const delLog = await prisma.deletionLog.create({
      data: { entityType: "notebook", entityId: id, notebookId: id, reason: "user_purge" },
    });
    await prisma.notebook.delete({ where: { id } });
    if (user.firebaseUid) {
      void deleteNotebookMetaFromFirestore(id);
      void syncDeletionLogToFirestore({ ...delLog, ownerFirebaseUid: user.firebaseUid });
    }
    return { ok: true };
  });

  app.post("/notebooks/:id/duplicate", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const original = await prisma.notebook.findFirst({
      where: { id, ownerId: user.id },
      include: { notes: true },
    });
    if (!original) return reply.code(404).send({ error: "Notebook not found" });
    const copy = await prisma.notebook.create({
      data: {
        ownerId: user.id,
        title: `${original.title} (Copy)`,
        type: original.type,
        retentionMode: original.retentionMode,
        chatConfigJson: original.chatConfigJson,
        notes: {
          create: original.notes.map((n) => ({ title: n.title, content: n.content })),
        },
      },
      include: { _count: { select: { sources: true, notes: true, studioArtifacts: true } } },
    });
    return reply.code(201).send({ notebook: { ...copy, chatConfig: JSON.parse(copy.chatConfigJson || "{}") } });
  });

  /** "Delete everything now" — zero-retention verifiable content purge keeping minimal metadata. */
  app.post("/notebooks/:id/purge", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const id = (req.params as { id: string }).id;
    const notebook = await prisma.notebook.findFirst({
      where: { id, ownerId: user.id },
      include: {
        sources: { select: { id: true, blobKey: true } },
        studioArtifacts: { select: { id: true, blobKeysJson: true } },
      },
    });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    let deletedBlobs = 0;
    for (const s of notebook.sources) {
      if (s.blobKey && (await blobStore.delete(s.blobKey).catch(() => false))) deletedBlobs++;
    }
    for (const a of notebook.studioArtifacts) {
      if (!a.blobKeysJson) continue;
      try {
        const keys = JSON.parse(a.blobKeysJson) as string[];
        for (const k of keys) {
          if (await blobStore.delete(k).catch(() => false)) deletedBlobs++;
        }
      } catch {
        // ignore malformed json
      }
    }

    const purgedAt = new Date();
    const [, , , , , updatedNb, delLog] = await prisma.$transaction([
      prisma.sourceChunk.deleteMany({ where: { notebookId: id } }),
      prisma.source.updateMany({
        where: { notebookId: id },
        data: { blobKey: null, extractedText: null, summary: null, status: "purged", purgedAt },
      }),
      prisma.chatMessage.deleteMany({ where: { notebookId: id } }),
      prisma.note.deleteMany({ where: { notebookId: id } }),
      prisma.studioArtifact.updateMany({
        where: { notebookId: id },
        data: { blobKeysJson: null, contentJson: null, status: "purged", purgedAt },
      }),
      prisma.notebook.update({ where: { id }, data: { contentPurgedAt: purgedAt } }),
      prisma.deletionLog.create({
        data: { entityType: "notebook", entityId: id, notebookId: id, reason: "user_purge" },
      }),
    ]);
    if (user.firebaseUid) {
      void syncNotebookMetaToFirestore({ ...updatedNb, ownerFirebaseUid: user.firebaseUid });
      void syncDeletionLogToFirestore({ ...delLog, ownerFirebaseUid: user.firebaseUid });
    }

    return { ok: true, deletedBlobs, purgedAt: purgedAt.toISOString() };
  });

  // ── Notes ────────────────────────────────────────────────────
  app.get("/notebooks/:id/notes", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });
    const notes = await prisma.note.findMany({ where: { notebookId }, orderBy: { updatedAt: "desc" } });
    return { notes };
  });

  app.post("/notebooks/:id/notes", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });
    const body = (req.body ?? {}) as { title?: string; content?: string };
    const note = await prisma.note.create({
      data: {
        notebookId,
        title: (body.title ?? "Untitled note").slice(0, 200),
        content: body.content ?? "",
      },
    });
    return reply.code(201).send({ note });
  });

  app.patch("/notes/:noteId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const noteId = (req.params as { noteId: string }).noteId;
    const existing = await prisma.note.findFirst({
      where: { id: noteId, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Note not found" });
    const body = (req.body ?? {}) as { title?: string; content?: string };
    const note = await prisma.note.update({
      where: { id: noteId },
      data: {
        ...(body.title !== undefined ? { title: body.title.slice(0, 200) } : {}),
        ...(body.content !== undefined ? { content: body.content } : {}),
      },
    });
    return { note };
  });

  app.delete("/notes/:noteId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const noteId = (req.params as { noteId: string }).noteId;
    const existing = await prisma.note.findFirst({
      where: { id: noteId, notebook: { ownerId: user.id } },
    });
    if (!existing) return reply.code(404).send({ error: "Note not found" });
    await prisma.note.delete({ where: { id: noteId } });
    return { ok: true };
  });

  app.post("/notes/:noteId/promote-to-source", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const noteId = (req.params as { noteId: string }).noteId;
    const note = await prisma.note.findFirst({
      where: { id: noteId, notebook: { ownerId: user.id } },
    });
    if (!note) return reply.code(404).send({ error: "Note not found" });
    const text = note.content ?? "";
    const source = await prisma.source.create({
      data: {
        notebookId: note.notebookId,
        type: "text",
        title: note.title,
        extractedText: text,
        wordCount: countWords(text),
        status: "queued",
      },
    });
    await prisma.note.update({ where: { id: note.id }, data: { sourceId: source.id } });
    await jobQueue.enqueue({
      userId: user.id,
      notebookId: note.notebookId,
      type: "source.ingest",
      payload: { sourceId: source.id },
    });
    return reply.code(201).send({ source });
  });
}
