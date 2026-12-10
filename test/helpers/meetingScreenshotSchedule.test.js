const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeMeetingScreenshotSettings,
  selectMeetingCaptureTarget,
  screenshotFileName,
  nextSampleDelayMs,
  clampIntervalSec,
} = require("../../src/helpers/meetingScreenshotPlan");
const {
  createScheduleState,
  reduceSample,
  flushBuffer,
} = require("../../src/helpers/meetingScreenshotSchedule");

const SETTINGS = normalizeMeetingScreenshotSettings({
  enabled: true,
  fallbackToDisplay: true,
  gallerySparseSec: 300,
  edgeWindowSec: 300,
  galleryDenseSec: 30,
  screenshareSec: 5,
});

function fill(value, length = 64) {
  const bytes = new Uint8Array(length);
  bytes.fill(value);
  return bytes;
}

function sample({ at, mode = "gallery", fine = 10, coarse = 10, frame = `f${at}` }) {
  return {
    at,
    candidateMode: mode,
    fine: fill(fine),
    coarse: fill(coarse),
    frame,
    title: mode === "screenshare" ? "You are sharing your screen" : "Zoom Meeting",
  };
}

function run(samples) {
  let state = createScheduleState(0);
  const saved = [];
  const modes = [];
  for (const entry of samples) {
    const result = reduceSample(state, entry, SETTINGS);
    state = result.state;
    modes.push(result.mode);
    if (result.save) saved.push({ at: entry.at, reason: result.reason, mode: result.mode });
  }
  return { state, saved, modes };
}

test("intervals clamp to at least 2 seconds and settings default off", () => {
  assert.equal(clampIntervalSec(1, 30), 2);
  assert.equal(clampIntervalSec("nope", 30), 30);
  const off = normalizeMeetingScreenshotSettings({});
  assert.equal(off.enabled, false);
  assert.equal(off.fallbackToDisplay, true);
  assert.equal(off.gallerySparseSec, 300);
  assert.equal(off.edgeWindowSec, 300);
  assert.equal(off.galleryDenseSec, 30);
  assert.equal(off.screenshareSec, 5);
  assert.equal(nextSampleDelayMs(off), 5000);
});

test("screenshot file names keep a sortable timestamp without colons", () => {
  const name = screenshotFileName(Date.UTC(2026, 11, 9, 21, 54, 1, 123));
  assert.match(name, /^2026-12-09T21-54-01\.123Z\.jpg$/);
});

test("the opening window saves the gallery every 30s, not on every sample", () => {
  const samples = [];
  for (let at = 0; at <= 40_000; at += 5_000) samples.push(sample({ at }));
  const { saved } = run(samples);
  assert.deepEqual(
    saved.map((entry) => entry.at),
    [0, 30_000]
  );
  assert.deepEqual(
    saved.map((entry) => entry.reason),
    ["establish", "gallery-dense"]
  );
});

test("the middle of a gallery meeting saves on the sparse interval and on a layout change", () => {
  const samples = [];
  for (let at = 0; at <= 270_000; at += 30_000) samples.push(sample({ at }));
  samples.push(sample({ at: 300_000 }));
  samples.push(sample({ at: 330_000 }));
  samples.push(sample({ at: 360_000, coarse: 80, fine: 80 }));
  samples.push(sample({ at: 390_000, coarse: 80, fine: 80 }));
  const { saved } = run(samples);
  const middle = saved.filter((entry) => entry.at >= 300_000);
  assert.deepEqual(middle, [{ at: 360_000, reason: "gallery-change", mode: "gallery" }]);

  const untilSparse = [];
  for (let at = 0; at <= 570_000; at += 30_000) untilSparse.push(sample({ at }));
  const sparse = run(untilSparse).saved.filter((entry) => entry.reason === "gallery-sparse");
  assert.deepEqual(
    sparse.map((entry) => entry.at),
    [570_000]
  );
});

test("static middle frames collapse, and frames outside the end window are dropped", () => {
  const opening = [sample({ at: 0 }), sample({ at: 30_000 })];
  const staticMiddle = [];
  for (let at = 300_000; at <= 360_000; at += 30_000) staticMiddle.push(sample({ at }));
  const collapsed = run([...opening, ...staticMiddle]);
  assert.equal(collapsed.state.buffer.length, 1);
  assert.deepEqual(
    flushBuffer(collapsed.state, 360_000, SETTINGS).map((entry) => entry.at),
    [360_000]
  );

  const later = run([
    ...opening,
    ...staticMiddle,
    sample({ at: 420_000 }),
    sample({ at: 450_000, fine: 40, coarse: 12 }),
  ]);
  // The sparse heartbeat is 300s after the 30s save, so it lands at 330s and
  // leaves the buffer. 300s has aged out by a stop at 700s. 420s and 450s remain.
  assert.ok(later.saved.some((entry) => entry.at === 330_000 && entry.reason === "gallery-sparse"));
  assert.deepEqual(
    flushBuffer(later.state, 700_000, SETTINGS).map((entry) => entry.at),
    [420_000, 450_000]
  );
  assert.ok(!later.saved.some((entry) => entry.at === 420_000 || entry.at === 450_000));
});

test("stopping persists the ending gallery buffer without the frames already saved", () => {
  const samples = [];
  for (let at = 0; at <= 270_000; at += 30_000) {
    samples.push(sample({ at, fine: 10 + at / 30_000 }));
  }
  let middleIndex = 0;
  for (let at = 300_000; at <= 480_000; at += 30_000) {
    middleIndex += 1;
    samples.push(sample({ at, fine: 40 + middleIndex * 20, coarse: 10 }));
  }
  const { state, saved } = run(samples);
  const flushed = flushBuffer(state, 480_000, SETTINGS);
  const savedAts = new Set(saved.map((entry) => entry.at));
  assert.ok(flushed.length >= 4);
  for (const entry of flushed) {
    assert.ok(!savedAts.has(entry.at));
    assert.ok(entry.at >= 180_000);
    assert.equal(entry.mode, "gallery");
  }
});

test("screenshare waits for two frames, then skips an unchanged slide", () => {
  const samples = [
    sample({ at: 0, mode: "gallery" }),
    sample({ at: 5_000, mode: "gallery" }),
    sample({ at: 10_000, mode: "screenshare", fine: 90 }),
    sample({ at: 15_000, mode: "screenshare", fine: 90 }),
    sample({ at: 20_000, mode: "screenshare", fine: 90 }),
    sample({ at: 16_000, mode: "screenshare", fine: 140 }),
  ];
  // The early change is inserted in time order via a second run.
  const switched = run(samples.slice(0, 5));
  assert.deepEqual(switched.modes, ["gallery", "gallery", "gallery", "screenshare", "screenshare"]);
  assert.deepEqual(
    switched.saved.map((entry) => entry.reason),
    ["establish", "mode-switch"]
  );

  const early = run([
    sample({ at: 0, mode: "screenshare", fine: 10 }),
    sample({ at: 3_000, mode: "screenshare", fine: 80 }),
    sample({ at: 5_000, mode: "screenshare", fine: 80 }),
    sample({ at: 8_000, mode: "screenshare", fine: 140 }),
  ]);
  assert.deepEqual(
    early.saved.map((entry) => [entry.at, entry.reason]),
    [
      [0, "establish"],
      [3_000, "screenshare-change"],
      [8_000, "screenshare"],
    ]
  );
});

test("alternating classifications do not flap the mode", () => {
  const { modes, saved } = run([
    sample({ at: 0, mode: "gallery" }),
    sample({ at: 5_000, mode: "screenshare", fine: 90 }),
    sample({ at: 10_000, mode: "gallery", fine: 10 }),
    sample({ at: 15_000, mode: "screenshare", fine: 90 }),
    sample({ at: 20_000, mode: "gallery", fine: 10 }),
  ]);
  assert.deepEqual(modes, ["gallery", "gallery", "gallery", "gallery", "gallery"]);
  assert.deepEqual(
    saved.map((entry) => entry.reason),
    ["establish"]
  );
});

function window(overrides) {
  return {
    windowId: 1,
    ownerPid: 10,
    ownerName: "",
    bundleId: "",
    title: "",
    layer: 0,
    width: 1280,
    height: 720,
    onScreen: true,
    ...overrides,
  };
}

test("the capture target is the meeting window, preferring a share window", () => {
  const zoom = window({
    windowId: 4,
    bundleId: "us.zoom.xos",
    ownerName: "zoom.us",
    title: "Zoom Meeting",
  });
  const share = window({
    windowId: 9,
    bundleId: "us.zoom.xos",
    ownerName: "zoom.us",
    title: "You are sharing your screen",
  });
  assert.equal(selectMeetingCaptureTarget([zoom, share], { ownPid: 1 }).windowId, 9);
  assert.equal(
    selectMeetingCaptureTarget([zoom], { ownPid: 1, fallbackToDisplay: false }).title,
    "Zoom Meeting"
  );

  const teams = window({
    windowId: 3,
    bundleId: "com.microsoft.teams2",
    ownerName: "Microsoft Teams",
    title: "Standup",
  });
  assert.equal(selectMeetingCaptureTarget([teams]).app, "teams");

  const webex = window({
    windowId: 8,
    bundleId: "com.cisco.webexmeetingsapp",
    title: "Webex Meeting",
  });
  assert.equal(selectMeetingCaptureTarget([webex]).app, "webex");

  const meet = window({
    windowId: 11,
    bundleId: "com.google.Chrome",
    ownerName: "Google Chrome",
    title: "Standup - Google Meet - Google Chrome",
  });
  const mail = window({
    windowId: 12,
    bundleId: "com.google.Chrome",
    ownerName: "Google Chrome",
    title: "Inbox - Gmail",
  });
  assert.equal(selectMeetingCaptureTarget([mail, meet]).windowId, 11);

  const slack = window({ windowId: 2, ownerName: "Slack", title: "general" });
  assert.equal(
    selectMeetingCaptureTarget([slack], { fallbackToDisplay: true, primaryDisplayId: 7 }).kind,
    "display"
  );
  assert.equal(
    selectMeetingCaptureTarget([slack], { fallbackToDisplay: false, primaryDisplayId: 7 }),
    null
  );

  const own = window({ windowId: 1, ownerPid: 5, bundleId: "us.zoom.xos", title: "Zoom Meeting" });
  const tiny = window({
    windowId: 6,
    bundleId: "us.zoom.xos",
    width: 40,
    height: 40,
    title: "Zoom",
  });
  assert.equal(
    selectMeetingCaptureTarget([own, tiny], { ownPid: 5, fallbackToDisplay: false }),
    null
  );

  const pill = window({
    windowId: 15,
    bundleId: "us.zoom.xos",
    ownerName: "zoom.us",
    title: "OpenWhispr Recording",
  });
  assert.equal(selectMeetingCaptureTarget([pill, zoom], { ownPid: 1 }).windowId, 4);
});
