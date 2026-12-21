import { useState, type FormEvent } from "react";
import { Sparkles, ShieldCheck, Cpu } from "lucide-react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from "firebase/auth";
import { api, type User } from "../lib/api";
import {
  auth,
  googleProvider,
  isFirebaseClientConfigured,
  syncFirebaseUserProfile,
} from "../lib/firebase";

interface Props {
  onAuthed: (user: User) => void;
}

function formatFirebaseError(err: unknown): string {
  const code = (err as { code?: string })?.code ?? "";
  if (code === "auth/unauthorized-domain") {
    return 'This domain is not authorized for Google Sign-In. Add "localhost" (without http:// or port) under Firebase Console → Authentication → Settings → Authorized domains.';
  }
  if (code === "auth/popup-closed-by-user") return "Google sign-in popup was closed before finishing.";
  if (code === "auth/email-already-in-use") return "An account with this email already exists.";
  if (code === "auth/invalid-credential") return "Invalid email or password.";
  return (err as Error)?.message || "Authentication failed";
}

export function AuthView({ onAuthed }: Props) {
  const [mode, setMode] = useState<"login" | "register">("register");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const exchangeFirebaseToken = async (fbUser: {
    uid: string;
    email: string | null;
    displayName: string | null;
    photoURL: string | null;
    getIdToken: () => Promise<string>;
  }) => {
    const idToken = await fbUser.getIdToken();
    void syncFirebaseUserProfile(fbUser);
    const res = await api<{ user: User }>("/auth/firebase", {
      method: "POST",
      body: JSON.stringify({ idToken }),
    });
    onAuthed(res.user);
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    if (!isFirebaseClientConfigured || !auth) {
      setError(
        "Firebase Web config is not set yet. Copy apps/web/.env.example to apps/web/.env.local and fill in your VITE_FIREBASE_* keys, then restart dev."
      );
      return;
    }
    setLoading(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      await exchangeFirebaseToken(cred.user);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (isFirebaseClientConfigured && auth) {
        if (mode === "register") {
          const cred = await createUserWithEmailAndPassword(auth, email, password);
          if (name.trim()) await updateProfile(cred.user, { displayName: name.trim() });
          await exchangeFirebaseToken(cred.user);
        } else {
          const cred = await signInWithEmailAndPassword(auth, email, password);
          await exchangeFirebaseToken(cred.user);
        }
      } else {
        const endpoint = mode === "login" ? "/auth/login" : "/auth/register";
        const body = mode === "login" ? { email, password } : { name, email, password };
        const res = await api<{ user: User }>(endpoint, {
          method: "POST",
          body: JSON.stringify(body),
        });
        onAuthed(res.user);
      }
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#131316]">
      <div className="w-full max-w-md rounded-3xl bg-[#1b1c20] border border-white/10 p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-white">NoteSync V2</h1>
            <p className="text-xs text-[#989aa6]">Private AI Research & Lecture Notebook</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleGoogleSignIn()}
          disabled={loading}
          className="w-full flex items-center justify-center gap-2.5 rounded-xl bg-white hover:bg-neutral-100 disabled:opacity-60 text-[#131316] font-medium text-sm py-2.5 transition cursor-pointer mb-4"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.83Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.1A12 12 0 0 0 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.27a12 12 0 0 0 0 10.8l4.01-3.1Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.6l4.01 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
            />
          </svg>
          Continue with Google
        </button>

        {!isFirebaseClientConfigured && (
          <div className="mb-4 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-[11px] text-amber-200 leading-relaxed">
            <strong>Firebase not connected yet:</strong> Google Sign-In activates once you run Firebase login/setup and add keys to{" "}
            <code>apps/web/.env.local</code>. Local email/password works right now.
          </div>
        )}

        <div className="relative my-4 flex items-center">
          <div className="flex-1 border-t border-white/10" />
          <span className="px-3 text-[11px] uppercase tracking-wider text-[#7c7f8f]">or email</span>
          <div className="flex-1 border-t border-white/10" />
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#131316] mb-5 border border-white/5">
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
            }}
            className={`py-2 text-sm font-medium rounded-lg transition cursor-pointer ${
              mode === "register" ? "bg-[#26272f] text-white" : "text-[#989aa6] hover:text-white"
            }`}
          >
            Create account
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
            }}
            className={`py-2 text-sm font-medium rounded-lg transition cursor-pointer ${
              mode === "login" ? "bg-[#26272f] text-white" : "text-[#989aa6] hover:text-white"
            }`}
          >
            Sign in
          </button>
        </div>

        <form onSubmit={submit} className="space-y-4">
          {mode === "register" && (
            <div>
              <label className="block text-xs font-medium text-[#989aa6] mb-1.5">Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                className="w-full rounded-xl bg-[#131316] border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-400"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-[#989aa6] mb-1.5">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-xl bg-[#131316] border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#989aa6] mb-1.5">Password</label>
            <input
              type="password"
              required
              minLength={mode === "register" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === "register" ? "At least 8 characters" : "••••••••"}
              className="w-full rounded-xl bg-[#131316] border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-400"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-60 text-white font-medium text-sm py-2.5 transition cursor-pointer"
          >
            {loading ? "Please wait…" : mode === "register" ? "Get started" : "Sign in"}
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-white/8 grid grid-cols-2 gap-3 text-[11px] text-[#989aa6]">
          <div className="flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>Zero-retention privacy & Drive-owned exports</span>
          </div>
          <div className="flex items-start gap-2">
            <Cpu className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
            <span>Gemini API, BYOK keys & Local GPU mode</span>
          </div>
        </div>
      </div>
    </div>
  );
}
