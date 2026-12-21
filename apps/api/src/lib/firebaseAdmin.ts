import { initializeApp, cert, getApps, applicationDefault, type App } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { env } from "../config/env.js";
import { logger } from "./logger.js";

let appInstance: App | null = null;
let dbInstance: Firestore | null = null;

export function isFirebaseAdminConfigured(): boolean {
  return Boolean(
    env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      env.FIREBASE_PROJECT_ID ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST
  );
}

export function getFirebaseAdminApp(): App | null {
  if (!isFirebaseAdminConfigured()) return null;
  if (appInstance) return appInstance;
  if (getApps().length > 0) {
    appInstance = getApps()[0];
    return appInstance;
  }

  try {
    if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      const parsed = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      appInstance = initializeApp({
        credential: cert(parsed),
        projectId: env.FIREBASE_PROJECT_ID || parsed.project_id,
      });
    } else if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      appInstance = initializeApp({
        projectId: env.FIREBASE_PROJECT_ID || "demo-notesync-v2",
      });
    } else {
      appInstance = initializeApp({
        credential: applicationDefault(),
        ...(env.FIREBASE_PROJECT_ID ? { projectId: env.FIREBASE_PROJECT_ID } : {}),
      });
    }
    return appInstance;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "firebase.admin_init_failed");
    return null;
  }
}

export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken | null> {
  const app = getFirebaseAdminApp();
  if (!app) return null;
  try {
    return await getAuth(app).verifyIdToken(idToken, true);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "firebase.token_verify_failed");
    return null;
  }
}

export function getAdminFirestore(): Firestore | null {
  const app = getFirebaseAdminApp();
  if (!app) return null;
  if (dbInstance) return dbInstance;
  dbInstance = env.FIREBASE_DATABASE_ID ? getFirestore(app, env.FIREBASE_DATABASE_ID) : getFirestore(app);
  return dbInstance;
}

/**
 * Mirrors minimal zero-retention notebook metadata to Firestore.
 * NEVER writes raw audio, board photos, transcripts, prompts, or API keys.
 */
export async function syncNotebookMetaToFirestore(meta: {
  id: string;
  ownerFirebaseUid: string;
  title: string;
  type: string;
  retentionMode: string;
  driveFolderId?: string | null;
  driveFolderUrl?: string | null;
  durationSec?: number | null;
  contentPurgedAt?: Date | null;
  expiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): Promise<void> {
  const db = getAdminFirestore();
  if (!db || !meta.ownerFirebaseUid) return;
  try {
    await db
      .collection("notebooks")
      .doc(meta.id)
      .set(
        {
          ownerId: meta.ownerFirebaseUid,
          title: meta.title.slice(0, 160),
          type: meta.type === "lecture" ? "lecture" : "standard",
          retentionMode: meta.retentionMode === "days" ? "days" : "zero",
          driveFolderId: meta.driveFolderId ?? null,
          driveFolderUrl: meta.driveFolderUrl ?? null,
          durationSec: meta.durationSec ?? null,
          contentPurgedAt: meta.contentPurgedAt ? Timestamp.fromDate(meta.contentPurgedAt) : null,
          expiresAt: meta.expiresAt ? Timestamp.fromDate(meta.expiresAt) : null,
          createdAt: Timestamp.fromDate(meta.createdAt),
          updatedAt: Timestamp.fromDate(meta.updatedAt),
        },
        { merge: true }
      );
  } catch (err) {
    logger.warn({ notebookId: meta.id, err: (err as Error).message }, "firestore.notebook_sync_failed");
  }
}

export async function deleteNotebookMetaFromFirestore(notebookId: string): Promise<void> {
  const db = getAdminFirestore();
  if (!db) return;
  try {
    await db.collection("notebooks").doc(notebookId).delete();
  } catch (err) {
    logger.warn({ notebookId, err: (err as Error).message }, "firestore.notebook_delete_failed");
  }
}

export async function syncDeletionLogToFirestore(log: {
  id: string;
  ownerFirebaseUid: string;
  entityType: string;
  entityId: string;
  notebookId?: string | null;
  reason: string;
  deletedAt: Date;
}): Promise<void> {
  const db = getAdminFirestore();
  if (!db || !log.ownerFirebaseUid) return;
  try {
    await db.collection("deletionLogs").doc(log.id).set({
      ownerId: log.ownerFirebaseUid,
      entityType: log.entityType,
      entityId: log.entityId,
      notebookId: log.notebookId ?? null,
      reason: log.reason,
      deletedAt: Timestamp.fromDate(log.deletedAt),
    });
  } catch (err) {
    logger.warn({ logId: log.id, err: (err as Error).message }, "firestore.deletion_log_sync_failed");
  }
}
