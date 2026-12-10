// Pure matching for auto-titled meeting notes. Shared with the renderer (Vite
// ESM) and main (require(esm)). No Electron, no settings store.

export const STARTED_WITHIN_MS = 10 * 60 * 1000;
export const STARTS_WITHIN_MS = 5 * 60 * 1000;
const MAX_TITLE_WORDS = 8;

const DEFAULT_TITLES = new Set(["", "untitled note", "new note", "untitled"]);

export function isDefaultNoteTitle(title) {
  return DEFAULT_TITLES.has(
    String(title ?? "")
      .trim()
      .toLowerCase()
  );
}

export function parseEventInstant(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const parsed = Date.parse(hasZone ? trimmed : `${trimmed.replace(" ", "T")}Z`);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The calendar event a recording at `at` should take its title from.
 * Ongoing events win, then ones starting within 5 minutes, then ones that
 * started within the last 10 minutes. The closest start wins inside a tier.
 */
export function pickRecordingCalendarEvent(events, at) {
  let best = null;
  for (const event of events || []) {
    if (!event || event.id == null) continue;
    if (event.is_all_day === 1 || event.is_all_day === true) continue;
    if (event.self_response_status === "declined") continue;
    if (event.status && event.status !== "confirmed" && event.status !== "tentative") continue;
    const start = parseEventInstant(event.start_time);
    const end = parseEventInstant(event.end_time);
    if (start == null || end == null || end <= start) continue;
    const ongoing = start <= at && at < end;
    const startedRecently = at - STARTED_WITHIN_MS <= start && start <= at;
    const startsSoon = at < start && start <= at + STARTS_WITHIN_MS;
    if (!ongoing && !startedRecently && !startsSoon) continue;
    const tier = ongoing ? 0 : startsSoon ? 1 : 2;
    const distance = Math.abs(at - start);
    const id = String(event.id);
    if (
      !best ||
      tier < best.tier ||
      (tier === best.tier && distance < best.distance) ||
      (tier === best.tier && distance === best.distance && id < best.id)
    ) {
      best = { event, tier, distance, id };
    }
  }
  return best ? best.event : null;
}

export function clampTitleWords(title, maxWords = MAX_TITLE_WORDS) {
  const words = String(title ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > 40) return "";
  return words.slice(0, maxWords).join(" ");
}

/** "Meeting Thu 10 Dec 10:00 AM", with no dash characters. */
export function fallbackMeetingTitle(at, timeZone = "UTC") {
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return "Meeting";
  const format = (options) =>
    new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(date);
  const title = `Meeting ${format({ weekday: "short" })} ${format({ day: "numeric" })} ${format({ month: "short" })} ${format({ hour: "numeric", minute: "2-digit" })}`;
  return title.replace(/[\u2013\u2014]/g, " ");
}

const TITLE_SCOPES = [
  {
    mode: "noteFormattingMode",
    provider: "noteFormattingProvider",
    model: "noteFormattingModel",
    baseUrl: "noteFormattingCloudBaseUrl",
    remoteUrl: "noteFormattingRemoteUrl",
  },
  {
    mode: "cleanupMode",
    provider: "cleanupProvider",
    model: "cleanupModel",
    baseUrl: "cleanupCloudBaseUrl",
    remoteUrl: "cleanupRemoteUrl",
  },
];

/**
 * Local model or the user's own API key. OpenWhispr Cloud and an enterprise
 * route are skipped so a title never requires that service.
 */
export function resolveMeetingTitleRoute(settings) {
  if (!settings) return null;
  for (const scope of TITLE_SCOPES) {
    const mode = settings[scope.mode];
    if (mode !== "local" && mode !== "providers" && mode !== "self-hosted") continue;
    const model = String(settings[scope.model] || "").trim();
    if (mode === "local") {
      if (!model) continue;
      return { model, config: { provider: "local" } };
    }
    if (mode === "self-hosted") {
      const lanUrl = String(settings[scope.remoteUrl] || "").trim();
      if (!lanUrl) continue;
      return { model, config: { provider: "lan", lanUrl } };
    }
    const provider = String(settings[scope.provider] || "").trim();
    if (!provider || provider === "openwhispr" || !model) continue;
    const baseUrl = String(settings[scope.baseUrl] || "").trim();
    return { model, config: { provider, ...(baseUrl ? { baseUrl } : {}) } };
  }
  return null;
}
