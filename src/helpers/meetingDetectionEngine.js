const debugLogger = require("./debugLogger");
const { randomUUID } = require("node:crypto");
const {
  meetingDestinationContext,
  notificationCalendarEventId,
  resolveMeetingDestination,
  describeMeetingNote,
} = require("./meetingNotificationDestination");
const { openExternalUrl } = require("./externalUrlOpener");
const { getMeetingJoinUrl } = require("./meetingJoinUrl");
const { meetingAttendeeVerdict, meetingAttendeeRefusalCode } = require("./meetingAttendeePolicy");
const { tagEventAttendeesJson } = require("./eventAttendees");
const createMeetingAutoEndController = require("./meetingAutoEndController");
const { createMeetingAudioActivityMonitor } = require("./meetingAudioActivityMonitor");
const { createMeetingLiveSignals } = require("./meetingLiveSignals");
const { computePcm16Rms } = require("../utils/audioUtils");
const { broadcastToWindows } = require("./windowBroadcast");
const { isIgnorableCaptureApp } = require("./meetingCaptureApps");
const { mobileGoogleEventId } = require("./calendarNoteLink");
const { pickRecordingCalendarEvent } = require("./meetingAutoTitle.js");
const {
  MIC_HOLD_PROMPT_MS,
  audioMayPrompt,
  calendarMayPrompt,
  dismissalBlocks,
  isNativeCallProcess,
  meetingFromWindow,
  nativeCallKeyFromApp,
  processAloneIsCall,
  scoreMeetingConfidence,
  signalKey,
} = require("./meetingCallSignal");

const IMMINENT_THRESHOLD_MS = 5 * 60 * 1000;
const AUTO_END_TICK_MS = 1000;
const RECORDING_SWITCH_STOP_TIMEOUT_MS = 5000;

const PLACEHOLDER_PREFIX = { __detected__: "detected", __manual__: "manual" };

function placeholderEvent(calendarId) {
  const now = Date.now();
  return {
    id: `${PLACEHOLDER_PREFIX[calendarId]}-${now}`,
    calendar_id: calendarId,
    summary: "New note",
    start_time: new Date(now).toISOString(),
    end_time: new Date(now + 3600000).toISOString(),
    is_all_day: 0,
    status: "confirmed",
    hangout_link: null,
    conference_data: null,
    organizer_email: null,
    attendees_count: 0,
  };
}

class MeetingDetectionEngine {
  constructor(
    reminderScheduler,
    meetingProcessDetector,
    audioActivityDetector,
    windowManager,
    databaseManager,
    {
      createAutoEndController = createMeetingAutoEndController,
      createAudioActivityMonitor = createMeetingAudioActivityMonitor,
      now = Date.now,
      setInterval = global.setInterval,
      clearInterval = global.clearInterval,
      setTimeout = global.setTimeout,
      clearTimeout = global.clearTimeout,
      isMeetingRecordingDisabled = () => false,
      onStartRefused = () => {},
      liveSignalOptions = {},
    } = {}
  ) {
    this._isMeetingRecordingDisabled = isMeetingRecordingDisabled;
    this._onStartRefused = onStartRefused;
    this.reminderScheduler = reminderScheduler;
    this.meetingProcessDetector = meetingProcessDetector;
    this.audioActivityDetector = audioActivityDetector;
    this.windowManager = windowManager;
    this.databaseManager = databaseManager;
    this.activeDetections = new Map();
    // Saved renderer preferences arrive after engine startup.
    this.preferences = { processDetection: false, audioDetection: false, inPersonDetection: false };
    this._dismissedSignals = new Map();
    this._callApps = new Set();
    this._userRecording = false;
    this._meetingModeActive = false;
    this._meetingNoteSession = null;
    this._notificationQueue = [];
    this._pendingReminders = new Set();
    this._postRecordingCooldown = null;
    this._recordingSession = null;
    // Renderer syncs the Note Recording toggle. On until it says otherwise.
    this.autoTitleNotes = true;
    this._now = now;
    this._setInterval = setInterval;
    this._clearInterval = clearInterval;
    this._setTimeout = setTimeout;
    this._clearTimeout = clearTimeout;
    this._micHeldSince = new Map();
    this._micHoldTimers = new Map();
    this._deviceFlags = {};
    this._liveSignals = createMeetingLiveSignals({
      now,
      setInterval,
      clearInterval,
      onEvidence: (evidence) => this._onLiveEvidence(evidence),
      ...liveSignalOptions,
    });
    // True only between controller.beginSession and endSession — meeting audio
    // starts streaming before the session is registered, and chunks fed to the
    // monitor before the controller exists would leave the two out of sync.
    this._autoEndActive = false;
    this._autoEndTicker = null;
    this._audioActivityMonitor = createAudioActivityMonitor({
      onActivityChanged: (state) => {
        const session = this._recordingSession;
        if (!this._autoEndActive || !session) return;
        this._autoEndController.handleAudioActivity({ sessionId: session.sessionId, ...state });
      },
    });
    this._autoEndController = createAutoEndController({
      now,
      onStop: (sessionId, reason) => this._requestRecordingStop(sessionId, reason),
    });
    this._bindListeners();
  }

  _bindListeners() {
    // Process detection is context-only — a running app never prompts by itself
    // (FaceTime idles in the background), but it corroborates device activity
    // the mic detector could not attribute to a process.
    this.meetingProcessDetector.on("meeting-process-detected", (data) => {
      debugLogger.info(
        "Meeting app running (context only)",
        { processKey: data.processKey, appName: data.appName },
        "meeting"
      );
      this.audioActivityDetector.notifyMeetingAppsChanged();
      // Remember the call app. An idle one does not prompt until the score
      // says the call is actually underway.
      if (!isNativeCallProcess(data.processKey)) return;
      // Slack open in the background is not a call. Remember it so a huddle
      // mini-window titled only "Huddle" can be recognized. The mic or that
      // window is what makes it a call.
      if (data.processKey === "slack") this._slackRunning = true;
      if (!processAloneIsCall(data.processKey)) return;
      this._callApps.add(data.processKey);
      this._syncCallWatch();
      this._handleDetection("process", data.processKey, data);
    });

    this.meetingProcessDetector.on("meeting-process-ended", (data) => {
      if (data.processKey === "slack") this._slackRunning = false;
      this.activeDetections.delete(`process:${data.processKey}`);
      this._callApps.delete(data.processKey);
      this._clearMicHold(data.processKey);
      this._syncCallWatch();

      // The detector removes the ended key before emitting, so an empty list
      // means the last tracked meeting app is gone. Slack merely running does
      // not keep a recording alive.
      const session = this._recordingSession;
      if (!this._autoEndActive || !session) return;
      const remaining = (this.meetingProcessDetector.getDetectedProcesses?.() ?? []).filter(
        (entry) => entry.processKey !== "slack" || this._callApps.has("slack")
      );
      if (remaining.length > 0) return;
      debugLogger.info(
        "Last tracked meeting app exited during recording",
        { sessionId: session.sessionId, processKey: data.processKey },
        "meeting"
      );
      this._autoEndController.handleMeetingProcessExit({ sessionId: session.sessionId });
    });

    this.audioActivityDetector.on("sustained-audio-detected", (data) => {
      this._observeMicHold(data?.apps);
      this._handleDetection("audio", "sustained-audio", data);
    });

    this.audioActivityDetector.on("external-mic-state-changed", (state) => {
      if (state && state.externalMicActive === false) this._releaseMicHolds();
      const session = this._recordingSession;
      if (!this._autoEndActive || !session) return;

      debugLogger.debug(
        "External mic state for auto-end",
        { sessionId: session.sessionId, ...state },
        "meeting"
      );
      this._autoEndController.handleExternalMicState({
        sessionId: session.sessionId,
        reliable: state.reliable,
        externalMicActive: state.externalMicActive,
      });
    });
  }

  _requestRecordingStop(sessionId, reason) {
    const session = this._recordingSession;
    if (!session || session.sessionId !== sessionId) return;

    debugLogger.info(
      "Meeting end detected, requesting automatic stop",
      { sessionId, reason },
      "meeting"
    );
    const ownerWebContents = session.ownerWebContents;
    if (!ownerWebContents || ownerWebContents.isDestroyed?.()) return;
    try {
      ownerWebContents.send("meeting-auto-end-requested", { sessionId, reason });
    } catch (error) {
      debugLogger.error(
        "Failed to request meeting auto-end from recording renderer",
        { error: error?.message, sessionId },
        "meeting"
      );
    }
  }

  // Hot path — called for every meeting PCM chunk of both channels.
  recordMeetingAudioChunk(source, buffer) {
    if (this._liveSignals?.isWatching() && buffer) {
      const rms = computePcm16Rms(buffer);
      if (source === "system") this._liveSignals.noteSample({ systemRms: rms });
      else if (source === "mic") this._liveSignals.noteSample({ micRms: rms });
    }
    if (!this._autoEndActive) return;
    this._audioActivityMonitor.recordChunk(source, buffer);
  }

  // Levels already reduced to RMS. Used by tests and by anything that metered
  // a stream without keeping the audio.
  noteCallLevels(sample) {
    this._liveSignals?.noteSample(sample);
  }

  _isAutoEndWanted() {
    return (
      this._recordingSession?.autoEndEligible === true &&
      this._recordingSession.systemAudioAvailable === true
    );
  }

  _syncAudioActivityDetector() {
    if (this._isMeetingRecordingDisabled()) {
      this.audioActivityDetector.stop();
      return undefined;
    }
    if (this.preferences.inPersonDetection || this._isAutoEndWanted()) {
      return this.audioActivityDetector.start();
    }

    this.audioActivityDetector.stop();
    return undefined;
  }

  // The process-exit fast path needs the detector even when the user has turned
  // process detection off for meeting prompts.
  _syncMeetingProcessDetector() {
    if (this._isMeetingRecordingDisabled()) {
      this.meetingProcessDetector.stop();
      return;
    }
    if (this.preferences.processDetection || this._isAutoEndWanted()) {
      this.meetingProcessDetector.start();
      return;
    }
    this.meetingProcessDetector.stop();
  }

  _startAutoEndTicker() {
    if (this._autoEndTicker) return;
    this._autoEndTicker = this._setInterval(() => {
      // Monitor first so a fresh activity change reaches the controller before
      // it evaluates its windows for this second.
      this._audioActivityMonitor.tick(this._now());
      this._autoEndController.tick();
    }, AUTO_END_TICK_MS);
    this._autoEndTicker?.unref?.();
  }

  _stopAutoEndTicker() {
    if (!this._autoEndTicker) return;
    this._clearInterval(this._autoEndTicker);
    this._autoEndTicker = null;
  }

  // Ends the controller session for the tracked recording (if any) and stops
  // feeding it audio. Safe to call when nothing is active.
  _deactivateAutoEnd() {
    const session = this._recordingSession;
    this._autoEndActive = false;
    this._stopAutoEndTicker();
    this._audioActivityMonitor.reset();
    if (session) this._autoEndController.endSession(session.sessionId);
  }

  async _activateAutoEnd(sessionId) {
    await this._syncAudioActivityDetector();
    if (this._recordingSession?.sessionId !== sessionId || !this._isAutoEndWanted()) return;

    const externalMicState = this.audioActivityDetector.getExternalMicState();
    debugLogger.info(
      "Auto-end armed for recording session",
      { sessionId, ...externalMicState },
      "meeting"
    );
    this._audioActivityMonitor.reset();
    this._autoEndController.beginSession({
      sessionId,
      eligible: true,
      reliable: externalMicState.reliable,
      externalMicActive: externalMicState.externalMicActive,
      micMuted: this._recordingSession.micMuted,
      ...this._audioActivityMonitor.getState(),
    });
    this._autoEndActive = true;
    this._startAutoEndTicker();
  }

  async beginRecordingSession({
    sessionId,
    autoEndEligible,
    ownerWebContents,
    systemAudioAvailable = false,
    noteId = null,
  }) {
    if (this._recordingSession) this._deactivateAutoEnd();

    // Recording from a note-only session takes the meeting back over, so Stop
    // releases it the way it does after an automatic start.
    if (this._meetingNoteSession?.noteOnly) this._meetingModeActive = true;
    this._clearMeetingNoteSession();
    const calendarEventId =
      noteId != null ? (this.databaseManager?.getNote?.(noteId)?.calendar_event_id ?? null) : null;
    this._recordingSession = {
      sessionId,
      autoEndEligible: autoEndEligible === true,
      micMuted: false,
      ownerWebContents,
      systemAudioAvailable: systemAudioAvailable === true,
      // Lets a second manual start surface this recording instead of opening a
      // new note over it.
      noteId,
      // Preserves same-event identity even if the note vanishes into a recovery copy.
      calendarEventId,
    };
    this.windowManager?.recordingIndicator?.begin({
      sessionId,
      noteId,
      startedAt: Date.now(),
      ownerWebContents,
    });
    this._syncMeetingProcessDetector();

    if (!this._isAutoEndWanted()) {
      this._syncAudioActivityDetector();
      return;
    }

    await this._activateAutoEnd(sessionId);
  }

  async setRecordingSystemAudioAvailable(sessionId, available, ownerWebContents) {
    const session = this._recordingSession;
    if (
      !session ||
      session.sessionId !== sessionId ||
      (ownerWebContents && session.ownerWebContents !== ownerWebContents)
    ) {
      return false;
    }

    const autoEndWasWanted = this._isAutoEndWanted();
    session.systemAudioAvailable = available === true;
    const autoEndWanted = this._isAutoEndWanted();

    if (autoEndWasWanted && !autoEndWanted) {
      this._deactivateAutoEnd();
    } else if (!autoEndWasWanted && autoEndWanted) {
      await this._activateAutoEnd(sessionId);
    }

    this._syncMeetingProcessDetector();
    this._syncAudioActivityDetector();
    return true;
  }

  setRecordingMicMuted(sessionId, muted, ownerWebContents) {
    const session = this._recordingSession;
    if (
      !session ||
      session.sessionId !== sessionId ||
      (ownerWebContents && session.ownerWebContents !== ownerWebContents)
    ) {
      return false;
    }
    session.micMuted = muted === true;
    if (this._autoEndActive) {
      this._autoEndController.handleMicMuteChanged({ sessionId, micMuted: session.micMuted });
    }
    debugLogger.debug(
      "Recording mic mute changed",
      { sessionId, muted: session.micMuted },
      "meeting"
    );
    return true;
  }

  // Returns false only when a *different* session is currently live — the one
  // case where the caller must not tear down shared capture. With no tracked
  // session (e.g. after engine stop at quit) teardown must still proceed.
  endRecordingSession(expectedSessionId) {
    const session = this._recordingSession;
    if (!session) {
      this.windowManager?.recordingIndicator?.end(expectedSessionId);
      return true;
    }
    if (expectedSessionId != null && session.sessionId !== expectedSessionId) {
      debugLogger.info(
        "Recording session end skipped — another session is live",
        { expectedSessionId, activeSessionId: session.sessionId },
        "meeting"
      );
      return false;
    }

    this._deactivateAutoEnd();
    debugLogger.info(
      "Recording session ended",
      { sessionId: session.sessionId, autoEndEligible: session.autoEndEligible },
      "meeting"
    );
    const endedSessionId = session.sessionId;
    this._recordingSession = null;
    this.windowManager?.recordingIndicator?.end(endedSessionId);
    // Meeting mode was entered when the note was created; the recording it led
    // to is over, so the next call (or the next meeting's reminder) must prompt
    // again. Only the narrow layout's "Back to notes" button cleared it before,
    // which in the wide layout meant no prompts for the rest of the app session.
    if (this._meetingModeActive) this.setMeetingModeActive(false);
    this._syncAudioActivityDetector();
    this._syncMeetingProcessDetector();
    session.onSwitchStopped?.();
    return true;
  }

  // Calendar reminders enter the same pipeline as mic detections, so they share
  // the recording gates, queueing, cooldowns, and the overlay window.
  handleCalendarReminder(event, delivery) {
    const data = { event, delivery, detectedAt: Date.now() };
    // A reminder can fire before the policy's first load at launch; fetch it
    // rather than judge the meeting on a policy that hasn't arrived.
    if (this.windowManager.getMeetingRecordingRefusal?.()?.code === "POLICY_UNRESOLVABLE") {
      this._pendingReminders.add(data);
      void this._resolveReminder(data);
      return;
    }
    this._handleDetection("calendar", event.id, data);
  }

  async _resolveReminder(data) {
    try {
      await this.windowManager.resolveMeetingRecordingRefusal();
      if (this._pendingReminders.delete(data) && this._refreshReminder(data)) {
        this._handleDetection("calendar", data.event.id, data);
      }
    } catch (error) {
      this._pendingReminders.delete(data);
      this._cancelReminder(data);
      debugLogger.warn("Could not deliver calendar reminder", { error: error.message }, "meeting");
    }
  }

  _cancelReminder(data) {
    if (data?.delivery) this.reminderScheduler.cancelReminder(data.delivery);
  }

  _refreshReminder(data) {
    if (!data?.delivery) return true;
    try {
      const current = this.reminderScheduler.refreshReminder(data.event, data.delivery);
      if (current) {
        data.event = current;
        return true;
      }
    } catch (error) {
      debugLogger.warn("Could not refresh calendar reminder", { error: error.message }, "meeting");
    }
    this._cancelReminder(data);
    return false;
  }

  // Policy lookups and prompts waiting for dictation can outlive the
  // account. Release undelivered reminders so they can fire on return.
  retireNotificationScope(loadingDetection) {
    this._cancelReminder(loadingDetection?.data);
    for (const data of this._pendingReminders) this._cancelReminder(data);
    for (const { data } of this._notificationQueue) this._cancelReminder(data);
    this._pendingReminders.clear();
    this._notificationQueue = [];
    this.activeDetections.clear();
  }

  _handleDetection(source, key, data) {
    const detectionId = `${source}:${key}`;

    if (this._isMeetingRecordingDisabled()) {
      debugLogger.info(
        "Meeting recording disabled by administrator, ignoring",
        { detectionId },
        "meeting"
      );
      return;
    }

    // Microphone audio with no call behind it is cafe noise. inPersonDetection
    // is the setting; audioDetection is the same switch for callers that set
    // the field directly. A call app on the event still prompts.
    if (
      source === "audio" &&
      !audioMayPrompt(data, this.preferences.inPersonDetection || this.preferences.audioDetection)
    ) {
      debugLogger.debug(
        "Audio without a call signal ignored",
        { detectionId, inPerson: this.preferences.inPersonDetection },
        "meeting"
      );
      return;
    }

    // An underway calendar block does not become a meeting by itself. A
    // scheduled reminder (it carries a delivery) still shows, and so does one
    // with a Teams, Zoom, Meet, or Webex link the user can click. One already
    // started, with no call app and no such link, does not.
    if (source === "calendar" && data?.event?.start_time && !data?.delivery) {
      const joinUrl = getMeetingJoinUrl(data.event);
      if (
        !calendarMayPrompt(data.event, {
          callAppActive: this._callApps.size > 0,
          now: this._now(),
          joinUrl,
        })
      ) {
        debugLogger.info(
          "Underway calendar event without a call or a meeting link, ignoring",
          { detectionId },
          "meeting"
        );
        if (data.delivery) this._cancelReminder(data);
        return;
      }
    }

    const confidence = this._confidence(source, data);
    const inPerson = this.preferences.inPersonDetection || this.preferences.audioDetection;
    // A call app has to be present, and the score has to clear the threshold.
    // Audio with no call app never prompts, except the explicit in-person setting.
    if (source !== "calendar") {
      const allowInPerson = inPerson && source === "audio" && !confidence.callApp;
      if (!confidence.callApp && !allowInPerson) return;
      if (confidence.callApp && !confidence.passes) return;
    }

    const cooled = signalKey(source, key, data);
    const dismissedAt = cooled ? this._dismissedSignals.get(cooled) : null;
    if (dismissalBlocks(dismissedAt, this._now())) {
      debugLogger.info(
        "Detection still in the dismiss cooldown",
        { detectionId, signal: cooled },
        "meeting"
      );
      return;
    }

    if (!this._notificationsEnabledFor(source)) {
      debugLogger.info(
        "Notification disabled by preference, ignoring",
        { detectionId, source },
        "meeting"
      );
      return;
    }

    const active = this.activeDetections.get(detectionId);
    if (active) {
      // A calendar selection reset can re-arm a meeting still queued behind
      // dictation. Keep its place but validate the new reservation on flush.
      if (data?.delivery && this._notificationQueue.includes(active)) active.data = data;
      debugLogger.debug("Detection already active, skipping", { detectionId }, "meeting");
      return;
    }

    if (this._belongsToMeetingNote(source, key)) {
      debugLogger.info("Suppressing detection — its note is open", { detectionId }, "meeting");
      return;
    }

    if (this._meetingModeActive) {
      debugLogger.info(
        "Suppressing detection — meeting mode already active",
        { detectionId },
        "meeting"
      );
      return;
    }

    // _userRecording is shared with dictation, so a dictation ending mid-meeting
    // clears it while the recording is still live; the tracked session is the
    // gate that cannot be reset from outside. A prompt shown then could replace
    // the recording UI while the tracked recording is still active.
    if (this._userRecording || this._postRecordingCooldown || this._recordingSession) {
      debugLogger.info("Detection queued — user is recording", { detectionId, source }, "meeting");
      const queued = { source, key, data };
      this._notificationQueue.push(queued);
      this.activeDetections.set(detectionId, queued);
      return;
    }

    debugLogger.info("Meeting detection triggered", { detectionId, source }, "meeting");
    this.activeDetections.set(detectionId, { source, key, data });
    this._showPrompt(detectionId, source, key, data);
  }

  _notificationsEnabledFor(source) {
    const nPrefs = this.windowManager.notificationPrefs || {};
    if (nPrefs.notificationsEnabled === false) return false;
    const prefKey = source === "calendar" ? "notifyCalendarReminders" : "notifyMeetingDetection";
    return nPrefs[prefKey] !== false;
  }

  // activeMeeting only means the event's scheduled window is open — actual meeting
  // recordings are tracked by _meetingModeActive.
  _findCalendarEvent() {
    const calendarState = this.reminderScheduler.getActiveMeetingState();
    if (calendarState.activeMeeting) return calendarState.activeMeeting;

    const now = Date.now();
    return (
      calendarState.upcomingEvents?.find((evt) => {
        const start = new Date(evt.start_time).getTime();
        return start - now <= IMMINENT_THRESHOLD_MS && start > now;
      }) ?? null
    );
  }

  _attendeeRefusal(event, eventId) {
    const verdict = meetingAttendeeVerdict(event, this.windowManager.getMeetingAttendeePolicy?.());
    // A linked event can disappear between showing a card and clicking it.
    return meetingAttendeeRefusalCode(verdict === "confirm" && eventId ? "unverifiable" : verdict);
  }

  _showPrompt(detectionId, source, key, data) {
    const calendarEvent = data?.event ?? this._findCalendarEvent();
    const event = calendarEvent ?? placeholderEvent("__detected__");
    const attendeeRefusal = this._attendeeRefusal(calendarEvent, calendarEvent?.id);
    const joinUrl =
      source === "calendar" || attendeeRefusal ? getMeetingJoinUrl(calendarEvent) : null;
    // While the org has meeting recording off, a reminder with a link can still
    // join the meeting; every other prompt only offers to record it.
    const recordingRefusal =
      this.windowManager.getMeetingRecordingRefusal?.()?.code ?? attendeeRefusal;
    if (recordingRefusal && !joinUrl) {
      debugLogger.info(
        "Suppressing detection — meeting recording is off by policy",
        { detectionId, source },
        "meeting"
      );
      this.activeDetections.delete(detectionId);
      return;
    }

    let variant = "detected";
    if (calendarEvent) {
      const started = new Date(calendarEvent.start_time).getTime() <= Date.now();
      variant = started ? "underway" : "starting";
    }

    debugLogger.info(
      "Showing notification",
      {
        detectionId,
        source,
        variant,
        title: calendarEvent?.summary ?? null,
        hasJoinUrl: !!joinUrl,
        recordingRefusal,
      },
      "meeting"
    );

    const detection = this.activeDetections.get(detectionId);
    if (detection) {
      detection.event = event;
    }

    // The apps the card may offer to ignore: none when a calendar event says
    // this is a meeting, or when any of them is a browser or calling app.
    const ignorableApps =
      variant === "detected" && data?.apps?.length && data.apps.every(isIgnorableCaptureApp)
        ? data.apps
        : null;

    this.windowManager.showMeetingNotification({
      detectionId,
      source,
      key,
      event,
      variant,
      joinUrl,
      ...(recordingRefusal ? { recordingRefusal } : {}),
      ...(ignorableApps ? { apps: ignorableApps } : {}),
    });
  }

  handleNotificationResponse(detectionId, action, options = {}, owner) {
    if (!["start", "join", "open", "dismiss", "ignore"].includes(action))
      return Promise.resolve({ success: false, code: "INVALID_REQUEST" });
    if (owner.responsePromise) return owner.responsePromise;
    if (action === "dismiss" || action === "open" || action === "ignore") {
      // Opening the meeting without recording it is not a decline, so it starts
      // no mic cooldown. Neither does ignoring the app that raised the prompt:
      // its captures stop counting, and a real meeting must still prompt.
      if (action === "open") this.openNotificationJoinUrl(owner);
      else if (action === "dismiss") {
        this._noteDismissal(detectionId);
        this._dismiss();
      } else this.audioActivityDetector.releasePrompt();
      this.activeDetections.delete(detectionId);
      this.windowManager.dismissMeetingNotification({ notifyEngine: false });
      return Promise.resolve({ success: true, value: null });
    }
    owner.responseInFlight = true;
    this.windowManager.updateMeetingNotificationPause(owner);
    owner.responsePromise = Promise.resolve()
      .then(() => this._startNotification(owner, action, options))
      .catch((error) => {
        debugLogger.error("Meeting notification start failed", { error: error.message }, "meeting");
        return {
          success: false,
          code: error.code === "NOTE_UNAVAILABLE" ? error.code : "START_FAILED",
        };
      })
      .finally(() => {
        owner.responseInFlight = false;
        owner.responsePromise = null;
        this.windowManager.updateMeetingNotificationPause(owner);
      });
    return owner.responsePromise;
  }

  // Once per card: a Join retried after a failed start must not reopen the call.
  openNotificationJoinUrl(owner) {
    if (owner.joinDispatched) return;
    owner.joinDispatched = true;
    const joinUrl = getMeetingJoinUrl(owner.detection.event);
    if (joinUrl)
      void openExternalUrl(joinUrl).catch((error) =>
        debugLogger.error("Failed to open meeting link", { error: error.message }, "meeting")
      );
  }

  async _startNotification(owner, action, options) {
    if (action === "join") this.openNotificationJoinUrl(owner);
    const db = this.databaseManager;
    const context = () =>
      meetingDestinationContext(db, owner, this.windowManager.meetingRecentDestinations);
    const eventId = notificationCalendarEventId(owner);
    const calendarEvent = eventId ? db.getCalendarEventById(eventId) : null;
    const eventProvider = owner.detection?.event?.provider ?? calendarEvent?.provider ?? null;
    const attendeeRefusal =
      owner.prompt.recordingRefusal ?? this._attendeeRefusal(calendarEvent, eventId);
    if (attendeeRefusal) {
      owner.prompt.recordingRefusal = attendeeRefusal;
      return { success: false, code: attendeeRefusal };
    }
    // A recording that began after this card appeared: the card for its own
    // meeting opens that note, and one for any other meeting stops it first.
    // Under manual transcription policy, the card only opens a note without capturing.
    if (this._recordingSession && !this._isManualTranscriptionStart()) {
      if (this._isRecordingCalendarEvent(eventId, eventProvider)) {
        await this._showActiveRecordingNote({ activate: action !== "join" });
        if (this.windowManager.isMeetingNotificationOwner?.(owner) !== false) {
          this.activeDetections.delete(owner.prompt.detectionId);
          this.windowManager.dismissMeetingNotification({ notifyEngine: false });
        }
        return { success: true, value: null };
      }
      await this._stopRecordingForSwitch();
    }
    let note = owner.committedNoteId
      ? db.getNote(owner.committedNoteId)
      : eventId
        ? db.getOwnNoteByCalendarEventId(eventId, {
            throwOnError: true,
            provider: eventProvider,
          })
        : null;
    const matches = (ref, row) =>
      ref &&
      ref.noteId === row.id &&
      ref.spaceId === row.space_id &&
      ref.folderId === row.folder_id;
    if (note) {
      if (!describeMeetingNote(db, note)) return { success: false, code: "NOTE_UNAVAILABLE" };
      if (!matches(options.existingNote, note) && !matches(owner.authorizedNote, note)) {
        return { success: false, code: "LINKED_NOTE_CHANGED", context: context() };
      }
    } else {
      if (owner.committedNoteId || options.existingNote || owner.authorizedNote)
        return { success: false, code: "NOTE_UNAVAILABLE" };
      const available = context();
      const ref = owner.selectedDestination ?? available.defaultDestination;
      const folder = resolveMeetingDestination(db, ref);
      if (!folder) return { success: false, code: "FOLDER_UNAVAILABLE" };
      const result = db.createMeetingNoteForNotification({
        title: owner.detection.event?.summary || "New note",
        folderId: folder.id,
        spaceId: folder.space_id,
        eventId,
        provider: eventProvider,
        participants: tagEventAttendeesJson(calendarEvent?.attendees, eventId),
      });
      note = result.note;
      owner.committedNoteId = note.id;
      if (!result.created)
        return { success: false, code: "LINKED_NOTE_CHANGED", context: context() };
      broadcastToWindows("note-added", note);
    }
    owner.authorizedNote = { noteId: note.id, spaceId: note.space_id, folderId: note.folder_id };
    // Entered before navigation so a detection arriving meanwhile cannot
    // replace this prompt and cancel the Start after its note is saved.
    this._meetingModeActive = true;
    // Join leaves the meeting it just opened in front: an open panel updates
    // behind it instead of covering the call.
    const noteSessionId = this._beginMeetingNoteSession(eventId ? owner.detection.event : null, {
      acceptedMicPrompt: owner.detection.source === "audio",
    });
    const navigation = await this.windowManager.queueMeetingNoteNavigation(
      { ...owner.authorizedNote, navigationId: randomUUID(), noteSessionId },
      { owner, activate: action !== "join" }
    );
    if (!navigation.success) {
      this.abandonMeetingNote(noteSessionId);
      return navigation;
    }
    this.activeDetections.delete(owner.prompt.detectionId);
    this.windowManager.dismissMeetingNotification({ notifyEngine: false });
    return { success: true, value: null };
  }

  // Both manual starts record into the note they create, so a start the org
  // refuses must end before that note exists. The device's own ban refuses
  // too, so the user hears why nothing started.
  async _meetingStartRefusal(startSource) {
    const refusal = this._isMeetingRecordingDisabled()
      ? { code: "POLICY_MEETING_RECORDING_DISABLED" }
      : await this.windowManager.resolveMeetingRecordingRefusal?.();
    if (refusal) {
      debugLogger.info("Meeting start refused by policy", { code: refusal.code }, "meeting");
      this._onStartRefused(refusal.code, startSource);
    }
    return refusal;
  }

  _isManualTranscriptionStart() {
    const mode = this.windowManager.getMeetingAttendeePolicy?.()?.transcriptionStart;
    return mode != null && mode !== "automatic";
  }

  _isRecordingCalendarEvent(eventId, provider = null) {
    if (!this._recordingSession || !eventId) return false;
    if (this._recordingSession.calendarEventId === eventId) return true;
    if (
      provider === "google" &&
      mobileGoogleEventId(this._recordingSession.calendarEventId) === eventId
    ) {
      return true;
    }
    const { noteId } = this._recordingSession;
    return (
      noteId != null &&
      this.databaseManager.getOwnNoteByCalendarEventId(eventId, { provider })?.id === noteId
    );
  }

  async _showActiveRecordingNote(options) {
    const { sessionId, noteId } = this._recordingSession;
    debugLogger.info("Meeting start ignored — a recording is live", { noteId }, "meeting");
    if (noteId != null) {
      await this.windowManager.queueNoteNavigation(
        { noteId, recordingSessionId: sessionId },
        options
      );
    }
  }

  // Each meeting records in its own note, so a start for another meeting stops
  // the live recording and waits for main to end its session. A renderer that
  // doesn't stop in time leaves the new start to its own busy notice.
  _stopRecordingForSwitch() {
    const session = this._recordingSession;
    session.switchStop ??= new Promise((resolve) => {
      const { sessionId, noteId, ownerWebContents } = session;
      const timer = setTimeout(() => resolve(false), RECORDING_SWITCH_STOP_TIMEOUT_MS);
      session.onSwitchStopped = () => {
        clearTimeout(timer);
        resolve(true);
      };
      debugLogger.info("Stopping the live recording for another meeting", { noteId }, "meeting");
      try {
        ownerWebContents.send("meeting-stop-requested", { sessionId });
      } catch (error) {
        debugLogger.error(
          "Failed to request a meeting stop for another meeting",
          { error: error?.message, sessionId },
          "meeting"
        );
        clearTimeout(timer);
        resolve(false);
      }
    }).then((stopped) => {
      if (stopped) {
        const note = session.noteId != null ? this.databaseManager.getNote(session.noteId) : null;
        this.windowManager.sendMeetingRecordingSwitched?.(note?.title ?? "");
      }
      return stopped;
    });
    return session.switchStop;
  }

  async startManualMeeting(options) {
    const refusal = await this._meetingStartRefusal(options?.startSource);
    if (refusal) {
      this.windowManager.sendMeetingStartRefused(refusal.code);
      return;
    }
    debugLogger.info("Starting manual meeting", {}, "meeting");

    // A live meeting already owns a note: a second start would leave the recording
    // running in it behind a new, empty one. Surface the live note instead.
    if (this._recordingSession) return this._showActiveRecordingNote(options);

    const matched =
      this.autoTitleNotes !== false
        ? this._eventForNewRecording()
        : (this.databaseManager.getActiveEvents?.() ?? [])[0];
    if (matched?.id) {
      return this.joinCalendarMeeting(matched.id, "hotkey", options);
    }

    this._meetingModeActive = true;

    const event = placeholderEvent("__manual__");

    const noteResult = this.databaseManager.saveNote(event.summary, "", "meeting");
    const meetingsFolder = this.databaseManager.getMeetingsFolder();

    if (!noteResult?.note?.id) {
      debugLogger.error("Manual meeting failed — missing note", {}, "meeting");
      this._meetingModeActive = false;
      return;
    }

    broadcastToWindows("note-added", noteResult.note);

    await this.windowManager.queueMeetingNoteNavigation(
      {
        noteId: noteResult.note.id,
        noteSessionId: this._beginMeetingNoteSession(null),
        spaceId: noteResult.note.space_id,
        // Without a Meetings folder the note sits at the space root.
        folderId: meetingsFolder?.id ?? null,
        event,
        trigger: "hotkey",
        startSource: options?.startSource,
      },
      options
    );
  }

  // Prefer a ranked overlap (underway, starting soon, or just started). Tests
  // and older callers only stub getActiveEvents, which stays the fallback.
  _eventForNewRecording() {
    const now = this._now();
    const near = this.databaseManager.getCalendarEventsForTitle?.(now);
    if (Array.isArray(near) && near.length > 0) {
      const picked = pickRecordingCalendarEvent(near, now);
      if (picked) return picked;
    }
    const active = this.databaseManager.getActiveEvents?.() ?? [];
    if (!active.length) return null;
    return pickRecordingCalendarEvent(active, now) || active[0];
  }

  // Resolves with the org's refusal, if any, for the caller to explain.
  async joinCalendarMeeting(eventId, trigger = "calendar-join", options) {
    const refusal = await this._meetingStartRefusal(options?.startSource);
    if (refusal) return refusal;
    const event = this.databaseManager.getCalendarEventById(eventId);
    const code = this._attendeeRefusal(event, eventId);
    const attendeeRefusal = code ? { success: false, code } : null;
    if (code && !options?.notesOnly) {
      this._onStartRefused(code, options?.startSource ?? trigger);
      if (trigger === "hotkey") this.windowManager.sendMeetingStartRefused(code);
    }
    if (!event) {
      debugLogger.error("Calendar event not found", { eventId }, "meeting");
      return attendeeRefusal;
    }
    // The calendar card already opened its link. A hotkey or Take notes still
    // opens the user's editable note, even when the invite refuses recording.
    if (code && trigger === "calendar-join" && getMeetingJoinUrl(event) && !options?.notesOnly)
      return attendeeRefusal;

    // A join for the meeting already recording opens its note; one for any other
    // meeting stops that recording first. Under manual transcription policy,
    // calendar joins open the event's note without capturing, beside the recording.
    const manualStart = trigger !== "hotkey" && this._isManualTranscriptionStart();
    if (this._recordingSession && !code && !options?.notesOnly && !manualStart) {
      if (this._isRecordingCalendarEvent(event.id, event.provider ?? null))
        return this._showActiveRecordingNote(options);
      await this._stopRecordingForSwitch();
    }

    let note = this.databaseManager.getOwnNoteByCalendarEventId(event.id, {
      provider: event.provider ?? null,
    });
    let folderId = note?.folder_id ?? null;
    if (!note?.id) {
      note = this.databaseManager.saveNote(event.summary || "New note", "", "meeting")?.note;
      if (!note?.id) {
        debugLogger.error("Join calendar meeting failed — missing note", { eventId }, "meeting");
        return attendeeRefusal;
      }
      folderId = this.databaseManager.getMeetingsFolder()?.id ?? null;
      const updates = { calendar_event_id: event.id };
      if (event.attendees) updates.participants = tagEventAttendeesJson(event.attendees, event.id);
      const result = this.databaseManager.updateNote(note.id, updates);
      broadcastToWindows("note-added", result?.note || note);
    }
    const destination = { noteId: note.id, spaceId: note.space_id, folderId };
    if (code || options?.notesOnly || (this._recordingSession && manualStart)) {
      await this.windowManager.queueNoteNavigation(destination, options);
      return attendeeRefusal;
    }

    this._meetingModeActive = true;
    await this.windowManager.queueMeetingNoteNavigation(
      {
        ...destination,
        noteSessionId: this._beginMeetingNoteSession(event),
        event,
        trigger,
        startSource: options?.startSource,
      },
      options
    );
  }

  // A card can vanish without a response — a compositor kill, a load failure,
  // onboarding taking the screen. Only this detection is released, unlike an
  // expiry, which settles every pending one: clearing them all would strand
  // _notificationQueue, whose entries the flush below looks up in
  // activeDetections.
  handleDetectionNotificationClosed(detectionId, { flushQueued = true } = {}) {
    if (!this.activeDetections.has(detectionId)) return;
    this.activeDetections.delete(detectionId);
    debugLogger.info(
      "Detection notification closed without a response",
      { detectionId },
      "meeting"
    );
    if (flushQueued) this._flushNotificationQueue();
  }

  handleNotificationTimeout() {
    // Expiring unanswered is not a decline, so no dismissal cooldown starts:
    // the detector's hasPrompted flag already keeps the ongoing call from
    // re-prompting, while a call starting right after the timeout still
    // prompts. Only an explicit dismissal (handleNotificationResponse) cools
    // the mic detector down.
    this.activeDetections.clear();
    debugLogger.info("Notification auto-dismissed, detections cleared", {}, "meeting");
  }

  _flushNotificationQueue() {
    if (this._notificationQueue.length === 0) return;

    if (this._meetingModeActive) {
      debugLogger.info("Dropping queued notifications — meeting mode active", {}, "meeting");
      for (const { source, key } of this._notificationQueue) {
        this.activeDetections.delete(`${source}:${key}`);
      }
      this._notificationQueue = [];
      return;
    }

    // A card closing on its own can flush mid-dictation or mid-cooldown; the
    // cooldown that follows the recording flushes the queue instead.
    if (this._userRecording || this._postRecordingCooldown) {
      debugLogger.info("Holding queued notifications — user is recording", {}, "meeting");
      return;
    }

    // A dictation's post-recording cooldown can flush while a meeting recording
    // is still live; hold the queue for the flush that follows the recording.
    if (this._recordingSession) {
      debugLogger.info("Holding queued notifications — recording session live", {}, "meeting");
      return;
    }

    debugLogger.info(
      "Flushing notification queue",
      { count: this._notificationQueue.length },
      "meeting"
    );

    const queued = this._notificationQueue;
    this._notificationQueue = [];
    // Queued before its note opened, so the check on arrival couldn't catch it.
    const pending = queued.filter(({ source, key, data }) => {
      // A call prompt held back during a dictation is judged again now. The
      // evidence that queued it may be gone.
      if (!this._stillQualifies(source, data)) {
        this.activeDetections.delete(`${source}:${key}`);
        return false;
      }
      if (!this._belongsToMeetingNote(source, key) && this._refreshReminder(data)) return true;
      this.activeDetections.delete(`${source}:${key}`);
      return false;
    });
    if (pending.length === 0) return;
    const [best, ...discarded] = pending;
    // This flush coalesces the batch into one prompt. Entries it discards must
    // not keep suppressing future microphone detections after that prompt ends.
    for (const { source, key, data } of discarded) {
      const id = `${source}:${key}`;
      if (this.activeDetections.get(id)?.data === data) this.activeDetections.delete(id);
    }
    const detectionId = `${best.source}:${best.key}`;
    const detection = this.activeDetections.get(detectionId);
    if (detection) this._showPrompt(detectionId, best.source, best.key, best.data);
  }

  // Calendar reminders keep their own rules. Anything else must still pass the
  // call score on current evidence, not the evidence it was queued with.
  _stillQualifies(source, data) {
    if (source === "calendar") return true;
    const inPerson = this.preferences.inPersonDetection || this.preferences.audioDetection;
    const identity = {};
    const fields = ["processKey", "apps", "title", "windowTitle", "bundleId", "owner"];
    fields.push("nativeMicHeld", "nativeMicHeldMs");
    // Voice flags reported by the microphone detector itself are its own evidence.
    if (source === "audio") {
      fields.push("farEndSpeech", "turnTaking", "nearFieldVoice", "farFieldBabble");
    }
    for (const field of fields) {
      if (data && data[field] !== undefined) identity[field] = data[field];
    }
    const current = scoreMeetingConfidence({
      ...(this._liveSignals?.evidence?.() ?? {}),
      ...identity,
      callApp: this._callApps.size > 0 || source === "process" || source === "browser",
      ownMicActive: this._ownMicActive(),
    });
    if (current.callApp) return current.passes;
    return inPerson && source === "audio";
  }

  _dismiss() {
    this.audioActivityDetector.dismiss();
  }

  _beginMeetingNoteSession(event, { acceptedMicPrompt = false } = {}) {
    this._clearMeetingNoteSession();
    const id = randomUUID();
    const endsAt = Date.parse(event?.end_time);
    this._meetingNoteSession = {
      id,
      eventId: event?.id ?? null,
      endsAt,
      // Joining an event turns the mic on next. Only a mic prompt means that call is
      // already here: the detector's own prompted state can belong to an earlier call.
      awaitingMic: Number.isFinite(endsAt) && !acceptedMicPrompt,
      noteOnly: false,
    };
    return id;
  }

  _clearMeetingNoteSession() {
    this._meetingNoteSession = null;
  }

  // Until the event ends, its own reminder and the call it starts are not new
  // meetings. Anything else still prompts.
  _belongsToMeetingNote(source, key) {
    const session = this._meetingNoteSession;
    if (!session || !(this._now() < session.endsAt)) return false;
    if (source === "calendar") return key === session.eventId;
    if (!session.awaitingMic) return false;
    session.awaitingMic = false;
    return true;
  }

  // No capture follows, so prompts resume now: a note left open, or hidden in
  // the tray, must not silence later meetings. The detector keeps its prompt
  // identity, so the accepted call does not prompt again.
  markMeetingNoteOnly(id) {
    const session = this._meetingNoteSession;
    if (!session || session.id !== id || this._recordingSession || session.noteOnly) return;
    session.noteOnly = true;
    this._meetingModeActive = false;
    debugLogger.info("Meeting note opened without recording", {}, "meeting");
  }

  closeMeetingNote(id, { resetAudioPrompt = true } = {}) {
    if (!this._meetingNoteSession || this._meetingNoteSession.id !== id) return;
    const noteOnly = this._meetingNoteSession.noteOnly;
    this._clearMeetingNoteSession();
    if (noteOnly || this._recordingSession) return;
    this.setMeetingModeActive(false, { resetAudioPrompt });
    this._flushNotificationQueue();
  }

  // The note never opened, so the mic was never ours: the call it was opened for
  // keeps its prompt identity and doesn't prompt again.
  abandonMeetingNote(id) {
    this.closeMeetingNote(id, { resetAudioPrompt: false });
  }

  closeCurrentMeetingNote() {
    const id = this._meetingNoteSession?.id;
    // A queued navigation replays into the next document, which takes the session over.
    if (this.windowManager.isMeetingNoteNavigationPending?.(id)) return;
    this.closeMeetingNote(id);
  }

  setMeetingModeActive(active, { resetAudioPrompt = true } = {}) {
    this._meetingModeActive = active;
    debugLogger.info("Meeting mode active state changed", { active }, "meeting");
    if (!active) {
      this._clearMeetingNoteSession();
      // Own mic usage during meeting mode sets hasPrompted=true; reset so future detections work
      if (resetAudioPrompt) this.audioActivityDetector.resetPrompt();
    }
  }

  setUserRecording(active) {
    this._userRecording = active;
    this.audioActivityDetector.setUserRecording(active);
    if (active) this._liveSignals?.handoffToRecording();

    // Dictation reports preparing, processing and idle as not recording, so one
    // gap between dictations reports it several times; a replaced timer must
    // not flush during the next one.
    if (this._postRecordingCooldown) {
      clearTimeout(this._postRecordingCooldown);
      this._postRecordingCooldown = null;
    }
    if (!active) {
      if (!this._recordingSession) this._liveSignals?.resumeCapture?.();
      this._postRecordingCooldown = setTimeout(() => {
        this._postRecordingCooldown = null;
        this._flushNotificationQueue();
      }, 2500);
    }
  }

  // Forward-only: unlike setUserRecording there is no cooldown or queue flush —
  // that machinery exists for real recordings, while a warm-hold merely means
  // our own renderer still has the device open.
  setMicWarmHold(active) {
    this._micWarmHold = active === true;
    this.audioActivityDetector.setMicWarmHold(active);
  }

  // Browser and native windows observed outside the mic detector. A Meet tab
  // title is a call signal even when nothing has the microphone yet. Titles are
  // blank without Screen Recording; that path falls back to the process and
  // the mic session, and a blank title adds nothing here.
  noteObservedWindows(windows) {
    for (const window of windows || []) {
      const match = meetingFromWindow({ ...window, slackRunning: this._slackRunning === true });
      if (!match) continue;
      this._callApps.add(match.app);
      this._syncCallWatch();
      this._handleDetection("browser", match.key, {
        ...window,
        ...match,
        windowTitle: window.title,
      });
    }
  }

  _syncCallWatch() {
    this._liveSignals?.setWatching(this._callApps.size > 0);
  }

  _observeMicHold(apps) {
    const keys = [];
    for (const app of apps || []) {
      const key = nativeCallKeyFromApp(app);
      if (key && isNativeCallProcess(key) && !keys.includes(key)) keys.push(key);
    }
    if (!keys.length) return;
    for (const key of keys) {
      this._callApps.add(key);
      this._armMicHold(key);
    }
    this._syncCallWatch();
  }

  _armMicHold(processKey) {
    if (this._micHoldTimers.has(processKey)) return;
    const started = this._now();
    this._micHeldSince.set(processKey, started);
    const timer = this._setTimeout(() => {
      this._micHoldTimers.delete(processKey);
      if (this._micHeldSince.get(processKey) !== started) return;
      this._handleDetection("call", processKey, {
        processKey,
        callApp: true,
        nativeMicHeld: true,
        nativeMicHeldMs: this._now() - started,
      });
    }, MIC_HOLD_PROMPT_MS);
    timer?.unref?.();
    this._micHoldTimers.set(processKey, timer);
  }

  _clearMicHold(processKey) {
    const timer = this._micHoldTimers.get(processKey);
    if (timer) this._clearTimeout(timer);
    this._micHoldTimers.delete(processKey);
    this._micHeldSince.delete(processKey);
    if (processKey === "slack") this._callApps.delete("slack");
  }

  _releaseMicHolds() {
    for (const processKey of [...this._micHoldTimers.keys()]) this._clearMicHold(processKey);
    this._syncCallWatch();
  }

  // The mic is ours while OpenWhispr is dictating, warming it, or recording.
  // That is not a call app using it.
  _ownMicActive() {
    return Boolean(this._userRecording || this._micWarmHold || this._recordingSession);
  }

  _onLiveEvidence(evidence) {
    this._deviceFlags = evidence || {};
    const key = [...this._callApps][0];
    if (!key) return;
    const scored = scoreMeetingConfidence({
      ...evidence,
      processKey: key,
      callApp: true,
      ownMicActive: this._ownMicActive(),
    });
    if (!scored.passes) return;
    this._handleDetection("call", key, { ...evidence, processKey: key, callApp: true });
  }

  _confidence(source, data) {
    const evidence = {
      ...this._deviceFlags,
      ...(data && typeof data === "object" ? data : {}),
      callApp:
        data?.callApp === true ||
        this._callApps.size > 0 ||
        source === "process" ||
        source === "browser" ||
        source === "call",
      ownMicActive: this._ownMicActive(),
    };
    const result = scoreMeetingConfidence(evidence);
    // Numbers and flags only. The log never includes audio.
    debugLogger.debug(
      "Meeting confidence",
      {
        source,
        callApp: result.callApp,
        score: result.score,
        threshold: result.threshold,
        passes: result.passes,
        nativeMicHeld: result.nativeMicHeld,
        breakdown: result.breakdown,
      },
      "meeting"
    );
    return result;
  }

  _noteDismissal(detectionId) {
    const detection = this.activeDetections.get(detectionId);
    if (!detection) return;
    const key = signalKey(detection.source, detection.key, detection.data);
    if (key) this._dismissedSignals.set(key, this._now());
  }

  setPreferences(prefs) {
    debugLogger.info("Updating detection preferences", prefs, "meeting");
    if (typeof prefs?.processDetection === "boolean") {
      this.preferences.processDetection = prefs.processDetection;
    }
    if (typeof prefs?.inPersonDetection === "boolean") {
      this.preferences.inPersonDetection = prefs.inPersonDetection;
    }
    if (typeof prefs?.audioDetection === "boolean") {
      this.preferences.audioDetection = prefs.audioDetection;
      // Callers that predate the in-person switch used audioDetection for it.
      if (typeof prefs?.inPersonDetection !== "boolean") {
        this.preferences.inPersonDetection = prefs.audioDetection;
      }
    }

    this._syncMeetingProcessDetector();
    this._syncAudioActivityDetector();
    this._syncWindowPoll();
  }

  // Window titles on macOS come from the window list. Without Screen Recording
  // those titles are blank, and this poll adds nothing: the running process and
  // the app holding the mic stay the signals.
  _syncWindowPoll(forceOff = false) {
    const want =
      !forceOff && process.platform === "darwin" && this.preferences.processDetection === true;
    if (want && !this._windowPoll) {
      this._windowPoll = this._setInterval(() => {
        void this._pollWindowTitles();
      }, 5000);
      this._windowPoll?.unref?.();
      return;
    }
    if (!want && this._windowPoll) {
      this._clearInterval(this._windowPoll);
      this._windowPoll = null;
    }
  }

  async _pollWindowTitles() {
    try {
      const { desktopCapturer } = require("electron");
      const sources = await desktopCapturer.getSources({ types: ["window"] });
      const windows = (sources || []).map((source) => ({ title: source.name || "" }));
      if (!windows.some((window) => window.title)) return;
      this.noteObservedWindows(windows);
    } catch (error) {
      debugLogger.debug("Window titles unavailable", { error: error.message }, "meeting");
    }
  }

  setIgnoredApps(appIds) {
    this.audioActivityDetector.setIgnoredApps(appIds);
  }

  start() {
    debugLogger.info("Meeting detection engine started", this.preferences, "meeting");
    this._syncMeetingProcessDetector();
    this._syncAudioActivityDetector();
    this._syncWindowPoll();
  }

  stop() {
    debugLogger.info("Meeting detection engine stopped", {}, "meeting");
    this._releaseMicHolds();
    this._liveSignals?.setWatching(false);
    this._syncWindowPoll(false);
    this._deactivateAutoEnd();
    this._clearMeetingNoteSession();
    this._recordingSession = null;
    this.meetingProcessDetector.stop();
    this.audioActivityDetector.stop();
    this.retireNotificationScope();
    this._meetingModeActive = false;
    if (this._postRecordingCooldown) {
      clearTimeout(this._postRecordingCooldown);
      this._postRecordingCooldown = null;
    }
  }
}

module.exports = MeetingDetectionEngine;
