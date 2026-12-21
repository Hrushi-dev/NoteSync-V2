import { env } from "../../config/env.js";
import { blobStore, type BlobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import {
  syncDeletionLogToFirestore,
  syncNotebookMetaToFirestore,
} from "../../lib/firebaseAdmin.js";
import { logger } from "../../lib/logger.js";

export type PurgeReason = "drive_exported" | "retention_expired" | "user_purge";

export interface PurgeResult {
  notebookId: string;
  deletedBlobs: number;
  purgedAt: string;
  status: "purged";
}

export interface CleanupSweepResult {
  deletedFailedAudio: number;
  deletedOrphanBlobs: number;
  deletedBoardPhotos: number;
  purgedNotebooks: number;
}

/**
 * Verifiably purges ALL content of a notebook (sources, extractedText, chunks,
 * chat messages, notes, studio outputs, lecture chunk transcripts, and blobs)
 * while retaining minimal metadata (title, lectureDate, driveFolderId,
 * driveFolderUrl, contentPurgedAt). Writes content-free DeletionLog rows.
 */
export async function purgeNotebookContent(
  notebookId: string,
  reason: PurgeReason = "user_purge",
  store: BlobStore = blobStore
): Promise<PurgeResult> {
  const notebook = await prisma.notebook.findUnique({
    where: { id: notebookId },
    include: {
      owner: { select: { firebaseUid: true } },
      sources: { select: { id: true, type: true, blobKey: true } },
      studioArtifacts: { select: { id: true, blobKeysJson: true } },
      lectureSessions: {
        select: {
          id: true,
          chunks: { select: { id: true, tempBlobKey: true } },
        },
      },
    },
  });

  if (!notebook) {
    throw new Error(`Notebook not found for purge: ${notebookId}`);
  }

  let deletedBlobs = 0;
  const deletionEntries: Array<{
    entityType: "audio_chunk" | "board_photo" | "source" | "artifact" | "notebook";
    entityId: string;
    notebookId: string;
    reason: PurgeReason;
  }> = [];

  // 1. Delete source blobs
  for (const source of notebook.sources) {
    if (source.blobKey) {
      const removed = await store.delete(source.blobKey).catch(() => false);
      if (removed) deletedBlobs++;
    }
    deletionEntries.push({
      entityType: source.type === "board_photo" ? "board_photo" : "source",
      entityId: source.id,
      notebookId,
      reason,
    });
  }

  // 2. Delete studio artifact blobs
  for (const artifact of notebook.studioArtifacts) {
    if (artifact.blobKeysJson) {
      try {
        const keys = JSON.parse(artifact.blobKeysJson) as string[];
        if (Array.isArray(keys)) {
          for (const key of keys) {
            const removed = await store.delete(key).catch(() => false);
            if (removed) deletedBlobs++;
          }
        }
      } catch {
        // Ignore malformed JSON
      }
    }
    deletionEntries.push({
      entityType: "artifact",
      entityId: artifact.id,
      notebookId,
      reason,
    });
  }

  // 3. Delete any remaining lecture audio chunk blobs
  const sessionIds = notebook.lectureSessions.map((s) => s.id);
  for (const session of notebook.lectureSessions) {
    for (const chunk of session.chunks) {
      if (chunk.tempBlobKey) {
        const removed = await store.delete(chunk.tempBlobKey).catch(() => false);
        if (removed) deletedBlobs++;
        deletionEntries.push({
          entityType: "audio_chunk",
          entityId: chunk.id,
          notebookId,
          reason,
        });
      }
    }
  }

  deletionEntries.push({
    entityType: "notebook",
    entityId: notebookId,
    notebookId,
    reason,
  });

  const purgedAt = new Date();
  const txOps = [
    prisma.sourceChunk.deleteMany({ where: { notebookId } }),
    prisma.source.updateMany({
      where: { notebookId },
      data: {
        blobKey: null,
        extractedText: null,
        summary: null,
        topicsJson: null,
        status: "purged",
        purgedAt,
      },
    }),
    prisma.chatMessage.deleteMany({ where: { notebookId } }),
    prisma.note.deleteMany({ where: { notebookId } }),
    prisma.studioArtifact.updateMany({
      where: { notebookId },
      data: {
        blobKeysJson: null,
        contentJson: null,
        status: "purged",
        purgedAt,
      },
    }),
    ...(sessionIds.length > 0
      ? [
          prisma.lectureChunk.updateMany({
            where: { lectureSessionId: { in: sessionIds } },
            data: {
              tempBlobKey: null,
              transcriptText: null,
              audioDeletedAt: purgedAt,
              status: "purged",
            },
          }),
          prisma.lectureSession.updateMany({
            where: { id: { in: sessionIds } },
            data: {
              extractionsJson: null,
              status: "purged",
            },
          }),
        ]
      : []),
    prisma.notebook.update({
      where: { id: notebookId },
      data: { contentPurgedAt: purgedAt },
    }),
    prisma.deletionLog.createMany({
      data: deletionEntries.map((e) => ({
        entityType: e.entityType,
        entityId: e.entityId,
        notebookId: e.notebookId,
        reason: e.reason,
        deletedAt: purgedAt,
      })),
    }),
  ];

  await prisma.$transaction(txOps);

  if (notebook.owner.firebaseUid) {
    const updatedNb = await prisma.notebook.findUnique({ where: { id: notebookId } });
    if (updatedNb) {
      void syncNotebookMetaToFirestore({ ...updatedNb, ownerFirebaseUid: notebook.owner.firebaseUid });
    }
    const nbLog = await prisma.deletionLog.findFirst({
      where: { notebookId, entityType: "notebook", deletedAt: purgedAt },
    });
    if (nbLog) {
      void syncDeletionLogToFirestore({ ...nbLog, ownerFirebaseUid: notebook.owner.firebaseUid });
    }
  }

  logger.info(
    { notebookId, reason, deletedBlobs, logEntries: deletionEntries.length },
    "privacy.notebook_purged"
  );

  return {
    notebookId,
    deletedBlobs,
    purgedAt: purgedAt.toISOString(),
    status: "purged",
  };
}

/**
 * Scheduled zero-retention cleanup sweep:
 * (a) Deletes failed/expired LectureChunk audio blobs older than TEMP_AUDIO_TTL_HOURS (24h).
 * (b) Deletes orphaned temp blobs in blobStore older than TEMP_AUDIO_TTL_HOURS (24h).
 * (c) Deletes board photo blobs whose OCR + Drive export completed.
 * (d) Purges expired N-day retention notebooks (expiresAt <= now).
 * (e) Writes content-free DeletionLog entries for every deletion.
 */
export async function runCleanupSweep(
  options: { now?: Date; store?: BlobStore; ttlHours?: number } = {}
): Promise<CleanupSweepResult> {
  const now = options.now ?? new Date();
  const store = options.store ?? blobStore;
  const ttlHours = options.ttlHours ?? env.TEMP_AUDIO_TTL_HOURS;
  const ttlMs = ttlHours * 3600_000;
  const cutoff = new Date(now.getTime() - ttlMs);

  let deletedFailedAudio = 0;
  let deletedOrphanBlobs = 0;
  let deletedBoardPhotos = 0;
  let purgedNotebooks = 0;

  // (a) Failed or expired LectureChunk audio blobs
  const staleChunks = await prisma.lectureChunk.findMany({
    where: {
      tempBlobKey: { not: null },
      OR: [{ audioExpiresAt: { lte: now } }, { createdAt: { lte: cutoff } }],
    },
    include: {
      session: { select: { notebookId: true } },
    },
  });

  for (const chunk of staleChunks) {
    if (chunk.tempBlobKey) {
      await store.delete(chunk.tempBlobKey).catch(() => false);
    }
    await prisma.$transaction([
      prisma.lectureChunk.update({
        where: { id: chunk.id },
        data: {
          tempBlobKey: null,
          audioDeletedAt: now,
          status: chunk.status === "failed" ? "audio_deleted" : chunk.status,
        },
      }),
      prisma.deletionLog.create({
        data: {
          entityType: "audio_chunk",
          entityId: chunk.id,
          notebookId: chunk.session.notebookId,
          reason: "ttl_24h",
          deletedAt: now,
        },
      }),
    ]);
    deletedFailedAudio++;
  }

  // (c) Board photo blobs whose OCR + Drive export completed
  const completedBoardPhotos = await prisma.source.findMany({
    where: {
      type: "board_photo",
      blobKey: { not: null },
      status: "ready",
      notebook: {
        OR: [
          { contentPurgedAt: { not: null } },
          { driveExports: { some: { status: "completed" } } },
        ],
      },
    },
    select: { id: true, notebookId: true, blobKey: true },
  });

  for (const photo of completedBoardPhotos) {
    if (photo.blobKey) {
      await store.delete(photo.blobKey).catch(() => false);
    }
    await prisma.$transaction([
      prisma.source.update({
        where: { id: photo.id },
        data: { blobKey: null },
      }),
      prisma.deletionLog.create({
        data: {
          entityType: "board_photo",
          entityId: photo.id,
          notebookId: photo.notebookId,
          reason: "drive_exported",
          deletedAt: now,
        },
      }),
    ]);
    deletedBoardPhotos++;
  }

  // (d) Expired N-day retention notebooks
  const expiredNotebooks = await prisma.notebook.findMany({
    where: {
      retentionMode: "days",
      expiresAt: { lte: now },
      contentPurgedAt: null,
    },
    select: { id: true },
  });

  for (const nb of expiredNotebooks) {
    await purgeNotebookContent(nb.id, "retention_expired", store);
    purgedNotebooks++;
  }

  // (b) Orphaned temp blobs older than ttlHours
  const staleBlobKeys = await store.listOlderThan(ttlMs);
  if (staleBlobKeys.length > 0) {
    const [activeSources, activeChunks, activeArtifacts] = await Promise.all([
      prisma.source.findMany({ where: { blobKey: { not: null } }, select: { blobKey: true } }),
      prisma.lectureChunk.findMany({ where: { tempBlobKey: { not: null } }, select: { tempBlobKey: true } }),
      prisma.studioArtifact.findMany({ where: { blobKeysJson: { not: null } }, select: { blobKeysJson: true } }),
    ]);

    const referenced = new Set<string>();
    for (const s of activeSources) if (s.blobKey) referenced.add(s.blobKey);
    for (const c of activeChunks) if (c.tempBlobKey) referenced.add(c.tempBlobKey);
    for (const a of activeArtifacts) {
      if (!a.blobKeysJson) continue;
      try {
        const keys = JSON.parse(a.blobKeysJson) as string[];
        if (Array.isArray(keys)) for (const k of keys) referenced.add(k);
      } catch {
        // ignore malformed json
      }
    }

    for (const key of staleBlobKeys) {
      if (referenced.has(key)) continue;
      const deleted = await store.delete(key).catch(() => false);
      if (deleted) {
        await prisma.deletionLog.create({
          data: {
            entityType: "orphan_blob",
            entityId: key,
            notebookId: null,
            reason: "ttl_24h",
            deletedAt: now,
          },
        });
        deletedOrphanBlobs++;
      }
    }
  }

  logger.info(
    { deletedFailedAudio, deletedOrphanBlobs, deletedBoardPhotos, purgedNotebooks },
    "privacy.cleanup_sweep"
  );

  return {
    deletedFailedAudio,
    deletedOrphanBlobs,
    deletedBoardPhotos,
    purgedNotebooks,
  };
}

let workerTimer: NodeJS.Timeout | null = null;

export function startCleanupWorker(intervalMs = 15 * 60 * 1000): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void runCleanupSweep().catch((err) => {
      logger.warn({ err: (err as Error).message }, "privacy.cleanup_sweep_failed");
    });
  }, intervalMs);
  if (typeof workerTimer.unref === "function") {
    workerTimer.unref();
  }
}

export function stopCleanupWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
