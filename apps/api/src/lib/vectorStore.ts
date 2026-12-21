import { prisma } from "./db.js";

export interface VectorSearchResult {
  chunkId: string;
  sourceId: string;
  content: string;
  pageNumber: number | null;
  startSec: number | null;
  endSec: number | null;
  score: number;
}

export interface VectorStore {
  search(notebookId: string, sourceIds: string[], queryVector: number[], topK?: number): Promise<VectorSearchResult[]>;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Default portable vector store backed by SQLite SourceChunk embeddings.
 * Can be swapped cleanly for sqlite-vec, pgvector, or Chroma without changing callers.
 */
export class SqliteVectorStore implements VectorStore {
  async search(notebookId: string, sourceIds: string[], queryVector: number[], topK = 8): Promise<VectorSearchResult[]> {
    const chunks = await prisma.sourceChunk.findMany({
      where: {
        notebookId,
        sourceId: { in: sourceIds },
        content: { not: null },
        embeddingJson: { not: null },
      },
      select: {
        id: true,
        sourceId: true,
        content: true,
        pageNumber: true,
        startSec: true,
        endSec: true,
        embeddingJson: true,
      },
    });

    const scored: VectorSearchResult[] = [];
    for (const chunk of chunks) {
      if (!chunk.content || !chunk.embeddingJson) continue;
      let vec: number[];
      try {
        vec = JSON.parse(chunk.embeddingJson) as number[];
      } catch {
        continue;
      }
      const score = cosineSimilarity(queryVector, vec);
      scored.push({
        chunkId: chunk.id,
        sourceId: chunk.sourceId,
        content: chunk.content,
        pageNumber: chunk.pageNumber,
        startSec: chunk.startSec,
        endSec: chunk.endSec,
        score,
      });
    }

    return scored.sort((a, b) => b.score - a.score).slice(0, topK);
  }
}

export const vectorStore: VectorStore = new SqliteVectorStore();
