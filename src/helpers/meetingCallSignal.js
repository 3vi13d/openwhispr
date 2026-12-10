// Meeting detection.
//
// A prompt needs a call signal. Ambient speech, cafe noise, and a microphone
// level never are one. Speech or a level may only confirm a signal that is
// already present; it cannot start one.
//
// Call signal, any one of these:
// - A known meeting app in an active call or holding the microphone:
//   Teams (classic or new), Zoom, Webex, a Slack huddle, FaceTime, or
//   Google Meet / Teams / Zoom open in Chrome, Safari, Arc, Edge, or Firefox.
//   Browser calls are identified by the window or tab title.
// - On macOS, the existing process detector or a mic session attributed to
//   that app. CoreAudio "device is running somewhere" counts only together
//   with a frontmost or running meeting app, never by itself.
//
// An underway calendar event prompts only when a call app is also active, or
// when the event has a Teams, Zoom, Meet, or Webex link the user can click.
// A reminder that has not started yet still prompts.
//
// "Detect in-person meetings from microphone audio" defaults off. While it is
// off the ambient detector is not started, and an audio event with no call
// signal is dropped.
//
// A call app is necessary and not sufficient. The confidence score below has to
// clear MEETING_SCORE.threshold. Far-end speech on the system output is the
// strongest term, because cafe noise never produces it. An idle call app, or
// babble only on the microphone, stays under the threshold.
//
// After the user dismisses a prompt, that same signal stays quiet for 30 minutes.

const DISMISS_COOLDOWN_MS = 30 * 60 * 1000;

// Tune these. A prompt needs a call app and a score at or above the threshold.
// Far-end speech is the strongest: cafe noise never shows up on the system output.
const MEETING_SCORE = {
  threshold: 70,
  weights: {
    farEndSpeech: 50,
    turnTaking: 30,
    nearFieldVoice: 20,
    farFieldBabble: -45,
    voiceProcessingMic: 25,
    headphones: 10,
    cameraOrScreenShare: 45,
    calendarTitleMatch: 25,
  },
};

const NATIVE_CALL_PROCESSES = new Set(["zoom", "teams", "webex", "facetime"]);

const CALL_APP_ID =
  /(?:^|[^a-z0-9])(?:zoom|cpthost|teams|webex|webexmeetingsapp|facetime|avconferenced|callservicesd|slack)(?:$|[^a-z0-9])/i;

const BROWSER_TITLE =
  /\b(google chrome|chromium|safari|arc|microsoft edge|\bedge\b|firefox|brave)\b/i;

const MEETING_LINK =
  /(?:teams\.microsoft\.com|teams\.live\.com|zoom\.us|meet\.google\.com|webex\.com|webex\.gov)/i;

function meetingFromWindowTitle(title) {
  const text = String(title || "").trim();
  if (!text) return null;
  if (/google meet|meet\.google\.com/i.test(text)) return { app: "meet", key: "meet" };
  const browser = BROWSER_TITLE.test(text);
  if (browser && /microsoft teams/i.test(text)) return { app: "teams", key: "teams-web" };
  if (
    /zoom meeting|zoom\.us\/j\/|join\.zoom\.us/i.test(text) ||
    (browser && /\bzoom\b/i.test(text) && /meeting|webinar/i.test(text))
  ) {
    return { app: "zoom", key: "zoom-web" };
  }
  if (/slack/i.test(text) && /huddle/i.test(text)) return { app: "slack", key: "slack-huddle" };
  return null;
}

function appIsCall(app) {
  const id = `${app?.id || ""} ${app?.name || ""} ${app?.processKey || ""}`;
  return CALL_APP_ID.test(id);
}

function audioCarriesCallSignal(data) {
  if (!data || typeof data !== "object") return false;
  if (meetingFromWindowTitle(data.windowTitle || data.title)) return true;
  if ((data.apps || []).some(appIsCall)) return true;
  if (NATIVE_CALL_PROCESSES.has(data.processKey)) return true;
  // CoreAudio device-running is not a call until a meeting app is with it.
  if (data.deviceRunning && (data.meetingAppFrontmost || data.meetingAppRunning)) return true;
  return false;
}

function isNativeCallProcess(processKey) {
  return NATIVE_CALL_PROCESSES.has(processKey);
}

function hasMeetingLink(value) {
  return MEETING_LINK.test(String(value || ""));
}

// A reminder that has not started (or has no start time) still shows.
// One already underway needs a live call app or a join link.
function calendarMayPrompt(event, { callAppActive = false, now = Date.now(), joinUrl = "" } = {}) {
  const start = Date.parse(event?.start_time || "");
  const underway = Number.isFinite(start) && start <= now;
  if (!underway) return true;
  if (callAppActive) return true;
  return hasMeetingLink(joinUrl) || hasMeetingLink(event?.hangout_link);
}

function signalKey(source, key, data) {
  if (source === "process" && key) return `process:${key}`;
  if (source === "browser") {
    const match = meetingFromWindowTitle(data?.title || data?.windowTitle) || data;
    return `browser:${match?.key || key || "window"}`;
  }
  if (source === "calendar" && key) return `calendar:${key}`;
  if (source === "audio") {
    const apps = (data?.apps || []).map((app) => app.id || app.name).filter(Boolean);
    if (apps.length) return `audio:${apps.slice().sort().join(",")}`;
    if (audioCarriesCallSignal(data)) return `audio:${data.processKey || "call"}`;
    return "in-person";
  }
  return source && key ? `${source}:${key}` : "";
}

function dismissalBlocks(dismissedAt, now, cooldownMs = DISMISS_COOLDOWN_MS) {
  if (dismissedAt == null || !Number.isFinite(Number(dismissedAt))) return false;
  return now - Number(dismissedAt) < cooldownMs;
}

// Bare microphone audio prompts only while in-person detection is on.
function audioMayPrompt(data, inPersonDetection) {
  if (audioCarriesCallSignal(data)) return true;
  return inPersonDetection === true;
}

function callAppPresent(input) {
  if (!input || typeof input !== "object") return false;
  if (input.callApp === true) return true;
  if (isNativeCallProcess(input.processKey)) return true;
  if (meetingFromWindowTitle(input.windowTitle || input.title)) return true;
  if ((input.apps || []).some(appIsCall)) return true;
  if (input.deviceRunning && (input.meetingAppFrontmost || input.meetingAppRunning)) return true;
  return false;
}

// Local, on-device only. `breakdown` is weights that applied, never audio.
function scoreMeetingConfidence(input = {}) {
  const weights = MEETING_SCORE.weights;
  const near = Boolean(input.nearFieldVoice || input.speakerProfileMatch) && !input.farFieldBabble;
  const flags = {
    farEndSpeech: Boolean(input.farEndSpeech),
    turnTaking: Boolean(input.turnTaking),
    nearFieldVoice: near,
    farFieldBabble: Boolean(input.farFieldBabble),
    voiceProcessingMic: Boolean(
      input.voiceProcessingMic || input.echoCancellation || input.bluetoothCallMode
    ),
    headphones: Boolean(input.headphones || input.airPods),
    cameraOrScreenShare: Boolean(input.cameraInUse || input.screenShare),
    calendarTitleMatch: Boolean(input.calendarTitleMatch),
  };
  const breakdown = {};
  let score = 0;
  for (const [name, on] of Object.entries(flags)) {
    const applied = on ? weights[name] : 0;
    breakdown[name] = applied;
    score += applied;
  }
  const callApp = callAppPresent(input);
  const passes = callApp && score >= MEETING_SCORE.threshold;
  return { callApp, score, threshold: MEETING_SCORE.threshold, passes, breakdown };
}

module.exports = {
  DISMISS_COOLDOWN_MS,
  NATIVE_CALL_PROCESSES,
  meetingFromWindowTitle,
  appIsCall,
  audioCarriesCallSignal,
  isNativeCallProcess,
  hasMeetingLink,
  calendarMayPrompt,
  signalKey,
  dismissalBlocks,
  audioMayPrompt,
  MEETING_SCORE,
  callAppPresent,
  scoreMeetingConfidence,
};
