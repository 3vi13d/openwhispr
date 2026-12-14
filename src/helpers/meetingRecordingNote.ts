import type { StartRecordingArgs } from "../stores/meetingRecordingStore";
import type { NoteItem } from "../types/electron";
import { extractAttendeeKeytermNames } from "../utils/noteAttendees";
import { isExplicitSpeakerCount, resolveExpectedSpeakerCount } from "../utils/participants";
import { isMeetingAutoEndEligible } from "./meetingRecordingSession";

export function getMeetingNoteRecordingArgs(note: NoteItem | null): StartRecordingArgs {
  return {
    noteId: note?.id ?? null,
    noteTitle: note?.title ?? null,
    folderId: note?.folder_id ?? null,
    noteTranscript: note?.transcript ?? null,
    diarizationEnabled: note?.diarization_enabled == null ? null : note.diarization_enabled === 1,
    expectedCount: resolveExpectedSpeakerCount(note),
    expectedCountIsExplicit: isExplicitSpeakerCount(note?.expected_speaker_count),
    attendeeNames: extractAttendeeKeytermNames(note?.participants),
    autoEndEligible: isMeetingAutoEndEligible(note),
  };
}

/** True when a note already holds a recorded call (JSON segments or plain text). */
export function hasRecordedTranscript(transcript: string | null | undefined): boolean {
  const text = transcript?.trim();
  if (!text) return false;
  if (!text.startsWith("[")) return true;
  try {
    const parsed: unknown = JSON.parse(text);
    return !Array.isArray(parsed) || parsed.length > 0;
  } catch {
    return true;
  }
}

/** What a note made for a new recording session inherits: the meeting link and speaker setup. */
export function newSessionNoteFields(
  note: Pick<
    NoteItem,
    "calendar_event_id" | "participants" | "diarization_enabled" | "expected_speaker_count"
  >
): Partial<
  Pick<
    NoteItem,
    "calendar_event_id" | "participants" | "diarization_enabled" | "expected_speaker_count"
  >
> {
  return {
    ...(note.calendar_event_id ? { calendar_event_id: note.calendar_event_id } : {}),
    ...(note.participants ? { participants: note.participants } : {}),
    ...(note.diarization_enabled != null ? { diarization_enabled: note.diarization_enabled } : {}),
    ...(note.expected_speaker_count != null
      ? { expected_speaker_count: note.expected_speaker_count }
      : {}),
  };
}

/**
 * Each recording session gets its own note. A note that already holds a call is
 * never recorded into again, unless that call is still this session (stopping and
 * resuming while it finishes). If the new note cannot be made, the old note is used
 * rather than losing the recording.
 */
export async function noteForNewRecordingSession<T extends Pick<NoteItem, "id" | "transcript">>({
  note,
  inLiveSession,
  createNote,
}: {
  note: T | null;
  inLiveSession: (noteId: number) => boolean;
  createNote: (source: T) => Promise<T | null>;
}): Promise<T | null> {
  if (!note || !hasRecordedTranscript(note.transcript) || inLiveSession(note.id)) return note;
  try {
    return (await createNote(note)) ?? note;
  } catch {
    return note;
  }
}
