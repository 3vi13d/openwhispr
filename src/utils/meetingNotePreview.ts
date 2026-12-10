// Home recent-meeting rows. The stored transcript is JSON segments; the AI
// summary is Markdown. Neither should reach the row as source text.

const PREVIEW_MAX = 220;

export function hasMeetingSummary(note: { enhanced_content?: string | null }): boolean {
  return Boolean(note.enhanced_content?.trim());
}

export function meetingNotePreview(note: {
  title?: string | null;
  enhanced_content?: string | null;
  transcript?: string | null;
}): string {
  const summary = note.enhanced_content?.trim();
  const fromSummary = summary ? previewFromSummary(summary) : "";
  const text = fromSummary || previewFromTranscript(note.transcript);
  if (!text) return "";
  if (text === (note.title || "").trim()) return "";
  return text;
}

function previewFromSummary(markdown: string): string {
  return clip(purposeBody(markdown) || firstSummarySentence(markdown));
}

// "Purpose:" on its own line, a Purpose heading, or a heading whose text is Purpose.
function purposeBody(markdown: string): string {
  const lines = withoutFences(markdown).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const labeled = line.match(/^(?:#{1,6}\s+)?(?:\*\*|__)?purpose(?:\*\*|__)?\s*[:：]\s*(.*)$/i);
    const heading = line.match(/^(?:#{1,6}\s+)(?:\*\*|__)?purpose(?:\*\*|__)?\s*$/i);
    if (!labeled && !heading) continue;
    const parts: string[] = [];
    const rest = labeled?.[1]?.trim();
    if (rest) parts.push(rest);
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) {
        if (parts.length) break;
        continue;
      }
      if (/^#{1,6}\s+/.test(next)) break;
      parts.push(next);
      if (parts.join(" ").length > PREVIEW_MAX) break;
    }
    const text = plain(parts.join(" "));
    if (text) return text;
  }
  return "";
}

function firstSummarySentence(markdown: string): string {
  const lines = withoutFences(markdown).split("\n");
  const parts: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^#{1,6}\s+/.test(line) || /^[-*_]{3,}$/.test(line)) {
      if (parts.length) break;
      continue;
    }
    parts.push(line);
    if (parts.join(" ").length > PREVIEW_MAX) break;
  }
  const text = plain(parts.join(" "));
  if (!text) return "";
  const sentence = text.match(/^[\s\S]{1,240}?[.!?。！？](?=\s|$)/);
  return sentence ? sentence[0] : text;
}

function previewFromTranscript(raw: string | null | undefined): string {
  const text = raw?.trim();
  if (!text) return "";
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const rows = Array.isArray(parsed) ? parsed : [];
      const spoken = rows
        .map((row) => {
          if (!row || typeof row !== "object") return "";
          const value = (row as { text?: unknown }).text;
          return typeof value === "string" ? value.trim() : "";
        })
        .filter(Boolean);
      return clip(plain(spoken.slice(0, 4).join(" ")));
    } catch {
      return "";
    }
  }
  return clip(plain(text));
}

function withoutFences(markdown: string): string {
  return markdown.replace(/\r\n/g, "\n").replace(/```[\s\S]*?```/g, "\n");
}

function plain(value: string): string {
  return value
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/[>#|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= PREVIEW_MAX) return text;
  const cut = text.slice(0, PREVIEW_MAX);
  const space = cut.lastIndexOf(" ");
  const base = (space > 120 ? cut.slice(0, space) : cut).replace(/[.,;:]+$/, "");
  return `${base}…`;
}
