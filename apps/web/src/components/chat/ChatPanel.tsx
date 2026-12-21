import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Send,
  SlidersHorizontal,
  Trash2,
  BookmarkPlus,
  Check,
  Sparkles,
  Loader2,
  AlertCircle,
  BookOpen,
  Square,
  Cpu,
} from "lucide-react";
import { api, type NotebookItem } from "../../lib/api";

export interface CitationItem {
  index: number;
  sourceId: string;
  sourceTitle: string;
  chunkId?: string | null;
  pageNumber?: number | null;
  startSec?: number | null;
  endSec?: number | null;
  quote: string;
}

export interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: CitationItem[];
  followUps?: string[];
  createdAt?: string;
}

interface ChatConfig {
  style: "default" | "concise" | "explanatory" | "socratic";
  length: "short" | "default" | "long";
  persona: string;
}

interface Props {
  notebook: NotebookItem;
  selectedCount: number;
  pendingQuestion?: { id: number; text: string } | null;
  onPendingQuestionConsumed?: () => void;
  onOpenCitation: (citation: CitationItem) => void;
  onNoteSaved?: () => void;
  onNotebookUpdated?: (nb: NotebookItem) => void;
}

function parseCitations(raw: unknown): CitationItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .map((c, i) => ({
      index: typeof c.index === "number" ? c.index : i + 1,
      sourceId: String(c.sourceId ?? ""),
      sourceTitle: String(c.sourceTitle ?? "Source"),
      chunkId: typeof c.chunkId === "string" ? c.chunkId : null,
      pageNumber: typeof c.pageNumber === "number" ? c.pageNumber : null,
      startSec: typeof c.startSec === "number" ? c.startSec : null,
      endSec: typeof c.endSec === "number" ? c.endSec : null,
      quote: String(c.quote ?? ""),
    }));
}

function parseStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x)).filter(Boolean);
}

/**
 * Lightweight, XSS-safe inline Markdown + clickable [N] citation renderer.
 */
function renderInline(
  text: string,
  citations: CitationItem[],
  onOpenCitation: (c: CitationItem) => void,
  keyPrefix: string
): ReactNode[] {
  const tokenRe = /(\[\d+\]|\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
  const parts = text.split(tokenRe);
  const citationMap = new Map(citations.map((c) => [c.index, c]));

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    const citeMatch = part.match(/^\[(\d+)\]$/);
    if (citeMatch) {
      const num = Number(citeMatch[1]);
      const cite = citationMap.get(num);
      if (cite) {
        return (
          <button
            key={key}
            type="button"
            onClick={() => onOpenCitation(cite)}
            title={`${cite.sourceTitle}${cite.pageNumber ? ` (p. ${cite.pageNumber})` : ""}: ${cite.quote.slice(0, 120)}`}
            aria-label={`View citation ${num}: ${cite.sourceTitle}`}
            className="inline-flex items-center justify-center min-w-[1.25rem] h-[1.15rem] px-1 mx-0.5 -translate-y-0.5 rounded-md bg-indigo-500/25 hover:bg-indigo-500/45 border border-indigo-400/40 text-[10px] font-semibold text-indigo-200 align-middle transition cursor-pointer"
          >
            {num}
          </button>
        );
      }
      return (
        <span
          key={key}
          className="inline-flex items-center justify-center min-w-[1.15rem] h-[1.1rem] px-1 mx-0.5 rounded bg-white/10 text-[10px] text-[#c7c9d6] align-middle"
        >
          {num}
        </span>
      );
    }

    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={key} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }

    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-black/35 border border-white/10 text-[12px] font-mono text-indigo-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={key} className="italic text-[#e5e6f0]">
          {part.slice(1, -1)}
        </em>
      );
    }

    return <span key={key}>{part}</span>;
  });
}

function MarkdownMessage({
  content,
  citations,
  onOpenCitation,
}: {
  content: string;
  citations: CitationItem[];
  onOpenCitation: (c: CitationItem) => void;
}) {
  const blocks = useMemo(() => {
    const lines = content.split("\n");
    const out: Array<
      | { kind: "heading"; level: number; text: string }
      | { kind: "ul"; items: string[] }
      | { kind: "ol"; items: string[] }
      | { kind: "code"; lang: string; text: string }
      | { kind: "p"; text: string }
    > = [];

    let i = 0;
    while (i < lines.length) {
      const line = lines[i] ?? "";

      if (line.trim().startsWith("```")) {
        const lang = line.trim().slice(3).trim();
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
          codeLines.push(lines[i] ?? "");
          i += 1;
        }
        i += 1;
        out.push({ kind: "code", lang, text: codeLines.join("\n") });
        continue;
      }

      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        out.push({ kind: "heading", level: heading[1].length, text: heading[2] });
        i += 1;
        continue;
      }

      if (/^\s*[-*•]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i] ?? "")) {
          items.push((lines[i] ?? "").replace(/^\s*[-*•]\s+/, ""));
          i += 1;
        }
        out.push({ kind: "ul", items });
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
          items.push((lines[i] ?? "").replace(/^\s*\d+\.\s+/, ""));
          i += 1;
        }
        out.push({ kind: "ol", items });
        continue;
      }

      if (!line.trim()) {
        i += 1;
        continue;
      }

      const para: string[] = [line];
      i += 1;
      while (
        i < lines.length &&
        (lines[i] ?? "").trim() &&
        !(lines[i] ?? "").trim().startsWith("```") &&
        !/^(#{1,4})\s+/.test(lines[i] ?? "") &&
        !/^\s*[-*•]\s+/.test(lines[i] ?? "") &&
        !/^\s*\d+\.\s+/.test(lines[i] ?? "")
      ) {
        para.push(lines[i] ?? "");
        i += 1;
      }
      out.push({ kind: "p", text: para.join(" ") });
    }
    return out;
  }, [content]);

  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-[#e3e4ee]">
      {blocks.map((b, idx) => {
        if (b.kind === "heading") {
          const cls =
            b.level === 1
              ? "text-base font-semibold text-white pt-1"
              : b.level === 2
                ? "text-[15px] font-semibold text-white pt-1"
                : "text-sm font-semibold text-indigo-100";
          return (
            <div key={idx} className={cls}>
              {renderInline(b.text, citations, onOpenCitation, `h-${idx}`)}
            </div>
          );
        }
        if (b.kind === "code") {
          return (
            <pre
              key={idx}
              className="rounded-xl bg-[#0e0e11] border border-white/10 p-3 text-xs font-mono text-indigo-100 overflow-x-auto"
            >
              <code>{b.text}</code>
            </pre>
          );
        }
        if (b.kind === "ul") {
          return (
            <ul key={idx} className="list-disc pl-5 space-y-1">
              {b.items.map((item, j) => (
                <li key={j}>{renderInline(item, citations, onOpenCitation, `ul-${idx}-${j}`)}</li>
              ))}
            </ul>
          );
        }
        if (b.kind === "ol") {
          return (
            <ol key={idx} className="list-decimal pl-5 space-y-1">
              {b.items.map((item, j) => (
                <li key={j}>{renderInline(item, citations, onOpenCitation, `ol-${idx}-${j}`)}</li>
              ))}
            </ol>
          );
        }
        return <p key={idx}>{renderInline(b.text, citations, onOpenCitation, `p-${idx}`)}</p>;
      })}
    </div>
  );
}

export function ChatPanel({
  notebook,
  selectedCount,
  pendingQuestion,
  onPendingQuestionConsumed,
  onOpenCitation,
  onNoteSaved,
  onNotebookUpdated,
}: Props) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [streamStage, setStreamStage] = useState<string | null>(null);
  const [streamEtaSec, setStreamEtaSec] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  const [configSavedNotice, setConfigSavedNotice] = useState(false);
  const [config, setConfig] = useState<ChatConfig>({
    style: (notebook.chatConfig?.style as ChatConfig["style"]) || "default",
    length: (notebook.chatConfig?.length as ChatConfig["length"]) || "default",
    persona: notebook.chatConfig?.persona || "",
  });

  const bottomRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamStartedAtRef = useRef<number | null>(null);
  const lastConsumedPending = useRef<number | null>(null);
  const lastQuestionRef = useRef<string | null>(null);
  const [switchingLocal, setSwitchingLocal] = useState(false);

  useEffect(() => {
    if (!streaming) return;
    const tick = () => {
      if (streamStartedAtRef.current !== null) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - streamStartedAtRef.current) / 1000)));
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [streaming]);

  const defaultEta = useMemo(() => {
    if (selectedCount <= 2) return { label: "~8–20s", targetSec: 18 };
    if (selectedCount <= 6) return { label: "~10–25s", targetSec: 22 };
    return { label: "~15–35s", targetSec: 30 };
  }, [selectedCount]);

  const etaLabel = streamEtaSec !== null ? `~${streamEtaSec}s` : defaultEta.label;
  const etaTargetSec = streamEtaSec !== null ? Math.max(5, streamEtaSec) : defaultEta.targetSec;
  const stageLabel =
    streamStage === "searching"
      ? "Searching sources…"
      : streamStage === "generating"
        ? "Generating grounded answer…"
        : streamStage
          ? `${streamStage.charAt(0).toUpperCase()}${streamStage.slice(1)}…`
          : "Searching sources & generating grounded answer…";

  const cancelStream = () => {
    abortRef.current?.abort();
  };

  useEffect(() => {
    setConfig({
      style: (notebook.chatConfig?.style as ChatConfig["style"]) || "default",
      length: (notebook.chatConfig?.length as ChatConfig["length"]) || "default",
      persona: notebook.chatConfig?.persona || "",
    });
  }, [notebook.id, notebook.chatConfig?.style, notebook.chatConfig?.length, notebook.chatConfig?.persona]);

  useEffect(() => {
    setLoadingHistory(true);
    setError(null);
    setSavedIds({});
    api<{ messages: Array<Record<string, unknown>> }>(`/notebooks/${notebook.id}/chat`)
      .then((res) => {
        const mapped: ChatMessageItem[] = (res.messages ?? []).map((m) => ({
          id: String(m.id ?? crypto.randomUUID()),
          role: m.role === "user" ? "user" : "assistant",
          content: String(m.content ?? ""),
          citations: parseCitations(m.citations ?? (typeof m.citationsJson === "string" ? safeJson(m.citationsJson) : [])),
          followUps: parseStringList(m.followUps ?? (typeof m.followUpsJson === "string" ? safeJson(m.followUpsJson) : [])),
          createdAt: typeof m.createdAt === "string" ? m.createdAt : undefined,
        }));
        setMessages(mapped);
      })
      .catch((err) => {
        // Keep chat usable if endpoint not yet populated
        setError((err as Error).message);
      })
      .finally(() => setLoadingHistory(false));

    return () => {
      abortRef.current?.abort();
    };
  }, [notebook.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, streaming]);

  useEffect(() => {
    if (pendingQuestion && pendingQuestion.id !== lastConsumedPending.current) {
      lastConsumedPending.current = pendingQuestion.id;
      onPendingQuestionConsumed?.();
      void sendMessage(pendingQuestion.text);
    }
  }, [pendingQuestion]);

  const sendMessage = async (overrideText?: string) => {
    const q = (overrideText ?? input).trim();
    if (!q || streaming) return;
    lastQuestionRef.current = q;
    setInput("");
    setError(null);

    const userMsgId = `local-u-${Date.now()}`;
    const assistantMsgId = `local-a-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: q },
      { id: assistantMsgId, role: "assistant", content: "", citations: [], followUps: [] },
    ]);
    setStreaming(true);
    streamStartedAtRef.current = Date.now();
    setElapsedSec(0);
    setStreamStage(null);
    setStreamEtaSec(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch(`/api/v1/notebooks/${notebook.id}/chat/stream`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ message: q, question: q }),
        signal: controller.signal,
      });

      if (!res.ok) {
        let msg = `Chat request failed (${res.status})`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }

      if (!res.body) {
        throw new Error("Streaming response body is empty");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const applyEvent = (eventName: string, rawData: string) => {
        if (!rawData) return;
        let payload: unknown;
        try {
          payload = JSON.parse(rawData);
        } catch {
          payload = rawData;
        }

        if (eventName === "status") {
          if (typeof payload === "object" && payload !== null) {
            const obj = payload as { stage?: unknown; etaSeconds?: unknown };
            if (typeof obj.stage === "string" && obj.stage.trim()) {
              setStreamStage(obj.stage.trim());
            }
            if (typeof obj.etaSeconds === "number" && Number.isFinite(obj.etaSeconds) && obj.etaSeconds > 0) {
              setStreamEtaSec(Math.round(obj.etaSeconds));
            }
          }
        } else if (eventName === "token") {
          const delta =
            typeof payload === "string"
              ? payload
              : typeof payload === "object" && payload !== null
                ? String((payload as Record<string, unknown>).text ?? (payload as Record<string, unknown>).delta ?? (payload as Record<string, unknown>).token ?? "")
                : "";
          if (delta) {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, content: m.content + delta } : m))
            );
          }
        } else if (eventName === "citations") {
          const list = Array.isArray(payload)
            ? payload
            : (payload as { citations?: unknown[] })?.citations ?? [];
          const parsed = parseCitations(list);
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, citations: parsed } : m))
          );
        } else if (eventName === "followups") {
          const list = Array.isArray(payload)
            ? payload
            : (payload as { followUps?: unknown[]; followups?: unknown[] })?.followUps ??
              (payload as { followups?: unknown[] })?.followups ??
              [];
          const parsed = parseStringList(list);
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, followUps: parsed } : m))
          );
        } else if (eventName === "done") {
          const obj = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
          if (obj) {
            const realId = typeof obj.messageId === "string" ? obj.messageId : typeof obj.id === "string" ? obj.id : null;
            const fullContent = typeof obj.content === "string" ? obj.content : null;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      id: realId ?? m.id,
                      content: fullContent && !m.content ? fullContent : m.content,
                      citations: obj.citations ? parseCitations(obj.citations) : m.citations,
                      followUps: obj.followUps ? parseStringList(obj.followUps) : m.followUps,
                    }
                  : m
              )
            );
          }
        } else if (eventName === "error") {
          const errMsg =
            typeof payload === "string"
              ? payload
              : String((payload as Record<string, unknown>)?.error ?? (payload as Record<string, unknown>)?.message ?? "Chat error");
          setError(errMsg);
          setMessages((prev) => prev.filter((m) => !(m.id === assistantMsgId && !m.content)));
          setStreaming(false);
          streamStartedAtRef.current = null;
          setStreamStage(null);
          setStreamEtaSec(null);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split(/\r?\n\r?\n/);
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) {
          const lines = chunk.split(/\r?\n/);
          let eventName = "token";
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length > 0) {
            applyEvent(eventName, dataLines.join("\n"));
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError((err as Error).message);
      }
      setMessages((prev) => prev.filter((m) => !(m.id === assistantMsgId && !m.content)));
    } finally {
      setStreaming(false);
      streamStartedAtRef.current = null;
      setStreamStage(null);
      setStreamEtaSec(null);
      abortRef.current = null;
    }
  };

  const clearHistory = async () => {
    if (!confirm("Clear chat history for this notebook?")) return;
    try {
      await api(`/notebooks/${notebook.id}/chat`, { method: "DELETE" });
      setMessages([]);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const saveToNote = async (msg: ChatMessageItem) => {
    setSavingId(msg.id);
    try {
      const titleLine = msg.content.split("\n").find((l) => l.trim().length > 0) ?? "Chat answer";
      const cleanTitle = titleLine.replace(/^#+\s*/, "").slice(0, 72);
      await api(`/notebooks/${notebook.id}/chat/save-note`, {
        method: "POST",
        body: JSON.stringify({
          messageId: msg.id.startsWith("local-") ? undefined : msg.id,
          title: cleanTitle,
          content: msg.content,
        }),
      });
      setSavedIds((prev) => ({ ...prev, [msg.id]: true }));
      onNoteSaved?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingId(null);
    }
  };

  const saveChatConfig = async () => {
    setConfigSaving(true);
    setConfigSavedNotice(false);
    try {
      const res = await api<{ notebook: NotebookItem }>(`/notebooks/${notebook.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          chatConfig: {
            style: config.style,
            length: config.length,
            persona: config.persona.trim(),
          },
        }),
      });
      if (res.notebook) onNotebookUpdated?.(res.notebook);
      setConfigSavedNotice(true);
      setTimeout(() => setConfigSavedNotice(false), 2000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setConfigSaving(false);
    }
  };

  return (
    <main
      className="flex-1 rounded-2xl bg-[#1b1c20] border border-white/8 flex flex-col min-w-0 min-h-0"
      aria-label="Grounded RAG Chat"
    >
      <div className="px-5 py-3 border-b border-white/6 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-white">Chat</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/5 text-[#989aa6]">
            {selectedCount} {selectedCount === 1 ? "source" : "sources"}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              onClick={() => void clearHistory()}
              title="Clear chat history"
              aria-label="Clear chat history"
              className="p-1.5 rounded-lg hover:bg-red-500/15 text-[#989aa6] hover:text-red-300 transition cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => setShowConfig((v) => !v)}
            title="Customize chat style"
            aria-label="Customize chat style"
            aria-expanded={showConfig}
            className={`p-1.5 rounded-lg transition cursor-pointer ${
              showConfig ? "bg-indigo-500/20 text-indigo-200" : "hover:bg-white/10 text-[#989aa6] hover:text-white"
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>

      {showConfig && (
        <div className="mx-4 mt-3 rounded-2xl bg-[#131316] border border-white/10 p-3.5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-white">Chat customization</span>
            {configSavedNotice && (
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <Check className="w-3.5 h-3.5" /> Saved
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[#989aa6] mb-1" htmlFor="chat-style">
                Style
              </label>
              <select
                id="chat-style"
                value={config.style}
                onChange={(e) => setConfig((c) => ({ ...c, style: e.target.value as ChatConfig["style"] }))}
                className="w-full rounded-xl bg-[#1b1c20] border border-white/10 px-2.5 py-1.5 text-white focus:outline-none focus:border-indigo-400"
              >
                <option value="default">Balanced (default)</option>
                <option value="concise">Concise bullet points</option>
                <option value="explanatory">Deep explanatory tutor</option>
                <option value="socratic">Socratic questioning</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#989aa6] mb-1" htmlFor="chat-length">
                Response length
              </label>
              <select
                id="chat-length"
                value={config.length}
                onChange={(e) => setConfig((c) => ({ ...c, length: e.target.value as ChatConfig["length"] }))}
                className="w-full rounded-xl bg-[#1b1c20] border border-white/10 px-2.5 py-1.5 text-white focus:outline-none focus:border-indigo-400"
              >
                <option value="short">Short</option>
                <option value="default">Default</option>
                <option value="long">Long & thorough</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-[#989aa6] mb-1" htmlFor="chat-persona">
              Custom persona / instructions
            </label>
            <textarea
              id="chat-persona"
              rows={2}
              value={config.persona}
              onChange={(e) => setConfig((c) => ({ ...c, persona: e.target.value }))}
              placeholder="e.g., Explain like a friendly physics professor preparing me for an exam."
              className="w-full rounded-xl bg-[#1b1c20] border border-white/10 px-3 py-2 text-white placeholder:text-[#6f7282] focus:outline-none focus:border-indigo-400"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowConfig(false)}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[#c7c9d6] cursor-pointer"
            >
              Close
            </button>
            <button
              onClick={() => void saveChatConfig()}
              disabled={configSaving}
              className="px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white font-medium cursor-pointer"
            >
              {configSaving ? "Saving…" : "Save style"}
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
        {loadingHistory ? (
          <div className="h-full flex items-center justify-center text-xs text-[#989aa6] gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading conversation…
          </div>
        ) : messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center">
            <div className="max-w-xl w-full text-center space-y-6">
              <div>
                <div className="h-11 w-11 rounded-2xl bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center mx-auto mb-3">
                  <Sparkles className="w-5 h-5 text-indigo-300" />
                </div>
                <h2 className="text-2xl font-semibold tracking-tight text-white">
                  Let&apos;s explore your notebook…
                </h2>
                <p className="text-sm text-[#989aa6] mt-1.5">
                  Ask anything across your {selectedCount} selected source{selectedCount === 1 ? "" : "s"}. Every claim includes clickable inline citations.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
                {[
                  {
                    title: "Learn about a new topic",
                    prompt: "Give me a structured overview and key concepts from these sources.",
                  },
                  {
                    title: "Create something new",
                    prompt: "Draft a clear outline and executive summary from my selected sources.",
                  },
                  {
                    title: "Make progress on a project",
                    prompt: "List open questions, action items, and next steps from these notes.",
                  },
                ].map((card) => (
                  <button
                    key={card.title}
                    onClick={() => void sendMessage(card.prompt)}
                    className="rounded-2xl bg-[#23242b] hover:bg-[#2b2d36] border border-white/8 p-4 transition cursor-pointer"
                  >
                    <div className="text-xs font-medium text-white leading-snug">{card.title}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-3xl mx-auto space-y-5">
            {messages.map((m, idx) => {
              const isUser = m.role === "user";
              const isLastAssistant = !isUser && idx === messages.length - 1;
              return (
                <div key={m.id} className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
                  {isUser ? (
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-indigo-500/20 border border-indigo-400/25 px-4 py-2.5 text-sm text-white whitespace-pre-wrap">
                      {m.content}
                    </div>
                  ) : (
                    <div className="w-full rounded-2xl bg-[#16171c] border border-white/8 px-4 py-3.5 space-y-3">
                      {m.content ? (
                        <>
                          <MarkdownMessage
                            content={m.content}
                            citations={m.citations ?? []}
                            onOpenCitation={onOpenCitation}
                          />
                          {streaming && isLastAssistant && (
                            <div className="pt-2 border-t border-white/6 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#989aa6]">
                              <span className="inline-flex items-center gap-1.5 tabular-nums">
                                <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />
                                Streaming · {etaLabel} ({elapsedSec}s elapsed)
                              </span>
                              <button
                                type="button"
                                onClick={cancelStream}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/5 hover:bg-red-500/20 border border-white/10 hover:border-red-400/35 text-[#c7c9d6] hover:text-red-200 transition cursor-pointer"
                              >
                                <Square className="w-2.5 h-2.5 fill-current" />
                                Cancel
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="space-y-2.5 py-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 text-[#d6d7e2] min-w-0">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400 shrink-0" />
                              <span className="truncate">{stageLabel}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/25 text-[11px] text-indigo-200 tabular-nums">
                                {etaLabel} · {elapsedSec}s elapsed
                              </span>
                              <button
                                type="button"
                                onClick={cancelStream}
                                aria-label="Cancel answer generation"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/5 hover:bg-red-500/20 border border-white/10 hover:border-red-400/35 text-[11px] text-[#c7c9d6] hover:text-red-200 transition cursor-pointer"
                              >
                                <Square className="w-2.5 h-2.5 fill-current" />
                                Cancel
                              </button>
                            </div>
                          </div>
                          <div className="h-1 w-full rounded-full bg-white/8 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-400 transition-all duration-700 ease-out"
                              style={{
                                width: `${Math.min(95, Math.max(8, Math.round((elapsedSec / etaTargetSec) * 100)))}%`,
                              }}
                            />
                          </div>
                          <p className="text-[11px] text-[#8d90a0]">
                            You can switch tabs or come back — we&apos;ll keep working.
                          </p>
                        </div>
                      )}

                      {m.citations && m.citations.length > 0 && (
                        <div className="pt-2 border-t border-white/6 flex flex-wrap gap-1.5">
                          {m.citations.map((c) => (
                            <button
                              key={`${m.id}-cite-${c.index}`}
                              type="button"
                              onClick={() => onOpenCitation(c)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#22232b] hover:bg-indigo-500/20 border border-white/8 hover:border-indigo-400/40 text-[11px] text-[#c7c9d6] hover:text-indigo-100 transition cursor-pointer max-w-[240px]"
                            >
                              <span className="font-semibold text-indigo-300">[{c.index}]</span>
                              <BookOpen className="w-3 h-3 shrink-0 opacity-70" />
                              <span className="truncate">{c.sourceTitle}</span>
                              {c.pageNumber != null && <span className="text-[#8d90a0]">p.{c.pageNumber}</span>}
                            </button>
                          ))}
                        </div>
                      )}

                      {m.content && (!streaming || !isLastAssistant) && (
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => void saveToNote(m)}
                            disabled={savingId === m.id || savedIds[m.id]}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-[#c7c9d6] hover:text-white disabled:opacity-70 transition cursor-pointer"
                          >
                            {savedIds[m.id] ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                Saved to note
                              </>
                            ) : (
                              <>
                                <BookmarkPlus className="w-3.5 h-3.5" />
                                {savingId === m.id ? "Saving…" : "Save to note"}
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {isLastAssistant && !streaming && m.followUps && m.followUps.length > 0 && (
                        <div className="pt-1 flex flex-wrap gap-1.5">
                          {m.followUps.map((fq, fIdx) => (
                            <button
                              key={fIdx}
                              type="button"
                              onClick={() => void sendMessage(fq)}
                              className="px-3 py-1.5 rounded-full bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-400/25 text-xs text-indigo-200 transition text-left cursor-pointer"
                            >
                              {fq}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}

        {error && (
          <div className="max-w-3xl mx-auto rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-xs text-red-200 space-y-2.5">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="flex-1">{error}</span>
              <button onClick={() => setError(null)} className="underline cursor-pointer shrink-0">
                Dismiss
              </button>
            </div>
            {/timeout|aborted|503|504|429|high demand|overloaded|unavailable/i.test(error) && (
              <div className="pt-2 border-t border-red-400/20 flex flex-wrap items-center justify-between gap-2 text-[#e6e7f0]">
                <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-200">
                  <Cpu className="w-3.5 h-3.5" />
                  Cloud model is busy or timed out. Want to switch to a local GPU model (Ollama) to keep working?
                </span>
                <button
                  type="button"
                  disabled={switchingLocal}
                  onClick={async () => {
                    setSwitchingLocal(true);
                    try {
                      const hw = await api<{
                        ollamaReachable: boolean;
                        ollamaUrl: string;
                        installedLocalModels: string[];
                      }>("/providers/hardware");
                      if (!hw.ollamaReachable || hw.installedLocalModels.length === 0) {
                        setError(
                          "Ollama isn't running or has no local models installed yet. Open Settings → Local GPU Mode to install one."
                        );
                        return;
                      }
                      const chosen =
                        hw.installedLocalModels.find((m) => /qwen2\.5:3b|llama3\.2:3b|gemma3:4b/i.test(m)) ??
                        hw.installedLocalModels[0];
                      await api("/providers/ollama", {
                        method: "PUT",
                        body: JSON.stringify({
                          defaultChatModel: chosen,
                          baseUrl: hw.ollamaUrl,
                          enabled: true,
                        }),
                      });
                      const current = await api<{ taskRoutes?: Record<string, { provider: string; model?: string }> }>("/providers");
                      await api("/providers/routing", {
                        method: "PATCH",
                        body: JSON.stringify({
                          ...(current.taskRoutes ?? {}),
                          chat: { provider: "ollama", model: chosen },
                        }),
                      });
                      setError(null);
                      if (lastQuestionRef.current) {
                        void sendMessage(lastQuestionRef.current);
                      }
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setSwitchingLocal(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 text-[11px] font-medium transition cursor-pointer disabled:opacity-50"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  {switchingLocal ? "Switching…" : "Switch to Local Model & Retry"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="px-4 sm:px-5 pb-4 pt-2">
        <div className="rounded-2xl bg-[#131316] border border-white/12 px-4 py-2.5 flex items-center gap-3 focus-within:border-indigo-400/60 transition">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={
              selectedCount > 0 ? "Ask a question grounded in your sources…" : "Select sources on the left to ask grounded questions…"
            }
            aria-label="Ask a question"
            className="flex-1 bg-transparent text-sm text-white focus:outline-none placeholder:text-[#787b8a]"
          />
          <span className="hidden sm:inline text-xs text-[#8d90a0] whitespace-nowrap">
            {selectedCount} {selectedCount === 1 ? "source" : "sources"}
          </span>
          <button
            onClick={() => void sendMessage()}
            disabled={!input.trim() || streaming}
            aria-label="Send message"
            className="h-8 w-8 rounded-full bg-indigo-500 hover:bg-indigo-400 disabled:opacity-35 flex items-center justify-center transition cursor-pointer shrink-0"
          >
            {streaming ? <Loader2 className="w-3.5 h-3.5 text-white animate-spin" /> : <Send className="w-3.5 h-3.5 text-white" />}
          </button>
        </div>
        <p className="text-[11px] text-center text-[#757888] mt-2">
          NoteSync V2 cites your sources inline — click any [1] chip to inspect the exact passage.
        </p>
      </div>
    </main>
  );
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return [];
  }
}
