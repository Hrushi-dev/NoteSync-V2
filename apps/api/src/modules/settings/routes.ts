import type { FastifyInstance } from "fastify";
import {
  ProviderTypeSchema,
  ProviderUpsertSchema,
  TaskRoutingSchema,
  UpdateSettingsSchema,
  type ProviderSummary,
  type ProviderType,
} from "@notesync/shared";
import { env } from "../../config/env.js";
import { decryptString, encryptString, maskApiKey } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { detectHardware } from "../../lib/hardware.js";
import { testProviderConnection } from "../../lib/providers.js";
import { requireUser } from "../auth/routes.js";

function toSummary(row: {
  id: string;
  provider: string;
  label: string;
  baseUrl: string | null;
  encryptedApiKey: string | null;
  keyHint: string | null;
  enabled: boolean;
  defaultChatModel: string | null;
  defaultEmbedModel: string | null;
  lastTestedAt: Date | null;
  lastTestOk: boolean | null;
}): ProviderSummary {
  return {
    id: row.id,
    provider: row.provider as ProviderType,
    label: row.label,
    baseUrl: row.baseUrl,
    hasApiKey: Boolean(row.encryptedApiKey),
    keyHint: row.keyHint,
    enabled: row.enabled,
    defaultChatModel: row.defaultChatModel,
    defaultEmbedModel: row.defaultEmbedModel,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastTestOk: row.lastTestOk,
  };
}

export async function settingsRoutes(app: FastifyInstance) {
  app.get("/settings", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    let settings = await prisma.userSettings.findUnique({ where: { userId: user.id } });
    if (!settings) {
      settings = await prisma.userSettings.create({
        data: {
          userId: user.id,
          retentionMode: env.DEFAULT_RETENTION_MODE,
          retentionDays: env.DEFAULT_RETENTION_DAYS,
        },
      });
    }
    return {
      settings: {
        theme: settings.theme,
        defaultLanguage: settings.defaultLanguage,
        chatModel: settings.chatModel || env.CHAT_MODEL,
        embedModel: settings.embedModel || env.EMBED_MODEL,
        ttsModel: settings.ttsModel || env.TTS_MODEL,
        imageModel: settings.imageModel || env.IMAGE_MODEL,
        videoModel: settings.videoModel || env.VIDEO_MODEL,
        retentionMode: settings.retentionMode,
        retentionDays: settings.retentionDays,
        driveUploadMode: settings.driveUploadMode,
        driveUploadTypes: JSON.parse(settings.driveUploadTypesJson || "[]"),
        taskRoutes: JSON.parse(settings.taskRoutesJson || "{}"),
        recordingConsentAcceptedAt: settings.recordingConsentAcceptedAt,
      },
      serverDefaults: {
        geminiConfigured: Boolean(env.GEMINI_API_KEY),
        openRouterConfigured: Boolean(env.OPENROUTER_API_KEY),
        ollamaUrl: env.LOCAL_OLLAMA_URL,
        chatModel: env.CHAT_MODEL,
        embedModel: env.EMBED_MODEL,
        transcribeModel: env.TRANSCRIBE_MODEL,
        ttsModel: env.TTS_MODEL,
        imageModel: env.IMAGE_MODEL,
        videoModel: env.VIDEO_MODEL,
      },
    };
  });

  app.patch("/settings", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = UpdateSettingsSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const d = parsed.data;
    const updated = await prisma.userSettings.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        ...(d.theme ? { theme: d.theme } : {}),
        ...(d.defaultLanguage ? { defaultLanguage: d.defaultLanguage } : {}),
        ...(d.chatModel !== undefined ? { chatModel: d.chatModel || null } : {}),
        ...(d.embedModel !== undefined ? { embedModel: d.embedModel || null } : {}),
        ...(d.ttsModel !== undefined ? { ttsModel: d.ttsModel || null } : {}),
        ...(d.imageModel !== undefined ? { imageModel: d.imageModel || null } : {}),
        ...(d.videoModel !== undefined ? { videoModel: d.videoModel || null } : {}),
        ...(d.retentionMode ? { retentionMode: d.retentionMode } : {}),
        ...(d.retentionDays !== undefined ? { retentionDays: d.retentionDays } : {}),
        ...(d.driveUploadMode ? { driveUploadMode: d.driveUploadMode } : {}),
        ...(d.driveUploadTypes ? { driveUploadTypesJson: JSON.stringify(d.driveUploadTypes) } : {}),
      },
      update: {
        ...(d.theme ? { theme: d.theme } : {}),
        ...(d.defaultLanguage ? { defaultLanguage: d.defaultLanguage } : {}),
        ...(d.chatModel !== undefined ? { chatModel: d.chatModel || null } : {}),
        ...(d.embedModel !== undefined ? { embedModel: d.embedModel || null } : {}),
        ...(d.ttsModel !== undefined ? { ttsModel: d.ttsModel || null } : {}),
        ...(d.imageModel !== undefined ? { imageModel: d.imageModel || null } : {}),
        ...(d.videoModel !== undefined ? { videoModel: d.videoModel || null } : {}),
        ...(d.retentionMode ? { retentionMode: d.retentionMode } : {}),
        ...(d.retentionDays !== undefined ? { retentionDays: d.retentionDays } : {}),
        ...(d.driveUploadMode ? { driveUploadMode: d.driveUploadMode } : {}),
        ...(d.driveUploadTypes ? { driveUploadTypesJson: JSON.stringify(d.driveUploadTypes) } : {}),
      },
    });
    return { settings: updated };
  });

  // ── BYOK & Local Model Providers ──────────────────────────────
  app.get("/providers", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const [configs, settings] = await Promise.all([
      prisma.userProviderConfig.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
      prisma.userSettings.findUnique({ where: { userId: user.id } }),
    ]);
    return {
      providers: configs.map(toSummary),
      serverGeminiConfigured: Boolean(env.GEMINI_API_KEY),
      taskRoutes: JSON.parse(settings?.taskRoutesJson || "{}"),
    };
  });

  app.put("/providers/:provider", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const providerParam = ProviderTypeSchema.safeParse((req.params as { provider: string }).provider);
    if (!providerParam.success) return reply.code(400).send({ error: "Unsupported provider type" });
    const provider = providerParam.data;

    const parsed = ProviderUpsertSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const d = parsed.data;

    const defaultLabels: Record<ProviderType, string> = {
      gemini: "Gemini (BYOK)",
      openrouter: "OpenRouter (BYOK)",
      openai_compatible: "Custom OpenAI-Compatible",
      ollama: "Local GPU Mode (Ollama)",
    };

    const existing = await prisma.userProviderConfig.findUnique({
      where: { userId_provider: { userId: user.id, provider } },
    });

    let encryptedApiKey = existing?.encryptedApiKey ?? null;
    let keyHint = existing?.keyHint ?? null;
    if (d.clearApiKey) {
      encryptedApiKey = null;
      keyHint = null;
    } else if (d.apiKey && d.apiKey.trim()) {
      encryptedApiKey = encryptString(d.apiKey.trim());
      keyHint = maskApiKey(d.apiKey.trim());
    }

    const baseUrl =
      d.baseUrl !== undefined
        ? d.baseUrl || null
        : existing?.baseUrl ??
          (provider === "openrouter"
            ? env.OPENROUTER_BASE_URL
            : provider === "ollama"
              ? env.LOCAL_OLLAMA_URL
              : null);

    const saved = await prisma.userProviderConfig.upsert({
      where: { userId_provider: { userId: user.id, provider } },
      create: {
        userId: user.id,
        provider,
        label: d.label || defaultLabels[provider],
        baseUrl,
        encryptedApiKey,
        keyHint,
        enabled: d.enabled ?? true,
        defaultChatModel: d.defaultChatModel || null,
        defaultEmbedModel: d.defaultEmbedModel || null,
      },
      update: {
        ...(d.label ? { label: d.label } : {}),
        baseUrl,
        encryptedApiKey,
        keyHint,
        ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
        ...(d.defaultChatModel !== undefined ? { defaultChatModel: d.defaultChatModel || null } : {}),
        ...(d.defaultEmbedModel !== undefined ? { defaultEmbedModel: d.defaultEmbedModel || null } : {}),
      },
    });
    return { provider: toSummary(saved) };
  });

  app.delete("/providers/:provider", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const providerParam = (req.params as { provider: string }).provider;
    await prisma.userProviderConfig.deleteMany({
      where: { userId: user.id, OR: [{ id: providerParam }, { provider: providerParam }] },
    });
    return { ok: true };
  });

  app.post("/providers/test", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const body = (req.body ?? {}) as {
      provider?: string;
      baseUrl?: string;
      apiKey?: string;
      model?: string;
    };
    const providerParsed = ProviderTypeSchema.safeParse(body.provider);
    if (!providerParsed.success) return reply.code(400).send({ error: "Invalid provider" });

    let apiKey = body.apiKey?.trim();
    let baseUrl = body.baseUrl?.trim();
    let model = body.model?.trim();

    if (!apiKey || !baseUrl) {
      const existing = await prisma.userProviderConfig.findUnique({
        where: { userId_provider: { userId: user.id, provider: providerParsed.data } },
      });
      if (!apiKey && existing?.encryptedApiKey) {
        apiKey = decryptString(existing.encryptedApiKey);
      }
      if (!baseUrl && existing?.baseUrl) baseUrl = existing.baseUrl;
      if (!model && existing?.defaultChatModel) model = existing.defaultChatModel;
    }

    const result = await testProviderConnection({
      provider: providerParsed.data,
      baseUrl,
      apiKey,
      model,
    });

    await prisma.userProviderConfig
      .updateMany({
        where: { userId: user.id, provider: providerParsed.data },
        data: { lastTestedAt: new Date(), lastTestOk: result.ok },
      })
      .catch(() => {});

    return result;
  });

  app.patch("/providers/routing", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = TaskRoutingSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message });
    const updated = await prisma.userSettings.upsert({
      where: { userId: user.id },
      create: { userId: user.id, taskRoutesJson: JSON.stringify(parsed.data) },
      update: { taskRoutesJson: JSON.stringify(parsed.data) },
    });
    return { taskRoutes: JSON.parse(updated.taskRoutesJson) };
  });

  // ── Local Hardware Probe & Model Download (Ollama) ────────────
  app.get("/providers/hardware", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const ollamaCfg = await prisma.userProviderConfig.findUnique({
      where: { userId_provider: { userId: user.id, provider: "ollama" } },
    });
    const profile = await detectHardware(ollamaCfg?.baseUrl || env.LOCAL_OLLAMA_URL);
    return profile;
  });

  app.post("/providers/local/pull", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const body = (req.body ?? {}) as { model?: string; baseUrl?: string };
    const model = body.model?.trim();
    if (!model || !/^[a-zA-Z0-9._:-]{2,80}$/.test(model)) {
      return reply.code(400).send({ error: "Invalid local model identifier" });
    }
    const ollamaCfg = await prisma.userProviderConfig.findUnique({
      where: { userId_provider: { userId: user.id, provider: "ollama" } },
    });
    const cleanBase = (body.baseUrl || ollamaCfg?.baseUrl || env.LOCAL_OLLAMA_URL)
      .replace(/\/+$/, "")
      .replace(/\/v1$/, "");

    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    try {
      const upstream = await fetch(`${cleanBase}/api/pull`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: model, stream: true }),
      });
      if (!upstream.ok || !upstream.body) {
        reply.raw.write(`data: ${JSON.stringify({ status: "error", error: `Ollama HTTP ${upstream.status}` })}\n\n`);
        reply.raw.end();
        return;
      }
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) {
            reply.raw.write(`data: ${line.trim()}\n\n`);
          }
        }
      }
      if (buffer.trim()) reply.raw.write(`data: ${buffer.trim()}\n\n`);
      reply.raw.write(`data: ${JSON.stringify({ status: "done", model })}\n\n`);
    } catch (err) {
      reply.raw.write(
        `data: ${JSON.stringify({ status: "error", error: (err as Error).message || "Could not reach Ollama" })}\n\n`
      );
    } finally {
      reply.raw.end();
    }
  });

  // ── Usage & Privacy Audit ─────────────────────────────────────
  app.get("/usage", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const records = await prisma.usageRecord.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const totals = records.reduce(
      (acc, r) => {
        acc.inputTokens += r.inputTokens;
        acc.outputTokens += r.outputTokens;
        acc.estimatedCostUsd += r.estimatedCostUsd;
        return acc;
      },
      { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 }
    );
    return {
      totals: { ...totals, estimatedCostUsd: Number(totals.estimatedCostUsd.toFixed(6)) },
      records,
    };
  });

  app.get("/privacy/deletion-logs", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookIds = (
      await prisma.notebook.findMany({ where: { ownerId: user.id }, select: { id: true } })
    ).map((n) => n.id);
    const logs = await prisma.deletionLog.findMany({
      where: { OR: [{ notebookId: { in: notebookIds } }, { notebookId: null }] },
      orderBy: { deletedAt: "desc" },
      take: 100,
    });
    return { logs };
  });

  app.get("/privacy/policy-meta", async () => {
    return {
      defaultRetentionMode: env.DEFAULT_RETENTION_MODE,
      tempAudioTtlHours: env.TEMP_AUDIO_TTL_HOURS,
      geminiDataDisclosure:
        "Audio, board photos, and document text are sent to your configured AI provider (such as the Gemini API, OpenRouter, or your local Ollama instance) for transcription and generation. On Google's paid Gemini API tier, payloads are not used to train Google's models, but may be temporarily retained for abuse monitoring under Google's terms. NoteSync V2 sets store: false on Interactions where supported and deletes local raw audio immediately after transcription.",
      localModelOption:
        "Users with a capable GPU can switch text tasks (quizzes, flashcards, summaries, reports, chat) to Local Model Mode (Ollama) so those prompts stay on their own device.",
      complianceNotes: [
        "GDPR (EU/UK)",
        "India DPDP Act 2023",
        "School or university recording & consent policy",
      ],
    };
  });
}
