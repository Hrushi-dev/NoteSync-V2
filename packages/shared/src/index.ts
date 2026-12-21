import { z } from "zod";

export const ProviderTypeSchema = z.enum([
  "gemini",
  "openrouter",
  "openai_compatible",
  "ollama",
]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const TaskRouteKeySchema = z.enum([
  "chat",
  "summary",
  "quiz",
  "flashcards",
  "report",
  "embed",
]);
export type TaskRouteKey = z.infer<typeof TaskRouteKeySchema>;

export const RetentionModeSchema = z.enum(["zero", "days"]);
export type RetentionMode = z.infer<typeof RetentionModeSchema>;

export const SourceTypeSchema = z.enum([
  "pdf",
  "docx",
  "pptx",
  "txt",
  "md",
  "csv",
  "epub",
  "image",
  "audio",
  "video",
  "url",
  "youtube",
  "drive",
  "text",
  "research",
  "lecture_transcript",
  "board_photo",
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const INDIAN_LANGUAGES = [
  { code: "hi", label: "हिन्दी", english: "Hindi" },
  { code: "bn", label: "বাংলা", english: "Bengali" },
  { code: "gu", label: "ગુજરાતી", english: "Gujarati" },
  { code: "kn", label: "ಕನ್ನಡ", english: "Kannada" },
  { code: "ml", label: "മലയാളം", english: "Malayalam" },
  { code: "mr", label: "मराठी", english: "Marathi" },
  { code: "pa", label: "ਪੰਜਾਬੀ", english: "Punjabi" },
  { code: "ta", label: "தமிழ்", english: "Tamil" },
  { code: "te", label: "తెలుగు", english: "Telugu" },
] as const;

export const DEFAULT_MODELS = {
  chat: "gemini-4-hydrogen",
  embed: "gemini-embedding-2",
  transcribe: "gemini-transcribe-1",
  tts: "gemini-3.8-flash-tts",
  image: "gemini-nano-banana-3",
  video: "gemini-omni-1.2-flash",
  deepResearch: "deep-research-preview-04-2026",
} as const;

export interface LocalModelRecommendation {
  id: string;
  name: string;
  parameterSize: string;
  estimatedDownloadGb: number;
  minVramGb: number;
  minRamGb: number;
  bestFor: string;
  tier: "light" | "balanced" | "heavy";
  fitsHardware: boolean;
}

export interface HardwareProfile {
  os: string;
  cpuModel: string;
  cpuCores: number;
  totalRamGb: number;
  freeRamGb: number;
  gpuName: string | null;
  gpuVendor: "nvidia" | "amd" | "apple" | "intel" | "unknown" | null;
  vramGb: number | null;
  vramSource: "nvidia-smi" | "system-probe" | "unknown";
  ollamaReachable: boolean;
  ollamaUrl: string;
  installedLocalModels: string[];
  recommendedTier: "light" | "balanced" | "heavy";
  recommendations: LocalModelRecommendation[];
}

export interface ProviderSummary {
  id: string;
  provider: ProviderType;
  label: string;
  baseUrl: string | null;
  hasApiKey: boolean;
  keyHint: string | null;
  enabled: boolean;
  defaultChatModel: string | null;
  defaultEmbedModel: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
}

export type TaskRoutingMap = Partial<Record<TaskRouteKey, { provider: ProviderType | "server_gemini"; model?: string }>>;

export const ProviderUpsertSchema = z.object({
  label: z.string().min(1).max(60).optional(),
  baseUrl: z.string().url().optional().or(z.literal("")),
  apiKey: z.string().max(500).optional(),
  clearApiKey: z.boolean().optional(),
  enabled: z.boolean().optional(),
  defaultChatModel: z.string().max(150).optional().or(z.literal("")),
  defaultEmbedModel: z.string().max(150).optional().or(z.literal("")),
});

export const TaskRoutingSchema = z.record(
  TaskRouteKeySchema,
  z.object({
    provider: z.union([ProviderTypeSchema, z.literal("server_gemini")]),
    model: z.string().max(150).optional(),
  })
);

export const RegisterSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(80),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const CreateNotebookSchema = z.object({
  title: z.string().min(1).max(160).default("Untitled notebook"),
  type: z.enum(["standard", "lecture"]).default("standard"),
});

export const UpdateNotebookSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  retentionMode: RetentionModeSchema.optional(),
  chatConfig: z
    .object({
      style: z.enum(["default", "concise", "explanatory", "socratic"]).optional(),
      length: z.enum(["short", "default", "long"]).optional(),
      persona: z.string().max(1000).optional(),
    })
    .optional(),
});

export const UpdateSourceSchema = z.object({
  title: z.string().min(1).max(240).optional(),
  selected: z.boolean().optional(),
  extractedText: z.string().max(2_000_000).optional(),
});

export const UrlSourceSchema = z.object({
  url: z.string().url().max(2000),
  title: z.string().max(240).optional(),
});

export const TextSourceSchema = z.object({
  title: z.string().min(1).max(240),
  text: z.string().min(1).max(2_000_000),
});

export const UpdateSettingsSchema = z.object({
  theme: z.enum(["dark", "light", "system"]).optional(),
  defaultLanguage: z.string().min(2).max(10).optional(),
  chatModel: z.string().max(150).optional().or(z.literal("")),
  embedModel: z.string().max(150).optional().or(z.literal("")),
  ttsModel: z.string().max(150).optional().or(z.literal("")),
  imageModel: z.string().max(150).optional().or(z.literal("")),
  videoModel: z.string().max(150).optional().or(z.literal("")),
  retentionMode: RetentionModeSchema.optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  driveUploadMode: z.enum(["auto", "manual"]).optional(),
  driveUploadTypes: z.array(z.string()).optional(),
});

export const STUDIO_TILES = [
  { key: "audio", label: "Audio Overview", description: "Two-host podcast summary in 10 languages", milestone: 4 },
  { key: "slides", label: "Slide deck", description: "Themed slides with speaker notes & PPTX export", milestone: 5 },
  { key: "video", label: "Video Overview", description: "Narrated slides or AI-generated video clips", milestone: 6 },
  { key: "mind_map", label: "Mind Map", description: "Interactive expandable topic graph", milestone: 3 },
  { key: "report", label: "Reports", description: "Briefing, study guide, FAQ, timeline & more", milestone: 3 },
  { key: "flashcards", label: "Flashcards", description: "Spaced repetition deck with Anki/CSV export", milestone: 3 },
  { key: "quiz", label: "Quiz", description: "Cited multiple-choice quiz with hints", milestone: 3 },
  { key: "infographic", label: "Infographic", description: "Visual summary rendered by Gemini image model", milestone: 5 },
  { key: "site", label: "Sites", description: "Single-page summary website with live preview", milestone: 5 },
  { key: "comic", label: "Comics", description: "Character-consistent visual story panels", milestone: 5 },
] as const;
