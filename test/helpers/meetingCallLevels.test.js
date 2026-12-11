const test = require("node:test");
const assert = require("node:assert/strict");
const { createCallLevelWindow, NEAR_FIELD_RMS } = require("../../src/helpers/meetingCallLevels");

test("sustained system-output energy is far-end speech, and cafe mic noise is babble", () => {
  const levels = createCallLevelWindow();
  let t = 0;
  for (let i = 0; i < 5; i++) {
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
