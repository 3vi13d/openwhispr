const test = require("node:test");
const assert = require("node:assert/strict");
const {
  classifyMeetingFrame,
  decideCaptureMode,
} = require("../../src/helpers/meetingScreenshotClassify");

// A Teams-style gallery: dark gaps and flat colored avatar tiles on the same
// 8×6 block grid the classifier uses, each with a one-pixel initial.
function makeTeamsAvatarGrid(width = 96, height = 54) {
  const gray = new Uint8Array(width * height);
  gray.fill(18);
  const cols = 8;
  const rows = 6;
  const colors = [70, 110, 150, 190, 95, 135, 175, 215, 55];
  const spots = [
    [1, 1],
    [3, 1],
    [5, 1],
    [1, 3],
    [3, 3],
    [5, 3],
    [1, 5],
    [3, 5],
    [6, 5],
  ];
  spots.forEach(([col, row], index) => {
    const x0 = Math.floor((col * width) / cols);
    const x1 = Math.floor(((col + 1) * width) / cols);
    const y0 = Math.floor((row * height) / rows);
    const y1 = Math.floor(((row + 1) * height) / rows);
    const color = colors[index];
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) gray[y * width + x] = color;
    }
    const mx = x0 + Math.floor((x1 - x0) / 2);
    const my = y0 + Math.floor((y1 - y0) / 2);
    gray[my * width + mx] = 245;
  });
  return { gray, width, height };
}

// A dark terminal share: bright glyphs on a black field, one large content area.
function makeTerminalScreenshare(width = 96, height = 54) {
  const gray = new Uint8Array(width * height);
  gray.fill(10);
  for (let y = 2; y < height - 2; y += 1) {
    if (y % 3 === 0) continue;
    for (let x = 2; x < Math.floor(width * 0.92); x += 1) {
      gray[y * width + x] = (x * 13 + y * 7) % 5 === 0 ? 16 : 206;
    }
  }
  return { gray, width, height };
}

test("a Teams-style avatar grid classifies as gallery", () => {
  const frame = makeTeamsAvatarGrid();
  const result = classifyMeetingFrame({ title: "Weekly sync | Microsoft Teams", ...frame });
  assert.equal(result.mode, "gallery", JSON.stringify(result.stats));
  assert.ok(result.stats.tileCount >= 4, JSON.stringify(result.stats));
  assert.ok(result.stats.edge < 0.1, JSON.stringify(result.stats));
});

test("a dark terminal-style screenshare classifies as screenshare", () => {
  const frame = makeTerminalScreenshare();
  const result = classifyMeetingFrame({ title: "Zoom Meeting", ...frame });
  assert.equal(result.mode, "screenshare", JSON.stringify(result.stats));
  assert.ok(result.stats.largestBusyFraction >= 0.45, JSON.stringify(result.stats));
  assert.ok(result.stats.edge >= 0.16, JSON.stringify(result.stats));
});

test("a share title wins over a gallery picture", () => {
  const frame = makeTeamsAvatarGrid();
  const result = classifyMeetingFrame({ title: "You are sharing your screen", ...frame });
  assert.equal(result.mode, "screenshare");
  assert.equal(result.titleHint, "screenshare");
});

test("a gallery-view title keeps a quiet frame as gallery", () => {
  const frame = makeTeamsAvatarGrid();
  const result = classifyMeetingFrame({ title: "Gallery view - Zoom", ...frame });
  assert.equal(result.mode, "gallery");
});

test("an in-between frame follows a meaningful change and stays gallery when it is quiet", () => {
  const ambiguous = {
    edge: 0.1,
    largestBusyFraction: 0.5,
    tileCount: 1,
    flatFraction: 0.4,
    distinctFlatLevels: 2,
  };
  assert.equal(decideCaptureMode(ambiguous, 40), "screenshare");
  assert.equal(decideCaptureMode(ambiguous, 1), "gallery");
  assert.equal(
    decideCaptureMode({ ...ambiguous, tileCount: 6, edge: 0.04 }, 40),
    "gallery",
    "a clear avatar grid does not flip just because someone joined"
  );
});
