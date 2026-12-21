import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { LoginSchema, RegisterSchema } from "@notesync/shared";
import { z } from "zod";
import { env } from "../../config/env.js";
import { generateToken, hashPassword, hashToken, verifyPassword } from "../../lib/crypto.js";
import { prisma } from "../../lib/db.js";
import { isFirebaseAdminConfigured, verifyFirebaseIdToken } from "../../lib/firebaseAdmin.js";

export const SESSION_COOKIE = "notesync_session";
const SESSION_DAYS = 14;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  firebaseUid: string | null;
}

const FirebaseLoginSchema = z.object({
  idToken: z.string().min(20),
});

async function upsertUserFromFirebase(decoded: {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}): Promise<AuthUser> {
  const email = (decoded.email ?? `${decoded.uid}@firebase.local`).toLowerCase().trim();
  const displayName = (decoded.name || email.split("@")[0] || "User").slice(0, 80);

  let user = await prisma.user.findUnique({ where: { firebaseUid: decoded.uid } });
  if (!user) {
    const byEmail = await prisma.user.findUnique({ where: { email } });
    if (byEmail) {
      user = await prisma.user.update({
        where: { id: byEmail.id },
        data: {
          firebaseUid: decoded.uid,
          avatarUrl: decoded.picture ?? byEmail.avatarUrl,
        },
      });
    } else {
      user = await prisma.user.create({
        data: {
          email,
          name: displayName,
          avatarUrl: decoded.picture ?? null,
          firebaseUid: decoded.uid,
          settings: {
            create: {
              retentionMode: env.DEFAULT_RETENTION_MODE,
              retentionDays: env.DEFAULT_RETENTION_DAYS,
            },
          },
        },
      });
    }
  }
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    firebaseUid: user.firebaseUid,
  };
}

export async function ensureLocalUser(): Promise<AuthUser> {
  const email = "local@notesync.local";
  let user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    user = await prisma.user.create({
      data: {
        email,
        name: "NoteSync User",
        settings: {
          create: {
            retentionMode: env.DEFAULT_RETENTION_MODE,
            retentionDays: env.DEFAULT_RETENTION_DAYS,
          },
        },
      },
    });
  }
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    firebaseUid: user.firebaseUid,
  };
}

export async function getOptionalUser(req: FastifyRequest): Promise<AuthUser | null> {
  // 1. Check session cookie first (preserves multi-user tests and explicit sessions)
  const token = req.cookies[SESSION_COOKIE];
  if (token) {
    const session = await prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    if (session && session.expiresAt > new Date()) {
      return {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        avatarUrl: session.user.avatarUrl,
        firebaseUid: session.user.firebaseUid,
      };
    }
  }

  // 2. Check Authorization: Bearer <Firebase ID Token> if explicitly sent
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ") && isFirebaseAdminConfigured()) {
    const idToken = authHeader.slice(7).trim();
    const decoded = await verifyFirebaseIdToken(idToken);
    if (decoded) {
      return upsertUserFromFirebase(decoded);
    }
  }

  // 3. No sign-in required: fall back to the local workspace user
  return ensureLocalUser();
}

export async function requireUser(req: FastifyRequest, reply: FastifyReply): Promise<AuthUser | null> {
  const user = await getOptionalUser(req);
  if (!user) {
    reply.code(401).send({ error: "Authentication required" });
    return null;
  }
  return user;
}

async function createSessionCookie(userId: string, reply: FastifyReply) {
  const token = generateToken(32);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await prisma.session.create({
    data: { userId, tokenHash: hashToken(token), expiresAt },
  });
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProd,
    path: "/",
    expires: expiresAt,
  });
}

export async function authRoutes(app: FastifyInstance) {
  /** Exchange a Firebase ID Token (from Google Sign-In or Email/Password) for an HTTP-only session cookie. */
  app.post("/auth/firebase", async (req, reply) => {
    if (!isFirebaseAdminConfigured()) {
      return reply.code(503).send({
        error: "Firebase Admin is not configured on the server. Set FIREBASE_PROJECT_ID and credentials in .env.",
      });
    }
    const parsed = FirebaseLoginSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Valid Firebase idToken is required" });

    const decoded = await verifyFirebaseIdToken(parsed.data.idToken);
    if (!decoded) return reply.code(401).send({ error: "Invalid or expired Firebase ID token" });

    const user = await upsertUserFromFirebase(decoded);
    await createSessionCookie(user.id, reply);
    return { user };
  });

  app.post("/auth/register", async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || "Invalid input" });
    }
    const email = parsed.data.email.toLowerCase().trim();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return reply.code(409).send({ error: "An account with this email already exists" });

    const user = await prisma.user.create({
      data: {
        email,
        name: parsed.data.name.trim(),
        passwordHash: hashPassword(parsed.data.password),
        settings: {
          create: {
            retentionMode: env.DEFAULT_RETENTION_MODE,
            retentionDays: env.DEFAULT_RETENTION_DAYS,
          },
        },
      },
      select: { id: true, email: true, name: true, avatarUrl: true, firebaseUid: true },
    });

    await createSessionCookie(user.id, reply);
    return reply.code(201).send({ user });
  });

  app.post("/auth/login", async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Email and password are required" });

    const email = parsed.data.email.toLowerCase().trim();
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.passwordHash || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return reply.code(401).send({ error: "Invalid email or password" });
    }

    await createSessionCookie(user.id, reply);
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl,
        firebaseUid: user.firebaseUid,
      },
    };
  });

  app.post("/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
    }
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/auth/me", async (req, reply) => {
    const user = await getOptionalUser(req);
    if (!user) return reply.code(401).send({ error: "Not signed in" });
    return {
      user,
      capabilities: {
        serverGeminiConfigured: Boolean(env.GEMINI_API_KEY),
        firebaseAuthConfigured: isFirebaseAdminConfigured(),
        googleOAuthConfigured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        driveImportEnabled: env.ENABLE_DRIVE_IMPORT,
      },
    };
  });
}
