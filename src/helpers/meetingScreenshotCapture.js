// Samples the meeting window on a timer and writes what the schedule asks for.
// Start and stop return without waiting on a capture, so meeting audio is not
// held up. A capture that throws is logged and the next sample is still armed.

const fs = require("fs");
const path = require("path");
const {
  frameSignalsFromBgra,
  nextSampleDelayMs,
  normalizeMeetingScreenshotSettings,
  screenshotFileName,
  selectMeetingCaptureTarget,
} = require("./meetingScreenshotPlan");
const { classifyMeetingFrame } = require("./meetingScreenshotClassify");
const { createScheduleState, flushBuffer, reduceSample } = require("./meetingScreenshotSchedule");

function createMeetingScreenshotCapture({
  platform = process.platform,
  getSettings,
  getAccess,
  listWindows,
  captureWindow,
  captureDisplay,
  writeFile,
  insertRow,
  now = () => Date.now(),
  schedule = (fn, ms) => setTimeout(fn, ms),
  clearSchedule = (timer) => clearTimeout(timer),
  userDataDir,
  ownPid = process.pid,
  primaryDisplayId = () => "primary",
  initialDelayMs = 1500,
  log = () => {},
}) {
  let session = null;
  let generation = 0;

  const arm = (delay) => {
    if (!session || session.stopped) return;
    if (session.timer != null) clearSchedule(session.timer);
    // Return the sample promise so a test can await the scheduled callback.
    // setTimeout ignores it.
    session.timer = schedule(() => tick(), delay);
  };

  const persist = async (noteId, entry) => {
    const dir = path.join(userDataDir(), "meeting-screenshots", String(noteId));
    await fs.promises.mkdir(dir, { recursive: true });
    let filePath = path.join(dir, screenshotFileName(entry.at));
    if (fs.existsSync(filePath)) {
      const stamped = screenshotFileName(entry.at).replace(/\.jpg$/, `-${entry.mode}.jpg`);
      filePath = path.join(dir, stamped);
    }
    await writeFile(filePath, entry.frame);
    insertRow({
      noteId,
      timestampMs: entry.at,
      filePath,
      windowTitle: entry.title || null,
      captureMode: entry.mode,
    });
  };

  const sample = async (current) => {
    const settings = normalizeMeetingScreenshotSettings(getSettings());
    if (!settings.enabled) {
      stop();
      return;
    }
    const access = getAccess() || { granted: false };
    if (!access.granted || access.needsRelaunch) {
      if (!current.loggedPermission) {
        current.loggedPermission = true;
        log("Meeting screenshot skipped", {
          status: access.status || (access.needsRelaunch ? "needs-relaunch" : "denied"),
        });
      }
      // A grant that arrives after launch still needs a restart on macOS, so
      // retrying every few seconds only burns cycles.
      stop();
      return;
    }

    const gen = current.generation;
    const windows = await listWindows();
    if (session !== current || current.generation !== gen) return;
    const target = selectMeetingCaptureTarget(windows, {
      fallbackToDisplay: settings.fallbackToDisplay,
      ownPid,
      primaryDisplayId: primaryDisplayId(),
    });
    if (!target) return;

    const shot =
      target.kind === "window" ? await captureWindow(target) : await captureDisplay(target);
    if (session !== current || current.generation !== gen) return;
    if (!shot?.bitmap || !shot.jpeg) return;

    const signals = frameSignalsFromBgra(shot.bitmap, shot.width, shot.height);
    if (!signals) return;
    const classified = classifyMeetingFrame({
      title: shot.title || target.title,
      gray: signals.gray,
      width: signals.width,
      height: signals.height,
      previousFine: current.state.lastSampleFine,
    });
    const decision = reduceSample(
      current.state,
      {
        at: now(),
        candidateMode: classified.mode,
        fine: signals.fine,
        coarse: signals.coarse,
        frame: shot.jpeg,
        title: shot.title || target.title || "",
      },
      settings
    );
    if (session !== current || current.generation !== gen) return;
    current.state = decision.state;
    if (!decision.save) return;
    await persist(current.noteId, {
      at: decision.state.lastSavedAt,
      frame: shot.jpeg,
      title: shot.title || target.title || "",
      mode: decision.mode,
    });
  };

  const tick = async () => {
    const current = session;
    if (!current || current.stopped || current.busy) return;
    current.busy = true;
    try {
      await sample(current);
    } catch (error) {
      log("Meeting screenshot capture failed", { error: error?.message || String(error) });
    } finally {
      if (session === current && !current.stopped) {
        current.busy = false;
        try {
          arm(nextSampleDelayMs(normalizeMeetingScreenshotSettings(getSettings())));
        } catch (error) {
          log("Meeting screenshot reschedule failed", { error: error?.message || String(error) });
        }
      }
    }
  };

  const stop = (sessionId) => {
    if (!session) return Promise.resolve();
    if (sessionId != null && session.sessionId !== sessionId) return Promise.resolve();
    const finishing = session;
    finishing.stopped = true;
    finishing.generation += 1;
    generation = finishing.generation;
    if (finishing.timer != null) clearSchedule(finishing.timer);
    finishing.timer = null;
    session = null;
    let frames = [];
    try {
      frames = flushBuffer(
        finishing.state,
        now(),
        normalizeMeetingScreenshotSettings(getSettings())
      );
    } catch (error) {
      log("Meeting screenshot flush failed", { error: error?.message || String(error) });
      return Promise.resolve();
    }
    return Promise.all(
      frames.map((entry) =>
        persist(finishing.noteId, entry).catch((error) => {
          log("Meeting screenshot write failed", { error: error?.message || String(error) });
        })
      )
    ).then(() => undefined);
  };

  const start = ({ noteId, sessionId }) => {
    const id = Number(noteId);
    if (
      session &&
      !session.stopped &&
      session.noteId === id &&
      (sessionId == null || session.sessionId === sessionId)
    ) {
      noteSettingsChanged();
      return;
    }
    try {
      void stop();
    } catch (error) {
      log("Meeting screenshot stop before start failed", {
        error: error?.message || String(error),
      });
    }
    if (platform !== "darwin") return;
    let settings;
    try {
      settings = normalizeMeetingScreenshotSettings(getSettings());
    } catch (error) {
      log("Meeting screenshot settings unreadable", { error: error?.message || String(error) });
      return;
    }
    if (!settings.enabled || !Number.isInteger(id) || id <= 0) return;
    generation += 1;
    session = {
      noteId: id,
      sessionId: sessionId ?? null,
      generation,
      state: createScheduleState(now()),
      timer: null,
      busy: false,
      stopped: false,
      loggedPermission: false,
    };
    arm(initialDelayMs);
  };

  const noteSettingsChanged = () => {
    if (!session || session.stopped) return;
    let settings;
    try {
      settings = normalizeMeetingScreenshotSettings(getSettings());
    } catch {
      return;
    }
    if (!settings.enabled) {
      void stop();
      return;
    }
    arm(nextSampleDelayMs(settings));
  };

  return {
    start,
    stop,
    noteSettingsChanged,
    isActive: () => Boolean(session && !session.stopped),
  };
}

module.exports = { createMeetingScreenshotCapture };
