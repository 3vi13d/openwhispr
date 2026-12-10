// The tab a Home recent-meeting row asked the note to open on. Cleared by any
// note open that does not name a tab, so a later click in the notes list keeps
// the editor's own default.

export type NoteOpenView = "transcript" | "enhanced";

let pending: { noteId: number; view: NoteOpenView } | null = null;

export function requestNoteOpenView(noteId: number, view: NoteOpenView): void {
  pending = { noteId, view };
}

export function clearNoteOpenView(): void {
  pending = null;
}

export function noteOpenViewFor(noteId: number): NoteOpenView | null {
  return pending?.noteId === noteId ? pending.view : null;
}
