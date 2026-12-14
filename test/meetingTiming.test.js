const test = require("node:test");
const assert = require("node:assert/strict");

let meetingTiming, formatMeetingListMeta, formatMeetingSummaryMeta;
test.before(async () => {
  ({ meetingTiming, formatMeetingListMeta, formatMeetingSummaryMeta } =
    await import("../src/utils/meetingTiming.ts"));
});

const seg = (timestamp, extra = {}) => ({ text: "x", source: "mic", timestamp, ...extra });
const note = (over = {}) => ({
  note_type: "meeting",
  created_at: "2026-12-14 18:04:00",
  transcript: JSON.stringify([seg(5), seg(2810)]),
  audio_duration_seconds: null,
  ...over,
});

test("duration comes from the last transcript segment timestamp", () => {
  const t = meetingTiming(note());
  assert.equal(Math.round(t.durationSeconds), 2810);
  assert.equal(t.start.toISOString(), "2026-12-14T18:04:00.000Z");
});

test("audio_duration_seconds wins when present", () => {
  assert.equal(meetingTiming(note({ audio_duration_seconds: 600 })).durationSeconds, 600);
});

test("epoch millisecond timestamps are handled", () => {
  const base = Date.UTC(2026, 11, 14, 18, 4);
  const t = meetingTiming(note({ transcript: JSON.stringify([seg(base), seg(base + 1200_000)]) }));
  assert.equal(t.durationSeconds, 1200);
});

test("unknown duration is omitted gracefully", () => {
  for (const transcript of [null, "", "plain text", "[]", "[{bad", JSON.stringify([seg(0)])]) {
    const n = note({ transcript });
    assert.equal(meetingTiming(n).durationSeconds, null, String(transcript));
    assert.ok(!formatMeetingListMeta(n, "en-GB").includes("min"));
    assert.ok(!formatMeetingSummaryMeta(n, "en-GB").includes("min"));
  }
  assert.equal(meetingTiming(note({ created_at: "" })), null);
  assert.equal(formatMeetingListMeta(note({ created_at: "" }), "en-GB"), "");
});

test("formats list and summary lines", () => {
  const list = formatMeetingListMeta(note(), "en-GB");
  assert.match(list, /^\w{3} 14 Dec · 47 min$/);
  const summary = formatMeetingSummaryMeta(note(), "en-US");
  assert.match(summary, /^14 Dec 2026 · .+–.+ · 47 min$/);
});
