const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
function openDatabase() {
  try {
    return new (require("better-sqlite3"))(":memory:");
  } catch {
    const { DatabaseSync } = require("node:sqlite");
    return new DatabaseSync(":memory:");
  }
}
const { createMeetingScreenshotCapture } = require("../../src/helpers/meetingScreenshotCapture");
const {
  ensureMeetingScreenshotSchema,
  insertMeetingScreenshot,
  listMeetingScreenshots,
  deleteMeetingScreenshotsByNoteIds,
  unlinkScreenshotFiles,
} = require("../../src/helpers/meetingScreenshotStore");

function flatBgra(width, height, value) {
  const bitmap = Buffer.alloc(width * height * 4);
  for (let i = 0; i < bitmap.length; i += 4) {
    bitmap[i] = value;
    bitmap[i + 1] = value;
    bitmap[i + 2] = value;
    bitmap[i + 3] = 255;
  }
  return bitmap;
}

function harness(overrides = {}) {
  const writes = [];
  const rows = [];
  const logs = [];
  let scheduled = null;
  let clock = 0;
  const settings = {
    enabled: true,
    fallbackToDisplay: false,
    gallerySparseSec: 300,
    edgeWindowSec: 300,
    galleryDenseSec: 30,
    screenshareSec: 5,
  };
  const capture = createMeetingScreenshotCapture({
    platform: "darwin",
    getSettings: () => settings,
    getAccess: () => ({ granted: true, needsRelaunch: false, status: "granted" }),
    listWindows: async () => [
      {
        windowId: 7,
        ownerPid: 2,
        ownerName: "zoom.us",
        bundleId: "us.zoom.xos",
        title: "Zoom Meeting",
        layer: 0,
        width: 800,
        height: 600,
        onScreen: true,
      },
    ],
    captureWindow: async () => ({
      jpeg: Buffer.from("jpeg-bytes"),
      bitmap: flatBgra(32, 24, 40),
      width: 32,
      height: 24,
      title: "Zoom Meeting",
    }),
    captureDisplay: async () => {
      throw new Error("display fallback should stay off");
    },
    writeFile: async (filePath, bytes) => {
      writes.push({ filePath, bytes });
    },
    insertRow: (row) => {
      rows.push(row);
    },
    now: () => clock,
    schedule: (fn, ms) => {
      scheduled = { fn, ms };
      return scheduled;
    },
    clearSchedule: () => {
      scheduled = null;
    },
    userDataDir: () => "/tmp/openwhispr-shots",
    ownPid: 1,
    initialDelayMs: 0,
    log: (message, details) => logs.push({ message, details }),
    ...overrides,
  });
  return {
    capture,
    settings,
    writes,
    rows,
    logs,
    at(ms) {
      clock = ms;
    },
    scheduled: () => scheduled,
    async tick() {
      const pending = scheduled;
      assert.ok(pending, "expected a sample to be scheduled");
      await pending.fn();
    },
  };
}

test("a gallery sample is saved on the meeting clock and not before the timer", async () => {
  const h = harness();
  h.capture.start({ noteId: 4, sessionId: "s1" });
  assert.equal(h.rows.length, 0);
  assert.equal(h.scheduled().ms, 0);
  await h.tick();
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].noteId, 4);
  assert.equal(h.rows[0].captureMode, "gallery");
  assert.equal(h.rows[0].timestampMs, 0);
  assert.equal(h.rows[0].windowTitle, "Zoom Meeting");
  assert.match(h.rows[0].filePath, /meeting-screenshots\/4\/.*\.jpg$/);

  h.at(5_000);
  await h.tick();
  assert.equal(h.rows.length, 1, "a 5s sample inside the 30s gallery cadence is not saved");

  h.at(30_000);
  await h.tick();
  assert.equal(h.rows.length, 2);
  assert.equal(h.rows[1].timestampMs, 30_000);
});

test("a capture error does not reject the sample and the next one still runs", async () => {
  let calls = 0;
  const h = harness({
    captureWindow: async () => {
      calls += 1;
      if (calls === 1) throw new Error("desktopCapturer blew up");
      return {
        jpeg: Buffer.from("jpeg-bytes"),
        bitmap: flatBgra(32, 24, 40),
        width: 32,
        height: 24,
        title: "Zoom Meeting",
      };
    },
  });
  h.capture.start({ noteId: 4, sessionId: "s1" });
  await h.tick();
  assert.equal(h.rows.length, 0);
  assert.match(h.logs.at(-1).message, /failed/);
  h.at(1_000);
  await h.tick();
  assert.equal(h.rows.length, 1);
});

test("missing Screen Recording permission skips capture without throwing", async () => {
  const h = harness({
    getAccess: () => ({ granted: false, needsRelaunch: false, status: "denied" }),
  });
  h.capture.start({ noteId: 4, sessionId: "s1" });
  await h.tick();
  assert.equal(h.rows.length, 0);
  assert.equal(h.scheduled(), null);
  assert.match(h.logs[0].message, /skipped/);
});

test("non-mac and a disabled setting never schedule a capture", () => {
  const linux = harness({ platform: "linux" });
  linux.capture.start({ noteId: 4, sessionId: "s" });
  assert.equal(linux.scheduled(), null);

  const disabled = harness();
  disabled.settings.enabled = false;
  disabled.capture.start({ noteId: 4, sessionId: "s" });
  assert.equal(disabled.scheduled(), null);
});

test("stop flushes the ending gallery buffer and ignores a different session", async () => {
  const h = harness();
  h.capture.start({ noteId: 4, sessionId: "live" });
  await h.tick();
  h.at(30_000);
  await h.tick();
  h.at(300_000);
  await h.tick();
  assert.equal(h.rows.length, 2, "the first middle sample is buffered, not saved");

  await h.capture.stop("other");
  assert.equal(h.rows.length, 2);
  assert.ok(h.scheduled(), "the live session keeps its timer");

  await h.capture.stop("live");
  assert.equal(h.scheduled(), null);
  assert.equal(h.rows.length, 3);
  assert.equal(h.rows[2].timestampMs, 300_000);
  assert.equal(h.rows[2].captureMode, "gallery");
});

test("screenshot rows record the mode and are removed with their files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-shots-"));
  const db = openDatabase();
  ensureMeetingScreenshotSchema(db);
  const filePath = path.join(dir, "meeting-screenshots", "9", "frame.jpg");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "jpeg");
  insertMeetingScreenshot(db, {
    noteId: 9,
    timestampMs: 1_700_000_000_000,
    filePath,
    windowTitle: "Zoom Meeting",
    captureMode: "gallery",
  });
  insertMeetingScreenshot(db, {
    noteId: 9,
    timestampMs: 1_700_000_030_000,
    filePath: path.join(dir, "meeting-screenshots", "9", "share.jpg"),
    windowTitle: "You are sharing your screen",
    captureMode: "screenshare",
  });
  const listed = listMeetingScreenshots(db, 9);
  assert.deepEqual(
    listed.map((row) => row.capture_mode),
    ["gallery", "screenshare"]
  );
  fs.writeFileSync(path.join(dir, "meeting-screenshots", "9", "share.jpg"), "jpeg");
  const removed = deleteMeetingScreenshotsByNoteIds(db, [9]);
  unlinkScreenshotFiles(removed);
  assert.equal(listMeetingScreenshots(db, 9).length, 0);
  assert.equal(fs.existsSync(filePath), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
