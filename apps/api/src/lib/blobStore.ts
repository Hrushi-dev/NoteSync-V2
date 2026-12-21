import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { env } from "../config/env.js";
import { decryptBuffer, encryptBuffer } from "./crypto.js";

export interface BlobStore {
  put(prefix: string, data: Buffer, ext?: string): Promise<string>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<boolean>;
  exists(key: string): Promise<boolean>;
  listOlderThan(olderThanMs: number): Promise<string[]>;
}

/**
 * Local encrypted-at-rest BlobStore using AES-256-GCM.
 * Swap this implementation for an S3BlobStore in multi-node deployments.
 */
export class LocalEncryptedBlobStore implements BlobStore {
  private readonly root: string;

  constructor(root = env.STORAGE_DIR) {
    this.root = path.resolve(root);
  }

  private resolveSafe(key: string): string {
    const cleaned = key.replace(/\\/g, "/").replace(/^\/+/, "");
    const target = path.resolve(this.root, cleaned);
    if (!target.startsWith(this.root + path.sep)) {
      throw new Error("Invalid blob key path");
    }
    return target;
  }

  async put(prefix: string, data: Buffer, ext = "bin"): Promise<string> {
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "_");
    const key = `${safePrefix}/${crypto.randomUUID()}.${ext.replace(/[^a-zA-Z0-9]/g, "") || "bin"}.enc`;
    const filePath = this.resolveSafe(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, encryptBuffer(data));
    return key;
  }

  async get(key: string): Promise<Buffer> {
    const filePath = this.resolveSafe(key);
    const enc = await fs.readFile(filePath);
    return decryptBuffer(enc);
  }

  async delete(key: string): Promise<boolean> {
    try {
      const filePath = this.resolveSafe(key);
      await fs.unlink(filePath);
      return true;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolveSafe(key));
      return true;
    } catch {
      return false;
    }
  }

  async listOlderThan(olderThanMs: number): Promise<string[]> {
    const cutoff = Date.now() - olderThanMs;
    const stale: string[] = [];
    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
        throw err;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else {
          const stat = await fs.stat(full);
          if (stat.mtimeMs < cutoff) {
            stale.push(path.relative(this.root, full).replace(/\\/g, "/"));
          }
        }
      }
    };
    await walk(this.root);
    return stale;
  }
}

export const blobStore: BlobStore = new LocalEncryptedBlobStore();
