import { getSettings } from "../stores/settingsStore";
import { generateNoteTitle } from "../utils/generateTitle";
import {
  clampTitleWords,
  fallbackMeetingTitle,
  isDefaultNoteTitle,
  parseEventInstant,
  resolveMeetingTitleRoute,
} from "./meetingAutoTitle.js";

async function generatedTitle(transcript: string): Promise<string> {
  const route = resolveMeetingTitleRoute(getSettings());
  const text = transcript.replace(/\s+/g, " ").trim();
  if (!route || text.length < 12) return "";
  const raw = await generateNoteTitle(text, route.model, route.config);
  return clampTitleWords(raw);
}

/** Link an untitled note to the calendar event underway when recording starts. */
export async function linkCalendarTitleOnStart(noteId: number | null): Promise<string | null> {
  if (typeof window === "undefined" || noteId == null || getSettings().autoTitleNotes === false) {
    return null;
  }
  const result = await window.electronAPI?.applyRecordingCalendarTitle?.(noteId, Date.now());
  return result?.applied ? (result.title ?? null) : null;
}

/**
 * After a recording, title a note that is still the default. A title the user
 * typed is left alone. Calendar first, then the configured local or API-key
 * model, then a dated fallback.
 */
export async function autoTitleAfterRecording(
  noteId: number | null,
  atMs?: number
): Promise<boolean> {
  if (typeof window === "undefined" || noteId == null || getSettings().autoTitleNotes === false) {
    return false;
  }
  const note = await window.electronAPI?.getNote?.(noteId);
  if (!note || !isDefaultNoteTitle(note.title)) return false;
  const at = atMs ?? parseEventInstant(note.created_at) ?? Date.now();
  const linked = await window.electronAPI?.applyRecordingCalendarTitle?.(noteId, at);
  if (linked?.applied) return true;
  const fresh = await window.electronAPI?.getNote?.(noteId);
  if (!fresh || !isDefaultNoteTitle(fresh.title)) return false;
  const transcript = (fresh.transcript || "").trim();
  const title =
    (transcript ? await generatedTitle(transcript) : "") ||
    fallbackMeetingTitle(new Date(at), Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (!title || isDefaultNoteTitle(title)) return false;
  const applied = await window.electronAPI?.applyRecordingGeneratedTitle?.(noteId, title);
  return applied?.applied === true;
}

export async function backfillUntitledNoteTitles(): Promise<number> {
  if (typeof window === "undefined" || getSettings().autoTitleNotes === false) return 0;
  const notes = (await window.electronAPI?.listUntitledNotes?.()) ?? [];
  let updated = 0;
  for (const note of notes) {
    if (!isDefaultNoteTitle(note.title)) continue;
    const at = parseEventInstant(note.created_at) ?? Date.now();
    if (await autoTitleAfterRecording(note.id, at)) updated += 1;
  }
  return updated;
}
