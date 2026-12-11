const test = require("node:test");
const assert = require("node:assert/strict");
const {
  classifyCallDevices,
  parseCallDeviceLine,
} = require("../../src/helpers/meetingDeviceSignals");

test("Bluetooth headset profile is voice processing, and built-in speakers are not headphones", () => {
  const headset = classifyCallDevices({
    outputTransport: "blue",
    outputName: "AirPods Pro",
    inputTransport: "blue",
    inputName: "AirPods Pro",
    inputRunning: true,
    cameraRunning: true,
  });
  assert.equal(headset.headphones, true);
  assert.equal(headset.voiceProcessingMic, true);
  assert.equal(headset.cameraInUse, true);
  assert.equal(headset.inputRunning, true);

  const speakers = classifyCallDevices({
    outputTransport: "bltn",
    outputName: "MacBook Pro Speakers",
    inputTransport: "bltn",
    inputName: "MacBook Pro Microphone",
  });
  assert.equal(speakers.headphones, false);
  assert.equal(speakers.voiceProcessingMic, false);
});

test("the helper's JSON line parses, and anything else is ignored", () => {
  const parsed = parseCallDeviceLine('{"outputTransport":"airp","outputName":"AirPods Max"}\n');
  assert.equal(parsed.outputTransport, "airp");
  assert.equal(parseCallDeviceLine("MIC_ACTIVE"), null);
  assert.equal(classifyCallDevices(parsed).headphones, true);
});
