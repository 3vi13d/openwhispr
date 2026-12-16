// A connected calendar is stale once its last successful sync is more than 24
// hours behind. A login that cannot be refreshed is stale immediately: the
// saved meetings stay, and the UI asks for a reconnect instead of treating
// the gap as an empty day.
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

function calendarSyncHealth({
  connected,
  lastSuccessAt = null,
  connectedAt = null,
  now,
  refreshFailed = false,
}) {
  if (!connected) return { stale: false, needsReconnect: false };
  const needsReconnect = refreshFailed === true;
  const anchor = Number.isFinite(lastSuccessAt) ? lastSuccessAt : connectedAt;
  const stale = needsReconnect || (Number.isFinite(anchor) && now - anchor > STALE_AFTER_MS);
  return { stale, needsReconnect };
}

// Refresh failures are the login itself (expired grant, missing client id,
// or a 401). A 429, a 5xx, or a login that changed under a racing refresh
// stays a retry, not a reconnect.
function isCalendarRefreshFailure(error) {
  if (!error) return false;
  if (error.statusCode === 401) return true;
  const message = String(error.message || "");
  if (/token refresh failed/i.test(message)) return true;
  if (/client_id is not configured/i.test(message)) return true;
  if (/invalid_grant/i.test(message)) return true;
  if (/invalid_client/i.test(message)) return true;
  return false;
}

// One outcome per account from a sync pass. An aborted calendar is not a
// result. A transient error leaves the previous success time alone. A refresh
// failure is recorded without clearing that time.
function calendarSyncOutcomes(attempts) {
  const byAccount = new Map();
  for (const attempt of attempts) {
    const email = attempt.accountEmail || "";
    let row = byAccount.get(email);
    if (!row) {
      row = { accountEmail: email, sawFinished: false, failed: false, refreshFailed: false };
      byAccount.set(email, row);
    }
    if (attempt.aborted) continue;
    row.sawFinished = true;
    if (attempt.error) {
      row.failed = true;
      if (isCalendarRefreshFailure(attempt.error)) row.refreshFailed = true;
    }
  }

  const outcomes = [];
  for (const row of byAccount.values()) {
    if (!row.sawFinished) continue;
    if (row.refreshFailed) {
      outcomes.push({ accountEmail: row.accountEmail, success: false, refreshFailed: true });
    } else if (!row.failed) {
      outcomes.push({ accountEmail: row.accountEmail, success: true, refreshFailed: false });
    }
  }
  return outcomes;
}

function noteCalendarSyncAttempts(database, provider, attempts, now = Date.now()) {
  if (typeof database?.recordCalendarSyncOutcomes !== "function") return;
  const outcomes = calendarSyncOutcomes(attempts);
  if (outcomes.length === 0) return;
  try {
    database.recordCalendarSyncOutcomes(provider, outcomes, now);
  } catch {
    // The database method already logged it. Events from this pass stay;
    // a missed health stamp must not fail the sync or drop the login.
  }
}

module.exports = {
  STALE_AFTER_MS,
  calendarSyncHealth,
  calendarSyncOutcomes,
  isCalendarRefreshFailure,
  noteCalendarSyncAttempts,
};
