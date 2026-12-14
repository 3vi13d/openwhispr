const { BrowserWindow, screen, app } = require("electron");
const fs = require("fs");
const path = require("path");
const debugLogger = require("./debugLogger");
const { isFromWindow } = require("./ipcSender");
const { WindowPositionUtil } = require("./windowConfig");
const {
  INDICATOR_COLLAPSED,
  INDICATOR_EXPANDED,
  INDICATOR_MARGIN,
  LEVEL_INTERVAL_MS,
  RECORDING_INDICATOR_TITLE,
  clamp01,
  indicatorShouldShow,
  placeOnEdge,
  shouldForwardLevel,
  snapToNearestEdge,
} = require("./recordingIndicatorPolicy.js");

const PLACEMENT_FILE = "recording-indicator-placement.json";
const DEFAULT_PLACEMENT = { edge: "right", along: 0.62 };

// The meeting-recording pill. A separate window from the dictation bubble:
// the dictation window is the plain URL, and sharing it would fight that pill.
class RecordingIndicatorWindow {
  constructor(windowManager) {
    this.windowManager = windowManager;
    this.enabled = true;
    this.session = null;
    this.hiddenSessionId = null;
    this.expanded = false;
    this.dragging = false;
    this.wantsLevels = false;
    this.micLevel = 0;
    this.systemLevel = 0;
    this.lastLevelAt = 0;
    this.ready = false;
    this.window = null;
    this.byDisplay = null;
    this.crashReloads = 0;
    // Set by IPCHandlers: stop when the recording's renderer is already gone.
    this.onStop = null;
  }

  begin({ sessionId, noteId = null, startedAt = Date.now(), ownerWebContents = null } = {}) {
    if (!sessionId) return;
    const same = this.session?.sessionId === sessionId;
    this.session = {
      sessionId,
      noteId: noteId ?? (same ? this.session.noteId : null),
      startedAt: startedAt || Date.now(),
      title: same ? this.session.title : "",
      ownerWebContents: ownerWebContents || (same ? this.session.ownerWebContents : null),
      screenshotCount: same ? this.session.screenshotCount : 0,
    };
    if (!same) {
      this.expanded = false;
      this.micLevel = 0;
      this.systemLevel = 0;
      this.lastLevelAt = 0;
      if (this.hiddenSessionId !== sessionId) this.hiddenSessionId = null;
    }
    this._syncVisibility();
  }

  // A mismatched id belongs to a session that is still live. No id clears
  // whatever is up, including a pill whose session already ended.
  end(sessionId) {
    if (this.session && sessionId != null && this.session.sessionId !== sessionId) return;
    this.session = null;
    this.expanded = false;
    this.micLevel = 0;
    this.systemLevel = 0;
    this._setWantsLevels(false);
    this._pushState();
    this._hide();
  }

  setEnabled(enabled) {
    this.enabled = enabled !== false;
    this._syncVisibility();
  }

  updateMeta(meta = {}) {
    if (!this.session) return;
    if (typeof meta.title === "string") this.session.title = meta.title.slice(0, 200);
    if (meta.noteId != null && Number.isFinite(Number(meta.noteId))) {
      this.session.noteId = Number(meta.noteId);
    }
    if (Number.isFinite(Number(meta.startedAt)) && Number(meta.startedAt) > 0) {
      this.session.startedAt = Number(meta.startedAt);
    }
    this._pushState();
  }

  noteScreenshot() {
    if (!this.session) return;
    this.session.screenshotCount += 1;
    this._pushState();
  }

  // Mic and system chunks already in the recording pipeline. Nothing is
  // measured, and nothing is sent, unless the pill is on screen. The collapsed
  // pill animates on speech too, so levels flow whether or not it is hovered.
  noteLevel(source, rms) {
    if (!this.wantsLevels) return;
    const level = clamp01(rms);
    if (source === "system") this.systemLevel = level;
    else this.micLevel = level;
    const now = Date.now();
    if (!shouldForwardLevel(this.lastLevelAt, now, LEVEL_INTERVAL_MS)) return;
    this.lastLevelAt = now;
    this._send("recording-indicator-level", {
      mic: this.micLevel,
      system: this.systemLevel,
      at: now,
    });
  }

  state() {
    const session = this.session;
    const visible = this._shouldShow();
    return {
      recording: visible,
      title: session?.title || "",
      noteId: session?.noteId ?? null,
      startedAt: session?.startedAt ?? null,
      screenshotCount: session?.screenshotCount || 0,
      expanded: this.expanded,
    };
  }

  stateFor(event) {
    if (!isFromWindow(event, this.window)) return { recording: false };
    return this.state();
  }

  markReady(event) {
    if (!isFromWindow(event, this.window)) return;
    this.ready = true;
    this.crashReloads = 0;
    this._pushState();
    this._syncVisibility();
  }

  setExpanded(event, expanded) {
    if (!isFromWindow(event, this.window)) return;
    const next = expanded === true;
    if (!next && this.dragging) return;
    if (next === this.expanded) {
      this._setWantsLevels(this._shouldShow());
      return;
    }
    this.expanded = next;
    if (this.window && !this.window.isDestroyed() && this.window.isVisible()) {
      this._place(screen.getDisplayMatching(this.window.getBounds()));
    }
    this._setWantsLevels(this._shouldShow());
    this._pushState();
  }

  setDragging(event, dragging) {
    if (!isFromWindow(event, this.window)) return;
    if (dragging === true && this.window.isVisible()) {
      this.dragging = true;
      void this.windowManager.dragManager?.startWindowDrag(this.window);
      return;
    }
    if (dragging !== false || !this.dragging) return;
    this.dragging = false;
    void this.windowManager.dragManager?.stopWindowDrag().then(() => this._snap());
  }

  handleAction(event, action) {
    if (!isFromWindow(event, this.window) || !this.session) return;
    if (action === "hide") {
      this.hiddenSessionId = this.session.sessionId;
      this._syncVisibility();
      return;
    }
    if (action === "open") {
      this._openNote();
      return;
    }
    if (action === "stop") this._requestStop();
  }

  _shouldShow() {
    const session = this.session;
    return indicatorShouldShow({
      enabled: this.enabled,
      recording: Boolean(session),
      hiddenForSession: Boolean(session) && this.hiddenSessionId === session.sessionId,
    });
  }

  _syncVisibility() {
    if (!this._shouldShow()) {
      this.expanded = false;
      this._setWantsLevels(false);
      this._pushState();
      this._hide();
      return;
    }
    this._ensure();
    this._show();
    this._setWantsLevels(true);
  }

  _setWantsLevels(wanted) {
    const next = wanted === true;
    if (next === this.wantsLevels) return;
    this.wantsLevels = next;
    if (!next) {
      this.micLevel = 0;
      this.systemLevel = 0;
      this.lastLevelAt = 0;
    }
  }

  _requestStop() {
    const session = this.session;
    if (!session) return;
    const owner = session.ownerWebContents;
    if (owner && !owner.isDestroyed?.()) {
      try {
        owner.send("meeting-stop-requested", { sessionId: session.sessionId });
        return;
      } catch {
        // The owner is going away; fall through to the main-process stop.
      }
    }
    this.onStop?.(session.sessionId);
  }

  _openNote() {
    const session = this.session;
    if (!session) return;
    if (session.noteId == null) {
      void this.windowManager.createControlPanelWindow?.({ activate: true });
      return;
    }
    void this.windowManager.queueNoteNavigation?.(
      { noteId: session.noteId, recordingSessionId: session.sessionId },
      { activate: true }
    );
  }

  _ensure() {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const win = new BrowserWindow({
      width: INDICATOR_COLLAPSED.width,
      height: INDICATOR_COLLAPSED.height,
      title: RECORDING_INDICATOR_TITLE,
      webPreferences: {
        preload: path.join(__dirname, "..", "..", "preload.js"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // Hidden, this stays throttled. Shown, timers have to run while the
        // app is not the focused one (the meeting is).
        backgroundThrottling: true,
      },
      frame: false,
      alwaysOnTop: true,
      resizable: false,
      transparent: true,
      backgroundColor: "#00000000",
      show: false,
      skipTaskbar: true,
      focusable: process.platform === "darwin",
      visibleOnAllWorkspaces: process.platform !== "win32",
      fullscreenable: false,
      hasShadow: false,
      acceptFirstMouse: true,
    });
    this.window = win;
    this.ready = false;
    // macOS and Windows leave a content-protected window out of screenshots
    // and screen shares. The capture picker also skips this title.
    win.setContentProtection(true);
    this.windowManager.registerExternalLinkHandlers?.(win, false);
    win.on("close", (event) => {
      if (this.windowManager.isQuitting) return;
      event.preventDefault();
      if (this.session) {
        this.hiddenSessionId = this.session.sessionId;
        this._syncVisibility();
      } else {
        this._hide();
      }
    });
    win.on("closed", () => {
      if (this.window === win) {
        this.window = null;
        this.ready = false;
      }
    });
    win.webContents.on("render-process-gone", (_event, details) => {
      if (this.window !== win) return;
      this.ready = false;
      this.window = null;
      this._setWantsLevels(false);
      debugLogger.warn(
        "Recording indicator renderer gone",
        { reason: details?.reason, exitCode: details?.exitCode },
        "window"
      );
      if (!win.isDestroyed()) win.destroy();
      if (details?.reason === "clean-exit") return;
      if (this.crashReloads >= 2 || !this._shouldShow()) return;
      this.crashReloads += 1;
      this._syncVisibility();
    });
    this.windowManager
      .loadWindowContent?.(win, false, { recordingIndicator: "true" })
      .catch((error) => {
        debugLogger.warn(
          "Failed to load the recording indicator",
          { error: error.message },
          "window"
        );
        if (this.window !== win) return;
        this.window = null;
        this.ready = false;
        if (!win.isDestroyed()) win.destroy();
      });
    return win;
  }

  _show() {
    const win = this.window;
    if (!win || win.isDestroyed() || !this.ready) return;
    const display = win.isVisible()
      ? screen.getDisplayMatching(win.getBounds())
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this._place(display);
    WindowPositionUtil.setupAlwaysOnTop(win);
    win.webContents.setBackgroundThrottling(false);
    if (!win.isVisible()) win.showInactive();
    win.moveTop?.();
    this._pushState();
  }

  _hide() {
    this._setWantsLevels(false);
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    void this.windowManager.dragManager?.stopWindowDrag();
    this.dragging = false;
    win.webContents.setBackgroundThrottling(true);
    if (win.isVisible()) win.hide();
  }

  _place(display) {
    const win = this.window;
    if (!win || win.isDestroyed() || !display) return;
    const area = display.workArea || display.bounds;
    const size = this.expanded ? INDICATOR_EXPANDED : INDICATOR_COLLAPSED;
    const placed = placeOnEdge(this._placementFor(display), size, area, INDICATOR_MARGIN);
    win.setBounds({ x: placed.x, y: placed.y, width: size.width, height: size.height });
  }

  _snap() {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const area = display.workArea || display.bounds;
    const snapped = snapToNearestEdge(bounds, area);
    this._load();
    this.byDisplay[String(display.id)] = snapped;
    this._save();
    this._place(display);
  }

  _placementFor(display) {
    this._load();
    const saved = this.byDisplay[String(display.id)];
    if (
      saved &&
      (saved.edge === "left" ||
        saved.edge === "right" ||
        saved.edge === "top" ||
        saved.edge === "bottom")
    ) {
      return { edge: saved.edge, along: clamp01(saved.along) };
    }
    return DEFAULT_PLACEMENT;
  }

  _placementPath() {
    try {
      return path.join(app.getPath("userData"), PLACEMENT_FILE);
    } catch {
      return null;
    }
  }

  _load() {
    if (this.byDisplay) return;
    this.byDisplay = {};
    const file = this._placementPath();
    if (!file) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && typeof parsed.byDisplay === "object" && parsed.byDisplay) {
        this.byDisplay = parsed.byDisplay;
      }
    } catch {
      // A missing file is the first launch. A broken one starts from the default.
    }
  }

  _save() {
    const file = this._placementPath();
    if (!file || !this.byDisplay) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ byDisplay: this.byDisplay }));
    } catch (error) {
      debugLogger.warn(
        "Recording indicator placement was not saved",
        { error: error.message },
        "window"
      );
    }
  }

  _pushState() {
    this._send("recording-indicator-state", this.state());
  }

  _send(channel, payload) {
    const win = this.window;
    if (!win || win.isDestroyed() || !this.ready) return;
    try {
      win.webContents.send(channel, payload);
    } catch {
      // The window is closing.
    }
  }
}

module.exports = { RecordingIndicatorWindow };
