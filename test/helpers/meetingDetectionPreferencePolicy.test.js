const test = require("node:test");
const assert = require("node:assert/strict");

const {
  deriveDetectorPreferences,
} = require("../../src/helpers/meetingDetectionPreferencePolicy.js");

// Prompts turn process detection on. Ambient audio stays off unless the
// in-person setting is on.
test("detector preferences derive from the notification toggles", () => {
  for (const notificationsEnabled of [false, true]) {
    for (const notifyMeetingDetection of [false, true]) {
      for (const meetingProcessDetection of [false, true]) {
        for (const detectInPersonMeetings of [false, true]) {
          const promptsOn = notificationsEnabled && notifyMeetingDetection;
          const inPersonDetection = promptsOn && detectInPersonMeetings;
          assert.deepEqual(
            deriveDetectorPreferences({
              notificationsEnabled,
              notifyMeetingDetection,
              meetingProcessDetection,
              detectInPersonMeetings,
            }),
            {
              audioDetection: inPersonDetection,
              inPersonDetection,
              processDetection: promptsOn && meetingProcessDetection,
            },
            JSON.stringify({
              notificationsEnabled,
              notifyMeetingDetection,
              meetingProcessDetection,
              detectInPersonMeetings,
            })
          );
        }
      }
    }
  }
});

test("the derived values are plain booleans even for missing inputs", () => {
  assert.deepEqual(deriveDetectorPreferences({}), {
    audioDetection: false,
    inPersonDetection: false,
    processDetection: false,
  });
});

test("meeting policy disables both detectors regardless of notification preferences", () => {
  assert.deepEqual(
    deriveDetectorPreferences({
      notificationsEnabled: true,
      notifyMeetingDetection: true,
      meetingProcessDetection: true,
      meetingRecordingEnabled: false,
    }),
    { audioDetection: false, inPersonDetection: false, processDetection: false }
  );
});
