import type { FastifyInstance } from "fastify";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { env } from "../../config/env.js";
import { decryptString } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import { generateText } from "../../lib/providers.js";
import { assertSafePublicUrl, countWords, sanitizeText } from "../../lib/security.js";
import { jobQueue } from "../../queue/jobQueue.js";
import { requireUser } from "../auth/routes.js";

export interface ResearchCandidate {
  title: string;
  url: string;
  snippet: string;
  domain: string;
}

export type ResearchSearchProvider = (query: string, maxResults: number, userId: string, notebookId: string) => Promise<ResearchCandidate[]>;

let searchProviderOverride: ResearchSearchProvider | null = null;
let urlSafetyOverride: ((url: string) => Promise<URL>) | null = null;

/** Injectable search provider override for tests or custom search backends. */
export function setResearchSearchProvider(provider: ResearchSearchProvider | null): void {
  searchProviderOverride = provider;
}

/** Injectable URL validator override for offline unit tests (production always uses assertSafePublicUrl). */
export function setResearchUrlValidator(validator: ((url: string) => Promise<URL>) | null): void {
  urlSafetyOverride = validator;
}

const FastResearchSchema = z.object({
  query: z.string().min(2).max(500),
  maxResults: z.number().int().min(1).max(10).default(6),
});

const DeepResearchSchema = z.object({
  query: z.string().min(2).max(500),
  autoImportSources: z.boolean().default(true),
  maxImportedSources: z.number().int().min(1).max(10).default(5),
});

const ImportResearchSchema = z.object({
  items: z
    .array(
      z.object({
        url: z.string().url().max(2000),
        title: z.string().min(1).max(240).optional(),
      })
    )
    .min(1)
    .max(20),
});

function parseJsonObject<T>(raw: string): T | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function filterSafeCandidates(candidates: ResearchCandidate[]): Promise<{
  safe: ResearchCandidate[];
  skippedUnsafeCount: number;
}> {
  const validator = urlSafetyOverride ?? assertSafePublicUrl;
  const safe: ResearchCandidate[] = [];
  const seen = new Set<string>();
  let skippedUnsafeCount = 0;

  for (const item of candidates) {
    if (!item?.url || typeof item.url !== "string") {
      skippedUnsafeCount++;
      continue;
    }
    try {
      const parsed = await validator(item.url);
      const normalized = parsed.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      safe.push({
        title: sanitizeText(item.title || parsed.hostname).slice(0, 200),
        url: normalized,
        snippet: sanitizeText(item.snippet || "").slice(0, 500),
        domain: parsed.hostname.toLowerCase(),
      });
    } catch {
      skippedUnsafeCount++;
    }
  }
  return { safe, skippedUnsafeCount };
}

async function defaultFastSearch(
  query: string,
  maxResults: number,
  userId: string,
  notebookId: string
): Promise<ResearchCandidate[]> {
  const res = await generateText({
    userId,
    notebookId,
    task: "summary",
    jsonMode: true,
    temperature: 0.2,
    systemInstruction:
      "You are a research discovery assistant. Return strictly JSON matching {\"candidates\":[{\"title\":string,\"url\":string,\"snippet\":string}]}. Only suggest real, reputable public HTTPS sources (academic docs, Wikipedia, MDN, official standards, university pages). Never invent local or private URLs.",
    prompt: `Find up to ${maxResults} high-quality public web sources for the research query:\n"${query}"`,
  });

  const parsed = parseJsonObject<{ candidates?: Array<{ title?: string; url?: string; snippet?: string }> }>(res.text);
  return (parsed?.candidates ?? []).slice(0, maxResults).map((c) => {
    let domain = "";
    try {
      domain = new URL(c.url ?? "").hostname.toLowerCase();
    } catch {
      domain = "";
    }
    return {
      title: String(c.title ?? "Web source"),
      url: String(c.url ?? ""),
      snippet: String(c.snippet ?? ""),
      domain,
    };
  });
}

async function resolveGeminiApiKeyForUser(userId: string): Promise<string | null> {
  const cfg = await prisma.userProviderConfig.findUnique({
    where: { userId_provider: { userId, provider: "gemini" } },
  });
  if (cfg?.enabled && cfg.encryptedApiKey) {
    try {
      return decryptString(cfg.encryptedApiKey);
    } catch {
      // fall back to server key
    }
  }
  return env.GEMINI_API_KEY || null;
}

function extractUrlsFromMarkdown(markdown: string, limit: number): Array<{ title: string; url: string }> {
  const found: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  const linkRegex = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(markdown)) !== null && found.length < limit) {
    const title = match[1].trim();
    const url = match[2].trim();
    if (seen.has(url)) continue;
    seen.add(url);
    found.push({ title, url });
  }
  return found;
}

async function runDeepResearchInteraction(params: {
  apiKey: string;
  query: string;
  updateProgress: (progress: number, stage: string) => Promise<void>;
  maxPollMs?: number;
}): Promise<{ reportText: string; interactionId: string | null; usedAgent: string }> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: { apiVersion: "v1beta" },
  });

  await params.updateProgress(15, "launching_deep_research_agent");
  const created = await ai.interactions.create({
    agent: env.DEEP_RESEARCH_AGENT,
    input: `Conduct thorough research and produce a well-structured Markdown report with inline citations and source URLs for the following topic:\n\n${params.query}`,
    background: true,
    store: false,
  });

  const interactionId = (created as { id?: string }).id ?? null;
  let current = created as { id?: string; status?: string; output_text?: string };
  if (current.output_text && (!current.status || /complete/i.test(current.status))) {
    return { reportText: current.output_text, interactionId, usedAgent: env.DEEP_RESEARCH_AGENT };
  }

  if (!interactionId) {
    throw new Error("Deep Research agent returned no interaction ID");
  }

  const deadline = Date.now() + (params.maxPollMs ?? 120_000);
  let pollStep = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    pollStep++;
    current = (await ai.interactions.get(interactionId)) as { id?: string; status?: string; output_text?: string };
    const status = String(current.status ?? "").toLowerCase();
    await params.updateProgress(Math.min(80, 20 + pollStep * 5), `researching:${status || "in_progress"}`);
    if (status === "completed" || status === "done") {
      return {
        reportText: current.output_text ?? "",
        interactionId,
        usedAgent: env.DEEP_RESEARCH_AGENT,
      };
    }
    if (status === "failed" || status === "cancelled" || status === "error") {
      throw new Error(`Deep Research interaction ended with status: ${status}`);
    }
  }

  throw new Error("Deep Research interaction timed out before completing");
}

let researchJobsRegistered = false;

export function registerResearchJobs(): void {
  if (researchJobsRegistered) return;
  researchJobsRegistered = true;

  jobQueue.register("research.deep", async (job) => {
    const query = String(job.payload.query ?? "").trim();
    const autoImportSources = job.payload.autoImportSources !== false;
    const maxImportedSources = Math.min(10, Math.max(1, Number(job.payload.maxImportedSources ?? 5)));
    const notebookId = job.notebookId;

    if (!notebookId || !query) {
      throw new Error("Deep research job requires notebookId and query");
    }

    await job.updateProgress(10, "initializing_research");
    let reportText = "";
    let modeUsed: "deep_agent" | "synthesis_fallback" | "offline_fallback" = "offline_fallback";
    let interactionId: string | null = null;

    const geminiKey = await resolveGeminiApiKeyForUser(job.userId);
    if (geminiKey) {
      try {
        const res = await runDeepResearchInteraction({
          apiKey: geminiKey,
          query,
          updateProgress: job.updateProgress,
        });
        if (res.reportText.trim()) {
          reportText = res.reportText;
          interactionId = res.interactionId;
          modeUsed = "deep_agent";
        }
      } catch (err) {
        logger.warn(
          { jobId: job.id, notebookId, err: (err as Error).message },
          "research.deep_agent_fallback"
        );
      }
    }

    if (!reportText.trim()) {
      await job.updateProgress(45, "synthesizing_research_report");
      try {
        const generated = await generateText({
          userId: job.userId,
          notebookId,
          task: "report",
          systemInstruction:
            "Produce a thorough, structured Markdown research report with sections (Overview, Key Findings, Analysis, Open Questions, References). Include reputable reference links formatted as [Title](https://...). Clearly note that this synthesis was generated without live web browsing when applicable.",
          prompt: `Research topic: ${query}`,
        });
        reportText = generated.text;
        modeUsed = "synthesis_fallback";
      } catch {
        reportText = [
          `# Deep Research Report: ${query}`,
          "",
          "> **Notice:** No Gemini API key or AI provider is configured for live Deep Research (`" +
            env.DEEP_RESEARCH_AGENT +
            "`). Configure `GEMINI_API_KEY` in `.env` or add a provider in Settings to run full multi-step research.",
          "",
          "## Next steps",
          "- Use **Fast research** with a configured search/AI provider to discover candidate pages.",
          "- Add PDFs, websites, or pasted notes directly to this notebook.",
        ].join("\n");
        modeUsed = "offline_fallback";
      }
    }

    await job.updateProgress(85, "saving_report_source");
    const cleanReport = sanitizeText(reportText);
    const reportSource = await prisma.source.create({
      data: {
        notebookId,
        type: "research",
        title: `Deep Research: ${query}`.slice(0, 200),
        extractedText: cleanReport,
        wordCount: countWords(cleanReport),
        status: "queued",
      },
    });

    await jobQueue.enqueue({
      userId: job.userId,
      notebookId,
      type: "source.ingest",
      payload: { sourceId: reportSource.id },
    });

    const importedSourceIds: string[] = [reportSource.id];
    if (autoImportSources) {
      const refs = extractUrlsFromMarkdown(cleanReport, maxImportedSources);
      const validator = urlSafetyOverride ?? assertSafePublicUrl;
      const existingCount = await prisma.source.count({ where: { notebookId } });
      let remaining = Math.max(0, env.MAX_SOURCES_PER_NOTEBOOK - existingCount);

      for (const ref of refs) {
        if (remaining <= 0) break;
        try {
          const parsed = await validator(ref.url);
          const created = await prisma.source.create({
            data: {
              notebookId,
              type: "research",
              title: sanitizeText(ref.title || parsed.hostname).slice(0, 200),
              originalUrl: parsed.toString(),
              status: "queued",
            },
          });
          await jobQueue.enqueue({
            userId: job.userId,
            notebookId,
            type: "source.ingest",
            payload: { sourceId: created.id },
          });
          importedSourceIds.push(created.id);
          remaining--;
        } catch {
          // Skip unsafe or unresolvable URLs
        }
      }
    }

    logger.info(
      { jobId: job.id, notebookId, modeUsed, importedCount: importedSourceIds.length },
      "research.deep_completed"
    );

    return {
      modeUsed,
      agent: env.DEEP_RESEARCH_AGENT,
      interactionId,
      reportSourceId: reportSource.id,
      importedSourceIds,
    };
  });
}

export async function researchRoutes(app: FastifyInstance) {
  app.post("/notebooks/:id/research/fast", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = FastResearchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid query" });

    const { query, maxResults } = parsed.data;
    let rawCandidates: ResearchCandidate[] = [];
    let fallbackNote: string | null = null;

    try {
      const provider = searchProviderOverride ?? defaultFastSearch;
      rawCandidates = await provider(query, maxResults, user.id, notebookId);
    } catch (err) {
      fallbackNote = (err as Error).message || "Fast research provider unavailable";
      logger.warn({ notebookId, err: fallbackNote }, "research.fast_failed");
      rawCandidates = [];
    }

    const { safe, skippedUnsafeCount } = await filterSafeCandidates(rawCandidates);

    return {
      query,
      mode: "fast",
      candidates: safe.slice(0, maxResults),
      skippedUnsafeCount,
      ...(fallbackNote ? { warning: fallbackNote } : {}),
    };
  });

  app.post("/notebooks/:id/research/deep", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = DeepResearchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid query" });

    const job = await jobQueue.enqueue({
      userId: user.id,
      notebookId,
      type: "research.deep",
      payload: {
        query: parsed.data.query,
        autoImportSources: parsed.data.autoImportSources,
        maxImportedSources: parsed.data.maxImportedSources,
      },
      maxAttempts: 2,
    });

    return reply.code(202).send({
      job: {
        id: job.id,
        type: job.type,
        status: job.status,
        progress: job.progress,
        stage: job.stage,
      },
      mode: "deep",
      agent: env.DEEP_RESEARCH_AGENT,
      liveAgentAvailable: Boolean(await resolveGeminiApiKeyForUser(user.id)),
    });
  });

  /** Selectively import chosen candidate URLs from Fast research (SSRF-guarded). */
  app.post("/notebooks/:id/research/import", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const notebookId = (req.params as { id: string }).id;
    const nb = await prisma.notebook.findFirst({ where: { id: notebookId, ownerId: user.id } });
    if (!nb) return reply.code(404).send({ error: "Notebook not found" });

    const parsed = ImportResearchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid items" });

    const existingCount = await prisma.source.count({ where: { notebookId } });
    if (existingCount >= env.MAX_SOURCES_PER_NOTEBOOK) {
      return reply.code(400).send({ error: `Maximum ${env.MAX_SOURCES_PER_NOTEBOOK} sources per notebook` });
    }

    const validator = urlSafetyOverride ?? assertSafePublicUrl;
    const created = [];
    const rejected: Array<{ url: string; reason: string }> = [];

    for (const item of parsed.data.items) {
      if (existingCount + created.length >= env.MAX_SOURCES_PER_NOTEBOOK) break;
      try {
        const safeUrl = await validator(item.url);
        const source = await prisma.source.create({
          data: {
            notebookId,
            type: "research",
            title: sanitizeText(item.title || safeUrl.hostname).slice(0, 240),
            originalUrl: safeUrl.toString(),
            status: "queued",
          },
        });
        await jobQueue.enqueue({
          userId: user.id,
          notebookId,
          type: "source.ingest",
          payload: { sourceId: source.id },
        });
        created.push(source);
      } catch (err) {
        rejected.push({ url: item.url, reason: (err as Error).message });
      }
    }

    return reply.code(201).send({ sources: created, rejected });
  });
}
