const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../../src/helpers/autoSummaryPolicy.js");

const segs = (text) => JSON.stringify([{ text, source: "mic" }]);
const words = (n) => Array.from({ length: n }, (_, i) => "word" + i).join(" ");
const NOW = Date.parse("2026-12-14T18:00:00Z");

test("a recording asks for a summary only above the word threshold and with the setting on", () => {
  assert.equal(P.AUTO_SUMMARY_MIN_WORDS, 40);
  assert.equal(P.shouldRequestAutoSummary({ enabled: true, words: 39 }), false);
  assert.equal(P.shouldRequestAutoSummary({ enabled: true, words: 40 }), true);
  assert.equal(P.shouldRequestAutoSummary({ enabled: false, words: 500 }), false);
  assert.equal(P.shouldRequestAutoSummary({ words: 500 }), true);
});

test("a test with a few words is too short, a real call is not", () => {
  assert.equal(
    P.meetsSummaryThreshold({ transcript: segs("Test, test, test."), content: "" }),
    false
  );
  assert.equal(P.meetsSummaryThreshold({ transcript: segs(words(60)), content: "" }), true);
  assert.equal(P.meetsSummaryThreshold({ transcript: "", content: "" }), false);
  assert.equal(P.meetsSummaryThreshold({ transcript: words(45), content: "" }), true);
});

test("the card state follows summary, running work and stored requests", () => {
  const pending = { state: "pending", at: NOW };
  assert.equal(P.summaryCardState({ summary: true, processing: true, request: pending }), "ready");
  assert.equal(P.summaryCardState({ summary: false, processing: true }), "generating");
  assert.equal(P.summaryCardState({ summary: false, request: pending }), "generating");
  assert.equal(
    P.summaryCardState({ summary: false, request: { state: "failed", at: NOW } }),
    "failed"
  );
  assert.equal(P.summaryCardState({ summary: false }), "none");
});

test("requests move pending to failed, clear on success, and never duplicate", () => {
  let r = P.addRequest({}, 7, NOW);
  r = P.addRequest(r, 7, NOW + 5);
  assert.deepEqual(Object.keys(r), ["7"]);
  r = P.failRequest(r, 7, NOW + 10);
  assert.equal(r[7].state, "failed");
  r = P.clearRequest(r, 7);
  assert.deepEqual(r, {});
  assert.equal(P.clearRequest(r, 9), r);
});

test("a request left mid-generation resumes after a restart, and a stale one turns into a retry", () => {
  const stored = {
    1: { state: "pending", at: NOW - 60 * 1000 },
    2: { state: "pending", at: NOW - P.PENDING_MAX_AGE_MS - 1 },
    3: { state: "failed", at: NOW - 1000 },
    4: { state: "bogus" },
  };
  const settled = P.settleRequests(stored, NOW);
  assert.deepEqual(P.pendingNoteIds(settled), [1]);
  assert.equal(settled[2].state, "failed");
  assert.equal(settled[3].state, "failed");
  assert.equal(4 in settled, false);
});

test("work waits for recording and speaker labels, and goes oldest first", () => {
  assert.equal(P.canRunNow({ recordingNoteId: 5, noteId: 5 }), false);
  assert.equal(P.canRunNow({ recordingNoteId: null, isStopping: true, noteId: 5 }), false);
  assert.equal(P.canRunNow({ recordingNoteId: null, diarizing: { 5: true }, noteId: 5 }), false);
  assert.equal(P.canRunNow({ recordingNoteId: 9, diarizing: {}, noteId: 5 }), true);
  const r = { 2: { state: "pending", at: 20 }, 1: { state: "pending", at: 10 } };
  assert.deepEqual(P.pendingNoteIds(r), [1, 2]);
});

test("a backfill picks recent own meetings without a summary, newest first, capped", () => {
  const note = (id, extra = {}) => ({
    id,
    note_type: "meeting",
    transcript: segs(words(50)),
    content: "",
    enhanced_content: null,
    updated_at: "2026-12-13 20:00:00",
    ...extra,
  });
  const notes = [
    note(1),
    note(2, { enhanced_content: "# Summary" }),
    note(3, { transcript: segs("Test, test") }),
    note(4, { updated_at: "2026-11-01 20:00:00" }),
    note(5, { note_type: "personal" }),
    note(6, { deleted_at: "2026-12-13 21:00:00" }),
    note(7, { updated_at: "2026-12-14 09:00:00" }),
    note(8),
  ];
  const picks = P.backfillCandidates(notes, {
    now: NOW,
    requests: { 8: { state: "pending", at: NOW } },
    isOwn: (n) => n.id !== 1,
  });
  assert.deepEqual(
    picks.map((n) => n.id),
    [7]
  );
  const many = Array.from({ length: 30 }, (_, i) => note(100 + i));
  assert.equal(P.backfillCandidates(many, { now: NOW }).length, P.BACKFILL_MAX_NOTES);
});
