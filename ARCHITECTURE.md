# NoteSync V2 — Architecture Document

> **Status:** Draft awaiting approval before implementation (Deliverable #1).  
> **Branding:** Original NoteSync V2 visual identity and assets (dark rounded three-column layout; no Google or NotebookLM logos/assets).

---

## 1. Tech Stack & Justification

| Layer | Choice | Justification |
|---|---|---|
| **Backend** | **Node.js 24 + TypeScript + Fastify** | Matches the local runtime (`node v24.16.0`), shares TypeScript types/Zod schemas directly with the React frontend, has native fast SSE/WebSocket streaming, and pairs cleanly with `@google/genai` (>= 3.8.0). |
| **Frontend** | **React 19 + TypeScript + Vite + Tailwind CSS** | Fast dev/build, strict typing, dark three-column responsive layout, React Flow (Mind Map), IndexedDB (offline lecture chunk buffer), MediaRecorder + Screen Wake Lock + Web Audio level meter. |
| **Database & ORM** | **SQLite** via **Prisma** (PostgreSQL-ready) | Zero-config local dev with trivial switch to Postgres in production via `DATABASE_URL`. |
| **Vector Store** | **Abstracted `VectorStore` interface** (`sqlite-vec` default, `pgvector` / Chroma swappable) | Keeps embeddings local and simple for single-node deploys while scaling cleanly to Postgres/pgvector. |
| **File & Temp Storage** | **Abstracted `BlobStore` interface** (encrypted local disk default, S3 swappable) | Supports AES-256-GCM encrypted ephemeral storage for raw audio chunks, board photos, and staged outputs with deterministic deletion and orphan sweeping. |
| **Job Queue** | **DB-backed async worker** (abstracted `JobQueue`, Redis/BullMQ-ready) | Avoids requiring Redis in dev/single-container deployments while supporting retries, exponential backoff, progress updates, cancellation, and SSE streaming. |
| **AI Provider Router** | **Server Gemini + BYOK + Local GPU Mode** | Unified router supporting: (1) Server `.env` `GEMINI_API_KEY`, (2) encrypted per-user **BYOK** (Gemini, OpenRouter, or any OpenAI-compatible key/base URL), and (3) **Local Model Mode** (Ollama / LM Studio / OpenAI-compatible local server) with hardware GPU/VRAM detection, model recommendations, and optional Ollama pull/status. Supports per-task routing (e.g., local model for quizzes/flashcards/summaries, Gemini for STT/TTS/image/video). |
| **Media & Export** | **ffmpeg**, `pdf-parse`/`pdfjs`, Tesseract/Gemini Vision OCR, `mammoth`/`docx`, `pptxgenjs`, `archiver` (ZIP), `pdfkit`/Playwright (PDF) | Covers document ingestion, narrated-slide & Veo/Omni video assembly, PPTX/DOCX/PDF/Anki/CSV/PNG/SVG exports, and ZIP fallback when Google Drive isn't connected. |
| **Auth & Security** | Email/password (Argon2id + HTTP-only sessions/JWT) + Google OAuth (`drive.file` narrow scope) | Multi-user isolation, encrypted Drive refresh tokens & BYOK API keys (AES-256-GCM), strict prompt-injection isolation, content-scrubbed logging (Pino redaction). |
| **Testing** | **Vitest** + Supertest + mocked Gemini & Drive adapters | Fast unit/integration tests for ingestion, retrieval, citations, Studio generators, Drive upload retries, provider routing, and zero-retention deletion guarantees. |

### Configurable AI Models (`.env` — never hardcoded)

Checked against current Gemini API docs (`@google/genai >= 3.8.0`):

```env
CHAT_MODEL=gemini-4-hydrogen            # Alternatives: gemini-4-neon, gemini-4-carbon, gemini-3.5-flash-lite
EMBED_MODEL=gemini-embedding-2          # Multimodal (text/image/audio/video/docs); alt: gemini-embedding-001
TRANSCRIBE_MODEL=gemini-transcribe-1    # v1beta, up to 8h, 93 languages, word timestamps, diarization <=15m
TTS_MODEL=gemini-3.8-flash-tts          # Multi-speaker expressive TTS; alt: gemini-3.8-flash-lite-tts
IMAGE_MODEL=gemini-nano-banana-3        # Paid tier, 1K/2K/4K/8K, layered SVG; alt: gemini-nano-banana-2.1
VIDEO_MODEL=gemini-omni-1.2-flash       # 3s–15s clips, transitions, extensions, ref-guided
DEEP_RESEARCH_AGENT=deep-research-preview-04-2026  # v1beta, background=true
```

> **Note on Google API retention:** All server calls to the Gemini API use `store: false` on Interactions where supported (omitting server-side history retention) and delete any Files API uploads immediately after processing. Note that standard paid Gemini API calls do **not** train Google models, but Google may temporarily retain API payloads for abuse monitoring (up to 55 days on the standard paid Developer API; grounding retains query logs separately). Both the README and the in-app Privacy page state this accurately—we never claim audio "never leaves" the user's control.

---

## 2. Folder Structure

```text
notesync-v2/
├── docker-compose.yml
├── Dockerfile
├── .env.example
├── README.md
├── ARCHITECTURE.md
├── package.json                  # npm workspaces root
├── packages/
│   └── shared/                   # Shared TS types, Zod schemas, enums, citation/retention contracts
│       └── src/
│           ├── models.ts
│           ├── studio.ts
│           ├── lecture.ts
│           ├── drive.ts
│           └── api.ts
├── apps/
│   ├── api/                      # Fastify + TypeScript backend
│   │   ├── prisma/
│   │   │   └── schema.prisma
│   │   └── src/
│   │       ├── server.ts
│   │       ├── config/           # Env validation, model defaults, limits, crypto key loading
│   │       ├── lib/
│   │       │   ├── crypto.ts     # AES-256-GCM helpers for tokens & encrypted temp files
│   │       │   ├── logger.ts     # Pino logger with strict transcript/prompt/token redaction
│   │       │   ├── gemini.ts     # @google/genai client wrapper, retries/backoff, token/cost meter
│   │       │   ├── blobStore.ts  # LocalEncryptedBlobStore (+ S3 interface)
│   │       │   ├── vectorStore.ts# SqliteVecStore (+ PgVector/Chroma interface)
│   │       │   └── security.ts   # Sanitization, prompt-injection delimiters, URL SSRF guards
│   │       ├── modules/
│   │       │   ├── auth/         # Email/password, Google login, Drive OAuth (`drive.file`), revoke
│   │       │   ├── notebooks/    # CRUD, duplicate, settings, retention policy, usage stats
│   │       │   ├── sources/      # Upload, URL, YouTube, pasted text, Drive import (flag), board photos
│   │       │   ├── ingestion/    # Extractors (PDF/OCR/DOCX/PPTX/EPUB/CSV/AV), chunker, embedder
│   │       │   ├── chat/         # Grounded RAG, full-context fast path, streaming SSE, citations
│   │       │   ├── notes/        # CRUD, save-from-chat, convert-note-to-source
│   │       │   ├── research/     # Fast search + Deep Research agent orchestration
│   │       │   ├── studio/       # Generators: Audio, Video (A/B), Slides, MindMap, Reports,
│   │       │   │                 #   Flashcards, Quiz, Infographic, Sites, Comics
│   │       │   ├── lectures/     # Recording session lifecycle, chunk upload, live STT, boundary stitch,
│   │       │   │                 #   auto-extractions (terms, timeline, homework, student Qs)
│   │       │   ├── drive/        # Folder sync, resumable upload with retry, manifest, ZIP fallback
│   │       │   ├── privacy/      # Zero-retention cleanup worker, orphan sweeper, deletion logs, purge-all
│   │       │   └── sharing/      # Drive link handoff + optional in-app share links (retention > 0 only)
│   │       ├── queue/            # DB-backed job runner + SSE progress emitter
│   │       └── tests/            # Vitest suite (ingestion, RAG, citations, studio, Drive, zero-retention)
│   └── web/                      # React + Vite + Tailwind frontend
│       └── src/
│           ├── app/              # Router, auth guard, theme/i18n/settings providers
│           ├── components/
│           │   ├── layout/       # Header, 3-column collapsible shell
│           │   ├── sources/      # Dropzone, web/Drive search, source viewer w/ citation highlight
│           │   ├── chat/         # Starter cards, streaming markdown, citation chips, settings popover
│           │   ├── studio/       # Tile grid, Indian-language Audio banner, artifact list, viewers
│           │   │                 #   (Audio/Video/Slide/MindMap/Report/Flashcard/Quiz/Comic/Site/Boards)
│           │   ├── lecture/      # Consent gate, mic check, Wake Lock recorder, IndexedDB chunk queue,
│           │   │                 #   live transcript toggle, Finish/Processing modal
│           │   ├── camera/       # Camera capture (`getUserMedia` + file fallback), crop/perspective/glare cleanup
│           │   ├── drive/        # Drive connect/disconnect, per-file upload progress, retry, ZIP fallback
│           │   └── settings/     # Theme, language, models, retention mode, API usage, Privacy page
│           ├── lib/              # API client, SSE hook, IndexedDB offline store, image cleanup canvas
│           └── tests/
```

---

## 3. Database Schema (Prisma / SQLite, Postgres-ready)

> **Zero-retention invariant:** Raw audio chunks and board photos are **never** stored in the DB (only encrypted temp blob keys until deletion). When `retentionMode = "zero"` completes Drive export, content columns (`transcript`, `extractedText`, `chunkText`, `artifactContent`) are purged/wiped and only minimal metadata rows remain.

| Model | Key Fields | Purpose |
|---|---|---|
| `User` | `id`, `email`, `passwordHash?`, `name`, `avatarUrl?`, `googleSub?`, `createdAt` | Multi-user accounts |
| `Session` | `id`, `userId`, `tokenHash`, `expiresAt` | Server-side session auth |
| `UserSettings` | `userId`, `theme`, `defaultLanguage`, `chatModel?`, `embedModel?`, `ttsModel?`, `imageModel?`, `videoModel?`, `retentionMode` (`zero` \| `days`), `retentionDays`, `driveUploadMode` (`auto` \| `manual`), `driveUploadTypesJson`, `recordingConsentAcceptedAt?` | Preferences & privacy defaults |
| `UserProviderConfig` | `id`, `userId`, `provider` (`gemini` \| `openrouter` \| `openai_compatible` \| `ollama`), `label`, `baseUrl?`, `encryptedApiKey?` (AES-256-GCM), `keyHint?` (masked), `enabled`, `defaultChatModel?`, `defaultEmbedModel?`, `taskRoutesJson` (e.g. `{ quiz: "ollama", flashcards: "ollama", chat: "gemini" }`), `lastTestedAt?`, `lastTestOk?`, `createdAt`, `updatedAt` | Encrypted BYOK keys & local GPU model routing |
| `DriveConnection` | `id`, `userId`, `googleEmail`, `encryptedRefreshToken` (AES-256-GCM), `scope`, `rootFolderId?`, `connectedAt`, `revokedAt?` | Narrow-scope `drive.file` token storage |
| `Notebook` | `id`, `ownerId`, `title`, `type` (`standard` \| `lecture`), `lectureDate?`, `timezone?`, `durationSec?`, `languagesJson?`, `retentionMode`, `expiresAt?`, `driveFolderId?`, `driveFolderUrl?`, `contentPurgedAt?`, `chatConfigJson`, `createdAt`, `updatedAt` | Minimal metadata survives zero-retention purge |
| `Source` | `id`, `notebookId`, `type` (`pdf` \| `docx` \| `pptx` \| `txt` \| `md` \| `csv` \| `epub` \| `image` \| `audio` \| `video` \| `url` \| `youtube` \| `drive` \| `text` \| `research` \| `lecture_transcript` \| `board_photo`), `title`, `selected`, `status`, `blobKey?` (nulled after purge), `summary?`, `topicsJson?`, `wordCount?`, `mimeType?`, `lectureTimestampSec?`, `extractedText?` (nulled on purge), `error?`, `createdAt`, `purgedAt?` | Tracks notebook sources & board snapshots |
| `SourceChunk` | `id`, `sourceId`, `notebookId`, `chunkIndex`, `content?` (nulled on purge), `tokenCount`, `pageNumber?`, `startSec?`, `endSec?`, `heading?`, `embeddingRef?` | Grounded RAG & citation lookup |
| `Note` | `id`, `notebookId`, `title`, `content?` (nulled on purge), `sourceId?` (if promoted), `createdAt`, `updatedAt` | User & saved-answer notes |
| `ChatMessage` | `id`, `notebookId`, `role` (`user` \| `assistant`), `content?` (nulled on purge), `citationsJson?`, `followUpsJson?`, `usageId?`, `createdAt` | Grounded chat history |
| `StudioArtifact` | `id`, `notebookId`, `type` (`audio` \| `video` \| `slides` \| `mind_map` \| `report` \| `flashcards` \| `quiz` \| `infographic` \| `site` \| `comic`), `subtype?`, `title`, `status` (`queued` \| `generating` \| `ready` \| `failed` \| `purged`), `optionsJson`, `blobKeysJson?` (nulled on purge), `contentJson?` (nulled on purge), `driveFileIdsJson?`, `error?`, `createdAt`, `purgedAt?` | Generated Studio items |
| `LectureSession` | `id`, `notebookId`, `ownerId`, `title`, `status` (`recording` \| `finishing` \| `processing` \| `ready` \| `failed` \| `purged`), `startedAt`, `endedAt?`, `timezone`, `durationSec`, `expectedChunks`, `stitchStatus`, `extractionsJson?` (terms, timeline, homework, student Qs), `autoPackagesJson`, `consentConfirmedAt` | Tracks live recording & Finish pipeline |
| `LectureChunk` | `id`, `lectureSessionId`, `sequence`, `startOffsetSec`, `durationSec`, `overlapSec`, `tempBlobKey?` (nulled immediately after STT), `status` (`uploading` \| `transcribing` \| `transcribed` \| `audio_deleted` \| `failed`), `transcriptText?` (nulled on purge), `language?`, `retries`, `audioExpiresAt`, `audioDeletedAt?`, `error?` | Ephemeral chunk tracking + 24h TTL |
| `DriveExport` | `id`, `notebookId`, `status` (`pending` \| `uploading` \| `completed` \| `partial_failed`), `folderId?`, `folderUrl?`, `folderName`, `startedAt`, `completedAt?` | Per-lecture/notebook Drive sync |
| `DriveExportFile` | `id`, `driveExportId`, `fileName`, `relativePath`, `artifactId?`, `sourceId?`, `mimeType`, `status` (`pending` \| `uploading` \| `uploaded` \| `failed`), `driveFileId?`, `resumableUri?`, `bytesUploaded`, `totalBytes`, `retries`, `error?` | Per-file resumable upload state |
| `Job` | `id`, `notebookId?`, `userId`, `type`, `status` (`queued` \| `running` \| `completed` \| `failed` \| `cancelled`), `progress` (0–100), `stage?`, `payloadJson` (IDs only, no raw content), `resultJson?`, `attempts`, `maxAttempts`, `runAt`, `lockedAt?`, `error?`, `createdAt`, `updatedAt` | DB-backed async queue |
| `UsageRecord` | `id`, `userId`, `notebookId?`, `operation`, `model`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `createdAt` | Token/cost display per notebook |
| `ShareLink` | `id`, `notebookId`, `artifactId?`, `tokenHash`, `role` (`viewer` \| `editor`), `expiresAt?`, `revokedAt?` | **Only allowed when `retentionMode = "days"`** |
| `DeletionLog` | `id`, `entityType` (`audio_chunk` \| `board_photo` \| `source` \| `artifact` \| `notebook` \| `orphan_blob`), `entityId`, `notebookId?`, `reason` (`stt_complete` \| `drive_exported` \| `ttl_24h` \| `retention_expired` \| `user_purge`), `deletedAt` | **Content-free** verifiable deletion audit log |

---

## 4. API Routes

All routes under `/api/v1`, authenticated via session cookie (except `/auth/*`, `/health`, and public non-zero-retention `/share/:token`).

### Auth & Settings
- `POST /auth/register` | `POST /auth/login` | `POST /auth/logout` | `GET /auth/me`
- `GET /auth/google/start` | `GET /auth/google/callback` (user login)
- `GET /auth/drive/start` | `GET /auth/drive/callback` (incremental OAuth with **`https://www.googleapis.com/auth/drive.file`**)
- `POST /auth/drive/disconnect` (revokes token at Google & deletes encrypted token)
- `GET /settings` | `PATCH /settings` (theme, language, models, retention mode/days, Drive upload mode/file types)
- `GET /providers` | `PUT /providers/:provider` (save BYOK Gemini / OpenRouter / custom OpenAI-compat / Ollama config) | `DELETE /providers/:id` | `POST /providers/test` (connection check) | `PATCH /providers/routing` (per-task routing: chat, summary, quiz, flashcards, report, embed)
- `GET /providers/hardware` (detects GPU, VRAM, RAM, OS, Ollama reachability & installed models, recommends downloadable local models) | `POST /providers/local/pull` (streams Ollama model pull progress over SSE)
- `GET /usage` (token & cost breakdown per user / notebook)
- `GET /privacy/policy-meta` | `GET /privacy/deletion-logs` (IDs & timestamps only)

### Notebooks, Notes & Sharing
- `GET /notebooks` (search/filter) | `POST /notebooks` | `GET /notebooks/:id` | `PATCH /notebooks/:id` | `DELETE /notebooks/:id` | `POST /notebooks/:id/duplicate`
- `POST /notebooks/:id/purge` ("Delete everything now" — wipes content, temp blobs, vectors, and artifacts immediately)
- `GET /notebooks/:id/notes` | `POST /notebooks/:id/notes` | `PATCH /notes/:id` | `DELETE /notes/:id` | `POST /notes/:id/promote-to-source`
- `POST /notebooks/:id/share` | `DELETE /share/:shareId` | `GET /share/:token`  
  *(Returns `409 Conflict` if `retentionMode === "zero"`, directing the user to Drive's native sharing URL.)*

### Sources & Research
- `GET /notebooks/:id/sources` | `PATCH /sources/:id` (rename, toggle `selected`, correct board OCR text) | `DELETE /sources/:id`
- `GET /sources/:id/view` (parsed text + page/timestamp anchors for citation highlighting)
- `POST /notebooks/:id/sources/upload` (multipart: PDF, DOCX, PPTX, TXT, MD, CSV, EPUB, image, audio, video)
- `POST /notebooks/:id/sources/url` | `POST /notebooks/:id/sources/youtube` | `POST /notebooks/:id/sources/text`
- `POST /notebooks/:id/sources/board-photo` (outside or inside lecture; optional `lectureTimestampSec`)
- `POST /notebooks/:id/sources/drive-import` (behind `ENABLE_DRIVE_IMPORT` feature flag)
- `POST /notebooks/:id/research/fast` (returns candidate pages to selectively import)
- `POST /notebooks/:id/research/deep` (starts background Deep Research agent job; imports cited report + sources)

### Chat (Grounded RAG)
- `GET /notebooks/:id/chat` | `DELETE /notebooks/:id/chat` (clear history)
- `POST /notebooks/:id/chat/stream` (SSE stream: tokens, structured citations `{ sourceId, chunkId, pageNumber, startSec, endSec, quote }`, follow-up suggestions, usage)

### Studio & Jobs
- `GET /notebooks/:id/studio` | `GET /studio/:artifactId` | `PATCH /studio/:artifactId` | `DELETE /studio/:artifactId`
- `POST /notebooks/:id/studio/:type/generate` (customize prompt, length, language, tone, video mode A/B, infographic orientation/style, etc.)
- `POST /studio/:artifactId/regenerate` | `GET /studio/:artifactId/download`
- `POST /studio/:artifactId/interactive` (optional Audio Overview mid-playback Q&A)
- `GET /jobs/:jobId` | `POST /jobs/:jobId/cancel` | `GET /events/stream?notebookId=...` (SSE progress for ingestion, research, lecture, studio, and Drive upload jobs)

### Lecture Mode & Board Snapshots
- `POST /lectures` (create session; requires `consentConfirmed: true`)
- `GET /lectures/:id` | `PATCH /lectures/:id` (edit title / auto-package ticks)
- `POST /lectures/:id/chunks` (multipart chunk upload with `sequence`, `startOffsetSec`, `durationSec`, `overlapSec`)
- `POST /lectures/:id/board-photos` (camera capture stamped with `lectureTimestampSec`)
- `GET /lectures/:id/transcript` (live stitched transcript chunks)
- `POST /lectures/:id/finish` (stitch boundary overlaps → create/finalize notebook → enqueue selected Studio & extraction jobs → auto-upload if enabled)
- `GET /notebooks/:id/board-snapshots` | `PATCH /board-snapshots/:id` (correct OCR text before regenerating)

### Google Drive Export & ZIP Fallback
- `GET /notebooks/:id/drive-export` (per-file status + Drive folder link)
- `POST /notebooks/:id/drive-export` (manual "Save to Drive" trigger)
- `POST /notebooks/:id/drive-export/retry` ("Retry failed uploads")
- `GET /notebooks/:id/export-zip` (same folder structure as Drive, for users without Drive connected)

---

## 5. Job Flow & Data-Flow Diagrams

### 5.1 End-to-End Lecture Pipeline (with Zero-Retention Lifecycle)

```mermaid
flowchart LR
    A["Browser Recorder\n(MediaRecorder + Wake Lock\n+ IndexedDB backup)"] -->|"30–60s chunks\n(offline queue & retry)"| B["API: POST /lectures/:id/chunks\n(AES-256-GCM temp blob)"]
    B --> C["STT Job\n(gemini-transcribe-1,\nv1beta, auto/mixed lang)"]
    C -->|"Success"| D["IMMEDIATE DELETE\nraw audio chunk\n+ DeletionLog(id, ts)"]
    C -->|"Failure (retry <= 24h)"| E["Retain temp blob\nmax 24h, then purge"]
    D --> F["Finish: Stitch Transcript\n(dedupe overlap boundaries,\noptional speaker labels)"]

    CAM["Camera Capture\n(getUserMedia / file fallback\ncrop, perspective, glare fix)"] -->|"timestamped photo"| OCR["Board OCR Job\n(Gemini Vision:\ntext, handwriting, LaTeX, diagrams)"]
    OCR --> F

    F --> G["Auto-Extractions +\nSelected Studio Jobs\n(Summary, Guide, Slides, Cards,\nQuiz, MindMap, Audio, etc.)"]
    G --> H{"Drive Connected?\n& Upload Mode"}
    H -->|"Auto / Manual\nSave to Drive"| I["Resumable Drive Upload\n(`drive.file` scope)\nLecture Notes/{Title - YYYY-MM-DD HH-mm}/"]
    H -->|"Not connected"| Z["ZIP Download Fallback\n(same folder structure)"]

    I -->|"ALL files succeeded"| J{"Retention Mode"}
    I -->|"Partial failure"| K["KEEP data until\nRetry succeeds\n(never lose user work)"]
    K -->|"Retry succeeds"| J

    J -->|"Zero retention (default)"| L["DELETE outputs, transcript,\nboard photos & text, chunks\nKeep minimal metadata +\nDrive folder ID + DeletionLog"]
    J -->|"Keep N days"| M["Delete raw audio & photos now;\nschedule auto-purge at expiresAt"]
```

### 5.2 Standard Notebook Ingestion, RAG Chat & Studio Flow

```mermaid
flowchart TD
    IN["Sources\n(PDF/DOCX/PPTX/EPUB/CSV/AV/URL/\nYouTube/Text/Board Photo/Research)"] --> EX["Extractor + OCR/STT\n(prompt-injection wrapped)"]
    EX --> CH["Chunker (500–1000 tokens,\noverlap, page/timestamp meta)"]
    CH --> EM["Embedder (gemini-embedding-2)\n→ VectorStore + SourceChunk"]
    CH --> SM["Auto Summary & Key Topics"]

    Q["User Question\n(selected source IDs)"] --> RET{"Fits in context?"}
    RET -->|"Yes (small notebook)"| FULL["Full-text grounded prompt"]
    RET -->|"No"| VEC["Vector Top-K retrieval"]
    FULL --> LLM["CHAT_MODEL (gemini-4-hydrogen)\nSSE stream + structured citations"]
    VEC --> LLM
    LLM --> UI["Answer w/ clickable citation chips\n→ Source viewer highlight\n→ Save to Note"]

    SM --> ST["Studio Job Queue\n(Audio, Video A/B, Slides, MindMap,\nReports, Flashcards, Quiz, Infographic,\nSites, Comics)"]
    ST -->|"SSE progress"| UI
```

---

## 6. Key Privacy & Security Controls

1. **Zero-retention deletion guarantees:**
   - Audio chunk deleted immediately after `transcription === ok` (or after 24h TTL if permanently failed).
   - Board photos deleted after OCR + Drive upload succeed (never kept long term even in `N-day` mode).
   - Generated outputs, transcripts, extracted text, chunks, vectors, and chat messages deleted after verified Drive upload in `zero` mode (kept intact if Drive upload fails midway, until retry succeeds).
   - Scheduled **Cleanup Worker** sweeps orphaned temp blobs > 24h and expired `N-day` notebooks, emitting content-free `DeletionLog` entries.
   - Manual **"Delete everything now"** endpoint purges a notebook/lecture on demand.
2. **Encryption:** TLS in transit (deployment reverse proxy), AES-256-GCM at rest for Drive refresh tokens and temp files (`ENCRYPTION_KEY` from env/secrets manager).
3. **Log scrubbing:** Pino redact rules + custom scrubber guarantee audio bytes, transcripts, prompts, OCR text, API keys, and OAuth tokens never hit logs or error payloads.
4. **Prompt-injection defense:** All uploaded/fetched/OCR content is wrapped as untrusted data blocks with explicit system instructions forbidding instruction-following from source text. URL fetcher enforces SSRF checks (blocking private IPs/metadata endpoints).
5. **Sharing rule:** Drive-exported items are shared via Google Drive's native sharing permissions. In-app share links are disabled in `zero` retention mode and only enabled when the user explicitly opts into `N-day` retention.
6. **Compliance notice:** Mandatory pre-recording consent checkbox ("Make sure everyone present knows this lecture is being recorded"), accurate Gemini API processing disclosure, student-voice parity, and deployment checklist noting local consent/privacy laws (e.g., GDPR, India's DPDP Act, institutional policies).

---

## 7. Milestone Plan (11 Milestones)

1. **Auth, Notebooks & Source Ingestion** — Monorepo setup, Prisma schema, auth (email/pw + Google login), 3-column NotebookLM-style dark UI, notebooks CRUD, full file/URL/YouTube/text ingestion, chunking, embeddings, auto-summary.
2. **Grounded RAG Chat & Citations** — Full-context + vector retrieval, SSE streaming chat, inline numbered citation chips with source highlight viewer, chat customization, follow-ups, conversation history.
3. **Notes & Core Studio Framework** — Notes CRUD, promote-to-source, DB job queue + SSE progress, Studio tile grid, Reports (all 6 templates + DOCX/PDF/MD), Flashcards (flip, SR, CSV/Anki), Quiz (hints, citations, retry-missed), Mind Map (React Flow, PNG/SVG).
4. **Audio Overview (Multilingual TTS)** — Two-host scripts (Deep Dive/Brief/Critique/Debate, short/default/long), English + 9 Indian languages, multi-speaker `gemini-3.8-flash-tts`, player with speed/transcript/download, optional interactive mode.
5. **Slide Deck, Infographic, Sites & Comics** — PPTX/PDF deck + speaker notes, `gemini-nano-banana-3` infographics, live-preview single-page Sites + HTML export, character-consistent paged Comics + PDF/image export.
6. **Video Overview (Both Modes)** — Mode A (narrated slides + TTS + ffmpeg MP4), Mode B (`gemini-omni-1.2-flash` storyboard clips + TTS + ffmpeg with cost/time warning dialog), player/transcript/download.
7. **Deep Research, Sharing & Polish** — Fast web search + `deep-research-preview-04-2026` agent, optional in-app sharing (retention mode > 0 only), Settings/usage dashboard, responsive/a11y pass, Dockerfile & docker-compose.
8. **Lecture Mode (Recording & Chunked Transcription)** — Consent gate, mic check, Screen Wake Lock, big-button mobile/desktop recorder, IndexedDB 30–60s chunk queue + offline recovery, live STT (`gemini-transcribe-1`), boundary stitching, auto-extractions (terms, timeline, homework, student Qs), Finish flow with package ticks.
9. **Board / Slide Photo Capture & Vision Processing** — Camera modal (`getUserMedia` + `capture="environment"` fallback), timestamp stamping, canvas cleanup (crop, perspective, contrast/glare), Gemini Vision OCR (handwriting, LaTeX, diagram descriptions), Board snapshots gallery with edit-and-regenerate.
10. **Google Drive OAuth & Folder Export** — Narrow `drive.file` OAuth, encrypted refresh token, disconnect/revoke, `Lecture Notes/{Title - YYYY-MM-DD HH-mm}/` layout, sanitized/deduped names, resumable uploads w/ retry, auto vs. manual mode, file-type picker, "Open in Drive" link, ZIP fallback.
11. **Zero-Retention Cleanup System & Tests** — Immediate post-STT audio deletion, post-Drive content purge, retention-mode TTL sweeper, orphan >24h blob sweeper, content-free `DeletionLog`, "Delete everything now", Privacy page, and automated Vitest verification for (a) audio gone after STT, (b) minimal metadata only after Drive upload, (c) zero transcript leakage in logs, and (d) data preserved on mid-upload failure then deleted on retry success.

---

## 8. Open Questions Before Coding

1. **Vector store default:** Start with `sqlite-vec` (zero external services, single SQLite file) — OK?
2. **Drive OAuth credentials:** Do you want to configure Google OAuth client ID/secret later and develop against a mocked Drive adapter until you drop credentials into `.env`?
3. **FFmpeg & Video Mode B:** Should Milestone 1 include a check/fallback note if `ffmpeg` is not installed locally on Windows (Docker image will always bundle `ffmpeg`)?
