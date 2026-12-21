# Notesync v2 >

# Project: Build a full NotebookLM clone powered by the Gemini API

Build a complete, working web app that replicates Google's NotebookLM (the "Gemini Notebook" UI), using the Gemini API for all AI features. I will supply a GEMINI_API_KEY. Do not build a basic demo. Every feature below is required.

## Tech stack
- Backend: Node.js (TypeScript) with Fastify or Express, or Python with FastAPI. Choose one and justify it briefly.
- Frontend: React + TypeScript + Tailwind. Dark theme by default, matching the NotebookLM look: rounded dark panels, three-column layout.
- Database: SQLite for metadata (Postgres-ready through an ORM such as Prisma or SQLAlchemy). A vector store for embeddings (sqlite-vec, pgvector or Chroma). File storage on local disk, with an interface that can be swapped for S3.
- Job queue for long tasks (BullMQ or Celery, or a simple DB-backed worker). Stream progress to the UI over SSE or WebSocket.
- The API key lives only on the server in a .env file. It is never sent to the browser.
- All model names are configurable in .env (CHAT_MODEL, EMBED_MODEL, TTS_MODEL, IMAGE_MODEL, VIDEO_MODEL). Default to the latest Gemini models available. Check the current Gemini API docs for exact model IDs and do not hardcode old ones.
- Provide a Dockerfile and docker-compose.yml, plus a README with setup steps.

## UI layout (three columns, as in the screenshot)
1. **Header**: editable notebook title ("Untitled notebook"), Create notebook, Share, a three-dot menu (rename, delete, duplicate), Settings, and a user avatar menu.
2. **Left panel, Sources**:
   - "Add sources" and "Create note" buttons.
   - A "Search the web for new sources" box with a Web or Drive dropdown and a "Fast research" or "Deep research" dropdown. Fast research returns a list of relevant pages to add. Deep research runs a multi-step agent that produces a cited report and imports its sources.
   - Source list with checkboxes to include or exclude each source from the chat, plus rename, delete and "view source" with highlighted citations.
   - Empty state: "Drop sources here", with drag-and-drop upload.
   - Collapse button.
3. **Center panel, Chat**:
   - Empty state: "Let's start your notebook..." with three starter cards (Learn about a new topic, Create something new, Make progress on a project). Each card starts a guided prompt flow.
   - Chat input "Ask a question or create something", with a source counter ("0 sources"), a send button and a settings icon. The settings icon opens chat customization: conversational style, response length, and a custom persona or goal.
   - Streaming answers with **inline numbered citations**. Clicking a citation opens the source and highlights the exact passage.
   - Suggested follow-up questions, and a "Save to note" button on every answer.
   - Footer: "Gemini Notebook can make mistakes, so double-check it."
4. **Right panel, Studio**: a grid of output tiles, with a collapse button.
   - A banner at the top: "Create an Audio Overview in: हिन्दी, বাংলা, ગુજરાતી, ಕನ್ನಡ, മലയാളം, मराठी, ਪੰਜਾਬੀ, தமிழ், తెలుగు".
   - Tiles: Audio Overview, Slide deck, Video Overview, Mind Map, Reports, Flashcards, Quiz, Infographic, Sites, Comics.
   - Below the tiles: a list of generated items with status (generating, ready, failed), rename, download, share and delete. Empty state: "Things you create will land here".

## Source ingestion (all required)
- Upload: PDF (with OCR fallback for scanned pages), DOCX, PPTX, TXT, MD, CSV, EPUB, images (OCR or vision), audio (MP3, WAV, M4A, transcribed with Gemini), video files.
- Website URL: fetch, extract readable text and store it.
- YouTube URL: fetch the transcript, with an audio-transcription fallback.
- Google Docs, Slides and Drive: OAuth import (optional module, behind a feature flag).
- Pasted text.
- Web search results from the Fast and Deep research flows.
- Per-source auto-generated summary and key topics.
- Pipeline: extract text, split into chunks of about 500 to 1000 tokens with overlap, embed, store the page or timestamp metadata needed for citations.
- Limits configurable in .env (for example 50 sources per notebook and 500k words per source).

## Chat (grounded RAG)
- Retrieval over the selected sources. For notebooks small enough to fit in the model's context, optionally pass the full text instead.
- The answer must be grounded in the sources. Every claim carries a citation, and the model says so when the sources don't cover the question.
- Return structured citations (source id, chunk id, page or timestamp, quoted span), and render them as clickable chips.
- Conversation history per notebook, with the option to clear it.
- Notes: save answers as notes, create blank notes, and convert a note into a source.

## Studio features
Each one is a background job that reads the selected sources and stores its result. Provide regenerate, customize-before-generate (a focus prompt, length, language and tone) and download for each.

1. **Audio Overview**
   - Gemini writes a two-host conversational script, then Gemini TTS with multi-speaker voices renders it into audio.
   - Formats: Deep Dive, Brief, Critique, Debate. Length options: short, default, long.
   - Languages include English plus the nine Indian languages in the banner (Hindi, Bengali, Gujarati, Kannada, Malayalam, Marathi, Punjabi, Tamil, Telugu), selectable per overview.
   - Audio player with speed control, a transcript view and a download button.
   - Optional "Interactive mode", where the user can ask a question mid-playback.
2. **Video Overview** (support both modes with a toggle in the customize dialog)
   - Mode A, narrated slides: Gemini writes a script and a slide plan, generates slide images, renders the narration with TTS, and assembles an MP4 with ffmpeg.
   - Mode B, AI-generated video: Gemini writes a scene-by-scene storyboard, a Veo-class video model generates each clip, and the clips are stitched with the TTS narration through ffmpeg. Show cost and time warnings before starting.
   - Video player, download and transcript.
3. **Slide deck**: a structured outline from Gemini, then a themed deck with images and speaker notes. Export to PPTX (python-pptx or pptxgenjs) and PDF, with an in-app slide viewer.
4. **Mind Map**: Gemini returns a hierarchical JSON of the topics. Render it as an interactive, expandable and zoomable graph (React Flow or D3). Clicking a node asks a chat question about it. Export as PNG and SVG.
5. **Reports**: templates for Briefing doc, Study guide, Blog post, FAQ, Timeline and Custom. The output is cited Markdown, rendered in the app, with export to DOCX, PDF and MD.
6. **Flashcards**: generated card sets with a flip UI, keyboard shortcuts, "got it / missed it" tracking, shuffle, and a spaced-repetition mode. Export to CSV and Anki.
7. **Quiz**: multiple-choice questions with hints, answer explanations that cite the sources, scoring, retry-missed and difficulty or count options.
8. **Infographic**: Gemini plans the layout and key facts, then a Gemini image model renders it. Options for orientation and style. Download as PNG.
9. **Sites**: generate a single-page website that summarizes the notebook. Show a live preview, an HTML export and a one-click publish to a shareable URL.
10. **Comics**: Gemini writes a panel-by-panel script, then image generation renders each panel with consistent characters (reuse a character description and seed or reference images). Output is a paged comic viewer with speech bubbles, downloadable as PDF or images.

## Sharing, accounts and settings
- Auth: email/password plus Google OAuth. Multi-user, with notebooks private by default.
- Share a notebook by link with viewer or editor roles, and share individual Studio outputs.
- Settings: theme, default output language, default models, and API usage and cost display per notebook.
- Notebook list home page: grid of notebooks with Create notebook, search, rename and delete.

## Non-functional requirements
- Streaming responses for chat. Progress indicators for every generation job.
- Rate-limit handling and retries with backoff for Gemini API errors, and clear error messages in the UI.
- Token and cost tracking per request, stored in the DB.
- Input sanitization. Treat uploaded and fetched content as untrusted, so prompt-injection text in a source must never be followed as an instruction.
- Responsive layout (the side panels collapse on small screens), keyboard accessibility and ARIA labels.
- Tests for ingestion, retrieval, citation mapping and each Studio generator, including mocked Gemini responses.

## Deliverables and process
1. A short architecture document first: folder structure, DB schema, API routes, job flow and a data-flow diagram. Wait for my approval before coding.
2. Build in milestones: (1) auth, notebooks and source ingestion, (2) RAG chat with citations, (3) notes and the Studio framework with Reports, Flashcards, Quiz and Mind Map, (4) Audio Overview with multilingual TTS, (5) Slide deck, Infographic, Sites and Comics, (6) Video Overview in both modes, (7) deep research, sharing and polish.
3. After each milestone, give a demo script and the commands to run it.
4. Final output: the full source code, .env.example, Docker setup and README.

# ADDENDUM: Lecture Mode, Board Photo Capture, and Drive-Based Zero-Retention Storage

These features are required additions to the NotebookLM clone spec. Where this addendum conflicts with the earlier spec on storage, retention or sharing, this addendum wins.

## 1. Lecture Mode (live recording, up to 3+ hours)

A new top-level entry point on the notebook home page and inside any notebook: **"Record a lecture"**.

### Recording
- Uses the browser MediaRecorder API (mobile and desktop). Works with the screen locked or the tab in the background where the OS allows it. Use the Screen Wake Lock API to keep the screen on, and show a warning if the browser blocks it.
- Big, simple recording screen for a phone or laptop left on a table: a live timer, an input-level meter, a pause/resume button, and a prominent **Finish** button. Show a clear "Recording" indicator at all times.
- Record in 30-60 second chunks and save each chunk to IndexedDB on the device as it's recorded, so a crash, refresh or lost connection never loses the lecture. On reopening, offer "Resume or recover the unfinished recording".
- Upload the chunks to the server in the background while recording. If the network drops, queue the chunks and retry. Support a fully offline recording that uploads when the connection returns.
- Show a mic-check step before starting (a test level meter) and warn about low volume or silence detected for more than 60 seconds.
- A mandatory consent notice before the first recording: "Make sure everyone present knows this lecture is being recorded". The user must tick it before starting.

### Live transcription and processing
- Transcribe each chunk with the Gemini API as it arrives (speech to text with timestamps). Optionally detect the spoken language, including English and the Indian languages from the earlier spec, and handle mixed-language lectures (for example Hindi and English).
- Optional live transcript view on the recording screen. It can be hidden so the lecturer isn't distracted.
- Stitch the chunk transcripts into one timestamped transcript. Handle overlaps at the chunk boundaries so words aren't duplicated or dropped.
- Optional speaker labels (lecturer vs. student questions) if the model supports it reliably. Otherwise a single speaker.

### On Finish
- Show a final "Processing" screen with step-by-step progress.
- Create a new notebook named "{Lecture title} - {YYYY-MM-DD} {HH-mm}". The lecturer can edit the title before or after.
- Add the full transcript to the notebook as a source, along with any board photos (section 2).
- Auto-generate, as background jobs, a default package: Report (lecture summary and structured notes), Study guide, Flashcards, Quiz, Mind Map, Slide deck and Audio Overview. The lecturer can untick items before finishing, and Infographic, Comics, Sites and Video Overview are optional extras.
- Also extract automatically: key terms and definitions, a topic timeline with timestamps, action items or homework mentioned, and questions students asked.

## 2. Board / slide photo capture

- A **Camera** button on the recording screen, in the notebook source panel, and in the chat input. It opens the device camera (`getUserMedia`, falling back to a file input with `capture="environment"`).
- Capture multiple photos in one session. Each photo is stamped with the lecture timestamp at the moment it was taken, so it links to the transcript position.
- Image cleanup before processing: auto-crop to the board, perspective correction, contrast and glare reduction, and an option to retake.
- Processing with Gemini vision: OCR the text, recognize handwriting, equations (output LaTeX) and diagrams, and write a description of any diagram or figure.
- Each photo becomes a source in the notebook: the extracted text and the original image, linked to its timestamp. The summary and study materials use both the transcript and the board content, and a board photo can be cited in answers.
- A "Board snapshots" gallery in the Studio panel. Each snapshot shows its extracted text and lets the user correct it before regenerating.
- Photos can also be taken outside a lecture (for example a textbook page or a whiteboard in a regular notebook).

## 3. Google Drive export (the user's own storage)

The product's principle is that **the user's data lives in the user's own Drive**, not on our servers.

### Connection and permissions
- Google OAuth with the narrowest scope possible: `https://www.googleapis.com/auth/drive.file` (access only to files and folders the app creates). Do not request full Drive access.
- A one-time "Connect Google Drive" step in Settings and during the first lecture. The user can disconnect at any time, and disconnecting revokes the token.
- Store the refresh token encrypted at rest (AES-256-GCM with a key from the environment or a secrets manager). Never log tokens.

### Folder structure
- Create (or reuse) a root folder "Lecture Notes" in the user's Drive, then one subfolder per lecture:
  `Lecture Notes/{Lecture title} - {YYYY-MM-DD} {HH-mm}/`
  with these contents (only the items that were generated):
  - `Summary.pdf` and `Summary.docx` (and a native Google Doc if the user selects that option)
  - `Study Guide.pdf`
  - `Transcript.txt` and `Transcript.pdf` (with timestamps)
  - `Slides.pptx` and `Slides.pdf`
  - `Flashcards.csv` and an Anki export
  - `Quiz.pdf` and `Quiz.json`
  - `Mind Map.png` and `Mind Map.svg`
  - `Infographic.png`, `Comic.pdf` and `Site/` (if generated)
  - `Audio Overview.mp3` and `Video Overview.mp4` (if generated)
  - `Board Photos/` with the original photos, plus a `Board Notes.pdf` of the extracted text
  - `README.txt` with the lecture title, date, time, duration, languages and a list of the files
- Use the lecture's local date and time zone in the folder name. Sanitize characters that Drive or the OS rejects, and add a numeric suffix if the name already exists.
- Use resumable uploads for large files (videos, audio) with retry and backoff. Show per-file upload status in the UI, with a "Retry failed uploads" button.
- When everything is uploaded, show a "Open in Drive" link to the lecture folder.
- Option for **auto-upload** (everything goes to Drive as soon as it's generated) or **manual** (the user reviews, then taps "Save to Drive"). Let the user pick which file types are uploaded.
- If the user hasn't connected Drive, offer a ZIP download of the same folder structure as the fallback.

## 4. Privacy and zero-retention architecture (mandatory, overrides earlier storage rules)

The teacher's voice and personal content must not be stored on our servers after processing. Build this as a core design principle, not an afterthought:

1. **Raw audio is ephemeral.** Audio chunks are held only in temporary storage, are transcribed immediately, and are **deleted as soon as each chunk's transcription succeeds**. No raw audio remains after Finish. If transcription fails, retain the chunk only until a retry succeeds or for a maximum of 24 hours, then delete it.
2. **Board photos are ephemeral too.** They are deleted from our storage after OCR and processing and after the upload to Drive succeeds.
3. **Generated outputs are not kept long term.** After a successful Drive upload, delete the generated files, the transcript, the extracted board text and other lecture content from our servers, keeping only minimal metadata (lecture title, timestamp, the Drive folder ID, job status). The user can open the files from Drive.
4. **Retention setting** (in Settings, default "zero retention"): (a) Zero retention: delete everything after the Drive upload. (b) Keep processed text and outputs for N days for in-app Q&A, then auto-delete. Raw audio and photos are never kept in either mode.
5. **Verifiable deletion:** a background cleanup worker with a scheduled sweep for any orphaned temp files older than 24 hours, deletion logs without content (only IDs and timestamps), and a "Delete everything now" button in the lecture and notebook views.
6. **No secondary use:** audio and lecture content must never be used for analytics, logging, error reports or model training by us. Do not write transcripts, audio or prompts to application logs or error trackers (scrub them).
7. **Encryption** in transit (TLS) and at rest for any temporary storage.
8. **Third-party processing disclosure:** audio, images and text are sent to the Gemini API for transcription and generation. Use the paid API tier or configuration where the provider commits not to use the data for training, and check Google's current Gemini API data-retention terms. The README and the in-app privacy screen must state this accurately, including that Google may retain API data for a limited period under its own terms. Do not claim that the audio "never leaves" the user's control.
9. **Consent and compliance:** show the recording-consent notice (section 1), keep a privacy page describing what is stored and for how long, and structure the code so that student voices (if captured) are covered by the same rules. Note that recording laws vary by country and institution, and flag where the deployer needs to check their local requirements (for example the GDPR, India's DPDP Act and school or university policy).
10. **Tests:** automated tests that verify (a) the audio files are gone after transcription, (b) nothing remains after Finish plus the Drive upload except the minimal metadata, (c) no transcript content appears in logs, and (d) the deletion flow works when the Drive upload fails midway (the data is kept until the upload succeeds, then deleted).

## 5. Updated deliverables
- Add these to the milestone plan: (8) Lecture Mode recording and chunked transcription, (9) board photo capture and vision processing, (10) Drive OAuth and folder export, (11) the zero-retention cleanup system and its tests.
- Update the architecture document with the lecture pipeline: record, chunk, transcribe, delete audio, stitch, generate, export to Drive, delete content.
- Update the earlier "Sharing" feature: because outputs live in the user's Drive, sharing is done through Drive's own sharing. In-app share links are optional and only available when the user has chosen a retention period.

add if u can add gemini api key for now and add a local model mode too just i case if they have a good gpu based on that they can download and use a local model if they like for quizzes and other stuff and also enable BYOK option if they want they can bring theit own gemini or omirouter or any keys 

Do not use the NotebookLM or Google logos, branding or copied assets. Use original naming and styling that follows the same layout and interaction patterns.

## Overview

## Setup

## Usage
