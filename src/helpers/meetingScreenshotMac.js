// macOS wiring for meeting screenshots. Other platforms never start a session.
// Window owners come from a CoreGraphics helper; desktopCapturer takes the
// picture, which is also what macOS uses to honor Screen Recording.

const { execFile } = require("child_process");
const fs = require("fs");
const { resolveBundledBinary } = require("./binaryResolver");
const { getAccessResult } = require("./screenContextCapture");
const { createMeetingScreenshotCapture } = require("./meetingScreenshotCapture");
const debugLogger = require("./debugLogger");

const MAX_EDGE_PX = 1280;
const JPEG_QUALITY = 70;
const HELPER_TIMEOUT_MS = 3000;

function log(message, details) {
  debugLogger.warn(message, details || {}, "meeting-screenshot");
}

function imageFromSource(source, fallbackTitle) {
  if (!source?.thumbnail || source.thumbnail.isEmpty?.()) return null;
  const size = source.thumbnail.getSize?.();
  if (!size?.width || !size?.height) return null;
  return {
    jpeg: source.thumbnail.toJPEG(JPEG_QUALITY),
    bitmap: source.thumbnail.getBitmap(),
    width: size.width,
    height: size.height,
    title: source.name || fallbackTitle || "",
  };
}

function listFromHelper() {
  return new Promise((resolve) => {
    let binary = null;
    try {
      binary = resolveBundledBinary("macos-meeting-windows", "meeting-screenshot");
    } catch {
      binary = null;
    }
    if (!binary) {
      resolve([]);
      return;
    }
    execFile(
      binary,
      [],
      { timeout: HELPER_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(stdout);
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch {
          resolve([]);
        }
      }
    );
  });
}

async function listFromCapturer() {
  try {
    const { desktopCapturer } = require("electron");
    const sources = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false,
    });
    return sources
      .map((source) => {
        const match = /^window:(\d+):/.exec(source.id || "");
        return {
          windowId: match ? Number(match[1]) : 0,
          ownerPid: 0,
          ownerName: "",
          bundleId: "",
          title: source.name || "",
          layer: 0,
          width: 800,
          height: 600,
          onScreen: true,
        };
      })
      .filter((window) => window.windowId);
  } catch {
    return [];
  }
}

async function listMeetingWindows() {
  const listed = await listFromHelper();
  if (listed.length > 0) return listed;
  return listFromCapturer();
}

async function captureMeetingWindow(target) {
  const { desktopCapturer } = require("electron");
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: MAX_EDGE_PX, height: MAX_EDGE_PX },
    fetchWindowIcons: false,
  });
  const prefix = `window:${target.windowId}:`;
  const source = sources.find((item) => item.id === `${prefix}0` || item.id?.startsWith(prefix));
  return imageFromSource(source, target.title);
}

async function captureMainDisplay(target) {
  const { desktopCapturer, screen } = require("electron");
  const displays = screen.getAllDisplays();
  const display =
    displays.find((item) => String(item.id) === String(target.displayId)) ||
    screen.getPrimaryDisplay();
  const scale = Math.min(1, MAX_EDGE_PX / Math.max(display.size.width, display.size.height, 1));
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.max(1, Math.round(display.size.width * scale)),
      height: Math.max(1, Math.round(display.size.height * scale)),
    },
    fetchWindowIcons: false,
  });
  const source = sources.find((item) => item.display_id === String(display.id)) || sources[0];
  return imageFromSource(source, "Main display");
}

function createMacMeetingScreenshotCapture({ getSettings, insertRow, userDataDir }) {
  return createMeetingScreenshotCapture({
    platform: process.platform,
    getSettings,
    getAccess: () => {
      try {
        return getAccessResult();
      } catch {
        return { granted: false, status: "unknown", needsRelaunch: false };
      }
    },
    listWindows: listMeetingWindows,
    captureWindow: captureMeetingWindow,
    captureDisplay: captureMainDisplay,
    writeFile: (filePath, bytes) => fs.promises.writeFile(filePath, bytes),
    insertRow: (row) => {
      try {
        insertRow(row);
      } catch (error) {
        log("Meeting screenshot database insert failed", {
          error: error?.message || String(error),
        });
      }
    },
    userDataDir,
    primaryDisplayId: () => {
      try {
        return String(require("electron").screen.getPrimaryDisplay().id);
      } catch {
        return "primary";
      }
    },
    log,
  });
}

module.exports = { createMacMeetingScreenshotCapture, imageFromSource };
