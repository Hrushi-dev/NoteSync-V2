import { useState, type FormEvent } from "react";
import { X, Sparkles, AlertTriangle, Loader2 } from "lucide-react";
import { INDIAN_LANGUAGES } from "@notesync/shared";

export interface StudioGenerateOptions {
  focusPrompt?: string;
  length?: "short" | "default" | "long";
  language?: string;
  tone?: string;
  subtype?: string;
  count?: number;
  difficulty?: "easy" | "medium" | "hard" | "mixed";
  format?: string;
  videoMode?: "narrated_slides" | "ai_video";
  orientation?: "portrait" | "landscape" | "square";
  style?: string;
}

interface Props {
  type: string;
  label: string;
  description: string;
  onClose: () => void;
  onGenerate: (options: StudioGenerateOptions) => Promise<void>;
}

const REPORT_SUBTYPES = [
  { value: "briefing", label: "Briefing doc" },
  { value: "study_guide", label: "Study guide" },
  { value: "blog_post", label: "Blog post" },
  { value: "faq", label: "FAQ" },
  { value: "timeline", label: "Timeline" },
  { value: "custom", label: "Custom" },
];

const AUDIO_FORMATS = [
  { value: "deep_dive", label: "Deep dive" },
  { value: "brief", label: "Brief" },
  { value: "critique", label: "Critique" },
  { value: "debate", label: "Debate" },
];

export function StudioCustomizeModal({ type, label, description, onClose, onGenerate }: Props) {
  const [focusPrompt, setFocusPrompt] = useState("");
  const [length, setLength] = useState<"short" | "default" | "long">("default");
  const [language, setLanguage] = useState("en");
  const [tone, setTone] = useState("clear and engaging");
  const [subtype, setSubtype] = useState("briefing");
  const [count, setCount] = useState(type === "quiz" ? 8 : 12);
  const [difficulty, setDifficulty] = useState<"easy" | "medium" | "hard" | "mixed">("mixed");
  const [audioFormat, setAudioFormat] = useState("deep_dive");
  const [videoMode, setVideoMode] = useState<"narrated_slides" | "ai_video">("narrated_slides");
  const [orientation, setOrientation] = useState<"portrait" | "landscape" | "square">("portrait");
  const [style, setStyle] = useState("clean editorial");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onGenerate({
        focusPrompt: focusPrompt.trim() || undefined,
        length,
        language,
        tone: tone.trim() || undefined,
        ...(type === "report" ? { subtype } : {}),
        ...(type === "audio" ? { format: audioFormat, subtype: audioFormat } : {}),
        ...(type === "quiz" ? { count, difficulty } : {}),
        ...(type === "flashcards" ? { count } : {}),
        ...(type === "video" ? { videoMode } : {}),
        ...(type === "infographic" ? { orientation, style } : {}),
        ...(type === "comic" || type === "slides" || type === "site" ? { style } : {}),
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Customize ${label}`}
    >
      <div className="w-full max-w-lg rounded-3xl bg-[#1b1c20] border border-white/10 shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              Generate {label}
            </h2>
            <p className="text-xs text-[#989aa6] mt-0.5">{description}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close customize modal"
            className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          {/* Report subtype */}
          {type === "report" && (
            <div>
              <label className="block text-[#989aa6] mb-1.5">Report format</label>
              <div className="grid grid-cols-3 gap-1.5">
                {REPORT_SUBTYPES.map((s) => (
                  <button
                    key={s.value}
                    type="button"
                    onClick={() => setSubtype(s.value)}
                    className={`py-2 px-2 rounded-xl border text-center transition cursor-pointer ${
                      subtype === s.value
                        ? "bg-indigo-500/20 border-indigo-400/60 text-indigo-100 font-medium"
                        : "bg-[#131316] border-white/8 text-[#b9bcc9] hover:border-white/20"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Audio format */}
          {type === "audio" && (
            <div>
              <label className="block text-[#989aa6] mb-1.5">Conversation format</label>
              <div className="grid grid-cols-4 gap-1.5">
                {AUDIO_FORMATS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setAudioFormat(f.value)}
                    className={`py-2 rounded-xl border text-center transition cursor-pointer ${
                      audioFormat === f.value
                        ? "bg-indigo-500/20 border-indigo-400/60 text-indigo-100 font-medium"
                        : "bg-[#131316] border-white/8 text-[#b9bcc9] hover:border-white/20"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Video mode */}
          {type === "video" && (
            <div className="space-y-2.5">
              <label className="block text-[#989aa6]">Video generation mode</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setVideoMode("narrated_slides")}
                  className={`rounded-2xl border p-3 text-left transition cursor-pointer ${
                    videoMode === "narrated_slides"
                      ? "bg-indigo-500/15 border-indigo-400/60 text-white"
                      : "bg-[#131316] border-white/8 text-[#b9bcc9]"
                  }`}
                >
                  <div className="font-semibold">Mode A: Narrated slides</div>
                  <div className="text-[11px] text-[#989aa6] mt-0.5">
                    Fast, cheap, slide visuals + TTS narration stitched to MP4.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setVideoMode("ai_video")}
                  className={`rounded-2xl border p-3 text-left transition cursor-pointer ${
                    videoMode === "ai_video"
                      ? "bg-amber-500/15 border-amber-400/60 text-white"
                      : "bg-[#131316] border-white/8 text-[#b9bcc9]"
                  }`}
                >
                  <div className="font-semibold">Mode B: AI video clips</div>
                  <div className="text-[11px] text-[#989aa6] mt-0.5">
                    Generated scene clips via Gemini video model + narration.
                  </div>
                </button>
              </div>
              {videoMode === "ai_video" && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-400/35 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                  <span>
                    <strong>Cost & time warning:</strong> Mode B (AI Video) uses significantly more API credits and can take several minutes to generate scene clips. Ensure a cloud video key is configured or consider Mode A for instant narrated slides.
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Quiz & Flashcards count / difficulty */}
          {(type === "quiz" || type === "flashcards") && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#989aa6] mb-1" htmlFor="studio-count">
                  {type === "quiz" ? "Number of questions" : "Number of cards"}
                </label>
                <input
                  id="studio-count"
                  type="number"
                  min={3}
                  max={40}
                  value={count}
                  onChange={(e) => setCount(Math.min(40, Math.max(3, Number(e.target.value) || 8)))}
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
                />
              </div>
              {type === "quiz" && (
                <div>
                  <label className="block text-[#989aa6] mb-1" htmlFor="studio-diff">
                    Difficulty
                  </label>
                  <select
                    id="studio-diff"
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as typeof difficulty)}
                    className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
                  >
                    <option value="mixed">Mixed</option>
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Infographic orientation/style */}
          {type === "infographic" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#989aa6] mb-1" htmlFor="studio-orient">
                  Orientation
                </label>
                <select
                  id="studio-orient"
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value as typeof orientation)}
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
                >
                  <option value="portrait">Portrait (9:16)</option>
                  <option value="landscape">Landscape (16:9)</option>
                  <option value="square">Square (1:1)</option>
                </select>
              </div>
              <div>
                <label className="block text-[#989aa6] mb-1" htmlFor="studio-style">
                  Visual style
                </label>
                <input
                  id="studio-style"
                  value={style}
                  onChange={(e) => setStyle(e.target.value)}
                  placeholder="clean editorial"
                  className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
                />
              </div>
            </div>
          )}

          {/* Shared: Language & Length */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[#989aa6] mb-1" htmlFor="studio-lang">
                Language
              </label>
              <select
                id="studio-lang"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
              >
                <option value="en">English</option>
                {INDIAN_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.english})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[#989aa6] mb-1" htmlFor="studio-len">
                Length
              </label>
              <select
                id="studio-len"
                value={length}
                onChange={(e) => setLength(e.target.value as typeof length)}
                className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
              >
                <option value="short">Short</option>
                <option value="default">Default</option>
                <option value="long">Long / detailed</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[#989aa6] mb-1" htmlFor="studio-tone">
              Tone
            </label>
            <input
              id="studio-tone"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              placeholder="e.g., exam-focused, playful, executive"
              className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white focus:outline-none focus:border-indigo-400"
            />
          </div>

          <div>
            <label className="block text-[#989aa6] mb-1" htmlFor="studio-focus">
              Focus prompt (optional)
            </label>
            <textarea
              id="studio-focus"
              rows={2}
              value={focusPrompt}
              onChange={(e) => setFocusPrompt(e.target.value)}
              placeholder="Highlight formulas, compare opposing arguments, or focus on chapter 3…"
              className="w-full rounded-xl bg-[#131316] border border-white/10 px-3 py-2 text-white placeholder:text-[#6f7282] focus:outline-none focus:border-indigo-400"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3 py-2 text-red-200">{error}</div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-[#c7c9d6] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white font-semibold cursor-pointer"
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Queuing…
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" /> Generate
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
