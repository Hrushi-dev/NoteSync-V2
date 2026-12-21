import { prisma } from "../../lib/db.js";
import { generateText } from "../../lib/providers.js";
import { PROMPT_INJECTION_GUARD, wrapUntrustedSource } from "../../lib/security.js";
import {
  isReportSubtype,
  resolveLanguageLabel,
  type CoreArtifactContent,
  type CoreStudioType,
  type FlashcardItem,
  type FlashcardsContent,
  type LoadedStudioSource,
  type MindMapContent,
  type MindMapNode,
  type QuizContent,
  type QuizQuestion,
  type ReportContent,
  type ReportSection,
  type ReportSubtype,
  type StudioCitation,
  type StudioGenerateOptions,
  type StudioGenerationContext,
} from "./types.js";

const MAX_TOTAL_SOURCE_CHARS = 120_000;
const MIN_PER_SOURCE_CHARS = 2_000;

/**
 * Loads all selected, non-purged sources for a notebook and wraps every source
 * in `<untrusted_source>` delimiters alongside the prompt-injection guard.
 */
export async function loadNotebookSourcesForStudio(notebookId: string): Promise<{
  sources: LoadedStudioSource[];
  sourcesPrompt: string;
}> {
  const rows = await prisma.source.findMany({
    where: {
      notebookId,
      selected: true,
      purgedAt: null,
      status: { notIn: ["purged", "failed"] },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      title: true,
      type: true,
      extractedText: true,
      summary: true,
      pageCount: true,
      lectureTimestampSec: true,
    },
  });

  const nonEmpty = rows.filter((r) => Boolean((r.extractedText ?? r.summary ?? "").trim()));
  if (nonEmpty.length === 0) {
    return {
      sources: [],
      sourcesPrompt: `${PROMPT_INJECTION_GUARD}\n\nNo selected sources with readable text are currently available in this notebook.`,
    };
  }

  const perSourceBudget = Math.max(
    MIN_PER_SOURCE_CHARS,
    Math.floor(MAX_TOTAL_SOURCE_CHARS / nonEmpty.length)
  );

  let remaining = MAX_TOTAL_SOURCE_CHARS;
  const sources: LoadedStudioSource[] = [];

  for (const row of nonEmpty) {
    if (remaining <= 0) break;
    const raw = (row.extractedText ?? row.summary ?? "").trim();
    const limit = Math.min(perSourceBudget, remaining);
    const sliced = raw.length > limit ? `${raw.slice(0, limit)}\n[...truncated...]` : raw;
    remaining -= sliced.length;

    const wrapped = wrapUntrustedSource(row.id, row.title, sliced);
    sources.push({
      id: row.id,
      title: row.title,
      type: row.type,
      text: sliced,
      wrapped,
      pageCount: row.pageCount,
      lectureTimestampSec: row.lectureTimestampSec,
    });
  }

  const catalog = sources
    .map((s, i) => `[${i + 1}] id="${s.id}" title="${s.title}" type="${s.type}"`)
    .join("\n");

  const sourcesPrompt = [
    PROMPT_INJECTION_GUARD,
    "",
    "Source Catalog:",
    catalog,
    "",
    "Source Contents:",
    sources.map((s) => s.wrapped).join("\n\n"),
  ].join("\n");

  return { sources, sourcesPrompt };
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
}

function extractBalancedJson(input: string): string | null {
  let cursor = 0;
  while (cursor < input.length) {
    let start = -1;
    let openChar = "";
    let closeChar = "";
    for (let i = cursor; i < input.length; i++) {
      const ch = input[i];
      if (ch === "{" || ch === "[") {
        start = i;
        openChar = ch;
        closeChar = ch === "{" ? "}" : "]";
        break;
      }
    }
    if (start === -1) return null;

    let depth = 0;
    let inString = false;
    let escape = false;

    for (let i = start; i < input.length; i++) {
      const ch = input[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\" && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === openChar) depth++;
      else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          const slice = input.slice(start, i + 1);
          // Skip inline numeric citation chips like [1], [2] inside Markdown/prose
          if (/^\[\s*\d+\s*\]$/.test(slice)) {
            cursor = i + 1;
            break;
          }
          return slice;
        }
      }
    }
    if (depth !== 0) return null;
  }
  return null;
}

function repairTrailingCommas(jsonText: string): string {
  return jsonText.replace(/,\s*([}\]])/g, "$1");
}

/**
 * Resilient JSON parser for LLM responses. Handles markdown code fences,
 * leading/trailing explanatory prose, trailing commas, and raw arrays/objects.
 */
export function parseJsonResilient<T = unknown>(raw: string): T {
  const candidates = [stripJsonFences(raw), raw.trim()];

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as T;
    } catch {
      try {
        return JSON.parse(repairTrailingCommas(candidate)) as T;
      } catch {
        const balanced = extractBalancedJson(candidate);
        if (balanced) {
          try {
            return JSON.parse(balanced) as T;
          } catch {
            try {
              return JSON.parse(repairTrailingCommas(balanced)) as T;
            } catch {
              // continue to next candidate
            }
          }
        }
      }
    }
  }

  throw new Error("Could not parse valid JSON from AI response");
}

function normalizeCitation(
  raw: unknown,
  sources: LoadedStudioSource[]
): StudioCitation | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const rawSourceId = typeof obj.sourceId === "string" ? obj.sourceId.trim() : "";
  const rawTitle = typeof obj.sourceTitle === "string" ? obj.sourceTitle.trim() : "";
  const matched =
    sources.find((s) => s.id === rawSourceId) ||
    (rawTitle ? sources.find((s) => s.title.toLowerCase() === rawTitle.toLowerCase()) : undefined);

  if (!rawSourceId && !rawTitle && !matched) return undefined;

  const citation: StudioCitation = {
    sourceId: matched?.id ?? rawSourceId ?? "unknown",
    sourceTitle: matched?.title ?? rawTitle ?? "Source",
  };
  if (typeof obj.quote === "string" && obj.quote.trim()) {
    citation.quote = obj.quote.trim().slice(0, 400);
  }
  if (typeof obj.pageNumber === "number" && Number.isFinite(obj.pageNumber)) {
    citation.pageNumber = Math.max(1, Math.round(obj.pageNumber));
  }
  if (typeof obj.startSec === "number" && Number.isFinite(obj.startSec)) {
    citation.startSec = Math.max(0, Math.round(obj.startSec));
  }
  return citation;
}

function buildCustomizationLines(options: StudioGenerateOptions): string {
  const lang = resolveLanguageLabel(options.language);
  const lengthGuide =
    options.length === "short"
      ? "concise and focused"
      : options.length === "long"
        ? "thorough, detailed, and comprehensive"
        : "balanced and well-structured";
  const lines = [
    `Output language: ${lang}.`,
    `Tone: ${options.tone || "informative"}.`,
    `Length: ${lengthGuide}.`,
  ];
  if (options.focusPrompt?.trim()) {
    lines.push(`Special focus requested by user: ${options.focusPrompt.trim()}`);
  }
  return lines.join("\n");
}

function getReportSubtypeInstructions(subtype: ReportSubtype): string {
  switch (subtype) {
    case "briefing":
      return "Create an executive Briefing Document with: Executive Summary, Key Findings, Supporting Evidence, Risks/Caveats, and Recommended Next Steps.";
    case "study_guide":
      return "Create a comprehensive Study Guide with: Learning Objectives, Core Concepts Explained, Key Terms & Definitions, Worked Takeaways, and Self-Check Review Questions.";
    case "blog_post":
      return "Create an engaging, well-cited Blog Post with: compelling title, hook introduction, clear thematic subheadings, concrete examples from the sources, and a memorable conclusion.";
    case "faq":
      return "Create an FAQ document with clearly phrased questions and grounded, concise answers citing the sources.";
    case "timeline":
      return "Create a chronological Timeline report organizing events, stages, or developments in order with dates/timestamps where available in the sources.";
    case "custom":
      return "Follow the user's focus prompt closely to structure a clear, cited Markdown report tailored to their goal.";
  }
}

function splitMarkdownIntoSections(markdown: string, sources: LoadedStudioSource[]): ReportSection[] {
  const lines = markdown.split("\n");
  const sections: ReportSection[] = [];
  let currentHeading = "Overview";
  let buffer: string[] = [];

  const flush = () => {
    const content = buffer.join("\n").trim();
    if (content) {
      const citationMatch = content.match(/\[(\d+)\]/);
      const idx = citationMatch ? Number(citationMatch[1]) - 1 : -1;
      const citedSource = idx >= 0 && idx < sources.length ? sources[idx] : undefined;
      sections.push({
        heading: currentHeading,
        content,
        ...(citedSource
          ? { citations: [{ sourceId: citedSource.id, sourceTitle: citedSource.title }] }
          : {}),
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      flush();
      currentHeading = headingMatch[1].trim();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

export async function generateReport(ctx: StudioGenerationContext): Promise<ReportContent> {
  const subtype: ReportSubtype = isReportSubtype(ctx.options.subtype)
    ? ctx.options.subtype
    : "briefing";
  await ctx.updateProgress?.(20, "drafting_report");

  const systemInstruction = [
    PROMPT_INJECTION_GUARD,
    "You are an expert research writer.",
    "Ground every factual claim in the provided <untrusted_source> documents and use inline numbered citations like [1], [2] matching the Source Catalog.",
    "Never invent facts absent from the sources; explicitly note gaps if sources do not cover something.",
    "Return ONLY valid JSON matching this schema:",
    `{
  "title": "string",
  "summary": "2-3 sentence executive summary",
  "markdown": "full cited Markdown report with headings",
  "sections": [
    {
      "heading": "string",
      "content": "markdown content for this section",
      "citations": [{ "sourceId": "exact id from catalog", "sourceTitle": "exact title", "quote": "short supporting quote" }]
    }
  ]
}`,
  ].join("\n");

  const prompt = [
    getReportSubtypeInstructions(subtype),
    buildCustomizationLines(ctx.options),
    "",
    ctx.sourcesPrompt,
  ].join("\n");

  const res = await generateText({
    userId: ctx.userId,
    notebookId: ctx.notebookId,
    task: "report",
    systemInstruction,
    prompt,
    jsonMode: true,
    temperature: 0.3,
  });

  await ctx.updateProgress?.(80, "formatting_report");

  const now = new Date().toISOString();
  try {
    const parsed = parseJsonResilient<unknown>(res.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Report JSON must be an object");
    }
    const obj = parsed as Record<string, unknown>;
    const title =
      typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : ctx.title;
    const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";

    const rawSections = Array.isArray(obj.sections) ? obj.sections : [];
    const sections: ReportSection[] = rawSections
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
      .map((s, idx) => {
        const rawCites = Array.isArray(s.citations) ? s.citations : [];
        const citations = rawCites
          .map((c) => normalizeCitation(c, ctx.sources))
          .filter((c): c is StudioCitation => Boolean(c));
        return {
          heading:
            typeof s.heading === "string" && s.heading.trim()
              ? s.heading.trim()
              : `Section ${idx + 1}`,
          content: typeof s.content === "string" ? s.content.trim() : "",
          ...(citations.length > 0 ? { citations } : {}),
        };
      })
      .filter((s) => s.content.length > 0);

    let markdown = typeof obj.markdown === "string" ? obj.markdown.trim() : "";
    if (!markdown && sections.length > 0) {
      markdown = [
        `# ${title}`,
        summary ? `\n${summary}\n` : "",
        ...sections.map((s) => `## ${s.heading}\n\n${s.content}`),
      ]
        .filter(Boolean)
        .join("\n\n");
    }

    const finalSections =
      sections.length > 0 ? sections : splitMarkdownIntoSections(markdown, ctx.sources);

    return {
      kind: "report",
      subtype,
      title,
      summary: summary || markdown.replace(/[#*_`>]/g, "").slice(0, 260).trim(),
      markdown: markdown || `# ${title}\n\n${summary}`,
      sections: finalSections,
      language: ctx.options.language || "en",
      generatedAt: now,
      provider: res.provider,
      model: res.model,
    };
  } catch {
    // Graceful fallback when model outputs plain Markdown instead of JSON
    const markdown = res.text.trim();
    const sections = splitMarkdownIntoSections(markdown, ctx.sources);
    return {
      kind: "report",
      subtype,
      title: ctx.title,
      summary: markdown.replace(/[#*_`>]/g, "").slice(0, 260).trim(),
      markdown: markdown || `# ${ctx.title}\n\nNo content generated.`,
      sections,
      language: ctx.options.language || "en",
      generatedAt: now,
      provider: res.provider,
      model: res.model,
    };
  }
}

export async function generateFlashcards(ctx: StudioGenerationContext): Promise<FlashcardsContent> {
  const defaultCount = ctx.options.length === "short" ? 8 : ctx.options.length === "long" ? 20 : 12;
  const count = Math.min(50, Math.max(1, ctx.options.count ?? defaultCount));
  await ctx.updateProgress?.(20, "generating_flashcards");

  const systemInstruction = [
    PROMPT_INJECTION_GUARD,
    "You are an expert educator building high-retention spaced-repetition flashcards strictly grounded in the provided <untrusted_source> documents.",
    `Return ONLY valid JSON with a "cards" array containing exactly ${count} flashcards:`,
    `{
  "title": "deck title",
  "cards": [
    {
      "id": "card-1",
      "front": "clear question or prompt",
      "back": "accurate, concise answer",
      "tag": "short topic tag",
      "difficulty": "easy" | "medium" | "hard",
      "citation": { "sourceId": "exact id", "sourceTitle": "exact title", "quote": "supporting snippet" }
    }
  ]
}`,
  ].join("\n");

  const prompt = [
    `Generate ${count} flashcards covering the most important concepts, definitions, mechanisms, and facts.`,
    buildCustomizationLines(ctx.options),
    "",
    ctx.sourcesPrompt,
  ].join("\n");

  const res = await generateText({
    userId: ctx.userId,
    notebookId: ctx.notebookId,
    task: "flashcards",
    systemInstruction,
    prompt,
    jsonMode: true,
    temperature: 0.3,
  });

  await ctx.updateProgress?.(80, "normalizing_flashcards");

  const parsed = parseJsonResilient<Record<string, unknown> | unknown[]>(res.text);
  const rawCards = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).cards)
      ? ((parsed as Record<string, unknown>).cards as unknown[])
      : [];

  const title =
    !Array.isArray(parsed) && typeof parsed.title === "string" && parsed.title.trim()
      ? parsed.title.trim()
      : ctx.title;

  const cards: FlashcardItem[] = rawCards
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => {
      const diffRaw = String(item.difficulty ?? "medium").toLowerCase();
      const difficulty: "easy" | "medium" | "hard" =
        diffRaw === "easy" || diffRaw === "hard" ? diffRaw : "medium";
      const citation = normalizeCitation(item.citation, ctx.sources);
      return {
        id:
          typeof item.id === "string" && item.id.trim() ? item.id.trim() : `card-${idx + 1}`,
        front: String(item.front ?? item.question ?? "").trim(),
        back: String(item.back ?? item.answer ?? "").trim(),
        tag:
          typeof item.tag === "string" && item.tag.trim() ? item.tag.trim() : "General",
        difficulty,
        // Initial SM-2 spaced-repetition defaults
        ease: 2.5,
        intervalDays: 1,
        reps: 0,
        ...(citation ? { citation } : {}),
      };
    })
    .filter((c) => c.front.length > 0 && c.back.length > 0);

  if (cards.length === 0) {
    throw new Error("AI response did not contain any valid flashcards");
  }

  return {
    kind: "flashcards",
    title,
    cards,
    language: ctx.options.language || "en",
    generatedAt: new Date().toISOString(),
    provider: res.provider,
    model: res.model,
  };
}

export async function generateQuiz(ctx: StudioGenerationContext): Promise<QuizContent> {
  const defaultCount = ctx.options.length === "short" ? 5 : ctx.options.length === "long" ? 15 : 8;
  const count = Math.min(40, Math.max(1, ctx.options.count ?? defaultCount));
  const difficulty = ctx.options.difficulty ?? "medium";
  await ctx.updateProgress?.(20, "generating_quiz");

  const systemInstruction = [
    PROMPT_INJECTION_GUARD,
    "You are an expert assessment designer creating grounded multiple-choice questions strictly from the <untrusted_source> documents.",
    `Return ONLY valid JSON with a "questions" array containing exactly ${count} questions at "${difficulty}" difficulty:`,
    `{
  "title": "quiz title",
  "questions": [
    {
      "id": "q-1",
      "question": "clear question stem",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "hint": "helpful nudge without giving away the answer",
      "explanation": "clear explanation citing the source",
      "citation": { "sourceId": "exact id", "sourceTitle": "exact title", "quote": "supporting snippet" }
    }
  ]
}`,
    "Every question MUST have exactly 4 distinct options and correctIndex in 0..3.",
  ].join("\n");

  const prompt = [
    `Generate ${count} multiple-choice quiz questions at ${difficulty} difficulty.`,
    buildCustomizationLines(ctx.options),
    "",
    ctx.sourcesPrompt,
  ].join("\n");

  const res = await generateText({
    userId: ctx.userId,
    notebookId: ctx.notebookId,
    task: "quiz",
    systemInstruction,
    prompt,
    jsonMode: true,
    temperature: 0.3,
  });

  await ctx.updateProgress?.(80, "normalizing_quiz");

  const parsed = parseJsonResilient<Record<string, unknown> | unknown[]>(res.text);
  const rawQuestions = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).questions)
      ? ((parsed as Record<string, unknown>).questions as unknown[])
      : [];

  const title =
    !Array.isArray(parsed) && typeof parsed.title === "string" && parsed.title.trim()
      ? parsed.title.trim()
      : ctx.title;

  const questions: QuizQuestion[] = rawQuestions
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => {
      const optsRaw = Array.isArray(item.options)
        ? item.options.map((o) => String(o ?? "").trim()).filter(Boolean)
        : [];
      while (optsRaw.length < 4) {
        optsRaw.push(`None of the above (${optsRaw.length + 1})`);
      }
      const options: [string, string, string, string] = [
        optsRaw[0],
        optsRaw[1],
        optsRaw[2],
        optsRaw[3],
      ];
      const parsedIdx = Number(item.correctIndex);
      const correctIndex =
        Number.isFinite(parsedIdx) ? Math.min(3, Math.max(0, Math.round(parsedIdx))) : 0;
      const citation = normalizeCitation(item.citation, ctx.sources);

      return {
        id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `q-${idx + 1}`,
        question: String(item.question ?? "").trim(),
        options,
        correctIndex,
        hint: String(item.hint ?? "Review the key concepts in the selected sources.").trim(),
        explanation: String(
          item.explanation ?? "See the cited source passage for details."
        ).trim(),
        ...(citation ? { citation } : {}),
      };
    })
    .filter((q) => q.question.length > 0);

  if (questions.length === 0) {
    throw new Error("AI response did not contain any valid quiz questions");
  }

  return {
    kind: "quiz",
    title,
    difficulty,
    questions,
    language: ctx.options.language || "en",
    generatedAt: new Date().toISOString(),
    provider: res.provider,
    model: res.model,
  };
}

function normalizeMindMapNode(
  raw: unknown,
  pathPrefix: string,
  depth = 0
): MindMapNode | null {
  if (!raw || typeof raw !== "object" || depth > 6) return null;
  const obj = raw as Record<string, unknown>;
  const label = String(obj.label ?? obj.title ?? obj.name ?? "").trim();
  if (!label) return null;

  const rawChildren = Array.isArray(obj.children) ? obj.children : [];
  const children: MindMapNode[] = [];
  rawChildren.forEach((child, idx) => {
    const normalized = normalizeMindMapNode(child, `${pathPrefix}-${idx + 1}`, depth + 1);
    if (normalized) children.push(normalized);
  });

  return {
    id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : pathPrefix,
    label: label.slice(0, 120),
    summary: typeof obj.summary === "string" ? obj.summary.trim().slice(0, 320) : "",
    children,
  };
}

export async function generateMindMap(ctx: StudioGenerationContext): Promise<MindMapContent> {
  await ctx.updateProgress?.(20, "generating_mind_map");

  const depthHint =
    ctx.options.length === "short" ? "2 levels" : ctx.options.length === "long" ? "4 levels" : "3 levels";

  const systemInstruction = [
    PROMPT_INJECTION_GUARD,
    "You are an information architect creating a hierarchical mind map grounded strictly in the <untrusted_source> documents.",
    `Build a clear tree up to ${depthHint} deep with concise node labels and 1-sentence summaries.`,
    "Return ONLY valid JSON matching this schema:",
    `{
  "title": "mind map title",
  "root": {
    "id": "root",
    "label": "Central Topic",
    "summary": "Brief overview",
    "children": [
      {
        "id": "n-1",
        "label": "Subtopic",
        "summary": "Short summary",
        "children": []
      }
    ]
  }
}`,
  ].join("\n");

  const prompt = [
    "Create a hierarchical mind map capturing the structure, themes, and relationships in the selected sources.",
    buildCustomizationLines(ctx.options),
    "",
    ctx.sourcesPrompt,
  ].join("\n");

  const res = await generateText({
    userId: ctx.userId,
    notebookId: ctx.notebookId,
    task: "report",
    systemInstruction,
    prompt,
    jsonMode: true,
    temperature: 0.25,
  });

  await ctx.updateProgress?.(80, "normalizing_mind_map");

  const parsed = parseJsonResilient<Record<string, unknown>>(res.text);
  const candidateRoot = parsed.root ?? parsed.mindMap ?? parsed.tree ?? parsed;
  const root = normalizeMindMapNode(candidateRoot, "root", 0);

  if (!root) {
    throw new Error("AI response did not contain a valid mind map tree");
  }

  const title =
    typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : root.label || ctx.title;

  return {
    kind: "mind_map",
    title,
    root,
    language: ctx.options.language || "en",
    generatedAt: new Date().toISOString(),
    provider: res.provider,
    model: res.model,
  };
}

export async function generateCoreArtifact(
  type: CoreStudioType,
  ctx: StudioGenerationContext
): Promise<CoreArtifactContent> {
  switch (type) {
    case "report":
      return generateReport(ctx);
    case "flashcards":
      return generateFlashcards(ctx);
    case "quiz":
      return generateQuiz(ctx);
    case "mind_map":
      return generateMindMap(ctx);
  }
}
