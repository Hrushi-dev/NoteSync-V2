/**
 * Client-side canvas image cleanup utilities for whiteboard/slide photo capture.
 * Performs lightweight border auto-crop, contrast/glare reduction, brightness tuning,
 * and optional grayscale conversion without sending raw uncropped photos needlessly.
 */

export interface ImageCleanupOptions {
  autoCrop: boolean;
  glareBoost: boolean;
  grayscale: boolean;
  contrast: number; // 0.6 to 2.0 (1.0 = normal)
  brightness: number; // -60 to 60 (0 = normal)
  maxDimension?: number;
}

export const DEFAULT_CLEANUP_OPTIONS: ImageCleanupOptions = {
  autoCrop: false,
  glareBoost: true,
  grayscale: false,
  contrast: 1.15,
  brightness: 8,
  maxDimension: 2048,
};

export function loadImageElement(src: string | Blob): Promise<{ img: HTMLImageElement; revoke?: () => void }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let url = "";
    let revoke: (() => void) | undefined;

    if (typeof src === "string") {
      url = src;
    } else {
      url = URL.createObjectURL(src);
      revoke = () => URL.revokeObjectURL(url);
    }

    img.onload = () => resolve({ img, revoke });
    img.onerror = () => {
      revoke?.();
      reject(new Error("Failed to decode captured image"));
    };
    img.src = url;
  });
}

function detectCropBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number
): { sx: number; sy: number; sw: number; sh: number } {
  // Estimate background tone from border samples
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let samples = 0;
  const stepX = Math.max(1, Math.floor(width / 30));
  const stepY = Math.max(1, Math.floor(height / 30));

  for (let x = 0; x < width; x += stepX) {
    for (const y of [0, 1, height - 2, height - 1]) {
      const i = (y * width + x) * 4;
      sumR += data[i] ?? 0;
      sumG += data[i + 1] ?? 0;
      sumB += data[i + 2] ?? 0;
      samples += 1;
    }
  }
  for (let y = 0; y < height; y += stepY) {
    for (const x of [0, 1, width - 2, width - 1]) {
      const i = (y * width + x) * 4;
      sumR += data[i] ?? 0;
      sumG += data[i + 1] ?? 0;
      sumB += data[i + 2] ?? 0;
      samples += 1;
    }
  }

  const avgR = sumR / Math.max(1, samples);
  const avgG = sumG / Math.max(1, samples);
  const avgB = sumB / Math.max(1, samples);

  const isForeground = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4;
    const dr = Math.abs((data[i] ?? 0) - avgR);
    const dg = Math.abs((data[i + 1] ?? 0) - avgG);
    const db = Math.abs((data[i + 2] ?? 0) - avgB);
    return dr + dg + db > 55;
  };

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  const scanStep = Math.max(2, Math.floor(Math.min(width, height) / 140));

  for (let y = 0; y < height; y += scanStep) {
    for (let x = 0; x < width; x += scanStep) {
      if (isForeground(x, y)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Fallback to slight 3% trim if detection failed or spans almost full image
  if (maxX <= minX || maxY <= minY) {
    const padX = Math.floor(width * 0.03);
    const padY = Math.floor(height * 0.03);
    return { sx: padX, sy: padY, sw: width - padX * 2, sh: height - padY * 2 };
  }

  const padX = Math.floor(width * 0.025);
  const padY = Math.floor(height * 0.025);
  const sx = Math.max(0, minX - padX);
  const sy = Math.max(0, minY - padY);
  const ex = Math.min(width, maxX + padX);
  const ey = Math.min(height, maxY + padY);
  const sw = ex - sx;
  const sh = ey - sy;

  if (sw < width * 0.35 || sh < height * 0.35) {
    return { sx: 0, sy: 0, sw: width, sh: height };
  }
  return { sx, sy, sw, sh };
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

export async function processBoardImage(
  source: Blob | string,
  options: ImageCleanupOptions
): Promise<{ blob: Blob; dataUrl: string; width: number; height: number }> {
  const { img, revoke } = await loadImageElement(source);
  try {
    const maxDim = options.maxDimension ?? 2048;
    const natW = img.naturalWidth || img.width || 1280;
    const natH = img.naturalHeight || img.height || 720;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const drawW = Math.max(1, Math.round(natW * scale));
    const drawH = Math.max(1, Math.round(natH * scale));

    const stage = document.createElement("canvas");
    stage.width = drawW;
    stage.height = drawH;
    const ctx = stage.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.drawImage(img, 0, 0, drawW, drawH);

    let sx = 0;
    let sy = 0;
    let sw = drawW;
    let sh = drawH;

    if (options.autoCrop) {
      const sample = ctx.getImageData(0, 0, drawW, drawH);
      const crop = detectCropBounds(sample.data, drawW, drawH);
      sx = crop.sx;
      sy = crop.sy;
      sw = crop.sw;
      sh = crop.sh;
    }

    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    const octx = out.getContext("2d", { willReadFrequently: true });
    if (!octx) throw new Error("Output canvas context unavailable");
    octx.drawImage(stage, sx, sy, sw, sh, 0, 0, sw, sh);

    const imgData = octx.getImageData(0, 0, sw, sh);
    const px = imgData.data;

    // Gentle contrast factor + glare/highlight compression
    const contrast = options.contrast * (options.glareBoost ? 1.12 : 1);
    const brightness = options.brightness + (options.glareBoost ? -6 : 0);

    for (let i = 0; i < px.length; i += 4) {
      let r = px[i] ?? 0;
      let g = px[i + 1] ?? 0;
      let b = px[i + 2] ?? 0;

      // Apply glare highlight soft-rolloff on blown-out whiteboard reflections
      if (options.glareBoost) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum > 215) {
          const factor = 0.9;
          r = 215 + (r - 215) * factor;
          g = 215 + (g - 215) * factor;
          b = 215 + (b - 215) * factor;
        }
      }

      r = (r - 128) * contrast + 128 + brightness;
      g = (g - 128) * contrast + 128 + brightness;
      b = (b - 128) * contrast + 128 + brightness;

      if (options.grayscale) {
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        r = gray;
        g = gray;
        b = gray;
      }

      px[i] = clampByte(r);
      px[i + 1] = clampByte(g);
      px[i + 2] = clampByte(b);
    }

    octx.putImageData(imgData, 0, 0);

    const blob = await new Promise<Blob>((resolve, reject) => {
      out.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Failed to encode cleaned image"))),
        "image/jpeg",
        0.9
      );
    });
    const dataUrl = out.toDataURL("image/jpeg", 0.9);

    return { blob, dataUrl, width: sw, height: sh };
  } finally {
    revoke?.();
  }
}
