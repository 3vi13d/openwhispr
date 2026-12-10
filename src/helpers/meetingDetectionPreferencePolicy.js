// Meeting detector gating, kept free of Electron so it can be unit-tested.
//
// The detectors exist only to serve meeting prompts, so they follow the saved
// notification toggles: both detectors stop when meeting prompts are off, and
// process detection additionally honours its own toggle.

function deriveDetectorPreferences({
  notificationsEnabled,
  notifyMeetingDetection,
  meetingProcessDetection,
  detectInPersonMeetings = false,
  meetingRecordingEnabled = true,
}) {
  const promptsOn =
    meetingRecordingEnabled && notificationsEnabled === true && notifyMeetingDetection === true;
  // Ambient audio is a separate switch and defaults off, so a cafe never
  // starts the microphone detector. Call apps still use process detection.
  const inPersonDetection = promptsOn && detectInPersonMeetings === true;
  return {
    audioDetection: inPersonDetection,
    inPersonDetection,
    processDetection: promptsOn && meetingProcessDetection === true,
  };
}

module.exports = { deriveDetectorPreferences };
