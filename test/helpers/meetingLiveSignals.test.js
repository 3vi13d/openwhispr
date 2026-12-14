const test = require("node:test");
const assert = require("node:assert/strict");
const { createMeetingLiveSignals } = require("../../src/helpers/meetingLiveSignals");

function create(overrides = {}) {
  let wall = 1_000_000;
  const evidence = [];
  const signals = createMeetingLiveSignals({
    now: () => wall,
    setInterval: () => 0,
    clearInterval: () => {},
    startSystemCapture: async () => () => {},
    probeDevices: async () => ({ inputRunning: true }),
    onEvidence: (e) => evidence.push(e),
    ...overrides,
  });
  return { signals, evidence, advance: (ms) => (wall += ms), wall: () => wall };
}

test("a stalled output tap does not leave far-end speech true forever", () => {
  const { signals, advance, wall } = create();
  signals.setWatching(true);
  for (let i = 0; i < 100; i++) {
    signals.noteSample({ systemRms: 0.02, t: wall() });
    advance(50);
  }
  assert.equal(signals.evidence().farEndSpeech, true);
  // Dictation takes the tap; nothing samples for a minute. A device probe still publishes.
  advance(60_000);
  signals.noteSample({ t: wall() });
  assert.equal(signals.evidence().farEndSpeech, false);
});

test("a mic level that has not been refreshed stops counting", () => {
  const { signals, advance, wall } = create();
  signals.setWatching(true);
  signals.noteSample({ micRms: 0.3, t: wall() });
  for (let i = 0; i < 100; i++) {
    advance(50);
    signals.noteSample({ systemRms: 0, t: wall() });
  }
  assert.equal(signals.evidence().nearFieldVoice, false);
});

test("output capture resumes after a dictation hands it back", async () => {
  let starts = 0;
  let stops = 0;
  const { signals } = create({
    startSystemCapture: async () => {
      starts += 1;
      return () => {
        stops += 1;
      };
    },
  });
  signals.setWatching(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(starts, 1);
  signals.handoffToRecording();
  assert.equal(stops, 1);
  signals.resumeCapture();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(starts, 2);
  signals.resumeCapture();
  assert.equal(starts, 2, "already capturing");
});
