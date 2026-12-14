const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createCallLevelWindow,
  NEAR_FIELD_RMS,
  FAR_END_WINDOW_MS,
} = require("../../src/helpers/meetingCallLevels");

test("sustained system-output energy is far-end speech, and cafe mic noise is babble", () => {
  const levels = createCallLevelWindow();
  let t = 0;
  for (let i = 0; i < 8; i++) {
    levels.push({ t, systemRms: 0.02, micRms: 0 });
    t += 500;
  }
  const farEnd = levels.snapshot();
  assert.equal(farEnd.farEndSpeech, true);
  assert.equal(farEnd.turnTaking, false);

  const cafe = createCallLevelWindow();
  t = 0;
  for (let i = 0; i < 8; i++) {
    cafe.push({ t, micRms: 0.01, systemRms: 0 });
    t += 500;
  }
  const babble = cafe.snapshot();
  assert.equal(babble.farFieldBabble, true);
  assert.equal(babble.farEndSpeech, false);
  assert.equal(babble.nearFieldVoice, false);
  assert.ok(0.01 < NEAR_FIELD_RMS);
});

test("alternating mic and output speech over a minute is turn-taking", () => {
  const levels = createCallLevelWindow();
  let t = 0;
  for (let i = 0; i < 20; i++) {
    levels.push({ t, micRms: 0.02, systemRms: 0 });
    t += 1000;
    levels.push({ t, micRms: 0.02, systemRms: 0 });
    t += 1000;
    levels.push({ t, micRms: 0, systemRms: 0.02 });
    t += 1000;
    levels.push({ t, micRms: 0, systemRms: 0.02 });
    t += 1000;
  }
  const result = levels.snapshot();
  assert.equal(result.farEndSpeech, true);
  assert.equal(result.turnTaking, true);
  assert.equal(result.farFieldBabble, false);
});

test("typing and mouse clicks are impulses, not speech, at any pace", () => {
  for (const gapMs of [75, 125, 200, 400]) {
    const levels = createCallLevelWindow();
    let t = 0;
    // A loud 50 ms click on the mic, then silence, for a minute and a half.
    for (let i = 0; i < 90_000 / (gapMs + 50); i++) {
      levels.push({ t, micRms: 0.3, systemRms: 0 });
      levels.push({ t: t + 50, micRms: 0, systemRms: 0 });
      t += 50 + gapMs;
    }
    const result = levels.snapshot();
    assert.equal(result.nearFieldVoice, false, `near field at ${gapMs} ms`);
    assert.equal(result.farFieldBabble, false);
    assert.equal(result.farEndSpeech, false);
    assert.equal(result.turnTaking, false);
  }
});

test("a notification chime on the output is not far-end speech", () => {
  const levels = createCallLevelWindow();
  let t = 0;
  for (let i = 0; i < 12; i++) {
    levels.push({ t, micRms: 0, systemRms: 0.05 });
    t += 50;
  }
  for (let i = 0; i < 100; i++) {
    levels.push({ t, micRms: 0, systemRms: 0 });
    t += 50;
  }
  assert.equal(levels.snapshot().farEndSpeech, false);
});

test("a person talking close to the mic for a few seconds is near-field voice", () => {
  const levels = createCallLevelWindow();
  let t = 0;
  for (let i = 0; i < 60; i++) {
    levels.push({ t, micRms: 0.08, systemRms: 0 });
    t += 50;
  }
  assert.equal(levels.snapshot().nearFieldVoice, true);
});

test("far-end evidence ages out instead of freezing at the last sample", () => {
  const levels = createCallLevelWindow();
  let t = 0;
  for (let i = 0; i < 100; i++) {
    levels.push({ t, micRms: 0, systemRms: 0.02 });
    t += 50;
  }
  assert.equal(levels.snapshot(t).farEndSpeech, true);
  assert.equal(levels.snapshot(t + FAR_END_WINDOW_MS + 1000).farEndSpeech, false);
});
