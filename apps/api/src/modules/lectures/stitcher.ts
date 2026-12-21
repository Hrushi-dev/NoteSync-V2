import { countWords } from "../../lib/security.js";

export interface LectureChunkInput {
  sequence: number;
  startOffsetSec: number;
  durationSec: number;
  overlapSec?: number;
  transcriptText: string;
  language?: string | null;
}

export interface StitchedSegment {
  sequence: number;
  timestampSec: number;
  timestampLabel: string;
  speaker: string | null;
  text: string;
  language: string | null;
}

export interface OverlapMatch {
  fromSequence: number;
  toSequence: number;
  matchedWords: number;
}

export interface StitchedTranscript {
  text: string;
  plainText: string;
  segments: StitchedSegment[];
  languages: string[];
  wordCount: number;
  overlapMatches: OverlapMatch[];
}

export interface StitchOptions {
  /** Maximum trailing/leading word window to inspect for boundary overlap. */
  maxOverlapWords?: number;
  /** Minimum exact word match length required to deduplicate a boundary overlap. */
  minOverlapWords?: number;
}

interface ParsedEntry {
  sequence: number;
  timestampSec: number;
  speaker: string | null;
  tokens: string[];
  normalized: string[];
  language: string | null;
}

const LINE_PREFIX_RE = /^(?:\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*)?(?:([A-Za-z][A-Za-z0-9 _-]{0,24}):\s+)?([\s\S]*)$/;
const SPEAKER_WHITELIST_RE = /^(lecturer|professor|prof|teacher|instructor|speaker\s*\d+|student(?:\s*\d+)?|host\s*\d*|audience)$/i;
const TIMESTAMP_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Formats seconds as `[MM:SS]`, or `[HH:MM:SS]` when `forceHours` is true or `totalSeconds >= 3600`.
 */
export function formatTimestamp(totalSeconds: number, forceHours = false): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (forceHours || hours > 0) {
    return `[${pad(hours)}:${pad(minutes)}:${pad(seconds)}]`;
  }
  return `[${pad(minutes)}:${pad(seconds)}]`;
}

/**
 * Parses `MM:SS`, `HH:MM:SS`, `[MM:SS]`, or `[HH:MM:SS]` into seconds.
 */
export function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(/^\[|\]$/g, "");
  const m = TIMESTAMP_RE.exec(cleaned);
  if (!m) return null;
  if (m[3] !== undefined) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    const sec = Number(m[3]);
    if (min > 59 || sec > 59) return null;
    return h * 3600 + min * 60 + sec;
  }
  const min = Number(m[1]);
  const sec = Number(m[2]);
  if (sec > 59) return null;
  return min * 60 + sec;
}

/**
 * Unicode-safe word normalization preserving letters, digits, and combining marks
 * (essential for Devanagari, Tamil, Telugu, Bengali, Gujarati, Kannada, Malayalam, Punjabi, Marathi).
 */
export function normalizeWordToken(raw: string): string {
  return raw
    .normalize("NFC")
    .toLocaleLowerCase()
    .replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, "");
}

function tokenizeLine(text: string): { tokens: string[]; normalized: string[] } {
  const tokens = text
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  const normalized = tokens.map(normalizeWordToken);
  return { tokens, normalized };
}

/**
 * Normalizes a recognized speaker label to clean display form (e.g. `Lecturer`, `Student`).
 */
function normalizeSpeakerLabel(candidate: string | undefined): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (!SPEAKER_WHITELIST_RE.test(trimmed)) return null;
  if (/^(lecturer|professor|prof|teacher|instructor)$/i.test(trimmed)) {
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
  }
  if (/^student/i.test(trimmed)) {
    const suffix = trimmed.replace(/^student\s*/i, "");
    return suffix ? `Student ${suffix}` : "Student";
  }
  if (/^speaker/i.test(trimmed)) {
    const suffix = trimmed.replace(/^speaker\s*/i, "");
    return suffix ? `Speaker ${suffix}` : "Speaker";
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

/**
 * Finds the longest overlap between the suffix of `prevNorm` and the prefix of `nextNorm`.
 * Prefers exact normalized n-gram matches (`>= minOverlapWords`), with a gentle fuzzy fallback
 * for longer ASR boundary spans (`k >= 6` with >= 80% positional match and matching anchors)
 * to tolerate minor punctuation/spelling drift at chunk seams.
 */
export function findWordOverlap(
  prevNorm: string[],
  nextNorm: string[],
  maxOverlapWords = 45,
  minOverlapWords = 2
): number {
  const cleanPrev = prevNorm.filter((w) => w.length > 0);
  const cleanNext = nextNorm.filter((w) => w.length > 0);
  const maxK = Math.min(maxOverlapWords, cleanPrev.length, cleanNext.length);
  if (maxK < minOverlapWords) return 0;

  // Pass 1: exact normalized n-gram overlap (longest first)
  for (let k = maxK; k >= minOverlapWords; k--) {
    let exact = true;
    const prevStart = cleanPrev.length - k;
    for (let i = 0; i < k; i++) {
      if (cleanPrev[prevStart + i] !== cleanNext[i]) {
        exact = false;
        break;
      }
    }
    if (exact) return k;
  }

  // Pass 2: near-exact overlap for longer boundaries (>= 6 words, >= 80% agreement, matching start/end anchors)
  const fuzzyMin = Math.max(6, minOverlapWords);
  for (let k = maxK; k >= fuzzyMin; k--) {
    const prevStart = cleanPrev.length - k;
    if (cleanPrev[prevStart] !== cleanNext[0] || cleanPrev[prevStart + k - 1] !== cleanNext[k - 1]) {
      continue;
    }
    let matches = 0;
    for (let i = 0; i < k; i++) {
      if (cleanPrev[prevStart + i] === cleanNext[i]) matches++;
    }
    if (matches / k >= 0.8) return k;
  }

  return 0;
}

function parseChunkEntries(chunk: LectureChunkInput): ParsedEntry[] {
  const rawLines = chunk.transcriptText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const entries: ParsedEntry[] = [];
  for (const line of rawLines) {
    const match = LINE_PREFIX_RE.exec(line);
    if (!match) continue;
    const rawTs = match[1];
    const maybeSpeaker = normalizeSpeakerLabel(match[2]);
    // If prefix matched `Word:` but isn't a speaker label, keep it inside the text body
    const body = maybeSpeaker ? (match[3] ?? "") : match[2] ? `${match[2]}: ${match[3] ?? ""}` : (match[3] ?? "");
    const { tokens, normalized } = tokenizeLine(body);
    if (tokens.length === 0) continue;

    let timestampSec = chunk.startOffsetSec;
    if (rawTs) {
      const parsedTs = parseTimestampToSeconds(rawTs);
      if (parsedTs !== null) {
        // Convert chunk-relative timestamps to absolute lecture offsets when clearly relative
        if (chunk.startOffsetSec > 0 && parsedTs < chunk.startOffsetSec && parsedTs <= chunk.durationSec + 10) {
          timestampSec = chunk.startOffsetSec + parsedTs;
        } else {
          timestampSec = parsedTs;
        }
      }
    }

    entries.push({
      sequence: chunk.sequence,
      timestampSec,
      speaker: maybeSpeaker,
      tokens,
      normalized,
      language: chunk.language ?? null,
    });
  }

  return entries;
}

/**
 * Drops `wordsToDrop` non-empty normalized tokens from the start of a chunk's entries.
 */
function dropLeadingWords(entries: ParsedEntry[], wordsToDrop: number): ParsedEntry[] {
  if (wordsToDrop <= 0) return entries;
  let remaining = wordsToDrop;
  const result: ParsedEntry[] = [];

  for (const entry of entries) {
    if (remaining <= 0) {
      result.push(entry);
      continue;
    }
    let cutIndex = 0;
    while (cutIndex < entry.tokens.length && remaining > 0) {
      if (entry.normalized[cutIndex] && entry.normalized[cutIndex].length > 0) {
        remaining--;
      }
      cutIndex++;
    }
    if (cutIndex < entry.tokens.length) {
      result.push({
        ...entry,
        tokens: entry.tokens.slice(cutIndex),
        normalized: entry.normalized.slice(cutIndex),
      });
    }
  }

  return result;
}

/**
 * Stitches ordered lecture chunks into one deduplicated, timestamped transcript.
 *
 * Pure function with zero DB/network side effects:
 * - Sorts chunks by `sequence`.
 * - Deduplicates trailing/leading n-gram word overlaps across chunk boundaries
 *   (case-, punctuation-, and Unicode-normalized for English + Indian languages + code-switching).
 * - Preserves `[MM:SS]` / `[HH:MM:SS]` timestamps and optional speaker labels (`Lecturer:` / `Student:`).
 */
export function stitchLectureChunks(chunks: LectureChunkInput[], options: StitchOptions = {}): StitchedTranscript {
  const maxOverlapWords = options.maxOverlapWords ?? 45;
  const minOverlapWords = options.minOverlapWords ?? 2;

  const sorted = [...chunks]
    .filter((c) => typeof c.transcriptText === "string" && c.transcriptText.trim().length > 0)
    .sort((a, b) => a.sequence - b.sequence);

  if (sorted.length === 0) {
    return {
      text: "",
      plainText: "",
      segments: [],
      languages: [],
      wordCount: 0,
      overlapMatches: [],
    };
  }

  const emitted: ParsedEntry[] = [];
  const emittedNormTail: string[] = [];
  const overlapMatches: OverlapMatch[] = [];
  const languagesSet = new Set<string>();

  let lastSequence = -1;

  for (const chunk of sorted) {
    if (chunk.language) {
      for (const lang of chunk.language.split(/[,/]+/)) {
        const cleaned = lang.trim();
        if (cleaned) languagesSet.add(cleaned);
      }
    }

    let incoming = parseChunkEntries(chunk);
    if (incoming.length === 0) continue;

    if (emitted.length > 0) {
      const incomingNormHead: string[] = [];
      for (const entry of incoming) {
        for (const w of entry.normalized) {
          if (w.length > 0) {
            incomingNormHead.push(w);
            if (incomingNormHead.length >= maxOverlapWords) break;
          }
        }
        if (incomingNormHead.length >= maxOverlapWords) break;
      }

      const matchedWords = findWordOverlap(emittedNormTail, incomingNormHead, maxOverlapWords, minOverlapWords);
      if (matchedWords > 0) {
        overlapMatches.push({
          fromSequence: lastSequence,
          toSequence: chunk.sequence,
          matchedWords,
        });
        incoming = dropLeadingWords(incoming, matchedWords);
      }
    }

    for (const entry of incoming) {
      emitted.push(entry);
      for (const w of entry.normalized) {
        if (w.length > 0) {
          emittedNormTail.push(w);
          if (emittedNormTail.length > maxOverlapWords) {
            emittedNormTail.shift();
          }
        }
      }
    }

    lastSequence = chunk.sequence;
  }

  const maxTimestamp = emitted.reduce((max, e) => Math.max(max, e.timestampSec), 0);
  const forceHours = maxTimestamp >= 3600;

  const segments: StitchedSegment[] = emitted.map((entry) => ({
    sequence: entry.sequence,
    timestampSec: entry.timestampSec,
    timestampLabel: formatTimestamp(entry.timestampSec, forceHours),
    speaker: entry.speaker,
    text: entry.tokens.join(" "),
    language: entry.language,
  }));

  const text = segments
    .map((s) => (s.speaker ? `${s.timestampLabel} ${s.speaker}: ${s.text}` : `${s.timestampLabel} ${s.text}`))
    .join("\n");

  const plainText = segments.map((s) => s.text).join(" ");

  return {
    text,
    plainText,
    segments,
    languages: Array.from(languagesSet),
    wordCount: countWords(plainText),
    overlapMatches,
  };
}
