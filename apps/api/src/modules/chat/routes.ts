import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { requireUser } from "../auth/routes.js";
import { chunkForStreaming, estimateChatSeconds, runRagChat, type Citation } from "./rag.js";

const ChatStreamSchema = z.object({
  message: z.string().trim().min(1, "Message is required").max(8000),
});

const SaveNoteSchema = z.object({
  messageId: z.string().trim().min(1, "messageId is required"),
  title: z.string().trim().min(1).max(200).optional(),
});

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const val = JSON.parse(raw) as unknown;
    return Array.isArray(val) ? (val as T[]) : [];
  } catch {
    return [];
  }
}

function formatMessage(row: {
  id: string;
  notebookId: string;
  role: string;
  content: string | null;
  citationsJson: string | null;
  followUpsJson: string | null;
  usageId: string | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    notebookId: row.notebookId,
    role: row.role,
    content: row.content ?? "",
    citations: parseJsonArray<Citation>(row.citationsJson),
    followUps: parseJsonArray<string>(row.followUpsJson),
    usageId: row.usageId,
    createdAt: row.createdAt,
  };
}

function writeSse(
  res: { write: (chunk: string) => unknown; writableEnded?: boolean; destroyed?: boolean },
  event: string,
  data: unknown
) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function getNotebookWordCount(notebookId: string): Promise<number> {
  try {
    if (typeof prisma.source?.aggregate === "function") {
      const agg = await prisma.source.aggregate({
        where: { notebookId, selected: true, status: { not: "purged" }, purgedAt: null },
        _sum: { wordCount: true },
      });
      return agg._sum?.wordCount ?? 0;
    }
  } catch {
    // Default to 0 when aggregate is unavailable
  }
  return 0;
}

function deriveNoteTitle(content: string): string {
  const firstLine = content
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim())
    .find(Boolean);
  if (!firstLine) return "Saved answer";
  return firstLine.length > 72 ? `${firstLine.slice(0, 69).trimEnd()}…` : firstLine;
}

export async function chatRoutes(app: FastifyInstance) {
  // List conversation history for a notebook
  app.get("/notebooks/:id/chat", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const notebook = await prisma.notebook.findFirst({
      where: { id: notebookId, ownerId: user.id },
      select: { id: true },
    });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    const rows = await prisma.chatMessage.findMany({
      where: { notebookId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });

    return { messages: rows.map(formatMessage) };
  });

  // Clear conversation history for a notebook
  app.delete("/notebooks/:id/chat", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const notebook = await prisma.notebook.findFirst({
      where: { id: notebookId, ownerId: user.id },
      select: { id: true },
    });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    const result = await prisma.chatMessage.deleteMany({ where: { notebookId } });
    logger.info({ userId: user.id, notebookId, deleted: result.count }, "chat.history_cleared");
    return { ok: true, deleted: result.count };
  });

  // Streaming grounded RAG chat endpoint (SSE)
  app.post("/notebooks/:id/chat/stream", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;

    const parsed = ChatStreamSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid message" });
    }

    const notebook = await prisma.notebook.findFirst({
      where: { id: notebookId, ownerId: user.id },
      select: { id: true, chatConfigJson: true },
    });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    const userQuestion = parsed.data.message;

    // Fetch recent history and selected word count in parallel prior to opening the stream
    const [recentHistory, sourceWords] = await Promise.all([
      prisma.chatMessage.findMany({
        where: { notebookId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 8,
        select: { role: true, content: true },
      }),
      getNotebookWordCount(notebookId),
    ]);
    recentHistory.reverse();

    // Persist the user message first
    await prisma.chatMessage.create({
      data: {
        notebookId,
        role: "user",
        content: userQuestion,
      },
    });

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.flushHeaders?.();

    writeSse(reply.raw, "status", {
      stage: "searching",
      etaSeconds: estimateChatSeconds(sourceWords),
    });

    try {
      const result = await runRagChat({
        userId: user.id,
        notebookId,
        query: userQuestion,
        chatConfigJson: notebook.chatConfigJson,
        history: recentHistory,
        onStatus: (status) => {
          writeSse(reply.raw, "status", status);
        },
      });

      const deltas = chunkForStreaming(result.answer);
      for (const delta of deltas) {
        writeSse(reply.raw, "token", { delta });
      }

      writeSse(reply.raw, "citations", { citations: result.citations });
      writeSse(reply.raw, "followups", { followUps: result.followUps });

      const assistantRow = await prisma.chatMessage.create({
        data: {
          notebookId,
          role: "assistant",
          content: result.answer,
          citationsJson: JSON.stringify(result.citations),
          followUpsJson: JSON.stringify(result.followUps),
        },
      });

      logger.info(
        {
          userId: user.id,
          notebookId,
          mode: result.mode,
          retrievalMethod: result.retrievalMethod,
          sourceCount: result.sourceCount,
          citationCount: result.citations.length,
          provider: result.provider,
          model: result.model,
        },
        "chat.answered"
      );

      writeSse(reply.raw, "done", {
        message: formatMessage(assistantRow),
        mode: result.mode,
        retrievalMethod: result.retrievalMethod,
        sourceCount: result.sourceCount,
        totalTokens: result.totalTokens,
        provider: result.provider,
        model: result.model,
      });
    } catch (err) {
      const message = (err as Error)?.message || "Failed to generate response";
      logger.warn({ userId: user.id, notebookId, err: message }, "chat.stream_failed");
      writeSse(reply.raw, "error", { error: message });
    } finally {
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  // Save an assistant message as a Note in the notebook
  app.post("/notebooks/:id/chat/save-note", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;

    const parsed = SaveNoteSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid input" });
    }

    const notebook = await prisma.notebook.findFirst({
      where: { id: notebookId, ownerId: user.id },
      select: { id: true },
    });
    if (!notebook) return reply.code(404).send({ error: "Notebook not found" });

    const message = await prisma.chatMessage.findFirst({
      where: {
        id: parsed.data.messageId,
        notebookId,
        role: "assistant",
      },
    });
    if (!message) return reply.code(404).send({ error: "Assistant message not found" });

    const content = message.content ?? "";
    const title = parsed.data.title ?? deriveNoteTitle(content);

    const note = await prisma.note.create({
      data: {
        notebookId,
        title,
        content,
      },
    });

    return reply.code(201).send({ note });
  });
}
