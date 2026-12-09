// Gallery vs shared screen, from the window title and a cheap look at the
// pixels. No network. Hysteresis lives in the scheduler, which requires two
// agreeing samples before it changes cadence.

const {
  MEANINGFUL_DELTA,
  frameSignalsFromGray,
  meanAbsDelta,
  titleHint,
} = require("./meetingScreenshotPlan");

const BLOCK_COLS = 8;
const BLOCK_ROWS = 6;

function analyzeFrame(gray, width, height) {
  const edge = edgeDensity(gray, width, height);
  const cols = BLOCK_COLS;
  const rows = BLOCK_ROWS;
  const count = cols * rows;
  const means = new Float64Array(count);
  const flat = new Uint8Array(count);
  const busy = new Uint8Array(count);

  for (let row = 0; row < rows; row += 1) {
    const y0 = Math.floor((row * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / rows));
    for (let col = 0; col < cols; col += 1) {
      const x0 = Math.floor((col * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / cols));
      let sum = 0;
      let sumSq = 0;
      let n = 0;
      let edgeSum = 0;
      let edgeN = 0;
      for (let y = y0; y < y1; y += 1) {
        const rowIndex = y * width;
        for (let x = x0; x < x1; x += 1) {
          const v = gray[rowIndex + x];
          sum += v;
          sumSq += v * v;
          n += 1;
          if (x + 1 < x1) {
            edgeSum += Math.abs(v - gray[rowIndex + x + 1]);
            edgeN += 1;
          }
          if (y + 1 < y1) {
            edgeSum += Math.abs(v - gray[(y + 1) * width + x]);
            edgeN += 1;
          }
        }
      }
      const mean = n ? sum / n : 0;
      const variance = n ? Math.max(0, sumSq / n - mean * mean) : 0;
      const stddev = Math.sqrt(variance);
      const blockEdge = edgeN ? edgeSum / edgeN / 255 : 0;
      const index = row * cols + col;
      means[index] = mean;
      // Avatar tiles and the gaps between them are flat. Text is not.
      flat[index] = stddev < 22 && blockEdge < 0.08 ? 1 : 0;
      busy[index] = blockEdge >= 0.12 || stddev >= 36 ? 1 : 0;
    }
  }

  return {
    edge,
    flatFraction: popcount(flat) / count,
    largestBusyFraction: largestComponent(busy, cols, rows) / count,
    tileCount: countTiles(flat, means, cols, rows),
    distinctFlatLevels: distinctLevels(means, flat),
  };
}

function edgeDensity(gray, width, height) {
  if (!gray || width < 2 || height < 2) return 0;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < height; y += 1) {
    const rowIndex = y * width;
    for (let x = 0; x < width; x += 1) {
      const v = gray[rowIndex + x];
      if (x + 1 < width) {
        sum += Math.abs(v - gray[rowIndex + x + 1]);
        n += 1;
      }
      if (y + 1 < height) {
        sum += Math.abs(v - gray[(y + 1) * width + x]);
        n += 1;
      }
    }
  }
  return n ? sum / n / 255 : 0;
}

function popcount(flags) {
  let n = 0;
  for (let i = 0; i < flags.length; i += 1) if (flags[i]) n += 1;
  return n;
}

function largestComponent(busy, cols, rows) {
  const seen = new Uint8Array(busy.length);
  const stack = [];
  let largest = 0;
  for (let i = 0; i < busy.length; i += 1) {
    if (!busy[i] || seen[i]) continue;
    let size = 0;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const cur = stack.pop();
      size += 1;
      const r = Math.floor(cur / cols);
      const c = cur - r * cols;
      const neighbors = [];
      if (c > 0) neighbors.push(cur - 1);
      if (c + 1 < cols) neighbors.push(cur + 1);
      if (r > 0) neighbors.push(cur - cols);
      if (r + 1 < rows) neighbors.push(cur + cols);
      for (const next of neighbors) {
        if (busy[next] && !seen[next]) {
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    if (size > largest) largest = size;
  }
  return largest;
}

// A tile is a compact flat region (an avatar or initial), not the full-bleed
// background those tiles sit on.
function countTiles(flat, means, cols, rows) {
  const seen = new Uint8Array(flat.length);
  const stack = [];
  const total = cols * rows;
  let tiles = 0;
  for (let i = 0; i < flat.length; i += 1) {
    if (!flat[i] || seen[i]) continue;
    let size = 0;
    const startMean = means[i];
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const cur = stack.pop();
      size += 1;
      const r = Math.floor(cur / cols);
      const c = cur - r * cols;
      const neighbors = [];
      if (c > 0) neighbors.push(cur - 1);
      if (c + 1 < cols) neighbors.push(cur + 1);
      if (r > 0) neighbors.push(cur - cols);
      if (r + 1 < rows) neighbors.push(cur + cols);
      for (const next of neighbors) {
        if (flat[next] && !seen[next] && Math.abs(means[next] - startMean) <= 18) {
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    const fraction = size / total;
    if (fraction >= 0.02 && fraction <= 0.35) tiles += 1;
  }
  return tiles;
}

function distinctLevels(means, flat) {
  const levels = new Set();
  for (let i = 0; i < means.length; i += 1) {
    if (flat[i]) levels.add(Math.round(means[i] / 24));
  }
  return levels.size;
}

// Clear pictures decide on their own. The in-between band (a soft slide, a
// noisy webcam) follows the frame-to-frame change: a real jump toward a busy
// region is a share, a quiet frame stays a gallery.
function decideCaptureMode(stats, changeDelta) {
  const strongShare =
    stats.edge >= 0.16 ||
    (stats.edge >= 0.11 && stats.largestBusyFraction >= 0.45 && stats.tileCount < 3);
  if (strongShare) return "screenshare";
  if (stats.tileCount >= 4 && stats.edge < 0.1) return "gallery";
  if (stats.edge >= 0.09 && stats.largestBusyFraction >= 0.35 && changeDelta >= MEANINGFUL_DELTA) {
    return "screenshare";
  }
  return "gallery";
}

function classifyMeetingFrame({ title, gray, width, height, previousFine = null }) {
  const signals = frameSignalsFromGray(gray, width, height);
  const stats = analyzeFrame(signals.gray, signals.width, signals.height);
  const changeDelta = previousFine && signals.fine ? meanAbsDelta(previousFine, signals.fine) : 0;
  const imageMode = decideCaptureMode(stats, changeDelta);
  const hint = titleHint(title);
  let mode = imageMode;
  if (hint === "screenshare") mode = "screenshare";
  else if (hint === "gallery" && imageMode !== "screenshare") mode = "gallery";
  return { mode, stats, titleHint: hint, signals, changeDelta };
}

module.exports = {
  analyzeFrame,
  decideCaptureMode,
  classifyMeetingFrame,
};
