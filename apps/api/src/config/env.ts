import { config as loadDotenv } from "dotenv";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load repo root .env first, then apps/api/.env if present
loadDotenv({ path: path.resolve(__dirname, "../../../../.env") });
loadDotenv();

const isProd = process.env.NODE_ENV === "production";

function resolveSecret(name: string, bytes = 32): string {
  const val = process.env[name]?.trim();
  if (val && !val.startsWith("change_me_")) return val;
  if (isProd) {
    throw new Error(`Missing required production secret: ${name}`);
  }
  // Deterministic per-process ephemeral key for dev so nothing breaks if .env is blank
  return crypto.createHash("sha256").update(`notesync-dev-${name}-${process.cwd()}`).digest("hex").slice(0, bytes * 2);
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  isProd,
  PORT: Number(process.env.PORT ?? 4000),
  HOST: process.env.HOST ?? "0.0.0.0",
  APP_ORIGIN: process.env.APP_ORIGIN ?? "http://localhost:5173",
  DATABASE_URL: process.env.DATABASE_URL ?? "file:./data/notesync.db",
  STORAGE_DIR: path.resolve(process.env.STORAGE_DIR ?? "./data/storage"),
  ENCRYPTION_KEY: resolveSecret("ENCRYPTION_KEY", 32),
  SESSION_SECRET: resolveSecret("SESSION_SECRET", 32),

  GEMINI_API_KEY: process.env.GEMINI_API_KEY?.trim() || "",
  CHAT_MODEL: process.env.CHAT_MODEL?.trim() || "gemini-4-hydrogen",
  EMBED_MODEL: process.env.EMBED_MODEL?.trim() || "gemini-embedding-2",
  TRANSCRIBE_MODEL: process.env.TRANSCRIBE_MODEL?.trim() || "gemini-transcribe-1",
  TTS_MODEL: process.env.TTS_MODEL?.trim() || "gemini-3.8-flash-tts",
  IMAGE_MODEL: process.env.IMAGE_MODEL?.trim() || "gemini-nano-banana-3",
  VIDEO_MODEL: process.env.VIDEO_MODEL?.trim() || "gemini-omni-1.2-flash",
  DEEP_RESEARCH_AGENT: process.env.DEEP_RESEARCH_AGENT?.trim() || "deep-research-preview-04-2026",

  LOCAL_OLLAMA_URL: (process.env.LOCAL_OLLAMA_URL?.trim() || "http://localhost:11434").replace(/\/+$/, ""),
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY?.trim() || "",
  OPENROUTER_BASE_URL: (process.env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(/\/+$/, ""),

  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID?.trim() || "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET?.trim() || "",
  GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI?.trim() || "http://localhost:4000/api/v1/auth/google/callback",
  GOOGLE_DRIVE_REDIRECT_URI:
    process.env.GOOGLE_DRIVE_REDIRECT_URI?.trim() || "http://localhost:4000/api/v1/auth/drive/callback",
  ENABLE_DRIVE_IMPORT: process.env.ENABLE_DRIVE_IMPORT === "true",

  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID?.trim() || "",
  FIREBASE_DATABASE_ID: process.env.FIREBASE_DATABASE_ID?.trim() || "",
  FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() || "",

  MAX_SOURCES_PER_NOTEBOOK: Number(process.env.MAX_SOURCES_PER_NOTEBOOK ?? 50),
  MAX_WORDS_PER_SOURCE: Number(process.env.MAX_WORDS_PER_SOURCE ?? 500_000),
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB ?? 250),
  CHUNK_TARGET_TOKENS: Number(process.env.CHUNK_TARGET_TOKENS ?? 750),
  CHUNK_OVERLAP_TOKENS: Number(process.env.CHUNK_OVERLAP_TOKENS ?? 100),

  DEFAULT_RETENTION_MODE: (process.env.DEFAULT_RETENTION_MODE === "days" ? "days" : "zero") as "zero" | "days",
  DEFAULT_RETENTION_DAYS: Number(process.env.DEFAULT_RETENTION_DAYS ?? 7),
  TEMP_AUDIO_TTL_HOURS: Number(process.env.TEMP_AUDIO_TTL_HOURS ?? 24),
};
