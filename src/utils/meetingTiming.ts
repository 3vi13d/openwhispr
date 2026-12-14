import type { NoteItem } from "../types/electron";
import { normalizeDbDate } from "./dateFormatting";

type TimingNote = Pick<
  NoteItem,
  "created_at" | "transcript" | "audio_duration_seconds" | "note_type"
>;

export interface MeetingTiming {
  start: Date;
  /** Null when no duration could be found. */
  end: Date | null;
  durationSeconds: number | null;
}

// Segment timestamps are seconds from the start of the recording; older or
// imported transcripts can carry epoch milliseconds instead.
const EPOCH_MS_THRESHOLD = 1e11;

function transcriptSpanSeconds(transcript: string | null): number | null {
  if (!transcript || !transcript.trim().startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(transcript);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const stamps: number[] = [];
  for (const seg of parsed) {
    if (!seg || typeof seg !== "object") continue;
    const s = seg as { timestamp?: unknown; endTimestamp?: unknown };
    for (const v of [s.timestamp, s.endTimestamp]) {
      if (typeof v === "number" && Number.isFinite(v)) stamps.push(v);
    }
  }
  if (stamps.length === 0) return null;
  const max = Math.max(...stamps);
  const min = Math.min(...stamps);
  const span = min > EPOCH_MS_THRESHOLD ? (max - min) / 1000 : max - Math.min(min, 0);
  return span > 0 ? span : null;
}

/**
 * When a meeting started and how long it ran, from stored data only.
 * Start is the note's creation time (set when recording starts). Duration is
 * audio_duration_seconds when present, otherwise the last transcript segment.
 */
export function meetingTiming(note: TimingNote): MeetingTiming | null {
  const start = normalizeDbDate(note.created_at);
  if (Number.isNaN(start.getTime())) return null;
  let duration: number | null =
    typeof note.audio_duration_seconds === "number" && note.audio_duration_seconds > 0
      ? note.audio_duration_seconds
      : transcriptSpanSeconds(note.transcript);
  if (duration != null && !(duration > 0)) duration = null;
  return {
    start,
    end: duration != null ? new Date(start.getTime() + duration * 1000) : null,
    durationSeconds: duration,
  };
}

function durationLabel(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Recent meetings row: "Mon 14 Dec · 47 min" (duration left out when unknown). */
export function formatMeetingListMeta(note: TimingNote, locale: string): string {
  const timing = meetingTiming(note);
  if (!timing) return "";
  const date = [
    timing.start.toLocaleDateString(locale, { weekday: "short" }),
    timing.start.toLocaleDateString(locale, { day: "numeric" }),
    timing.start.toLocaleDateString(locale, { month: "short" }),
  ].join(" ");
  return timing.durationSeconds != null
    ? `${date} · ${durationLabel(timing.durationSeconds)}`
    : date;
}

function clock(date: Date, locale: string): string {
  return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** Top of the AI summary: "14 Dec 2026 · 10:04–10:51 AM · 47 min". */
export function formatMeetingSummaryMeta(note: TimingNote, locale: string): string {
  const timing = meetingTiming(note);
  if (!timing) return "";
  const parts = [
    [
      timing.start.toLocaleDateString(locale, { day: "numeric" }),
      timing.start.toLocaleDateString(locale, { month: "short" }),
      timing.start.toLocaleDateString(locale, { year: "numeric" }),
    ].join(" "),
  ];
  if (timing.end && timing.durationSeconds != null) {
    const from = clock(timing.start, locale);
    const to = clock(timing.end, locale);
    const meridiem = from.match(/\s*([AP]M)$/i)?.[0];
    const sameDay = timing.start.toDateString() === timing.end.toDateString();
    const fromShort =
      meridiem && sameDay && to.endsWith(meridiem) ? from.slice(0, -meridiem.length) : from;
    parts.push(`${fromShort}–${to}`);
    parts.push(durationLabel(timing.durationSeconds));
  } else {
    parts.push(clock(timing.start, locale));
  }
  return parts.join(" · ");
}
