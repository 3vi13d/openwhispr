const { spawn } = require("child_process");
const debugLogger = require("./debugLogger");
const { createCallLevelWindow } = require("./meetingCallLevels");
const { classifyCallDevices, parseCallDeviceLine } = require("./meetingDeviceSignals");

const PROBE_MS = 2_000;
const LEVEL_CHUNK_MS = 50;
const STALE_LEVEL_MS = 500;

// Watches system-output levels and device facts only while a call app is
// present. Samples are reduced to RMS before anything else sees them, and the
// PCM is not kept. The mic is not opened here: the call app already holds it.
// Mic levels arrive later from the recording path, which already has both streams.
function createMeetingLiveSignals({
  now = Date.now,
  setInterval = global.setInterval,
  clearInterval = global.clearInterval,
  startSystemCapture = defaultSystemCapture,
  probeDevices = defaultProbeDevices,
  onEvidence = () => {},
  probeMs = PROBE_MS,
} = {}) {
  const levels = createCallLevelWindow();
  let watching = false;
  let stopCapture = () => {};
  let probeTimer = null;
  let devices = classifyCallDevices(null);
  let latest = emptyEvidence();
  let micRms = 0;
  let systemRms = 0;
  let micAt = -Infinity;
  let systemAt = -Infinity;
  let sampleClock = null;

  const publish = () => {
    // Judged at the current time on the samples' own clock, so evidence ages
    // out instead of freezing at the last sample when output capture stops.
    const voice = levels.snapshot(
      sampleClock === null ? undefined : sampleClock.t + (now() - sampleClock.wall)
    );
    latest = {
      ...voice,
      headphones: devices.headphones,
      airPods: devices.headphones,
      voiceProcessingMic: devices.voiceProcessingMic,
      bluetoothCallMode: devices.voiceProcessingMic,
      cameraInUse: devices.cameraInUse,
      deviceRunning: devices.inputRunning,
      meetingAppRunning: watching && devices.inputRunning,
    };
    onEvidence(latest);
  };

  const noteSample = (sample = {}) => {
    if (!watching) return;
    const t = Number.isFinite(sample.t) ? sample.t : now();
    if (Number.isFinite(sample.micRms)) {
      micRms = sample.micRms;
      micAt = t;
    }
    if (Number.isFinite(sample.systemRms)) {
      systemRms = sample.systemRms;
      systemAt = t;
    }
    sampleClock = { t, wall: now() };
    // A level that has not been refreshed is not still being heard.
    levels.push({
      micRms: t - micAt <= STALE_LEVEL_MS ? micRms : 0,
      systemRms: t - systemAt <= STALE_LEVEL_MS ? systemRms : 0,
      t,
    });
    publish();
  };

  const probe = async () => {
    if (!watching) return;
    try {
      const raw = await probeDevices();
      if (!watching || !raw) return;
      devices = classifyCallDevices(raw);
      publish();
    } catch (error) {
      debugLogger.debug("Call device probe failed", { error: error.message }, "meeting");
    }
  };

  let capturing = false;
  const startCapture = () => {
    capturing = true;
    Promise.resolve()
      .then(() => startSystemCapture((rms) => noteSample({ systemRms: rms })))
      .then((stop) => {
        if (!watching || !capturing) {
          stop?.();
          return;
        }
        stopCapture = typeof stop === "function" ? stop : () => {};
      })
      .catch((error) => {
        capturing = false;
        debugLogger.debug(
          "System level capture did not start",
          { error: error.message },
          "meeting"
        );
      });
  };

  const setWatching = (next) => {
    if (Boolean(next) === watching) return;
    watching = Boolean(next);
    capturing = false;
    stopCapture();
    stopCapture = () => {};
    if (probeTimer) clearInterval(probeTimer);
    probeTimer = null;
    if (!watching) {
      levels.reset();
      devices = classifyCallDevices(null);
      micRms = 0;
      systemRms = 0;
      micAt = -Infinity;
      systemAt = -Infinity;
      sampleClock = null;
      latest = emptyEvidence();
      return;
    }
    startCapture();
    if (process.platform === "darwin" || probeDevices !== defaultProbeDevices) {
      probeTimer = setInterval(() => {
        void probe();
      }, probeMs);
      probeTimer?.unref?.();
      void probe();
    }
  };

  // The meeting's own tap takes the output. Drop ours and keep the window.
  const handoffToRecording = () => {
    capturing = false;
    stopCapture();
    stopCapture = () => {};
  };

  // After a dictation ends the output tap is ours to take back. Without this the
  // levels stay frozen at whatever the last sample said.
  const resumeCapture = () => {
    if (!watching || capturing) return;
    startCapture();
  };

  return {
    setWatching,
    noteSample,
    handoffToRecording,
    resumeCapture,
    isWatching: () => watching,
    evidence: () => latest,
  };
}

function emptyEvidence() {
  return {
    farEndSpeech: false,
    turnTaking: false,
    nearFieldVoice: false,
    farFieldBabble: false,
    headphones: false,
    voiceProcessingMic: false,
    cameraInUse: false,
    deviceRunning: false,
  };
}

function defaultSystemCapture(onRms) {
  if (process.platform !== "darwin") return Promise.resolve(() => {});
  const AudioTapManager = require("./audioTapManager");
  const { computePcm16Rms } = require("../utils/audioUtils");
  const tap = new AudioTapManager();
  if (!tap.isAvailable()) return Promise.resolve(() => {});
  return tap
    .start({
      chunkMs: LEVEL_CHUNK_MS,
      onChunk: (chunk) => {
        onRms(computePcm16Rms(chunk));
      },
    })
    .then(() => () => tap.stop());
}

function defaultProbeDevices() {
  if (process.platform !== "darwin") return Promise.resolve(null);
  const { resolveBundledBinary } = require("./binaryResolver");
  const binary = resolveBundledBinary("macos-mic-listener", "meeting");
  if (!binary) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = spawn(binary, ["--call-signals"], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, 2000);
    timer.unref?.();
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.on("error", () => resolve(null));
    child.on("close", () => {
      clearTimeout(timer);
      const line = stdout
        .split("\n")
        .map((entry) => entry.trim())
        .find((entry) => entry.startsWith("{"));
      resolve(parseCallDeviceLine(line));
    });
  });
}

module.exports = {
  PROBE_MS,
  LEVEL_CHUNK_MS,
  createMeetingLiveSignals,
};
