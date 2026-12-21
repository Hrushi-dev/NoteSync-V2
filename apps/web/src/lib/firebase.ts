import { initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  connectAuthEmulator,
  type Auth,
} from "firebase/auth";
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  setDoc,
  serverTimestamp,
  type Firestore,
} from "firebase/firestore";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const isFirebaseClientConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId
);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;

if (isFirebaseClientConfigured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  const databaseId = (import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined)?.trim();
  db = databaseId ? getFirestore(app, databaseId) : getFirestore(app);

  if (
    import.meta.env.VITE_USE_FIREBASE_EMULATOR === "true" &&
    typeof window !== "undefined" &&
    window.location.hostname === "localhost"
  ) {
    connectAuthEmulator(auth, "http://localhost:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "localhost", 8080);
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export { app, auth, db };

/**
 * Syncs minimal user profile metadata to Firestore /users/{uid}.
 * Never writes API keys, OAuth tokens, passwords, transcripts, or raw media.
 */
export async function syncFirebaseUserProfile(user: {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}): Promise<void> {
  if (!db) return;
  try {
    await setDoc(
      doc(db, "users", user.uid),
      {
        uid: user.uid,
        email: (user.email ?? "").slice(0, 200),
        name: (user.displayName || user.email?.split("@")[0] || "User").slice(0, 80),
        avatarUrl: user.photoURL ?? null,
        updatedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch {
    // Non-blocking: server session auth still succeeds if Firestore DB isn't provisioned yet
  }
}
