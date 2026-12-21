const BASE = "/api/v1";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const isFormData = init.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...((init.headers as Record<string, string>) ?? {}),
  };

  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface NotebookItem {
  id: string;
  title: string;
  type: "standard" | "lecture";
  retentionMode: "zero" | "days";
  driveFolderUrl?: string | null;
  contentPurgedAt?: string | null;
  updatedAt: string;
  createdAt: string;
  _count?: { sources: number; notes: number; studioArtifacts: number; messages?: number };
  chatConfig?: { style?: string; length?: string; persona?: string };
}

export interface SourceItem {
  id: string;
  notebookId: string;
  type: string;
  title: string;
  originalUrl?: string | null;
  selected: boolean;
  status: "queued" | "processing" | "ready" | "failed" | "purged";
  wordCount: number;
  pageCount?: number | null;
  summary?: string | null;
  topics: string[];
  error?: string | null;
  createdAt: string;
}

export interface NoteItem {
  id: string;
  notebookId: string;
  title: string;
  content: string | null;
  sourceId?: string | null;
  updatedAt: string;
}
