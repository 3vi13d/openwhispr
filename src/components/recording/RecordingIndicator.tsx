import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Square } from "../icons";
import { cn } from "../lib/utils";
import {
  barLevelFraction,
  indicatorVisual,
  initialSpeechActivity,
  stepSpeechActivity,
} from "../../helpers/recordingIndicatorPolicy";

interface SpeechActivity {
  smoothed: number;
  speaking: boolean;
  level: number;
}

interface IndicatorState {
  recording: boolean;
  title: string;
  noteId: number | null;
  startedAt: number | null;
  screenshotCount: number;
  expanded: boolean;
}

interface LevelSample {
  mic: number;
  system: number;
  at: number;
}

const EMPTY: IndicatorState = {
  recording: false,
  title: "",
  noteId: null,
  startedAt: null,
  screenshotCount: 0,
  expanded: false,
};

const BAR_COUNT = 4;
const DRAG_SLOP_PX = 4;
// Sampled from src/assets/icon.png: the upper blue is #2A5DD7 and the lower
// blue is #1647C3. White on both clears WCAG AA.
const INDICATOR_FILL = "linear-gradient(165deg, #2A5DD7 0%, #1647C3 100%)";

// Resting bar heights (the still mark). While speech is detected the bars
// follow the level, so the collapsed pill moves without being hovered.
const MARK_BARS = [
  { x: 8.15, rest: 5.8 },
  { x: 11.22, rest: 9.7 },
  { x: 14.3, rest: 5.8 },
];
const MARK_MAX_HEIGHT = 11.5;

function WaveformMark({
  className,
  level = 0,
  active = false,
}: {
  className?: string;
  level?: number;
  active?: boolean;
}) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="8.15" fill="none" stroke="currentColor" strokeWidth="1.6" />
      {MARK_BARS.map((bar, index) => {
        const phase = 0.65 + 0.35 * Math.sin(index * 1.7 + level * 8);
        const scaled = barLevelFraction(level) * phase * MARK_MAX_HEIGHT;
        const height = active ? Math.max(3, Math.min(MARK_MAX_HEIGHT, scaled)) : bar.rest;
        return (
          <rect
            key={bar.x}
            x={bar.x}
            y={12 - height / 2}
            width="1.55"
            height={height}
            rx="0.75"
            fill="currentColor"
          />
        );
      })}
    </svg>
  );
}

function formatElapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

function barHeight(level: number, index: number) {
  const phase = 0.65 + 0.35 * Math.sin(index * 1.7 + level * 8);
  const scaled = barLevelFraction(level) * 100 * phase;
  return `${Math.max(18, Math.min(100, scaled))}%`;
}

function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const apply = () => setReduce(query.matches);
    apply();
    query.addEventListener?.("change", apply);
    return () => query.removeEventListener?.("change", apply);
  }, []);
  return reduce;
}

export default function RecordingIndicator() {
  const { t } = useTranslation();
  const reduceMotion = useReduceMotion();
  const [state, setState] = useState<IndicatorState>(EMPTY);
  const [expanded, setExpanded] = useState(false);
  const [speech, setSpeech] = useState<SpeechActivity>(initialSpeechActivity());
  const [levelTick, setLevelTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const speechRef = useRef(speech);
  const lastAt = useRef(0);
  const dragging = useRef(false);
  const suppressClick = useRef(false);
  const hover = useRef(false);
  speechRef.current = speech;

  useEffect(() => {
    const api = window.electronAPI;
    const apply = (next: IndicatorState) => {
      setState(next);
      if (!next.recording) setExpanded(false);
    };
    const unsubscribeState = api?.onRecordingIndicatorState?.(apply);
    const unsubscribeLevel = api?.onRecordingIndicatorLevel?.((sample: LevelSample) => {
      const at = Number(sample?.at) || Date.now();
      const dtMs = lastAt.current > 0 ? at - lastAt.current : 50;
      lastAt.current = at;
      const next = stepSpeechActivity(speechRef.current, {
        mic: sample?.mic,
        system: sample?.system,
        dtMs,
      });
      speechRef.current = next;
      setSpeech(next);
      setLevelTick((tick) => tick + 1);
    });
    api?.recordingIndicatorReady?.();
    void api?.getRecordingIndicatorState?.().then((next) => {
      if (next) apply(next);
    });
    return () => {
      unsubscribeState?.();
      unsubscribeLevel?.();
    };
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expanded]);

  useEffect(() => {
    if (state.recording) return;
    const reset = initialSpeechActivity();
    speechRef.current = reset;
    lastAt.current = 0;
    setSpeech(reset);
  }, [state.recording]);

  useEffect(() => {
    if (!state.recording) return;
    const id = window.setTimeout(() => {
      const next = stepSpeechActivity(speechRef.current, { mic: 0, system: 0, dtMs: 401 });
      speechRef.current = next;
      setSpeech(next);
    }, 400);
    return () => window.clearTimeout(id);
  }, [state.recording, levelTick]);

  const tellExpanded = (next: boolean) => {
    setExpanded(next);
    window.electronAPI?.recordingIndicatorSetExpanded?.(next);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("[data-indicator-action]")) return;
    dragging.current = false;
    const startX = event.screenX;
    const startY = event.screenY;
    const move = (ev: PointerEvent) => {
      if (dragging.current) return;
      if (Math.hypot(ev.screenX - startX, ev.screenY - startY) < DRAG_SLOP_PX) return;
      dragging.current = true;
      window.electronAPI?.recordingIndicatorDrag?.(true);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (dragging.current) {
        dragging.current = false;
        suppressClick.current = true;
        window.electronAPI?.recordingIndicatorDrag?.(false);
        tellExpanded(hover.current);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!state.recording) {
    return <div className="recording-indicator-window h-screen w-screen" />;
  }

  const visual = indicatorVisual({
    speaking: speech.speaking,
    smoothed: speech.smoothed,
    reduceMotion,
  });
  const title = state.title.trim() || t("settings.meeting.floatingIndicator.recording");
  const elapsed = state.startedAt ? formatElapsed(now - state.startedAt) : "0:00";

  return (
    <div
      className="recording-indicator-window h-screen w-screen"
      onMouseEnter={() => {
        hover.current = true;
        tellExpanded(true);
      }}
      onMouseLeave={() => {
        hover.current = false;
        tellExpanded(false);
      }}
      onPointerDown={onPointerDown}
    >
      <div
        className={cn(
          "flex h-full w-full items-center text-white shadow-elevated",
          expanded ? "gap-2 rounded-full px-3" : "justify-center rounded-[13px]"
        )}
        style={{ backgroundImage: INDICATOR_FILL }}
      >
        {expanded ? (
          <span className="flex h-4 w-4 shrink-0 items-end justify-center" aria-hidden="true">
            {visual.bars ? (
              <span className="flex h-4 items-end gap-0.5">
                {Array.from({ length: BAR_COUNT }, (_, index) => (
                  <span
                    key={index}
                    className="w-0.75 origin-bottom rounded-full bg-white"
                    style={{ height: barHeight(speech.smoothed, index) }}
                  />
                ))}
              </span>
            ) : (
              <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white">
                <span
                  className="h-2 w-2 rounded-full bg-[#E11D2E]"
                  style={{ opacity: visual.opacity }}
                />
              </span>
            )}
          </span>
        ) : (
          <WaveformMark
            className="h-8 w-8 text-white"
            active={visual.bars}
            level={speech.smoothed}
          />
        )}
        {expanded && (
          <>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left text-xs font-medium text-white"
              title={t("settings.meeting.floatingIndicator.openNote")}
              onClick={() => {
                if (suppressClick.current) {
                  suppressClick.current = false;
                  return;
                }
                window.electronAPI?.recordingIndicatorAction?.("open");
              }}
            >
              {title}
            </button>
            <span className="shrink-0 text-xs tabular-nums text-white/80" aria-label={elapsed}>
              {elapsed}
            </span>
            {state.screenshotCount > 0 && (
              <span
                className="shrink-0 text-xs tabular-nums text-white/80"
                title={t("settings.meeting.floatingIndicator.screenshots", {
                  count: state.screenshotCount,
                })}
              >
                {state.screenshotCount}
              </span>
            )}
            <button
              type="button"
              data-indicator-action="stop"
              aria-label={t("settings.meeting.floatingIndicator.stop")}
              title={t("settings.meeting.floatingIndicator.stop")}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white"
              onClick={() => window.electronAPI?.recordingIndicatorAction?.("stop")}
            >
              <Square size={12} fill="currentColor" />
            </button>
            <button
              type="button"
              data-indicator-action="hide"
              aria-label={t("settings.meeting.floatingIndicator.hide")}
              title={t("settings.meeting.floatingIndicator.hide")}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm text-white/85"
              onClick={() => window.electronAPI?.recordingIndicatorAction?.("hide")}
            >
              ×
            </button>
          </>
        )}
      </div>
    </div>
  );
}
