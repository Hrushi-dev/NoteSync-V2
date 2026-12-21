import { useEffect, useState } from "react";
import {
  X,
  KeyRound,
  Cpu,
  ShieldCheck,
  BarChart3,
  CheckCircle2,
  AlertCircle,
  Download,
  RefreshCw,
  Trash2,
  Check,
  Sparkles,
} from "lucide-react";
import type {
  HardwareProfile,
  ProviderSummary,
  ProviderType,
  TaskRouteKey,
  TaskRoutingMap,
} from "@notesync/shared";
import { api } from "../lib/api";
import { DriveConnectionCard } from "./drive/DriveExportBar";

interface Props {
  initialTab?: "providers" | "local" | "privacy" | "usage";
  onClose: () => void;
}

const PROVIDER_META: Array<{
  type: ProviderType;
  title: string;
  desc: string;
  needsUrl: boolean;
  needsKey: boolean;
  defaultUrl?: string;
  defaultModel: string;
}> = [
  {
    type: "gemini",
    title: "Gemini API (BYOK)",
    desc: "Bring your own Google AI Studio / Gemini API key (overrides the server key).",
    needsUrl: false,
    needsKey: true,
    defaultModel: "gemini-4-hydrogen",
  },
  {
    type: "openrouter",
    title: "OpenRouter (BYOK)",
    desc: "Use any model on OpenRouter (Claude, GPT, DeepSeek, Llama, Gemini, etc.) with your own key.",
    needsUrl: true,
    needsKey: true,
    defaultUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash",
  },
  {
    type: "openai_compatible",
    title: "Custom OpenAI-Compatible",
    desc: "Connect Groq, Together, DeepSeek, Fireworks, OmniRoute, LM Studio, or vLLM.",
    needsUrl: true,
    needsKey: true,
    defaultUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
  },
  {
    type: "ollama",
    title: "Local GPU Mode (Ollama)",
    desc: "Run open models locally on your own GPU/CPU — ideal for quizzes, flashcards & private notes.",
    needsUrl: true,
    needsKey: false,
    defaultUrl: "http://localhost:11434",
    defaultModel: "qwen2.5:7b",
  },
];

const TASK_ROUTES: Array<{ key: TaskRouteKey; label: string }> = [
  { key: "chat", label: "Chat (RAG)" },
  { key: "summary", label: "Source Summaries" },
  { key: "quiz", label: "Quizzes" },
  { key: "flashcards", label: "Flashcards" },
  { key: "report", label: "Reports & Guides" },
  { key: "embed", label: "Embeddings" },
];

export function SettingsModal({ initialTab = "providers", onClose }: Props) {
  const [tab, setTab] = useState(initialTab);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [serverGemini, setServerGemini] = useState(false);
  const [taskRoutes, setTaskRoutes] = useState<TaskRoutingMap>({});
  const [drafts, setDrafts] = useState<Record<string, { apiKey: string; baseUrl: string; model: string }>>({});
  const [statusMsg, setStatusMsg] = useState<Record<string, { ok: boolean; text: string }>>({});

  const [hardware, setHardware] = useState<HardwareProfile | null>(null);
  const [hwLoading, setHwLoading] = useState(false);
  const [pullProgress, setPullProgress] = useState<Record<string, string>>({});
  const [localModelBusy, setLocalModelBusy] = useState<string | null>(null);
  const [localModelNotice, setLocalModelNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [retentionMode, setRetentionMode] = useState<"zero" | "days">("zero");
  const [retentionDays, setRetentionDays] = useState(7);
  const [policyMeta, setPolicyMeta] = useState<{
    geminiDataDisclosure: string;
    localModelOption: string;
    complianceNotes: string[];
  } | null>(null);
  const [deletionLogs, setDeletionLogs] = useState<Array<{ id: string; entityType: string; entityId: string; reason: string; deletedAt: string }>>([]);
  const [usage, setUsage] = useState<{ totals: { inputTokens: number; outputTokens: number; estimatedCostUsd: number } } | null>(null);

  const loadProviders = async () => {
    const res = await api<{ providers: ProviderSummary[]; serverGeminiConfigured: boolean; taskRoutes: TaskRoutingMap }>("/providers");
    setProviders(res.providers);
    setServerGemini(res.serverGeminiConfigured);
    setTaskRoutes(res.taskRoutes ?? {});
    const nextDrafts: Record<string, { apiKey: string; baseUrl: string; model: string }> = {};
    for (const meta of PROVIDER_META) {
      const existing = res.providers.find((p) => p.provider === meta.type);
      nextDrafts[meta.type] = {
        apiKey: "",
        baseUrl: existing?.baseUrl || meta.defaultUrl || "",
        model: existing?.defaultChatModel || meta.defaultModel,
      };
    }
    setDrafts(nextDrafts);
  };

  const loadHardware = async () => {
    setHwLoading(true);
    try {
      const hw = await api<HardwareProfile>("/providers/hardware");
      setHardware(hw);
    } finally {
      setHwLoading(false);
    }
  };

  useEffect(() => {
    void loadProviders();
    void loadHardware();
    api<{ settings: { retentionMode: "zero" | "days"; retentionDays: number } }>("/settings")
      .then((s) => {
        setRetentionMode(s.settings.retentionMode);
        setRetentionDays(s.settings.retentionDays);
      })
      .catch(() => {});
    api<{ geminiDataDisclosure: string; localModelOption: string; complianceNotes: string[] }>("/privacy/policy-meta")
      .then(setPolicyMeta)
      .catch(() => {});
    api<{ logs: typeof deletionLogs }>("/privacy/deletion-logs")
      .then((r) => setDeletionLogs(r.logs))
      .catch(() => {});
    api<{ totals: { inputTokens: number; outputTokens: number; estimatedCostUsd: number } }>("/usage")
      .then(setUsage)
      .catch(() => {});
  }, []);

  const saveProvider = async (type: ProviderType) => {
    const d = drafts[type] ?? { apiKey: "", baseUrl: "", model: "" };
    try {
      await api(`/providers/${type}`, {
        method: "PUT",
        body: JSON.stringify({
          ...(d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
          ...(d.baseUrl.trim() ? { baseUrl: d.baseUrl.trim() } : {}),
          defaultChatModel: d.model.trim(),
          enabled: true,
        }),
      });
      setStatusMsg((prev) => ({ ...prev, [type]: { ok: true, text: "Saved securely (AES-256-GCM)" } }));
      await loadProviders();
    } catch (err) {
      setStatusMsg((prev) => ({ ...prev, [type]: { ok: false, text: (err as Error).message } }));
    }
  };

  const testProvider = async (type: ProviderType) => {
    const d = drafts[type] ?? { apiKey: "", baseUrl: "", model: "" };
    setStatusMsg((prev) => ({ ...prev, [type]: { ok: true, text: "Testing connection…" } }));
    try {
      const res = await api<{ ok: boolean; message: string; latencyMs: number }>("/providers/test", {
        method: "POST",
        body: JSON.stringify({
          provider: type,
          apiKey: d.apiKey.trim() || undefined,
          baseUrl: d.baseUrl.trim() || undefined,
          model: d.model.trim() || undefined,
        }),
      });
      setStatusMsg((prev) => ({
        ...prev,
        [type]: { ok: res.ok, text: `${res.message} (${res.latencyMs}ms)` },
      }));
    } catch (err) {
      setStatusMsg((prev) => ({ ...prev, [type]: { ok: false, text: (err as Error).message } }));
    }
  };

  const removeProvider = async (type: ProviderType) => {
    await api(`/providers/${type}`, { method: "DELETE" });
    setStatusMsg((prev) => ({ ...prev, [type]: { ok: true, text: "Removed" } }));
    await loadProviders();
  };

  const saveTaskRoute = async (task: TaskRouteKey, provider: string, model?: string) => {
    const next: TaskRoutingMap = { ...taskRoutes };
    if (!provider) {
      delete next[task];
    } else {
      next[task] = {
        provider: provider as ProviderType | "server_gemini",
        ...(model ? { model } : {}),
      };
    }
    setTaskRoutes(next);
    await api("/providers/routing", { method: "PATCH", body: JSON.stringify(next) });
  };

  const ollamaConfig = providers.find((p) => p.provider === "ollama");
  const activeOllamaModel = ollamaConfig?.enabled ? ollamaConfig.defaultChatModel ?? null : null;

  const findInstalledMatch = (recId: string): string | undefined => {
    if (!hardware) return undefined;
    return hardware.installedLocalModels.find(
      (im) => im === recId || im.startsWith(`${recId}:`) || im.startsWith(`${recId}-`)
    );
  };

  const parseModelTag = (modelName: string): string | null => {
    const idx = modelName.indexOf(":");
    if (idx === -1) return null;
    const tag = modelName.slice(idx + 1).trim();
    return tag || null;
  };

  const selectLocalModel = async (modelName: string) => {
    if (!hardware) return;
    setLocalModelBusy(modelName);
    setLocalModelNotice(null);
    try {
      await api("/providers/ollama", {
        method: "PUT",
        body: JSON.stringify({
          defaultChatModel: modelName,
          baseUrl: hardware.ollamaUrl,
          enabled: true,
        }),
      });
      await loadProviders();
      setLocalModelNotice({ ok: true, text: `Active local model set to ${modelName}` });
    } catch (err) {
      setLocalModelNotice({ ok: false, text: (err as Error).message });
    } finally {
      setLocalModelBusy(null);
    }
  };

  const routeLocalModelTasks = async (modelName: string, tasks: TaskRouteKey[], label: string) => {
    if (!hardware) return;
    setLocalModelBusy(`${modelName}:${label}`);
    setLocalModelNotice(null);
    try {
      if (!ollamaConfig?.enabled || !ollamaConfig.defaultChatModel) {
        await api("/providers/ollama", {
          method: "PUT",
          body: JSON.stringify({
            defaultChatModel: modelName,
            baseUrl: hardware.ollamaUrl,
            enabled: true,
          }),
        });
      }
      const next: TaskRoutingMap = { ...taskRoutes };
      for (const task of tasks) {
        next[task] = { provider: "ollama", model: modelName };
      }
      await api("/providers/routing", { method: "PATCH", body: JSON.stringify(next) });
      setTaskRoutes(next);
      await loadProviders();
      setLocalModelNotice({ ok: true, text: `Routed ${label} to ${modelName}` });
    } catch (err) {
      setLocalModelNotice({ ok: false, text: (err as Error).message });
    } finally {
      setLocalModelBusy(null);
    }
  };

  const tasksRoutedToModel = (modelName: string): TaskRouteKey[] => {
    const out: TaskRouteKey[] = [];
    for (const { key } of TASK_ROUTES) {
      const r = taskRoutes[key];
      if (r?.provider === "ollama" && (r.model === modelName || (!r.model && activeOllamaModel === modelName))) {
        out.push(key);
      }
    }
    return out;
  };

  const pullLocalModel = async (modelId: string) => {
    setPullProgress((p) => ({ ...p, [modelId]: "Starting download…" }));
    try {
      const res = await fetch("/api/v1/providers/local/pull", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: modelId }),
      });
      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const ev of events) {
          if (!ev.startsWith("data: ")) continue;
          try {
            const payload = JSON.parse(ev.slice(6)) as { status?: string; completed?: number; total?: number; error?: string };
            if (payload.error) {
              setPullProgress((p) => ({ ...p, [modelId]: `Error: ${payload.error}` }));
            } else if (payload.total && payload.completed !== undefined) {
              const pct = Math.round((payload.completed / payload.total) * 100);
              setPullProgress((p) => ({ ...p, [modelId]: `${payload.status ?? "Downloading"} — ${pct}%` }));
            } else if (payload.status === "done") {
              setPullProgress((p) => ({ ...p, [modelId]: "Installed!" }));
              void loadHardware();
            } else if (payload.status) {
              setPullProgress((p) => ({ ...p, [modelId]: payload.status! }));
            }
          } catch {
            // ignore chunk parse error
          }
        }
      }
    } catch (err) {
      setPullProgress((p) => ({ ...p, [modelId]: `Failed: ${(err as Error).message}` }));
    }
  };

  const savePrivacy = async () => {
    await api("/settings", {
      method: "PATCH",
      body: JSON.stringify({ retentionMode, retentionDays }),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[88vh] rounded-3xl bg-[#1b1c20] border border-white/10 flex flex-col shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Settings, BYOK & Local GPU Mode</h2>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex border-b border-white/8 px-4 gap-1 bg-[#17181c]">
          {[
            { id: "providers", label: "AI Providers & BYOK", icon: KeyRound },
            { id: "local", label: "Local GPU Mode", icon: Cpu },
            { id: "privacy", label: "Privacy & Retention", icon: ShieldCheck },
            { id: "usage", label: "Usage & Costs", icon: BarChart3 },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id as typeof tab)}
              className={`flex items-center gap-2 px-4 py-3 text-xs font-medium border-b-2 transition cursor-pointer ${
                tab === id
                  ? "border-indigo-400 text-white"
                  : "border-transparent text-[#989aa6] hover:text-white"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {tab === "providers" && (
            <>
              <div className="rounded-2xl bg-[#131316] border border-white/8 p-4 flex items-center justify-between text-sm">
                <div>
                  <div className="font-medium text-white">Server Gemini API Key (.env)</div>
                  <div className="text-xs text-[#989aa6] mt-0.5">
                    Used as fallback when no personal BYOK key or task route is set.
                  </div>
                </div>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-medium ${
                    serverGemini ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {serverGemini ? "Configured" : "Not set in .env"}
                </span>
              </div>

              <div className="space-y-4">
                {PROVIDER_META.map((meta) => {
                  const existing = providers.find((p) => p.provider === meta.type);
                  const d = drafts[meta.type] ?? { apiKey: "", baseUrl: meta.defaultUrl || "", model: meta.defaultModel };
                  const msg = statusMsg[meta.type];
                  return (
                    <div key={meta.type} className="rounded-2xl bg-[#131316] border border-white/8 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-semibold text-white">{meta.title}</h3>
                            {existing?.hasApiKey && (
                              <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300">
                                Saved: {existing.keyHint}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#989aa6] mt-0.5">{meta.desc}</p>
                        </div>
                        {existing && (
                          <button
                            onClick={() => void removeProvider(meta.type)}
                            className="p-1.5 rounded-lg hover:bg-red-500/15 text-[#989aa6] hover:text-red-300 cursor-pointer"
                            title="Remove provider"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                        {meta.needsKey && (
                          <input
                            type="password"
                            value={d.apiKey}
                            onChange={(e) =>
                              setDrafts((prev) => ({ ...prev, [meta.type]: { ...d, apiKey: e.target.value } }))
                            }
                            placeholder={existing?.hasApiKey ? "Enter new key to replace" : "API Key (encrypted at rest)"}
                            className="rounded-xl bg-[#1b1c20] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-400"
                          />
                        )}
                        {meta.needsUrl && (
                          <input
                            type="url"
                            value={d.baseUrl}
                            onChange={(e) =>
                              setDrafts((prev) => ({ ...prev, [meta.type]: { ...d, baseUrl: e.target.value } }))
                            }
                            placeholder="Base URL"
                            className="rounded-xl bg-[#1b1c20] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-400"
                          />
                        )}
                        <input
                          type="text"
                          value={d.model}
                          onChange={(e) =>
                            setDrafts((prev) => ({ ...prev, [meta.type]: { ...d, model: e.target.value } }))
                          }
                          placeholder="Default model ID"
                          className="rounded-xl bg-[#1b1c20] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-400"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <div className="text-xs">
                          {msg && (
                            <span className={`inline-flex items-center gap-1.5 ${msg.ok ? "text-emerald-300" : "text-red-300"}`}>
                              {msg.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                              {msg.text}
                            </span>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => void testProvider(meta.type)}
                            className="px-3 py-1.5 rounded-lg bg-[#23242a] hover:bg-[#2d2f38] text-xs font-medium text-white cursor-pointer"
                          >
                            Test
                          </button>
                          <button
                            onClick={() => void saveProvider(meta.type)}
                            className="px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-xs font-medium text-white cursor-pointer"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="rounded-2xl bg-[#131316] border border-white/8 p-4 space-y-3">
                <h3 className="text-sm font-semibold text-white">Per-Task Model Routing</h3>
                <p className="text-xs text-[#989aa6]">
                  Route lightweight tasks like quizzes and flashcards to your local GPU while keeping heavy tasks on Gemini or OpenRouter.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {TASK_ROUTES.map(({ key, label }) => (
                    <div key={key}>
                      <label className="block text-[11px] text-[#989aa6] mb-1">{label}</label>
                      <select
                        value={taskRoutes[key]?.provider ?? ""}
                        onChange={(e) => void saveTaskRoute(key, e.target.value)}
                        className="w-full rounded-xl bg-[#1b1c20] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-400"
                      >
                        <option value="">Auto fallback</option>
                        <option value="server_gemini">Server Gemini (.env)</option>
                        <option value="gemini">Gemini (BYOK)</option>
                        <option value="openrouter">OpenRouter (BYOK)</option>
                        <option value="openai_compatible">Custom OpenAI-Compat</option>
                        <option value="ollama">Local GPU (Ollama)</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === "local" && (
            <div className="space-y-5">
              <div className="rounded-2xl bg-[#131316] border border-white/8 p-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-white">Detected Hardware</h3>
                  <button
                    onClick={() => void loadHardware()}
                    className="inline-flex items-center gap-1.5 text-xs text-indigo-300 hover:text-indigo-200 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${hwLoading ? "animate-spin" : ""}`} />
                    Re-scan GPU
                  </button>
                </div>

                {hardware ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-xl bg-[#1b1c20] p-3 border border-white/5">
                      <div className="text-[#989aa6]">GPU</div>
                      <div className="font-medium text-white mt-1 truncate" title={hardware.gpuName ?? "None"}>
                        {hardware.gpuName ?? "CPU only"}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#1b1c20] p-3 border border-white/5">
                      <div className="text-[#989aa6]">VRAM</div>
                      <div className="font-medium text-white mt-1">
                        {hardware.vramGb !== null ? `${hardware.vramGb} GB` : "Unknown"}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#1b1c20] p-3 border border-white/5">
                      <div className="text-[#989aa6]">System RAM</div>
                      <div className="font-medium text-white mt-1">{hardware.totalRamGb} GB</div>
                    </div>
                    <div className="rounded-xl bg-[#1b1c20] p-3 border border-white/5">
                      <div className="text-[#989aa6]">Ollama Status</div>
                      <div className={`font-medium mt-1 ${hardware.ollamaReachable ? "text-emerald-300" : "text-amber-300"}`}>
                        {hardware.ollamaReachable
                          ? `Online (${hardware.installedLocalModels.length} installed)`
                          : "Not running"}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-[#989aa6]">Scanning hardware…</div>
                )}

                {hardware && !hardware.ollamaReachable && (
                  <div className="mt-3 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3.5 py-2.5 text-xs text-amber-200">
                    To download & run local models, install Ollama from ollama.com and keep it running at{" "}
                    <code className="text-white">{hardware.ollamaUrl}</code>. Recommended tier for your machine:{" "}
                    <strong className="uppercase">{hardware.recommendedTier}</strong>.
                  </div>
                )}
              </div>

              {hardware && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-white">Installed on Your PC (Ready to Use)</h3>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 font-medium">
                        {hardware.installedLocalModels.length} ready
                      </span>
                    </div>
                    {activeOllamaModel && (
                      <span className="text-[11px] text-[#989aa6]">
                        Default local: <code className="text-emerald-300">{activeOllamaModel}</code>
                      </span>
                    )}
                  </div>

                  {localModelNotice && (
                    <div
                      className={`rounded-xl border px-3 py-2 text-xs flex items-center gap-2 ${
                        localModelNotice.ok
                          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                          : "bg-red-500/10 border-red-500/30 text-red-200"
                      }`}
                    >
                      {localModelNotice.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="flex-1">{localModelNotice.text}</span>
                      <button
                        onClick={() => setLocalModelNotice(null)}
                        className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  {hardware.installedLocalModels.length === 0 ? (
                    <div className="rounded-2xl bg-[#131316] border border-dashed border-white/10 p-5 text-center text-xs text-[#989aa6]">
                      {hardware.ollamaReachable ? (
                        <>
                          No local models installed in Ollama yet. Download one from the recommendations below or run{" "}
                          <code className="text-white">ollama pull qwen2.5:3b</code>.
                        </>
                      ) : (
                        <>Start Ollama to detect and select models installed on your PC.</>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {hardware.installedLocalModels.map((modelName) => {
                        const isActive = activeOllamaModel === modelName;
                        const tag = parseModelTag(modelName);
                        const catalogMatch = hardware.recommendations.find(
                          (rec) =>
                            modelName === rec.id ||
                            modelName.startsWith(`${rec.id}:`) ||
                            modelName.startsWith(`${rec.id}-`)
                        );
                        const routedTasks = tasksRoutedToModel(modelName);
                        const allCoreRouted =
                          taskRoutes.chat?.provider === "ollama" &&
                          taskRoutes.chat?.model === modelName &&
                          taskRoutes.quiz?.provider === "ollama" &&
                          taskRoutes.quiz?.model === modelName &&
                          taskRoutes.flashcards?.provider === "ollama" &&
                          taskRoutes.flashcards?.model === modelName;
                        const busySelecting = localModelBusy === modelName;
                        const busyCore = localModelBusy === `${modelName}:Chat + Quizzes + Flashcards`;

                        return (
                          <div
                            key={modelName}
                            className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 transition ${
                              isActive
                                ? "bg-emerald-500/8 border-emerald-400/50"
                                : "bg-[#131316] border-white/8 hover:border-white/15"
                            }`}
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-white truncate font-mono" title={modelName}>
                                    {modelName}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                    {catalogMatch ? (
                                      <>
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-[#d6d7e2]">
                                          {catalogMatch.parameterSize}
                                        </span>
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-[#989aa6]">
                                          ~{catalogMatch.estimatedDownloadGb} GB
                                        </span>
                                      </>
                                    ) : tag ? (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-[#d6d7e2]">
                                        {tag}
                                      </span>
                                    ) : null}
                                    {isActive && (
                                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-medium">
                                        <Check className="w-3 h-3" /> Active
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  disabled={busySelecting || isActive}
                                  onClick={() => void selectLocalModel(modelName)}
                                  className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                                    isActive
                                      ? "bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 cursor-default"
                                      : "bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white"
                                  }`}
                                >
                                  {isActive ? (
                                    <>
                                      <CheckCircle2 className="w-3.5 h-3.5" /> Active
                                    </>
                                  ) : busySelecting ? (
                                    "Saving…"
                                  ) : (
                                    "Use this model"
                                  )}
                                </button>
                              </div>

                              <p className="text-[11px] text-[#989aa6]">
                                {catalogMatch ? catalogMatch.bestFor : "Installed in Ollama — ready for offline chat, quizzes, flashcards & summaries."}
                              </p>

                              {routedTasks.length > 0 && (
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {routedTasks.map((t) => (
                                    <span
                                      key={t}
                                      className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 border border-indigo-400/25"
                                    >
                                      {TASK_ROUTES.find((tr) => tr.key === t)?.label ?? t}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/6">
                              <button
                                type="button"
                                disabled={busyCore || allCoreRouted}
                                onClick={() =>
                                  void routeLocalModelTasks(
                                    modelName,
                                    ["chat", "quiz", "flashcards"],
                                    "Chat + Quizzes + Flashcards"
                                  )
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                                  allCoreRouted
                                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/25 cursor-default"
                                    : "bg-[#1b1c20] hover:bg-[#252730] border border-white/10 text-[#d6d7e2]"
                                }`}
                              >
                                {allCoreRouted ? (
                                  <>
                                    <Check className="w-3 h-3" /> Chat + Quizzes + Flashcards
                                  </>
                                ) : (
                                  <>
                                    <Sparkles className="w-3 h-3 text-indigo-300" />
                                    {busyCore ? "Routing…" : "Route Chat + Quizzes + Flashcards"}
                                  </>
                                )}
                              </button>

                              <select
                                aria-label={`Route a specific task to ${modelName}`}
                                defaultValue=""
                                onChange={(e) => {
                                  const taskKey = e.target.value as TaskRouteKey;
                                  e.target.value = "";
                                  if (!taskKey) return;
                                  const label = TASK_ROUTES.find((tr) => tr.key === taskKey)?.label ?? taskKey;
                                  void routeLocalModelTasks(modelName, [taskKey], label);
                                }}
                                className="rounded-lg bg-[#1b1c20] border border-white/10 px-2 py-1 text-[11px] text-[#c7c9d6] focus:outline-none focus:border-indigo-400 cursor-pointer"
                              >
                                <option value="">Route task…</option>
                                {TASK_ROUTES.map(({ key, label }) => (
                                  <option key={key} value={key}>
                                    {label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {hardware && (
                <div className="space-y-2.5">
                  <h3 className="text-sm font-semibold text-white">Recommended Local Models</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {hardware.recommendations.map((m) => {
                      const matchedInstalled = findInstalledMatch(m.id);
                      const installed = Boolean(matchedInstalled);
                      const isActive = Boolean(matchedInstalled && activeOllamaModel === matchedInstalled);
                      const prog = pullProgress[m.id];
                      return (
                        <div
                          key={m.id}
                          className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${
                            isActive
                              ? "bg-emerald-500/8 border-emerald-400/50"
                              : "bg-[#131316] border-white/8"
                          }`}
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-white">{m.name}</span>
                              <div className="flex items-center gap-1.5">
                                {installed && (
                                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 font-medium">
                                    {isActive ? "Active" : "Installed"}
                                  </span>
                                )}
                                <span
                                  className={`text-[11px] px-2 py-0.5 rounded-full ${
                                    m.fitsHardware
                                      ? "bg-emerald-500/15 text-emerald-300"
                                      : "bg-red-500/15 text-red-300"
                                  }`}
                                >
                                  {m.fitsHardware ? "Fits GPU/RAM" : "Needs more VRAM"}
                                </span>
                              </div>
                            </div>
                            <p className="text-xs text-[#989aa6] mt-1">{m.bestFor}</p>
                            <div className="text-[11px] text-[#7c7f8f] mt-2">
                              {m.parameterSize} • ~{m.estimatedDownloadGb} GB download • min {m.minVramGb} GB VRAM / {m.minRamGb} GB RAM
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-indigo-300 truncate">{prog ?? ""}</span>
                            {installed && matchedInstalled ? (
                              <button
                                type="button"
                                disabled={isActive || localModelBusy === matchedInstalled}
                                onClick={() => void selectLocalModel(matchedInstalled)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 transition cursor-pointer ${
                                  isActive
                                    ? "bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 cursor-default"
                                    : "bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white"
                                }`}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {isActive ? "Active" : localModelBusy === matchedInstalled ? "Saving…" : "Select"}
                              </button>
                            ) : (
                              <button
                                disabled={!hardware.ollamaReachable}
                                onClick={() => void pullLocalModel(m.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-45 text-xs font-medium text-white shrink-0 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                Download
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "privacy" && (
            <div className="space-y-5">
              <DriveConnectionCard />

              <div className="rounded-2xl bg-[#131316] border border-white/8 p-5 space-y-4">
                <h3 className="text-sm font-semibold text-white">Retention Policy</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <button
                    onClick={() => setRetentionMode("zero")}
                    className={`rounded-2xl border p-4 text-left transition cursor-pointer ${
                      retentionMode === "zero"
                        ? "border-emerald-400/60 bg-emerald-500/10"
                        : "border-white/10 bg-[#1b1c20]"
                    }`}
                  >
                    <div className="text-sm font-medium text-white">Zero Retention (Default)</div>
                    <p className="text-xs text-[#989aa6] mt-1">
                      Delete raw audio immediately after STT and purge generated content after Drive upload. Keep only metadata + Drive link.
                    </p>
                  </button>
                  <button
                    onClick={() => setRetentionMode("days")}
                    className={`rounded-2xl border p-4 text-left transition cursor-pointer ${
                      retentionMode === "days"
                        ? "border-indigo-400/60 bg-indigo-500/10"
                        : "border-white/10 bg-[#1b1c20]"
                    }`}
                  >
                    <div className="text-sm font-medium text-white">Keep processed text for N days</div>
                    <p className="text-xs text-[#989aa6] mt-1">
                      Allows ongoing in-app Q&A and optional share links. Raw audio & board photos are still never kept.
                    </p>
                  </button>
                </div>

                {retentionMode === "days" && (
                  <div className="flex items-center gap-3 text-xs text-[#989aa6]">
                    <span>Auto-delete after</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={retentionDays}
                      onChange={(e) => setRetentionDays(Number(e.target.value))}
                      className="w-20 rounded-lg bg-[#1b1c20] border border-white/10 px-2.5 py-1.5 text-white"
                    />
                    <span>days</span>
                  </div>
                )}

                <button
                  onClick={() => void savePrivacy()}
                  className="px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-xs font-medium text-white cursor-pointer"
                >
                  Save retention preference
                </button>
              </div>

              {policyMeta && (
                <div className="rounded-2xl bg-[#131316] border border-white/8 p-5 space-y-3 text-xs text-[#b8bac6] leading-relaxed">
                  <div className="text-sm font-semibold text-white">Third-Party AI Processing Disclosure</div>
                  <p>{policyMeta.geminiDataDisclosure}</p>
                  <p>{policyMeta.localModelOption}</p>
                  <div className="pt-2 border-t border-white/8">
                    <span className="text-white font-medium">Deployer compliance checks: </span>
                    {policyMeta.complianceNotes.join(" • ")}
                  </div>
                </div>
              )}

              <div className="rounded-2xl bg-[#131316] border border-white/8 p-5">
                <div className="text-sm font-semibold text-white mb-2">Verifiable Deletion Log (content-free)</div>
                {deletionLogs.length === 0 ? (
                  <div className="text-xs text-[#989aa6]">No deletion events recorded yet.</div>
                ) : (
                  <div className="max-h-48 overflow-y-auto space-y-1.5 text-xs">
                    {deletionLogs.map((log) => (
                      <div key={log.id} className="flex items-center justify-between py-1.5 border-b border-white/5 text-[#b8bac6]">
                        <span>
                          <strong className="text-white">{log.entityType}</strong> • {log.entityId.slice(0, 10)}… ({log.reason})
                        </span>
                        <span className="text-[#7c7f8f]">{new Date(log.deletedAt).toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "usage" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-2xl bg-[#131316] border border-white/8 p-5">
                <div className="text-xs text-[#989aa6]">Input Tokens</div>
                <div className="text-2xl font-semibold text-white mt-1">
                  {(usage?.totals.inputTokens ?? 0).toLocaleString()}
                </div>
              </div>
              <div className="rounded-2xl bg-[#131316] border border-white/8 p-5">
                <div className="text-xs text-[#989aa6]">Output Tokens</div>
                <div className="text-2xl font-semibold text-white mt-1">
                  {(usage?.totals.outputTokens ?? 0).toLocaleString()}
                </div>
              </div>
              <div className="rounded-2xl bg-[#131316] border border-white/8 p-5">
                <div className="text-xs text-[#989aa6]">Estimated Cost (USD)</div>
                <div className="text-2xl font-semibold text-emerald-300 mt-1">
                  ${(usage?.totals.estimatedCostUsd ?? 0).toFixed(4)}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
