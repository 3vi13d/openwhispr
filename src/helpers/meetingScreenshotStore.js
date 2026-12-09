// Local rows for meeting screenshots. Not part of cloud sync: SyncService only
// pushes the entities it names, and this table is not one of them.

const fs = require("fs");
const path = require("path");

const MEETING_SCREENSHOTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS meeting_screenshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id INTEGER NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    window_title TEXT,
    capture_mode TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_meeting_screenshots_note
    ON meeting_screenshots(note_id, timestamp_ms);
`;

function ensureMeetingScreenshotSchema(db) {
  db.exec(MEETING_SCREENSHOTS_SCHEMA);
}

function insertMeetingScreenshot(db, row) {
  const result = db
    .prepare(
      `INSERT INTO meeting_screenshots (note_id, timestamp_ms, file_path, window_title, capture_mode)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(row.noteId, row.timestampMs, row.filePath, row.windowTitle ?? null, row.captureMode);
  return { id: Number(result.lastInsertRowid), ...row };
}

function listMeetingScreenshots(db, noteId) {
  return db
    .prepare(
      `SELECT id, note_id, timestamp_ms, file_path, window_title, capture_mode, created_at
       FROM meeting_screenshots WHERE note_id = ? ORDER BY timestamp_ms ASC, id ASC`
    )
    .all(noteId);
}

function deleteMeetingScreenshotsByNoteIds(db, noteIds) {
  const ids = [
    ...new Set((noteIds || []).map((id) => Number(id)).filter((id) => Number.isInteger(id))),
  ];
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(", ");
  const paths = db
    .prepare(`SELECT file_path FROM meeting_screenshots WHERE note_id IN (${placeholders})`)
    .all(...ids)
    .map((row) => row.file_path)
    .filter((filePath) => typeof filePath === "string");
  db.prepare(`DELETE FROM meeting_screenshots WHERE note_id IN (${placeholders})`).run(...ids);
  return paths;
}

function isScreenshotFile(filePath) {
  if (typeof filePath !== "string" || filePath.includes("\0")) return false;
  const normalized = path.normalize(filePath);
  return normalized.split(path.sep).includes("meeting-screenshots");
}

function unlinkScreenshotFiles(paths) {
  const dirs = new Set();
  for (const filePath of paths || []) {
    if (!isScreenshotFile(filePath)) continue;
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // A missing file still drops its row. The note delete must proceed.
    }
    dirs.add(path.dirname(filePath));
  }
  for (const dir of dirs) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // Still holds a file, or already gone.
    }
  }
}

module.exports = {
  MEETING_SCREENSHOTS_SCHEMA,
  ensureMeetingScreenshotSchema,
  insertMeetingScreenshot,
  listMeetingScreenshots,
  deleteMeetingScreenshotsByNoteIds,
  isScreenshotFile,
  unlinkScreenshotFiles,
};
