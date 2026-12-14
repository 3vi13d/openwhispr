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
//   Browser calls are identified by the window or tab title. Those titles need
//   Screen Recording on macOS; without it CoreGraphics leaves them blank, and
//   detection falls back to the running process plus which app holds the mic.
//   A blank title is never itself a meeting. Slack's desktop app
//   (com.tinyspeck.slackmacgap) counts only while it holds the mic, or while
//   its huddle window or huddle mini-window title is visible. Slack being open
//   with no mic use does not count.
// - On macOS, the existing process detector or a mic session attributed to
//   that app. CoreAudio "device is running somewhere" on the input device
//   counts only together with a frontmost or running meeting app, never by itself.
//
// An underway calendar event prompts only when a call app is also active, or
// when the event has a Teams, Zoom, Meet, or Webex link the user can click.
// A reminder that has not started yet still prompts.
//
// "Detect in-person meetings from microphone audio" defaults off. While it is
// off the ambient detector is not started, and an audio event with no call
// signal is dropped.
//
// A call app is necessary and not sufficient. A prompt needs all three:
// 1. a call app (Teams, Zoom, Webex, FaceTime) that is open, or a call window or
//    tab title. An app being open is context, never a call.
// 2. a live call: a call window title, a call app holding the mic, or the input
//    device running for someone other than OpenWhispr itself.
// 3. sustained voices: several seconds of far-end speech on the output, or
//    turn-taking, and the confidence score at or above MEETING_SCORE.threshold.
// Camera, headset, voice-processing mic and calendar only add to the score. They
// cannot pass it alone. Keystrokes and clicks are impulses and never count as
// voice (see meetingCallLevels.js). An idle call app, or babble only on the
// microphone, stays under the threshold.
//
// A known native call app that holds the microphone for this long prompts even
// when the output and mic level streams are unavailable. Babble with no call
// app still never prompts.
//
// After the user dismisses a prompt, that same signal stays quiet for 30 minutes.

const DISMISS_COOLDOWN_MS = 30 * 60 * 1000;
const MIC_HOLD_PROMPT_MS = 20 * 1000;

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

const NATIVE_CALL_PROCESSES = new Set(["zoom", "teams", "webex", "facetime", "slack"]);
// Slack is native, but the process being open is not itself a call.
const PROCESS_PRESENCE_CALLS = new Set(["zoom", "teams", "webex", "facetime"]);
const SLACK_BUNDLE = "com.tinyspeck.slackmacgap";

const CALL_APP_ID =
  /(?:^|[^a-z0-9])(?:zoom|cpthost|teams|webex|webexmeetingsapp|facetime|avconferenced|callservicesd|slackmacgap|slack)(?:$|[^a-z0-9])/i;

const BROWSER_TITLE =
  /\b(google chrome|chromium|safari|arc|microsoft edge|\bedge\b|firefox|brave)\b/i;

const SLACK_HUDDLE_TITLE = /(?:^|[\s|-])huddle\s+(?:with|in)\b|^huddle\b|\bhuddle\s*:/i;

const MEETING_LINK =
  /(?:teams\.microsoft\.com|teams\.live\.com|zoom\.us|meet\.google\.com|webex\.com|webex\.gov)/i;

function meetingFromWindowTitle(title) {
  const text = String(title || "").trim();
  if (!text) return null;
  if (/google meet|meet\.google\.com/i.test(text)) return { app: "meet", key: "meet" };
  const browser = BROWSER_TITLE.test(text);
  // A Teams tab on Chat or Calendar is not a call. The title has to say so.
  if (browser && /microsoft teams/i.test(text) && /\b(meeting|call|meet now)\b/i.test(text)) {
    return { app: "teams", key: "teams-web" };
  }
  if (
    /zoom meeting|zoom\.us\/j\/|join\.zoom\.us/i.test(text) ||
    (browser && /\bzoom\b/i.test(text) && /meeting|webinar/i.test(text))
  ) {
    return { app: "zoom", key: "zoom-web" };
  }
  // A channel or DM that merely has "huddle" in its name is not a huddle.
  if (/slack/i.test(text) && SLACK_HUDDLE_TITLE.test(text)) {
    return { app: "slack", key: "slack-huddle" };
  }
  return null;
}

function appIsCall(app) {
  const id = `${app?.id || ""} ${app?.name || ""} ${app?.processKey || ""} ${app?.bundleId || ""}`;
  return CALL_APP_ID.test(id);
}

function meetingFromWindow(window) {
  if (!window || typeof window !== "object") return null;
  const title = window.title || window.windowTitle || "";
  const fromTitle = meetingFromWindowTitle(title);
  if (fromTitle) return fromTitle;
  const owner = `${window.bundleId || ""} ${window.owner || ""} ${window.app || ""} ${window.processKey || ""}`;
  // Slack's floating mini-window is often titled only "Huddle". That counts when
  // the window owner is Slack, or when the Slack process is already running and
  // Screen Recording gave us the title without a bundle id.
  const huddleTitle = /^huddle\b/i.test(String(title).trim());
  if (huddleTitle && (isSlackOwner(owner) || window.slackRunning === true)) {
    return { app: "slack", key: "slack-huddle" };
  }
  if (isSlackOwner(owner) && SLACK_HUDDLE_TITLE.test(String(title))) {
    return { app: "slack", key: "slack-huddle" };
  }
  return null;
}

function isSlackOwner(value) {
  const text = String(value || "").toLowerCase();
  return (
    text.includes(SLACK_BUNDLE) ||
    text.includes("slackmacgap") ||
    /(?:^|[^a-z0-9])slack(?:$|[^a-z0-9])/.test(text)
  );
}

function nativeCallKeyFromApp(app) {
  const id =
    `${app?.id || ""} ${app?.name || ""} ${app?.processKey || ""} ${app?.bundleId || ""}`.toLowerCase();
  if (!id.trim()) return null;
  if (
    id.includes("slackmacgap") ||
    id.includes(SLACK_BUNDLE) ||
    /(?:^|[^a-z0-9])slack(?:$|[^a-z0-9])/.test(id)
  ) {
    return "slack";
  }
  if (/(?:^|[^a-z0-9])(?:zoom|cpthost)(?:$|[^a-z0-9])/.test(id)) return "zoom";
  if (id.includes("teams")) return "teams";
  if (id.includes("webex")) return "webex";
  if (id.includes("facetime") || id.includes("avconferenced") || id.includes("callservicesd")) {
    return "facetime";
  }
  return null;
}

function audioCarriesCallSignal(data) {
  if (!data || typeof data !== "object") return false;
  if (meetingFromWindow(data) || meetingFromWindowTitle(data.windowTitle || data.title))
    return true;
  if ((data.apps || []).some(appIsCall)) return true;
  if (processAloneIsCall(data.processKey)) return true;
  // CoreAudio device-running is not a call until a meeting app is with it.
  if (data.deviceRunning && (data.meetingAppFrontmost || data.meetingAppRunning)) return true;
  return false;
}

function isNativeCallProcess(processKey) {
  return NATIVE_CALL_PROCESSES.has(processKey);
}

function processAloneIsCall(processKey) {
  return PROCESS_PRESENCE_CALLS.has(processKey);
}

function nativeMicHeldLongEnough(input) {
  if (!input || typeof input !== "object") return false;
  if (input.nativeMicHeld === true) return true;
  const held = Number(input.nativeMicHeldMs);
  return Number.isFinite(held) && held >= MIC_HOLD_PROMPT_MS;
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
  if (processAloneIsCall(input.processKey)) return true;
  if (nativeMicHeldLongEnough(input) && isNativeCallProcess(input.processKey)) return true;
  if (meetingFromWindow(input) || meetingFromWindowTitle(input.windowTitle || input.title))
    return true;
  if ((input.apps || []).some(appIsCall)) return true;
  if (input.deviceRunning && (input.meetingAppFrontmost || input.meetingAppRunning)) return true;
  return false;
}

// A call app that is merely open is context. It counts as a live call only on
// one of: a call window or tab title (Meet, Teams, Zoom, a Slack huddle), a call
// app attributed to the microphone, a native call app holding the mic for 20
// seconds, or the input device running for someone other than OpenWhispr
// itself. Camera, headset, and calendar facts never make a call by themselves.
function callActive(input) {
  if (!input || typeof input !== "object") return false;
  if (nativeMicHeldLongEnough(input) && isNativeCallProcess(input.processKey)) return true;
  if (meetingFromWindow(input) || meetingFromWindowTitle(input.windowTitle || input.title)) {
    return true;
  }
  if ((input.apps || []).some(appIsCall)) return true;
  return Boolean(input.deviceRunning) && !input.ownMicActive && callAppPresent(input);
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
  const nativeMicHeld = callApp && nativeMicHeldLongEnough(input);
  const active = callApp && callActive(input);
  // Sustained far-end speech or turn-taking is required. Camera, headset,
  // voice-processing mic and calendar corroborate it; they cannot replace it.
  const voice = flags.farEndSpeech || flags.turnTaking;
  const passes =
    callApp && (nativeMicHeld || (active && voice && score >= MEETING_SCORE.threshold));
  return {
    callApp,
    callActive: active,
    score,
    threshold: MEETING_SCORE.threshold,
    passes,
    nativeMicHeld,
    breakdown,
  };
}

module.exports = {
  DISMISS_COOLDOWN_MS,
  MIC_HOLD_PROMPT_MS,
  NATIVE_CALL_PROCESSES,
  SLACK_BUNDLE,
  meetingFromWindowTitle,
  meetingFromWindow,
  appIsCall,
  nativeCallKeyFromApp,
  processAloneIsCall,
  nativeMicHeldLongEnough,
  audioCarriesCallSignal,
  isNativeCallProcess,
  hasMeetingLink,
  calendarMayPrompt,
  signalKey,
  dismissalBlocks,
  audioMayPrompt,
  MEETING_SCORE,
  callAppPresent,
  callActive,
  scoreMeetingConfidence,
};
