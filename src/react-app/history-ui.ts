import { MAX_SNAPSHOT_NAME_LENGTH, type SnapshotSummary } from "./history-api";
import { formatRetryDelay, type AccessRole } from "./room-access";

export const SNAPSHOT_LIMIT_MESSAGE =
  "You've reached 50 saved versions. Delete one to save a new version.";
export const RESTORE_CONFIRM_TEXT =
  "Your current drawing is saved as a version first, so you can undo this.";
export const DELETE_CONFIRM_TEXT =
  "Delete this version? This can't be undone.";
export const VIEWER_HISTORY_NOTE =
  "Only editors can save, restore, rename, or delete versions. You can still preview any version.";

export const AUTO_SAVED_LABEL = "Auto-saved";
export const BEFORE_RESTORE_LABEL = "Before restore";
export const SAVED_VERSION_LABEL = "Saved version";

/** Snapshot management is limited to editors; viewers can preview only. */
export const canManageHistory = (role: AccessRole | null | undefined): boolean =>
  role === "editor";

export type SnapshotNameValidation =
  | { ok: true; name: string | null }
  | { ok: false; error: string };

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

/**
 * Validate the optional snapshot name for the save/rename forms. Mirrors the
 * server rules: trimmed, empty clears to null, control characters rejected,
 * and at most MAX_SNAPSHOT_NAME_LENGTH code points.
 */
export const validateSnapshotNameInput = (
  input: unknown
): SnapshotNameValidation => {
  if (typeof input !== "string") {
    return { ok: false, error: "Version name must be text." };
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: true, name: null };
  }
  if (hasControlCharacter(trimmed)) {
    return {
      ok: false,
      error: "Version name can't include control characters.",
    };
  }
  if (Array.from(trimmed).length > MAX_SNAPSHOT_NAME_LENGTH) {
    return {
      ok: false,
      error: `Version name must be ${MAX_SNAPSHOT_NAME_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, name: trimmed };
};

export const getSnapshotLabel = (
  snapshot: Pick<SnapshotSummary, "kind" | "name">
): string => {
  const name = typeof snapshot.name === "string" ? snapshot.name.trim() : "";
  if (name.length > 0) {
    return name;
  }
  if (snapshot.kind === "auto") {
    return AUTO_SAVED_LABEL;
  }
  if (snapshot.kind === "pre-restore") {
    return BEFORE_RESTORE_LABEL;
  }
  return SAVED_VERSION_LABEL;
};

/** Manual (pinned) or named versions get distinct styling in the list. */
export const isPinnedSnapshot = (
  snapshot: Pick<SnapshotSummary, "kind" | "name">
): boolean =>
  snapshot.kind === "manual" ||
  (typeof snapshot.name === "string" && snapshot.name.trim().length > 0);

export const formatSnapshotElementCount = (count: number): string => {
  const safe = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return `${safe} element${safe === 1 ? "" : "s"}`;
};

export interface SnapshotTimeOptions {
  locale?: string;
  timeZone?: string;
}

const isValidTimestamp = (value: number): boolean =>
  typeof value === "number" && Number.isFinite(value);

const clockFormatter = (options: SnapshotTimeOptions): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat(options.locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });

const shortDateTimeFormatter = (
  options: SnapshotTimeOptions,
  includeYear: boolean
): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat(options.locale, {
    month: "short",
    day: "numeric",
    ...(includeYear ? { year: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });

/** Compact relative label for list entries: Just now / N min ago / ... */
export const formatSnapshotRelativeTime = (
  createdAt: number,
  now: number = Date.now()
): string => {
  if (!isValidTimestamp(createdAt) || !isValidTimestamp(now)) {
    return "";
  }
  const diff = now - createdAt;
  if (diff < 60_000) {
    return "Just now";
  }
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 24) {
    return `${hours} hr ago`;
  }
  const days = Math.floor(diff / 86_400_000);
  return `${days} day${days === 1 ? "" : "s"} ago`;
};

/** Full localized date + time, used for titles and tooltips. */
export const formatSnapshotAbsoluteTime = (
  createdAt: number,
  options: SnapshotTimeOptions = {}
): string => {
  if (!isValidTimestamp(createdAt)) {
    return "";
  }
  return new Intl.DateTimeFormat(options.locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  }).format(new Date(createdAt));
};

const isSameLocalDay = (
  a: Date,
  b: Date,
  timeZone?: string
): boolean => {
  if (timeZone) {
    const formatter = new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    });
    return formatter.format(a) === formatter.format(b);
  }
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
};

/**
 * Entry timestamp: relative for the last hour, clock time for today, and a
 * short date + time for older entries.
 */
export const formatSnapshotTime = (
  createdAt: number,
  now: number = Date.now(),
  options: SnapshotTimeOptions = {}
): string => {
  if (!isValidTimestamp(createdAt) || !isValidTimestamp(now)) {
    return "";
  }
  const diff = now - createdAt;
  if (diff < 3_600_000) {
    return formatSnapshotRelativeTime(createdAt, now);
  }
  const created = new Date(createdAt);
  const current = new Date(now);
  if (isSameLocalDay(created, current, options.timeZone)) {
    return clockFormatter(options).format(created);
  }
  const sameYear =
    new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    }).format(created) ===
    new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    }).format(current);
  return shortDateTimeFormatter(options, !sameYear).format(created);
};

/** Phrase used in the restored-version notice ("from 5 minutes ago"). */
export const formatSnapshotNoticeTime = (
  createdAt: number,
  now: number = Date.now(),
  options: SnapshotTimeOptions = {}
): string => {
  if (!isValidTimestamp(createdAt) || !isValidTimestamp(now)) {
    return "";
  }
  const diff = now - createdAt;
  if (diff < 60_000) {
    return "just now";
  }
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) {
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  const created = new Date(createdAt);
  const current = new Date(now);
  if (isSameLocalDay(created, current, options.timeZone)) {
    return `today at ${clockFormatter(options).format(created)}`;
  }
  const dateFormatter = new Intl.DateTimeFormat(options.locale, {
    month: "short",
    day: "numeric",
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
  return `${dateFormatter.format(created)} at ${clockFormatter(options).format(created)}`;
};

export interface RestoredVersionNoticeInput {
  by?: string | null;
  createdAt?: number | null;
}

/**
 * Notice shown to everyone when a version is restored:
 * "{by ?? 'Someone'} restored a version from {time}", falling back to
 * "restored an earlier version" when the version time can't be resolved.
 */
export const formatRestoredVersionNotice = (
  input: RestoredVersionNoticeInput,
  now: number = Date.now(),
  options: SnapshotTimeOptions = {}
): string => {
  const rawBy = typeof input.by === "string" ? input.by.trim() : "";
  const actor = rawBy.length > 0 ? rawBy : "Someone";
  const createdAt = input.createdAt;
  if (typeof createdAt === "number" && isValidTimestamp(createdAt)) {
    const time = formatSnapshotNoticeTime(createdAt, now, options);
    if (time.length > 0) {
      return `${actor} restored a version from ${time}`;
    }
  }
  return `${actor} restored an earlier version`;
};

export interface SnapshotDayGroup {
  key: string;
  label: string;
  snapshots: SnapshotSummary[];
}

const localDayKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;

const localDayStart = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const dayLabel = (
  date: Date,
  now: Date,
  options: SnapshotTimeOptions
): string => {
  const dayDiff = Math.round(
    (localDayStart(now) - localDayStart(date)) / 86_400_000
  );
  if (dayDiff === 0) {
    return "Today";
  }
  if (dayDiff === 1) {
    return "Yesterday";
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(options.locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
};

/**
 * Group newest-first snapshot summaries into local calendar-day buckets
 * ("Today", "Yesterday", then formatted dates). Groups are ordered newest day
 * first and entries inside each group newest first.
 */
export const groupSnapshotsByDay = (
  snapshots: readonly SnapshotSummary[],
  now: number | Date = Date.now(),
  options: SnapshotTimeOptions = {}
): SnapshotDayGroup[] => {
  const nowDate = now instanceof Date ? now : new Date(now);
  const validNow = !Number.isNaN(nowDate.getTime());
  const groups = new Map<
    string,
    { date: Date | null; snapshots: SnapshotSummary[] }
  >();
  for (const snapshot of snapshots) {
    const date = new Date(snapshot.createdAt);
    const key =
      Number.isNaN(date.getTime()) ? "unknown" : localDayKey(date);
    const existing = groups.get(key);
    if (existing) {
      existing.snapshots.push(snapshot);
    } else {
      groups.set(key, {
        date: Number.isNaN(date.getTime()) ? null : date,
        snapshots: [snapshot],
      });
    }
  }
  const entries = Array.from(groups.entries()).map(
    ([key, { date, snapshots: items }]) => ({
      key,
      date,
      snapshots: items
        .slice()
        .sort((a, b) => b.createdAt - a.createdAt),
    })
  );
  entries.sort((a, b) => {
    if (!a.date && !b.date) {
      return 0;
    }
    if (!a.date) {
      return 1;
    }
    if (!b.date) {
      return -1;
    }
    return b.date.getTime() - a.date.getTime();
  });
  return entries.map(({ key, date, snapshots: items }) => ({
    key,
    label: date
      ? validNow
        ? dayLabel(date, nowDate, options)
        : new Intl.DateTimeFormat(options.locale, {
            month: "short",
            day: "numeric",
            year: "numeric",
          }).format(date)
      : "Earlier",
    snapshots: items,
  }));
};

export type HistoryAction =
  | "load"
  | "save"
  | "preview"
  | "rename"
  | "delete"
  | "restore";

interface HistoryFailureLike {
  code?: unknown;
  status?: unknown;
  retryAfterMs?: unknown;
  network?: unknown;
}

const FALLBACK_BY_ACTION: Record<HistoryAction, string> = {
  load: "Couldn't load versions. Try again.",
  save: "Couldn't save a version. Try again.",
  preview: "Couldn't load this version. Try again.",
  rename: "Couldn't rename this version. Try again.",
  delete: "Couldn't delete this version. Try again.",
  restore: "Couldn't restore this version. Try again.",
};

/** Map version-history HTTP failures to concise inline copy. */
export const mapHistoryError = (
  error: unknown,
  action: HistoryAction = "load"
): string => {
  const failure: HistoryFailureLike =
    typeof error === "object" && error !== null
      ? (error as HistoryFailureLike)
      : {};
  const rawCode = typeof failure.code === "string" ? failure.code : "";
  const code = rawCode.trim().toUpperCase();
  const status =
    typeof failure.status === "number" && Number.isFinite(failure.status)
      ? failure.status
      : undefined;

  if (code === "ABORTED") {
    return "Request was cancelled.";
  }
  if (failure.network === true || code === "NETWORK_ERROR") {
    return "Couldn't reach the room. Check your connection and try again.";
  }
  if (code === "RATE_LIMITED" || status === 429) {
    const retry = failure.retryAfterMs;
    return typeof retry === "number" && Number.isFinite(retry) && retry > 0
      ? `Too many requests. Try again in ${formatRetryDelay(retry)}.`
      : "Too many requests. Try again in a minute.";
  }
  if (code === "SNAPSHOT_LIMIT" || status === 409) {
    return SNAPSHOT_LIMIT_MESSAGE;
  }
  if (code === "SCENE_TOO_LARGE") {
    return action === "restore"
      ? "This version can't be restored because it would make the room's scene too large for the server. Delete some elements or images, then try again."
      : "The room is too large to save a version right now. Remove some images or elements and try again.";
  }
  if (code === "SNAPSHOT_NOT_FOUND" || status === 404) {
    return "That version no longer exists. Refresh the list and try again.";
  }
  if (code === "INVALID_SNAPSHOT_ID") {
    return "That version isn't valid. Refresh the list and try again.";
  }
  if (code === "INVALID_BODY" || status === 400) {
    return action === "save" || action === "rename"
      ? "Check the version name and try again."
      : "That request wasn't valid. Try again.";
  }
  if (code === "INVALID_TOKEN" || status === 401) {
    return action === "load" || action === "preview"
      ? "Couldn't load versions. Your access to this room may have expired."
      : "Unlock editing to manage versions.";
  }
  if (code === "LINK_REQUIRED" || code === "INVALID_LINK") {
    return "You need a valid room link to view versions.";
  }
  if (code === "PERSISTENCE_FAILED" || (status !== undefined && status >= 500)) {
    return "The room couldn't save that change. Try again.";
  }
  if (code === "INVALID_RESPONSE") {
    return "The room sent an unexpected response. Try again.";
  }
  return FALLBACK_BY_ACTION[action];
};

export type HistoryFocusTarget =
  | { kind: "snapshot-entry"; snapshotId: string }
  | { kind: "save-input" }
  | { kind: "rename-input" }
  | { kind: "restore-button" }
  | { kind: "rename-button" }
  | { kind: "delete-button" }
  | { kind: "list-retry" };

export type HistoryFocusSettlement =
  | { action: "save"; outcome: "success"; createdSnapshotId: string }
  | { action: "save"; outcome: "error" }
  | { action: "restore"; outcome: "success" | "error" }
  | { action: "rename"; outcome: "success" | "error" }
  | {
      action: "delete";
      outcome: "success";
      previousSnapshotIds: readonly string[];
      deletedSnapshotId: string;
    }
  | { action: "delete"; outcome: "error" }
  | {
      action: "list-retry";
      outcome: "success";
      resultSnapshotIds: readonly string[];
    }
  | { action: "list-retry"; outcome: "error" };

/** Neighbor entry to focus after deleting `removedId` from a newest-first list. */
export const getAdjacentSnapshotId = (
  snapshotIds: readonly string[],
  removedId: string
): string | null => {
  const index = snapshotIds.indexOf(removedId);
  if (index < 0) {
    return snapshotIds[0] ?? null;
  }
  return snapshotIds[index + 1] ?? snapshotIds[index - 1] ?? null;
};

/**
 * Focus policy for History panel actions whose trigger disables while busy,
 * keeping keyboard focus inside the panel when the action settles:
 * - save success focuses the newly created entry; failure returns to the name input;
 * - restore returns to the "Restore this version" action on success and failure;
 * - rename success returns to "Rename"; failure returns to the rename input;
 * - delete success focuses the adjacent remaining entry (or the name input when
 *   the list becomes empty); failure returns to "Delete";
 * - list retry success focuses the first loaded entry (or the name input when
 *   empty); failure returns to the retry button.
 */
export const getHistoryFocusTarget = (
  settlement: HistoryFocusSettlement
): HistoryFocusTarget => {
  switch (settlement.action) {
    case "save":
      return settlement.outcome === "success"
        ? { kind: "snapshot-entry", snapshotId: settlement.createdSnapshotId }
        : { kind: "save-input" };
    case "restore":
      return { kind: "restore-button" };
    case "rename":
      return settlement.outcome === "success"
        ? { kind: "rename-button" }
        : { kind: "rename-input" };
    case "delete": {
      if (settlement.outcome === "error") {
        return { kind: "delete-button" };
      }
      const adjacentId = getAdjacentSnapshotId(
        settlement.previousSnapshotIds,
        settlement.deletedSnapshotId
      );
      return adjacentId
        ? { kind: "snapshot-entry", snapshotId: adjacentId }
        : { kind: "save-input" };
    }
    case "list-retry": {
      if (settlement.outcome === "error") {
        return { kind: "list-retry" };
      }
      const firstId = settlement.resultSnapshotIds[0];
      return firstId
        ? { kind: "snapshot-entry", snapshotId: firstId }
        : { kind: "save-input" };
    }
  }
};
