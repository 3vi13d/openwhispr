// Pure decisions for opt-in meeting screenshots: settings, which window to
// photograph, and how different two frames are. No Electron, no disk.

const MIN_INTERVAL_SEC = 2;
const MAX_INTERVAL_SEC = 3600;
const MAX_EDGE_WINDOW_SEC = 1800;

const DEFAULT_GALLERY_SPARSE_SEC = 300;
const DEFAULT_EDGE_WINDOW_SEC = 300;
const DEFAULT_GALLERY_DENSE_SEC = 30;
const DEFAULT_SCREENSHARE_SEC = 5;

// Mean absolute difference on a 0–255 signature. A blinking cursor stays under
// the near-identical line; a new slide or a scrolled terminal clears the
// meaningful line; a tile appearing or leaving clears the coarse layout line.
const NEAR_IDENTICAL_DELTA = 6;
const MEANINGFUL_DELTA = 18;
const SIGNIFICANT_LAYOUT_DELTA = 22;

const ANALYSIS_EDGE_PX = 160;
const FINE_GRID = 32;
const COARSE_GRID = 8;

const NATIVE_MEETING_APPS = [
  { app: "zoom", bundles: ["us.zoom.xos"], names: ["zoom.us", "zoom"] },
  {
    app: "teams",
    bundles: ["com.microsoft.teams", "com.microsoft.teams2"],
    names: ["microsoft teams"],
  },
  {
    app: "webex",
    bundles: ["com.cisco.webexmeetingsapp"],
    names: ["webex", "cisco webex meetings", "cisco webex"],
  },
];

const BROWSER_BUNDLES = [
  "com.google.chrome",
  "com.brave.browser",
  "com.microsoft.edgemac",
  "com.microsoft.edge",
  "company.thebrowser.browser",
  "company.thebrowser.dia",
  "com.vivaldi.vivaldi",
  "com.operasoftware.opera",
  "org.mozilla.firefox",
  "com.apple.safari",
  "com.chromium.chromium",
  "org.cromite.cromite",
];

const BROWSER_NAMES = [
  "google chrome",
  "chromium",
  "brave browser",
  "brave",
  "microsoft edge",
  "arc",
  "dia",
  "vivaldi",
  "opera",
  "firefox",
  "safari",
  "comet",
  "orion",
];

// Status chrome, not a document title that happens to contain "present".
const SHARE_TITLE =
  /\b(screen share|screenshare|sharing (your )?screen|you are sharing|is sharing)\b|\b(shared screen|is presenting)\b/i;
const GALLERY_TITLE = /\b(gallery view|speaker view)\b/i;

const MIN_WINDOW_WIDTH = 200;
const MIN_WINDOW_HEIGHT = 160;

function clampIntervalSec(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(n)));
}

function clampEdgeWindowSec(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_EDGE_WINDOW_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(n)));
}

function flag(value, fallback) {
  if (value === true || value === false) return value;
  return fallback;
}

function normalizeMeetingScreenshotSettings(raw = {}) {
  const galleryDenseSec = clampIntervalSec(
    raw.galleryDenseSec ?? raw.meetingScreenshotGalleryDenseSec,
    DEFAULT_GALLERY_DENSE_SEC
  );
  const screenshareSec = clampIntervalSec(
    raw.screenshareSec ?? raw.meetingScreenshotScreenshareSec,
    DEFAULT_SCREENSHARE_SEC
  );
  const gallerySparseSec = clampIntervalSec(
    raw.gallerySparseSec ?? raw.meetingScreenshotGallerySparseSec,
    DEFAULT_GALLERY_SPARSE_SEC
  );
  const edgeWindowSec = clampEdgeWindowSec(
    raw.edgeWindowSec ?? raw.meetingScreenshotEdgeWindowSec,
    DEFAULT_EDGE_WINDOW_SEC
  );
  return {
    enabled: flag(raw.enabled ?? raw.meetingScreenshotsEnabled, false),
    fallbackToDisplay: flag(raw.fallbackToDisplay ?? raw.meetingScreenshotFallbackToDisplay, true),
    gallerySparseSec,
    edgeWindowSec,
    galleryDenseSec,
    screenshareSec,
    gallerySparseMs: gallerySparseSec * 1000,
    edgeWindowMs: edgeWindowSec * 1000,
    galleryDenseMs: galleryDenseSec * 1000,
    screenshareMs: screenshareSec * 1000,
    minIntervalMs: MIN_INTERVAL_SEC * 1000,
  };
}

function isGoogleMeetTitle(title) {
  if (!title || typeof title !== "string") return false;
  if (/google meet/i.test(title) || /meet\.google\.com/i.test(title)) return true;
  return /^(meet)\s[-–—|]/i.test(title.trim());
}

function titleHint(title) {
  if (!title || typeof title !== "string") return null;
  if (SHARE_TITLE.test(title)) return "screenshare";
  if (GALLERY_TITLE.test(title)) return "gallery";
  return null;
}

function bundleOf(window) {
  return String(window?.bundleId || "").toLowerCase();
}

function ownerOf(window) {
  return String(window?.ownerName || "").toLowerCase();
}

function bundleMatches(bundle, candidates) {
  return candidates.some((candidate) => bundle === candidate || bundle.startsWith(`${candidate}.`));
}

function isBrowserWindow(window) {
  const bundle = bundleOf(window);
  const owner = ownerOf(window);
  if (bundleMatches(bundle, BROWSER_BUNDLES)) return true;
  return BROWSER_NAMES.some((name) => owner === name || owner.includes(name));
}

function meetingAppOf(window) {
  const bundle = bundleOf(window);
  const owner = ownerOf(window);
  const title = window?.title || "";
  for (const app of NATIVE_MEETING_APPS) {
    if (bundle && bundleMatches(bundle, app.bundles)) return app.app;
    if (owner && app.names.some((name) => owner === name || owner.includes(name))) return app.app;
  }
  if (isBrowserWindow(window) && isGoogleMeetTitle(title)) return "meet";
  // Capturer fallback has a title and no owner. Native apps still name themselves.
  if (!bundle && !owner) {
    if (/zoom/i.test(title)) return "zoom";
    if (/microsoft teams/i.test(title)) return "teams";
    if (/webex/i.test(title)) return "webex";
  }
  return null;
}

function isRecordingIndicatorTitle(title) {
  return title === "OpenWhispr Recording";
}

function isOwnWindow(window, ownPid) {
  if (ownPid != null && Number(window?.ownerPid) === Number(ownPid) && Number(ownPid) !== 0) {
    return true;
  }
  const owner = ownerOf(window);
  return owner === "openwhispr" || owner === "electron";
}

function isCaptureSized(window) {
  const width = Number(window?.width) || 0;
  const height = Number(window?.height) || 0;
  return width >= MIN_WINDOW_WIDTH && height >= MIN_WINDOW_HEIGHT;
}

// `windows` is front to back. Prefer a share window of a meeting app (Zoom's
// separate share window, a Teams "is sharing" window) over the gallery behind
// it, otherwise the frontmost meeting window that is large enough to be the call.
function selectMeetingCaptureTarget(
  windows,
  { fallbackToDisplay = true, ownPid, primaryDisplayId } = {}
) {
  const candidates = [];
  for (const window of windows || []) {
    if (!window || window.onScreen === false) continue;
    if (Number.isFinite(Number(window.layer)) && Number(window.layer) > 0) continue;
    if (!isCaptureSized(window)) continue;
    if (isOwnWindow(window, ownPid)) continue;
    if (isRecordingIndicatorTitle(window.title)) continue;
    const app = meetingAppOf(window);
    if (!app) continue;
    if (!Number(window.windowId)) continue;
    candidates.push({ ...window, app });
  }
  const share = candidates.find((window) => titleHint(window.title) === "screenshare");
  const chosen = share || candidates[0];
  if (chosen) {
    return {
      kind: "window",
      windowId: Number(chosen.windowId),
      title: chosen.title || chosen.ownerName || "",
      app: chosen.app,
    };
  }
  if (fallbackToDisplay && primaryDisplayId != null && primaryDisplayId !== "") {
    return { kind: "display", displayId: String(primaryDisplayId), title: "Main display" };
  }
  return null;
}

function bgraToGray(bitmap, width, height) {
  const pixels = width * height;
  if (!bitmap || pixels <= 0 || bitmap.length < pixels * 4) return null;
  const gray = new Uint8Array(pixels);
  for (let i = 0, p = 0; i < pixels; i += 1, p += 4) {
    gray[i] = (bitmap[p + 2] * 54 + bitmap[p + 1] * 183 + bitmap[p] * 19) >> 8;
  }
  return gray;
}

function downscaleGray(gray, width, height, maxEdge) {
  const longEdge = Math.max(width, height);
  if (!gray || longEdge <= maxEdge) return { gray, width, height };
  const scale = maxEdge / longEdge;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      out[y * w + x] = gray[sy * width + sx];
    }
  }
  return { gray: out, width: w, height: h };
}

function sampleGrid(gray, width, height, cols, rows) {
  const out = new Uint8Array(cols * rows);
  if (!gray || width < 1 || height < 1) return out;
  for (let row = 0; row < rows; row += 1) {
    const y0 = Math.floor((row * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / rows));
    for (let col = 0; col < cols; col += 1) {
      const x0 = Math.floor((col * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / cols));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          sum += gray[y * width + x];
          n += 1;
        }
      }
      out[row * cols + col] = n ? Math.round(sum / n) : 0;
    }
  }
  return out;
}

function frameSignalsFromGray(gray, width, height) {
  const small = downscaleGray(gray, width, height, ANALYSIS_EDGE_PX);
  return {
    gray: small.gray,
    width: small.width,
    height: small.height,
    fine: sampleGrid(small.gray, small.width, small.height, FINE_GRID, FINE_GRID),
    coarse: sampleGrid(small.gray, small.width, small.height, COARSE_GRID, COARSE_GRID),
  };
}

function frameSignalsFromBgra(bitmap, width, height) {
  const gray = bgraToGray(bitmap, width, height);
  if (!gray) return null;
  return frameSignalsFromGray(gray, width, height);
}

function meanAbsDelta(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// Colons are illegal on some volumes; the timestamp stays sortable and unique to the millisecond.
function screenshotFileName(timestampMs) {
  const iso = new Date(timestampMs).toISOString().replace(/:/g, "-");
  return `${iso}.jpg`;
}

// The faster of the two cadences. Gallery still only *saves* on its own
// schedule, but sampling this often is what notices a shared screen and a
// layout change without waiting out the sparse interval.
function nextSampleDelayMs(settings) {
  const normalized = settings.screenshareMs
    ? settings
    : normalizeMeetingScreenshotSettings(settings);
  return Math.min(normalized.screenshareMs, normalized.galleryDenseMs);
}

module.exports = {
  MIN_INTERVAL_SEC,
  MAX_INTERVAL_SEC,
  MAX_EDGE_WINDOW_SEC,
  DEFAULT_GALLERY_SPARSE_SEC,
  DEFAULT_EDGE_WINDOW_SEC,
  DEFAULT_GALLERY_DENSE_SEC,
  DEFAULT_SCREENSHARE_SEC,
  NEAR_IDENTICAL_DELTA,
  MEANINGFUL_DELTA,
  SIGNIFICANT_LAYOUT_DELTA,
  ANALYSIS_EDGE_PX,
  clampIntervalSec,
  clampEdgeWindowSec,
  normalizeMeetingScreenshotSettings,
  isGoogleMeetTitle,
  titleHint,
  meetingAppOf,
  selectMeetingCaptureTarget,
  bgraToGray,
  downscaleGray,
  sampleGrid,
  frameSignalsFromGray,
  frameSignalsFromBgra,
  meanAbsDelta,
  screenshotFileName,
  nextSampleDelayMs,
};
