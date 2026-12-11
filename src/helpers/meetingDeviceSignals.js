// One-shot facts from the macOS helper. No audio.
//
// outputTransport is the CoreAudio four-character transport of the default
// output device (bltn, blue, blea, usb, airp). A Bluetooth output whose input
// is also Bluetooth, or a hands-free device name, is the headset-profile switch.

const HEADPHONE_NAME = /airpods|headphone|headset|earpods|\bbuds\b/i;
const HFP_NAME = /hands-free|\bhfp\b|headset/i;

function transport(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function classifyCallDevices(probe) {
  if (!probe || typeof probe !== "object") {
    return {
      inputRunning: false,
      cameraInUse: false,
      headphones: false,
      voiceProcessingMic: false,
    };
  }
  const output = transport(probe.outputTransport);
  const input = transport(probe.inputTransport);
  const names = `${probe.outputName || ""} ${probe.inputName || ""}`;
  const bluetooth = output === "blue" || output === "blea";
  const inputBluetooth = input === "blue" || input === "blea";
  const namedHeadphones = HEADPHONE_NAME.test(probe.outputName || "");
  const headphones =
    output !== "bltn" &&
    (namedHeadphones || bluetooth || output === "airp" || (output === "usb" && namedHeadphones));
  const voiceProcessingMic =
    (bluetooth && (inputBluetooth || HFP_NAME.test(names))) || HFP_NAME.test(names);
  return {
    inputRunning: probe.inputRunning === true,
    cameraInUse: probe.cameraRunning === true,
    headphones,
    voiceProcessingMic,
  };
}

function parseCallDeviceLine(line) {
  const text = String(line || "").trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

module.exports = {
  classifyCallDevices,
  parseCallDeviceLine,
};
