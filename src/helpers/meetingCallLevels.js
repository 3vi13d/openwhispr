const { MEETING_MIC_ACTIVITY_RMS, MEETING_SYSTEM_ACTIVITY_RMS } = require("../utils/audioUtils");

// Rolling lookback for turn-taking. Far-end speech can qualify inside it sooner.
const CALL_LEVEL_WINDOW_MS = 75_000;
const FAR_END_SUSTAIN_MS = 1_500;
const TURN_SPAN_MS = 60_000;
const TURN_GAP_MS = 2_000;
const TURN_SWITCHES = 2;
const OVERLAP_MAX = 0.35;
const BABBLE_MS = 3_000;
const NEAR_FIELD_RMS = 0.05;
const NEAR_FIELD_MS = 400;
// A missing sample must not turn into a minute of speech.
const MAX_SAMPLE_MS = 1_000;

// Levels and voice flags only. The window never keeps samples of audio.
function createCallLevelWindow({ windowMs = CALL_LEVEL_WINDOW_MS } = {}) {
  const samples = [];

  const push = ({ micRms = 0, systemRms = 0, t }) => {
    if (!Number.isFinite(t)) return;
    const micLevel = Number(micRms) || 0;
    const systemLevel = Number(systemRms) || 0;
    samples.push({
      t,
      mic: micLevel >= MEETING_MIC_ACTIVITY_RMS,
      system: systemLevel >= MEETING_SYSTEM_ACTIVITY_RMS,
      near: micLevel >= NEAR_FIELD_RMS,
    });
    const cutoff = t - windowMs;
    while (samples.length > 1 && samples[0].t < cutoff) samples.shift();
  };

  const reset = () => {
    samples.length = 0;
  };

  const snapshot = (at) => {
    const end = Number.isFinite(at) ? at : samples.length ? samples[samples.length - 1].t : 0;
    const rows = samples.filter((row) => row.t >= end - windowMs && row.t <= end);
    return summarize(rows);
  };

  return { push, reset, snapshot };
}

function summarize(rows) {
  const empty = {
    farEndSpeech: false,
    turnTaking: false,
    nearFieldVoice: false,
    farFieldBabble: false,
  };
  if (!rows.length) return empty;

  let micMs = 0;
  let systemMs = 0;
  let bothMs = 0;
  let nearMs = 0;
  let systemRun = 0;
  let bestSystem = 0;
  let switches = 0;
  let previous = null;
  let lastSpeechAt = null;
  let firstSpeechAt = null;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const next = rows[i + 1];
    const duration = Math.min(MAX_SAMPLE_MS, Math.max(0, next ? next.t - row.t : 50));
    if (row.mic && row.system) bothMs += duration;
    else if (row.mic) micMs += duration;
    else if (row.system) systemMs += duration;
    if (row.near) nearMs += duration;

    if (row.system) {
      systemRun += duration;
      if (systemRun > bestSystem) bestSystem = systemRun;
    } else {
      systemRun = 0;
    }

    const side = row.mic && !row.system ? "mic" : row.system && !row.mic ? "system" : null;
    if (!side) continue;
    if (
      previous &&
      side !== previous &&
      lastSpeechAt != null &&
      row.t - lastSpeechAt <= TURN_GAP_MS
    ) {
      switches += 1;
    }
    previous = side;
    lastSpeechAt = row.t;
    if (firstSpeechAt == null) firstSpeechAt = row.t;
  }

  const speechMs = micMs + systemMs + bothMs;
  const overlap = speechMs > 0 ? bothMs / speechMs : 1;
  const span = firstSpeechAt == null || lastSpeechAt == null ? 0 : lastSpeechAt - firstSpeechAt;
  const farFieldBabble = micMs >= BABBLE_MS && systemMs === 0 && bothMs === 0 && nearMs === 0;

  return {
    farEndSpeech: bestSystem >= FAR_END_SUSTAIN_MS,
    turnTaking:
      switches >= TURN_SWITCHES &&
      overlap <= OVERLAP_MAX &&
      micMs > 0 &&
      systemMs > 0 &&
      span >= TURN_SPAN_MS,
    nearFieldVoice: nearMs >= NEAR_FIELD_MS && !farFieldBabble,
    farFieldBabble,
  };
}

module.exports = {
  CALL_LEVEL_WINDOW_MS,
  FAR_END_SUSTAIN_MS,
  NEAR_FIELD_RMS,
  TURN_SPAN_MS,
  createCallLevelWindow,
};
