const test = require("node:test");
const assert = require("node:assert/strict");
const {
  pickRecordingCalendarEvent,
  isDefaultNoteTitle,
  fallbackMeetingTitle,
  clampTitleWords,
  resolveMeetingTitleRoute,
  STARTED_WITHIN_MS,
  STARTS_WITHIN_MS,
} = require("../../src/helpers/meetingAutoTitle.js");

const NOW = Date.parse("2026-12-10T18:00:00.000Z");

function event(id, startOffsetMs, endOffsetMs, extra = {}) {
  return {
    id,
    summary: extra.summary ?? id,
    start_time: new Date(NOW + startOffsetMs).toISOString(),
    end_time: new Date(NOW + endOffsetMs).toISOString(),
    is_all_day: 0,
    status: "confirmed",
    self_response_status: "accepted",
    attendees: extra.attendees,
    ...extra,
  };
}

test("an event underway is chosen over one that merely starts soon", () => {
  const underway = event("now", -2 * 60 * 1000, 30 * 60 * 1000, { summary: "Standup" });
  const soon = event("soon", 4 * 60 * 1000, 40 * 60 * 1000, { summary: "Later" });
  assert.equal(pickRecordingCalendarEvent([soon, underway], NOW).id, "now");
});

test("a meeting that started within 10 minutes still matches", () => {
  const recent = event("recent", -(STARTED_WITHIN_MS - 60 * 1000), -30 * 1000);
  assert.equal(pickRecordingCalendarEvent([recent], NOW).id, "recent");
});

test("a meeting that starts within 5 minutes matches", () => {
  const soon = event("soon", STARTS_WITHIN_MS - 30 * 1000, 30 * 60 * 1000);
  assert.equal(pickRecordingCalendarEvent([soon], NOW).id, "soon");
});

test("a long meeting that is still going matches, and the closer start wins", () => {
  const long = event("long", -90 * 60 * 1000, 30 * 60 * 1000, { summary: "All afternoon" });
  const just = event("just", -3 * 60 * 1000, 25 * 60 * 1000, { summary: "Standup" });
  assert.equal(pickRecordingCalendarEvent([long, just], NOW).summary, "Standup");
  assert.equal(pickRecordingCalendarEvent([long], NOW).id, "long");
});

test("an event outside the window, declined, or all day is ignored", () => {
  const tomorrow = event("tomorrow", 24 * 60 * 60 * 1000, 25 * 60 * 60 * 1000);
  const declined = event("declined", -5 * 60 * 1000, 20 * 60 * 1000, {
    self_response_status: "declined",
  });
  const allDay = event("all-day", -60 * 60 * 1000, 8 * 60 * 60 * 1000, { is_all_day: 1 });
  const tooEarly = event("early", 20 * 60 * 1000, 50 * 60 * 1000);
  assert.equal(pickRecordingCalendarEvent([tomorrow, declined, allDay, tooEarly], NOW), null);
});

test("a title the user typed is not a default, so it is not replaced", () => {
  assert.equal(isDefaultNoteTitle("Untitled Note"), true);
  assert.equal(isDefaultNoteTitle("  untitled note "), true);
  assert.equal(isDefaultNoteTitle("New note"), true);
  assert.equal(isDefaultNoteTitle(""), true);
  assert.equal(isDefaultNoteTitle("Sprint planning"), false);
  assert.equal(isDefaultNoteTitle("Meeting Thu 10 Dec 10:00 AM"), false);
});

test("the dated fallback has no dash and names the weekday, date, and time", () => {
  const title = fallbackMeetingTitle(new Date("2026-12-10T18:00:00.000Z"), "UTC");
  assert.equal(title, "Meeting Thu 10 Dec 6:00 PM");
  assert.equal(title.includes("\u2013") || title.includes("\u2014"), false);
  const pacific = fallbackMeetingTitle(new Date("2026-12-10T18:00:00.000Z"), "America/Los_Angeles");
  assert.equal(pacific, "Meeting Thu 10 Dec 10:00 AM");
});

test("a generated title is cut to eight words", () => {
  assert.equal(
    clampTitleWords("One two three four five six seven eight nine ten"),
    "One two three four five six seven eight"
  );
});

test("OpenWhispr Cloud is not used to title a note", () => {
  assert.equal(
    resolveMeetingTitleRoute({
      noteFormattingMode: "openwhispr",
      cleanupMode: "openwhispr",
    }),
    null
  );
  assert.deepEqual(
    resolveMeetingTitleRoute({
      noteFormattingMode: "openwhispr",
      cleanupMode: "local",
      cleanupModel: "local-model",
    }),
    { model: "local-model", config: { provider: "local" } }
  );
  assert.deepEqual(
    resolveMeetingTitleRoute({
      noteFormattingMode: "providers",
      noteFormattingProvider: "openai",
      noteFormattingModel: "gpt-4.1-mini",
    }),
    { model: "gpt-4.1-mini", config: { provider: "openai" } }
  );
});
