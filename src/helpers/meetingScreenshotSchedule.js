// When a captured frame is written, and which gallery frames to hold until the
// recording stops. The end of a meeting is not known in advance, so gallery
// samples from the last edge window stay in memory and are persisted on stop.
// A later near-identical sample replaces the one it supersedes.

const {
  NEAR_IDENTICAL_DELTA,
  MEANINGFUL_DELTA,
  SIGNIFICANT_LAYOUT_DELTA,
  meanAbsDelta,
  normalizeMeetingScreenshotSettings,
} = require("./meetingScreenshotPlan");

// 5 minutes at 2s, or a long static share that never grows because identical
// frames replace each other. Bounds memory if the intervals are turned down.
const MAX_BUFFER_FRAMES = 150;

function createScheduleState(startedAt) {
  return {
    startedAt,
    mode: null,
    pendingMode: null,
    pendingCount: 0,
    lastSavedAt: null,
    lastSavedFine: null,
    lastSavedCoarse: null,
    lastSampleFine: null,
    lastBufferedAt: null,
    buffer: [],
  };
}

function stepMode(state, candidate) {
  if (state.mode == null) {
    return {
      mode: candidate,
      pendingMode: null,
      pendingCount: 0,
      switched: false,
      established: true,
    };
  }
  if (candidate === state.mode) {
    return {
      mode: state.mode,
      pendingMode: null,
      pendingCount: 0,
      switched: false,
      established: false,
    };
  }
  const pendingCount = state.pendingMode === candidate ? state.pendingCount + 1 : 1;
  if (pendingCount >= 2) {
    return {
      mode: candidate,
      pendingMode: null,
      pendingCount: 0,
      switched: true,
      established: false,
    };
  }
  return {
    mode: state.mode,
    pendingMode: candidate,
    pendingCount,
    switched: false,
    established: false,
  };
}

function rememberGallerySample(buffer, sample) {
  const entry = {
    at: sample.at,
    frame: sample.frame,
    fine: sample.fine,
    coarse: sample.coarse,
    title: sample.title || "",
    mode: "gallery",
  };
  const tail = buffer[buffer.length - 1];
  let next = buffer;
  if (tail && meanAbsDelta(tail.fine, sample.fine) <= NEAR_IDENTICAL_DELTA) {
    next = buffer.slice(0, -1).concat(entry);
  } else {
    next = buffer.concat(entry);
  }
  return next;
}

function evictOld(buffer, now, edgeWindowMs) {
  const cutoff = now - edgeWindowMs;
  const kept = buffer.filter((entry) => entry.at >= cutoff);
  if (kept.length <= MAX_BUFFER_FRAMES) return kept;
  return kept.slice(kept.length - MAX_BUFFER_FRAMES);
}

function reduceSample(state, sample, settings) {
  const normalized = settings.galleryDenseMs
    ? settings
    : normalizeMeetingScreenshotSettings(settings);
  const modeStep = stepMode(state, sample.candidateMode);
  const next = {
    ...state,
    mode: modeStep.mode,
    pendingMode: modeStep.pendingMode,
    pendingCount: modeStep.pendingCount,
    lastSampleFine: sample.fine,
    buffer: state.buffer,
  };

  const elapsed = sample.at - state.startedAt;
  const phase =
    next.mode === "screenshare"
      ? "screenshare"
      : elapsed < normalized.edgeWindowMs
        ? "start"
        : "middle";

  if (next.mode === "gallery") {
    const due =
      state.lastBufferedAt == null || sample.at - state.lastBufferedAt >= normalized.galleryDenseMs;
    if (due) {
      next.buffer = evictOld(
        rememberGallerySample(state.buffer, sample),
        sample.at,
        normalized.edgeWindowMs
      );
      next.lastBufferedAt = sample.at;
    }
  } else {
    next.buffer = evictOld(state.buffer, sample.at, normalized.edgeWindowMs);
  }

  const sinceSave =
    state.lastSavedAt == null ? Number.POSITIVE_INFINITY : sample.at - state.lastSavedAt;
  const fineDelta = state.lastSavedFine
    ? meanAbsDelta(state.lastSavedFine, sample.fine)
    : Number.POSITIVE_INFINITY;
  const coarseDelta = state.lastSavedCoarse
    ? meanAbsDelta(state.lastSavedCoarse, sample.coarse)
    : Number.POSITIVE_INFINITY;

  let save = false;
  let reason = null;
  if (modeStep.established) {
    save = true;
    reason = "establish";
  } else if (modeStep.switched && next.mode === "screenshare" && fineDelta > NEAR_IDENTICAL_DELTA) {
    save = true;
    reason = "mode-switch";
  } else if (phase === "screenshare") {
    const unchanged = fineDelta <= NEAR_IDENTICAL_DELTA;
    const meaningful = fineDelta >= MEANINGFUL_DELTA;
    if (!unchanged && meaningful && sinceSave >= normalized.minIntervalMs) {
      save = true;
      reason = sinceSave >= normalized.screenshareMs ? "screenshare" : "screenshare-change";
    } else if (!unchanged && sinceSave >= normalized.screenshareMs) {
      save = true;
      reason = "screenshare";
    }
  } else if (phase === "start") {
    if (sinceSave >= normalized.galleryDenseMs) {
      save = true;
      reason = "gallery-dense";
    }
  } else if (sinceSave >= normalized.gallerySparseMs) {
    save = true;
    reason = "gallery-sparse";
  } else if (coarseDelta >= SIGNIFICANT_LAYOUT_DELTA && sinceSave >= normalized.galleryDenseMs) {
    save = true;
    reason = "gallery-change";
  }

  if (save) {
    next.lastSavedAt = sample.at;
    next.lastSavedFine = sample.fine;
    next.lastSavedCoarse = sample.coarse;
    next.buffer = next.buffer.filter((entry) => entry.at !== sample.at);
  }

  return { state: next, save, reason, mode: next.mode, phase };
}

function flushBuffer(state, stoppedAt, settings) {
  const normalized = settings.edgeWindowMs
    ? settings
    : normalizeMeetingScreenshotSettings(settings);
  const cutoff = stoppedAt - normalized.edgeWindowMs;
  const frames = [];
  for (const entry of state.buffer) {
    if (entry.at < cutoff || entry.at > stoppedAt) continue;
    const prev = frames[frames.length - 1];
    if (prev && meanAbsDelta(prev.fine, entry.fine) <= NEAR_IDENTICAL_DELTA) {
      frames[frames.length - 1] = entry;
    } else frames.push(entry);
  }
  return frames;
}

module.exports = {
  MAX_BUFFER_FRAMES,
  createScheduleState,
  stepMode,
  reduceSample,
  flushBuffer,
};
