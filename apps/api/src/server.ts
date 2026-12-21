import Fastify from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/db.js";
import { jobQueue } from "./queue/jobQueue.js";
import { authRoutes, getOptionalUser } from "./modules/auth/routes.js";
import { settingsRoutes } from "./modules/settings/routes.js";
import { notebookRoutes } from "./modules/notebooks/routes.js";
import { sourceRoutes } from "./modules/sources/routes.js";
import { registerIngestionJob } from "./modules/ingestion/pipeline.js";
import { chatRoutes } from "./modules/chat/routes.js";
import {
  studioRoutes,
  registerCoreStudioJobs,
  registerMediaGenerator,
  registerInteractiveHook,
} from "./modules/studio/routes.js";
import { MEDIA_STUDIO_TYPES } from "./modules/studio/types.js";
import {
  generateMediaArtifact,
  answerAudioInteractiveQuestion,
} from "./modules/studio/mediaGenerators.js";
import { lectureRoutes, registerLectureJobs } from "./modules/lectures/routes.js";
import { researchRoutes, registerResearchJobs } from "./modules/research/routes.js";
import { sharingRoutes } from "./modules/sharing/routes.js";
import { driveRoutes } from "./modules/drive/routes.js";
import { startCleanupWorker, stopCleanupWorker } from "./modules/privacy/cleanupWorker.js";

export async function buildApp() {
  const app = Fastify({ logger: false });

  await app.register(cors, {
    origin: env.APP_ORIGIN,
    credentials: true,
  });

  await app.register(cookie, {
    secret: env.SESSION_SECRET,
  });

  await app.register(multipart, {
    limits: {
      fileSize: env.MAX_UPLOAD_MB * 1024 * 1024,
      files: 10,
    },
  });

  app.get("/health", async () => ({
    status: "ok",
    service: "notesync-v2-api",
    time: new Date().toISOString(),
  }));

  await app.register(
    async (v1) => {
      await v1.register(authRoutes);
      await v1.register(settingsRoutes);
      await v1.register(notebookRoutes);
      await v1.register(sourceRoutes);
      await v1.register(chatRoutes);
      await v1.register(studioRoutes);
      await v1.register(lectureRoutes);
      await v1.register(researchRoutes);
      await v1.register(sharingRoutes);
      await v1.register(driveRoutes);

      // SSE job progress stream
      v1.get("/events/stream", async (req, reply) => {
        const user = await getOptionalUser(req);
        if (!user) return reply.code(401).send({ error: "Authentication required" });
        const notebookId = (req.query as { notebookId?: string }).notebookId;

        reply.raw.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

        const listener = (job: { id: string; userId: string; notebookId: string | null; type: string; status: string; progress: number; stage: string | null; error: string | null }) => {
          if (job.userId !== user.id) return;
          if (notebookId && job.notebookId !== notebookId) return;
          reply.raw.write(
            `event: job\ndata: ${JSON.stringify({
              id: job.id,
              notebookId: job.notebookId,
              type: job.type,
              status: job.status,
              progress: job.progress,
              stage: job.stage,
              error: job.error,
            })}\n\n`
          );
        };

        jobQueue.on("job:update", listener);
        const keepAlive = setInterval(() => {
          reply.raw.write(": ping\n\n");
        }, 20_000);

        req.raw.on("close", () => {
          clearInterval(keepAlive);
          jobQueue.off("job:update", listener);
        });
      });

      v1.get("/jobs/:jobId", async (req, reply) => {
        const user = await getOptionalUser(req);
        if (!user) return reply.code(401).send({ error: "Authentication required" });
        const jobId = (req.params as { jobId: string }).jobId;
        const job = await prisma.job.findFirst({ where: { id: jobId, userId: user.id } });
        if (!job) return reply.code(404).send({ error: "Job not found" });
        return { job };
      });
    },
    { prefix: "/api/v1" }
  );

  registerIngestionJob();
  registerCoreStudioJobs();
  for (const type of MEDIA_STUDIO_TYPES) {
    registerMediaGenerator(type, (ctx) =>
      generateMediaArtifact(type, {
        userId: ctx.userId,
        notebookId: ctx.notebookId,
        artifactId: ctx.artifactId,
        title: ctx.title,
        sourcesText: ctx.sourcesPrompt,
        options: ctx.options as unknown as Record<string, unknown>,
        updateProgress: ctx.updateProgress,
      })
    );
  }
  registerInteractiveHook("audio", async (params) => {
    const result = await answerAudioInteractiveQuestion(
      params.artifactContent,
      params.sourcesText,
      params.question,
      params.userId,
      params.notebookId
    );
    return result as unknown as Record<string, unknown>;
  });
  registerLectureJobs();
  registerResearchJobs();
  return app;
}

const isEntrypoint = process.argv[1]?.replace(/\\/g, "/").endsWith("/server.ts") || process.argv[1]?.replace(/\\/g, "/").endsWith("/server.js");

if (isEntrypoint) {
  buildApp()
    .then(async (app) => {
      await app.listen({ port: env.PORT, host: env.HOST });
      jobQueue.start(1000);
      startCleanupWorker();
      app.addHook("onClose", async () => {
        stopCleanupWorker();
        jobQueue.stop();
      });

      const shutdown = async () => {
        await app.close().catch(() => {});
        process.exit(0);
      };
      process.once("SIGINT", () => void shutdown());
      process.once("SIGTERM", () => void shutdown());

      logger.info(
        {
          port: env.PORT,
          geminiConfigured: Boolean(env.GEMINI_API_KEY),
          chatModel: env.CHAT_MODEL,
          ollamaUrl: env.LOCAL_OLLAMA_URL,
        },
        "notesync-v2 API listening"
      );
    })
    .catch((err) => {
      logger.error({ err: (err as Error).message }, "Failed to start API server");
      process.exit(1);
    });
}
