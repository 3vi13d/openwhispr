import { create } from "zustand";
import { getSettings } from "./settingsStore";
import {
  addRequest,
  backfillCandidates,
  clearRequest,
  failRequest,
  settleRequests,
  shouldRequestAutoSummary,
  wordCount,
} from "../helpers/autoSummaryPolicy";

export type AutoSummaryRequest = { state: "pending" | "failed"; at: number };
type Requests = Record<number, AutoSummaryRequest>;

const STORAGE_KEY = "autoSummaryRequests";

function load(): Requests {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return settleRequests(parsed && typeof parsed === "object" ? parsed : {}) as Requests;
  } catch {
    return {};
  }
}

function save(requests: Requests): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(requests));
    }
  } catch {
    // Storage full or blocked: the in-memory state still drives this session.
  }
}

export const useAutoSummaryStore = create<{ requests: Requests }>(() => ({ requests: load() }));

function update(next: Requests): void {
  useAutoSummaryStore.setState({ requests: next });
  save(next);
}

/** Queue a summary for a meeting that just ended, unless the setting is off or it is too short. */
export function requestAutoSummaryAfterRecording(noteId: number, spokenText: string): boolean {
  const enabled = getSettings().autoSummarizeMeetings;
  if (!shouldRequestAutoSummary({ enabled, words: wordCount(spokenText) })) return false;
  update(addRequest(useAutoSummaryStore.getState().requests, noteId) as Requests);
  return true;
}

/** Retry a failed summary, or queue a backfill pick. */
export function requestAutoSummary(noteId: number): void {
  update(addRequest(useAutoSummaryStore.getState().requests, noteId) as Requests);
}

export function markAutoSummaryFailed(noteId: number): void {
  update(failRequest(useAutoSummaryStore.getState().requests, noteId) as Requests);
}

export function clearAutoSummary(noteId: number): void {
  const current = useAutoSummaryStore.getState().requests;
  const next = clearRequest(current, noteId) as Requests;
  if (next !== current) update(next);
}

export function clearAllPendingAutoSummaries(): void {
  const current = useAutoSummaryStore.getState().requests;
  const next = Object.fromEntries(
    Object.entries(current).filter(([, entry]) => entry.state !== "pending")
  ) as Requests;
  if (Object.keys(next).length !== Object.keys(current).length) update(next);
}

/** Summarise recent meetings that have none. Only called from the Settings button. */
export async function backfillRecentSummaries(isOwn: (note: never) => boolean): Promise<number> {
  const notes = (await window.electronAPI?.getNotes?.("meeting", 40)) ?? [];
  const picks = backfillCandidates(notes, {
    requests: useAutoSummaryStore.getState().requests,
    isOwn: isOwn as (note: unknown) => boolean,
  });
  for (const note of picks) requestAutoSummary(note.id);
  return picks.length;
}
