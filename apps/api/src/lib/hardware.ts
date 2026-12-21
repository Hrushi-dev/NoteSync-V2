import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { HardwareProfile, LocalModelRecommendation } from "@notesync/shared";
import { env } from "../config/env.js";

const execFileAsync = promisify(execFile);

const MODEL_CATALOG: Omit<LocalModelRecommendation, "fitsHardware">[] = [
  {
    id: "llama3.2:3b",
    name: "Llama 3.2 3B",
    parameterSize: "3B",
    estimatedDownloadGb: 2.0,
    minVramGb: 0,
    minRamGb: 6,
    bestFor: "Ultra-fast quizzes, flashcards & summaries on laptop GPUs or CPU",
    tier: "light",
  },
  {
    id: "qwen2.5:3b",
    name: "Qwen 2.5 3B",
    parameterSize: "3B",
    estimatedDownloadGb: 1.9,
    minVramGb: 0,
    minRamGb: 6,
    bestFor: "Structured JSON (quizzes/flashcards) & multilingual notes on light hardware",
    tier: "light",
  },
  {
    id: "gemma3:4b",
    name: "Gemma 3 4B",
    parameterSize: "4B",
    estimatedDownloadGb: 3.3,
    minVramGb: 4,
    minRamGb: 8,
    bestFor: "Balanced study guides, explanations & Q&A on 4–6 GB GPUs",
    tier: "balanced",
  },
  {
    id: "qwen2.5:7b",
    name: "Qwen 2.5 7B",
    parameterSize: "7B",
    estimatedDownloadGb: 4.7,
    minVramGb: 6,
    minRamGb: 12,
    bestFor: "Strong quizzes, structured JSON, reasoning & multilingual Indian language tasks",
    tier: "balanced",
  },
  {
    id: "llama3.1:8b",
    name: "Llama 3.1 8B",
    parameterSize: "8B",
    estimatedDownloadGb: 4.9,
    minVramGb: 6,
    minRamGb: 12,
    bestFor: "All-round local chat, reports & study guides on 6–8 GB GPUs",
    tier: "balanced",
  },
  {
    id: "qwen2.5:14b",
    name: "Qwen 2.5 14B",
    parameterSize: "14B",
    estimatedDownloadGb: 9.0,
    minVramGb: 10,
    minRamGb: 20,
    bestFor: "High-quality local RAG, detailed reports & complex quizzes",
    tier: "heavy",
  },
  {
    id: "gemma3:12b",
    name: "Gemma 3 12B",
    parameterSize: "12B",
    estimatedDownloadGb: 8.1,
    minVramGb: 10,
    minRamGb: 16,
    bestFor: "Deep local synthesis, study guides & long-context Q&A",
    tier: "heavy",
  },
  {
    id: "nomic-embed-text",
    name: "Nomic Embed Text",
    parameterSize: "137M",
    estimatedDownloadGb: 0.27,
    minVramGb: 0,
    minRamGb: 2,
    bestFor: "Local vector embeddings for offline RAG search",
    tier: "light",
  },
];

function inferVendor(name: string | null): HardwareProfile["gpuVendor"] {
  if (!name) return null;
  const n = name.toLowerCase();
  if (n.includes("nvidia") || n.includes("geforce") || n.includes("rtx") || n.includes("gtx") || n.includes("quadro")) {
    return "nvidia";
  }
  if (n.includes("amd") || n.includes("radeon")) return "amd";
  if (n.includes("apple") || n.includes("m1") || n.includes("m2") || n.includes("m3") || n.includes("m4")) return "apple";
  if (n.includes("intel")) return "intel";
  return "unknown";
}

async function probeNvidiaSmi(): Promise<{ gpuName: string; vramGb: number } | null> {
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
      { timeout: 3000 }
    );
    const first = stdout.trim().split(/\r?\n/)[0];
    if (!first) return null;
    const [namePart, memPart] = first.split(",").map((s) => s.trim());
    const memMb = Number(memPart);
    if (!namePart || !Number.isFinite(memMb)) return null;
    return { gpuName: namePart, vramGb: Math.round((memMb / 1024) * 10) / 10 };
  } catch {
    return null;
  }
}

async function probeWindowsGpu(): Promise<{ gpuName: string; vramGb: number | null } | null> {
  if (process.platform !== "win32") return null;
  try {
    const { stdout } = await execFileAsync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress",
      ],
      { timeout: 4000 }
    );
    if (!stdout.trim()) return null;
    const parsed = JSON.parse(stdout) as
      | { Name?: string; AdapterRAM?: number }
      | Array<{ Name?: string; AdapterRAM?: number }>;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    // Prefer discrete GPU over Intel integrated if multiple exist
    const chosen =
      list.find((g) => g.Name && !g.Name.toLowerCase().includes("intel")) ?? list[0];
    if (!chosen?.Name) return null;
    const vramGb =
      chosen.AdapterRAM && chosen.AdapterRAM > 0
        ? Math.round((chosen.AdapterRAM / 1024 ** 3) * 10) / 10
        : null;
    return { gpuName: chosen.Name, vramGb };
  } catch {
    return null;
  }
}

export async function probeOllama(baseUrl = env.LOCAL_OLLAMA_URL): Promise<{
  reachable: boolean;
  models: string[];
}> {
  const clean = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(`${clean}/api/tags`, { signal: controller.signal });
    if (!res.ok) return { reachable: false, models: [] };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models ?? []).map((m) => m.name).filter((n): n is string => Boolean(n));
    return { reachable: true, models };
  } catch {
    return { reachable: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function detectHardware(ollamaUrl = env.LOCAL_OLLAMA_URL): Promise<HardwareProfile> {
  const totalRamGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const freeRamGb = Math.round((os.freemem() / 1024 ** 3) * 10) / 10;
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.trim() || "Unknown CPU";
  const cpuCores = cpus.length;

  let gpuName: string | null = null;
  let vramGb: number | null = null;
  let vramSource: HardwareProfile["vramSource"] = "unknown";

  const nvidia = await probeNvidiaSmi();
  if (nvidia) {
    gpuName = nvidia.gpuName;
    vramGb = nvidia.vramGb;
    vramSource = "nvidia-smi";
  } else if (process.platform === "win32") {
    const winGpu = await probeWindowsGpu();
    if (winGpu) {
      gpuName = winGpu.gpuName;
      vramGb = winGpu.vramGb;
      vramSource = winGpu.vramGb !== null ? "system-probe" : "unknown";
    }
  } else if (process.platform === "darwin" && os.arch() === "arm64") {
    gpuName = "Apple Silicon Unified Memory GPU";
    vramGb = Math.round(totalRamGb * 0.7 * 10) / 10;
    vramSource = "system-probe";
  }

  const ollama = await probeOllama(ollamaUrl);

  const effectiveVram = vramGb ?? 0;
  const recommendedTier: HardwareProfile["recommendedTier"] =
    effectiveVram >= 10 ? "heavy" : effectiveVram >= 5 || totalRamGb >= 16 ? "balanced" : "light";

  const recommendations: LocalModelRecommendation[] = MODEL_CATALOG.map((m) => ({
    ...m,
    fitsHardware:
      totalRamGb >= m.minRamGb && (m.minVramGb === 0 || effectiveVram >= m.minVramGb),
  }));

  return {
    os: `${process.platform} (${os.arch()})`,
    cpuModel,
    cpuCores,
    totalRamGb,
    freeRamGb,
    gpuName,
    gpuVendor: inferVendor(gpuName),
    vramGb,
    vramSource,
    ollamaReachable: ollama.reachable,
    ollamaUrl: ollamaUrl.replace(/\/+$/, ""),
    installedLocalModels: ollama.models,
    recommendedTier,
    recommendations,
  };
}
