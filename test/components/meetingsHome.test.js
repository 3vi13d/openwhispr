const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { installInteractiveDom, findElement } = require("../lib/interactiveDom");

const IDLE_RECORDING = {
  isRecording: false,
  recordingNoteId: null,
  recordingNoteTitle: null,
  recordingFolderId: null,
  recordingStartedAt: null,
};

function note(id, title, updatedAt, extra = {}) {
  return {
    id,
    title,
    content: "",
    transcript: extra.transcript ?? "",
    enhanced_content: extra.enhanced_content ?? null,
    note_type: "meeting",
    updated_at: updatedAt,
    created_at: updatedAt,
    folder_id: extra.folder_id ?? null,
    space_id: extra.space_id ?? 1,
    deleted_at: null,
  };
}

async function mount(t) {
  let root;
  const opened = [];
  globalThis.__meetingRecording = { ...IDLE_RECORDING };
  globalThis.__starts = 0;
  globalThis.__stopped = 0;
  globalThis.__toasts = [];
  globalThis.__recordingAllowed = true;
  globalThis.__notes = [];
  let releaseNotes = null;
  globalThis.__holdNotes = false;
  t.after(async () => {
    if (root) await React.act(async () => root.unmount());
    delete globalThis.__meetingRecording;
    delete globalThis.__starts;
    delete globalThis.__stopped;
    delete globalThis.__toasts;
    delete globalThis.__recordingAllowed;
    delete globalThis.__notes;
    delete globalThis.__holdNotes;
    delete globalThis.__startResult;
  });
  installBrowserGlobals(t, {
    window: {
      electronAPI: {
        getNotes: () => {
          if (globalThis.__holdNotes) {
            return new Promise((resolve) => {
              releaseNotes = () => resolve(globalThis.__notes);
            });
          }
          return Promise.resolve(globalThis.__notes);
        },
        startManualMeeting: () => {
          globalThis.__starts += 1;
          const pending = globalThis.__startResult;
          return pending instanceof Promise ? pending : Promise.resolve(pending);
        },
        onNoteAdded: () => () => {},
        onNoteUpdated: () => () => {},
        onNoteDeleted: () => () => {},
        onNoteSynced: () => () => {},
        onDatabaseAccountScopeChanged: () => () => {},
      },
    },
  });
  const container = installInteractiveDom(t);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-meetings-home-test-",
    noExternal: ["react-i18next"],
    mockModules: {
      "react-i18next": `
        const t = (key, values) => (values ? key + ":" + JSON.stringify(values) : key);
        export function useTranslation() { return { t, i18n: { language: "en" } }; }
        export const initReactI18next = { type: "3rdParty", init() {} };
      `,
      "/hooks/useUpcomingEvents": `
        export const useUpcomingEvents = () => ({ events: [], isLoading: false, isConnected: false });
      `,
      "/UpcomingMeetings": `export default function UpcomingMeetings() { return null; }`,
      "/ui/useToast": `
        export const useToast = () => ({
          toast: (item) => { globalThis.__toasts.push(item); },
          dismiss() {},
        });
      `,
      "/hooks/usePolicy": `
        export function useTranscriptionContextAllowed() {
          return globalThis.__recordingAllowed !== false;
        }
        export function usePolicySnapshot() {
          return { status: "unmanaged", policy: null, appVersion: null };
        }
        export function useTranscriptionChoiceRefusal() { return null; }
      `,
      "/stores/meetingRecordingStore": `
        export function useMeetingRecordingStore(selector) {
          return selector(globalThis.__meetingRecording);
        }
        export async function stopRecording() {
          globalThis.__stopped += 1;
        }
      `,
    },
  });
  const { default: MeetingsHome } = await vite.ssrLoadModule("/components/MeetingsHome.tsx");
  root = createRoot(container);
  const render = () =>
    React.act(async () =>
      root.render(
        React.createElement(MeetingsHome, {
          userName: "Ed Cortis",
          onOpenNote: (...args) => opened.push(args),
          onOpenIntegrations: () => {},
        })
      )
    );
  const button = (label) =>
    findElement(
      container,
      (element) => element.tagName === "BUTTON" && element.textContent.includes(label)
    );
  const click = (element) =>
    React.act(async () =>
      element.dispatchEvent({ type: "click", bubbles: true, button: 0, preventDefault() {} })
    );
  return { render, button, click, opened, container, release: () => releaseNotes };
}

test("home greets from meeting notes and lists them newest first", async (t) => {
  const { render, button, click, opened, container, release } = await mount(t);
  globalThis.__holdNotes = true;
  globalThis.__notes = [];

  await render();
  const greeting = () =>
    findElement(
      container,
      (element) =>
        element.tagName === "H2" && element.textContent.startsWith("controlPanel.history.welcome")
    );
  assert.match(greeting().parentNode.getAttribute("class"), /\binvisible\b/);

  globalThis.__holdNotes = false;
  globalThis.__notes = [
    note(1, "Older sync", "2026-09-30T09:00:00.000Z", {
      transcript: "First pass.",
    }),
    note(2, "Newer sync", "2026-09-30T15:00:00.000Z", {
      transcript: "Shipped it.",
      folder_id: 4,
      space_id: 8,
    }),
  ];
  await React.act(async () => {
    release()?.();
  });

  assert.doesNotMatch(greeting().parentNode.getAttribute("class") ?? "", /\binvisible\b/);
  assert.match(greeting().textContent, /^controlPanel\.history\.welcomeBackNamed:/);
  const name = findElement(greeting(), (element) => element.tagName === "BDI");
  assert.equal(name.textContent, "Ed");
  assert.equal(name.getAttribute("dir"), "auto");

  const text = container.textContent;
  assert.ok(text.indexOf("Newer sync") < text.indexOf("Older sync"));
  assert.ok(text.includes("Shipped it."));

  await click(button("Newer sync"));
  assert.deepEqual(opened, [[2, 4, 8, "transcript"]]);
});

test("recent meetings show a purpose line, not transcript JSON, and open that tab", async (t) => {
  const { render, button, click, opened, container } = await mount(t);
  globalThis.__notes = [
    note(3, "Onboarding", "2026-10-01T12:00:00.000Z", {
      transcript: '[{"text":"Hey, Jeremy","source":"system","timestamp":12.4,"speaker":"A"}]',
      enhanced_content:
        "## Purpose\n\nAddress the **failure** of an onboarding request due to a certificate mismatch.",
      folder_id: 2,
      space_id: 5,
    }),
    note(4, "No summary", "2026-10-01T11:00:00.000Z", {
      transcript: '[{"text":"Hey, Jeremy","source":"system"}]',
    }),
  ];

  await render();
  const text = container.textContent;
  assert.ok(text.includes("Address the failure of an onboarding request"));
  assert.equal(text.includes("timestamp"), false);
  assert.equal(text.includes("**"), false);
  assert.ok(text.includes("Hey, Jeremy"));
  assert.ok(button("notes.editor.aiSummary"));

  await click(button("Onboarding"));
  assert.deepEqual(opened[0], [3, 2, 5, "enhanced"]);

  await click(button("notes.editor.transcript"));
  assert.deepEqual(opened[1], [3, 2, 5, "transcript"]);

  await click(button("notes.editor.aiSummary"));
  assert.deepEqual(opened[2], [3, 2, 5, "enhanced"]);

  const summaryButtons = [];
  const visit = (node) => {
    if (
      node.nodeType === 1 &&
      node.tagName === "BUTTON" &&
      node.textContent.includes("notes.editor.aiSummary")
    ) {
      summaryButtons.push(node);
    }
    for (const child of node.childNodes) visit(child);
  };
  visit(container);
  assert.equal(summaryButtons.length, 1);
});

test("start recording uses the manual meeting path once", async (t) => {
  const { render, button, click } = await mount(t);
  let resolveStart;
  globalThis.__startResult = new Promise((resolve) => {
    resolveStart = resolve;
  });

  await render();
  const start = button("notes.editor.startRecording");
  await click(start);
  await click(start);
  assert.equal(globalThis.__starts, 1);

  await React.act(async () => {
    resolveStart(undefined);
  });
  assert.equal(globalThis.__toasts.length, 0);
});

test("a refused start explains why and can be tried again", async (t) => {
  const { render, button, click } = await mount(t);
  globalThis.__startResult = {
    success: false,
    code: "POLICY_MEETING_RECORDING_DISABLED",
    error: "disabled",
  };

  await render();
  await click(button("notes.editor.startRecording"));
  assert.equal(globalThis.__starts, 1);
  assert.equal(globalThis.__toasts[0].title, "notes.meeting.recordingDisabledByOrg");

  await click(button("notes.editor.startRecording"));
  assert.equal(globalThis.__starts, 2);
});

test("a live recording shows stop instead of starting another", async (t) => {
  const { render, button, click, opened } = await mount(t);
  globalThis.__meetingRecording = {
    isRecording: true,
    recordingNoteId: 7,
    recordingNoteTitle: "Standup",
    recordingFolderId: 3,
    recordingStartedAt: Date.now() - 65_000,
  };

  await render();
  assert.equal(button("notes.editor.startRecording"), null);
  assert.ok(button("notes.editor.stop"));
  assert.ok(button("homeMeetings.recording"));

  await click(button("homeMeetings.recording"));
  assert.deepEqual(opened, [[7, 3]]);
  assert.equal(globalThis.__starts, 0);

  await click(button("notes.editor.stop"));
  assert.equal(globalThis.__stopped, 1);
  assert.equal(globalThis.__starts, 0);
});

test("the time column shows when a meeting started, and the list follows start time", async (t) => {
  const { render, container } = await mount(t);
  const clock = (iso) =>
    new Date(iso).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" });
  const early = { created: "2026-09-30T10:00:00.000Z", updated: "2026-09-30T19:33:00.000Z" };
  const late = { created: "2026-09-30T17:00:00.000Z", updated: "2026-09-30T17:45:00.000Z" };
  globalThis.__notes = [
    {
      ...note(7, "Early call", early.updated, { transcript: "a" }),
      created_at: early.created,
    },
    {
      ...note(8, "Late call", late.updated, { transcript: "b" }),
      created_at: late.created,
    },
  ];

  await render();
  const text = container.textContent;
  // The summary landing at 19:33 must not move the early call or relabel it.
  assert.ok(text.indexOf("Late call") < text.indexOf("Early call"));
  assert.ok(text.includes(clock(early.created)), "shows the early call's start time");
  assert.ok(text.includes(clock(late.created)), "shows the late call's start time");
  assert.equal(text.includes(clock(early.updated)), false, "does not show the update time");
});
