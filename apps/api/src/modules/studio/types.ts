import { INDIAN_LANGUAGES } from "@notesync/shared";
import { z } from "zod";

export const CORE_STUDIO_TYPES = ["report", "flashcards", "quiz", "mind_map"] as const;
export type CoreStudioType = (typeof CORE_STUDIO_TYPES)[number];

export const MEDIA_STUDIO_TYPES = [
  "audio",
  "slides",
  "video",
  "infographic",
  "site",
  "comic",
] as const;
export type MediaStudioType = (typeof MEDIA_STUDIO_TYPES)[number];

export const ALL_STUDIO_TYPES = [...CORE_STUDIO_TYPES, ...MEDIA_STUDIO_TYPES] as const;
export type StudioArtifactType = (typeof ALL_STUDIO_TYPES)[number];

export const REPORT_SUBTYPES = [
  "briefing",
  "study_guide",
  "blog_post",
  "faq",
  "timeline",
  "custom",
] as const;
export type ReportSubtype = (typeof REPORT_SUBTYPES)[number];

export const DOWNLOAD_FORMATS = [
  "md",
  "docx",
  "csv",
  "anki",
  "json",
  "svg",
  "html",
  "mp3",
  "mp4",
  "pptx",
  "png",
] as const;
export type StudioDownloadFormat = (typeof DOWNLOAD_FORMATS)[number];

export const StudioGenerateOptionsSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  focusPrompt: z.string().max(2000).optional(),
  length: z.enum(["short", "default", "long"]).optional().default("default"),
  language: z.string().min(2).max(32).optional().default("en"),
  tone: z.string().min(1).max(80).optional().default("informative"),
  subtype: z.string().min(1).max(60).optional(),
  count: z.number().int().min(1).max(50).optional(),
  difficulty: z.enum(["easy", "medium", "hard", "mixed"]).optional().default("medium"),
  videoMode: z.enum(["narrated_slides", "ai_video"]).optional(),
  orientation: z.enum(["portrait", "landscape", "square"]).optional(),
  style: z.string().max(120).optional(),
});

export type StudioGenerateOptions = z.infer<typeof StudioGenerateOptionsSchema>;

export const RenameArtifactSchema = z.object({
  title: z.string().trim().min(1).max(200),
});

export const InteractiveArtifactSchema = z.object({
  question: z.string().trim().min(1).max(2000),
});

export interface StudioCitation {
  sourceId: string;
  sourceTitle: string;
  quote?: string;
  pageNumber?: number | null;
  startSec?: number | null;
}

export interface ReportSection {
  heading: string;
  content: string;
  citations?: StudioCitation[];
}

export interface ReportContent {
  kind: "report";
  subtype: ReportSubtype;
  title: string;
  summary: string;
  markdown: string;
  sections: ReportSection[];
  language: string;
  generatedAt: string;
  provider?: string;
  model?: string;
}

export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  tag: string;
  difficulty: "easy" | "medium" | "hard" | "mixed";
  ease: number;
  intervalDays: number;
  reps: number;
  citation?: StudioCitation;
}

export interface FlashcardsContent {
  kind: "flashcards";
  title: string;
  cards: FlashcardItem[];
  language: string;
  generatedAt: string;
  provider?: string;
  model?: string;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  hint: string;
  explanation: string;
  citation?: StudioCitation;
}

export interface QuizContent {
  kind: "quiz";
  title: string;
  difficulty: "easy" | "medium" | "hard" | "mixed";
  questions: QuizQuestion[];
  language: string;
  generatedAt: string;
  provider?: string;
  model?: string;
}

export interface MindMapNode {
  id: string;
  label: string;
  summary: string;
  children: MindMapNode[];
}

export interface MindMapContent {
  kind: "mind_map";
  title: string;
  root: MindMapNode;
  language: string;
  generatedAt: string;
  provider?: string;
  model?: string;
}

export type CoreArtifactContent =
  | ReportContent
  | FlashcardsContent
  | QuizContent
  | MindMapContent;

export interface LoadedStudioSource {
  id: string;
  title: string;
  type: string;
  text: string;
  wrapped: string;
  pageCount?: number | null;
  lectureTimestampSec?: number | null;
}

export interface StudioGenerationContext {
  userId: string;
  notebookId: string;
  artifactId: string;
  title: string;
  options: StudioGenerateOptions;
  sources: LoadedStudioSource[];
  sourcesPrompt: string;
  updateProgress?: (progress: number, stage: string) => Promise<void>;
}

export interface MediaGeneratorResult {
  contentJson: Record<string, unknown>;
  blobKeys: string[];
  downloadMimeType: string;
  downloadExt: string;
}

export type MediaGeneratorFn = (
  ctx: StudioGenerationContext
) => Promise<MediaGeneratorResult>;

export interface InteractiveHookParams {
  artifactId: string;
  artifactType: string;
  artifactContent: Record<string, unknown>;
  sourcesText: string;
  question: string;
  userId: string;
  notebookId: string;
}

export type InteractiveHookFn = (
  params: InteractiveHookParams
) => Promise<Record<string, unknown>>;

export function isCoreStudioType(type: string): type is CoreStudioType {
  return (CORE_STUDIO_TYPES as readonly string[]).includes(type);
}

export function isMediaStudioType(type: string): type is MediaStudioType {
  return (MEDIA_STUDIO_TYPES as readonly string[]).includes(type);
}

export function isValidStudioType(type: string): type is StudioArtifactType {
  return (ALL_STUDIO_TYPES as readonly string[]).includes(type);
}

export function isReportSubtype(value: string | undefined): value is ReportSubtype {
  return Boolean(value && (REPORT_SUBTYPES as readonly string[]).includes(value));
}

export function resolveLanguageLabel(code: string | undefined): string {
  const normalized = (code || "en").trim().toLowerCase();
  if (normalized === "en" || normalized === "english") return "English";
  const match = INDIAN_LANGUAGES.find(
    (lang) =>
      lang.code.toLowerCase() === normalized ||
      lang.english.toLowerCase() === normalized ||
      lang.label === code
  );
  if (match) return `${match.english} (${match.label})`;
  return code || "English";
}

export function defaultTitleForType(type: StudioArtifactType, subtype?: string): string {
  switch (type) {
    case "report": {
      const sub = isReportSubtype(subtype) ? subtype : "briefing";
      const labels: Record<ReportSubtype, string> = {
        briefing: "Briefing Document",
        study_guide: "Study Guide",
        blog_post: "Blog Post",
        faq: "FAQ",
        timeline: "Timeline",
        custom: "Custom Report",
      };
      return labels[sub];
    }
    case "flashcards":
      return "Flashcards Deck";
    case "quiz":
      return "Practice Quiz";
    case "mind_map":
      return "Mind Map";
    case "audio":
      return "Audio Overview";
    case "slides":
      return "Slide Deck";
    case "video":
      return "Video Overview";
    case "infographic":
      return "Infographic";
    case "site":
      return "Summary Site";
    case "comic":
      return "Visual Comic";
  }
}

export function defaultFormatsForType(type: string): StudioDownloadFormat[] {
  switch (type) {
    case "report":
      return ["md", "docx", "html", "json"];
    case "flashcards":
      return ["csv", "anki", "json"];
    case "quiz":
      return ["json", "html"];
    case "mind_map":
      return ["svg", "json"];
    case "audio":
      return ["mp3", "json"];
    case "slides":
      return ["pptx", "json"];
    case "video":
      return ["mp4", "json"];
    case "infographic":
      return ["png", "svg", "json"];
    case "site":
      return ["html", "json"];
    case "comic":
      return ["png", "json"];
    default:
      return ["json"];
  }
}
