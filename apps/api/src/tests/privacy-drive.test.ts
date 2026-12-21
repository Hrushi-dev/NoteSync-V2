import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { execSync } from "node:child_process";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import JSZip from "jszip";
import pino from "pino";
import { Writable } from "node:stream";

const SECRET_TRANSCRIPT = "UNIQUE_SENTINEL_TRANSCRIPT_9f8e7d6c_quantum_eigenvalue_derivation";
const SECRET_OCR = "UNIQUE_SENTINEL_OCR_1a2b3c4d_whiteboard_maxwell_equation";
const SECRET_TOKEN = "ya29.UNIQUE_SENTINEL_REFRESH_TOKEN_778899";

// Dynamically loaded after isolated temp DATABASE_URL & STORAGE_DIR are set in beforeAll
let tmpDir = "";
let storageDir = "";
let app: FastifyInstance;

let prisma: typeof import("../lib/db.js")["prisma"];
let blobStore: typeof import("../lib/blobStore.js")["blobStore"];
let encryptString: typeof import("../lib/crypto.js")["encryptString"];
let generateToken: typeof import("../lib/crypto.js")["generateToken"];
let hashToken: typeof import("../lib/crypto.js")["hashToken"];
let logger: typeof import("../lib/logger.js")["logger"];
let SESSION_COOKIE: string;
let DRIVE_OAUTH_SCOPE: string;
let MockDriveAdapter: typeof import("../modules/drive/adapter.js")["MockDriveAdapter"];
let buildDriveOAuthUrl: typeof import("../modules/drive/adapter.js")["buildDriveOAuthUrl"];
let formatDriveFolderName: typeof import("../modules/drive/adapter.js")["formatDriveFolderName"];
let resolveUniqueFolderName: typeof import("../modules/drive/adapter.js")["resolveUniqueFolderName"];
let sanitizeDriveName: typeof import("../modules/drive/adapter.js")["sanitizeDriveName"];
let setDriveAdapterOverride: typeof import("../modules/drive/adapter.js")["setDriveAdapterOverride"];
let signOAuthState: typeof import("../modules/drive/adapter.js")["signOAuthState"];
let verifyOAuthState: typeof import("../modules/drive/adapter.js")["verifyOAuthState"];
let buildNotebookZipBuffer: typeof import("../modules/drive/exporter.js")["buildNotebookZipBuffer"];
let exportNotebookToDrive: typeof import("../modules/drive/exporter.js")["exportNotebookToDrive"];
let retryFailedDriveExports: typeof import("../modules/drive/exporter.js")["retryFailedDriveExports"];
let runCleanupSweep: typeof import("../modules/privacy/cleanupWorker.js")["runCleanupSweep"];
let setResearchSearchProvider: typeof import("../modules/research/routes.js")["setResearchSearchProvider"];
let setResearchUrlValidator: typeof import("../modules/research/routes.js")["setResearchUrlValidator"];
let jobQueue: typeof import("../queue/jobQueue.js")["jobQueue"];

async function createUserWithSession(email: string) {
  const user = await prisma.user.create({
    data: {
      email,
      name: "Dr. Test Lecturer",
      settings: {
        create: {
          retentionMode: "zero",
          retentionDays: 7,
          driveUploadMode: "auto",
        },
      },
    },
  });
  const rawToken = generateToken(24);
  await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + 24 * 3600_000),
    },
  });
  return { user, cookieHeader: `${SESSION_COOKIE}=${rawToken}` };
}

async function seedRichLectureNotebook(ownerId: string, retentionMode: "zero" | "days" = "zero") {
  const audioBlobKey = await blobStore.put("audio_tmp", Buffer.from("RAW_AUDIO_BYTES_TEST"), "webm");
  const boardBlobKey = await blobStore.put("board_tmp", Buffer.from("FAKE_JPEG_BOARD_PHOTO"), "jpg");
  const slidesBlobKey = await blobStore.put("slides_tmp", Buffer.from("FAKE_PPTX_BINARY"), "pptx");
  const audioOutBlobKey = await blobStore.put("tts_tmp", Buffer.from("FAKE_MP3_BINARY"), "mp3");

  const nb = await prisma.notebook.create({
    data: {
      ownerId,
      title: "Physics 101: Quantum/Optics? Lecture*",
      type: "lecture",
      lectureDate: new Date("2026-05-10T09:15:00.000Z"),
      timezone: "Asia/Kolkata", // 14:45 local time
      durationSec: 3665,
      languagesJson: JSON.stringify(["en", "hi"]),
      retentionMode,
      expiresAt: retentionMode === "days" ? new Date(Date.now() + 7 * 24 * 3600_000) : null,
    },
  });

  const session = await prisma.lectureSession.create({
    data: {
      notebookId: nb.id,
      ownerId,
      title: nb.title,
      status: "ready",
      timezone: "Asia/Kolkata",
      durationSec: 3665,
      consentConfirmedAt: new Date(),
    },
  });

  const chunk = await prisma.lectureChunk.create({
    data: {
      lectureSessionId: session.id,
      sequence: 0,
      startOffsetSec: 0,
      durationSec: 60,
      tempBlobKey: audioBlobKey,
      status: "transcribed",
      transcriptText: SECRET_TRANSCRIPT,
      language: "en",
      audioExpiresAt: new Date(Date.now() + 24 * 3600_000),
    },
  });

  const transcriptSource = await prisma.source.create({
    data: {
      notebookId: nb.id,
      type: "lecture_transcript",
      title: "Full Lecture Transcript",
      status: "ready",
      extractedText: SECRET_TRANSCRIPT,
      summary: "Lecture summary text",
      wordCount: 5,
    },
  });

  await prisma.sourceChunk.create({
    data: {
      sourceId: transcriptSource.id,
      notebookId: nb.id,
      chunkIndex: 0,
      content: SECRET_TRANSCRIPT,
      tokenCount: 10,
    },
  });

  const boardSource = await prisma.source.create({
    data: {
      notebookId: nb.id,
      type: "board_photo",
      title: "Whiteboard Equation 1",
      blobKey: boardBlobKey,
      mimeType: "image/jpeg",
      status: "ready",
      extractedText: SECRET_OCR,
      lectureTimestampSec: 125,
    },
  });

  await prisma.note.create({
    data: {
      notebookId: nb.id,
      title: "Private Lecturer Note",
      content: SECRET_TRANSCRIPT,
    },
  });

  await prisma.chatMessage.create({
    data: {
      notebookId: nb.id,
      role: "assistant",
      content: `Answer referencing ${SECRET_TRANSCRIPT}`,
    },
  });

  await prisma.studioArtifact.create({
    data: {
      notebookId: nb.id,
      type: "report",
      subtype: "briefing",
      title: "Lecture Summary",
      status: "ready",
      contentJson: JSON.stringify({ markdown: `# Summary\n\n${SECRET_TRANSCRIPT}` }),
    },
  });

  await prisma.studioArtifact.create({
    data: {
      notebookId: nb.id,
      type: "flashcards",
      title: "Flashcards",
      status: "ready",
      contentJson: JSON.stringify({
        cards: [{ front: "What is h-bar?", back: "Reduced Planck constant", tag: "quantum", difficulty: "easy" }],
      }),
    },
  });

  await prisma.studioArtifact.create({
    data: {
      notebookId: nb.id,
      type: "slides",
      title: "Slides",
      status: "ready",
      blobKeysJson: JSON.stringify([slidesBlobKey]),
      contentJson: JSON.stringify({ slideCount: 5 }),
    },
  });

  await prisma.studioArtifact.create({
    data: {
      notebookId: nb.id,
      type: "audio",
      title: "Audio Overview",
      status: "ready",
      blobKeysJson: JSON.stringify([audioOutBlobKey]),
      contentJson: JSON.stringify({ script: "Hello" }),
    },
  });

  return {
    nb,
    session,
    chunk,
    transcriptSource,
    boardSource,
    blobs: { audioBlobKey, boardBlobKey, slidesBlobKey, audioOutBlobKey },
  };
}

describe("Milestones 7, 10 & 11 — Research, Sharing, Drive Export & Zero-Retention Privacy", () => {
  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "notesync-privacy-test-"));
    const dbPath = path.join(tmpDir, "test.db");
    storageDir = path.join(tmpDir, "storage");
    await fs.mkdir(storageDir, { recursive: true });

    const dbUrl = `file:${dbPath.replace(/\\/g, "/")}`;
    process.env.DATABASE_URL = dbUrl;
    process.env.STORAGE_DIR = storageDir;
    process.env.NODE_ENV = "test";
    process.env.GEMINI_API_KEY = "";
    process.env.GOOGLE_CLIENT_ID = "";
    process.env.GOOGLE_CLIENT_SECRET = "";

    const apiRoot = path.resolve(process.cwd());
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      cwd: apiRoot,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: "pipe",
    });

    ({ prisma } = await import("../lib/db.js"));
    ({ blobStore } = await import("../lib/blobStore.js"));
    ({ encryptString, generateToken, hashToken } = await import("../lib/crypto.js"));
    ({ logger } = await import("../lib/logger.js"));
    ({ SESSION_COOKIE } = await import("../modules/auth/routes.js"));
    const adapterMod = await import("../modules/drive/adapter.js");
    DRIVE_OAUTH_SCOPE = adapterMod.DRIVE_OAUTH_SCOPE;
    MockDriveAdapter = adapterMod.MockDriveAdapter;
    buildDriveOAuthUrl = adapterMod.buildDriveOAuthUrl;
    formatDriveFolderName = adapterMod.formatDriveFolderName;
    resolveUniqueFolderName = adapterMod.resolveUniqueFolderName;
    sanitizeDriveName = adapterMod.sanitizeDriveName;
    setDriveAdapterOverride = adapterMod.setDriveAdapterOverride;
    signOAuthState = adapterMod.signOAuthState;
    verifyOAuthState = adapterMod.verifyOAuthState;

    const exporterMod = await import("../modules/drive/exporter.js");
    buildNotebookZipBuffer = exporterMod.buildNotebookZipBuffer;
    exportNotebookToDrive = exporterMod.exportNotebookToDrive;
    retryFailedDriveExports = exporterMod.retryFailedDriveExports;

    const { driveRoutes } = await import("../modules/drive/routes.js");
    ({ runCleanupSweep } = await import("../modules/privacy/cleanupWorker.js"));
    const { sharingRoutes } = await import("../modules/sharing/routes.js");
    const researchMod = await import("../modules/research/routes.js");
    setResearchSearchProvider = researchMod.setResearchSearchProvider;
    setResearchUrlValidator = researchMod.setResearchUrlValidator;
    researchMod.registerResearchJobs();
    ({ jobQueue } = await import("../queue/jobQueue.js"));

    app = Fastify({ logger: false });
    await app.register(cookie, { secret: "test-session-secret-0123456789abcdef" });
    await app.register(
      async (v1) => {
        await v1.register(sharingRoutes);
        await v1.register(driveRoutes);
        await v1.register(researchMod.researchRoutes);
      },
      { prefix: "/api/v1" }
    );
    await app.ready();
  }, 30_000);

  beforeEach(() => {
    setDriveAdapterOverride(null);
    setResearchSearchProvider(null);
    setResearchUrlValidator(null);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (prisma) await prisma.$disconnect();
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("enforces narrow drive.file OAuth scope, folder sanitization, timezone formatting, and collision suffixes", () => {
    expect(DRIVE_OAUTH_SCOPE).toBe("https://www.googleapis.com/auth/drive.file");

    const oauthUrl = buildDriveOAuthUrl("state_abc");
    expect(oauthUrl).toContain(encodeURIComponent(DRIVE_OAUTH_SCOPE));
    expect(oauthUrl).not.toContain("auth%2Fdrive%20");
    expect(oauthUrl).not.toMatch(/scope=https%3A%2F%2Fwww\.googleapis\.com%2Fauth%2Fdrive(&|$)/);

    const state = signOAuthState("user_123");
    expect(verifyOAuthState(state)?.userId).toBe("user_123");
    expect(verifyOAuthState(state + "tampered")).toBeNull();

    // Rejected chars replaced, local IST (UTC+05:30) timestamp applied: 09:15 UTC -> 14:45 IST
    expect(sanitizeDriveName('Physics: A/B\\C*D?"E<F>G|H')).toBe("Physics- A-B-C-D-E-F-G-H");
    const folder = formatDriveFolderName(
      'Physics 101: Quantum/Optics?*',
      new Date("2026-05-10T09:15:00.000Z"),
      "Asia/Kolkata"
    );
    expect(folder).toBe("Physics 101- Quantum-Optics - 2026-05-10 14-45");

    expect(resolveUniqueFolderName("Lecture - 2026-05-10 14-45", [])).toBe("Lecture - 2026-05-10 14-45");
    expect(
      resolveUniqueFolderName("Lecture - 2026-05-10 14-45", [
        "Lecture - 2026-05-10 14-45",
        "lecture - 2026-05-10 14-45 (2)",
      ])
    ).toBe("Lecture - 2026-05-10 14-45 (3)");
  });

  it("Addendum §4(10)(a): physically deletes raw/expired audio chunks and orphaned blobs in cleanup sweep", async () => {
    const { user } = await createUserWithSession("cleanup-audio@test.local");
    const nb = await prisma.notebook.create({
      data: { ownerId: user.id, title: "Audio Cleanup NB", type: "lecture", retentionMode: "zero" },
    });
    const session = await prisma.lectureSession.create({
      data: {
        notebookId: nb.id,
        ownerId: user.id,
        title: "Audio Cleanup Session",
        status: "recording",
        consentConfirmedAt: new Date(),
      },
    });

    const expiredBlobKey = await blobStore.put("audio_expired", Buffer.from("EXPIRED_AUDIO_DATA"), "webm");
    const orphanBlobKey = await blobStore.put("orphan_tmp", Buffer.from("ORPHAN_BYTES"), "tmp");
    const activeBlobKey = await blobStore.put("active_src", Buffer.from("ACTIVE_BYTES"), "txt");

    // Make orphan and active files appear older than 25 hours on disk
    const oldTime = new Date(Date.now() - 25 * 3600_000);
    await fs.utimes(path.join(storageDir, orphanBlobKey), oldTime, oldTime);
    await fs.utimes(path.join(storageDir, activeBlobKey), oldTime, oldTime);

    const failedChunk = await prisma.lectureChunk.create({
      data: {
        lectureSessionId: session.id,
        sequence: 1,
        startOffsetSec: 60,
        durationSec: 60,
        tempBlobKey: expiredBlobKey,
        status: "failed",
        audioExpiresAt: new Date(Date.now() - 1000),
      },
    });
    await prisma.source.create({
      data: { notebookId: nb.id, type: "txt", title: "Active", blobKey: activeBlobKey, status: "ready" },
    });

    const res = await runCleanupSweep({ now: new Date() });
    expect(res.deletedFailedAudio).toBeGreaterThanOrEqual(1);
    expect(res.deletedOrphanBlobs).toBeGreaterThanOrEqual(1);

    expect(await blobStore.exists(expiredBlobKey)).toBe(false);
    expect(await blobStore.exists(orphanBlobKey)).toBe(false);
    expect(await blobStore.exists(activeBlobKey)).toBe(true);

    const updatedChunk = await prisma.lectureChunk.findUnique({ where: { id: failedChunk.id } });
    expect(updatedChunk?.tempBlobKey).toBeNull();
    expect(updatedChunk?.audioDeletedAt).not.toBeNull();
    expect(updatedChunk?.status).toBe("audio_deleted");

    const delLogs = await prisma.deletionLog.findMany({ where: { entityId: failedChunk.id } });
    expect(delLogs.length).toBe(1);
    expect(delLogs[0].entityType).toBe("audio_chunk");
    expect(delLogs[0].reason).toBe("ttl_24h");
  });

  it("Addendum §4(10)(b): deletes ALL content after successful Drive upload, keeping only minimal metadata", async () => {
    const { user } = await createUserWithSession("zero-ret@test.local");
    const seeded = await seedRichLectureNotebook(user.id, "zero");
    const mockAdapter = new MockDriveAdapter();

    const exportRes = await exportNotebookToDrive(seeded.nb.id, user.id, { adapter: mockAdapter });
    expect(exportRes.allSucceeded).toBe(true);
    expect(exportRes.purged).toBe(true);
    expect(exportRes.export.status).toBe("completed");
    expect(mockAdapter.files.size).toBeGreaterThanOrEqual(5);

    // Every physical blob must be gone
    for (const key of Object.values(seeded.blobs)) {
      expect(await blobStore.exists(key)).toBe(false);
    }

    // Minimal metadata remains on Notebook
    const nbAfter = await prisma.notebook.findUnique({ where: { id: seeded.nb.id } });
    expect(nbAfter?.title).toBe(seeded.nb.title);
    expect(nbAfter?.driveFolderId).toBe(exportRes.export.folderId);
    expect(nbAfter?.driveFolderUrl).toBe(exportRes.export.folderUrl);
    expect(nbAfter?.contentPurgedAt).not.toBeNull();

    // No transcript, extractedText, chunks, notes, chat, or studio content remain
    const sourcesAfter = await prisma.source.findMany({ where: { notebookId: seeded.nb.id } });
    expect(sourcesAfter.every((s) => s.status === "purged" && s.extractedText === null && s.blobKey === null && s.summary === null)).toBe(true);
    expect(await prisma.sourceChunk.count({ where: { notebookId: seeded.nb.id } })).toBe(0);
    expect(await prisma.chatMessage.count({ where: { notebookId: seeded.nb.id } })).toBe(0);
    expect(await prisma.note.count({ where: { notebookId: seeded.nb.id } })).toBe(0);

    const artifactsAfter = await prisma.studioArtifact.findMany({ where: { notebookId: seeded.nb.id } });
    expect(artifactsAfter.every((a) => a.status === "purged" && a.contentJson === null && a.blobKeysJson === null)).toBe(true);

    const chunkAfter = await prisma.lectureChunk.findUnique({ where: { id: seeded.chunk.id } });
    expect(chunkAfter?.transcriptText).toBeNull();
    expect(chunkAfter?.tempBlobKey).toBeNull();

    // Deletion logs exist and contain NO content
    const logs = await prisma.deletionLog.findMany({ where: { notebookId: seeded.nb.id } });
    expect(logs.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(logs)).not.toContain(SECRET_TRANSCRIPT);
    expect(JSON.stringify(logs)).not.toContain(SECRET_OCR);
  });

  it("Addendum §4(10)(c): guarantees no transcript, OCR text, or tokens appear in Pino logs", async () => {
    const captured: string[] = [];
    const dest = new Writable({
      write(chunk, _enc, cb) {
        captured.push(chunk.toString("utf8"));
        cb();
      },
    });

    // 1. Verify Pino redaction config directly against a real writable destination stream
    const spyLogger = pino(
      {
        level: "info",
        redact: {
          paths: [
            "req.headers.authorization",
            "req.headers.cookie",
            "*.apiKey",
            "*.encryptedApiKey",
            "*.refreshToken",
            "*.encryptedRefreshToken",
            "*.password",
            "*.passwordHash",
            "*.transcript",
            "*.transcriptText",
            "*.extractedText",
            "*.prompt",
            "*.content",
            "*.audio",
            "*.rawAudio",
          ],
          censor: "[REDACTED]",
        },
      },
      dest
    );
    spyLogger.info(
      {
        meta: {
          transcript: SECRET_TRANSCRIPT,
          transcriptText: SECRET_TRANSCRIPT,
          extractedText: SECRET_OCR,
          refreshToken: SECRET_TOKEN,
        },
      },
      "privacy.redaction_probe"
    );
    const probeOutput = captured.join("");
    expect(probeOutput).not.toContain(SECRET_TRANSCRIPT);
    expect(probeOutput).not.toContain(SECRET_OCR);
    expect(probeOutput).not.toContain(SECRET_TOKEN);
    expect(probeOutput).toContain("[REDACTED]");

    // 2. Spy on application logger during full export + purge + sweep lifecycle
    const logPayloads: string[] = [];
    const infoSpy = vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      logPayloads.push(JSON.stringify(args));
    });
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
      logPayloads.push(JSON.stringify(args));
    });
    try {
      const { user } = await createUserWithSession("log-spy@test.local");
      const seeded = await seedRichLectureNotebook(user.id, "zero");
      await exportNotebookToDrive(seeded.nb.id, user.id, { adapter: new MockDriveAdapter() });
      await runCleanupSweep();

      const allLogs = logPayloads.join("\n");
      expect(allLogs).toContain("drive.export_finished");
      expect(allLogs).toContain("privacy.notebook_purged");
      expect(allLogs).not.toContain(SECRET_TRANSCRIPT);
      expect(allLogs).not.toContain(SECRET_OCR);
      expect(allLogs).not.toContain(SECRET_TOKEN);
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("Addendum §4(10)(d): preserves ALL data when Drive upload fails midway, then purges ONLY after retry succeeds", async () => {
    const { user } = await createUserWithSession("retry-midway@test.local");
    const seeded = await seedRichLectureNotebook(user.id, "zero");
    const mockAdapter = new MockDriveAdapter();

    // Fail specifically on README.txt (last file) so some files upload and one fails midway
    mockAdapter.uploadHook = async (params) => {
      if (params.fileName === "README.txt") {
        throw new Error("Simulated transient network failure");
      }
    };

    const firstAttempt = await exportNotebookToDrive(seeded.nb.id, user.id, {
      adapter: mockAdapter,
      maxFileRetries: 2,
      retryDelayMs: 0,
    });
    expect(firstAttempt.allSucceeded).toBe(false);
    expect(firstAttempt.purged).toBe(false);
    expect(firstAttempt.export.status).toBe("partial");
    expect(firstAttempt.failedFiles.some((f) => f.relativePath === "README.txt")).toBe(true);

    // CRITICAL: verify ALL data & blobs are preserved intact!
    const nbMidway = await prisma.notebook.findUnique({ where: { id: seeded.nb.id } });
    expect(nbMidway?.contentPurgedAt).toBeNull();
    const srcMidway = await prisma.source.findUnique({ where: { id: seeded.transcriptSource.id } });
    expect(srcMidway?.extractedText).toBe(SECRET_TRANSCRIPT);
    expect(await blobStore.exists(seeded.blobs.boardBlobKey)).toBe(true);
    expect(await blobStore.exists(seeded.blobs.slidesBlobKey)).toBe(true);
    expect(await prisma.note.count({ where: { notebookId: seeded.nb.id } })).toBe(1);
    expect(await prisma.chatMessage.count({ where: { notebookId: seeded.nb.id } })).toBe(1);

    // Clear fault & retry failed uploads
    mockAdapter.uploadHook = null;
    const retryRes = await retryFailedDriveExports(seeded.nb.id, user.id, {
      adapter: mockAdapter,
      maxFileRetries: 2,
      retryDelayMs: 0,
    });
    expect(retryRes.allSucceeded).toBe(true);
    expect(retryRes.purged).toBe(true);
    expect(retryRes.export.status).toBe("completed");
    expect(retryRes.failedFiles.length).toBe(0);

    // NOW content and blobs must be completely purged!
    const nbAfter = await prisma.notebook.findUnique({ where: { id: seeded.nb.id } });
    expect(nbAfter?.contentPurgedAt).not.toBeNull();
    const srcAfter = await prisma.source.findUnique({ where: { id: seeded.transcriptSource.id } });
    expect(srcAfter?.extractedText).toBeNull();
    expect(srcAfter?.status).toBe("purged");
    expect(await blobStore.exists(seeded.blobs.boardBlobKey)).toBe(false);
    expect(await blobStore.exists(seeded.blobs.slidesBlobKey)).toBe(false);
    expect(await prisma.note.count({ where: { notebookId: seeded.nb.id } })).toBe(0);
    expect(await prisma.chatMessage.count({ where: { notebookId: seeded.nb.id } })).toBe(0);
  });

  it("gates sharing strictly: 409 on zero-retention, works & revokes on N-day retention", async () => {
    const { user, cookieHeader } = await createUserWithSession("sharing@test.local");
    const zeroNb = await prisma.notebook.create({
      data: { ownerId: user.id, title: "Zero NB", retentionMode: "zero" },
    });
    const daysNb = await prisma.notebook.create({
      data: {
        ownerId: user.id,
        title: "Days NB",
        retentionMode: "days",
        expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
      },
    });
    await prisma.studioArtifact.create({
      data: {
        notebookId: daysNb.id,
        type: "report",
        title: "Shared Report",
        status: "ready",
        contentJson: JSON.stringify({ markdown: "# Public Study Guide" }),
      },
    });

    // Zero retention -> 409 Conflict
    const zeroRes = await app.inject({
      method: "POST",
      url: `/api/v1/notebooks/${zeroNb.id}/share`,
      headers: { cookie: cookieHeader },
      payload: { role: "viewer" },
    });
    expect(zeroRes.statusCode).toBe(409);
    expect(zeroRes.json().error).toMatch(/Google Drive/i);

    // Days retention -> 201 Created, token hashed at rest
    const daysRes = await app.inject({
      method: "POST",
      url: `/api/v1/notebooks/${daysNb.id}/share`,
      headers: { cookie: cookieHeader },
      payload: { role: "editor" },
    });
    expect(daysRes.statusCode).toBe(201);
    const { shareLink, token } = daysRes.json();
    const dbRow = await prisma.shareLink.findUnique({ where: { id: shareLink.id } });
    expect(dbRow?.tokenHash).not.toBe(token);
    expect(dbRow?.tokenHash).toBe(hashToken(token));

    // Public GET /share/:token succeeds without cookies and never leaks tokenHash
    const viewRes = await app.inject({ method: "GET", url: `/api/v1/share/${token}` });
    expect(viewRes.statusCode).toBe(200);
    const viewBody = viewRes.json();
    expect(viewBody.role).toBe("editor");
    expect(viewBody.notebook.title).toBe("Days NB");
    expect(viewBody.artifacts.length).toBe(1);
    expect(JSON.stringify(viewBody)).not.toContain(dbRow!.tokenHash);

    // Revoke -> subsequent GET returns 410
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/share/${shareLink.id}`,
      headers: { cookie: cookieHeader },
    });
    expect(delRes.statusCode).toBe(200);
    const afterRevoke = await app.inject({ method: "GET", url: `/api/v1/share/${token}` });
    expect(afterRevoke.statusCode).toBe(410);
  });

  it("builds a valid ZIP fallback matching the exact Drive folder layout and serves /export-zip", async () => {
    const { user, cookieHeader } = await createUserWithSession("zip-fallback@test.local");
    const seeded = await seedRichLectureNotebook(user.id, "days");

    const zipRes = await buildNotebookZipBuffer(seeded.nb.id, user.id);
    expect(zipRes.folderName).toBe("Lecture Notes/Physics 101- Quantum-Optics- Lecture - 2026-05-10 14-45");

    const loaded = await JSZip.loadAsync(zipRes.buffer);
    const paths = Object.keys(loaded.files);
    expect(paths).toContain(`${zipRes.folderName}/README.txt`);
    expect(paths).toContain(`${zipRes.folderName}/Transcript.txt`);
    expect(paths).toContain(`${zipRes.folderName}/Summary.md`);
    expect(paths).toContain(`${zipRes.folderName}/Flashcards.csv`);
    expect(paths).toContain(`${zipRes.folderName}/Flashcards-Anki.tsv`);
    expect(paths).toContain(`${zipRes.folderName}/Board Notes.txt`);
    expect(paths.some((p) => p.startsWith(`${zipRes.folderName}/Board Photos/`))).toBe(true);

    const readme = await loaded.file(`${zipRes.folderName}/README.txt`)!.async("string");
    expect(readme).toContain("Physics 101: Quantum/Optics? Lecture*");
    expect(readme).toContain("Asia/Kolkata");
    expect(readme).toContain("en, hi");

    // Verify HTTP download route
    const httpRes = await app.inject({
      method: "GET",
      url: `/api/v1/notebooks/${seeded.nb.id}/export-zip`,
      headers: { cookie: cookieHeader },
    });
    expect(httpRes.statusCode).toBe(200);
    expect(httpRes.headers["content-type"]).toBe("application/zip");
    const httpZip = await JSZip.loadAsync(httpRes.rawPayload);
    expect(httpZip.file(`${zipRes.folderName}/README.txt`)).not.toBeNull();
  });

  it("purges expired N-day notebooks, deletes completed board photos, and revokes Drive tokens on disconnect", async () => {
    const { user, cookieHeader } = await createUserWithSession("expire-disconnect@test.local");
    const mockAdapter = new MockDriveAdapter();
    setDriveAdapterOverride(() => mockAdapter);

    // Seed Drive connection with encrypted refresh token
    await prisma.driveConnection.create({
      data: {
        userId: user.id,
        googleEmail: "lecturer@example.edu",
        encryptedRefreshToken: encryptString(SECRET_TOKEN),
        scope: DRIVE_OAUTH_SCOPE,
      },
    });

    // Disconnect revokes token & wipes encryptedRefreshToken
    const discRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/drive/disconnect",
      headers: { cookie: cookieHeader },
    });
    expect(discRes.statusCode).toBe(200);
    expect(mockAdapter.revokedTokens).toEqual([SECRET_TOKEN]);
    const connAfter = await prisma.driveConnection.findUnique({ where: { userId: user.id } });
    expect(connAfter?.revokedAt).not.toBeNull();
    expect(connAfter?.encryptedRefreshToken).toBe("");

    // Completed Drive export + lingering board photo blob gets cleaned up by sweep
    const boardKey = await blobStore.put("board_done", Buffer.from("DONE_BOARD_IMG"), "jpg");
    const exportedNb = await prisma.notebook.create({
      data: {
        ownerId: user.id,
        title: "Exported Board NB",
        retentionMode: "days",
        expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
      },
    });
    await prisma.driveExport.create({
      data: {
        notebookId: exportedNb.id,
        status: "completed",
        folderId: "f1",
        folderName: "Exported",
        completedAt: new Date(),
      },
    });
    const boardSrc = await prisma.source.create({
      data: {
        notebookId: exportedNb.id,
        type: "board_photo",
        title: "Board Done",
        blobKey: boardKey,
        status: "ready",
        extractedText: "Equation E=mc^2",
      },
    });

    // Expired N-day notebook gets purged by runCleanupSweep
    const expiredNb = await prisma.notebook.create({
      data: {
        ownerId: user.id,
        title: "Expired Retention NB",
        retentionMode: "days",
        expiresAt: new Date(Date.now() - 10_000),
      },
    });
    await prisma.note.create({
      data: { notebookId: expiredNb.id, title: "Old Note", content: "Secret old note" },
    });

    const sweep = await runCleanupSweep({ now: new Date() });
    expect(sweep.deletedBoardPhotos).toBeGreaterThanOrEqual(1);
    expect(sweep.purgedNotebooks).toBeGreaterThanOrEqual(1);
    expect(await blobStore.exists(boardKey)).toBe(false);
    const boardAfter = await prisma.source.findUnique({ where: { id: boardSrc.id } });
    expect(boardAfter?.blobKey).toBeNull();
    const nbAfter = await prisma.notebook.findUnique({ where: { id: expiredNb.id } });
    expect(nbAfter?.contentPurgedAt).not.toBeNull();
    expect(await prisma.note.count({ where: { notebookId: expiredNb.id } })).toBe(0);
  });

  it("blocks SSRF URLs in fast research and falls back gracefully in deep research without Gemini key", async () => {
    const { user, cookieHeader } = await createUserWithSession("research@test.local");
    const nb = await prisma.notebook.create({
      data: { ownerId: user.id, title: "Research NB", retentionMode: "days" },
    });

    setResearchUrlValidator(async (raw) => {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad protocol");
      if (["localhost", "127.0.0.1", "169.254.169.254"].includes(u.hostname)) {
        throw new Error("Private IP addresses are blocked");
      }
      return u;
    });
    setResearchSearchProvider(async () => [
      { title: "MDN Docs", url: "https://developer.mozilla.org/en-US/", snippet: "Web docs", domain: "developer.mozilla.org" },
      { title: "Localhost Attack", url: "http://127.0.0.1:8080/admin", snippet: "evil", domain: "127.0.0.1" },
      { title: "Metadata Attack", url: "http://169.254.169.254/latest/meta-data", snippet: "evil", domain: "169.254.169.254" },
      { title: "File Attack", url: "file:///etc/passwd", snippet: "evil", domain: "" },
    ]);

    const fastRes = await app.inject({
      method: "POST",
      url: `/api/v1/notebooks/${nb.id}/research/fast`,
      headers: { cookie: cookieHeader },
      payload: { query: "modern web APIs" },
    });
    expect(fastRes.statusCode).toBe(200);
    const fastBody = fastRes.json();
    expect(fastBody.candidates.length).toBe(1);
    expect(fastBody.candidates[0].url).toBe("https://developer.mozilla.org/en-US/");
    expect(fastBody.skippedUnsafeCount).toBe(3);

    // Deep research enqueues job and falls back gracefully without GEMINI_API_KEY
    const deepRes = await app.inject({
      method: "POST",
      url: `/api/v1/notebooks/${nb.id}/research/deep`,
      headers: { cookie: cookieHeader },
      payload: { query: "quantum error correction", autoImportSources: false },
    });
    expect(deepRes.statusCode).toBe(202);
    const { job } = deepRes.json();
    expect(job.type).toBe("research.deep");

    // Wait for the job queued via setImmediate (or trigger tick if idle) to finish
    let doneJob = await prisma.job.findUnique({ where: { id: job.id } });
    const deadline = Date.now() + 5000;
    while (doneJob && (doneJob.status === "queued" || doneJob.status === "running") && Date.now() < deadline) {
      await jobQueue.tick();
      await new Promise((r) => setTimeout(r, 50));
      doneJob = await prisma.job.findUnique({ where: { id: job.id } });
    }
    expect(doneJob?.status).toBe("completed");
    const sources = await prisma.source.findMany({ where: { notebookId: nb.id, type: "research" } });
    expect(sources.length).toBe(1);
    expect(sources[0].title).toContain("Deep Research:");

    // Give any fire-and-forget follow-up enqueue tick a moment before test teardown
    await new Promise((r) => setTimeout(r, 150));
  });
});
