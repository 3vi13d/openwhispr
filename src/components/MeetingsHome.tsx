import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./lib/utils";
import { useUiLocale } from "../hooks/useUiLocale";
import { Button } from "./ui/button";
import { PAGE_CONTENT_WIDTH_CLASS } from "./ui/pageWidth";
import { Loader2, MessageSquareText, Mic, Sparkles, Square } from "./icons";
import { requestAutoSummary, useAutoSummaryStore } from "../stores/autoSummaryStore";
import { useActionProcessingStore } from "../stores/actionProcessingStore";
import { summaryCardState } from "../helpers/autoSummaryPolicy";
import ThemedEmptyIllustration from "./ui/ThemedEmptyIllustration";
import { BIDI_VALUE_TOKEN, BidiInterpolatedText } from "./ui/BidiInterpolatedText";
import notesEmptyLight from "../assets/empty-states/notes-empty-light.svg";
import notesEmptyDark from "../assets/empty-states/notes-empty-dark.svg";
import type { NoteItem } from "../types/electron";
import { formatDateGroup, normalizeDbDate } from "../utils/dateFormatting";
import { formatMmSs } from "../utils/formatDuration";
import { formatMeetingListMeta } from "../utils/meetingTiming";
import { useUpcomingEvents } from "../hooks/useUpcomingEvents";
import UpcomingMeetings from "./UpcomingMeetings";
import { stopRecording, useMeetingRecordingStore } from "../stores/meetingRecordingStore";
import {
  usePolicySnapshot,
  useTranscriptionChoiceRefusal,
  useTranscriptionContextAllowed,
} from "../hooks/usePolicy";
import { meetingRecordingRefusal } from "../stores/policyRules";
import { MEETING_RECORDING_REFUSAL_KEYS } from "./notes/shared";
import { meetingStartRefusalKey } from "../helpers/trayActionPolicy";
import { useToast } from "./ui/useToast";
import logger from "../utils/logger";
import { hasMeetingSummary, meetingNotePreview } from "../utils/meetingNotePreview";
import type { NoteOpenView } from "../utils/pendingNoteView";

interface MeetingsHomeProps {
  userName?: string | null;
  onOpenNote: (
    noteId: number,
    folderId: number | null,
    spaceId?: number | null,
    view?: NoteOpenView
  ) => void;
  onOpenIntegrations: () => void;
}

const RECENT_MEETING_LIMIT = 40;
// A successful start returns before the mic is live. Hold the button so a
// second click can't open another note while the first one is still starting.
const START_PENDING_MS = 8000;

function openView(note: Pick<NoteItem, "enhanced_content">): NoteOpenView {
  return hasMeetingSummary(note) ? "enhanced" : "transcript";
}

function noteTime(createdAt: string, locale: string): string {
  const date = normalizeDbDate(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

function MeetingsHome({ userName, onOpenNote, onOpenIntegrations }: MeetingsHomeProps) {
  const { t } = useTranslation();
  const locale = useUiLocale();
  const { toast } = useToast();
  const { events, isLoading: eventsLoading, isConnected } = useUpcomingEvents();
  const isRecording = useMeetingRecordingStore((s) => s.isRecording);
  const recordingNoteId = useMeetingRecordingStore((s) => s.recordingNoteId);
  const recordingNoteTitle = useMeetingRecordingStore((s) => s.recordingNoteTitle);
  const recordingFolderId = useMeetingRecordingStore((s) => s.recordingFolderId);
  const recordingStartedAt = useMeetingRecordingStore((s) => s.recordingStartedAt);
  const recordingAllowed = useTranscriptionContextAllowed("meeting");
  const recordingRefusal = meetingRecordingRefusal(usePolicySnapshot());
  const recordingChoiceRefusal = useTranscriptionChoiceRefusal("meeting");
  const summaryRequests = useAutoSummaryStore((s) => s.requests);
  const actionStates = useActionProcessingStore((s) => s.noteStates);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // State updates after the click, so a second click in the same turn checks this.
  const startLock = useRef(false);

  const firstName = userName?.trim().split(/\s+/)[0];
  const hasNotes = notes.length > 0;
  const disabledReason = recordingAllowed
    ? undefined
    : t(recordingChoiceRefusal?.messageKey ?? MEETING_RECORDING_REFUSAL_KEYS[recordingRefusal]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const next = (await window.electronAPI?.getNotes?.("meeting", RECENT_MEETING_LIMIT)) ?? [];
        if (!cancelled) setNotes(next);
      } catch (error) {
        logger.warn("Failed to load meeting notes", { error: String(error) }, "meeting");
      } finally {
        if (!cancelled) setNotesLoading(false);
      }
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 300);
    };
    void load();
    const stops = [
      window.electronAPI?.onNoteAdded?.(schedule),
      window.electronAPI?.onNoteUpdated?.(schedule),
      window.electronAPI?.onNoteDeleted?.(schedule),
      window.electronAPI?.onNoteSynced?.(schedule),
      window.electronAPI?.onDatabaseAccountScopeChanged?.(schedule),
    ];
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      for (const stop of stops) stop?.();
    };
  }, []);

  useEffect(() => {
    if (!isRecording) return;
    startLock.current = false;
    setStarting(false);
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isRecording]);

  useEffect(
    () => () => {
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
    },
    []
  );

  const groupedNotes = useMemo(() => {
    const ordered = [...notes].sort(
      (a, b) => normalizeDbDate(b.created_at).getTime() - normalizeDbDate(a.created_at).getTime()
    );
    const groups: { label: string; items: NoteItem[] }[] = [];
    let currentLabel: string | null = null;
    for (const note of ordered) {
      const label = formatDateGroup(note.created_at, t, locale);
      if (label !== currentLabel) {
        groups.push({ label, items: [note] });
        currentLabel = label;
      } else {
        groups[groups.length - 1].items.push(note);
      }
    }
    return groups;
  }, [notes, t, locale]);

  const elapsed =
    isRecording && recordingStartedAt != null
      ? formatMmSs(Math.floor((now - recordingStartedAt) / 1000))
      : null;

  const releaseStart = () => {
    startLock.current = false;
    setStarting(false);
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
  };

  const start = async () => {
    if (startLock.current || isRecording || !recordingAllowed) return;
    startLock.current = true;
    setStarting(true);
    pendingTimer.current = setTimeout(releaseStart, START_PENDING_MS);
    try {
      // Same start as the pill menu and the meeting hotkey: a meeting note,
      // the current calendar event when one is already underway, then capture.
      const result = await window.electronAPI?.startManualMeeting?.();
      if (result && result.success === false) {
        toast({ title: t(meetingStartRefusalKey(result.code)), variant: "default" });
        releaseStart();
      }
    } catch (error) {
      logger.warn("Failed to start meeting recording", { error: String(error) }, "meeting");
      releaseStart();
    }
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await stopRecording();
    } finally {
      setStopping(false);
    }
  };

  const openLiveNote = () => {
    if (recordingNoteId == null) return;
    onOpenNote(recordingNoteId, recordingFolderId);
  };

  const upcoming = (
    <div>
      <h3 className="mb-2 text-sm text-secondary">{t("homeMeetings.upcoming")}</h3>
      <UpcomingMeetings
        events={events}
        isLoading={eventsLoading}
        isConnected={isConnected}
        onConnectCalendar={onOpenIntegrations}
      />
    </div>
  );

  return (
    <div className={cn(PAGE_CONTENT_WIDTH_CLASS, "px-6 pt-4 pb-6")}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {/* Hidden until the first load settles, so a returning user isn't greeted as new. */}
        <div className={cn("min-w-0", notesLoading && !hasNotes && "invisible")}>
          <h2 className="text-xl text-primary">
            {firstName ? (
              <BidiInterpolatedText
                text={t(
                  hasNotes
                    ? "controlPanel.history.welcomeBackNamed"
                    : "controlPanel.history.welcomeNamed",
                  { name: BIDI_VALUE_TOKEN }
                )}
                value={firstName}
                dir="auto"
              />
            ) : (
              t(hasNotes ? "controlPanel.history.welcomeBack" : "controlPanel.history.welcome")
            )}
          </h2>
          {!isRecording && (
            <p className="mt-1 max-w-md text-sm text-secondary">{t("homeMeetings.startHint")}</p>
          )}
        </div>
        {isRecording ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openLiveNote}
              disabled={recordingNoteId == null}
              aria-label={t("homeMeetings.openRecording")}
              className={cn(
                "flex h-12 max-w-full items-center gap-2 rounded-full border border-brand-solid/20 bg-surface-primary px-3.5",
                "text-start transition-colors hover:border-brand-solid/40",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/30",
                "disabled:cursor-default disabled:hover:border-brand-solid/20"
              )}
            >
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-pulse rounded-full bg-green-solid opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-green-solid" />
              </span>
              <span className="text-sm font-medium text-primary">
                {t("homeMeetings.recording")}
              </span>
              {recordingNoteTitle && (
                <span dir="auto" className="max-w-40 truncate text-sm text-secondary">
                  {recordingNoteTitle}
                </span>
              )}
              {elapsed && (
                <span className="text-sm font-medium tabular-nums text-secondary">{elapsed}</span>
              )}
            </button>
            <Button
              variant="outline"
              size="lg"
              onClick={() => void stop()}
              disabled={stopping}
              aria-label={t("notes.editor.stop")}
            >
              {stopping ? <Loader2 className="animate-spin" /> : <Square size={14} />}
              {t("notes.editor.stop")}
            </Button>
          </div>
        ) : (
          <Button
            size="lg"
            onClick={() => void start()}
            disabled={!recordingAllowed || starting}
            aria-describedby={disabledReason ? "home-record-reason" : undefined}
            title={disabledReason}
          >
            {starting ? <Loader2 className="animate-spin" /> : <Mic size={16} />}
            {t("notes.editor.startRecording")}
          </Button>
        )}
      </div>
      {disabledReason && !isRecording && (
        <span id="home-record-reason" hidden>
          {disabledReason}
        </span>
      )}

      <div className="flex gap-8">
        <section className="min-w-0 flex-1">
          <h3 className="mb-2 text-sm text-secondary">{t("homeMeetings.recent")}</h3>
          {notesLoading && notes.length === 0 ? (
            <div className="rounded-2xl border border-default/70 bg-surface-primary/50 dark:bg-surface-primary/60">
              <div className="flex items-center justify-center gap-2 py-10">
                <Loader2 size={14} className="animate-spin text-brand-solid" />
                <span className="text-sm text-secondary">{t("controlPanel.loading")}</span>
              </div>
            </div>
          ) : notes.length === 0 ? (
            <div className="flex min-h-64 flex-col items-center px-4 pt-6 text-center">
              <ThemedEmptyIllustration
                light={notesEmptyLight}
                dark={notesEmptyDark}
                width={327}
                height={117}
                className="[mask-image:linear-gradient(to_right,transparent,black_20%,black_80%,transparent)]"
              />
              <h2 className="mt-6 text-lg font-semibold text-primary">
                {t("homeMeetings.emptyTitle")}
              </h2>
              <p className="mt-2 max-w-md text-sm text-secondary">
                {t("homeMeetings.emptyDescription")}
              </p>
            </div>
          ) : (
            groupedNotes.map((group, index) => (
              <div key={group.label} className={index > 0 ? "mt-6" : ""}>
                <div className="sticky -top-1 z-10 -mx-6 px-6 pt-2 pb-2.5 bg-surface-primary">
                  <span className="text-sm text-secondary">{group.label}</span>
                </div>
                <div className="relative z-0 overflow-clip rounded-2xl border border-default/70 bg-surface-primary/50 divide-y divide-default/60 dark:bg-surface-primary/60">
                  {group.items.map((note) => {
                    const preview = meetingNotePreview(note);
                    const meetingMeta = formatMeetingListMeta(note, locale);
                    const live = isRecording && note.id === recordingNoteId;
                    const summary = hasMeetingSummary(note);
                    const summaryState = summaryCardState({
                      summary,
                      processing: !live && actionStates[note.id]?.status === "processing",
                      request: live ? undefined : summaryRequests[note.id],
                    });
                    const open = (view: NoteOpenView) =>
                      onOpenNote(note.id, note.folder_id, note.space_id, view);
                    return (
                      <div
                        key={note.id}
                        className="flex w-full items-start gap-3 px-4 py-3 transition-colors hover:bg-text-primary/4"
                      >
                        <button
                          type="button"
                          onClick={() => open(openView(note))}
                          className="flex min-w-0 flex-1 items-start gap-3 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus/30"
                        >
                          <span className="w-24 shrink-0 pt-0.5 text-xs tabular-nums text-secondary">
                            <span className="block">{noteTime(note.created_at, locale)}</span>
                            {meetingMeta && (
                              <span className="mt-0.5 block text-[11px] leading-snug text-secondary/80">
                                {meetingMeta}
                              </span>
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                              {live && (
                                <span className="relative flex h-1.5 w-1.5 shrink-0">
                                  <span className="absolute inline-flex h-full w-full animate-pulse rounded-full bg-green-solid opacity-75" />
                                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-green-solid" />
                                </span>
                              )}
                              <span
                                dir="auto"
                                className="truncate text-sm font-medium text-primary"
                              >
                                {note.title || t("notes.list.untitled")}
                              </span>
                            </span>
                            {preview && (
                              <span
                                dir="auto"
                                className="mt-0.5 line-clamp-2 block text-sm text-primary/70"
                              >
                                {preview}
                              </span>
                            )}
                          </span>
                        </button>
                        <span className="flex shrink-0 items-center gap-1 pt-0.5">
                          <button
                            type="button"
                            onClick={() => open("transcript")}
                            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-secondary hover:bg-text-primary/6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus/30"
                          >
                            <MessageSquareText size={12} />
                            {t("notes.editor.transcript")}
                          </button>
                          {summaryState === "generating" && (
                            <span
                              role="status"
                              className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-secondary"
                            >
                              <Loader2 size={12} className="animate-spin" />
                              {t("homeMeetings.summaryGenerating")}
                            </span>
                          )}
                          {summaryState === "failed" && (
                            <button
                              type="button"
                              onClick={() => requestAutoSummary(note.id)}
                              className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-secondary/70 hover:bg-text-primary/6 hover:text-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus/30"
                            >
                              <Sparkles size={12} />
                              {t("homeMeetings.summaryFailed")}
                            </button>
                          )}
                          {summaryState === "ready" && (
                            <button
                              type="button"
                              onClick={() => open("enhanced")}
                              className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-secondary hover:bg-text-primary/6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus/30"
                            >
                              <Sparkles size={12} />
                              {t("notes.editor.aiSummary")}
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </section>
        <section className="hidden w-80 shrink-0 md:block">{upcoming}</section>
      </div>
      <section className="mt-8 md:hidden">
        <h3 className="mb-2 text-sm text-secondary">{t("homeMeetings.upcoming")}</h3>
        <UpcomingMeetings
          events={events}
          isLoading={eventsLoading}
          isConnected={isConnected}
          onConnectCalendar={onOpenIntegrations}
        />
      </section>
    </div>
  );
}

export default memo(MeetingsHome);
