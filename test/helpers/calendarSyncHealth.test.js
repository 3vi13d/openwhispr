const test = require("node:test");
const assert = require("node:assert/strict");

const {
  STALE_AFTER_MS,
  calendarSyncHealth,
  calendarSyncOutcomes,
  isCalendarRefreshFailure,
} = require("../../src/helpers/calendarSyncHealth.js");

// Wed 16 Dec 2026, 12:30 PM Pacific. Outlook had a meeting then; the saved
// copy had last synced 9 Dec 2026, 6:05 PM Pacific.
const NOW = Date.parse("2026-12-16T20:30:00.000Z");
const LAST_SYNC = Date.parse("2026-12-10T02:05:00.000Z");

test("a connected calendar more than 24 hours behind its last success is stale", () => {
  assert.equal(STALE_AFTER_MS, 24 * 60 * 60 * 1000);
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: LAST_SYNC,
      now: NOW,
      refreshFailed: false,
    }),
    { stale: true, needsReconnect: false }
  );
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: NOW - STALE_AFTER_MS,
      now: NOW,
    }),
    { stale: false, needsReconnect: false }
  );
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: NOW - STALE_AFTER_MS - 1,
      now: NOW,
    }),
    { stale: true, needsReconnect: false }
  );
});

test("a recent sync is fresh, and a disconnected login is not warned", () => {
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: NOW - 23 * 60 * 60 * 1000,
      now: NOW,
    }),
    { stale: false, needsReconnect: false }
  );
  assert.deepEqual(
    calendarSyncHealth({
      connected: false,
      lastSuccessAt: LAST_SYNC,
      now: NOW,
      refreshFailed: true,
    }),
    { stale: false, needsReconnect: false }
  );
});

test("a login that cannot refresh needs a reconnect even when the last sync is recent", () => {
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: NOW - 60 * 60 * 1000,
      now: NOW,
      refreshFailed: true,
    }),
    { stale: true, needsReconnect: true }
  );
});

test("a calendar that has never synced uses when it was connected", () => {
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: null,
      connectedAt: NOW - 60 * 60 * 1000,
      now: NOW,
    }),
    { stale: false, needsReconnect: false }
  );
  assert.deepEqual(
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: null,
      connectedAt: LAST_SYNC,
      now: NOW,
    }),
    { stale: true, needsReconnect: false }
  );
});

test("refresh failures are the login, not a transient sync error", () => {
  assert.equal(isCalendarRefreshFailure(new Error("Token refresh failed: invalid_grant")), true);
  assert.equal(
    isCalendarRefreshFailure(new Error("MICROSOFT_CALENDAR_CLIENT_ID is not configured")),
    true
  );
  assert.equal(isCalendarRefreshFailure({ statusCode: 401, message: "Unauthorized" }), true);
  assert.equal(isCalendarRefreshFailure(new Error("invalid_client")), true);
  assert.equal(isCalendarRefreshFailure({ statusCode: 429, message: "slow down" }), false);
  assert.equal(isCalendarRefreshFailure(new Error("API error 503")), false);
  assert.equal(
    isCalendarRefreshFailure(new Error("Microsoft Calendar login changed during refresh")),
    false
  );
});

test("a sync pass records success, a refresh failure, or nothing for a transient error", () => {
  assert.deepEqual(
    calendarSyncOutcomes([
      { accountEmail: "ed@example.com", error: null },
      { accountEmail: "ed@example.com", error: null },
    ]),
    [{ accountEmail: "ed@example.com", success: true, refreshFailed: false }]
  );
  assert.deepEqual(
    calendarSyncOutcomes([
      {
        accountEmail: "ed@example.com",
        error: new Error("Token refresh failed: invalid_grant"),
      },
    ]),
    [{ accountEmail: "ed@example.com", success: false, refreshFailed: true }]
  );
  assert.deepEqual(
    calendarSyncOutcomes([{ accountEmail: "ed@example.com", error: new Error("API error 503") }]),
    []
  );
  assert.deepEqual(calendarSyncOutcomes([{ accountEmail: "ed@example.com", aborted: true }]), []);
});

test("the stale decision itself does no I/O", () => {
  const started = performance.now();
  for (let i = 0; i < 100_000; i++) {
    calendarSyncHealth({
      connected: true,
      lastSuccessAt: LAST_SYNC,
      now: NOW,
      refreshFailed: i % 2 === 0,
    });
  }
  const elapsedMs = performance.now() - started;
  // 100k pure decisions. The figure is reported; the bound only catches a
  // decision that started waiting on something.
  console.log(`calendarSyncHealth x100000 ${elapsedMs.toFixed(2)}ms`);
  assert.ok(elapsedMs < 1000, `decision took ${elapsedMs}ms`);
});
