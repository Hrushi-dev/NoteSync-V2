import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import { decryptString, encryptString } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { requireUser } from "../auth/routes.js";
import {
  DRIVE_OAUTH_SCOPE,
  buildDriveOAuthUrl,
  exchangeDriveOAuthCode,
  isGoogleDriveOAuthConfigured,
  resolveDriveAdapterForUser,
  signOAuthState,
  verifyOAuthState,
} from "./adapter.js";
import {
  buildNotebookZipBuffer,
  exportNotebookToDrive,
  retryFailedDriveExports,
} from "./exporter.js";

const DriveExportBodySchema = z.object({
  uploadTypes: z.array(z.string()).optional(),
  purgeAfterExport: z.boolean().optional(),
});

export async function driveRoutes(app: FastifyInstance) {
  app.get("/auth/drive/start", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;

    const configured = isGoogleDriveOAuthConfigured();
    if (!configured) {
      return {
        configured: false,
        mockMode: true,
        scope: DRIVE_OAUTH_SCOPE,
        message:
          "Google Drive OAuth credentials (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) are not configured. Exports will use mock mode or ZIP download fallback.",
      };
    }

    const state = signOAuthState(user.id);
    const url = buildDriveOAuthUrl(state);
    const redirect = (req.query as { redirect?: string }).redirect === "1";
    if (redirect) {
      return reply.redirect(url);
    }
    return {
      configured: true,
      mockMode: false,
      scope: DRIVE_OAUTH_SCOPE,
      url,
    };
  });

  app.get("/auth/drive/callback", async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    const wantsJson = (req.headers.accept ?? "").includes("application/json");

    if (q.error) {
      if (wantsJson) return reply.code(400).send({ error: `Drive authorization denied: ${q.error}` });
      return reply.redirect(`${env.APP_ORIGIN}/?drive=error`);
    }
    if (!q.code || !q.state) {
      return reply.code(400).send({ error: "Missing OAuth code or state" });
    }
    const verified = verifyOAuthState(q.state);
    if (!verified) {
      return reply.code(400).send({ error: "Invalid or expired OAuth state" });
    }

    try {
      const tokens = await exchangeDriveOAuthCode(q.code);
      const encryptedRefreshToken = encryptString(tokens.refreshToken);

      await prisma.driveConnection.upsert({
        where: { userId: verified.userId },
        create: {
          userId: verified.userId,
          googleEmail: tokens.email,
          encryptedRefreshToken,
          scope: DRIVE_OAUTH_SCOPE,
          revokedAt: null,
        },
        update: {
          googleEmail: tokens.email,
          encryptedRefreshToken,
          scope: DRIVE_OAUTH_SCOPE,
          connectedAt: new Date(),
          revokedAt: null,
        },
      });

      if (wantsJson) {
        return { ok: true, googleEmail: tokens.email, scope: DRIVE_OAUTH_SCOPE };
      }
      return reply.redirect(`${env.APP_ORIGIN}/?drive=connected`);
    } catch (err) {
      const msg = (err as Error).message || "Drive OAuth callback failed";
      if (wantsJson) return reply.code(400).send({ error: msg });
      return reply.redirect(`${env.APP_ORIGIN}/?drive=error`);
    }
  });

  app.post("/auth/drive/disconnect", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;

    const conn = await prisma.driveConnection.findUnique({ where: { userId: user.id } });
    if (!conn) {
      return { ok: true, disconnected: true, revoked: false };
    }

    let revoked = false;
    if (conn.encryptedRefreshToken) {
      try {
        const refreshToken = decryptString(conn.encryptedRefreshToken);
        const adapter = await resolveDriveAdapterForUser(user.id);
        revoked = await adapter.revokeToken(refreshToken);
      } catch {
        revoked = false;
      }
    }

    await prisma.driveConnection.update({
      where: { id: conn.id },
      data: {
        encryptedRefreshToken: "",
        revokedAt: new Date(),
      },
    });

    return { ok: true, disconnected: true, revoked };
  });

  app.get("/notebooks/:id/drive-export", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const [conn, latestExport] = await Promise.all([
      prisma.driveConnection.findUnique({
        where: { userId: user.id },
        select: { googleEmail: true, scope: true, connectedAt: true, revokedAt: true, rootFolderId: true },
      }),
      prisma.driveExport.findFirst({
        where: { notebookId },
        include: { files: { orderBy: { createdAt: "asc" } } },
        orderBy: { startedAt: "desc" },
      }),
    ]);

    const connected = Boolean(conn && !conn.revokedAt);
    return {
      driveConnected: connected,
      mockMode: !isGoogleDriveOAuthConfigured() || !connected,
      connection: connected ? conn : null,
      retentionMode: nb.retentionMode,
      driveFolderId: nb.driveFolderId,
      driveFolderUrl: nb.driveFolderUrl,
      contentPurgedAt: nb.contentPurgedAt?.toISOString() ?? null,
      export: latestExport,
    };
  });

  app.post("/notebooks/:id/drive-export", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = DriveExportBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid request" });

    const result = await exportNotebookToDrive(notebookId, user.id, {
      uploadTypes: parsed.data.uploadTypes,
      purgeAfterExport: parsed.data.purgeAfterExport,
    });
    return result;
  });

  app.post("/notebooks/:id/drive-export/retry", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    try {
      const result = await retryFailedDriveExports(notebookId, user.id);
      return result;
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  });

  app.get("/notebooks/:id/export-zip", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const zip = await buildNotebookZipBuffer(notebookId, user.id);
    reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="${zip.fileName}"`)
      .header("X-Export-Folder", zip.folderName);
    return reply.send(zip.buffer);
  });
}
