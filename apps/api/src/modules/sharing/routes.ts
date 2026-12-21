import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { generateToken, hashToken } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { requireUser } from "../auth/routes.js";

const CreateShareSchema = z.object({
  role: z.enum(["viewer", "editor"]).default("viewer"),
  artifactId: z.string().min(1).optional(),
  expiresInHours: z.number().int().min(1).max(24 * 30).optional(),
});

export async function sharingRoutes(app: FastifyInstance) {
  app.get("/notebooks/:id/share", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const links = await prisma.shareLink.findMany({
      where: { notebookId, revokedAt: null },
      select: {
        id: true,
        notebookId: true,
        artifactId: true,
        role: true,
        expiresAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    return {
      retentionMode: nb.retentionMode,
      sharingAllowed: nb.retentionMode === "days",
      driveFolderUrl: nb.driveFolderUrl,
      links,
    };
  });

  app.post("/notebooks/:id/share", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    // Addendum §5 mandatory rule: zero-retention notebooks share strictly via Google Drive permissions.
    if (nb.retentionMode === "zero") {
      return reply.code(409).send({
        error:
          "In-app share links are disabled for Zero-Retention notebooks. Sharing happens via Google Drive's native permissions on your exported folder, or switch this notebook to N-day retention in Settings.",
        code: "ZERO_RETENTION_SHARING_DISABLED",
        driveFolderUrl: nb.driveFolderUrl,
      });
    }

    const parsed = CreateShareSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid share request" });
    }

    if (parsed.data.artifactId) {
      const artifact = await prisma.studioArtifact.findFirst({
        where: { id: parsed.data.artifactId, notebookId },
        select: { id: true },
      });
      if (!artifact) return reply.code(404).send({ error: "Artifact not found in this notebook" });
    }

    const rawToken = generateToken(24);
    const tokenHash = hashToken(rawToken);
    const expiresAt = parsed.data.expiresInHours
      ? new Date(Date.now() + parsed.data.expiresInHours * 3600_000)
      : nb.expiresAt ?? new Date(Date.now() + 7 * 24 * 3600_000);

    const shareLink = await prisma.shareLink.create({
      data: {
        notebookId,
        artifactId: parsed.data.artifactId ?? null,
        tokenHash,
        role: parsed.data.role,
        expiresAt,
      },
      select: {
        id: true,
        notebookId: true,
        artifactId: true,
        role: true,
        expiresAt: true,
        createdAt: true,
      },
    });

    return reply.code(201).send({
      shareLink,
      token: rawToken,
      sharePath: `/share/${rawToken}`,
    });
  });

  app.delete("/share/:shareId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const shareId = (req.params as { shareId: string }).shareId;
    const existing = await prisma.shareLink.findFirst({
      where: { id: shareId, notebook: { ownerId: user.id } },
      select: { id: true, revokedAt: true },
    });
    if (!existing) return reply.code(404).send({ error: "Share link not found" });

    const revokedAt = existing.revokedAt ?? new Date();
    if (!existing.revokedAt) {
      await prisma.shareLink.update({
        where: { id: shareId },
        data: { revokedAt },
      });
    }
    return { ok: true, id: shareId, revokedAt: revokedAt.toISOString() };
  });

  app.get("/share/:token", async (req, reply) => {
    const rawToken = (req.params as { token: string }).token;
    if (!rawToken || rawToken.length < 16) {
      return reply.code(404).send({ error: "Share link not found" });
    }
    const link = await prisma.shareLink.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: {
        notebook: {
          select: {
            id: true,
            title: true,
            type: true,
            lectureDate: true,
            timezone: true,
            durationSec: true,
            languagesJson: true,
            retentionMode: true,
            contentPurgedAt: true,
            driveFolderUrl: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!link) return reply.code(404).send({ error: "Share link not found" });
    if (link.revokedAt) return reply.code(410).send({ error: "This share link has been revoked" });
    if (link.expiresAt && link.expiresAt <= new Date()) {
      return reply.code(410).send({ error: "This share link has expired" });
    }
    if (link.notebook.retentionMode === "zero" || link.notebook.contentPurgedAt) {
      return reply.code(410).send({
        error: "Shared content is no longer available under the notebook's retention policy",
        driveFolderUrl: link.notebook.driveFolderUrl,
      });
    }

    const artifacts = await prisma.studioArtifact.findMany({
      where: {
        notebookId: link.notebookId,
        status: "ready",
        purgedAt: null,
        ...(link.artifactId ? { id: link.artifactId } : {}),
      },
      select: {
        id: true,
        type: true,
        subtype: true,
        title: true,
        status: true,
        contentJson: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const notes = link.artifactId
      ? []
      : await prisma.note.findMany({
          where: { notebookId: link.notebookId },
          select: { id: true, title: true, content: true, updatedAt: true },
          orderBy: { updatedAt: "desc" },
        });

    let languages: string[] = [];
    if (link.notebook.languagesJson) {
      try {
        languages = JSON.parse(link.notebook.languagesJson) as string[];
      } catch {
        languages = [];
      }
    }

    return {
      role: link.role,
      expiresAt: link.expiresAt?.toISOString() ?? null,
      scopedArtifactId: link.artifactId,
      notebook: {
        id: link.notebook.id,
        title: link.notebook.title,
        type: link.notebook.type,
        lectureDate: link.notebook.lectureDate?.toISOString() ?? null,
        timezone: link.notebook.timezone,
        durationSec: link.notebook.durationSec,
        languages,
        driveFolderUrl: link.notebook.driveFolderUrl,
        updatedAt: link.notebook.updatedAt.toISOString(),
      },
      artifacts: artifacts.map((a) => ({
        id: a.id,
        type: a.type,
        subtype: a.subtype,
        title: a.title,
        status: a.status,
        content: a.contentJson ? safeJsonParse(a.contentJson) : null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
      })),
      notes,
    };
  });
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
