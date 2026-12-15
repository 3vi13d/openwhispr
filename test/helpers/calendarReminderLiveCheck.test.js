const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const CalendarReminderScheduler = require("../../src/helpers/calendarReminderScheduler.js");
const { LIVE_CHECK_TIMEOUT_MS } = CalendarReminderScheduler;
const debugLogger = require("../../src/helpers/debugLogger.js");

const managerPaths = [
  require.resolve("../../src/helpers/googleCalendarManager.js"),
  require.resolve("../../src/helpers/microsoftCalendarManager.js"),
];
const originalLoad = Module._load;

function loadManagers() {
  for (const modulePath of managerPaths) delete require.cache[modulePath];
  Module._load = function loadWithElectronMock(request, parent, isMain) {
    if (request === "electron") {
      return {
        net: {},
        app: { isReady: () => false, isPackaged: false, getPath: () => "/tmp" },
        BrowserWindow: { getAllWindows: () => [] },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return {
      GoogleCalendarManager: require(managerPaths[0]),
      MicrosoftCalendarManager: require(managerPaths[1]),
    };
  } finally {
    Module._load = originalLoad;
  }
}

const { GoogleCalendarManager, MicrosoftCalendarManager } = loadManagers();

// The failure tests replace debugLogger.warn. Keep them sequential so those
// stubs cannot overlap.
test.describe("live calendar reminder check", { concurrency: 1 }, () => {
  const ACCOUNT = "me@example.com";
  const CALENDAR_ID = "cal-1";
  const LEAD_MS = 60 * 1000;

  function flush() {
    return new Promise((resolve) => setImmediate(resolve));
  }

  function isSingleEventRead(path) {
    return /\/events\/[^/?]+/.test(path.split("?")[0]);
  }

  function createStore() {
    const events = [];
    return {
      activeAccountId: "acct-1",
      events,
      upsertCalendarEvents(rows, accountEmail) {
        for (const row of rows) {
          const next = {
            ...row,
            account_email: accountEmail || row.account_email || "",
            status: row.status || "confirmed",
            self_response_status: row.self_response_status || "unknown",
            attendees_count: row.attendees_count || 0,
            is_all_day: row.is_all_day ? 1 : 0,
          };
          const index = events.findIndex(
            (event) =>
              event.id === next.id &&
              event.provider === next.provider &&
              event.calendar_id === next.calendar_id &&
              event.account_email === next.account_email
          );
          if (index >= 0) events[index] = { ...events[index], ...next };
          else events.push(next);
        }
      },
      removeCalendarEvents(ids, provider, calendarId, accountEmail) {
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index];
          if (
            ids.includes(event.id) &&
            event.provider === provider &&
            event.calendar_id === calendarId &&
            event.account_email === accountEmail
          ) {
            events.splice(index, 1);
          }
        }
      },
      getUpcomingEvents(windowMinutes = 1440) {
        const now = Date.now();
        const horizon = now + windowMinutes * 60_000;
        return events
          .filter((event) => {
            if (event.is_all_day) return false;
            if (event.status === "cancelled") return false;
            if (event.self_response_status === "declined") return false;
            const start = Date.parse(event.start_time);
            const end = Date.parse(event.end_time);
            const upcoming = start > now && start <= horizon;
            const underway = start <= now && end > now;
            return upcoming || underway;
          })
          .sort((left, right) => Date.parse(left.start_time) - Date.parse(right.start_time));
      },
      getActiveEvents() {
        return this.getUpcomingEvents(0).filter(
          (event) => Date.parse(event.start_time) <= Date.now()
        );
      },
      getGoogleCalendars() {
        return [{ id: CALENDAR_ID, account_email: ACCOUNT, is_primary: 1 }];
      },
      getSelectedCalendars() {
        return this.getGoogleCalendars();
      },
      getSelectedMicrosoftCalendars() {
        return [{ id: CALENDAR_ID, account_email: ACCOUNT, is_primary: 1 }];
      },
      getGoogleAccounts: () => [{ email: ACCOUNT }],
      getMicrosoftAccounts: () => [{ email: ACCOUNT }],
      getMicrosoftOwnAddresses: () => [],
      getCalendarEventById: () => null,
      removeStaleCalendarEvents() {},
      updateCalendarSyncToken() {},
      updateMicrosoftCalendarSyncToken() {},
      syncCalendarContacts() {},
    };
  }

  function seed(store, provider, startOffsetMs, endOffsetMs = 30 * 60_000) {
    // Microsoft stores whole seconds. A sub-second local clock must not look like a move.
    const startMs = Math.floor((Date.now() + startOffsetMs) / 1000) * 1000;
    const endMs = Math.floor((Date.now() + endOffsetMs) / 1000) * 1000;
    const event = {
      id: "evt-1",
      provider,
      calendar_id: CALENDAR_ID,
      account_email: ACCOUNT,
      summary: "Weekly sync",
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      is_all_day: 0,
      status: "confirmed",
      self_response_status: "accepted",
      attendees_count: 2,
    };
    store.events.push(event);
    return event;
  }

  function graphDate(ms) {
    return `${new Date(ms).toISOString().slice(0, 19)}.0000000`;
  }

  function liveEvent(provider, startMs, { cancelled = false, response = "accepted" } = {}) {
    const endMs = startMs + 30 * 60_000;
    if (provider === "google") {
      return {
        id: "evt-1",
        status: cancelled ? "cancelled" : "confirmed",
        summary: "Weekly sync",
        start: { dateTime: new Date(startMs).toISOString() },
        end: { dateTime: new Date(endMs).toISOString() },
        attendees: [
          { email: ACCOUNT, self: true, responseStatus: response },
          { email: "guest@example.com", responseStatus: "accepted" },
        ],
      };
    }
    return {
      id: "evt-1",
      subject: "Weekly sync",
      isCancelled: cancelled,
      isAllDay: false,
      showAs: "busy",
      responseStatus: { response },
      start: { dateTime: graphDate(startMs) },
      end: { dateTime: graphDate(endMs) },
      attendees: [
        {
          emailAddress: { address: ACCOUNT, name: "Me" },
          status: { response },
        },
      ],
    };
  }

  function listedEvents(provider, count) {
    return Array.from({ length: count }, (_, index) => {
      const start = { dateTime: new Date(Date.now() + (index + 2) * 60 * 60_000).toISOString() };
      const end = {
        dateTime: new Date(Date.now() + (index + 2) * 60 * 60_000 + 30 * 60_000).toISOString(),
      };
      if (provider === "google") {
        return {
          id: `listed-${index}`,
          summary: `Listed ${index}`,
          status: "confirmed",
          start,
          end,
        };
      }
      return {
        id: `listed-${index}`,
        subject: `Listed ${index}`,
        isCancelled: false,
        isAllDay: false,
        showAs: "busy",
        start: { dateTime: graphDate(Date.parse(start.dateTime)) },
        end: { dateTime: graphDate(Date.parse(end.dateTime)) },
      };
    });
  }

  function harness(provider, t) {
    const store = createStore();
    const scheduler = new CalendarReminderScheduler(store);
    const Manager = provider === "google" ? GoogleCalendarManager : MicrosoftCalendarManager;
    const manager = new Manager(store, provider === "google" ? null : scheduler, scheduler);
    const prompts = [];
    const calls = [];
    scheduler.meetingDetectionEngine = {
      handleCalendarReminder: () => prompts.push(Date.now()),
    };
    t.after(() => scheduler.stop());
    return { store, scheduler, manager, prompts, calls };
  }

  function installApi(manager, calls, handler) {
    manager._apiGet = async (path, email, signal) => {
      calls.push(path);
      if (signal?.aborted) {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        throw error;
      }
      return handler(path, email, signal);
    };
  }

  for (const provider of ["google", "microsoft"]) {
    test(`${provider} still shows a reminder when the live event is unchanged`, async (t) => {
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      const event = seed(store, provider, -30_000);
      installApi(manager, calls, () => liveEvent(provider, Date.parse(event.start_time)));

      scheduler.scheduleNextMeeting();
      await flush();

      assert.equal(prompts.length, 1);
      assert.equal(calls.length, 1);
      assert.equal(isSingleEventRead(calls[0]), true);
      assert.equal(store.events[0].start_time, event.start_time);
    });

    test(`${provider} suppresses a cancelled event and drops it from upcoming reminders`, async (t) => {
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      const event = seed(store, provider, 30_000);
      installApi(manager, calls, () =>
        liveEvent(provider, Date.parse(event.start_time), { cancelled: true })
      );

      scheduler.scheduleNextMeeting();
      await flush();

      assert.equal(prompts.length, 0);
      assert.equal(calls.length, 1);
      assert.equal(store.getUpcomingEvents(60).length, 0);
      if (provider === "google") {
        assert.equal(store.events.length, 0);
      } else {
        assert.equal(store.events.length, 1);
        assert.equal(store.events[0].status, "cancelled");
      }
    });

    test(`${provider} suppresses a deleted event`, async (t) => {
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      seed(store, provider, 30_000);
      installApi(manager, calls, () => {
        const error = new Error("Not found");
        error.statusCode = 404;
        throw error;
      });

      scheduler.scheduleNextMeeting();
      await flush();

      assert.equal(prompts.length, 0);
      assert.equal(store.events.length, 0);
      assert.equal(calls.length, 1);
    });

    test(`${provider} suppresses an event the user declined`, async (t) => {
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      const event = seed(store, provider, 30_000);
      installApi(manager, calls, () =>
        liveEvent(provider, Date.parse(event.start_time), { response: "declined" })
      );

      scheduler.scheduleNextMeeting();
      await flush();

      assert.equal(prompts.length, 0);
      assert.equal(store.events.length, 1);
      assert.equal(store.events[0].self_response_status, "declined");
      assert.equal(store.getUpcomingEvents(60).length, 0);
    });

    test(`${provider} shows the reminder when the live read fails`, async (t) => {
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      const event = seed(store, provider, 30_000);
      const warnings = [];
      const originalWarn = debugLogger.warn;
      debugLogger.warn = (...args) => warnings.push(args);
      t.after(() => {
        debugLogger.warn = originalWarn;
      });
      installApi(manager, calls, () => {
        throw new Error("network down");
      });

      scheduler.scheduleNextMeeting();
      await flush();

      assert.equal(prompts.length, 1);
      assert.equal(store.events[0].start_time, event.start_time);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0][0], /Live calendar check failed/);
      assert.equal(warnings[0][1].error, "network down");
    });

    test(`${provider} shows the reminder when the live read times out`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      const warnings = [];
      const originalWarn = debugLogger.warn;
      debugLogger.warn = (...args) => warnings.push(args);
      t.after(() => {
        debugLogger.warn = originalWarn;
      });
      seed(store, provider, -30_000);
      manager._apiGet = (_path, _email, signal) =>
        new Promise((_resolve, reject) => {
          const abort = () => {
            const error = new Error("The operation was aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (signal?.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        });

      scheduler.scheduleNextMeeting();
      await flush();
      assert.equal(prompts.length, 0, "the popup waits for the live read");

      t.mock.timers.tick(LIVE_CHECK_TIMEOUT_MS - 1);
      await flush();
      assert.equal(prompts.length, 0);

      t.mock.timers.tick(1);
      await flush();
      assert.equal(prompts.length, 1);
      assert.equal(calls.length, 0);
      assert.match(warnings[0][1].error, /timed out/);
    });

    test(`${provider} skips a moved meeting at the old time and shows it once at the new time`, async (t) => {
      const now = Date.parse("2026-12-15T15:00:00.000Z");
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
      const { store, scheduler, manager, prompts, calls } = harness(provider, t);
      seed(store, provider, 30_000);
      const movedStart = now + 10 * 60_000;
      installApi(manager, calls, () => liveEvent(provider, movedStart));

      scheduler.scheduleNextMeeting();
      await flush();

      assert.deepEqual(prompts, [], "no popup at the stale start");
      assert.equal(calls.length, 1);
      assert.equal(isSingleEventRead(calls[0]), true);
      assert.equal(Date.parse(store.events[0].start_time), movedStart);

      t.mock.timers.tick(10 * 60_000 - LEAD_MS);
      await flush();

      assert.deepEqual(prompts, [now + 10 * 60_000 - LEAD_MS]);
      assert.equal(calls.length, 2, "the new time is checked once and then shown");
    });

    test(`${provider} sync lists the calendar once, and a due reminder adds one event read`, async (t) => {
      const { store, manager, prompts, calls } = harness(provider, t);
      const due = seed(store, provider, 20_000);
      const listed = listedEvents(provider, 20);
      installApi(manager, calls, (path) => {
        if (isSingleEventRead(path)) return liveEvent(provider, Date.parse(due.start_time));
        if (provider === "google") return { items: listed, nextSyncToken: "sync-token" };
        return { value: listed, "@odata.deltaLink": "https://example.test/delta" };
      });

      await manager.syncEvents();
      await flush();

      const singles = calls.filter(isSingleEventRead);
      assert.equal(
        calls.length - singles.length,
        1,
        "one list or delta read for the whole calendar"
      );
      assert.equal(singles.length, 1, "only the reminder's event is fetched on its own");
      assert.equal(prompts.length, 1);
    });
  }
});
