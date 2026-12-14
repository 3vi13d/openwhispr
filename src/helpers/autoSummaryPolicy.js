// ESM like recordingIndicatorPolicy.js: the renderer imports it and the node tests
// load it directly. Pure logic for the automatic meeting AI summary: when to
// ask for one, what the meeting card shows, and which recent meetings a
// backfill may pick. Nothing here touches Electron, the DB or the network.

// A meeting needs about this many spoken words (roughly 15 seconds of talk)
// before a summary is worth a model call. "Test, test, test" and a hot mic
// fall below it.
export const AUTO_SUMMARY_MIN_WORDS = 40;
// A request that has been waiting this long (app closed, model gone) stops
// reading "Generating" and offers a retry instead.
export const PENDING_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const BACKFILL_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const BACKFILL_MAX_NOTES = 10;

export function wordCount(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

// The stored transcript is JSON segments; a plain-text transcript is also allowed.
export function transcriptText(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      const rows = Array.isArray(parsed) ? parsed : [];
      return rows
        .map((row) => (row && typeof row.text === "string" ? row.text.trim() : ""))
        .filter(Boolean)
        .join(" ");
    } catch {
      return text;
    }
  }
  return text;
}

export function spokenWordCount(note) {
  return wordCount(transcriptText(note?.transcript)) + wordCount(note?.content);
}

export function meetsSummaryThreshold(note, minWords = AUTO_SUMMARY_MIN_WORDS) {
  return spokenWordCount(note) >= minWords;
}

export function hasSummary(note) {
  return Boolean(note?.enhanced_content && note.enhanced_content.trim());
}

// Should a recording that just ended ask for a summary at all?
/** @param {{ enabled?: boolean, words?: number, minWords?: number }} [options] */
export function shouldRequestAutoSummary({
  enabled,
  words,
  minWords = AUTO_SUMMARY_MIN_WORDS,
} = {}) {
  return enabled !== false && Number(words) >= minWords;
}

// Requests live in localStorage as { [noteId]: { state: "pending" | "failed", at } }.
export function addRequest(requests, noteId, now = Date.now()) {
  return { ...requests, [noteId]: { state: "pending", at: now } };
}

export function failRequest(requests, noteId, now = Date.now()) {
  return { ...requests, [noteId]: { state: "failed", at: now } };
}

export function clearRequest(requests, noteId) {
  if (!(noteId in requests)) return requests;
  const next = { ...requests };
  delete next[noteId];
  return next;
}

// Run on load: a pending request that has outlived its window becomes a retry
// prompt, so an old crash can never leave a card on "Generating" for good.
export function settleRequests(requests, now = Date.now()) {
  let next = requests;
  for (const [id, entry] of Object.entries(requests || {})) {
    const valid = entry && (entry.state === "pending" || entry.state === "failed");
    if (!valid) {
      next = clearRequest(next, id);
    } else if (entry.state === "pending" && now - Number(entry.at) > PENDING_MAX_AGE_MS) {
      next = failRequest(next, id, entry.at);
    }
  }
  return next;
}

export function pendingNoteIds(requests) {
  return Object.entries(requests || {})
    .filter(([, entry]) => entry?.state === "pending")
    .sort((a, b) => Number(a[1].at) - Number(b[1].at))
    .map(([id]) => Number(id));
}

// What a meeting card shows in place of the AI Summary button.
// ready: the normal button. generating: spinner. failed: quiet retry. none: nothing.
export function summaryCardState({ summary, processing, request } = {}) {
  if (summary) return "ready";
  if (processing || request?.state === "pending") return "generating";
  if (request?.state === "failed") return "failed";
  return "none";
}

// A pending note is ready to run once recording and speaker labelling are done.
export function canRunNow({ recordingNoteId, isStopping, diarizing, noteId } = {}) {
  if (recordingNoteId === noteId) return false;
  if (isStopping && recordingNoteId == null) return false;
  return !(diarizing && diarizing[String(noteId)]);
}

// Recent own meetings with enough content and no summary, newest first. A
// backfill only ever runs when the user asks for it.
/**
 * @param {any[]} notes
 * @param {{ now?: number, requests?: Record<string, any>, isOwn?: (note: any) => boolean }} [options]
 */
export function backfillCandidates(
  notes,
  { now = Date.now(), requests = {}, isOwn = () => true } = {}
) {
  return (notes || [])
    .filter((note) => {
      if (!note || note.deleted_at || note.note_type !== "meeting") return false;
      if (hasSummary(note) || requests[note.id]?.state === "pending") return false;
      if (!isOwn(note) || !meetsSummaryThreshold(note)) return false;
      const updated = Date.parse(
        String(note.updated_at || "").replace(" ", "T") +
          (/[zZ]|[+-]\d\d:?\d\d$/.test(String(note.updated_at)) ? "" : "Z")
      );
      return Number.isFinite(updated) && now - updated <= BACKFILL_WINDOW_MS;
    })
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .slice(0, BACKFILL_MAX_NOTES);
}
