const test = require("node:test");
const assert = require("node:assert/strict");

const { hasMeetingSummary, meetingNotePreview } = require("../../src/utils/meetingNotePreview.ts");

const TRANSCRIPT = JSON.stringify([
  { text: "Hey, Jeremy", source: "system", timestamp: 12.4, speaker: "A" },
  { text: "The certificate does not match.", source: "mic", timestamp: 18 },
]);

test("a Purpose line is the preview, without markdown", () => {
  const preview = meetingNotePreview({
    title: "Onboarding",
    enhanced_content:
      "## Purpose\n\nAddress the **failure** of an onboarding request due to a certificate mismatch.\n\n## Decisions\n- Retry the request.",
    transcript: TRANSCRIPT,
  });
  assert.equal(
    preview,
    "Address the failure of an onboarding request due to a certificate mismatch."
  );
  assert.equal(preview.includes("{"), false);
  assert.equal(preview.includes("#"), false);
  assert.equal(preview.includes("*"), false);
});

test("Purpose: on one line wins over later sections", () => {
  const preview = meetingNotePreview({
    enhanced_content:
      "Purpose: Address the failure of an onboarding request.\n\n## Summary\nSomething else.",
    transcript: TRANSCRIPT,
  });
  assert.equal(preview, "Address the failure of an onboarding request.");
});

test("without a Purpose line, the first summary sentence is used", () => {
  const preview = meetingNotePreview({
    enhanced_content:
      "## Summary\n\nThe rollout slipped because the certificate mismatched. Next we rotate it.",
    transcript: TRANSCRIPT,
  });
  assert.equal(preview, "The rollout slipped because the certificate mismatched.");
});

test("with no summary, the transcript JSON becomes plain speech", () => {
  const preview = meetingNotePreview({
    title: "Standup",
    enhanced_content: "   ",
    transcript: TRANSCRIPT,
  });
  assert.equal(preview, "Hey, Jeremy The certificate does not match.");
  assert.equal(preview.includes("timestamp"), false);
  assert.equal(preview.includes("["), false);
});

test("a transcript that is not JSON is shown as plain text, and broken JSON is omitted", () => {
  assert.equal(meetingNotePreview({ transcript: "Shipped it." }), "Shipped it.");
  assert.equal(meetingNotePreview({ transcript: '[{"text":' }), "");
  assert.equal(hasMeetingSummary({ enhanced_content: "  " }), false);
  assert.equal(hasMeetingSummary({ enhanced_content: "## Purpose\nHi" }), true);
});

test("a long purpose is cut on a word with an ellipsis", () => {
  const preview = meetingNotePreview({
    enhanced_content: `Purpose: ${"word ".repeat(80)}`,
  });
  assert.ok(preview.endsWith("…"));
  assert.ok(preview.length < 240);
  assert.equal(preview.includes("  "), false);
});
