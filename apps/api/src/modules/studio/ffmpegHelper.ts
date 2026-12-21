import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface FfmpegDetectionResult {
  available: boolean;
  path: string | null;
  version: string | null;
  error?: string;
}

export interface FfmpegResult {
  ok: boolean;
  available: boolean;
  outputPath: string;
  durationSec?: number;
  bytesWritten?: number;
  error?: string;
}

export interface SlideFrameInput {
  path: string;
  durationSec: number;
}

export interface NarratedSlidesVideoOptions {
  slides: SlideFrameInput[];
  audioPath?: string;
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  ffmpegPath?: string;
  timeoutMs?: number;
}

export interface StitchClipsOptions {
  clipPaths: string[];
  audioPath?: string;
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  ffmpegPath?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;
let cachedDetection: FfmpegDetectionResult | null = null;

function assertSafePath(filePath: string, label: string): string {
  if (!filePath || typeof filePath !== "string") {
    throw new Error(`Invalid ${label}: path must be a non-empty string`);
  }
  if (/[\u0000\r\n]/.test(filePath)) {
    throw new Error(`Invalid ${label}: path contains forbidden control characters`);
  }
  return path.resolve(filePath);
}

/**
 * Escapes a filesystem path for ffmpeg's concat demuxer format.
 * Single quotes inside paths are escaped as '\'' per ffmpeg docs.
 */
export function formatConcatEntry(filePath: string, durationSec?: number): string {
  const normalized = assertSafePath(filePath, "media path").replace(/\\/g, "/");
  const escaped = normalized.replace(/'/g, "'\\''");
  const lines = [`file '${escaped}'`];
  if (typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0) {
    lines.push(`duration ${durationSec.toFixed(3)}`);
  }
  return lines.join("\n");
}

/**
 * Detects whether ffmpeg is available on PATH (or at an explicit path).
 * Uses execFile directly with no shell invocation.
 */
export async function detectFfmpeg(options?: {
  ffmpegPath?: string;
  forceRefresh?: boolean;
}): Promise<FfmpegDetectionResult> {
  const bin = options?.ffmpegPath?.trim() || "ffmpeg";
  const isDefault = bin === "ffmpeg";
  if (isDefault && cachedDetection && !options?.forceRefresh) {
    return cachedDetection;
  }

  try {
    const { stdout, stderr } = await execFileAsync(bin, ["-version"], {
      timeout: 5_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    const firstLine = (stdout || stderr || "").split(/\r?\n/)[0]?.trim() || "";
    const versionMatch = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
    const result: FfmpegDetectionResult = {
      available: true,
      path: bin,
      version: versionMatch?.[1] ?? (firstLine || "unknown"),
    };
    if (isDefault) cachedDetection = result;
    return result;
  } catch (err) {
    const result: FfmpegDetectionResult = {
      available: false,
      path: null,
      version: null,
      error: (err as Error)?.message || "ffmpeg executable not found",
    };
    if (isDefault) cachedDetection = result;
    return result;
  }
}

export async function createTempWorkDir(prefix = "notesync-media-"): Promise<string> {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "") || "notesync-media-";
  return fs.mkdtemp(path.join(os.tmpdir(), safePrefix));
}

export async function cleanupTempWorkDir(dirPath: string): Promise<void> {
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of ephemeral temp artifacts
  }
}

/**
 * Builds the pure execFile argument vector for Mode A (narrated slides -> MP4).
 * Never constructs a shell command string.
 */
export function buildNarratedSlidesArgs(params: {
  concatFilePath: string;
  audioPath?: string;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
}): string[] {
  const w = Math.max(320, Math.round(params.width / 2) * 2);
  const h = Math.max(240, Math.round(params.height / 2) * 2);
  const fps = Math.max(1, Math.min(60, Math.round(params.fps)));
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=#0f172a,format=yuv420p`;

  const args: string[] = [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    assertSafePath(params.concatFilePath, "concatFilePath"),
  ];

  if (params.audioPath) {
    args.push("-i", assertSafePath(params.audioPath, "audioPath"));
  }

  args.push(
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-r",
    String(fps),
    "-pix_fmt",
    "yuv420p"
  );

  if (params.audioPath) {
    args.push("-c:a", "aac", "-b:a", "128k", "-shortest");
  }

  args.push("-movflags", "+faststart", assertSafePath(params.outputPath, "outputPath"));
  return args;
}

/**
 * Builds the pure execFile argument vector for Mode B (scene clips + audio -> MP4).
 * Never constructs a shell command string.
 */
export function buildStitchClipsArgs(params: {
  concatFilePath: string;
  audioPath?: string;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
}): string[] {
  const w = Math.max(320, Math.round(params.width / 2) * 2);
  const h = Math.max(240, Math.round(params.height / 2) * 2);
  const fps = Math.max(1, Math.min(60, Math.round(params.fps)));
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=#0f172a,format=yuv420p`;

  const args: string[] = [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    assertSafePath(params.concatFilePath, "concatFilePath"),
  ];

  if (params.audioPath) {
    args.push("-i", assertSafePath(params.audioPath, "audioPath"));
    args.push("-map", "0:v:0", "-map", "1:a:0");
  }

  args.push(
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-r",
    String(fps),
    "-pix_fmt",
    "yuv420p"
  );

  if (params.audioPath) {
    args.push("-c:a", "aac", "-b:a", "128k", "-shortest");
  } else {
    args.push("-c:a", "aac", "-b:a", "128k");
  }

  args.push("-movflags", "+faststart", assertSafePath(params.outputPath, "outputPath"));
  return args;
}

/**
 * Mode A: Assembles ordered slide images (with per-slide durations) and optional
 * narration audio into a fast-start H.264/AAC MP4 using ffmpeg via execFile.
 */
export async function assembleNarratedSlidesVideo(
  options: NarratedSlidesVideoOptions
): Promise<FfmpegResult> {
  const outputPath = assertSafePath(options.outputPath, "outputPath");
  if (!options.slides || options.slides.length === 0) {
    return {
      ok: false,
      available: true,
      outputPath,
      error: "At least one slide frame is required to assemble video",
    };
  }

  const detection = await detectFfmpeg({ ffmpegPath: options.ffmpegPath });
  if (!detection.available || !detection.path) {
    return {
      ok: false,
      available: false,
      outputPath,
      error: "ffmpeg is not installed on this host; returning structured slide deck and script instead.",
    };
  }

  const tempDir = await createTempWorkDir("notesync-slides-");
  try {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });

    const validatedSlides: SlideFrameInput[] = [];
    for (const slide of options.slides) {
      const safePath = assertSafePath(slide.path, "slide image path");
      await fs.access(safePath);
      validatedSlides.push({
        path: safePath,
        durationSec: Math.max(1, Number.isFinite(slide.durationSec) ? slide.durationSec : 5),
      });
    }

    const totalDuration = validatedSlides.reduce((acc, s) => acc + s.durationSec, 0);
    const lines = validatedSlides.map((s) => formatConcatEntry(s.path, s.durationSec));
    // ffmpeg concat demuxer requires repeating the final file line so its duration is honored
    const lastSlide = validatedSlides[validatedSlides.length - 1];
    lines.push(formatConcatEntry(lastSlide.path));

    const concatFilePath = path.join(tempDir, "slides.ffconcat");
    await fs.writeFile(concatFilePath, lines.join("\n") + "\n", "utf8");

    let safeAudioPath: string | undefined;
    if (options.audioPath) {
      safeAudioPath = assertSafePath(options.audioPath, "audioPath");
      await fs.access(safeAudioPath);
    }

    const args = buildNarratedSlidesArgs({
      concatFilePath,
      audioPath: safeAudioPath,
      outputPath,
      width: options.width ?? 1280,
      height: options.height ?? 720,
      fps: options.fps ?? 24,
    });

    await execFileAsync(detection.path, args, {
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });

    const stat = await fs.stat(outputPath);
    return {
      ok: true,
      available: true,
      outputPath,
      durationSec: Number(totalDuration.toFixed(2)),
      bytesWritten: stat.size,
    };
  } catch (err) {
    return {
      ok: false,
      available: true,
      outputPath,
      error: (err as Error)?.message || "ffmpeg narrated slides assembly failed",
    };
  } finally {
    await cleanupTempWorkDir(tempDir);
  }
}

/**
 * Mode B: Stitches generated video scene clips and optional TTS narration audio
 * into a single fast-start H.264/AAC MP4 using ffmpeg via execFile.
 */
export async function stitchClipsWithAudio(
  options: StitchClipsOptions
): Promise<FfmpegResult> {
  const outputPath = assertSafePath(options.outputPath, "outputPath");
  if (!options.clipPaths || options.clipPaths.length === 0) {
    return {
      ok: false,
      available: true,
      outputPath,
      error: "At least one video clip is required to stitch",
    };
  }

  const detection = await detectFfmpeg({ ffmpegPath: options.ffmpegPath });
  if (!detection.available || !detection.path) {
    return {
      ok: false,
      available: false,
      outputPath,
      error: "ffmpeg is not installed on this host; returning storyboard and clip metadata instead.",
    };
  }

  const tempDir = await createTempWorkDir("notesync-stitch-");
  try {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });

    const lines: string[] = [];
    for (const clipPath of options.clipPaths) {
      const safeClip = assertSafePath(clipPath, "video clip path");
      await fs.access(safeClip);
      lines.push(formatConcatEntry(safeClip));
    }

    const concatFilePath = path.join(tempDir, "clips.ffconcat");
    await fs.writeFile(concatFilePath, lines.join("\n") + "\n", "utf8");

    let safeAudioPath: string | undefined;
    if (options.audioPath) {
      safeAudioPath = assertSafePath(options.audioPath, "audioPath");
      await fs.access(safeAudioPath);
    }

    const args = buildStitchClipsArgs({
      concatFilePath,
      audioPath: safeAudioPath,
      outputPath,
      width: options.width ?? 1280,
      height: options.height ?? 720,
      fps: options.fps ?? 24,
    });

    await execFileAsync(detection.path, args, {
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });

    const stat = await fs.stat(outputPath);
    return {
      ok: true,
      available: true,
      outputPath,
      bytesWritten: stat.size,
    };
  } catch (err) {
    return {
      ok: false,
      available: true,
      outputPath,
      error: (err as Error)?.message || "ffmpeg clip stitching failed",
    };
  } finally {
    await cleanupTempWorkDir(tempDir);
  }
}
