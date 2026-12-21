import { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Download,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Shuffle,
  RotateCcw,
  Check,
  Lightbulb,
  ZoomIn,
  ZoomOut,
  Send,
  Loader2,
  Play,
  Pause,
  AlertTriangle,
  Camera,
  Save,
} from "lucide-react";
import { api } from "../../lib/api";

export interface StudioArtifactRecord {
  id: string;
  notebookId: string;
  type: string;
  subtype?: string | null;
  title: string;
  status: string;
  content?: Record<string, unknown> | null;
  contentJson?: string | null;
  blobKeysJson?: string | null;
  error?: string | null;
  createdAt: string;
}

interface ViewerModalProps {
  artifact: StudioArtifactRecord;
  onClose: () => void;
  onRegenerate: (id: string) => void;
  onAskChat: (question: string) => void;
}

function getContent(a: StudioArtifactRecord): Record<string, unknown> {
  if (a.content && typeof a.content === "object") return a.content;
  if (a.contentJson) {
    try {
      const parsed = JSON.parse(a.contentJson);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      // ignore
    }
  }
  return {};
}

function dlUrl(artifactId: string, format: string): string {
  return `/api/v1/studio/${artifactId}/download?format=${encodeURIComponent(format)}`;
}

/* ── Report Viewer ── */
function ReportViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const markdown = String(content.markdown ?? content.body ?? content.text ?? "");
  const sections = Array.isArray(content.sections)
    ? (content.sections as Array<{ heading?: string; body?: string }>)
    : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[
          { fmt: "md", label: "Markdown (.md)" },
          { fmt: "docx", label: "Word (.docx)" },
          { fmt: "html", label: "HTML / Print" },
        ].map((d) => (
          <a
            key={d.fmt}
            href={dlUrl(artifact.id, d.fmt)}
            download
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-xs text-white transition"
          >
            <Download className="w-3.5 h-3.5" /> {d.label}
          </a>
        ))}
      </div>

      <div className="rounded-2xl bg-[#131316] border border-white/8 p-5 space-y-3 text-sm text-[#e1e2ec] leading-relaxed">
        {markdown ? (
          markdown.split("\n").map((line, i) => {
            if (line.startsWith("### ")) return <h4 key={i} className="text-sm font-semibold text-indigo-200 pt-2">{line.slice(4)}</h4>;
            if (line.startsWith("## ")) return <h3 key={i} className="text-base font-semibold text-white pt-3">{line.slice(3)}</h3>;
            if (line.startsWith("# ")) return <h2 key={i} className="text-lg font-bold text-white pt-2">{line.slice(2)}</h2>;
            if (/^[-*•]\s+/.test(line)) return <li key={i} className="ml-5 list-disc">{line.replace(/^[-*•]\s+/, "")}</li>;
            if (!line.trim()) return <div key={i} className="h-1" />;
            return <p key={i}>{line}</p>;
          })
        ) : sections.length > 0 ? (
          sections.map((s, i) => (
            <div key={i} className="space-y-1">
              {s.heading && <h3 className="text-base font-semibold text-white">{s.heading}</h3>}
              <p className="whitespace-pre-wrap">{s.body ?? ""}</p>
            </div>
          ))
        ) : (
          <pre className="whitespace-pre-wrap font-sans">{JSON.stringify(content, null, 2)}</pre>
        )}
      </div>
    </div>
  );
}

/* ── Flashcards Viewer (3D Flip + Spaced Repetition + Keyboard) ── */
interface Flashcard {
  id: string;
  front: string;
  back: string;
  tag?: string;
  difficulty?: string;
  ease: number;
  intervalDays: number;
  reps: number;
  nextDue: number;
}

function FlashcardsViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const rawCards = useMemo(() => {
    const content = getContent(artifact);
    const arr = Array.isArray(content.cards) ? content.cards : Array.isArray(content.flashcards) ? content.flashcards : [];
    return arr.map((c, i) => {
      const obj = (c ?? {}) as Record<string, unknown>;
      return {
        id: String(obj.id ?? i),
        front: String(obj.front ?? obj.question ?? ""),
        back: String(obj.back ?? obj.answer ?? ""),
        tag: typeof obj.tag === "string" ? obj.tag : undefined,
        difficulty: typeof obj.difficulty === "string" ? obj.difficulty : undefined,
        ease: typeof obj.ease === "number" ? obj.ease : 2.5,
        intervalDays: typeof obj.intervalDays === "number" ? obj.intervalDays : 1,
        reps: typeof obj.reps === "number" ? obj.reps : 0,
        nextDue: i,
      } satisfies Flashcard;
    });
  }, [artifact]);

  const [cards, setCards] = useState<Flashcard[]>(rawCards);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [gotIt, setGotIt] = useState<Record<string, boolean>>({});
  const [missed, setMissed] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCards(rawCards);
    setIndex(0);
    setFlipped(false);
    setGotIt({});
    setMissed({});
  }, [rawCards]);

  const current = cards[index] ?? null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (e.key === "ArrowRight") {
        setFlipped(false);
        setIndex((i) => Math.min(cards.length - 1, i + 1));
      } else if (e.key === "ArrowLeft") {
        setFlipped(false);
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cards.length]);

  const shuffle = () => {
    setCards((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [next[i], next[j]] = [next[j], next[i]];
      }
      return next;
    });
    setIndex(0);
    setFlipped(false);
  };

  const sortByNextDue = () => {
    setCards((prev) => [...prev].sort((a, b) => a.nextDue - b.nextDue));
    setIndex(0);
    setFlipped(false);
  };

  const rateCard = (correct: boolean) => {
    if (!current) return;
    const now = Date.now();
    setCards((prev) =>
      prev.map((c) => {
        if (c.id !== current.id) return c;
        if (correct) {
          const reps = c.reps + 1;
          const intervalDays = reps === 1 ? 1 : reps === 2 ? 4 : Math.round(c.intervalDays * c.ease);
          return { ...c, reps, intervalDays, ease: Math.min(3.2, c.ease + 0.1), nextDue: now + intervalDays * 86400_000 };
        }
        return { ...c, reps: 0, intervalDays: 1, ease: Math.max(1.3, c.ease - 0.2), nextDue: now + 60_000 };
      })
    );
    if (correct) {
      setGotIt((g) => ({ ...g, [current.id]: true }));
      setMissed((m) => {
        const copy = { ...m };
        delete copy[current.id];
        return copy;
      });
    } else {
      setMissed((m) => ({ ...m, [current.id]: true }));
      setGotIt((g) => {
        const copy = { ...g };
        delete copy[current.id];
        return copy;
      });
    }
    setFlipped(false);
    if (index < cards.length - 1) setIndex((i) => i + 1);
  };

  if (cards.length === 0) return <div className="text-sm text-[#989aa6]">No flashcards generated.</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-[#989aa6]">
          <span>Card {index + 1} / {cards.length}</span>
          <span className="text-emerald-300">Got it: {Object.keys(gotIt).length}</span>
          <span className="text-rose-300">Missed: {Object.keys(missed).length}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button onClick={shuffle} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white cursor-pointer">
            <Shuffle className="w-3.5 h-3.5" /> Shuffle
          </button>
          <button onClick={sortByNextDue} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white cursor-pointer">
            <RotateCcw className="w-3.5 h-3.5" /> Due order
          </button>
          <a href={dlUrl(artifact.id, "csv")} download className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
            <Download className="w-3.5 h-3.5" /> CSV
          </a>
          <a href={dlUrl(artifact.id, "anki")} download className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
            <Download className="w-3.5 h-3.5" /> Anki
          </a>
        </div>
      </div>

      {/* 3D Flip Card */}
      <button
        type="button"
        onClick={() => setFlipped((f) => !f)}
        aria-label={flipped ? "Showing answer. Press Space to flip back." : "Showing question. Press Space to reveal answer."}
        className="w-full h-64 sm:h-72 relative cursor-pointer [perspective:1200px] text-left"
      >
        <div
          className={`w-full h-full transition-transform duration-500 [transform-style:preserve-3d] relative ${
            flipped ? "[transform:rotateY(180deg)]" : ""
          }`}
        >
          <div className="absolute inset-0 [backface-visibility:hidden] rounded-3xl bg-gradient-to-br from-[#23242d] to-[#17181f] border border-white/12 p-7 flex flex-col justify-between shadow-xl">
            <div className="flex items-center justify-between text-[11px] text-indigo-300">
              <span>FRONT {current?.tag ? `• ${current.tag}` : ""}</span>
              <span>Space to flip</span>
            </div>
            <div className="text-lg sm:text-xl font-medium text-white text-center leading-snug">{current?.front}</div>
            <div className="text-center text-[11px] text-[#7c7f8f]">
              {current?.difficulty ? `Difficulty: ${current.difficulty}` : `Interval: ${current?.intervalDays ?? 1}d`}
            </div>
          </div>
          <div className="absolute inset-0 [backface-visibility:hidden] [transform:rotateY(180deg)] rounded-3xl bg-gradient-to-br from-indigo-950/80 to-[#181924] border border-indigo-400/35 p-7 flex flex-col justify-between shadow-xl">
            <div className="text-[11px] text-indigo-300">BACK</div>
            <div className="text-base sm:text-lg text-indigo-50 text-center leading-relaxed overflow-y-auto">{current?.back}</div>
            <div className="text-center text-[11px] text-indigo-200/70">Rate below to schedule spaced repetition</div>
          </div>
        </div>
      </button>

      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => {
            setFlipped(false);
            setIndex((i) => Math.max(0, i - 1));
          }}
          disabled={index === 0}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/8 hover:bg-white/14 disabled:opacity-35 text-xs text-white cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" /> Prev
        </button>

        <div className="flex items-center gap-2">
          <button
            onClick={() => rateCard(false)}
            className="px-4 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/35 text-xs font-semibold text-rose-200 cursor-pointer"
          >
            Missed it
          </button>
          <button
            onClick={() => rateCard(true)}
            className="px-4 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-xs font-semibold text-emerald-200 cursor-pointer"
          >
            Got it
          </button>
        </div>

        <button
          onClick={() => {
            setFlipped(false);
            setIndex((i) => Math.min(cards.length - 1, i + 1));
          }}
          disabled={index >= cards.length - 1}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/8 hover:bg-white/14 disabled:opacity-35 text-xs text-white cursor-pointer"
        >
          Next <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

/* ── Quiz Viewer (MCQ + Hints + Retry Missed) ── */
interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  hint?: string;
  explanation?: string;
  citation?: string;
}

function QuizViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const allQuestions = useMemo(() => {
    const content = getContent(artifact);
    const arr = Array.isArray(content.questions) ? content.questions : [];
    return arr.map((q, i) => {
      const obj = (q ?? {}) as Record<string, unknown>;
      return {
        id: String(obj.id ?? i),
        question: String(obj.question ?? ""),
        options: Array.isArray(obj.options) ? obj.options.map(String) : [],
        correctIndex: typeof obj.correctIndex === "number" ? obj.correctIndex : 0,
        hint: typeof obj.hint === "string" ? obj.hint : undefined,
        explanation: typeof obj.explanation === "string" ? obj.explanation : undefined,
        citation: typeof obj.citation === "string" ? obj.citation : undefined,
      } satisfies QuizQuestion;
    });
  }, [artifact]);

  const [pool, setPool] = useState<QuizQuestion[]>(allQuestions);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [hintsShown, setHintsShown] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    setPool(allQuestions);
    setAnswers({});
    setHintsShown({});
    setSubmitted(false);
  }, [allQuestions]);

  const score = pool.reduce((acc, q) => acc + (answers[q.id] === q.correctIndex ? 1 : 0), 0);
  const missedQuestions = pool.filter((q) => answers[q.id] !== q.correctIndex);

  if (pool.length === 0) return <div className="text-sm text-[#989aa6]">No quiz questions generated.</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="text-[#c7c9d6]">
          {submitted ? (
            <span className="font-semibold text-white">
              Score: {score} / {pool.length} ({Math.round((score / pool.length) * 100)}%)
            </span>
          ) : (
            <span>{Object.keys(answers).length} / {pool.length} answered</span>
          )}
        </div>
        <div className="flex gap-1.5">
          {submitted && missedQuestions.length > 0 && (
            <button
              onClick={() => {
                setPool(missedQuestions);
                setAnswers({});
                setSubmitted(false);
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-amber-500/20 border border-amber-400/35 text-amber-200 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Retry missed ({missedQuestions.length})
            </button>
          )}
          <a href={dlUrl(artifact.id, "json")} download className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
            <Download className="w-3.5 h-3.5" /> JSON
          </a>
          <a href={dlUrl(artifact.id, "html")} download className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
            <Download className="w-3.5 h-3.5" /> Print HTML
          </a>
        </div>
      </div>

      <div className="space-y-3">
        {pool.map((q, qIdx) => {
          const picked = answers[q.id];
          const isCorrect = picked === q.correctIndex;
          return (
            <div key={q.id} className="rounded-2xl bg-[#131316] border border-white/8 p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="text-sm font-medium text-white">
                  {qIdx + 1}. {q.question}
                </div>
                {q.hint && (
                  <button
                    onClick={() => setHintsShown((h) => ({ ...h, [q.id]: !h[q.id] }))}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/10 text-amber-200 text-[11px] shrink-0 cursor-pointer"
                  >
                    <Lightbulb className="w-3 h-3" /> Hint
                  </button>
                )}
              </div>

              {hintsShown[q.id] && q.hint && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-400/20 px-3 py-2 text-xs text-amber-100">
                  {q.hint}
                </div>
              )}

              <div className="space-y-1.5">
                {q.options.map((opt, optIdx) => {
                  const chosen = picked === optIdx;
                  let cls = "bg-[#1b1c20] border-white/8 hover:border-indigo-400/40 text-[#e1e2ec]";
                  if (submitted) {
                    if (optIdx === q.correctIndex) cls = "bg-emerald-500/15 border-emerald-400/50 text-emerald-100";
                    else if (chosen) cls = "bg-rose-500/15 border-rose-400/50 text-rose-100";
                  } else if (chosen) {
                    cls = "bg-indigo-500/20 border-indigo-400/60 text-white";
                  }
                  return (
                    <button
                      key={optIdx}
                      type="button"
                      disabled={submitted}
                      onClick={() => setAnswers((a) => ({ ...a, [q.id]: optIdx }))}
                      className={`w-full text-left px-3.5 py-2 rounded-xl border text-xs transition cursor-pointer disabled:cursor-default ${cls}`}
                    >
                      <span className="font-semibold mr-2">{String.fromCharCode(65 + optIdx)}.</span>
                      {opt}
                    </button>
                  );
                })}
              </div>

              {submitted && (
                <div className={`rounded-xl p-3 text-xs ${isCorrect ? "bg-emerald-500/10 text-emerald-100" : "bg-rose-500/10 text-rose-100"}`}>
                  <div className="font-semibold mb-0.5">{isCorrect ? "Correct!" : "Incorrect"}</div>
                  {q.explanation && <p className="opacity-90">{q.explanation}</p>}
                  {q.citation && <p className="text-[11px] opacity-75 mt-1">Source: {q.citation}</p>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!submitted && (
        <button
          onClick={() => setSubmitted(true)}
          className="w-full py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-xs font-semibold text-white cursor-pointer"
        >
          Check answers
        </button>
      )}
    </div>
  );
}

/* ── Mind Map Viewer (Zoomable SVG tree; clicking node asks Chat) ── */
interface MindNode {
  id: string;
  label: string;
  summary?: string;
  children?: MindNode[];
}

function MindMapViewer({
  artifact,
  onAskChat,
}: {
  artifact: StudioArtifactRecord;
  onAskChat: (question: string) => void;
}) {
  const content = getContent(artifact);
  const root = (content.root ?? content.tree ?? content) as MindNode;
  const [zoom, setZoom] = useState(1);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const layout = useMemo(() => {
    const nodes: Array<{ node: MindNode; x: number; y: number; depth: number }> = [];
    const edges: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    let cursorY = 0;

    const visit = (n: MindNode, depth: number): { x: number; y: number } => {
      const id = n.id || n.label || `n-${nodes.length}`;
      const children = collapsed[id] ? [] : Array.isArray(n.children) ? n.children : [];
      const x = 110 + depth * 230;
      if (children.length === 0) {
        const y = 55 + cursorY * 68;
        cursorY += 1;
        nodes.push({ node: { ...n, id }, x, y, depth });
        return { x, y };
      }
      const childCoords = children.map((c) => visit(c, depth + 1));
      const y = (childCoords[0].y + childCoords[childCoords.length - 1].y) / 2;
      nodes.push({ node: { ...n, id }, x, y, depth });
      for (const cc of childCoords) {
        edges.push({ x1: x + 90, y1: y, x2: cc.x - 90, y2: cc.y });
      }
      return { x, y };
    };

    if (root && root.label) visit(root, 0);
    const maxDepth = nodes.reduce((m, n) => Math.max(m, n.depth), 0);
    return {
      nodes,
      edges,
      width: Math.max(680, (maxDepth + 1) * 230 + 160),
      height: Math.max(300, cursorY * 68 + 80),
    };
  }, [root, collapsed]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-[#989aa6]">Click a node label to ask Chat about it • Click ▾ to expand/collapse</span>
        <div className="flex items-center gap-1.5">
          <button onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))} className="p-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-white cursor-pointer" aria-label="Zoom out">
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="w-12 text-center text-[#c7c9d6]">{Math.round(zoom * 100)}%</span>
          <button onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))} className="p-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-white cursor-pointer" aria-label="Zoom in">
            <ZoomIn className="w-4 h-4" />
          </button>
          <a href={dlUrl(artifact.id, "svg")} download className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
            <Download className="w-3.5 h-3.5" /> SVG
          </a>
        </div>
      </div>

      <div className="rounded-2xl bg-[#131316] border border-white/8 overflow-auto max-h-[60vh] p-4">
        <svg
          width={layout.width * zoom}
          height={layout.height * zoom}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
        >
          {layout.edges.map((e, i) => (
            <path
              key={i}
              d={`M ${e.x1} ${e.y1} C ${(e.x1 + e.x2) / 2} ${e.y1}, ${(e.x1 + e.x2) / 2} ${e.y2}, ${e.x2} ${e.y2}`}
              fill="none"
              stroke="rgba(129, 140, 248, 0.45)"
              strokeWidth={2}
            />
          ))}
          {layout.nodes.map(({ node, x, y, depth }) => {
            const hasChildren = Array.isArray(node.children) && node.children.length > 0;
            const isCollapsed = Boolean(collapsed[node.id]);
            const fill = depth === 0 ? "#4f46e5" : depth === 1 ? "#272940" : "#1c1e28";
            return (
              <g key={node.id} transform={`translate(${x - 90}, ${y - 20})`}>
                <rect
                  width={180}
                  height={40}
                  rx={12}
                  fill={fill}
                  stroke={depth === 0 ? "#818cf8" : "rgba(255,255,255,0.16)"}
                  strokeWidth={1.2}
                  className="cursor-pointer hover:opacity-90"
                  onClick={() => onAskChat(`Explain "${node.label}" in detail using my selected sources.`)}
                />
                <text
                  x={hasChildren ? 82 : 90}
                  y={24}
                  textAnchor="middle"
                  fill="#ffffff"
                  fontSize={12}
                  fontWeight={depth === 0 ? 600 : 500}
                  className="cursor-pointer select-none"
                  onClick={() => onAskChat(`Explain "${node.label}" in detail using my selected sources.`)}
                >
                  {node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}
                </text>
                {hasChildren && (
                  <g
                    transform="translate(154, 10)"
                    className="cursor-pointer"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setCollapsed((c) => ({ ...c, [node.id]: !c[node.id] }));
                    }}
                  >
                    <circle cx={10} cy={10} r={9} fill="rgba(255,255,255,0.14)" />
                    <text x={10} y={14} textAnchor="middle" fill="#ffffff" fontSize={11}>
                      {isCollapsed ? "+" : "−"}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/* ── Audio Overview Viewer ── */
function AudioViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const transcript = String(content.transcript ?? content.script ?? "");
  const turns = Array.isArray(content.turns)
    ? (content.turns as Array<{ speaker?: string; text?: string }>)
    : [];
  const audioRef = useRef<HTMLAudioElement>(null);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [qaInput, setQaInput] = useState("");
  const [qaLoading, setQaLoading] = useState(false);
  const [qaHistory, setQaHistory] = useState<Array<{ q: string; a: string }>>([]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed]);

  const askInteractive = async () => {
    const q = qaInput.trim();
    if (!q || qaLoading) return;
    setQaInput("");
    audioRef.current?.pause();
    setPlaying(false);
    setQaLoading(true);
    try {
      const res = await api<{ answer?: string; reply?: string }>(`/studio/${artifact.id}/interactive`, {
        method: "POST",
        body: JSON.stringify({ question: q }),
      });
      setQaHistory((h) => [...h, { q, a: res.answer ?? res.reply ?? "Answered." }]);
    } catch (err) {
      setQaHistory((h) => [...h, { q, a: `(${(err as Error).message})` }]);
    } finally {
      setQaLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-[#131316] border border-white/8 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                const el = audioRef.current;
                if (!el) return;
                if (el.paused) void el.play().then(() => setPlaying(true)).catch(() => {});
                else {
                  el.pause();
                  setPlaying(false);
                }
              }}
              className="h-9 w-9 rounded-full bg-indigo-500 hover:bg-indigo-400 flex items-center justify-center text-white cursor-pointer"
              aria-label={playing ? "Pause audio" : "Play audio"}
            >
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <div className="flex items-center gap-1 text-xs">
              {[0.75, 1, 1.25, 1.5, 2].map((s) => (
                <button
                  key={s}
                  onClick={() => setSpeed(s)}
                  className={`px-2 py-1 rounded-lg cursor-pointer ${
                    speed === s ? "bg-indigo-500/25 text-indigo-200 font-semibold" : "bg-white/5 text-[#989aa6]"
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
          <a href={dlUrl(artifact.id, "mp3")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-xs text-white">
            <Download className="w-3.5 h-3.5" /> Download audio
          </a>
        </div>
        <audio
          ref={audioRef}
          controls
          src={dlUrl(artifact.id, "mp3")}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          className="w-full h-9"
        />
      </div>

      {/* Mid-playback Q&A */}
      <div className="rounded-2xl bg-[#131316] border border-indigo-400/25 p-4 space-y-2.5">
        <div className="text-xs font-semibold text-indigo-200">Interrupt & ask a question mid-playback</div>
        <div className="flex gap-2">
          <input
            value={qaInput}
            onChange={(e) => setQaInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void askInteractive()}
            placeholder="Pause and ask the hosts something…"
            className="flex-1 rounded-xl bg-[#1b1c20] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-400"
          />
          <button
            onClick={() => void askInteractive()}
            disabled={!qaInput.trim() || qaLoading}
            className="px-3 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white cursor-pointer"
            aria-label="Ask hosts"
          >
            {qaLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          </button>
        </div>
        {qaHistory.map((item, idx) => (
          <div key={idx} className="rounded-xl bg-[#1b1c20] p-2.5 text-xs space-y-1">
            <div className="text-indigo-200 font-medium">You: {item.q}</div>
            <div className="text-[#e1e2ec]">{item.a}</div>
          </div>
        ))}
      </div>

      <div className="rounded-2xl bg-[#131316] border border-white/8 p-4 max-h-64 overflow-y-auto space-y-2 text-xs">
        <div className="font-semibold text-[#989aa6] uppercase text-[10px]">Transcript</div>
        {turns.length > 0 ? (
          turns.map((t, i) => (
            <div key={i}>
              <strong className="text-indigo-300">{t.speaker ?? "Host"}:</strong>{" "}
              <span className="text-[#dcdde7]">{t.text}</span>
            </div>
          ))
        ) : (
          <pre className="whitespace-pre-wrap font-sans text-[#dcdde7] leading-relaxed">
            {transcript || "Transcript unavailable."}
          </pre>
        )}
      </div>
    </div>
  );
}

/* ── Slide Deck Viewer ── */
function SlidesViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const slides = Array.isArray(content.slides) ? (content.slides as Array<Record<string, unknown>>) : [];
  const [idx, setIdx] = useState(0);
  const slide = slides[idx];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#989aa6]">Slide {slides.length ? idx + 1 : 0} / {slides.length}</span>
        <a href={dlUrl(artifact.id, "pptx")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
          <Download className="w-3.5 h-3.5" /> PowerPoint (.pptx)
        </a>
      </div>

      {slide ? (
        <>
          <div className="aspect-video rounded-2xl bg-gradient-to-br from-[#232536] to-[#14151e] border border-white/12 p-6 sm:p-10 flex flex-col justify-between">
            <h3 className="text-xl sm:text-2xl font-bold text-white">{String(slide.title ?? `Slide ${idx + 1}`)}</h3>
            <ul className="space-y-2 text-sm sm:text-base text-[#e3e4ef] list-disc pl-6 my-auto">
              {(Array.isArray(slide.bullets) ? slide.bullets : []).map((b, i) => (
                <li key={i}>{String(b)}</li>
              ))}
            </ul>
            <div className="text-[11px] text-indigo-300/80">{idx + 1}</div>
          </div>

          {Boolean(slide.speakerNotes) && (
            <div className="rounded-xl bg-[#131316] border border-white/8 p-3 text-xs text-[#c7c9d6]">
              <strong className="text-indigo-200">Speaker notes:</strong> {String(slide.speakerNotes)}
            </div>
          )}

          <div className="flex justify-between">
            <button onClick={() => setIdx((i) => Math.max(0, i - 1))} disabled={idx === 0} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/8 disabled:opacity-35 text-xs text-white cursor-pointer">
              <ChevronLeft className="w-4 h-4" /> Prev
            </button>
            <button onClick={() => setIdx((i) => Math.min(slides.length - 1, i + 1))} disabled={idx >= slides.length - 1} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/8 disabled:opacity-35 text-xs text-white cursor-pointer">
              Next <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </>
      ) : (
        <div className="text-sm text-[#989aa6]">No slides generated.</div>
      )}
    </div>
  );
}

/* ── Video Overview Viewer ── */
function VideoViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const scenes = Array.isArray(content.scenes) ? (content.scenes as Array<Record<string, unknown>>) : [];
  const warning = typeof content.costTimeWarning === "string" ? content.costTimeWarning : null;

  return (
    <div className="space-y-4">
      {warning && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 p-3 text-xs text-amber-200 flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{warning}</span>
        </div>
      )}
      <div className="flex justify-between items-center text-xs">
        <span className="text-[#989aa6]">Mode: {String(content.videoMode ?? content.mode ?? "narrated_slides")}</span>
        <a href={dlUrl(artifact.id, "mp4")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
          <Download className="w-3.5 h-3.5" /> Download MP4
        </a>
      </div>
      <video controls src={dlUrl(artifact.id, "mp4")} className="w-full rounded-2xl bg-black border border-white/10 max-h-80" />
      {scenes.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[#989aa6]">Storyboard ({scenes.length} scenes)</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {scenes.map((sc, i) => (
              <div key={i} className="rounded-xl bg-[#131316] border border-white/8 p-3 text-xs space-y-1">
                <div className="font-semibold text-indigo-200">Scene {i + 1}: {String(sc.title ?? "")}</div>
                <p className="text-[#d6d7e2]">{String(sc.narration ?? sc.script ?? "")}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Infographic Viewer ── */
function InfographicViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const svg = typeof content.svg === "string" ? content.svg : null;
  const facts = Array.isArray(content.keyFacts) ? content.keyFacts.map(String) : [];

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <a href={dlUrl(artifact.id, "png")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-xs text-white">
          <Download className="w-3.5 h-3.5" /> Image (.png)
        </a>
        <a href={dlUrl(artifact.id, "svg")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-xs text-white">
          <Download className="w-3.5 h-3.5" /> Vector (.svg)
        </a>
      </div>
      <div className="rounded-2xl bg-[#131316] border border-white/8 p-4 flex justify-center overflow-auto">
        {svg ? (
          <iframe
            title="Infographic preview"
            sandbox=""
            srcDoc={`<!doctype html><body style="margin:0;background:#131316;display:flex;justify-content:center">${svg}</body>`}
            className="w-full min-h-[420px] rounded-xl bg-[#131316]"
          />
        ) : (
          <img src={dlUrl(artifact.id, "png")} alt={artifact.title} className="max-h-[500px] rounded-xl object-contain" />
        )}
      </div>
      {facts.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-[#d6d7e2] space-y-1">
          {facts.map((f, i) => <li key={i}>{f}</li>)}
        </ul>
      )}
    </div>
  );
}

/* ── Sites Viewer (sandboxed iframe srcDoc) ── */
function SiteViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const html = String(content.html ?? "<html><body><p>Site content unavailable.</p></body></html>");

  return (
    <div className="space-y-3">
      <div className="flex justify-between items-center text-xs">
        <span className="text-[#989aa6]">Sandboxed live preview</span>
        <a href={dlUrl(artifact.id, "html")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
          <Download className="w-3.5 h-3.5" /> Download HTML
        </a>
      </div>
      <iframe
        title={artifact.title}
        sandbox="allow-same-origin"
        srcDoc={html}
        className="w-full h-[60vh] rounded-2xl bg-white border border-white/10"
      />
    </div>
  );
}

/* ── Comics Viewer ── */
function ComicsViewer({ artifact }: { artifact: StudioArtifactRecord }) {
  const content = getContent(artifact);
  const panels = Array.isArray(content.panels) ? (content.panels as Array<Record<string, unknown>>) : [];
  const [page, setPage] = useState(0);
  const perPage = 2;
  const pageCount = Math.max(1, Math.ceil(panels.length / perPage));
  const slice = panels.slice(page * perPage, page * perPage + perPage);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center text-xs">
        <span className="text-[#989aa6]">Page {page + 1} / {pageCount}</span>
        <a href={dlUrl(artifact.id, "html")} download className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-white">
          <Download className="w-3.5 h-3.5" /> Download Comic
        </a>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {slice.map((p, i) => (
          <div key={i} className="rounded-2xl bg-gradient-to-br from-[#242530] to-[#16171d] border-2 border-white/15 p-4 flex flex-col gap-3 min-h-[240px]">
            <div className="text-[11px] font-bold text-indigo-300 uppercase">Panel {page * perPage + i + 1}</div>
            {typeof p.svg === "string" && (
              <iframe
                title={`Comic panel ${i + 1}`}
                sandbox=""
                srcDoc={`<!doctype html><body style="margin:0;background:#16171d">${p.svg}</body>`}
                className="w-full h-36 rounded-xl"
              />
            )}
            <p className="text-xs italic text-[#b9bcc9]">{String(p.visualPrompt ?? p.description ?? p.scene ?? "")}</p>
            {(Boolean(p.dialogue) || Boolean(p.caption)) && (
              <div className="mt-auto rounded-2xl bg-white text-[#131316] px-3.5 py-2 text-xs font-medium shadow">
                {String(p.dialogue ?? p.caption)}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="flex justify-between">
        <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/8 disabled:opacity-35 text-xs text-white cursor-pointer">
          <ChevronLeft className="w-4 h-4" /> Prev page
        </button>
        <button onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} disabled={page >= pageCount - 1} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/8 disabled:opacity-35 text-xs text-white cursor-pointer">
          Next page <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

/* ── Main Artifact Viewer Modal ── */
export function StudioArtifactViewerModal({ artifact, onClose, onRegenerate, onAskChat }: ViewerModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const body = () => {
    switch (artifact.type) {
      case "report": return <ReportViewer artifact={artifact} />;
      case "flashcards": return <FlashcardsViewer artifact={artifact} />;
      case "quiz": return <QuizViewer artifact={artifact} />;
      case "mind_map": return <MindMapViewer artifact={artifact} onAskChat={(q) => { onAskChat(q); onClose(); }} />;
      case "audio": return <AudioViewer artifact={artifact} />;
      case "slides": return <SlidesViewer artifact={artifact} />;
      case "video": return <VideoViewer artifact={artifact} />;
      case "infographic": return <InfographicViewer artifact={artifact} />;
      case "site": return <SiteViewer artifact={artifact} />;
      case "comic": return <ComicsViewer artifact={artifact} />;
      default: return <ReportViewer artifact={artifact} />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={artifact.title}
    >
      <div className="w-full max-w-4xl max-h-[90vh] rounded-3xl bg-[#1b1c20] border border-white/10 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-white truncate">{artifact.title}</h2>
            <span className="text-[11px] uppercase text-[#989aa6]">{artifact.type.replace("_", " ")}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onRegenerate(artifact.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/8 hover:bg-white/14 text-xs text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Regenerate
            </button>
            <button
              onClick={onClose}
              aria-label="Close viewer"
              className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <div className="p-5 sm:p-6 overflow-y-auto flex-1">{body()}</div>
      </div>
    </div>
  );
}

/* ── Board Snapshots Gallery Modal (OCR Review & Edit) ── */
interface BoardSnapshot {
  id: string;
  title: string;
  extractedText: string | null;
  lectureTimestampSec?: number | null;
  status: string;
  createdAt: string;
}

export function BoardSnapshotsModal({
  notebookId,
  onClose,
  onUpdated,
}: {
  notebookId: string;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const [snapshots, setSnapshots] = useState<BoardSnapshot[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ snapshots?: BoardSnapshot[]; boardSnapshots?: BoardSnapshot[] }>(
      `/notebooks/${notebookId}/board-snapshots`
    )
      .then((res) => {
        const list = res.snapshots ?? res.boardSnapshots ?? [];
        setSnapshots(list);
        const init: Record<string, string> = {};
        for (const s of list) init[s.id] = s.extractedText ?? "";
        setDrafts(init);
      })
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, [notebookId]);

  const saveOcr = async (id: string) => {
    setSavingId(id);
    setError(null);
    try {
      await api(`/board-snapshots/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ extractedText: drafts[id] ?? "" }),
      });
      setSavedId(id);
      setTimeout(() => setSavedId((cur) => (cur === id ? null : cur)), 2000);
      onUpdated?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Board snapshots gallery"
    >
      <div className="w-full max-w-3xl max-h-[86vh] rounded-3xl bg-[#1b1c20] border border-white/10 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-indigo-400" />
            <div>
              <h2 className="text-base font-semibold text-white">Board Snapshots & OCR Review</h2>
              <p className="text-xs text-[#989aa6]">Correct any OCR text or LaTeX before regenerating Studio outputs.</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close board snapshots" className="p-1.5 rounded-full hover:bg-white/10 text-[#989aa6] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {loading && <div className="text-xs text-[#989aa6] flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading snapshots…</div>}
          {error && <div className="text-xs text-red-300">{error}</div>}
          {!loading && snapshots.length === 0 && (
            <div className="rounded-2xl border border-dashed border-white/10 p-10 text-center text-xs text-[#989aa6]">
              No board photos captured yet. Use the Camera button in the workspace or Lecture Mode to snap whiteboards & slides.
            </div>
          )}
          {snapshots.map((snap) => (
            <div key={snap.id} className="rounded-2xl bg-[#131316] border border-white/8 p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <div className="font-semibold text-white">{snap.title}</div>
                <span className="text-[#8d90a0]">
                  {snap.lectureTimestampSec != null
                    ? `${Math.floor(snap.lectureTimestampSec / 60)}:${String(snap.lectureTimestampSec % 60).padStart(2, "0")}`
                    : snap.status}
                </span>
              </div>
              <textarea
                rows={4}
                value={drafts[snap.id] ?? ""}
                onChange={(e) => setDrafts((d) => ({ ...d, [snap.id]: e.target.value }))}
                aria-label={`OCR text for ${snap.title}`}
                className="w-full rounded-xl bg-[#1b1c20] border border-white/10 p-3 text-xs font-mono text-[#e2e3ec] focus:outline-none focus:border-indigo-400"
              />
              <div className="flex justify-end">
                <button
                  onClick={() => void saveOcr(snap.id)}
                  disabled={savingId === snap.id}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
                >
                  {savedId === snap.id ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                  {savedId === snap.id ? "Saved" : savingId === snap.id ? "Saving…" : "Save OCR fix"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
