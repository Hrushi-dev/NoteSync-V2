import JSZip from "jszip";
import { blobStore, type BlobStore } from "../../lib/blobStore.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { purgeNotebookContent } from "../privacy/cleanupWorker.js";
import {
  DRIVE_ROOT_FOLDER_NAME,
  formatDriveFolderName,
  resolveDriveAdapterForUser,
  sanitizeDriveName,
  type DriveAdapter,
} from "./adapter.js";

export interface ExportFileEntry {
  fileName: string;
  relativePath: string;
  mimeType: string;
  data: Buffer;
  artifactId?: string;
  sourceId?: string;
  category: string;
}

export interface ExportOptions {
  uploadTypes?: string[];
  purgeAfterExport?: boolean;
  maxFileRetries?: number;
  retryDelayMs?: number;
  adapter?: DriveAdapter;
  store?: BlobStore;
}

function safeJsonParse<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function formatDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return "N/A";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatLocalDateTime(date: Date, timezone?: string | null): { dateStr: string; timeStr: string; tz: string } {
  const tz = timezone?.trim() || "UTC";
  try {
    const dateStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
    const timeStr = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
    return { dateStr, timeStr, tz };
  } catch {
    return {
      dateStr: date.toISOString().slice(0, 10),
      timeStr: date.toISOString().slice(11, 16),
      tz: "UTC",
    };
  }
}

function escapeCsvCell(value: unknown): string {
  const s = String(value ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function mimeToExt(mimeType?: string | null, fallback = "bin"): string {
  const m = (mimeType ?? "").toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("png")) return "png";
  if (m.includes("webp")) return "webp";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("wav")) return "wav";
  if (m.includes("mp4")) return "mp4";
  if (m.includes("svg")) return "svg";
  if (m.includes("presentationml") || m.includes("pptx")) return "pptx";
  if (m.includes("pdf")) return "pdf";
  return fallback;
}

function isCategoryAllowed(category: string, allowedTypes: Set<string> | null): boolean {
  if (!allowedTypes || allowedTypes.size === 0) return true;
  if (category === "readme") return true;
  return allowedTypes.has(category);
}

function buildReadmeText(params: {
  title: string;
  date: Date;
  timezone?: string | null;
  durationSec?: number | null;
  languages: string[];
  files: ExportFileEntry[];
}): string {
  const { dateStr, timeStr, tz } = formatLocalDateTime(params.date, params.timezone);
  const lines = [
    "NoteSync V2 — Export Manifest",
    "=============================",
    `Title: ${params.title}`,
    `Date: ${dateStr}`,
    `Time: ${timeStr} (${tz})`,
    `Duration: ${formatDuration(params.durationSec)}`,
    `Languages: ${params.languages.length > 0 ? params.languages.join(", ") : "en"}`,
    "",
    "Files Included:",
    ...params.files.map((f) => `- ${f.relativePath} (${f.data.length} bytes, ${f.mimeType})`),
    "",
    "Privacy Note:",
    "Under NoteSync's zero-retention principle, your lecture files live in your own",
    "Google Drive. Raw audio and temporary uploads are removed after processing.",
  ];
  return lines.join("\n") + "\n";
}

async function readFirstBlob(blobKeysJson: string | null | undefined, store: BlobStore): Promise<{ key: string; data: Buffer } | null> {
  const keys = safeJsonParse<string[]>(blobKeysJson);
  if (!Array.isArray(keys) || keys.length === 0) return null;
  for (const key of keys) {
    try {
      const data = await store.get(key);
      return { key, data };
    } catch {
      // Try next key if unavailable
    }
  }
  return null;
}

/**
 * Collects all exportable files for a notebook into the Addendum §3 folder layout.
 */
export async function collectNotebookExportFiles(
  notebookId: string,
  options?: { uploadTypes?: string[]; store?: BlobStore }
): Promise<{
  notebook: NonNullable<Awaited<ReturnType<typeof prisma.notebook.findUnique>>>;
  folderName: string;
  files: ExportFileEntry[];
}> {
  const store = options?.store ?? blobStore;
  const notebook = await prisma.notebook.findUnique({
    where: { id: notebookId },
  });
  if (!notebook) throw new Error("Notebook not found");

  const [sources, artifacts, sessions] = await Promise.all([
    prisma.source.findMany({
      where: { notebookId, status: { not: "purged" } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.studioArtifact.findMany({
      where: { notebookId, status: "ready", purgedAt: null },
      orderBy: { createdAt: "asc" },
    }),
    prisma.lectureSession.findMany({
      where: { notebookId },
      include: { chunks: { orderBy: { sequence: "asc" } } },
      orderBy: { startedAt: "asc" },
    }),
  ]);

  const allowedTypes = options?.uploadTypes ? new Set(options.uploadTypes) : null;
  const files: ExportFileEntry[] = [];
  const usedPaths = new Set<string>();
  const pushFile = (entry: ExportFileEntry) => {
    let rel = entry.relativePath;
    let name = entry.fileName;
    if (usedPaths.has(rel.toLowerCase())) {
      const dotIdx = name.lastIndexOf(".");
      const stem = dotIdx > 0 ? name.slice(0, dotIdx) : name;
      const ext = dotIdx > 0 ? name.slice(dotIdx) : "";
      const dirPrefix = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/") + 1) : "";
      let counter = 2;
      while (usedPaths.has(`${dirPrefix}${stem} (${counter})${ext}`.toLowerCase())) {
        counter++;
      }
      name = `${stem} (${counter})${ext}`;
      rel = `${dirPrefix}${name}`;
    }
    usedPaths.add(rel.toLowerCase());
    files.push({ ...entry, fileName: name, relativePath: rel });
  };

  // Transcript source(s) or stitched chunk fallback
  if (isCategoryAllowed("transcript", allowedTypes)) {
    const transcriptSources = sources.filter((s) => s.type === "lecture_transcript" && s.extractedText);
    if (transcriptSources.length > 0) {
      const combined = transcriptSources.map((s) => s.extractedText ?? "").join("\n\n");
      pushFile({
        fileName: "Transcript.txt",
        relativePath: "Transcript.txt",
        mimeType: "text/plain; charset=utf-8",
        data: Buffer.from(combined, "utf8"),
        sourceId: transcriptSources[0].id,
        category: "transcript",
      });
    } else {
      const chunkLines = sessions.flatMap((sess) =>
        sess.chunks
          .filter((c) => c.transcriptText)
          .map((c) => `[${formatDuration(c.startOffsetSec)}] ${c.transcriptText}`)
      );
      if (chunkLines.length > 0) {
        pushFile({
          fileName: "Transcript.txt",
          relativePath: "Transcript.txt",
          mimeType: "text/plain; charset=utf-8",
          data: Buffer.from(chunkLines.join("\n"), "utf8"),
          category: "transcript",
        });
      }
    }
  }

  // Board photos + Board Notes.txt
  if (isCategoryAllowed("board_photos", allowedTypes)) {
    const boardPhotos = sources.filter((s) => s.type === "board_photo");
    const boardNoteSections: string[] = [];
    for (let i = 0; i < boardPhotos.length; i++) {
      const photo = boardPhotos[i];
      if (photo.blobKey) {
        try {
          const img = await store.get(photo.blobKey);
          const ext = mimeToExt(photo.mimeType, "jpg");
          const fileName = `${sanitizeDriveName(`board-${i + 1}-${photo.title}`, `board-${i + 1}`)}.${ext}`;
          pushFile({
            fileName,
            relativePath: `Board Photos/${fileName}`,
            mimeType: photo.mimeType || "image/jpeg",
            data: img,
            sourceId: photo.id,
            category: "board_photos",
          });
        } catch {
          // Skip missing blob
        }
      }
      if (photo.extractedText) {
        const stamp = photo.lectureTimestampSec != null ? ` [${formatDuration(photo.lectureTimestampSec)}]` : "";
        boardNoteSections.push(`## ${photo.title}${stamp}\n\n${photo.extractedText}`);
      }
    }
    if (boardNoteSections.length > 0) {
      pushFile({
        fileName: "Board Notes.txt",
        relativePath: "Board Notes.txt",
        mimeType: "text/plain; charset=utf-8",
        data: Buffer.from(boardNoteSections.join("\n\n---\n\n"), "utf8"),
        category: "board_photos",
      });
    }
  }

  // Studio Artifacts
  for (const artifact of artifacts) {
    const content = safeJsonParse<Record<string, unknown>>(artifact.contentJson) ?? {};
    const type = artifact.type;

    if (type === "report") {
      const isStudyGuide = artifact.subtype === "study_guide";
      const category = isStudyGuide ? "study_guide" : "summary";
      if (!isCategoryAllowed(category, allowedTypes)) continue;
      const md = String(content.markdown ?? content.text ?? JSON.stringify(content, null, 2));
      const baseName = isStudyGuide ? "Study Guide.md" : "Summary.md";
      pushFile({
        fileName: baseName,
        relativePath: baseName,
        mimeType: "text/markdown; charset=utf-8",
        data: Buffer.from(md, "utf8"),
        artifactId: artifact.id,
        category,
      });
    } else if (type === "flashcards") {
      if (!isCategoryAllowed("flashcards", allowedTypes)) continue;
      const cards = Array.isArray(content.cards) ? (content.cards as Array<Record<string, unknown>>) : [];
      const csvRows = [
        "Front,Back,Tag,Difficulty",
        ...cards.map((c) =>
          [c.front, c.back, c.tag ?? "", c.difficulty ?? ""].map(escapeCsvCell).join(",")
        ),
      ];
      pushFile({
        fileName: "Flashcards.csv",
        relativePath: "Flashcards.csv",
        mimeType: "text/csv; charset=utf-8",
        data: Buffer.from(csvRows.join("\n"), "utf8"),
        artifactId: artifact.id,
        category: "flashcards",
      });
      const ankiRows = [
        "#separator:tab",
        "#html:false",
        ...cards.map((c) =>
          [c.front, c.back, c.tag ?? ""]
            .map((v) => String(v ?? "").replace(/[\t\r\n]+/g, " "))
            .join("\t")
        ),
      ];
      pushFile({
        fileName: "Flashcards-Anki.tsv",
        relativePath: "Flashcards-Anki.tsv",
        mimeType: "text/tab-separated-values; charset=utf-8",
        data: Buffer.from(ankiRows.join("\n"), "utf8"),
        artifactId: artifact.id,
        category: "flashcards",
      });
    } else if (type === "quiz") {
      if (!isCategoryAllowed("quiz", allowedTypes)) continue;
      pushFile({
        fileName: "Quiz.json",
        relativePath: "Quiz.json",
        mimeType: "application/json; charset=utf-8",
        data: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
        artifactId: artifact.id,
        category: "quiz",
      });
    } else if (type === "mind_map") {
      if (!isCategoryAllowed("mind_map", allowedTypes)) continue;
      const svg = typeof content.svg === "string" ? content.svg : null;
      if (svg) {
        pushFile({
          fileName: "Mind Map.svg",
          relativePath: "Mind Map.svg",
          mimeType: "image/svg+xml",
          data: Buffer.from(svg, "utf8"),
          artifactId: artifact.id,
          category: "mind_map",
        });
      } else {
        pushFile({
          fileName: "Mind Map.json",
          relativePath: "Mind Map.json",
          mimeType: "application/json; charset=utf-8",
          data: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
          artifactId: artifact.id,
          category: "mind_map",
        });
      }
    } else if (type === "slides") {
      if (!isCategoryAllowed("slides", allowedTypes)) continue;
      const blob = await readFirstBlob(artifact.blobKeysJson, store);
      if (blob) {
        pushFile({
          fileName: "Slides.pptx",
          relativePath: "Slides.pptx",
          mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          data: blob.data,
          artifactId: artifact.id,
          category: "slides",
        });
      } else {
        pushFile({
          fileName: "Slides.json",
          relativePath: "Slides.json",
          mimeType: "application/json; charset=utf-8",
          data: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
          artifactId: artifact.id,
          category: "slides",
        });
      }
    } else if (type === "audio") {
      if (!isCategoryAllowed("audio", allowedTypes)) continue;
      const blob = await readFirstBlob(artifact.blobKeysJson, store);
      if (blob) {
        const ext = blob.key.includes(".wav") ? "wav" : "mp3";
        pushFile({
          fileName: `Audio Overview.${ext}`,
          relativePath: `Audio Overview.${ext}`,
          mimeType: ext === "wav" ? "audio/wav" : "audio/mpeg",
          data: blob.data,
          artifactId: artifact.id,
          category: "audio",
        });
      } else {
        pushFile({
          fileName: "Audio Overview Script.txt",
          relativePath: "Audio Overview Script.txt",
          mimeType: "text/plain; charset=utf-8",
          data: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
          artifactId: artifact.id,
          category: "audio",
        });
      }
    } else if (type === "video") {
      if (!isCategoryAllowed("video", allowedTypes)) continue;
      const blob = await readFirstBlob(artifact.blobKeysJson, store);
      if (blob) {
        pushFile({
          fileName: "Video Overview.mp4",
          relativePath: "Video Overview.mp4",
          mimeType: "video/mp4",
          data: blob.data,
          artifactId: artifact.id,
          category: "video",
        });
      } else {
        pushFile({
          fileName: "Video Overview Storyboard.json",
          relativePath: "Video Overview Storyboard.json",
          mimeType: "application/json; charset=utf-8",
          data: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
          artifactId: artifact.id,
          category: "video",
        });
      }
    } else if (type === "infographic") {
      if (!isCategoryAllowed("infographic", allowedTypes)) continue;
      const blob = await readFirstBlob(artifact.blobKeysJson, store);
      if (blob) {
        const isSvg = blob.key.includes(".svg");
        pushFile({
          fileName: isSvg ? "Infographic.svg" : "Infographic.png",
          relativePath: isSvg ? "Infographic.svg" : "Infographic.png",
          mimeType: isSvg ? "image/svg+xml" : "image/png",
          data: blob.data,
          artifactId: artifact.id,
          category: "infographic",
        });
      }
    } else if (type === "site") {
      if (!isCategoryAllowed("site", allowedTypes)) continue;
      const html = String(content.html ?? "");
      if (html) {
        pushFile({
          fileName: "index.html",
          relativePath: "Site/index.html",
          mimeType: "text/html; charset=utf-8",
          data: Buffer.from(html, "utf8"),
          artifactId: artifact.id,
          category: "site",
        });
      }
    } else if (type === "comic") {
      if (!isCategoryAllowed("comic", allowedTypes)) continue;
      const blob = await readFirstBlob(artifact.blobKeysJson, store);
      if (blob) {
        pushFile({
          fileName: "Comic.pdf",
          relativePath: "Comic.pdf",
          mimeType: "application/pdf",
          data: blob.data,
          artifactId: artifact.id,
          category: "comic",
        });
      } else {
        pushFile({
          fileName: "Comic.json",
          relativePath: "Comic.json",
          mimeType: "application/json; charset=utf-8",
          data: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
          artifactId: artifact.id,
          category: "comic",
        });
      }
    }
  }

  // Always include README.txt manifest listing all files
  const languages = safeJsonParse<string[]>(notebook.languagesJson) ?? ["en"];
  const exportDate = notebook.lectureDate ?? notebook.createdAt;
  const readmeEntry: ExportFileEntry = {
    fileName: "README.txt",
    relativePath: "README.txt",
    mimeType: "text/plain; charset=utf-8",
    data: Buffer.from(
      buildReadmeText({
        title: notebook.title,
        date: exportDate,
        timezone: notebook.timezone,
        durationSec: notebook.durationSec,
        languages,
        files,
      }),
      "utf8"
    ),
    category: "readme",
  };
  files.push(readmeEntry);

  const folderName = formatDriveFolderName(notebook.title, exportDate, notebook.timezone);
  return { notebook, folderName, files };
}

async function uploadSingleFileWithRetry(params: {
  adapter: DriveAdapter;
  driveExportFileId: string;
  folderId: string;
  file: ExportFileEntry;
  existingResumableUri?: string | null;
  maxRetries: number;
  retryDelayMs: number;
}): Promise<{ ok: boolean; error?: string }> {
  let lastErr = "";
  let resumableUri = params.existingResumableUri ?? null;

  for (let attempt = 1; attempt <= params.maxRetries; attempt++) {
    try {
      const result = await params.adapter.uploadFileResumable({
        parentId: params.folderId,
        fileName: params.file.relativePath,
        mimeType: params.file.mimeType,
        data: params.file.data,
        existingResumableUri: resumableUri,
        onProgress: async (bytesUploaded, _totalBytes, uri) => {
          if (uri) resumableUri = uri;
          await prisma.driveExportFile.update({
            where: { id: params.driveExportFileId },
            data: { bytesUploaded, resumableUri },
          });
        },
      });
      await prisma.driveExportFile.update({
        where: { id: params.driveExportFileId },
        data: {
          status: "uploaded",
          driveFileId: result.fileId,
          bytesUploaded: result.bytesUploaded,
          resumableUri,
          retries: attempt - 1,
          error: null,
        },
      });
      return { ok: true };
    } catch (err) {
      lastErr = (err as Error).message || "Drive upload failed";
      await prisma.driveExportFile.update({
        where: { id: params.driveExportFileId },
        data: {
          status: "failed",
          retries: attempt,
          resumableUri,
          error: lastErr,
        },
      });
      if (attempt < params.maxRetries && params.retryDelayMs > 0) {
        await new Promise((r) => setTimeout(r, params.retryDelayMs * 2 ** (attempt - 1)));
      }
    }
  }
  return { ok: false, error: lastErr };
}

/**
 * Exports a notebook to Google Drive (or MockDriveAdapter when OAuth isn't configured).
 *
 * CRITICAL ZERO-RETENTION INVARIANT:
 * Content purge executes ONLY when 100% of files succeed. If ANY file fails,
 * ALL data (transcripts, sources, chunks, blobs, artifacts) is preserved for retry.
 */
export async function exportNotebookToDrive(
  notebookId: string,
  userId: string,
  options: ExportOptions = {}
) {
  const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: userId } });
  if (!nb) throw new Error("Notebook not found");

  const settings = await prisma.userSettings.findUnique({ where: { userId } });
  const uploadTypes =
    options.uploadTypes ??
    safeJsonParse<string[]>(settings?.driveUploadTypesJson) ??
    undefined;

  const { folderName: desiredFolderName, files } = await collectNotebookExportFiles(notebookId, {
    uploadTypes,
    store: options.store,
  });

  const adapter = options.adapter ?? (await resolveDriveAdapterForUser(userId));
  const driveConn = await prisma.driveConnection.findUnique({ where: { userId } });

  const rootFolder = await adapter.ensureFolder(DRIVE_ROOT_FOLDER_NAME);
  if (driveConn && !driveConn.revokedAt && driveConn.rootFolderId !== rootFolder.id) {
    await prisma.driveConnection.update({
      where: { id: driveConn.id },
      data: { rootFolderId: rootFolder.id },
    });
  }

  const subFolder = await adapter.createUniqueSubfolder(rootFolder.id, desiredFolderName);
  const driveExport = await prisma.driveExport.create({
    data: {
      notebookId,
      status: "uploading",
      folderId: subFolder.id,
      folderUrl: subFolder.url,
      folderName: subFolder.name,
    },
  });

  const fileRows = await Promise.all(
    files.map((f) =>
      prisma.driveExportFile.create({
        data: {
          driveExportId: driveExport.id,
          fileName: f.fileName,
          relativePath: f.relativePath,
          artifactId: f.artifactId ?? null,
          sourceId: f.sourceId ?? null,
          mimeType: f.mimeType,
          status: "pending",
          totalBytes: f.data.length,
        },
      })
    )
  );

  // Create subfolders inside Drive if needed (e.g. Board Photos/, Site/)
  const subfolderCache = new Map<string, string>();
  const maxRetries = options.maxFileRetries ?? 3;
  const retryDelayMs = options.retryDelayMs ?? (adapter.isMock ? 0 : 400);

  let uploadedCount = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const row = fileRows[i];
    let targetParentId = subFolder.id;

    if (f.relativePath.includes("/")) {
      const dirName = f.relativePath.split("/")[0];
      let cached = subfolderCache.get(dirName);
      if (!cached) {
        const created = await adapter.ensureFolder(dirName, subFolder.id);
        cached = created.id;
        subfolderCache.set(dirName, cached);
      }
      targetParentId = cached;
    }

    const res = await uploadSingleFileWithRetry({
      adapter,
      driveExportFileId: row.id,
      folderId: targetParentId,
      file: f,
      maxRetries,
      retryDelayMs,
    });
    if (res.ok) uploadedCount++;
  }

  const allSucceeded = uploadedCount === files.length;
  const status = allSucceeded ? "completed" : uploadedCount > 0 ? "partial" : "failed";

  await prisma.notebook.update({
    where: { id: notebookId },
    data: {
      driveFolderId: subFolder.id,
      driveFolderUrl: subFolder.url,
    },
  });

  const updatedExport = await prisma.driveExport.update({
    where: { id: driveExport.id },
    data: {
      status,
      completedAt: allSucceeded ? new Date() : null,
    },
    include: { files: { orderBy: { createdAt: "asc" } } },
  });

  let purged = false;
  const shouldPurge = options.purgeAfterExport ?? nb.retentionMode === "zero";
  if (allSucceeded && shouldPurge) {
    await purgeNotebookContent(notebookId, "drive_exported", options.store);
    purged = true;
  }

  logger.info(
    {
      notebookId,
      driveExportId: driveExport.id,
      status,
      uploadedCount,
      totalFiles: files.length,
      purged,
      mockMode: adapter.isMock,
    },
    "drive.export_finished"
  );

  return {
    export: updatedExport,
    allSucceeded,
    purged,
    mockMode: adapter.isMock,
    failedFiles: updatedExport.files.filter((f) => f.status !== "uploaded"),
  };
}

/**
 * Retries only failed/pending files from the most recent incomplete DriveExport.
 * Triggers zero-retention purge ONLY once 100% of files succeed.
 */
export async function retryFailedDriveExports(
  notebookId: string,
  userId: string,
  options: ExportOptions = {}
) {
  const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: userId } });
  if (!nb) throw new Error("Notebook not found");

  const driveExport = await prisma.driveExport.findFirst({
    where: { notebookId, status: { in: ["partial", "failed", "uploading", "pending"] } },
    include: { files: { orderBy: { createdAt: "asc" } } },
    orderBy: { startedAt: "desc" },
  });
  if (!driveExport || !driveExport.folderId) {
    throw new Error("No incomplete Drive export found to retry");
  }

  const adapter = options.adapter ?? (await resolveDriveAdapterForUser(userId));
  const settings = await prisma.userSettings.findUnique({ where: { userId } });
  const uploadTypes =
    options.uploadTypes ??
    safeJsonParse<string[]>(settings?.driveUploadTypesJson) ??
    undefined;

  const { files } = await collectNotebookExportFiles(notebookId, {
    uploadTypes,
    store: options.store,
  });
  const byRelativePath = new Map(files.map((f) => [f.relativePath, f]));

  const maxRetries = options.maxFileRetries ?? 3;
  const retryDelayMs = options.retryDelayMs ?? (adapter.isMock ? 0 : 400);
  const subfolderCache = new Map<string, string>();

  for (const row of driveExport.files) {
    if (row.status === "uploaded") continue;
    const file = byRelativePath.get(row.relativePath);
    if (!file) {
      await prisma.driveExportFile.update({
        where: { id: row.id },
        data: { status: "failed", error: "Source content missing for retry" },
      });
      continue;
    }

    let targetParentId = driveExport.folderId;
    if (file.relativePath.includes("/")) {
      const dirName = file.relativePath.split("/")[0];
      let cached = subfolderCache.get(dirName);
      if (!cached) {
        const created = await adapter.ensureFolder(dirName, driveExport.folderId);
        cached = created.id;
        subfolderCache.set(dirName, cached);
      }
      targetParentId = cached;
    }

    await uploadSingleFileWithRetry({
      adapter,
      driveExportFileId: row.id,
      folderId: targetParentId,
      file,
      existingResumableUri: row.resumableUri,
      maxRetries,
      retryDelayMs,
    });
  }

  const refreshedFiles = await prisma.driveExportFile.findMany({
    where: { driveExportId: driveExport.id },
    orderBy: { createdAt: "asc" },
  });
  const uploadedCount = refreshedFiles.filter((f) => f.status === "uploaded").length;
  const allSucceeded = uploadedCount === refreshedFiles.length;
  const status = allSucceeded ? "completed" : uploadedCount > 0 ? "partial" : "failed";

  const updatedExport = await prisma.driveExport.update({
    where: { id: driveExport.id },
    data: {
      status,
      completedAt: allSucceeded ? new Date() : null,
    },
    include: { files: { orderBy: { createdAt: "asc" } } },
  });

  let purged = false;
  const shouldPurge = options.purgeAfterExport ?? nb.retentionMode === "zero";
  if (allSucceeded && shouldPurge) {
    await purgeNotebookContent(notebookId, "drive_exported", options.store);
    purged = true;
  }

  return {
    export: updatedExport,
    allSucceeded,
    purged,
    mockMode: adapter.isMock,
    failedFiles: updatedExport.files.filter((f) => f.status !== "uploaded"),
  };
}

/**
 * Generates a ZIP fallback archive matching the exact Google Drive folder layout:
 * `Lecture Notes/{Sanitized Title - YYYY-MM-DD HH-mm}/...`
 */
export async function buildNotebookZipBuffer(
  notebookId: string,
  userId: string,
  options?: { store?: BlobStore }
): Promise<{ buffer: Buffer; folderName: string; fileName: string; fileCount: number }> {
  const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: userId } });
  if (!nb) throw new Error("Notebook not found");

  const { folderName, files } = await collectNotebookExportFiles(notebookId, {
    store: options?.store,
  });

  const zip = new JSZip();
  const rootPrefix = `${DRIVE_ROOT_FOLDER_NAME}/${folderName}`;
  for (const f of files) {
    zip.file(`${rootPrefix}/${f.relativePath}`, f.data);
  }

  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return {
    buffer,
    folderName: rootPrefix,
    fileName: `${sanitizeDriveName(folderName, "lecture-notes")}.zip`,
    fileCount: files.length,
  };
}
