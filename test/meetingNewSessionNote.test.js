const test = require("node:test");
const assert = require("node:assert/strict");

let mod;
test.before(async () => {
  mod = await import("../src/helpers/meetingRecordingNote.ts");
});

const seg = JSON.stringify([{ text: "hello", source: "mic", timestamp: 3 }]);
const note = (over = {}) => ({
  id: 13,
  title: "weekly team meeting",
  folder_id: 4,
  space_id: 2,
  transcript: seg,
  calendar_event_id: "evt-1",
  participants: '[{"name":"A"}]',
  diarization_enabled: 1,
  expected_speaker_count: 3,
  ...over,
});

test("a note counts as recorded once it has transcript text", () => {
  assert.equal(mod.hasRecordedTranscript(seg), true);
  assert.equal(mod.hasRecordedTranscript("plain words"), true);
  for (const empty of [null, undefined, "", "  ", "[]", " [ ] "]) {
    assert.equal(mod.hasRecordedTranscript(empty), false, String(empty));
  }
});

test("a new recording on a note that already holds a call goes to a new note", async () => {
  const created = [];
  const fresh = { id: 99, title: "weekly team meeting", transcript: "" };
  const result = await mod.noteForNewRecordingSession({
    note: note(),
    inLiveSession: () => false,
    createNote: async (source) => {
      created.push(source.id);
      return fresh;
    },
  });
  assert.equal(result, fresh);
  assert.deepEqual(created, [13]);
});

test("the same session keeps appending to its own note", async () => {
  const original = note();
  const result = await mod.noteForNewRecordingSession({
    note: original,
    inLiveSession: (id) => id === 13,
    createNote: async () => assert.fail("must not create a note"),
  });
  assert.equal(result, original);
});

test("an empty or missing note is used as it is", async () => {
  const empty = note({ transcript: "" });
  const deps = { inLiveSession: () => false, createNote: async () => assert.fail("no") };
  assert.equal(await mod.noteForNewRecordingSession({ note: empty, ...deps }), empty);
  assert.equal(await mod.noteForNewRecordingSession({ note: null, ...deps }), null);
});

test("if the new note cannot be made, the recording still goes to the old note", async () => {
  const original = note();
  for (const createNote of [async () => null, async () => Promise.reject(new Error("db"))]) {
    const result = await mod.noteForNewRecordingSession({
      note: original,
      inLiveSession: () => false,
      createNote,
    });
    assert.equal(result, original);
  }
});

test("the new note carries the meeting link and speaker setup but not the transcript", () => {
  assert.deepEqual(mod.newSessionNoteFields(note()), {
    calendar_event_id: "evt-1",
    participants: '[{"name":"A"}]',
    diarization_enabled: 1,
    expected_speaker_count: 3,
  });
  assert.deepEqual(
    mod.newSessionNoteFields(
      note({
        calendar_event_id: "",
        participants: null,
        diarization_enabled: null,
        expected_speaker_count: null,
      })
    ),
    {}
  );
});
