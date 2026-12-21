import crypto from "node:crypto";
import { env } from "../../config/env.js";
import { decryptString } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";

/** Narrowest possible Drive scope — access ONLY to files/folders created by NoteSync. */
export const DRIVE_OAUTH_SCOPE = "https://www.googleapis.com/auth/drive.file" as const;
export const DRIVE_ROOT_FOLDER_NAME = "Lecture Notes" as const;

export interface DriveFolderRef {
  id: string;
  name: string;
  url: string;
}

export interface DriveUploadParams {
  parentId: string;
  fileName: string;
  mimeType: string;
  data: Buffer;
  existingResumableUri?: string | null;
  onProgress?: (bytesUploaded: number, totalBytes: number, resumableUri?: string) => Promise<void>;
}

export interface DriveUploadResult {
  fileId: string;
  url: string;
  bytesUploaded: number;
}

export interface DriveAdapter {
  readonly isMock: boolean;
  ensureFolder(name: string, parentId?: string): Promise<DriveFolderRef>;
  listChildFolderNames(parentId: string): Promise<string[]>;
  createUniqueSubfolder(parentId: string, desiredName: string): Promise<DriveFolderRef>;
  uploadFileResumable(params: DriveUploadParams): Promise<DriveUploadResult>;
  revokeToken(refreshToken: string): Promise<boolean>;
}

/**
 * Sanitizes characters rejected by Google Drive / Windows / macOS / Linux filesystems.
 */
export function sanitizeDriveName(raw: string, fallback = "Untitled"): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-{2,}/g, "-")
    .trim()
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 120);
  return cleaned || fallback;
}

/**
 * Formats a lecture/notebook folder name using local timezone:
 * "{Sanitized Title} - {YYYY-MM-DD} {HH-mm}"
 */
export function formatDriveFolderName(title: string, date: Date, timezone?: string | null): string {
  const safeTitle = sanitizeDriveName(title, "Lecture");
  const tz = timezone?.trim() || "UTC";

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
  }

  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const rawHour = get("hour");
  const hour = rawHour === "24" ? "00" : rawHour;
  const minute = get("minute");

  return `${safeTitle} - ${year}-${month}-${day} ${hour}-${minute}`;
}

/**
 * Adds a numeric suffix ` (2)`, ` (3)`, ... if desiredName already exists (case-insensitive).
 */
export function resolveUniqueFolderName(desiredName: string, existingNames: string[]): string {
  const lower = new Set(existingNames.map((n) => n.toLowerCase()));
  if (!lower.has(desiredName.toLowerCase())) return desiredName;
  let counter = 2;
  while (lower.has(`${desiredName} (${counter})`.toLowerCase())) {
    counter++;
  }
  return `${desiredName} (${counter})`;
}

// ── OAuth helpers (HMAC-signed CSRF state + narrow drive.file scope) ────────

export function isGoogleDriveOAuthConfigured(): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function signOAuthState(userId: string): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, t: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", env.SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOAuthState(state: string, maxAgeMs = 10 * 60_000): { userId: string } | null {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", env.SESSION_SECRET).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: string; t?: number };
    if (!decoded.u || !decoded.t) return null;
    if (Date.now() - decoded.t > maxAgeMs) return null;
    return { userId: decoded.u };
  } catch {
    return null;
  }
}

export function buildDriveOAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_DRIVE_REDIRECT_URI,
    response_type: "code",
    scope: DRIVE_OAUTH_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeDriveOAuthCode(code: string): Promise<{
  refreshToken: string;
  accessToken: string;
  scope: string;
  email: string;
}> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.GOOGLE_DRIVE_REDIRECT_URI,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Google OAuth token exchange failed with HTTP ${tokenRes.status}`);
  }
  const tokenData = (await tokenRes.json()) as {
    refresh_token?: string;
    access_token?: string;
    scope?: string;
  };
  if (!tokenData.access_token) {
    throw new Error("Google OAuth did not return an access token");
  }
  if (!tokenData.refresh_token) {
    throw new Error("Google OAuth did not return a refresh token. Reconnect with consent prompt.");
  }
  const grantedScope = tokenData.scope ?? "";
  if (!grantedScope.split(/\s+/).includes(DRIVE_OAUTH_SCOPE)) {
    throw new Error(`Missing required Drive scope: ${DRIVE_OAUTH_SCOPE}`);
  }

  let email = "drive-user@google";
  try {
    const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (profileRes.ok) {
      const profile = (await profileRes.json()) as { email?: string };
      if (profile.email) email = profile.email;
    }
  } catch {
    // Email lookup is best-effort
  }

  return {
    refreshToken: tokenData.refresh_token,
    accessToken: tokenData.access_token,
    scope: DRIVE_OAUTH_SCOPE,
    email,
  };
}

// ── Real Google Drive REST v3 Adapter ───────────────────────────────────────

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export class GoogleDriveAdapter implements DriveAdapter {
  readonly isMock = false;
  private cachedAccessToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(private readonly refreshToken: string) {}

  private async getAccessToken(): Promise<string> {
    if (this.cachedAccessToken && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.cachedAccessToken;
    }
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: this.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) {
      throw new Error(`Drive token refresh failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error("Drive token refresh returned no access token");
    this.cachedAccessToken = data.access_token;
    this.tokenExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
    return this.cachedAccessToken;
  }

  private async createFolder(name: string, parentId?: string): Promise<DriveFolderRef> {
    const token = await this.getAccessToken();
    const res = await fetch("https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name,
        mimeType: "application/vnd.google-apps.folder",
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Drive createFolder failed with HTTP ${res.status}`);
    const data = (await res.json()) as { id: string; name: string; webViewLink?: string };
    return {
      id: data.id,
      name: data.name,
      url: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`,
    };
  }

  async ensureFolder(name: string, parentId?: string): Promise<DriveFolderRef> {
    const token = await this.getAccessToken();
    const qParts = [
      `mimeType = 'application/vnd.google-apps.folder'`,
      `name = '${escapeDriveQuery(name)}'`,
      `trashed = false`,
    ];
    if (parentId) qParts.push(`'${escapeDriveQuery(parentId)}' in parents`);
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qParts.join(" and "))}&fields=files(id,name,webViewLink)&pageSize=5`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Drive ensureFolder query failed with HTTP ${res.status}`);
    const data = (await res.json()) as { files?: Array<{ id: string; name: string; webViewLink?: string }> };
    const existing = data.files?.[0];
    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        url: existing.webViewLink || `https://drive.google.com/drive/folders/${existing.id}`,
      };
    }
    return this.createFolder(name, parentId);
  }

  async listChildFolderNames(parentId: string): Promise<string[]> {
    const token = await this.getAccessToken();
    const q = `mimeType = 'application/vnd.google-apps.folder' and '${escapeDriveQuery(parentId)}' in parents and trashed = false`;
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(name)&pageSize=200`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Drive listChildFolderNames failed with HTTP ${res.status}`);
    const data = (await res.json()) as { files?: Array<{ name: string }> };
    return (data.files ?? []).map((f) => f.name);
  }

  async createUniqueSubfolder(parentId: string, desiredName: string): Promise<DriveFolderRef> {
    const existingNames = await this.listChildFolderNames(parentId);
    const uniqueName = resolveUniqueFolderName(desiredName, existingNames);
    return this.createFolder(uniqueName, parentId);
  }

  async uploadFileResumable(params: DriveUploadParams): Promise<DriveUploadResult> {
    const token = await this.getAccessToken();
    const totalBytes = params.data.length;
    let resumableUri = params.existingResumableUri || null;
    let offset = 0;

    if (resumableUri) {
      // Probe existing resumable session offset
      const probe = await fetch(resumableUri, {
        method: "PUT",
        headers: {
          "Content-Length": "0",
          "Content-Range": `bytes */${totalBytes}`,
        },
      });
      if (probe.status === 200 || probe.status === 201) {
        const done = (await probe.json()) as { id: string; webViewLink?: string };
        await params.onProgress?.(totalBytes, totalBytes, resumableUri);
        return {
          fileId: done.id,
          url: done.webViewLink || `https://drive.google.com/file/d/${done.id}/view`,
          bytesUploaded: totalBytes,
        };
      }
      if (probe.status === 308) {
        const range = probe.headers.get("range");
        const match = range?.match(/bytes=0-(\d+)/);
        offset = match ? Number(match[1]) + 1 : 0;
      } else {
        resumableUri = null;
      }
    }

    if (!resumableUri) {
      const initRes = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": params.mimeType,
            "X-Upload-Content-Length": String(totalBytes),
          },
          body: JSON.stringify({
            name: params.fileName,
            parents: [params.parentId],
          }),
        }
      );
      if (!initRes.ok) {
        throw new Error(`Drive resumable init failed with HTTP ${initRes.status}`);
      }
      resumableUri = initRes.headers.get("location");
      if (!resumableUri) throw new Error("Drive resumable init missing Location header");
      await params.onProgress?.(0, totalBytes, resumableUri);
    }

    const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB (multiple of 256 KB required by Drive)
    if (totalBytes === 0) {
      const putRes = await fetch(resumableUri, {
        method: "PUT",
        headers: {
          "Content-Type": params.mimeType,
          "Content-Length": "0",
        },
        body: new Uint8Array(0),
      });
      if (!putRes.ok) throw new Error(`Drive empty file upload failed with HTTP ${putRes.status}`);
      const done = (await putRes.json()) as { id: string; webViewLink?: string };
      return {
        fileId: done.id,
        url: done.webViewLink || `https://drive.google.com/file/d/${done.id}/view`,
        bytesUploaded: 0,
      };
    }

    while (offset < totalBytes) {
      const end = Math.min(offset + CHUNK_SIZE, totalBytes);
      const chunk = params.data.subarray(offset, end);
      const putRes = await fetch(resumableUri, {
        method: "PUT",
        headers: {
          "Content-Type": params.mimeType,
          "Content-Length": String(chunk.length),
          "Content-Range": `bytes ${offset}-${end - 1}/${totalBytes}`,
        },
        body: new Uint8Array(chunk),
      });

      if (putRes.status === 200 || putRes.status === 201) {
        const done = (await putRes.json()) as { id: string; webViewLink?: string };
        await params.onProgress?.(totalBytes, totalBytes, resumableUri);
        return {
          fileId: done.id,
          url: done.webViewLink || `https://drive.google.com/file/d/${done.id}/view`,
          bytesUploaded: totalBytes,
        };
      }
      if (putRes.status === 308) {
        const range = putRes.headers.get("range");
        const match = range?.match(/bytes=0-(\d+)/);
        offset = match ? Number(match[1]) + 1 : end;
        await params.onProgress?.(offset, totalBytes, resumableUri);
        continue;
      }
      throw new Error(`Drive resumable chunk upload failed with HTTP ${putRes.status}`);
    }

    throw new Error("Drive resumable upload exited loop without completion");
  }

  async revokeToken(refreshToken: string): Promise<boolean> {
    try {
      const res = await fetch("https://oauth2.googleapis.com/oauth2/v2/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshToken }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

// ── Mock Drive Adapter (keyless dev + automated testing) ────────────────────

export interface MockDriveStoredFile {
  fileId: string;
  parentId: string;
  fileName: string;
  mimeType: string;
  size: number;
  url: string;
}

export class MockDriveAdapter implements DriveAdapter {
  readonly isMock = true;
  readonly folders = new Map<string, DriveFolderRef & { parentId?: string }>();
  readonly files = new Map<string, MockDriveStoredFile>();
  readonly revokedTokens: string[] = [];
  uploadHook: ((params: DriveUploadParams) => void | Promise<void>) | null = null;

  async ensureFolder(name: string, parentId?: string): Promise<DriveFolderRef> {
    for (const f of this.folders.values()) {
      if (f.name.toLowerCase() === name.toLowerCase() && f.parentId === parentId) {
        return { id: f.id, name: f.name, url: f.url };
      }
    }
    const id = `mock_folder_${crypto.randomBytes(6).toString("hex")}`;
    const ref: DriveFolderRef & { parentId?: string } = {
      id,
      name,
      url: `https://drive.google.com/drive/folders/${id}`,
      parentId,
    };
    this.folders.set(id, ref);
    return { id: ref.id, name: ref.name, url: ref.url };
  }

  async listChildFolderNames(parentId: string): Promise<string[]> {
    const names: string[] = [];
    for (const f of this.folders.values()) {
      if (f.parentId === parentId) names.push(f.name);
    }
    return names;
  }

  async createUniqueSubfolder(parentId: string, desiredName: string): Promise<DriveFolderRef> {
    const existingNames = await this.listChildFolderNames(parentId);
    const uniqueName = resolveUniqueFolderName(desiredName, existingNames);
    const id = `mock_folder_${crypto.randomBytes(6).toString("hex")}`;
    const ref: DriveFolderRef & { parentId?: string } = {
      id,
      name: uniqueName,
      url: `https://drive.google.com/drive/folders/${id}`,
      parentId,
    };
    this.folders.set(id, ref);
    return { id: ref.id, name: ref.name, url: ref.url };
  }

  async uploadFileResumable(params: DriveUploadParams): Promise<DriveUploadResult> {
    if (this.uploadHook) {
      await this.uploadHook(params);
    }
    const totalBytes = params.data.length;
    const resumableUri = params.existingResumableUri || `mock://resumable/${crypto.randomUUID()}`;
    await params.onProgress?.(totalBytes, totalBytes, resumableUri);

    const fileId = `mock_file_${crypto.randomBytes(6).toString("hex")}`;
    const url = `https://drive.google.com/file/d/${fileId}/view`;
    this.files.set(fileId, {
      fileId,
      parentId: params.parentId,
      fileName: params.fileName,
      mimeType: params.mimeType,
      size: totalBytes,
      url,
    });
    return { fileId, url, bytesUploaded: totalBytes };
  }

  async revokeToken(refreshToken: string): Promise<boolean> {
    this.revokedTokens.push(refreshToken);
    return true;
  }
}

// ── Adapter resolver with test injection ────────────────────────────────────

let adapterFactoryOverride: ((userId: string) => DriveAdapter | Promise<DriveAdapter>) | null = null;
const mockAdaptersByUser = new Map<string, MockDriveAdapter>();

export function setDriveAdapterOverride(
  factory: ((userId: string) => DriveAdapter | Promise<DriveAdapter>) | null
): void {
  adapterFactoryOverride = factory;
}

export async function resolveDriveAdapterForUser(userId: string): Promise<DriveAdapter> {
  if (adapterFactoryOverride) {
    return adapterFactoryOverride(userId);
  }
  if (isGoogleDriveOAuthConfigured()) {
    const conn = await prisma.driveConnection.findUnique({ where: { userId } });
    if (conn && !conn.revokedAt && conn.encryptedRefreshToken) {
      try {
        const refreshToken = decryptString(conn.encryptedRefreshToken);
        return new GoogleDriveAdapter(refreshToken);
      } catch (err) {
        logger.warn({ userId, err: (err as Error).message }, "drive.token_decrypt_failed");
      }
    }
  }
  let mock = mockAdaptersByUser.get(userId);
  if (!mock) {
    mock = new MockDriveAdapter();
    mockAdaptersByUser.set(userId, mock);
  }
  return mock;
}
