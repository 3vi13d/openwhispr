const { MEETING_MIC_ACTIVITY_RMS, MEETING_SYSTEM_ACTIVITY_RMS } = require("../utils/audioUtils");

// Rolling lookback for turn-taking. Far-end speech can qualify inside it sooner.
const CALL_LEVEL_WINDOW_MS = 75_000;
// Far-end speech is several seconds of output activity inside a short trailing
// window, so a notification sound or a single burst never counts.
const FAR_END_SUSTAIN_MS = 3_000;
const FAR_END_WINDOW_MS = 6_000;
const TURN_SPAN_MS = 60_000;
const TURN_GAP_MS = 2_000;
const TURN_SWITCHES = 2;
const OVERLAP_MAX = 0.35;
const BABBLE_MS = 3_000;
const NEAR_FIELD_RMS = 0.05;
const NEAR_FIELD_MS = 1_500;
const NEAR_FIELD_WINDOW_MS = 10_000;
// Keystrokes, mouse clicks and taps are impulses of a few tens of milliseconds
// with silence between them. Speech is a run of energy that holds. A run only
// counts as voice when it lasts at least MIN_VOICE_RUN_MS, bridges gaps of no
// more than RUN_BRIDGE_MS, and is active for most of that time.
const MIN_VOICE_RUN_MS = 600;
const RUN_BRIDGE_MS = 100;
const MIN_VOICE_DUTY = 0.7;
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
    return summarize(rows, end);
  };

  return { push, reset, snapshot };
}

function rowDuration(rows, i) {
  const next = rows[i + 1];
  return Math.min(MAX_SAMPLE_MS, Math.max(0, next ? next.t - rows[i].t : 50));
}

// Marks which active rows belong to a sustained voice run. Isolated clicks and
// bursts of typing (short, gappy runs) are dropped.
function sustainedVoice(rows, pick) {
  const out = new Array(rows.length).fill(false);
  let start = -1;
  let last = -1;
  let spanMs = 0;
  let activeMs = 0;
  let gapMs = 0;
  const close = () => {
    if (start >= 0 && spanMs >= MIN_VOICE_RUN_MS && activeMs / spanMs >= MIN_VOICE_DUTY) {
      for (let j = start; j <= last; j++) if (pick(rows[j])) out[j] = true;
    }
    start = -1;
    last = -1;
    spanMs = 0;
    activeMs = 0;
    gapMs = 0;
  };
  for (let i = 0; i < rows.length; i++) {
    const duration = rowDuration(rows, i);
    if (pick(rows[i])) {
      if (start < 0) start = i;
      activeMs += duration;
      spanMs += gapMs + duration;
      gapMs = 0;
      last = i;
    } else if (start >= 0) {
      gapMs += duration;
      if (gapMs > RUN_BRIDGE_MS) close();
    }
  }
  close();
  return out;
}

function summarize(rawRows, end) {
  const empty = {
    farEndSpeech: false,
    turnTaking: false,
    nearFieldVoice: false,
    farFieldBabble: false,
  };
  if (!rawRows.length) return empty;

  const micVoice = sustainedVoice(rawRows, (row) => row.mic);
  const systemVoice = sustainedVoice(rawRows, (row) => row.system);
  const nearVoice = sustainedVoice(rawRows, (row) => row.near);
  const rows = rawRows.map((row, i) => ({
    t: row.t,
    mic: micVoice[i],
    system: systemVoice[i],
    near: nearVoice[i],
  }));

  let micMs = 0;
  let systemMs = 0;
  let bothMs = 0;
  let nearMs = 0;
  let switches = 0;
  let previous = null;
  let lastSpeechAt = null;
  let firstSpeechAt = null;
  let recentSystemMs = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const duration = rowDuration(rows, i);
    if (row.mic && row.system) bothMs += duration;
    else if (row.mic) micMs += duration;
    else if (row.system) systemMs += duration;
    if (row.near && row.t >= end - NEAR_FIELD_WINDOW_MS) nearMs += duration;
    if (row.system && row.t >= end - FAR_END_WINDOW_MS) recentSystemMs += duration;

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
    farEndSpeech: recentSystemMs >= FAR_END_SUSTAIN_MS,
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
  FAR_END_WINDOW_MS,
  MIN_VOICE_RUN_MS,
  NEAR_FIELD_RMS,
  TURN_SPAN_MS,
  createCallLevelWindow,
};
