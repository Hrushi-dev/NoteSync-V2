# NoteSync V2

Private, NotebookLM-style AI research & lecture notebook with **Bring Your Own Key (BYOK)**, **Local GPU Model Mode (Ollama)**, **Google Drive-owned exports**, and **zero-retention privacy**.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full system design, database schema, API routes, and 11-milestone roadmap.

## Quick Setup (Local Dev)

1. **Copy environment template & add your keys** (`.env` is gitignored):
   ```powershell
   Copy-Item .env.example .env
   ```
   Open `.env` and fill in:
   - `GEMINI_API_KEY` — your Gemini API key (paid tier recommended so data is not used for training)
   - `ENCRYPTION_KEY` — 64 random hex chars (for AES-256-GCM encryption of BYOK keys, Drive tokens, and temp files)
   - `SESSION_SECRET` — random string (32+ chars)

   All model names are configurable via `.env`: `CHAT_MODEL`, `EMBED_MODEL`, `TRANSCRIBE_MODEL`, `TTS_MODEL`, `IMAGE_MODEL`, `VIDEO_MODEL`, `DEEP_RESEARCH_AGENT`.

2. **Install dependencies, generate Prisma client & push SQLite schema:**
   ```powershell
   npm install
   npm run db:generate
   npm run db:push
   ```

3. **Run dev servers (API on `:4000`, Web UI on `:5173`):**
   ```powershell
   npm run dev
   ```

4. **Run automated tests:**
   ```powershell
   npm test
   ```

## Firebase Auth (Google Sign-In) & Zero-Retention Firestore Metadata

NoteSync V2 uses **Firebase Authentication** (Email/Password + **Google Sign-In**) and mirrors **minimal zero-retention metadata only** to Cloud Firestore (`users`, `settings`, `notebooks`, `deletionLogs`). Raw audio, board photos, transcripts, API keys, and Drive refresh tokens are **never** stored in Firestore.

To provision Firebase (once you're ready to log in):
```powershell
npx -y firebase-tools@latest login
npx -y firebase-tools@latest projects:create notesync-v2-app --display-name "NoteSync V2"
npx -y firebase-tools@latest use notesync-v2-app
npx -y firebase-tools@latest apps:create web notesync-web
npx -y firebase-tools@latest apps:sdkconfig WEB <APP_ID>
npx -y firebase-tools@latest firestore:databases:create "(default)" --edition="enterprise" --location="nam5"
npx -y firebase-tools@latest deploy --only auth,firestore:rules,firestore:indexes
```
Then:
- Paste the web SDK values into `apps/web/.env.local` (copy from `apps/web/.env.example`).
- Set `FIREBASE_PROJECT_ID` (and `GOOGLE_APPLICATION_CREDENTIALS` or `FIREBASE_SERVICE_ACCOUNT_JSON`) in `.env`.
- Ensure `localhost` (no protocol or port) is listed under **Firebase Console → Authentication → Settings → Authorized domains** so Google Sign-In popups work locally.

## AI Modes (BYOK & Local GPU Mode)

Open **Settings → AI Providers & BYOK** or **Local GPU Mode** inside the app:

- **Server Gemini (`.env`)** — default fallback using `GEMINI_API_KEY`
- **BYOK Gemini** — bring your own Google AI Studio key (encrypted at rest with AES-256-GCM)
- **BYOK OpenRouter** — bring your own OpenRouter key to use Claude, GPT, DeepSeek, Llama, etc.
- **Custom OpenAI-Compatible** — Groq, Together, DeepSeek, OmniRoute, LM Studio, or vLLM
- **Local GPU Mode (Ollama)** — automatically detects your GPU, exact VRAM (`nvidia-smi` when available), and RAM; recommends models that fit your hardware (`qwen2.5:3b/7b/14b`, `gemma3:4b/12b`, `llama3.1:8b`, `nomic-embed-text`), lets you download them with live progress, and route tasks like **Quizzes**, **Flashcards**, and **Summaries** locally!

## Privacy & Third-Party Processing Disclosure

- **Zero retention by default:** local raw audio chunks are deleted immediately after transcription (max 24h TTL on failure); "Delete everything now" wipes sources, chunks, notes, chat history, and outputs immediately while emitting content-free deletion log entries.
- **Third-party APIs:** When you use the Gemini API (or OpenRouter / another cloud BYOK provider), audio, images, and text are sent to that provider for processing. On Google's paid Gemini API tier, data is **not** used to train Google's models, but Google may temporarily retain API payloads for abuse monitoring under its terms. NoteSync V2 sends `store: false` on Gemini Interactions where supported.
- **Local GPU Mode:** Tasks routed to Ollama stay on your own machine.
- **Compliance:** Recording laws vary by country and institution. Deployers should check local requirements (e.g., GDPR, India's DPDP Act 2023, and school/university recording consent policies).
