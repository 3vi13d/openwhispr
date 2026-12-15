const debugLogger = require("./debugLogger");
const { getMeetingJoinUrl } = require("./meetingJoinUrl");

const MEETING_REMINDER_LEAD_MS = 60 * 1000;
// One live read of the event that is about to be announced. Long enough for a
// token refresh plus the provider, short enough that a hung request still
// shows the reminder from the local copy.
const LIVE_CHECK_TIMEOUT_MS = 3000;

function notificationKey(event) {
  return `${event.provider || "google"}:${event.id}`;
}

// A solo event with no invitees and no meeting link is a time block (focus
// time, a personal reminder), not a meeting — every provider syncs those.
function isReminderEligible(event) {
  return event.attendees_count > 0 || getMeetingJoinUrl(event);
}

// Provider-agnostic meeting reminder scheduling. Reads the shared
// calendar_events table (deduped across providers). When a reminder is due,
// the event's provider confirms that one event so a sync that has not run
// yet cannot announce a meeting that was moved, cancelled, or declined.
class CalendarReminderScheduler {
  constructor(databaseManager) {
    this.databaseManager = databaseManager;
    this.nextMeetingTimer = null;
    this.meetingEndTimer = null;
    this.activeMeeting = null;
    this.notifiedMeetings = new Map();
    this._liveChecks = new Map();
    // Delivery key -> token for the confirmation currently in flight.
    this._confirming = new Map();
  }

  // Managers register the single-event read. Sync never calls it.
  registerLiveCheck(provider, check) {
    this._liveChecks.set(provider, check);
  }

  // A shared invitation has the same public ID for both accounts. Deliver
  // it once to each, even if they switch back and forth before it starts.
  _deliveryPrefix(provider) {
    const owner = provider === "apple" ? null : (this.databaseManager.activeAccountId ?? null);
    return `${provider}:${JSON.stringify(owner)}:`;
  }

  _deliveryKey(event) {
    return this._deliveryPrefix(event.provider || "google") + event.id;
  }

  _currentEvent(event) {
    // Upcoming includes meetings already underway. Always use the current
    // account's copy, including changes to the title, join link and RSVP.
    return this.databaseManager
      .getUpcomingEvents(1)
      .find((current) => notificationKey(current) === notificationKey(event));
  }

  refreshReminder(event, delivery) {
    if (this.notifiedMeetings.get(this._deliveryKey(event)) !== delivery) return null;
    const current = this._currentEvent(event);
    return current && isReminderEligible(current) ? current : null;
  }

  // A reset can re-arm the same key before an older policy lookup returns.
  // Only the original delivery can release its reservation.
  cancelReminder(delivery) {
    if (this.notifiedMeetings.get(delivery.key) === delivery) {
      this.notifiedMeetings.delete(delivery.key);
    }
  }

  scheduleNextMeeting() {
    if (this.activeMeeting) {
      this.reconcileProvider(this.activeMeeting.provider);
    }
    if (!this.activeMeeting) {
      // A delivered meeting that became eligible again (re-accepted before or
      // during the meeting) is active again, without a second reminder.
      const delivered = this.databaseManager
        .getUpcomingEvents(1)
        .find((event) => this.notifiedMeetings.has(this._deliveryKey(event)));
      if (delivered) {
        this.activeMeeting = delivered;
        this._scheduleMeetingEnd(delivered);
      }
    }

    if (this.nextMeetingTimer) {
      clearTimeout(this.nextMeetingTimer);
      this.nextMeetingTimer = null;
    }

    const upcoming = this.databaseManager.getUpcomingEvents(1440);
    const next = upcoming.find(
      (event) => isReminderEligible(event) && !this.notifiedMeetings.has(this._deliveryKey(event))
    );
    if (!next) return;

    const delay = new Date(next.start_time).getTime() - MEETING_REMINDER_LEAD_MS - Date.now();
    if (delay <= 0) {
      this.onMeetingStart(next);
      return;
    }

    this.nextMeetingTimer = setTimeout(() => {
      this.onMeetingStart(next);
    }, delay);
  }

  onMeetingStart(scheduled) {
    const event = this._currentEvent(scheduled);
    if (
      !event ||
      !isReminderEligible(event) ||
      this.notifiedMeetings.has(this._deliveryKey(event))
    ) {
      this.scheduleNextMeeting();
      return;
    }

    const check = this._liveChecks.get(event.provider || "google");
    if (!check) {
      this._deliverReminder(event);
      return;
    }

    const key = this._deliveryKey(event);
    // The in-flight confirmation schedules whatever is still due when it ends.
    if (this._confirming.get(key)) return;

    const token = {};
    this._confirming.set(key, token);
    void this._deliverAfterLiveCheck(event, check, token);
  }

  async _deliverAfterLiveCheck(event, check, token) {
    const key = this._deliveryKey(event);
    let outcome = null;
    try {
      outcome = await this._runLiveCheck(check, event);
    } catch (error) {
      if (this._confirming.get(key) !== token) return;
      debugLogger.warn(
        "Live calendar check failed; showing reminder from local copy",
        { provider: event.provider, error: error.message },
        "calendar"
      );
    }

    if (this._confirming.get(key) !== token) return;
    this._confirming.delete(key);

    if (outcome?.suppress) {
      debugLogger.info(
        "Calendar reminder suppressed after live check",
        { provider: event.provider, reason: outcome.reason },
        "calendar"
      );
      // A moved event stays eligible at its new time. A cancelled, declined,
      // or deleted one should already be gone from the upcoming list; if the
      // local copy still shows it as due, remember it so we do not ask again.
      if (outcome.reason !== "moved" && this._currentEvent(event)) {
        this.notifiedMeetings.set(key, { key, suppressed: outcome.reason });
      }
      this.scheduleNextMeeting();
      return;
    }

    const current = this._currentEvent(event);
    if (
      !current ||
      !isReminderEligible(current) ||
      this.notifiedMeetings.has(this._deliveryKey(current))
    ) {
      this.scheduleNextMeeting();
      return;
    }
    this._deliverReminder(current);
  }

  _runLiveCheck(check, event) {
    const controller = new AbortController();
    let timer;
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const error = new Error("Live calendar check timed out");
        error.code = "LIVE_CHECK_TIMEOUT";
        reject(error);
      }, LIVE_CHECK_TIMEOUT_MS);
      Promise.resolve()
        .then(() => check(event, controller.signal))
        .then(resolve, (error) => {
          if (controller.signal.aborted) {
            const timeout = new Error("Live calendar check timed out");
            timeout.code = "LIVE_CHECK_TIMEOUT";
            reject(timeout);
            return;
          }
          reject(error);
        });
    }).finally(() => clearTimeout(timer));
  }

  _deliverReminder(event) {
    this.activeMeeting = event;
    const delivery = { key: this._deliveryKey(event) };
    this.notifiedMeetings.set(delivery.key, delivery);

    debugLogger.info("Calendar meeting reminder due", { summary: event.summary }, "calendar");
    this.meetingDetectionEngine?.handleCalendarReminder(event, delivery);

    this._scheduleMeetingEnd(event);

    this.scheduleNextMeeting();
  }

  _invalidateConfirmations(provider) {
    const prefix = provider ? this._deliveryPrefix(provider) : null;
    for (const key of [...this._confirming.keys()]) {
      if (!prefix || key.startsWith(prefix)) this._confirming.delete(key);
    }
  }

  onMeetingEnd() {
    debugLogger.info(
      "Calendar meeting ended",
      { summary: this.activeMeeting?.summary },
      "calendar"
    );
    this.activeMeeting = null;
    this._clearMeetingEndTimer();
    this.scheduleNextMeeting();
  }

  onWakeFromSleep() {
    const activeEvents = this.databaseManager.getActiveEvents();
    if (activeEvents.length > 0 && !this.activeMeeting) {
      this.onMeetingStart(activeEvents[0]);
    }
    this.scheduleNextMeeting();
  }

  getActiveMeetingState() {
    return {
      activeMeeting: this.activeMeeting,
      activeEvents: this.databaseManager.getActiveEvents(),
      upcomingEvents: this.databaseManager.getUpcomingEvents(15),
    };
  }

  // Refresh or clear the cached active event on every schedule refresh. Keep
  // notifiedMeetings intact so periodic snapshots cannot re-fire a reminder
  // that was already delivered.
  reconcileProvider(provider) {
    if (!this.activeMeeting || this.activeMeeting.provider !== provider) return;

    const currentEvent = this._currentEvent(this.activeMeeting);

    if (!currentEvent) {
      this.activeMeeting = null;
      this._clearMeetingEndTimer();
      return;
    }

    this.activeMeeting = currentEvent;
    this._scheduleMeetingEnd(currentEvent);
  }

  _scheduleMeetingEnd(event) {
    this._clearMeetingEndTimer();
    const endDelay = new Date(event.end_time).getTime() - Date.now();
    if (endDelay > 0) {
      this.meetingEndTimer = setTimeout(() => {
        this.onMeetingEnd();
      }, endDelay);
    }
  }

  _clearMeetingEndTimer() {
    if (this.meetingEndTimer) {
      clearTimeout(this.meetingEndTimer);
      this.meetingEndTimer = null;
    }
  }

  stop() {
    if (this.nextMeetingTimer) {
      clearTimeout(this.nextMeetingTimer);
      this.nextMeetingTimer = null;
    }
    this._clearMeetingEndTimer();
    this.activeMeeting = null;
    this._invalidateConfirmations(null);
  }

  // Re-arm after one provider's data changes without forgetting reminders
  // already delivered by the other provider.
  reset(provider = null) {
    if (!provider) {
      this.stop();
      this.notifiedMeetings.clear();
      return;
    }

    if (this.nextMeetingTimer) {
      clearTimeout(this.nextMeetingTimer);
      this.nextMeetingTimer = null;
    }
    this._invalidateConfirmations(provider);

    if (this.activeMeeting?.provider === provider) {
      this.activeMeeting = null;
      this._clearMeetingEndTimer();
    }

    const prefix = this._deliveryPrefix(provider);
    for (const key of this.notifiedMeetings.keys()) {
      if (key.startsWith(prefix)) this.notifiedMeetings.delete(key);
    }

    this.scheduleNextMeeting();
  }
}

module.exports = CalendarReminderScheduler;
module.exports.LIVE_CHECK_TIMEOUT_MS = LIVE_CHECK_TIMEOUT_MS;
