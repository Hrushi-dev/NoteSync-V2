import { EventEmitter } from "node:events";
import { prisma } from "../lib/db.js";
import { logger } from "../lib/logger.js";

export type JobHandler = (job: {
  id: string;
  userId: string;
  notebookId: string | null;
  type: string;
  payload: Record<string, unknown>;
  updateProgress: (progress: number, stage: string) => Promise<void>;
}) => Promise<Record<string, unknown> | void>;

class JobQueue extends EventEmitter {
  private handlers = new Map<string, JobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private processing = false;

  register(type: string, handler: JobHandler) {
    this.handlers.set(type, handler);
  }

  async enqueue(params: {
    userId: string;
    notebookId?: string;
    type: string;
    payload: Record<string, unknown>;
    maxAttempts?: number;
  }) {
    const job = await prisma.job.create({
      data: {
        userId: params.userId,
        notebookId: params.notebookId ?? null,
        type: params.type,
        status: "queued",
        progress: 0,
        stage: "queued",
        payloadJson: JSON.stringify(params.payload),
        maxAttempts: params.maxAttempts ?? 3,
      },
    });
    this.emit("job:update", job);
    setImmediate(() => void this.tick());
    return job;
  }

  start(intervalMs = 1000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick() {
    if (this.processing) return;
    this.processing = true;
    try {
      const next = await prisma.job.findFirst({
        where: {
          status: "queued",
          runAt: { lte: new Date() },
        },
        orderBy: { createdAt: "asc" },
      });
      if (!next) return;

      const handler = this.handlers.get(next.type);
      if (!handler) {
        await prisma.job.update({
          where: { id: next.id },
          data: { status: "failed", error: `No handler registered for ${next.type}` },
        });
        return;
      }

      const claimed = await prisma.job.update({
        where: { id: next.id },
        data: { status: "running", lockedAt: new Date(), attempts: { increment: 1 } },
      });
      this.emit("job:update", claimed);

      const updateProgress = async (progress: number, stage: string) => {
        const updated = await prisma.job.update({
          where: { id: claimed.id },
          data: { progress: Math.max(0, Math.min(100, Math.round(progress))), stage },
        });
        this.emit("job:update", updated);
      };

      try {
        const payload = JSON.parse(claimed.payloadJson || "{}") as Record<string, unknown>;
        const result = await handler({
          id: claimed.id,
          userId: claimed.userId,
          notebookId: claimed.notebookId,
          type: claimed.type,
          payload,
          updateProgress,
        });
        const done = await prisma.job.update({
          where: { id: claimed.id },
          data: {
            status: "completed",
            progress: 100,
            stage: "completed",
            resultJson: result ? JSON.stringify(result) : null,
            error: null,
          },
        });
        this.emit("job:update", done);
      } catch (err) {
        const errMsg = (err as Error).message || "Job execution failed";
        const shouldRetry = claimed.attempts < claimed.maxAttempts;
        const failed = await prisma.job.update({
          where: { id: claimed.id },
          data: shouldRetry
            ? {
                status: "queued",
                runAt: new Date(Date.now() + 1500 * 2 ** claimed.attempts),
                error: errMsg,
                stage: "retrying",
              }
            : { status: "failed", error: errMsg, stage: "failed" },
        });
        logger.warn({ jobId: claimed.id, type: claimed.type, attempts: claimed.attempts, shouldRetry }, "job.failed");
        this.emit("job:update", failed);
      }
    } finally {
      this.processing = false;
    }
  }
}

export const jobQueue = new JobQueue();
