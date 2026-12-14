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

// A note can hold several recording sessions whose clocks each restart at 0.
// A fall of more than this from the running high mark begins a new session;
// smaller dips are segments arriving slightly out of order.
const SESSION_RESET_DROP_SECONDS = 30;

function transcriptSpanSeconds(transcript: string | null): number | null {
  if (!transcript || !transcript.trim().startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(transcript);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const segments: { start: number | null; stamps: number[] }[] = [];
  for (const seg of parsed) {
    if (!seg || typeof seg !== "object") continue;
    const s = seg as { timestamp?: unknown; endTimestamp?: unknown };
    const isStamp = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
    const stamps = [s.timestamp, s.endTimestamp].filter(isStamp);
    if (stamps.length > 0)
      segments.push({ start: isStamp(s.timestamp) ? s.timestamp : null, stamps });
  }
  if (segments.length === 0) return null;
  const all = segments.flatMap((seg) => seg.stamps);
  const overallMin = Math.min(...all);
  if (overallMin > EPOCH_MS_THRESHOLD) {
    const span = (Math.max(...all) - overallMin) / 1000;
    return span > 0 ? span : null;
  }
  // Each session runs from its recording start (0) to its last timestamp.
  let total = 0;
  let sessionMax = 0;
  let sessionStarted = false;
  for (const seg of segments) {
    if (
      sessionStarted &&
      seg.start !== null &&
      sessionMax - seg.start > SESSION_RESET_DROP_SECONDS
    ) {
      total += sessionMax;
      sessionMax = 0;
    }
    sessionStarted = true;
    sessionMax = Math.max(sessionMax, ...seg.stamps);
  }
  total += sessionMax;
  return total > 0 ? total : null;
}

/**
 * When a meeting started and how long it ran, from stored data only.
 * Start is the note's creation time (set when recording starts). Duration is
 * audio_duration_seconds when present, otherwise the last transcript timestamp of each
 * recording session (clocks that restart at 0 start a new one), added together.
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
