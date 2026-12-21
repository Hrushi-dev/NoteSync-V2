import pino from "pino";

/**
 * Privacy-first structured logger:
 * Strictly redacts API keys, OAuth tokens, passwords, cookies,
 * transcripts, prompts, OCR text, and audio/content payloads.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "*.apiKey",
      "*.encryptedApiKey",
      "*.refreshToken",
      "*.encryptedRefreshToken",
      "*.password",
      "*.passwordHash",
      "*.transcript",
      "*.transcriptText",
      "*.extractedText",
      "*.prompt",
      "*.content",
      "*.audio",
      "*.rawAudio",
    ],
    censor: "[REDACTED]",
  },
});
