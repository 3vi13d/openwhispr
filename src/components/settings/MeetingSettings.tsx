import { useState } from "react";
import { useManagedScopeResolution } from "../../stores/enterpriseIdentityStore";
import { ShieldCheck } from "../icons";
import { EnterpriseAudioSettings } from "./EnterpriseAudioSettings";
import { useRegistryVersion } from "../../hooks/useRegistryVersion";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { Cloud, Key, Cpu, Network } from "../icons";
import {
  selectMeetingLocalModel,
  selectSavedMeetingLocalModel,
  useSettingsStore,
} from "../../stores/settingsStore";
import { usePolicyModeOptions, usePolicySnapshot } from "../../hooks/usePolicy";
import { isModeAllowedByPolicy } from "../../stores/policyRules";
import { requestSignIn } from "../../utils/requestSignIn";
import { backfillUntitledNoteTitles } from "../../helpers/meetingAutoTitleClient";
import { backfillRecentSummaries } from "../../stores/autoSummaryStore";
import { isNoteRecorder } from "../../utils/noteRecorder";
import { useAuth } from "../../hooks/useAuth";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InferenceModeSelector, SettingsRow } from "../ui/SettingsSection";
import type { InferenceModeOption } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import TranscriptionModelPicker from "../TranscriptionModelPicker";
import SelfHostedPanel from "../SelfHostedPanel";
import type { InferenceMode } from "../../types/electron";
import {
  getMeetingStreamingTranscriptionProviders,
  enterpriseProviderName,
} from "../../models/ModelRegistry";

const MEETING_BYOK_PROVIDER_IDS = getMeetingStreamingTranscriptionProviders().map(
  (provider) => provider.id
);

export function MeetingSpeakerDetectionRow() {
  const { t } = useTranslation();
  const speakerDiarizationEnabled = useSettingsStore((s) => s.speakerDiarizationEnabled);
  const setSpeakerDiarizationEnabled = useSettingsStore((s) => s.setSpeakerDiarizationEnabled);

  return (
    <SettingsRow
      label={t("settings.meeting.speakerDetection.title")}
      description={t("settings.meeting.speakerDetection.description")}
    >
      <Toggle
        ariaLabel={t("settings.meeting.speakerDetection.title")}
        checked={speakerDiarizationEnabled}
        onChange={setSpeakerDiarizationEnabled}
      />
    </SettingsRow>
  );
}

function MeetingEchoCancellationRow() {
  const { t } = useTranslation();
  const meetingAecEnabled = useSettingsStore((s) => s.meetingAecEnabled);
  const setMeetingAecEnabled = useSettingsStore((s) => s.setMeetingAecEnabled);

  return (
    <SettingsRow
      label={t("settingsPage.transcription.aec.toggle.title")}
      description={t("settingsPage.transcription.aec.toggle.description")}
    >
      <Toggle
        ariaLabel={t("settingsPage.transcription.aec.toggle.title")}
        checked={meetingAecEnabled}
        onChange={setMeetingAecEnabled}
      />
    </SettingsRow>
  );
}

// A stereo interface with the mic on its second input records silence on
// Input 1 (#2893). A recording offers the switch once; it never makes it.
export function MeetingMicChannelRow() {
  const { t } = useTranslation();
  const meetingMicChannel = useSettingsStore((s) => s.meetingMicChannel);
  const setMeetingMicChannel = useSettingsStore((s) => s.setMeetingMicChannel);

  return (
    <SettingsRow
      label={t("settings.meeting.micChannel.title")}
      description={t("settings.meeting.micChannel.description")}
    >
      <Select
        value={String(meetingMicChannel)}
        onValueChange={(value) => setMeetingMicChannel(value === "1" ? 1 : 0)}
      >
        <SelectTrigger className="w-40" aria-label={t("settings.meeting.micChannel.title")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="0">{t("settings.meeting.micChannel.input1")}</SelectItem>
          <SelectItem value="1">{t("settings.meeting.micChannel.input2")}</SelectItem>
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}

const noop = () => {};

function ScreenshotInterval({
  id,
  label,
  description,
  value,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <SettingsRow label={label} description={description} htmlFor={id}>
      <Input
        id={id}
        dir="ltr"
        type="number"
        min={2}
        step={1}
        className="w-24"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </SettingsRow>
  );
}

function MeetingAutoSummarySettings() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const enabled = useSettingsStore((s) => s.autoSummarizeMeetings);
  const setEnabled = useSettingsStore((s) => s.setAutoSummarizeMeetings);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState<number | null>(null);

  const backfill = async () => {
    if (busy) return;
    setBusy(true);
    setQueued(null);
    try {
      setQueued(await backfillRecentSummaries((note) => isNoteRecorder(note, user?.id)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsRow
        label={t("settings.meeting.autoSummary.title")}
        description={t("settings.meeting.autoSummary.description")}
      >
        <Toggle
          ariaLabel={t("settings.meeting.autoSummary.title")}
          checked={enabled}
          onChange={setEnabled}
        />
      </SettingsRow>
      <SettingsRow
        label={t("settings.meeting.autoSummary.backfill")}
        description={
          queued == null
            ? t("settings.meeting.autoSummary.backfillDescription")
            : t("settings.meeting.autoSummary.backfillDone", { count: queued })
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void backfill()}
          disabled={busy || !enabled}
        >
          {busy ? t("controlPanel.loading") : t("settings.meeting.autoSummary.backfill")}
        </Button>
      </SettingsRow>
    </>
  );
}

function MeetingFloatingIndicatorSettings() {
  const { t } = useTranslation();
  const enabled = useSettingsStore((s) => s.showFloatingRecordingIndicator);
  const setEnabled = useSettingsStore((s) => s.setShowFloatingRecordingIndicator);
  return (
    <SettingsRow
      label={t("settings.meeting.floatingIndicator.title")}
      description={t("settings.meeting.floatingIndicator.description")}
    >
      <Toggle
        ariaLabel={t("settings.meeting.floatingIndicator.title")}
        checked={enabled}
        onChange={setEnabled}
      />
    </SettingsRow>
  );
}

function MeetingAutoTitleSettings() {
  const { t } = useTranslation();
  const autoTitleNotes = useSettingsStore((s) => s.autoTitleNotes);
  const setAutoTitleNotes = useSettingsStore((s) => s.setAutoTitleNotes);
  const [busy, setBusy] = useState(false);
  const [doneCount, setDoneCount] = useState<number | null>(null);

  const backfill = async () => {
    if (busy) return;
    setBusy(true);
    setDoneCount(null);
    try {
      setDoneCount(await backfillUntitledNoteTitles());
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsRow
        label={t("settings.meeting.autoTitle.title")}
        description={t("settings.meeting.autoTitle.description")}
      >
        <Toggle
          ariaLabel={t("settings.meeting.autoTitle.title")}
          checked={autoTitleNotes}
          onChange={setAutoTitleNotes}
        />
      </SettingsRow>
      <SettingsRow
        label={t("settings.meeting.autoTitle.backfill")}
        description={
          doneCount == null
            ? t("settings.meeting.autoTitle.backfillDescription")
            : t("settings.meeting.autoTitle.backfillDone", { count: doneCount })
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void backfill()}
          disabled={busy || !autoTitleNotes}
        >
          {busy ? t("controlPanel.loading") : t("settings.meeting.autoTitle.backfill")}
        </Button>
      </SettingsRow>
    </>
  );
}

// Off unless the user opts in. Intervals are seconds; the scheduler turns a
// shared screen up and keeps the attendee grid sparse outside the opening and
// ending windows.
function MeetingScreenshotSettings() {
  const { t } = useTranslation();
  const {
    meetingScreenshotsEnabled,
    setMeetingScreenshotsEnabled,
    meetingScreenshotFallbackToDisplay,
    setMeetingScreenshotFallbackToDisplay,
    meetingScreenshotGallerySparseSec,
    setMeetingScreenshotGallerySparseSec,
    meetingScreenshotEdgeWindowSec,
    setMeetingScreenshotEdgeWindowSec,
    meetingScreenshotGalleryDenseSec,
    setMeetingScreenshotGalleryDenseSec,
    meetingScreenshotScreenshareSec,
    setMeetingScreenshotScreenshareSec,
  } = useSettingsStore(
    useShallow((s) => ({
      meetingScreenshotsEnabled: s.meetingScreenshotsEnabled,
      setMeetingScreenshotsEnabled: s.setMeetingScreenshotsEnabled,
      meetingScreenshotFallbackToDisplay: s.meetingScreenshotFallbackToDisplay,
      setMeetingScreenshotFallbackToDisplay: s.setMeetingScreenshotFallbackToDisplay,
      meetingScreenshotGallerySparseSec: s.meetingScreenshotGallerySparseSec,
      setMeetingScreenshotGallerySparseSec: s.setMeetingScreenshotGallerySparseSec,
      meetingScreenshotEdgeWindowSec: s.meetingScreenshotEdgeWindowSec,
      setMeetingScreenshotEdgeWindowSec: s.setMeetingScreenshotEdgeWindowSec,
      meetingScreenshotGalleryDenseSec: s.meetingScreenshotGalleryDenseSec,
      setMeetingScreenshotGalleryDenseSec: s.setMeetingScreenshotGalleryDenseSec,
      meetingScreenshotScreenshareSec: s.meetingScreenshotScreenshareSec,
      setMeetingScreenshotScreenshareSec: s.setMeetingScreenshotScreenshareSec,
    }))
  );

  return (
    <>
      <SettingsRow
        label={t("settings.meeting.screenshots.title")}
        description={t("settings.meeting.screenshots.description")}
      >
        <Toggle
          ariaLabel={t("settings.meeting.screenshots.title")}
          checked={meetingScreenshotsEnabled}
          onChange={setMeetingScreenshotsEnabled}
        />
      </SettingsRow>
      {meetingScreenshotsEnabled && (
        <>
          <ScreenshotInterval
            id="meeting-screenshot-gallery-sparse"
            label={t("settings.meeting.screenshots.gallerySparse")}
            description={t("settings.meeting.screenshots.gallerySparseDescription")}
            value={meetingScreenshotGallerySparseSec}
            onChange={setMeetingScreenshotGallerySparseSec}
          />
          <ScreenshotInterval
            id="meeting-screenshot-edge-window"
            label={t("settings.meeting.screenshots.edgeWindow")}
            description={t("settings.meeting.screenshots.edgeWindowDescription")}
            value={meetingScreenshotEdgeWindowSec}
            onChange={setMeetingScreenshotEdgeWindowSec}
          />
          <ScreenshotInterval
            id="meeting-screenshot-gallery-dense"
            label={t("settings.meeting.screenshots.galleryDense")}
            description={t("settings.meeting.screenshots.galleryDenseDescription")}
            value={meetingScreenshotGalleryDenseSec}
            onChange={setMeetingScreenshotGalleryDenseSec}
          />
          <ScreenshotInterval
            id="meeting-screenshot-screenshare"
            label={t("settings.meeting.screenshots.screenshare")}
            description={t("settings.meeting.screenshots.screenshareDescription")}
            value={meetingScreenshotScreenshareSec}
            onChange={setMeetingScreenshotScreenshareSec}
          />
          <SettingsRow
            label={t("settings.meeting.screenshots.fallback")}
            description={t("settings.meeting.screenshots.fallbackDescription")}
          >
            <Toggle
              ariaLabel={t("settings.meeting.screenshots.fallback")}
              checked={meetingScreenshotFallbackToDisplay}
              onChange={setMeetingScreenshotFallbackToDisplay}
            />
          </SettingsRow>
        </>
      )}
    </>
  );
}

export function MeetingTranscriptionPanel() {
  useRegistryVersion();
  const { t } = useTranslation();
  const policySnapshot = usePolicySnapshot();
  const enterprise = useManagedScopeResolution("transcription", "managed", "realtime");
  const enterpriseAvailable = enterprise.kind === "managed";

  const {
    isSignedIn,
    meetingTranscriptionMode,
    setMeetingTranscriptionMode,
    setMeetingUseLocalWhisper,
    meetingLocalTranscriptionProvider,
    setMeetingLocalTranscriptionProvider,
    selectedLocalModel,
    meetingCloudTranscriptionProvider,
    setMeetingCloudTranscriptionProvider,
    meetingCloudTranscriptionModel,
    setMeetingCloudTranscriptionModel,
    meetingCloudTranscriptionBaseUrl,
    setMeetingCloudTranscriptionBaseUrl,
    setMeetingCloudTranscriptionMode,
    meetingRemoteTranscriptionUrl,
    setMeetingRemoteTranscriptionUrl,
    meetingRemoteTranscriptionModel,
    setMeetingRemoteTranscriptionModel,
    selfHostedHeaders,
    setSelfHostedSttHeaders,
    enterpriseTranscriptionSetupMode,
  } = useSettingsStore(
    useShallow((s) => ({
      isSignedIn: s.isSignedIn,
      meetingTranscriptionMode: s.meetingTranscriptionMode,
      setMeetingTranscriptionMode: s.setMeetingTranscriptionMode,
      setMeetingUseLocalWhisper: s.setMeetingUseLocalWhisper,
      meetingLocalTranscriptionProvider: s.meetingLocalTranscriptionProvider,
      setMeetingLocalTranscriptionProvider: s.setMeetingLocalTranscriptionProvider,
      selectedLocalModel: selectSavedMeetingLocalModel(s),
      meetingCloudTranscriptionProvider: s.meetingCloudTranscriptionProvider,
      setMeetingCloudTranscriptionProvider: s.setMeetingCloudTranscriptionProvider,
      meetingCloudTranscriptionModel: s.meetingCloudTranscriptionModel,
      setMeetingCloudTranscriptionModel: s.setMeetingCloudTranscriptionModel,
      meetingCloudTranscriptionBaseUrl: s.meetingCloudTranscriptionBaseUrl,
      setMeetingCloudTranscriptionBaseUrl: s.setMeetingCloudTranscriptionBaseUrl,
      setMeetingCloudTranscriptionMode: s.setMeetingCloudTranscriptionMode,
      meetingRemoteTranscriptionUrl: s.meetingRemoteTranscriptionUrl,
      setMeetingRemoteTranscriptionUrl: s.setMeetingRemoteTranscriptionUrl,
      meetingRemoteTranscriptionModel: s.meetingRemoteTranscriptionModel,
      setMeetingRemoteTranscriptionModel: s.setMeetingRemoteTranscriptionModel,
      selfHostedHeaders: s.selfHostedSttHeaders?.meeting,
      setSelfHostedSttHeaders: s.setSelfHostedSttHeaders,
      enterpriseTranscriptionSetupMode: s.enterpriseTranscriptionSetupMode,
    }))
  );
  const managed = useManagedScopeResolution(
    "transcription",
    enterpriseTranscriptionSetupMode,
    "realtime"
  );
  const managedActive = managed.kind === "managed";
  const managedRequired =
    managedActive && (managed.mode === "managed_required" || !managed.allowManualSetup);
  const {
    modes: transcriptionModes,
    effectiveMode: effectiveTranscriptionMode,
    isModeAllowed,
  } = usePolicyModeOptions<InferenceModeOption>(
    [
      {
        id: "openwhispr",
        label: t("settingsPage.transcription.modes.openwhispr"),
        description: t("settingsPage.transcription.modes.openwhisprDesc"),
        icon: <Cloud className="w-4 h-4" />,
        disabled: !isSignedIn,
        signInRequired: !isSignedIn,
      },
      {
        id: "providers",
        label: t("settingsPage.transcription.modes.providers"),
        description: t("settingsPage.transcription.modes.providersDesc"),
        icon: <Key className="w-4 h-4" />,
      },
      {
        id: "local",
        label: t("settingsPage.transcription.modes.local"),
        description: t("settingsPage.transcription.modes.localDesc"),
        icon: <Cpu className="w-4 h-4" />,
      },
      {
        id: "self-hosted",
        label: t("settingsPage.transcription.modes.selfHosted"),
        description: t("settingsPage.transcription.modes.selfHostedDesc"),
        icon: <Network className="w-4 h-4" />,
      },
      ...(enterpriseAvailable
        ? [
            {
              id: "enterprise" as const,
              label: t("settingsPage.transcription.modes.enterprise"),
              description: t("settingsPage.transcription.modes.enterpriseDesc"),
              icon: <ShieldCheck className="w-4 h-4" />,
            },
          ]
        : []),
    ],
    "transcription",
    meetingTranscriptionMode,
    {
      byokProviders: MEETING_BYOK_PROVIDER_IDS,
      enterpriseProviders: ["azure", "openai-compatible"],
    }
  );
  const handleTranscriptionModeSelect = (mode: InferenceMode) => {
    if (!isModeAllowed(mode)) return;
    if (mode === "openwhispr" && !isSignedIn) {
      requestSignIn();
      return;
    }
    // Only the explicit enterprise controls change the setup mode dictation and uploads
    // share. Managed setup outranks the personal mode, which stays as the user left it
    // so "Use personal setup" returns to it.
    if (mode === "enterprise") {
      useSettingsStore.getState().setEnterpriseTranscriptionSetupMode("managed");
      return;
    }
    if (mode === effectiveTranscriptionMode) return;
    setMeetingTranscriptionMode(mode);
    setMeetingUseLocalWhisper(mode === "local");
    setMeetingCloudTranscriptionMode(mode === "openwhispr" ? "openwhispr" : "byok");
  };

  const renderTranscriptionPicker = (mode: "cloud" | "local") => (
    <TranscriptionModelPicker
      streamingOnly
      transcriptionContext="meeting"
      selectedCloudProvider={meetingCloudTranscriptionProvider}
      onCloudProviderSelect={setMeetingCloudTranscriptionProvider}
      selectedCloudModel={meetingCloudTranscriptionModel}
      onCloudModelSelect={setMeetingCloudTranscriptionModel}
      selectedLocalModel={selectedLocalModel}
      onLocalModelSelect={selectMeetingLocalModel}
      selectedLocalProvider={meetingLocalTranscriptionProvider}
      onLocalProviderSelect={setMeetingLocalTranscriptionProvider}
      useLocalWhisper={mode === "local"}
      onModeChange={noop}
      mode={mode}
      cloudTranscriptionBaseUrl={meetingCloudTranscriptionBaseUrl}
      setCloudTranscriptionBaseUrl={setMeetingCloudTranscriptionBaseUrl}
      variant="settings"
    />
  );

  // Only true when the org's policy actually allows the enterprise
  // transcription mode — an empty list can also mean e.g. a self-hosted-only
  // policy, where this specific explanation would be false.
  const emptyListIsEnterpriseOnly =
    transcriptionModes.length === 0 &&
    isModeAllowedByPolicy(policySnapshot, "transcription", "enterprise");

  return (
    <div className="space-y-3">
      <EnterpriseAudioSettings />
      {managedActive && (
        <div className="rounded-lg border border-brand-solid/20 bg-brand-solid/[0.03] p-3">
          <p className="text-sm font-medium">
            {t("settingsPage.aiModels.managedEnterprise.title")}
          </p>
          <p className="text-xs text-secondary">
            {enterpriseProviderName(managed.provider)} · {managed.model}
          </p>
          {!managedRequired && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-2"
              onClick={() =>
                useSettingsStore.getState().setEnterpriseTranscriptionSetupMode("manual")
              }
            >
              {t("settingsPage.aiModels.managedEnterprise.usePersonalSetup")}
            </Button>
          )}
        </div>
      )}
      {emptyListIsEnterpriseOnly && (
        <p className="text-sm text-secondary">
          {t("settingsPage.transcription.meetingEnterpriseOnly")}
        </p>
      )}
      {managed.kind === "error" ? (
        <p role="alert" className="text-sm text-red">
          {managed.messageKey ? t(managed.messageKey) : managed.message}
        </p>
      ) : (
        <InferenceModeSelector
          modes={
            managedActive
              ? transcriptionModes.filter((mode) => mode.id === "enterprise")
              : transcriptionModes
          }
          activeMode={managedActive ? "enterprise" : effectiveTranscriptionMode}
          onSelect={handleTranscriptionModeSelect}
        />
      )}

      {managed.kind === "manual" && effectiveTranscriptionMode === "openwhispr" && !isSignedIn && (
        <p className="text-sm text-secondary">
          {t("settingsPage.transcription.meetingCloudSignedOut")}{" "}
          <Button variant="link" className="h-auto p-0" onClick={requestSignIn}>
            {t("common.signIn")}
          </Button>
        </p>
      )}
      {managed.kind === "manual" &&
        effectiveTranscriptionMode === "providers" &&
        renderTranscriptionPicker("cloud")}
      {managed.kind === "manual" &&
        effectiveTranscriptionMode === "local" &&
        renderTranscriptionPicker("local")}
      {managed.kind === "manual" && effectiveTranscriptionMode === "self-hosted" && (
        <SelfHostedPanel
          service="transcription"
          url={meetingRemoteTranscriptionUrl}
          onUrlChange={setMeetingRemoteTranscriptionUrl}
          model={meetingRemoteTranscriptionModel}
          onModelChange={setMeetingRemoteTranscriptionModel}
          headers={selfHostedHeaders}
          onHeadersChange={(rows) => setSelfHostedSttHeaders("meeting", rows)}
        />
      )}
      <MeetingSpeakerDetectionRow />
      <MeetingMicChannelRow />
      <MeetingEchoCancellationRow />
      <MeetingAutoTitleSettings />
      <MeetingAutoSummarySettings />
      <MeetingFloatingIndicatorSettings />
      <MeetingScreenshotSettings />
    </div>
  );
}
