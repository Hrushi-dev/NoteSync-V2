import JSZip from "jszip";
import type {
  FlashcardsContent,
  MindMapContent,
  MindMapNode,
  QuizContent,
  ReportContent,
} from "./types.js";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sanitizeTsvCell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\t/g, " ").trim();
}

function renderInlineMarkdownHtml(raw: string): string {
  let s = escapeHtml(raw);
  // Inline code
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Bold
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  // Inline numeric citations [1]
  s = s.replace(/\[(\d+)\]/g, '<span class="cite">[$1]</span>');
  return s;
}

function markdownToSafeHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inUl = false;
  let inOl = false;
  let inCode = false;
  let codeLines: string[] = [];

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      closeLists();
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      closeLists();
      out.push("<hr />");
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const level = Math.min(4, hMatch[1].length);
      out.push(`<h${level}>${renderInlineMarkdownHtml(hMatch[2])}</h${level}>`);
      continue;
    }
    if (trimmed.startsWith("> ")) {
      closeLists();
      out.push(`<blockquote>${renderInlineMarkdownHtml(trimmed.slice(2))}</blockquote>`);
      continue;
    }
    const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${renderInlineMarkdownHtml(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${renderInlineMarkdownHtml(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    out.push(`<p>${renderInlineMarkdownHtml(trimmed)}</p>`);
  }

  closeLists();
  if (inCode && codeLines.length > 0) {
    out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  return out.join("\n");
}

function wrapPrintableHtml(title: string, bodyHtml: string, subtitle?: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    color: #18181b;
    max-width: 820px;
    margin: 0 auto;
    padding: 40px 28px;
    line-height: 1.65;
  }
  header { border-bottom: 2px solid #e4e4e7; padding-bottom: 16px; margin-bottom: 28px; }
  h1 { font-size: 1.9rem; margin: 0 0 6px; color: #09090b; }
  h2 { font-size: 1.35rem; margin: 28px 0 10px; color: #18181b; border-bottom: 1px solid #f4f4f5; padding-bottom: 4px; }
  h3 { font-size: 1.1rem; margin: 20px 0 8px; color: #27272a; }
  .subtitle { color: #71717a; font-size: 0.92rem; margin: 0; }
  .summary { background: #f4f4f5; border-left: 4px solid #6366f1; padding: 14px 18px; border-radius: 6px; margin: 18px 0 24px; }
  blockquote { border-left: 3px solid #a1a1aa; margin: 14px 0; padding: 6px 14px; color: #3f3f46; }
  pre { background: #f4f4f5; padding: 12px 14px; border-radius: 6px; overflow-x: auto; font-size: 0.88rem; }
  code { background: #f4f4f5; padding: 1px 5px; border-radius: 4px; font-size: 0.9em; }
  pre code { background: transparent; padding: 0; }
  .cite { font-size: 0.78em; font-weight: 600; color: #4f46e5; vertical-align: super; }
  .question-card { border: 1px solid #e4e4e7; border-radius: 8px; padding: 16px 18px; margin-bottom: 16px; break-inside: avoid; }
  .options { list-style: upper-alpha; padding-left: 22px; margin: 10px 0; }
  .answer-key { margin-top: 32px; border-top: 2px solid #e4e4e7; padding-top: 18px; page-break-before: always; }
  .meta { font-size: 0.85rem; color: #52525b; }
  @media print {
    body { padding: 12px; max-width: none; }
    .no-print { display: none; }
  }
</style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    ${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ""}
  </header>
  ${bodyHtml}
</body>
</html>`;
}

// ── Reports Exporters ──────────────────────────────────────────

export function exportReportToMarkdown(report: ReportContent): string {
  const parts: string[] = [];
  const trimmedMd = report.markdown.trim();
  if (trimmedMd) {
    if (!trimmedMd.startsWith("# ")) {
      parts.push(`# ${report.title}`);
    }
    parts.push(trimmedMd);
  } else {
    parts.push(`# ${report.title}`);
    if (report.summary) parts.push(report.summary);
    for (const section of report.sections) {
      parts.push(`## ${section.heading}\n\n${section.content}`);
    }
  }

  const allCitations = report.sections.flatMap((s) => s.citations ?? []);
  if (allCitations.length > 0 && !/##\s+sources/i.test(trimmedMd)) {
    const unique = new Map<string, string>();
    for (const c of allCitations) {
      if (!unique.has(c.sourceId)) {
        unique.set(c.sourceId, c.sourceTitle);
      }
    }
    const sourceLines = Array.from(unique.values()).map((title, i) => `${i + 1}. ${title}`);
    parts.push(`---\n\n## Sources\n\n${sourceLines.join("\n")}`);
  }

  return `${parts.join("\n\n").trim()}\n`;
}

export function exportReportToHtml(report: ReportContent): string {
  const summaryHtml = report.summary
    ? `<div class="summary"><strong>Summary</strong><p style="margin:6px 0 0">${renderInlineMarkdownHtml(report.summary)}</p></div>`
    : "";
  const contentHtml = markdownToSafeHtml(report.markdown || "");
  const subtitle = `Report (${report.subtype.replace(/_/g, " ")}) · Language: ${report.language} · Generated ${report.generatedAt.slice(0, 10)}`;
  return wrapPrintableHtml(report.title, `${summaryHtml}\n${contentHtml}`, subtitle);
}

function makeDocxRuns(text: string): string {
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  const parts = text.split(tokenRegex).filter((p) => p.length > 0);
  if (parts.length === 0) return "<w:r><w:t></w:t></w:r>";

  return parts
    .map((part) => {
      let rPr = "";
      let content = part;
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        rPr = "<w:rPr><w:b/></w:rPr>";
        content = part.slice(2, -2);
      } else if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        rPr = "<w:rPr><w:i/></w:rPr>";
        content = part.slice(1, -1);
      } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        rPr = '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr>';
        content = part.slice(1, -1);
      }
      return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(content)}</w:t></w:r>`;
    })
    .join("");
}

function makeDocxParagraph(text: string, style?: string): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}${makeDocxRuns(text)}</w:p>`;
}

/**
 * Generates a valid, dependency-free OpenXML `.docx` Word document using JSZip.
 */
export async function exportReportToDocx(report: ReportContent): Promise<Buffer> {
  const zip = new JSZip();

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:color w:val="18181B"/></w:rPr>
    <w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="44"/><w:color w:val="09090B"/></w:rPr>
    <w:pPr><w:spacing w:after="160"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle">
    <w:name w:val="Subtitle"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:i/><w:sz w:val="20"/><w:color w:val="71717A"/></w:rPr>
    <w:pPr><w:spacing w:after="240"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1E1B4B"/></w:rPr>
    <w:pPr><w:spacing w:before="280" w:after="120"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="312E81"/></w:rPr>
    <w:pPr><w:spacing w:before="220" w:after="80"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="23"/><w:color w:val="3F3F46"/></w:rPr>
    <w:pPr><w:spacing w:before="160" w:after="60"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph">
    <w:name w:val="List Paragraph"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:ind w:left="480"/><w:spacing w:after="60"/></w:pPr>
  </w:style>
</w:styles>`
  );

  const bodyBlocks: string[] = [
    makeDocxParagraph(report.title, "Title"),
    makeDocxParagraph(
      `${report.subtype.replace(/_/g, " ").toUpperCase()} · Language: ${report.language} · Generated ${report.generatedAt.slice(0, 10)}`,
      "Subtitle"
    ),
  ];

  if (report.summary) {
    bodyBlocks.push(makeDocxParagraph(`Executive Summary: ${report.summary}`));
  }

  const lines = (report.markdown || "").replace(/\r\n/g, "\n").split("\n");
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^---+$/.test(line)) continue;
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const style = `Heading${hMatch[1].length}`;
      bodyBlocks.push(makeDocxParagraph(hMatch[2], style));
      continue;
    }
    const bulletMatch = line.match(/^[-*+]\s+(.+)$/);
    if (bulletMatch) {
      bodyBlocks.push(makeDocxParagraph(`• ${bulletMatch[1]}`, "ListParagraph"));
      continue;
    }
    const numMatch = line.match(/^(\d+\.)\s+(.+)$/);
    if (numMatch) {
      bodyBlocks.push(makeDocxParagraph(`${numMatch[1]} ${numMatch[2]}`, "ListParagraph"));
      continue;
    }
    if (line.startsWith("> ")) {
      bodyBlocks.push(makeDocxParagraph(line.slice(2), "Subtitle"));
      continue;
    }
    bodyBlocks.push(makeDocxParagraph(line));
  }

  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyBlocks.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`
  );

  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ── Flashcards Exporters ───────────────────────────────────────

export function exportFlashcardsToCsv(deck: FlashcardsContent): string {
  const header = ["id", "front", "back", "tag", "difficulty", "ease", "interval_days", "reps", "citation"];
  const rows = deck.cards.map((card) =>
    [
      card.id,
      card.front,
      card.back,
      card.tag,
      card.difficulty,
      card.ease,
      card.intervalDays,
      card.reps,
      card.citation ? `${card.citation.sourceTitle}${card.citation.quote ? `: ${card.citation.quote}` : ""}` : "",
    ]
      .map(escapeCsvCell)
      .join(",")
  );
  return [header.join(","), ...rows].join("\n") + "\n";
}

export function exportFlashcardsToAnkiTsv(deck: FlashcardsContent): string {
  const metaHeaders = [
    "#separator:tab",
    "#html:false",
    "#tags column:3",
    "#columns:Front\tBack\tTags\tDifficulty\tCitation",
  ];
  const rows = deck.cards.map((card) => {
    const tag = sanitizeTsvCell(card.tag || "General").replace(/\s+/g, "_");
    const citation = card.citation
      ? sanitizeTsvCell(`${card.citation.sourceTitle}${card.citation.quote ? ` — ${card.citation.quote}` : ""}`)
      : "";
    return [
      sanitizeTsvCell(card.front),
      sanitizeTsvCell(card.back),
      tag,
      sanitizeTsvCell(card.difficulty),
      citation,
    ].join("\t");
  });
  return [...metaHeaders, ...rows].join("\n") + "\n";
}

// ── Quiz Exporters ─────────────────────────────────────────────

export function exportQuizToJson(quiz: QuizContent): string {
  return JSON.stringify(quiz, null, 2);
}

export function exportQuizToHtml(quiz: QuizContent): string {
  const questionBlocks = quiz.questions
    .map((q, idx) => {
      const opts = q.options.map((opt) => `<li>${escapeHtml(opt)}</li>`).join("\n");
      return `<div class="question-card">
        <p><strong>Q${idx + 1}.</strong> ${escapeHtml(q.question)}</p>
        <ol class="options">${opts}</ol>
        ${q.hint ? `<p class="meta"><em>Hint:</em> ${escapeHtml(q.hint)}</p>` : ""}
      </div>`;
    })
    .join("\n");

  const letters = ["A", "B", "C", "D"];
  const answerBlocks = quiz.questions
    .map((q, idx) => {
      const cite = q.citation
        ? ` <span class="meta">(${escapeHtml(q.citation.sourceTitle)}${q.citation.quote ? ` — "${escapeHtml(q.citation.quote)}"` : ""})</span>`
        : "";
      return `<p><strong>Q${idx + 1}: ${letters[q.correctIndex] ?? "A"}</strong> — ${escapeHtml(q.options[q.correctIndex] ?? "")}<br />
      <span class="meta">${escapeHtml(q.explanation)}</span>${cite}</p>`;
    })
    .join("\n");

  const subtitle = `Quiz · Difficulty: ${quiz.difficulty} · ${quiz.questions.length} questions · Language: ${quiz.language}`;
  return wrapPrintableHtml(
    quiz.title,
    `${questionBlocks}\n<section class="answer-key"><h2>Answer Key &amp; Explanations</h2>${answerBlocks}</section>`,
    subtitle
  );
}

// ── Mind Map SVG Exporter ──────────────────────────────────────

interface LayoutNode {
  node: MindMapNode;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  children: LayoutNode[];
}

const BRANCH_COLORS = ["#818cf8", "#34d399", "#fbbf24", "#f472b6", "#38bdf8", "#a78bfa"];

function wrapLabelLines(text: string, maxChars: number, maxLines = 2): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current) {
    if (lines.length >= maxLines) {
      lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(0, maxChars - 1))}…`;
    } else {
      lines.push(current.length > maxChars ? `${current.slice(0, maxChars - 1)}…` : current);
    }
  }
  return lines.length > 0 ? lines : [text.slice(0, maxChars)];
}

/**
 * Deterministic, standalone dark-theme SVG renderer for hierarchical mind maps.
 */
export function exportMindMapToSvg(mindMap: MindMapContent): string {
  const colWidth = 240;
  const colGap = 56;
  const nodeHeightBase = 44;
  const rowGap = 20;
  const padX = 40;
  const padY = 64;

  let nextLeafY = padY;
  let maxDepth = 0;

  const measure = (node: MindMapNode, depth: number): LayoutNode => {
    if (depth > maxDepth) maxDepth = depth;
    const width = depth === 0 ? 220 : colWidth;
    const labelLines = wrapLabelLines(node.label, depth === 0 ? 24 : 28, 2);
    const height = Math.max(nodeHeightBase, 20 + labelLines.length * 16);
    const x = padX + depth * (colWidth + colGap);

    const children = (node.children ?? []).map((child) => measure(child, depth + 1));
    let y: number;
    if (children.length === 0) {
      y = nextLeafY;
      nextLeafY += height + rowGap;
    } else {
      const first = children[0];
      const last = children[children.length - 1];
      const center = (first.y + first.height / 2 + last.y + last.height / 2) / 2;
      y = center - height / 2;
    }

    return { node, depth, x, y, width, height, children };
  };

  const rootLayout = measure(mindMap.root, 0);
  const svgWidth = Math.max(640, padX * 2 + (maxDepth + 1) * colWidth + maxDepth * colGap);
  const svgHeight = Math.max(320, nextLeafY + 24);

  const edges: string[] = [];
  const boxes: string[] = [];

  const renderTree = (item: LayoutNode, colorIndex: number) => {
    const accent = item.depth === 0 ? "#6366f1" : BRANCH_COLORS[colorIndex % BRANCH_COLORS.length];
    const startX = item.x + item.width;
    const startY = item.y + item.height / 2;

    item.children.forEach((child, idx) => {
      const branchIdx = item.depth === 0 ? idx : colorIndex;
      const edgeColor = BRANCH_COLORS[branchIdx % BRANCH_COLORS.length];
      const endX = child.x;
      const endY = child.y + child.height / 2;
      const midX = (startX + endX) / 2;
      edges.push(
        `<path d="M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}" fill="none" stroke="${edgeColor}" stroke-opacity="0.65" stroke-width="2" />`
      );
      renderTree(child, branchIdx);
    });

    const lines = wrapLabelLines(item.node.label, item.depth === 0 ? 24 : 28, 2);
    const fill = item.depth === 0 ? "#312e81" : "#1b1c20";
    const stroke = item.depth === 0 ? "#818cf8" : accent;
    const textColor = item.depth === 0 ? "#f8fafc" : "#e4e4e7";
    const textStartY = item.y + item.height / 2 - (lines.length - 1) * 7.5 + 4.5;

    const tspans = lines
      .map(
        (ln, i) =>
          `<tspan x="${item.x + 14}" dy="${i === 0 ? 0 : 15}">${escapeXml(ln)}</tspan>`
      )
      .join("");

    boxes.push(
      `<g data-node-id="${escapeXml(item.node.id)}">` +
        `<rect x="${item.x}" y="${item.y}" width="${item.width}" height="${item.height}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="${item.depth === 0 ? 2 : 1.5}" />` +
        `<rect x="${item.x}" y="${item.y + 8}" width="4" height="${Math.max(12, item.height - 16)}" rx="2" fill="${accent}" />` +
        `<text x="${item.x + 14}" y="${textStartY}" fill="${textColor}" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="${item.depth === 0 ? 13.5 : 12.5}" font-weight="${item.depth === 0 ? 700 : 500}">${tspans}</text>` +
        (item.node.summary ? `<title>${escapeXml(item.node.summary)}</title>` : "") +
        `</g>`
    );
  };

  renderTree(rootLayout, 0);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="${escapeXml(mindMap.title)}">
  <rect width="100%" height="100%" fill="#131316" rx="16" />
  <text x="${padX}" y="34" fill="#f4f4f5" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="16" font-weight="700">${escapeXml(mindMap.title)}</text>
  <g class="edges">
    ${edges.join("\n    ")}
  </g>
  <g class="nodes">
    ${boxes.join("\n    ")}
  </g>
</svg>`;
}

// ── Unified Export Dispatcher ──────────────────────────────────

export interface ExportResult {
  buffer: Buffer;
  mimeType: string;
  ext: string;
}

export async function exportStructuredArtifact(
  type: string,
  content: Record<string, unknown>,
  format: string
): Promise<ExportResult | null> {
  const fmt = format.toLowerCase();

  if (fmt === "json") {
    return {
      buffer: Buffer.from(JSON.stringify(content, null, 2), "utf8"),
      mimeType: "application/json; charset=utf-8",
      ext: "json",
    };
  }

  if (type === "report") {
    const report = content as unknown as ReportContent;
    if (fmt === "md") {
      return {
        buffer: Buffer.from(exportReportToMarkdown(report), "utf8"),
        mimeType: "text/markdown; charset=utf-8",
        ext: "md",
      };
    }
    if (fmt === "html") {
      return {
        buffer: Buffer.from(exportReportToHtml(report), "utf8"),
        mimeType: "text/html; charset=utf-8",
        ext: "html",
      };
    }
    if (fmt === "docx") {
      return {
        buffer: await exportReportToDocx(report),
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ext: "docx",
      };
    }
  }

  if (type === "flashcards") {
    const deck = content as unknown as FlashcardsContent;
    if (fmt === "csv") {
      return {
        buffer: Buffer.from(exportFlashcardsToCsv(deck), "utf8"),
        mimeType: "text/csv; charset=utf-8",
        ext: "csv",
      };
    }
    if (fmt === "anki" || fmt === "tsv" || fmt === "txt") {
      return {
        buffer: Buffer.from(exportFlashcardsToAnkiTsv(deck), "utf8"),
        mimeType: "text/tab-separated-values; charset=utf-8",
        ext: "tsv",
      };
    }
  }

  if (type === "quiz") {
    const quiz = content as unknown as QuizContent;
    if (fmt === "html") {
      return {
        buffer: Buffer.from(exportQuizToHtml(quiz), "utf8"),
        mimeType: "text/html; charset=utf-8",
        ext: "html",
      };
    }
  }

  if (type === "mind_map") {
    const mindMap = content as unknown as MindMapContent;
    if (fmt === "svg") {
      return {
        buffer: Buffer.from(exportMindMapToSvg(mindMap), "utf8"),
        mimeType: "image/svg+xml; charset=utf-8",
        ext: "svg",
      };
    }
  }

  if (type === "site" && fmt === "html") {
    const html =
      typeof content.html === "string"
        ? content.html
        : typeof content.content === "string"
          ? content.content
          : "";
    if (html) {
      return {
        buffer: Buffer.from(html, "utf8"),
        mimeType: "text/html; charset=utf-8",
        ext: "html",
      };
    }
  }

  if (type === "infographic" && fmt === "svg" && typeof content.svg === "string") {
    return {
      buffer: Buffer.from(content.svg, "utf8"),
      mimeType: "image/svg+xml; charset=utf-8",
      ext: "svg",
    };
  }

  return null;
}
