import JSZip from "jszip";
import mammoth from "mammoth";
import { env } from "../../config/env.js";
import { assertSafePublicUrl, sanitizeText } from "../../lib/security.js";

export interface ExtractedDocument {
  text: string;
  pageCount?: number;
  pages?: Array<{ pageNumber: number; text: string }>;
  title?: string;
}

export interface TextChunk {
  chunkIndex: number;
  content: string;
  tokenCount: number;
  pageNumber: number | null;
  startSec: number | null;
  endSec: number | null;
  heading: string | null;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function detectSourceType(filename: string, mimeType = ""): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf") || mimeType === "application/pdf") return "pdf";
  if (lower.endsWith(".docx") || mimeType.includes("wordprocessingml")) return "docx";
  if (lower.endsWith(".pptx") || mimeType.includes("presentationml")) return "pptx";
  if (lower.endsWith(".epub") || mimeType === "application/epub+zip") return "epub";
  if (lower.endsWith(".csv") || mimeType === "text/csv") return "csv";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "md";
  if (lower.endsWith(".txt") || mimeType.startsWith("text/")) return "txt";
  if (mimeType.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/.test(lower)) return "image";
  if (mimeType.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|webm|flac)$/.test(lower)) return "audio";
  if (mimeType.startsWith("video/") || /\.(mp4|mov|mkv|avi)$/.test(lower)) return "video";
  return "txt";
}

export async function extractFromBuffer(type: string, buffer: Buffer, filename: string): Promise<ExtractedDocument> {
  if (type === "txt" || type === "md" || type === "csv") {
    return { text: sanitizeText(buffer.toString("utf8")), pageCount: 1 };
  }

  if (type === "pdf") {
    const pdfParseMod = await import("pdf-parse");
    const pdfParse = pdfParseMod.default ?? pdfParseMod;
    const pages: Array<{ pageNumber: number; text: string }> = [];
    const data = await pdfParse(buffer, {
      pagerender: async (pageData: { getTextContent: () => Promise<{ items: Array<{ str?: string }> }> }) => {
        const tc = await pageData.getTextContent();
        const pageText = tc.items.map((i) => i.str ?? "").join(" ").trim();
        pages.push({ pageNumber: pages.length + 1, text: pageText });
        return pageText;
      },
    });
    const text = sanitizeText(data.text || pages.map((p) => p.text).join("\n\n"));
    if (!text) {
      return {
        text: `[Scanned PDF detected: "${filename}". OCR fallback with Gemini Vision runs automatically once an AI provider key is configured.]`,
        pageCount: data.numpages || 1,
      };
    }
    return { text, pageCount: data.numpages || pages.length || 1, pages };
  }

  if (type === "docx") {
    const result = await mammoth.extractRawText({ buffer });
    return { text: sanitizeText(result.value), pageCount: 1 };
  }

  if (type === "pptx") {
    const zip = await JSZip.loadAsync(buffer);
    const slideNames = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        return na - nb;
      });
    const pages: Array<{ pageNumber: number; text: string }> = [];
    for (let i = 0; i < slideNames.length; i++) {
      const xml = await zip.files[slideNames[i]].async("text");
      const slideText = sanitizeText(xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
      if (slideText) pages.push({ pageNumber: i + 1, text: slideText });
    }
    return {
      text: pages.map((p) => `## Slide ${p.pageNumber}\n${p.text}`).join("\n\n"),
      pageCount: pages.length || 1,
      pages,
    };
  }

  if (type === "epub") {
    const zip = await JSZip.loadAsync(buffer);
    const htmlNames = Object.keys(zip.files)
      .filter((n) => /\.(xhtml|html|htm)$/i.test(n))
      .sort();
    const parts: string[] = [];
    for (const name of htmlNames) {
      const html = await zip.files[name].async("text");
      const cleaned = stripHtml(html);
      if (cleaned.length > 30) parts.push(cleaned);
    }
    return { text: sanitizeText(parts.join("\n\n")), pageCount: Math.max(1, parts.length) };
  }

  if (type === "image" || type === "board_photo") {
    return {
      text: `[Image "${filename}" uploaded. Vision OCR / diagram analysis will run automatically once a multimodal provider key is configured.]`,
      pageCount: 1,
    };
  }

  if (type === "audio" || type === "video") {
    return {
      text: `[Media file "${filename}" uploaded. Transcription with Gemini Transcribe 1 will run automatically once a Gemini API key is configured.]`,
      pageCount: 1,
    };
  }

  return { text: sanitizeText(buffer.toString("utf8")), pageCount: 1 };
}

export async function extractFromUrl(rawUrl: string): Promise<ExtractedDocument> {
  const safeUrl = await assertSafePublicUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(safeUrl.toString(), {
      signal: controller.signal,
      headers: { "User-Agent": "NoteSyncV2-ResearchBot/1.0" },
    });
    if (!res.ok) throw new Error(`Failed to fetch URL (HTTP ${res.status})`);
    const contentType = res.headers.get("content-type") ?? "";
    const raw = await res.text();
    if (contentType.includes("text/plain") || contentType.includes("markdown")) {
      return { text: sanitizeText(raw.slice(0, 1_500_000)), title: safeUrl.hostname };
    }
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripHtml(titleMatch[1]).slice(0, 160) : safeUrl.hostname;
    const text = stripHtml(raw).slice(0, 1_500_000);
    if (!text) throw new Error("No readable text found at URL");
    return { text, title };
  } finally {
    clearTimeout(timer);
  }
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes("youtu.be")) return u.pathname.replace("/", "").slice(0, 20) || null;
    if (u.hostname.includes("youtube.com")) {
      if (u.pathname.startsWith("/shorts/")) return u.pathname.split("/")[2]?.slice(0, 20) || null;
      return u.searchParams.get("v");
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Splits text into overlapping chunks targeting ~500–1000 tokens (configurable via .env).
 */
export function chunkDocument(
  doc: ExtractedDocument,
  targetTokens = env.CHUNK_TARGET_TOKENS,
  overlapTokens = env.CHUNK_OVERLAP_TOKENS
): TextChunk[] {
  const targetChars = Math.max(400, targetTokens * 4);
  const overlapChars = Math.max(0, Math.min(targetChars / 2, overlapTokens * 4));
  const chunks: TextChunk[] = [];

  const pushChunksFromText = (text: string, pageNumber: number | null) => {
    const cleaned = sanitizeText(text);
    if (!cleaned) return;
    let start = 0;
    while (start < cleaned.length) {
      let end = Math.min(cleaned.length, start + targetChars);
      if (end < cleaned.length) {
        const lastBreak = cleaned.lastIndexOf("\n", end);
        const lastSpace = cleaned.lastIndexOf(" ", end);
        const cut = lastBreak > start + targetChars * 0.6 ? lastBreak : lastSpace > start + targetChars * 0.6 ? lastSpace : end;
        end = cut;
      }
      const slice = cleaned.slice(start, end).trim();
      if (slice) {
        chunks.push({
          chunkIndex: chunks.length,
          content: slice,
          tokenCount: estimateTokens(slice),
          pageNumber,
          startSec: null,
          endSec: null,
          heading: null,
        });
      }
      if (end >= cleaned.length) break;
      start = Math.max(start + 1, end - overlapChars);
    }
  };

  if (doc.pages && doc.pages.length > 0) {
    for (const page of doc.pages) {
      pushChunksFromText(page.text, page.pageNumber);
    }
  } else {
    pushChunksFromText(doc.text, 1);
  }

  return chunks;
}
