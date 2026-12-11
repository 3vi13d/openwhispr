const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DISMISS_COOLDOWN_MS,
  MEETING_SCORE,
  audioMayPrompt,
  calendarMayPrompt,
  dismissalBlocks,
  meetingFromWindowTitle,
  meetingFromWindow,
  scoreMeetingConfidence,
  SLACK_BUNDLE,
} = require("../../src/helpers/meetingCallSignal.js");

test("cafe noise with no call app is not a prompt", () => {
  assert.equal(audioMayPrompt({ durationMs: 4000, detectedAt: 1 }, false), false);
  assert.equal(
    audioMayPrompt(
      { deviceRunning: true, meetingAppRunning: false, meetingAppFrontmost: false },
      false
    ),
    false
  );
});

test("a Zoom or Teams call is a prompt, including one holding the microphone", () => {
  assert.equal(audioMayPrompt({ apps: [{ id: "zoom.us", name: "zoom.us" }] }, false), true);
  assert.equal(
    audioMayPrompt({ apps: [{ id: "ms-teams_modulehost.exe", name: "Teams" }] }, false),
    true
  );
  assert.equal(audioMayPrompt({ processKey: "teams" }, false), true);
  assert.equal(audioMayPrompt({ deviceRunning: true, meetingAppRunning: true }, false), true);
});

test("Meet, Teams, Zoom, and a Slack huddle in a browser title are prompts", () => {
  assert.deepEqual(meetingFromWindowTitle("Standup - Google Meet - Google Chrome"), {
    app: "meet",
    key: "meet",
  });
  assert.equal(meetingFromWindowTitle("Microsoft Teams | Chat - Microsoft Edge")?.app, "teams");
  assert.equal(meetingFromWindowTitle("Zoom Meeting - Safari")?.app, "zoom");
  assert.equal(meetingFromWindowTitle("Design huddle - Slack - Firefox")?.app, "slack");
  assert.equal(meetingFromWindowTitle("Inbox - Gmail - Google Chrome"), null);
});

test("an underway calendar event needs a call app or a meeting link", () => {
  const underway = {
    summary: "Cafe chat",
    start_time: new Date(Date.now() - 60_000).toISOString(),
  };
  assert.equal(calendarMayPrompt(underway, { callAppActive: false, joinUrl: "" }), false);
  assert.equal(calendarMayPrompt(underway, { callAppActive: true }), true);
  assert.equal(
    calendarMayPrompt(underway, { joinUrl: "https://teams.microsoft.com/l/meetup-join/abc" }),
    true
  );
  assert.equal(calendarMayPrompt({ summary: "Tomorrow" }, {}), true);
});

test("dismissing a signal blocks only that signal for 30 minutes", () => {
  const now = 1_000_000;
  assert.equal(DISMISS_COOLDOWN_MS, 30 * 60 * 1000);
  assert.equal(dismissalBlocks(now - 29 * 60 * 1000, now), true);
  assert.equal(dismissalBlocks(now - 31 * 60 * 1000, now), false);
});

test("cafe babble on the mic does not clear the threshold, and an idle call app does not either", () => {
  const babble = scoreMeetingConfidence({ farFieldBabble: true });
  assert.equal(babble.callApp, false);
  assert.equal(babble.passes, false);

  const idle = scoreMeetingConfidence({ processKey: "zoom" });
  assert.equal(idle.callApp, true);
  assert.equal(idle.score, 0);
  assert.equal(idle.passes, false);
});

test("far-end speech plus turn-taking on a call app clears the threshold", () => {
  const result = scoreMeetingConfidence({
    processKey: "teams",
    farEndSpeech: true,
    turnTaking: true,
  });
  assert.equal(result.score, MEETING_SCORE.weights.farEndSpeech + MEETING_SCORE.weights.turnTaking);
  assert.equal(result.passes, true);
  assert.equal(result.breakdown.farEndSpeech, MEETING_SCORE.weights.farEndSpeech);
  assert.ok(result.score >= MEETING_SCORE.threshold);
});

test("Slack counts only while it holds the mic or shows a huddle window", () => {
  const open = scoreMeetingConfidence({ processKey: "slack" });
  assert.equal(open.callApp, false);
  assert.equal(open.passes, false);

  const held = scoreMeetingConfidence({
    processKey: "slack",
    nativeMicHeld: true,
    apps: [{ bundleId: SLACK_BUNDLE, name: "Slack" }],
  });
  assert.equal(held.callApp, true);
  assert.equal(held.passes, true);
  assert.equal(held.nativeMicHeld, true);

  assert.equal(meetingFromWindow({ title: "Huddle", bundleId: SLACK_BUNDLE })?.key, "slack-huddle");
  assert.equal(
    meetingFromWindow({ title: "Huddle with Sam", bundleId: SLACK_BUNDLE })?.app,
    "slack"
  );
  assert.equal(
    meetingFromWindow({ title: "general - Acme - Slack", bundleId: SLACK_BUNDLE }),
    null
  );
  assert.equal(meetingFromWindow({ title: "" }), null);
  assert.equal(meetingFromWindow({ title: "Huddle" }), null);
  assert.equal(meetingFromWindow({ title: "Huddle with Sam", slackRunning: true })?.app, "slack");

  const babble = scoreMeetingConfidence({ farFieldBabble: true, nativeMicHeld: true });
  assert.equal(babble.callApp, false);
  assert.equal(babble.passes, false);
});

test("in-person detection is what lets microphone audio prompt with no call app", () => {
  assert.equal(audioMayPrompt({ durationMs: 2000 }, true), true);
  assert.equal(audioMayPrompt({ durationMs: 2000 }, false), false);
});
