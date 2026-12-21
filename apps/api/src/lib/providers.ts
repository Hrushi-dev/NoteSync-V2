import { GoogleGenAI } from "@google/genai";
import type { ProviderType, TaskRouteKey, TaskRoutingMap } from "@notesync/shared";
import { env } from "../config/env.js";
import { decryptString } from "./crypto.js";
import { prisma } from "./db.js";
import { logger } from "./logger.js";

export interface GenerateTextOptions {
  userId: string;
  notebookId?: string;
  task: Exclude<TaskRouteKey, "embed">;
  systemInstruction?: string;
  prompt: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
}

export interface GenerateTextResult {
  text: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface EmbedTextResult {
  vectors: number[][];
  provider: string;
  model: string;
}

interface ResolvedRoute {
  provider: ProviderType | "server_gemini";
  model: string;
  baseUrl?: string;
  apiKey?: string;
}

const TEXT_REQUEST_TIMEOUT_MS = 45_000;
const EMBED_REQUEST_TIMEOUT_MS = 20_000;
const TEST_REQUEST_TIMEOUT_MS = 20_000;

export function getEstimatedChatSeconds(sourceWords: number, provider?: string): number {
  const words = Math.max(0, Number.isFinite(sourceWords) ? sourceWords : 0);
  const p = (provider ?? "").toLowerCase();
  let base = 6;
  if (p.includes("ollama") || p.includes("local")) base = 18;
  else if (p.includes("openrouter") || p.includes("openai_compatible")) base = 10;
  else if (p.includes("gemini")) base = 6;
  const contextAddon = Math.min(30, Math.round(words / 2_500));
  return Math.max(4, Math.min(60, base + contextAddon));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function isNonRetryableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { name?: string; message?: string; status?: number; statusCode?: number; code?: string | number };
  if (rec.name === "TimeoutError" || rec.name === "AbortError") return true;

  const numericStatus = Number(rec.status ?? rec.statusCode ?? rec.code);
  if (Number.isInteger(numericStatus) && [400, 401, 403, 404].includes(numericStatus)) {
    return true;
  }

  const msg = String(rec.message ?? "");
  return /\b(400|401|403|404)\b|INVALID_ARGUMENT|NOT_FOUND|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED|FAILED_PRECONDITION|BAD_REQUEST/i.test(
    msg
  );
}

function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== "object") return "";
  const rec = interaction as {
    output_text?: unknown;
    outputs?: Array<{ type?: string; text?: string }>;
    steps?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };
  if (typeof rec.output_text === "string" && rec.output_text.length > 0) {
    return rec.output_text;
  }
  const parts: string[] = [];
  if (Array.isArray(rec.outputs)) {
    for (const out of rec.outputs) {
      if (typeof out?.text === "string" && out.text.length > 0) parts.push(out.text);
    }
  }
  if (parts.length === 0 && Array.isArray(rec.steps)) {
    for (const step of rec.steps) {
      if (!Array.isArray(step?.content)) continue;
      for (const block of step.content) {
        if (typeof block?.text === "string" && block.text.length > 0) parts.push(block.text);
      }
    }
  }
  return parts.join("");
}

function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const m = model.toLowerCase();
  if (m.includes("ollama") || m.includes("local") || m.includes(":")) return 0;
  // Approximate USD per 1M tokens for dashboard display (exact billing comes from provider console)
  let inRate = 0.5;
  let outRate = 2.0;
  if (m.includes("flash-lite")) {
    inRate = 0.1;
    outRate = 0.4;
  } else if (m.includes("carbon")) {
    inRate = 2.5;
    outRate = 10.0;
  } else if (m.includes("neon")) {
    inRate = 1.25;
    outRate = 5.0;
  }
  return Number(((inputTokens / 1_000_000) * inRate + (outputTokens / 1_000_000) * outRate).toFixed(6));
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastErr = err;
      if (isNonRetryableError(err)) break;
      const msg = (err as Error)?.message ?? "";
      const isRetryable =
        /\b(429|500|502|503|504|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b|\brate[\s_-]?limit\b|\btemporar(?:y|ily)\b|\boverloaded\b|\bunavailable\b|\bnetwork\b/i.test(
          msg
        );
      if (!isRetryable || attempt === maxAttempts) break;
      const backoffMs = Math.min(8000, 500 * 2 ** (attempt - 1));
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw lastErr;
}

async function resolveRoute(userId: string, task: TaskRouteKey): Promise<ResolvedRoute> {
  const [settings, configs] = await Promise.all([
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.userProviderConfig.findMany({ where: { userId, enabled: true } }),
  ]);

  let routes: TaskRoutingMap = {};
  try {
    routes = JSON.parse(settings?.taskRoutesJson ?? "{}") as TaskRoutingMap;
  } catch {
    routes = {};
  }

  const byType = new Map(configs.map((c) => [c.provider as ProviderType, c]));
  const explicit = routes[task];

  const defaultGeminiModel =
    task === "embed" ? settings?.embedModel || env.EMBED_MODEL : settings?.chatModel || env.CHAT_MODEL;

  const buildFromConfig = (provider: ProviderType, overrideModel?: string): ResolvedRoute | null => {
    const cfg = byType.get(provider);
    if (!cfg) return null;
    const apiKey = cfg.encryptedApiKey ? decryptString(cfg.encryptedApiKey) : undefined;
    const defaultModel =
      task === "embed"
        ? cfg.defaultEmbedModel || (provider === "ollama" ? "nomic-embed-text" : env.EMBED_MODEL)
        : cfg.defaultChatModel ||
          (provider === "gemini"
            ? defaultGeminiModel
            : provider === "ollama"
              ? "qwen2.5:7b"
              : provider === "openrouter"
                ? "google/gemini-2.5-flash"
                : "gpt-4o-mini");
    const baseUrl =
      cfg.baseUrl ||
      (provider === "openrouter"
        ? env.OPENROUTER_BASE_URL
        : provider === "ollama"
          ? env.LOCAL_OLLAMA_URL
          : undefined);
    if (provider !== "ollama" && !apiKey) return null;
    return {
      provider,
      model: overrideModel || defaultModel,
      baseUrl,
      apiKey,
    };
  };

  if (explicit) {
    if (explicit.provider === "server_gemini" && env.GEMINI_API_KEY) {
      return { provider: "server_gemini", model: explicit.model || defaultGeminiModel, apiKey: env.GEMINI_API_KEY };
    }
    if (explicit.provider !== "server_gemini") {
      const resolved = buildFromConfig(explicit.provider, explicit.model);
      if (resolved) return resolved;
    }
  }

  // Automatic fallback order: User BYOK Gemini -> Server Gemini -> User OpenRouter -> Custom OpenAI-compat -> Local Ollama
  for (const candidate of ["gemini"] as ProviderType[]) {
    const r = buildFromConfig(candidate);
    if (r) return r;
  }
  if (env.GEMINI_API_KEY) {
    return { provider: "server_gemini", model: defaultGeminiModel, apiKey: env.GEMINI_API_KEY };
  }
  for (const candidate of ["openrouter", "openai_compatible", "ollama"] as ProviderType[]) {
    const r = buildFromConfig(candidate);
    if (r) return r;
  }

  throw new Error(
    "No AI provider configured. Add GEMINI_API_KEY in .env, bring your own key in Settings → AI Providers (Gemini / OpenRouter / Custom), or enable Local Model Mode (Ollama)."
  );
}

async function callOpenAICompatible(
  route: ResolvedRoute,
  opts: GenerateTextOptions
): Promise<GenerateTextResult> {
  const rawBase = (route.baseUrl ?? "").replace(/\/+$/, "");
  const endpoint =
    route.provider === "ollama"
      ? `${rawBase.replace(/\/v1$/, "")}/v1/chat/completions`
      : `${rawBase}/chat/completions`;

  const messages: Array<{ role: string; content: string }> = [];
  if (opts.systemInstruction) {
    messages.push({ role: "system", content: opts.systemInstruction });
  }
  messages.push({ role: "user", content: opts.prompt });

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (route.apiKey) headers.Authorization = `Bearer ${route.apiKey}`;
  if (route.provider === "openrouter") {
    headers["HTTP-Referer"] = env.APP_ORIGIN;
    headers["X-Title"] = "NoteSync V2";
  }

  const body: Record<string, unknown> = {
    model: route.model,
    messages,
    temperature: opts.temperature ?? 0.3,
  };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.jsonMode) body.response_format = { type: "json_object" };

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(route.provider === "ollama" ? 90_000 : TEXT_REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Provider ${route.provider} returned HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = data.choices?.[0]?.message?.content ?? "";
  const inputTokens = data.usage?.prompt_tokens ?? Math.ceil(opts.prompt.length / 4);
  const outputTokens = data.usage?.completion_tokens ?? Math.ceil(text.length / 4);

  return {
    text,
    provider: route.provider,
    model: route.model,
    inputTokens,
    outputTokens,
    estimatedCostUsd: route.provider === "ollama" ? 0 : estimateCostUsd(route.model, inputTokens, outputTokens),
  };
}

const GEMINI_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
];

function isCapacityOrTimeoutError(err: unknown): boolean {
  const e = err as { status?: number; message?: string; name?: string };
  if (e?.status === 503 || e?.status === 504 || e?.status === 429) return true;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return true;
  const msg = e?.message ?? "";
  return /\b(503|504|429|UNAVAILABLE|DEADLINE_EXCEEDED|high demand|timed out|timeout|overloaded)\b/i.test(msg);
}

async function callGemini(route: ResolvedRoute, opts: GenerateTextOptions): Promise<GenerateTextResult> {
  const candidates = [
    route.model,
    ...GEMINI_FALLBACK_MODELS.filter((m) => m !== route.model),
  ];

  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const perAttemptTimeoutMs = i === 0 && candidates.length > 1 ? 20_000 : TEXT_REQUEST_TIMEOUT_MS;
    const ai = new GoogleGenAI({
      apiKey: route.apiKey,
      httpOptions: { timeout: perAttemptTimeoutMs },
    });
    try {
      const interaction = await withTimeout(
        ai.interactions.create(
          {
            model,
            input: opts.prompt,
            ...(opts.systemInstruction ? { system_instruction: opts.systemInstruction } : {}),
            // Zero-retention alignment: opt out of server-side interaction storage
            store: false,
          },
          {
            timeout_ms: perAttemptTimeoutMs,
            retries: { strategy: "none" },
          }
        ),
        perAttemptTimeoutMs,
        `Gemini (${model})`
      );

      const text = extractInteractionText(interaction);
      const usage = (interaction as { usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } })
        .usage;
      const inputTokens = usage?.input_tokens ?? Math.ceil(opts.prompt.length / 4);
      const outputTokens = usage?.output_tokens ?? Math.ceil(text.length / 4);

      if (i > 0) {
        logger.info({ requestedModel: route.model, fallbackModel: model, task: opts.task }, "ai.gemini_fallback_used");
      }

      return {
        text,
        provider: route.provider,
        model,
        inputTokens,
        outputTokens,
        estimatedCostUsd: estimateCostUsd(model, inputTokens, outputTokens),
      };
    } catch (err) {
      lastErr = err;
      if (!isCapacityOrTimeoutError(err) || i === candidates.length - 1) {
        if (isCapacityOrTimeoutError(err)) {
          throw new Error(
            `Cloud AI (Gemini) is temporarily overloaded or timed out across fallback models (${candidates.join(", ")}). Switch to a local GPU model (Ollama) to keep working.`
          );
        }
        throw err;
      }
      logger.warn(
        { failedModel: model, nextModel: candidates[i + 1], task: opts.task },
        "ai.gemini_capacity_fallback"
      );
    }
  }
  throw lastErr;
}

/**
 * Unified AI text generation with BYOK, Local Model Mode, retries, and usage tracking.
 * Never logs prompt or response text.
 */
export async function generateText(opts: GenerateTextOptions): Promise<GenerateTextResult> {
  const route = await resolveRoute(opts.userId, opts.task);
  logger.info({ userId: opts.userId, task: opts.task, provider: route.provider, model: route.model }, "ai.generateText");

  const result = await withRetry(() =>
    route.provider === "gemini" || route.provider === "server_gemini"
      ? callGemini(route, opts)
      : callOpenAICompatible(route, opts)
  );

  await prisma.usageRecord
    .create({
      data: {
        userId: opts.userId,
        notebookId: opts.notebookId ?? null,
        provider: result.provider,
        operation: opts.task,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estimatedCostUsd: result.estimatedCostUsd,
      },
    })
    .catch(() => {
      // Never break user action if usage metric write fails
    });

  return result;
}

/**
 * Unified embedding call supporting Gemini (`gemini-embedding-2`), Ollama (`nomic-embed-text`),
 * and OpenAI-compatible `/embeddings` endpoints.
 */
export async function embedTexts(
  userId: string,
  texts: string[],
  notebookId?: string
): Promise<EmbedTextResult> {
  if (texts.length === 0) return { vectors: [], provider: "none", model: "none" };

  let route: ResolvedRoute;
  try {
    route = await resolveRoute(userId, "embed");
  } catch {
    return { vectors: [], provider: "unconfigured", model: "none" };
  }

  try {
    if (route.provider === "gemini" || route.provider === "server_gemini") {
      const ai = new GoogleGenAI({
        apiKey: route.apiKey,
        httpOptions: { timeout: EMBED_REQUEST_TIMEOUT_MS },
      });
      const res = await withRetry(
        () =>
          withTimeout(
            ai.models.embedContent({
              model: route.model,
              contents: texts,
              config: {
                abortSignal: AbortSignal.timeout(EMBED_REQUEST_TIMEOUT_MS),
              },
            }),
            EMBED_REQUEST_TIMEOUT_MS,
            `Gemini embed (${route.model})`
          ),
        2
      );
      const vectors = (res.embeddings ?? []).map((e) => e.values ?? []);
      await prisma.usageRecord
        .create({
          data: {
            userId,
            notebookId: notebookId ?? null,
            provider: route.provider,
            operation: "embed",
            model: route.model,
            inputTokens: Math.ceil(texts.join(" ").length / 4),
            outputTokens: 0,
            estimatedCostUsd: estimateCostUsd(route.model, Math.ceil(texts.join(" ").length / 4), 0),
          },
        })
        .catch(() => {});
      return { vectors, provider: route.provider, model: route.model };
    }

    const rawBase = (route.baseUrl ?? "").replace(/\/+$/, "");
    const endpoint =
      route.provider === "ollama"
        ? `${rawBase.replace(/\/v1$/, "")}/v1/embeddings`
        : `${rawBase}/embeddings`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (route.apiKey) headers.Authorization = `Bearer ${route.apiKey}`;
    const res = await withRetry(
      () =>
        fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({ model: route.model, input: texts }),
          signal: AbortSignal.timeout(EMBED_REQUEST_TIMEOUT_MS),
        }),
      2
    );
    if (!res.ok) throw new Error(`Embedding HTTP ${res.status}`);
    const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    const vectors = (data.data ?? []).map((d) => d.embedding ?? []);
    return { vectors, provider: route.provider, model: route.model };
  } catch (err) {
    logger.warn({ provider: route.provider, model: route.model, err: (err as Error).message }, "ai.embed_skipped");
    return { vectors: [], provider: route.provider, model: route.model };
  }
}

export async function testProviderConnection(params: {
  provider: ProviderType;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}): Promise<{ ok: boolean; message: string; latencyMs: number; models?: string[] }> {
  const start = Date.now();
  try {
    if (params.provider === "gemini") {
      if (!params.apiKey) return { ok: false, message: "Gemini API key is required", latencyMs: 0 };
      const model = params.model || env.CHAT_MODEL;
      const ai = new GoogleGenAI({
        apiKey: params.apiKey,
        httpOptions: { timeout: TEST_REQUEST_TIMEOUT_MS },
      });
      const res = await withTimeout(
        ai.interactions.create(
          {
            model,
            input: "Reply with the single word OK.",
            store: false,
          },
          {
            timeout_ms: TEST_REQUEST_TIMEOUT_MS,
            retries: { strategy: "none" },
          }
        ),
        TEST_REQUEST_TIMEOUT_MS,
        `Gemini (${model})`
      );
      return {
        ok: Boolean(extractInteractionText(res)),
        message: `Connected to Gemini (${model})`,
        latencyMs: Date.now() - start,
      };
    }

    if (params.provider === "ollama") {
      const clean = (params.baseUrl || env.LOCAL_OLLAMA_URL).replace(/\/+$/, "").replace(/\/v1$/, "");
      const res = await fetch(`${clean}/api/tags`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`Ollama responded with HTTP ${res.status}`);
      const data = (await res.json()) as { models?: Array<{ name?: string }> };
      const models = (data.models ?? []).map((m) => m.name).filter((n): n is string => Boolean(n));
      return {
        ok: true,
        message: models.length > 0 ? `Ollama ready (${models.length} local model(s))` : "Ollama reachable (no models downloaded yet)",
        latencyMs: Date.now() - start,
        models,
      };
    }

    const base = (params.baseUrl || (params.provider === "openrouter" ? env.OPENROUTER_BASE_URL : "")).replace(
      /\/+$/,
      ""
    );
    if (!base) return { ok: false, message: "Base URL is required", latencyMs: 0 };
    const headers: Record<string, string> = {};
    if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`;
    const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Endpoint returned HTTP ${res.status}`);
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (data.data ?? []).slice(0, 20).map((m) => m.id).filter((n): n is string => Boolean(n));
    return {
      ok: true,
      message: `Connected to ${params.provider} (${models.length}+ models listed)`,
      latencyMs: Date.now() - start,
      models,
    };
  } catch (err) {
    return {
      ok: false,
      message: (err as Error).message || "Connection test failed",
      latencyMs: Date.now() - start,
    };
  }
}
