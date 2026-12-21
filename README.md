<div align="center">

# NoteSync V2

**A Privacy-First, Zero-Retention AI Research & Lecture Notebook**

Turn PDFs, slides, web pages, YouTube links, board photos, and 3+ hour live lectures into grounded Q&A, study guides, quizzes, flashcards, mind maps, podcasts, and more — with **Bring Your Own Key (BYOK)**, **Local GPU Mode**, and **Google Drive-owned storage**.

[![Node.js](https://img.shields.io/badge/Node.js-24+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![Prisma](https://img.shields.io/badge/Prisma-6.19-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%26%20Firestore-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/)
[![Gemini API](https://img.shields.io/badge/Gemini%20API-%40google%2Fgenai%203.12-4285F4?logo=google&logoColor=white)](https://ai.google.dev/)
[![Ollama](https://img.shields.io/badge/Local%20GPU-Ollama-ffffff?logoColor=black)](https://ollama.com/)

[Architecture](./ARCHITECTURE.md) • [Quick Start](#-quick-start) • [AI Provider Router](#-ai-provider-router-server-gemini-byok--local-gpu) • [Privacy & Zero Retention](#-privacy--zero-retention-architecture) • [Roadmap](#-roadmap)

</div>

---

## Why NoteSync V2?

Most AI note-taking apps lock your voice recordings, lecture notes, and study materials inside their cloud forever — and force you onto a single API vendor. **NoteSync V2** is built around three core principles:

1. **Your Data Lives in Your Google Drive** — Exports are written straight to `Lecture Notes/{Title - YYYY-MM-DD HH-mm}/` using the narrowest OAuth scope (`drive.file`), with resumable uploads and a ZIP fallback if Drive isn't connected.
2. **Zero Retention by Design** — Raw audio chunks are encrypted at rest (AES-256-GCM) and deleted immediately after transcription (24-hour max TTL on failure). Generated content is purged after Drive upload completes, leaving only minimal metadata and a content-free deletion audit log.
3. **Model Freedom (Cloud, BYOK, or Local GPU)** — Use the server's `.env` Gemini key, bring your own **Gemini / OpenRouter / any OpenAI-compatible key**, or auto-detect your GPU/VRAM and run **local Ollama models** for quizzes, flashcards, summaries, and private Q&A.

---

## Key Capabilities

### Core Workspace (NotebookLM-Style Three-Column Dark UI)
- **Sources Panel** — Drag-and-drop uploads for PDF, DOCX, PPTX, TXT, MD, CSV, EPUB, images, audio, and video; website URL ingestion with SSRF protection; YouTube URL capture; pasted text; checkboxes to scope active sources; auto-generated summaries and topic tags; full source viewer.
- **Chat Panel** — Guided starter cards, source counter, chat customization popover, grounded RAG with SSE streaming, inline clickable citations, follow-up questions, and Save-to-Note *(streaming RAG & citation highlighting in Milestone 2)*.
- **Studio Panel** — Output tiles for **Audio Overview** (English + 9 Indian languages: हिन्दी, বাংলা, ગુજરાતી, ಕನ್ನಡ, മലയാളം, मराठी, ਪੰਜਾਬੀ, தமிழ், తెలుగు), **Slide Deck**, **Video Overview** (narrated slides & AI video clips), **Mind Map**, **Reports**, **Flashcards**, **Quiz**, **Infographic**, **Sites**, and **Comics** *(Milestones 3–6)*.

### AI Provider Router: Server Gemini, BYOK & Local GPU Mode
Route each workload independently in **Settings → AI Providers & BYOK**:

| Mode | Providers Supported | Storage & Security |
|---|---|---|
| **Server Default** | Gemini API (`GEMINI_API_KEY` in `.env`) | Key stays strictly server-side; never sent to browsers |
| **BYOK (Encrypted)** | Gemini, OpenRouter, or any OpenAI-compatible API (Groq, Together, DeepSeek, OmniRoute, LM Studio, vLLM) | Encrypted at rest with **AES-256-GCM**; UI displays masked hints only (`AIza…x9Qf`) |
| **Local GPU Mode** | **Ollama** (`http://localhost:11434`) | Auto-probes GPU & exact VRAM (`nvidia-smi` + OS fallback), RAM, and CPU; recommends tiered models (`qwen2.5:3b/7b/14b`, `gemma3:4b/12b`, `llama3.1:8b`, `nomic-embed-text`) with one-click download and live SSE progress |

**Per-Task Routing:** Send `quiz`, `flashcards`, `summary`, `report`, `chat`, and `embed` to different providers (for example, keep quizzes and flashcards 100% local on your GPU while reserving Gemini for long-context chat and multimodal generation).

### Configurable Model IDs (`.env` — Never Hardcoded)

| Variable | Default | Purpose |
|---|---|---|
| `CHAT_MODEL` | `gemini-4-hydrogen` | Chat, reasoning, RAG, summaries (`gemini-4-neon`, `gemini-4-carbon`, `gemini-3.5-flash-lite` supported) |
| `EMBED_MODEL` | `gemini-embedding-2` | Multimodal vector embeddings (`gemini-embedding-001` alt) |
| `TRANSCRIBE_MODEL` | `gemini-transcribe-1` | Speech-to-text (`v1beta`, up to 8h, 93 languages, word timestamps, diarization ≤15m) |
| `TTS_MODEL` | `gemini-3.8-flash-tts` | Multi-speaker expressive Audio Overviews (`gemini-3.8-flash-lite-tts` alt) |
| `IMAGE_MODEL` | `gemini-nano-banana-3` | Infographics, slides & consistent comic panels (`1K`/`2K`/`4K`/`8K`, layered SVG) |
| `VIDEO_MODEL` | `gemini-omni-1.2-flash` | Video Overview Mode B clips, transitions & extensions |
| `DEEP_RESEARCH_AGENT` | `deep-research-preview-04-2026` | Multi-step cited web research agent (`v1beta`, background) |

### Authentication & Metadata Sync
- **Firebase Authentication** — **Google Sign-In** (popup) and Email/Password, verified server-side with `firebase-admin` and exchanged for HTTP-only session cookies (supports SSE `EventSource` and multipart uploads). Local email/password fallback remains active when Firebase env vars aren't configured.
- **Cloud Firestore (Zero-Retention Metadata Only)** — Mirrors minimal user profiles, preferences, notebook metadata, and append-only content-free `deletionLogs`. Enforced by strict default-deny rules in [`firestore.rules`](./firestore.rules) that explicitly forbid secrets (`apiKey`, `refreshToken`, `passwordHash`) and raw content (`transcript`, `extractedText`, `rawAudio`, `boardPhotoBytes`).

---

## Architecture Overview

```text
notesync-v2/
├── apps/
│   ├── api/                  # Fastify 5 + TypeScript + Prisma 6 (SQLite, Postgres-ready)
│   │   ├── prisma/           # schema.prisma + notesync.db (local dev)
│   │   └── src/
│   │       ├── config/       # Zod-validated env config & model defaults
│   │       ├── lib/          # crypto, logger (redacted), blobStore, vectorStore,
│   │       │                 # providers, hardware probe, firebaseAdmin, security
│   │       ├── modules/      # auth, settings, notebooks, sources, ingestion
│   │       ├── queue/        # DB-backed async job runner + SSE event emitter
│   │       └── tests/        # Vitest unit & integration suite
│   └── web/                  # React 19 + TypeScript + Vite + Tailwind CSS v4
│       └── src/
│           ├── components/   # AuthView, HomeView, WorkspaceView, AddSourceModal,
│           │                 # SourceViewerModal, SettingsModal
│           └── lib/          # Typed API client & Firebase Web SDK integration
├── packages/
│   └── shared/               # Shared Zod schemas, types, constants & language lists
├── firebase.json             # Firebase Auth, Firestore rules/indexes & emulators
├── firestore.rules           # Least-privilege owner-only security rules
├── firestore.indexes.json    # Composite indexes for notebooks & deletionLogs
├── Dockerfile                # Node 24 + ffmpeg production image
├── docker-compose.yml        # Single-command container deployment
└── ARCHITECTURE.md           # Full schema, API map, job flows & Mermaid diagrams
```

For the full database schema, API routes, and lecture/RAG Mermaid data-flow diagrams, see **[`ARCHITECTURE.md`](./ARCHITECTURE.md)**.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Backend** | Node.js 24, TypeScript 5.8, Fastify 5, Pino (content-scrubbed logging) |
| **Frontend** | React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide icons |
| **Database / ORM** | SQLite via Prisma 6.19 (PostgreSQL-ready via `DATABASE_URL`) |
| **Auth & Cloud Metadata** | Firebase Auth (Google Sign-In + Email/Password), `firebase-admin`, Cloud Firestore |
| **Vector & Blob Storage** | Abstracted `VectorStore` (SQLite cosine fallback, `sqlite-vec`/`pgvector`-ready) & `LocalEncryptedBlobStore` (AES-256-GCM, S3-swappable) |
| **AI SDKs** | `@google/genai` (>= 3.12), OpenAI-compatible HTTP client (OpenRouter / custom / Ollama) |
| **Document Processing** | `pdf-parse`, `mammoth` (DOCX), `jszip` (PPTX/EPUB), SSRF-guarded HTML extractor, `ffmpeg` |
| **Testing** | Vitest 5 |

---

## Quick Start

### Prerequisites
- **Node.js 22+** (tested on `v24.16.0`) and **npm 10+**
- **ffmpeg** (optional for Milestone 1; required for Video/Audio assembly — bundled in Docker)
- **Ollama** (optional — only needed for Local GPU Mode)

### 1. Clone & Install
```powershell
git clone https://github.com/Hrushi-dev/NoteSync-V2.git
cd NoteSync-V2
npm install
```

### 2. Configure Environment Variables
```powershell
Copy-Item .env.example .env
```
Update `.env` (gitignored — **never commit real secrets**):
- `GEMINI_API_KEY` — your Gemini API key (paid tier strongly recommended so API data isn't used for training)
- `ENCRYPTION_KEY` — 64 random hex chars (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
- `SESSION_SECRET` — random string (32+ chars)

*(Optional)* Enable Firebase Google Sign-In:
```powershell
Copy-Item apps/web/.env.example apps/web/.env.local
```
Fill in `VITE_FIREBASE_*` keys in `apps/web/.env.local` and `FIREBASE_PROJECT_ID` (+ credentials) in `.env`. See [Firebase Setup](#-firebase-setup-google-sign-in--firestore) below.

### 3. Initialize Database & Start Dev Servers
```powershell
npm run db:generate
npm run db:push
npm run dev
```
- **Web UI:** http://localhost:5173
- **API Server:** http://localhost:4000 (`GET /health`)

### 4. Build & Run Tests
```powershell
npm run build
npm test
```

### Docker Deployment
```powershell
docker compose up --build
```
The container bundles Node 24 + `ffmpeg`, compiles all workspaces, and persists SQLite/encrypted temp storage in a named `notesync_data` volume.

---

## Firebase Setup (Google Sign-In & Firestore)

```powershell
npx -y firebase-tools@latest login
npx -y firebase-tools@latest projects:create <your-project-id> --display-name "NoteSync V2"
npx -y firebase-tools@latest use <your-project-id>
npx -y firebase-tools@latest apps:create web notesync-web
npx -y firebase-tools@latest apps:sdkconfig WEB <APP_ID>
npx -y firebase-tools@latest firestore:databases:create "(default)" --edition="enterprise" --location="asia-south1"
npx -y firebase-tools@latest deploy --only auth,firestore:rules,firestore:indexes
```

> **Troubleshooting `auth/unauthorized-domain`:** Add `localhost` (without `http://` or port number) under **Firebase Console → Authentication → Settings → Authorized domains**.

---

## Privacy & Zero-Retention Architecture

NoteSync V2 treats privacy as a core invariant, not an afterthought:

- **Encrypted at rest:** BYOK API keys, Drive refresh tokens, and temporary uploaded blobs use **AES-256-GCM**. Passwords use **scrypt** with timing-safe verification.
- **Content-scrubbed logging:** Pino redaction blocks API keys, OAuth tokens, passwords, cookies, transcripts, prompts, OCR text, and audio payloads from logs.
- **Prompt-injection hardening:** All untrusted source content (uploads, URLs, transcripts, OCR) is wrapped in escaped `<untrusted_source>` delimiters with explicit instruction-isolation guards.
- **Verifiable deletion:** **⋮ → Delete everything now** wipes sources, chunks, notes, chat messages, generated artifacts, and temp blobs immediately while recording content-free ID/timestamp entries in `DeletionLog`.
- **Honest third-party disclosure:** When using cloud AI providers (such as the Gemini API or OpenRouter), audio, images, and text are transmitted to that provider for processing. On Google's **paid Gemini API tier**, payloads are **not** used to train Google's models, but Google may temporarily retain API payloads for abuse monitoring under its own terms. NoteSync V2 sets `store: false` on Gemini Interactions where supported. Tasks routed to **Local GPU Mode (Ollama)** remain on your own machine.
- **Compliance note:** Recording laws vary by jurisdiction and institution. Deployers should verify local consent requirements (including **GDPR**, **India's DPDP Act 2023**, and school/university recording policies).

---

## Roadmap

- [x] **M1** — Monorepo, Prisma schema, auth (local + Firebase Google Sign-In), notebooks CRUD, multi-format source ingestion, chunking, embeddings, auto-summary, BYOK Provider Router, Local GPU Mode & hardware probe, 3-column dark UI
- [ ] **M2** — Grounded RAG chat (full-context + vector retrieval), SSE streaming, inline clickable citations & highlighted source viewer
- [ ] **M3** — Notes promotion, Studio framework, Reports (6 templates + DOCX/PDF/MD), Flashcards (SR + CSV/Anki), Quiz (hints & citations), Mind Map (React Flow + PNG/SVG)
- [ ] **M4** — Audio Overview (two-host scripts, English + 9 Indian languages, multi-speaker `gemini-3.8-flash-tts`, interactive mode)
- [ ] **M5** — Slide Deck (PPTX/PDF), Infographic, Sites (live preview + HTML export), Comics (character-consistent panels)
- [ ] **M6** — Video Overview (Mode A: narrated slides + ffmpeg; Mode B: `gemini-omni-1.2-flash` clips + ffmpeg)
- [ ] **M7** — Fast & Deep Research agent (`deep-research-preview-04-2026`), retention-gated sharing, responsive/a11y polish
- [ ] **M8** — Lecture Mode (3+ hour recording, Screen Wake Lock, IndexedDB chunk queue, offline recovery, live `gemini-transcribe-1` STT, boundary stitching, auto-extractions)
- [ ] **M9** — Board & slide photo capture (`getUserMedia`, perspective/glare cleanup, Gemini Vision OCR + LaTeX/diagrams, editable Board snapshots gallery)
- [ ] **M10** — Google Drive OAuth (`drive.file` narrow scope), structured folder sync, resumable uploads w/ retry, ZIP fallback
- [ ] **M11** — Automated zero-retention cleanup worker, orphan >24h sweeper, and end-to-end deletion/log-leakage tests

---

<div align="center">
  Built with privacy, transparency, and open model choice in mind. Original NoteSync V2 design & branding.
</div>
