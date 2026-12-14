const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SPEECH_ON,
  barLevelFraction,
  indicatorShouldShow,
  indicatorVisual,
  initialSpeechActivity,
  placeOnEdge,
  shouldForwardLevel,
  snapToNearestEdge,
  stepSpeechActivity,
} = require("../../src/helpers/recordingIndicatorPolicy.js");

const STEP_MS = 50;

function run(levels, start = initialSpeechActivity()) {
  let state = start;
  for (const level of levels) {
    const sample = typeof level === "number" ? { mic: level, system: 0, dtMs: STEP_MS } : level;
    state = stepSpeechActivity(state, sample);
  }
  return state;
}

test("the indicator shows only for an enabled recording that was not hidden", () => {
  assert.equal(
    indicatorShouldShow({ enabled: true, recording: true, hiddenForSession: false }),
    true
  );
  assert.equal(indicatorShouldShow({ recording: true }), true);
  assert.equal(indicatorShouldShow({ enabled: false, recording: true }), false);
  assert.equal(indicatorShouldShow({ enabled: true, recording: false }), false);
  assert.equal(
    indicatorShouldShow({ enabled: true, recording: true, hiddenForSession: true }),
    false
  );
  assert.equal(indicatorShouldShow(), false);
});

test("silence under the threshold stays still, including a flicker around it", () => {
  const bouncing = [];
  for (let i = 0; i < 40; i++) bouncing.push(i % 2 === 0 ? 0.003 : 0.008);
  const state = run(bouncing);
  assert.equal(state.speaking, false);
  assert.ok(state.smoothed < SPEECH_ON);
});

test("speech turns the indicator on, and one quiet sample does not turn it off", () => {
  const speaking = run([0.12, 0.12, 0.12]);
  assert.equal(speaking.speaking, true);

  const dipped = stepSpeechActivity(speaking, { mic: 0, system: 0, dtMs: STEP_MS });
  assert.equal(dipped.speaking, true);

  const released = run(Array(30).fill(0), speaking);
  assert.equal(released.speaking, false);
});

test("system audio counts when the mic is quiet", () => {
  const state = stepSpeechActivity(initialSpeechActivity(), {
    mic: 0,
    system: 0.12,
    dtMs: STEP_MS,
  });
  assert.equal(state.speaking, true);
  assert.ok(state.level >= 0.12);
});

test("a gap drops a carried speaking state instead of easing across it", () => {
  const speaking = run([0.12, 0.12]);
  const afterGap = stepSpeechActivity(speaking, { mic: 0, system: 0, dtMs: 500 });
  assert.equal(afterGap.speaking, false);
  assert.equal(afterGap.smoothed, 0);
});

test("level updates stay at about 20 Hz", () => {
  assert.equal(shouldForwardLevel(0, 1000), true);
  assert.equal(shouldForwardLevel(1000, 1049), false);
  assert.equal(shouldForwardLevel(1000, 1050), true);
});

test("reduce motion keeps a still dot and varies opacity, not bars or scale", () => {
  const silent = indicatorVisual({ speaking: false, smoothed: 0, reduceMotion: false });
  assert.deepEqual(silent, { bars: false, opacity: 1, scale: 1 });

  const moving = indicatorVisual({ speaking: true, smoothed: 0.1, reduceMotion: false });
  assert.equal(moving.bars, true);
  assert.equal(moving.scale, 1);

  const reduced = indicatorVisual({ speaking: true, smoothed: 0.1, reduceMotion: true });
  assert.equal(reduced.bars, false);
  assert.equal(reduced.scale, 1);
  assert.ok(reduced.opacity > 0.55 && reduced.opacity < 1);
});

test("the pill snaps to the nearest work-area edge and stays inside it", () => {
  const area = { x: 0, y: 0, width: 1000, height: 800 };
  const snapped = snapToNearestEdge({ x: 900, y: 400, width: 56, height: 56 }, area);
  assert.equal(snapped.edge, "right");

  const placed = placeOnEdge(snapped, { width: 300, height: 56 }, area, 12);
  assert.equal(placed.x, 1000 - 300 - 12);
  assert.ok(placed.y > 12 && placed.y < 800 - 56 - 12);

  const left = snapToNearestEdge({ x: 8, y: 100, width: 56, height: 56 }, area);
  assert.equal(left.edge, "left");
  const onLeft = placeOnEdge(left, { width: 56, height: 56 }, area, 12);
  assert.equal(onLeft.x, 12);
});

test("ordinary call speech, well under a loud mic, turns the pill on", () => {
  for (const level of [0.015, 0.02, 0.03]) {
    assert.equal(run([level, level, level, level]).speaking, true, "mic " + level);
    assert.equal(
      run([
        { mic: 0, system: level, dtMs: STEP_MS },
        { mic: 0, system: level, dtMs: STEP_MS },
        { mic: 0, system: level, dtMs: STEP_MS },
      ]).speaking,
      true,
      "system " + level
    );
  }
  // Room tone and the mic noise floor stay still.
  assert.equal(run(Array(20).fill(0.003)).speaking, false);
});

test("bar height grows with level and ordinary speech is clearly visible", () => {
  assert.equal(barLevelFraction(0), 0);
  assert.ok(barLevelFraction(0.02) > 0.55);
  assert.ok(barLevelFraction(0.01) > 0.4);
  assert.ok(barLevelFraction(0.02) > barLevelFraction(0.01));
  assert.equal(barLevelFraction(0.5), 1);
  assert.equal(barLevelFraction(Number.NaN), 0);
});
