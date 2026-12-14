import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useAuth } from "./useAuth";
import { usePolicySnapshot } from "./usePolicy";
import { useManagedScopeResolution } from "../stores/enterpriseIdentityStore";
import {
  getSettings,
  selectIsCloudNoteFormattingMode,
  selectPolicyEffectiveSettings,
  selectResolvedNoteFormatting,
  useSettingsStore,
} from "../stores/settingsStore";
import {
  getActionName,
  initializeActions,
  resolveDefaultTemplate,
  useActionsOfKind,
} from "../stores/actionStore";
import {
  runBackgroundAction,
  selectNoteActionState,
  useActionProcessingStore,
} from "../stores/actionProcessingStore";
import { useMeetingRecordingStore } from "../stores/meetingRecordingStore";
import {
  clearAllPendingAutoSummaries,
  clearAutoSummary,
  markAutoSummaryFailed,
  useAutoSummaryStore,
} from "../stores/autoSummaryStore";
import { buildNoteRunInput } from "../helpers/templatePrompts";
import {
  canRunNow,
  hasSummary,
  meetsSummaryThreshold,
  pendingNoteIds,
} from "../helpers/autoSummaryPolicy";
import { isRegenerableNoteTitle } from "../helpers/regenerableNoteTitle";
import {
  parseTranscriptSegments,
  speakerlessTranscriptText,
} from "../utils/parseTranscriptSegments";
import {
  buildLlmTranscript,
  buildMeetingContext,
  collectKnownPeople,
} from "../utils/llmTranscript";
import { isNoteRecorder, recorderLlmLabel, resolveNoteRecorder } from "../utils/noteRecorder";
import { parseNoteParticipants } from "../utils/noteAttendees";
import type { NoteItem } from "../types/electron";
import logger from "../utils/logger";

// Time for the stop write and the speaker-label pass to land in the DB.
const SETTLE_MS = 2000;
// A summary that has not finished by now is reported as failed.
const RUN_TIMEOUT_MS = 15 * 60 * 1000;

function waitForRun(noteId: number): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useActionProcessingStore.subscribe((state) => {
      if (selectNoteActionState(state, noteId).status !== "processing") finish();
    });
    function finish() {
      unsubscribe();
      if (timer) clearTimeout(timer);
      resolve();
    }
    timer = setTimeout(finish, RUN_TIMEOUT_MS);
    if (
      selectNoteActionState(useActionProcessingStore.getState(), noteId).status !== "processing"
    ) {
      finish();
    }
  });
}

/**
 * Writes the AI summary for each meeting that just ended, one at a time, with
 * the note-formatting provider and default template the user already set up.
 * Requests are stored, so a restart resumes them. Mounted once in the control panel.
 */
export function useAutoMeetingSummary(): void {
  const { t } = useTranslation();
  const { user } = useAuth();
  const enabled = useSettingsStore((s) => s.autoSummarizeMeetings);
  const defaultSummaryTemplateId = useSettingsStore((s) => s.defaultSummaryTemplateId);
  const policyState = usePolicySnapshot();
  const enterpriseSetupMode = useSettingsStore((s) => s.enterpriseSetupMode);
  const managed = useManagedScopeResolution("noteFormatting", enterpriseSetupMode);
  const route = useSettingsStore(
    useShallow((settings) => {
      const effective = selectPolicyEffectiveSettings(settings, policyState);
      return {
        isCloudMode: managed.kind === "manual" && selectIsCloudNoteFormattingMode(effective),
        modelId:
          managed.kind === "managed"
            ? managed.model
            : selectResolvedNoteFormatting(effective).model,
      };
    })
  );
  const templates = useActionsOfKind("template");
  const requests = useAutoSummaryStore((s) => s.requests);
  const recordingNoteId = useMeetingRecordingStore((s) => s.recordingNoteId);
  const isStopping = useMeetingRecordingStore((s) => s.isStopping);
  const diarizing = useMeetingRecordingStore((s) => s.diarizingNoteIds);
  const [tick, setTick] = useState(0);
  const running = useRef<number | null>(null);

  useEffect(() => {
    initializeActions().catch(() => undefined);
  }, []);

  // Turning the setting off drops queued work. A failed card keeps its retry.
  useEffect(() => {
    if (!enabled) clearAllPendingAutoSummaries();
  }, [enabled]);

  const context = useRef({ t, user, route, templates, defaultSummaryTemplateId });
  context.current = { t, user, route, templates, defaultSummaryTemplateId };

  const runOne = useCallback(async (noteId: number) => {
    const {
      t: tr,
      user: me,
      route: model,
      templates: all,
      defaultSummaryTemplateId: defaultId,
    } = context.current;
    const note: NoteItem | null = (await window.electronAPI?.getNote?.(noteId)) ?? null;
    if (!note || note.deleted_at || hasSummary(note)) return clearAutoSummary(noteId);
    if (!meetsSummaryThreshold(note) || !isNoteRecorder(note, me?.id)) {
      return clearAutoSummary(noteId);
    }
    const action = resolveDefaultTemplate(all, defaultId);
    if (!action) return markAutoSummaryFailed(noteId);

    const rawTranscript = note.transcript || "";
    const segments = parseTranscriptSegments(rawTranscript);
    const speakerless = speakerlessTranscriptText(segments);
    const isMeetingNote = segments.length > 0 && speakerless === null;
    const identity = resolveNoteRecorder({
      recordedByUser: true,
      user: me,
      recorder: null,
      participants: parseNoteParticipants(note.participants),
    });
    let transcript = speakerless ?? rawTranscript;
    let meetingContext = "";
    let knownPeople: ReturnType<typeof collectKnownPeople> = [];
    if (isMeetingNote) {
      const rows = (await window.electronAPI?.getSpeakerMappings?.(note.id).catch(() => [])) || [];
      const mappings: Record<string, string> = {};
      for (const row of rows) mappings[row.speaker_id] = row.display_name;
      const selfLabel = recorderLlmLabel(identity, true, tr);
      const viewerLabel = me?.name?.trim() || me?.email?.trim() || tr("notes.speaker.you");
      meetingContext = buildMeetingContext(identity, selfLabel);
      transcript = buildLlmTranscript(segments, mappings, selfLabel, tr, viewerLabel);
      knownPeople = collectKnownPeople(identity, mappings, segments);
    } else {
      knownPeople = collectKnownPeople(identity, {}, []);
    }
    const { input, fromSummary, material } = buildNoteRunInput(action, {
      summary: note.enhanced_content ?? null,
      notes: note.content || "",
      meetingContext,
      transcript,
    });
    // Same hash the note editor uses, so a later edit marks the summary stale.
    const contentHash =
      String(((note.content || "") + "\n" + rawTranscript).length) +
      "-" +
      ((note.content || "") + "\n" + rawTranscript).slice(0, 50);
    runBackgroundAction(
      note.id,
      input,
      contentHash,
      { ...action, name: getActionName(action, tr) },
      {
        isCloudMode: model.isCloudMode,
        modelId: model.modelId,
        isMeetingNote,
        hasPlainTranscript: !isMeetingNote && Boolean(rawTranscript),
        knownPeople,
        fromSummary,
        material,
        allowTitleGeneration: isRegenerableNoteTitle(note.title, [
          tr("notes.list.untitledNote"),
          tr("notes.list.newNote"),
          tr("notes.sidebar.newNote"),
        ]),
      },
      {
        noModel: tr("notes.actions.errors.noModel"),
        noEndpoint: tr("notes.actions.errors.noEndpoint"),
        actionFailed: tr("notes.actions.errors.actionFailed"),
      }
    );
    await waitForRun(note.id);
    const after = (await window.electronAPI?.getNote?.(note.id)) ?? null;
    if (!after || after.deleted_at || hasSummary(after)) clearAutoSummary(note.id);
    else markAutoSummaryFailed(note.id);
  }, []);

  const nextId = useMemo(
    () =>
      pendingNoteIds(requests).find((id) =>
        canRunNow({ recordingNoteId, isStopping, diarizing, noteId: id })
      ) ?? null,
    [requests, recordingNoteId, isStopping, diarizing]
  );
  const ready = enabled && nextId != null && context.current.templates.length > 0;

  useEffect(() => {
    if (!ready || nextId == null || running.current != null) return;
    const timer = setTimeout(() => {
      if (running.current != null || getSettings().autoSummarizeMeetings === false) return;
      running.current = nextId;
      runOne(nextId)
        .catch((error: unknown) => {
          logger.warn("Auto summary failed", { error: String(error) }, "meeting");
          markAutoSummaryFailed(nextId);
        })
        .finally(() => {
          running.current = null;
          setTick((value) => value + 1);
        });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [ready, nextId, runOne, tick, templates.length]);
}
