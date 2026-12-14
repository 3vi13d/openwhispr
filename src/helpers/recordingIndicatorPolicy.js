// ESM like eventAttendees.js: the indicator window and the screenshot picker
// load it from main through require(esm), and the pill renderer imports it.
// Show/hide and speech/silence live here so they can be tested without Electron.

export const RECORDING_INDICATOR_TITLE = "OpenWhispr Recording";

export const INDICATOR_COLLAPSED = { width: 56, height: 56 };
export const INDICATOR_EXPANDED = { width: 300, height: 56 };
export const INDICATOR_MARGIN = 12;

// Ordinary call speech in the meeting buffers sits around 0.01-0.05 RMS, and the
// rest of the app already treats 0.004-0.006 as activity, so the pill turns on
// just above that. The off threshold is lower so a dip inside a word does not
// flip the pill back to the still mark.
export const SPEECH_ON = 0.01;
export const SPEECH_OFF = 0.006;
// The level at which the bars reach full height. Quieter speech scales up to it.
export const BAR_FULL_LEVEL = 0.05;
export const ATTACK_MS = 90;
export const RELEASE_MS = 320;
export const LEVEL_INTERVAL_MS = 50;
export const LEVEL_GAP_RESET_MS = 400;

const EDGES = ["left", "right", "top", "bottom"];

export function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

export function isRecordingIndicatorTitle(title) {
  return title === RECORDING_INDICATOR_TITLE;
}

// The setting defaults on. A recording hidden from its own pill stays hidden
// until the next session. Anything else that is not an active recording stays down.
export function indicatorShouldShow({ enabled, recording, hiddenForSession } = {}) {
  return enabled !== false && recording === true && hiddenForSession !== true;
}

export function initialSpeechActivity() {
  return { smoothed: 0, speaking: false, level: 0 };
}

// One sample at the level-update rate. Attack is shorter than release.
// A gap longer than the reset (the pill was collapsed, or audio stopped)
// drops the carried level instead of easing it across the hole.
export function stepSpeechActivity(state, sample = {}) {
  const prev = state && Number.isFinite(state.smoothed) ? state : initialSpeechActivity();
  const level = Math.max(clamp01(sample.mic), clamp01(sample.system));
  const dt = Number(sample.dtMs);
  if (!Number.isFinite(dt) || dt <= 0 || dt > LEVEL_GAP_RESET_MS) {
    return { smoothed: level, speaking: level >= SPEECH_ON, level };
  }
  const tau = level >= prev.smoothed ? ATTACK_MS : RELEASE_MS;
  const alpha = 1 - Math.exp(-dt / tau);
  const smoothed = prev.smoothed + (level - prev.smoothed) * alpha;
  const speaking = prev.speaking ? smoothed >= SPEECH_OFF : smoothed >= SPEECH_ON;
  return { smoothed, speaking, level };
}

// 15-20 Hz. The first sample always passes; later ones wait out the interval.
export function shouldForwardLevel(lastAt, now, intervalMs = LEVEL_INTERVAL_MS) {
  if (!Number.isFinite(now)) return false;
  if (!Number.isFinite(lastAt) || lastAt <= 0) return true;
  return now - lastAt >= intervalMs;
}

// Bar height for the speaking pill, from 0 to 1 of the bar's full height. The
// square root lifts ordinary speech so it moves the bars visibly.
export function barLevelFraction(level) {
  return Math.min(1, Math.sqrt(clamp01(level) / BAR_FULL_LEVEL));
}

// Silence is a steady dot. Speech is level bars. Reduce Motion keeps the dot
// and changes its opacity with the level, with no scale and no bars.
export function indicatorVisual({ speaking, smoothed, reduceMotion } = {}) {
  if (speaking !== true) return { bars: false, opacity: 1, scale: 1 };
  if (reduceMotion === true) {
    const opacity = 0.55 + 0.45 * clamp01(clamp01(smoothed) / 0.12);
    return { bars: false, opacity, scale: 1 };
  }
  return { bars: true, opacity: 1, scale: 1 };
}

export function snapToNearestEdge(rect, area) {
  const width = Number(rect?.width) || 0;
  const height = Number(rect?.height) || 0;
  const cx = (Number(rect?.x) || 0) + width / 2;
  const cy = (Number(rect?.y) || 0) + height / 2;
  const left = cx - (Number(area?.x) || 0);
  const right = (Number(area?.x) || 0) + (Number(area?.width) || 0) - cx;
  const top = cy - (Number(area?.y) || 0);
  const bottom = (Number(area?.y) || 0) + (Number(area?.height) || 0) - cy;
  const ranked = [
    ["left", left],
    ["right", right],
    ["top", top],
    ["bottom", bottom],
  ].sort((a, b) => a[1] - b[1]);
  const edge = ranked[0][0];
  const span =
    edge === "left" || edge === "right" ? Number(area?.height) || 1 : Number(area?.width) || 1;
  const origin = edge === "left" || edge === "right" ? Number(area?.y) || 0 : Number(area?.x) || 0;
  const center = edge === "left" || edge === "right" ? cy : cx;
  return { edge, along: clamp01((center - origin) / span) };
}

export function placeOnEdge(placement, size, area, margin = INDICATOR_MARGIN) {
  const edge = EDGES.includes(placement?.edge) ? placement.edge : "right";
  const along = clamp01(placement?.along);
  const width = Number(size?.width) || INDICATOR_COLLAPSED.width;
  const height = Number(size?.height) || INDICATOR_COLLAPSED.height;
  const ax = Number(area?.x) || 0;
  const ay = Number(area?.y) || 0;
  const aw = Number(area?.width) || width;
  const ah = Number(area?.height) || height;
  const pad = Math.max(0, Number(margin) || 0);
  let x;
  let y;
  if (edge === "left" || edge === "right") {
    x = edge === "left" ? ax + pad : ax + aw - width - pad;
    y = ay + along * ah - height / 2;
  } else {
    y = edge === "top" ? ay + pad : ay + ah - height - pad;
    x = ax + along * aw - width / 2;
  }
  const maxX = ax + aw - width - pad;
  const maxY = ay + ah - height - pad;
  return {
    x: Math.round(clampRange(x, ax + pad, maxX)),
    y: Math.round(clampRange(y, ay + pad, maxY)),
  };
}

function clampRange(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
