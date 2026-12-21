import { env } from "../../config/env.js";
import { blobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { embedTexts, generateText } from "../../lib/providers.js";
import { countWords, PROMPT_INJECTION_GUARD, wrapUntrustedSource } from "../../lib/security.js";
import { jobQueue } from "../../queue/jobQueue.js";
import { chunkDocument, extractFromBuffer, extractFromUrl, type ExtractedDocument } from "./extractors.js";

async function summarizeSource(
  userId: string,
  notebookId: string,
  sourceId: string,
  title: string,
  text: string
): Promise<{ summary: string; topics: string[] }> {
  const sample = text.slice(0, 12_000);
  try {
    const res = await generateText({
      userId,
      notebookId,
      task: "summary",
      systemInstruction: `${PROMPT_INJECTION_GUARD} Return concise JSON with keys "summary" (2-3 sentences) and "topics" (array of 3-6 short topic strings).`,
      prompt: `Summarize the following source:\n${wrapUntrustedSource(sourceId, title, sample)}`,
      jsonMode: true,
      temperature: 0.2,
    });
    const cleaned = res.text.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    const parsed = JSON.parse(cleaned) as { summary?: string; topics?: string[] };
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary : sample.slice(0, 260),
      topics: Array.isArray(parsed.topics) ? parsed.topics.slice(0, 6).map(String) : [],
    };
  } catch {
    // Graceful fallback if no AI provider is configured yet
    const firstSentences = sample.replace(/\s+/g, " ").trim().slice(0, 280);
    return {
      summary: firstSentences ? `${firstSentences}${sample.length > 280 ? "…" : ""}` : "Source ingested.",
      topics: [],
    };
  }
}

export async function runSourceIngestion(params: {
  userId: string;
  notebookId: string;
  sourceId: string;
  updateProgress?: (progress: number, stage: string) => Promise<void>;
}): Promise<void> {
  const source = await prisma.source.findUnique({ where: { id: params.sourceId } });
  if (!source) return;

  await prisma.source.update({
    where: { id: source.id },
    data: { status: "processing", error: null },
  });
  await params.updateProgress?.(10, "extracting");

  try {
    let doc: ExtractedDocument;

    if (source.extractedText && !source.blobKey) {
      doc = { text: source.extractedText, pageCount: source.pageCount ?? 1 };
    } else if (source.type === "url" && source.originalUrl) {
      doc = await extractFromUrl(source.originalUrl);
    } else if (source.blobKey) {
      const buffer = await blobStore.get(source.blobKey);
      doc = await extractFromBuffer(source.type, buffer, source.title);
    } else {
      throw new Error("Source has no readable content");
    }

    const words = countWords(doc.text);
    if (words > env.MAX_WORDS_PER_SOURCE) {
      throw new Error(`Source exceeds limit of ${env.MAX_WORDS_PER_SOURCE.toLocaleString()} words`);
    }

    await params.updateProgress?.(40, "chunking");
    const chunks = chunkDocument(doc);

    await prisma.sourceChunk.deleteMany({ where: { sourceId: source.id } });

    await params.updateProgress?.(60, "embedding");
    // Embed in batches of 16
    const vectors: Array<number[] | null> = new Array(chunks.length).fill(null);
    for (let i = 0; i < chunks.length; i += 16) {
      const slice = chunks.slice(i, i + 16).map((c) => c.content);
      const emb = await embedTexts(params.userId, slice, params.notebookId);
      if (emb.vectors.length === slice.length) {
        emb.vectors.forEach((v, idx) => {
          vectors[i + idx] = v;
        });
      }
    }

    if (chunks.length > 0) {
      await prisma.sourceChunk.createMany({
        data: chunks.map((c, idx) => ({
          sourceId: source.id,
          notebookId: params.notebookId,
          chunkIndex: c.chunkIndex,
          content: c.content,
          tokenCount: c.tokenCount,
          pageNumber: c.pageNumber,
          startSec: c.startSec,
          endSec: c.endSec,
          heading: c.heading,
          embeddingJson: vectors[idx] ? JSON.stringify(vectors[idx]) : null,
        })),
      });
    }

    await params.updateProgress?.(85, "summarizing");
    const meta = await summarizeSource(params.userId, params.notebookId, source.id, doc.title || source.title, doc.text);

    await prisma.source.update({
      where: { id: source.id },
      data: {
        title: source.type === "url" && doc.title ? doc.title : source.title,
        status: "ready",
        extractedText: doc.text,
        wordCount: words,
        pageCount: doc.pageCount ?? source.pageCount ?? 1,
        summary: meta.summary,
        topicsJson: JSON.stringify(meta.topics),
        error: null,
      },
    });
    await params.updateProgress?.(100, "ready");
    logger.info({ sourceId: source.id, type: source.type, words, chunks: chunks.length }, "source.ingested");
  } catch (err) {
    const message = (err as Error).message || "Failed to ingest source";
    await prisma.source.update({
      where: { id: source.id },
      data: { status: "failed", error: message },
    });
    logger.warn({ sourceId: source.id, type: source.type, err: message }, "source.ingestion_failed");
    throw err;
  }
}

export function registerIngestionJob() {
  jobQueue.register("source.ingest", async (job) => {
    const sourceId = String(job.payload.sourceId ?? "");
    if (!sourceId || !job.notebookId) throw new Error("Missing sourceId or notebookId");
    await runSourceIngestion({
      userId: job.userId,
      notebookId: job.notebookId,
      sourceId,
      updateProgress: job.updateProgress,
    });
    return { sourceId };
  });
}
