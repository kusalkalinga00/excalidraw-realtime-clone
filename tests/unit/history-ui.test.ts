import { describe, expect, test } from "bun:test";
import {
  MAX_SNAPSHOT_NAME_LENGTH,
  type SnapshotSummary,
} from "../../src/react-app/history-api";
import {
  AUTO_SAVED_LABEL,
  BEFORE_RESTORE_LABEL,
  DELETE_CONFIRM_TEXT,
  RESTORE_CONFIRM_TEXT,
  SNAPSHOT_LIMIT_MESSAGE,
  SAVED_VERSION_LABEL,
  VIEWER_HISTORY_NOTE,
  canManageHistory,
  formatRestoredVersionNotice,
  formatSnapshotAbsoluteTime,
  formatSnapshotElementCount,
  formatSnapshotNoticeTime,
  formatSnapshotRelativeTime,
  formatSnapshotTime,
  getAdjacentSnapshotId,
  getHistoryFocusTarget,
  getSnapshotLabel,
  groupSnapshotsByDay,
  isPinnedSnapshot,
  mapHistoryError,
  validateSnapshotNameInput,
} from "../../src/react-app/history-ui";

const summary = (
  overrides: Partial<SnapshotSummary> = {}
): SnapshotSummary => ({
  id: "snap-1",
  createdAt: 1000,
  kind: "manual",
  name: "Pinned version",
  createdBy: "Alice",
  revision: 1,
  elementCount: 3,
  bytes: 512,
  ...overrides,
});

describe("canManageHistory", () => {
  test("only editors can manage versions", () => {
    expect(canManageHistory("editor")).toBe(true);
    expect(canManageHistory("viewer")).toBe(false);
    expect(canManageHistory(null)).toBe(false);
    expect(canManageHistory(undefined)).toBe(false);
  });
});

describe("validateSnapshotNameInput", () => {
  test("trims valid input and clears empty input to null", () => {
    expect(validateSnapshotNameInput("  Before redesign  ")).toEqual({
      ok: true,
      name: "Before redesign",
    });
    expect(validateSnapshotNameInput("")).toEqual({ ok: true, name: null });
    expect(validateSnapshotNameInput("   ")).toEqual({ ok: true, name: null });
    expect(validateSnapshotNameInput("🎨")).toEqual({ ok: true, name: "🎨" });
  });

  test("rejects control characters and non-string input", () => {
    for (const input of ["one\ntwo", "tab\there", "nul\u0000here", "del\u007fhere"]) {
      expect(validateSnapshotNameInput(input)).toEqual({
        ok: false,
        error: "Version name can't include control characters.",
      });
    }
    expect(validateSnapshotNameInput(42)).toEqual({
      ok: false,
      error: "Version name must be text.",
    });
  });

  test("counts code points and enforces the 80-character limit", () => {
    expect(MAX_SNAPSHOT_NAME_LENGTH).toBe(80);
    expect(
      validateSnapshotNameInput("a".repeat(MAX_SNAPSHOT_NAME_LENGTH))
    ).toEqual({ ok: true, name: "a".repeat(MAX_SNAPSHOT_NAME_LENGTH) });
    expect(
      validateSnapshotNameInput("a".repeat(MAX_SNAPSHOT_NAME_LENGTH + 1))
    ).toEqual({
      ok: false,
      error: `Version name must be ${MAX_SNAPSHOT_NAME_LENGTH} characters or fewer.`,
    });
    const emoji = "🎨".repeat(MAX_SNAPSHOT_NAME_LENGTH);
    expect(validateSnapshotNameInput(emoji)).toEqual({ ok: true, name: emoji });
    expect(
      validateSnapshotNameInput("🎨".repeat(MAX_SNAPSHOT_NAME_LENGTH + 1))
    ).toEqual({
      ok: false,
      error: `Version name must be ${MAX_SNAPSHOT_NAME_LENGTH} characters or fewer.`,
    });
  });
});

describe("snapshot labels and metadata", () => {
  test("uses the name when present, otherwise a kind-specific fallback", () => {
    expect(getSnapshotLabel({ kind: "manual", name: "  Launch  " })).toBe(
      "Launch"
    );
    expect(getSnapshotLabel({ kind: "auto", name: "Renamed auto" })).toBe(
      "Renamed auto"
    );
    expect(getSnapshotLabel({ kind: "auto", name: null })).toBe(
      AUTO_SAVED_LABEL
    );
    expect(getSnapshotLabel({ kind: "auto", name: "   " })).toBe(
      AUTO_SAVED_LABEL
    );
    expect(getSnapshotLabel({ kind: "pre-restore", name: null })).toBe(
      BEFORE_RESTORE_LABEL
    );
    expect(getSnapshotLabel({ kind: "manual", name: null })).toBe(
      SAVED_VERSION_LABEL
    );
    expect(AUTO_SAVED_LABEL).toBe("Auto-saved");
    expect(BEFORE_RESTORE_LABEL).toBe("Before restore");
  });

  test("treats manual and named versions as pinned", () => {
    expect(isPinnedSnapshot({ kind: "manual", name: null })).toBe(true);
    expect(isPinnedSnapshot({ kind: "manual", name: "Named" })).toBe(true);
    expect(isPinnedSnapshot({ kind: "auto", name: "Named" })).toBe(true);
    expect(isPinnedSnapshot({ kind: "auto", name: null })).toBe(false);
    expect(isPinnedSnapshot({ kind: "pre-restore", name: null })).toBe(false);
    expect(isPinnedSnapshot({ kind: "pre-restore", name: " " })).toBe(false);
  });

  test("formats element counts singular/plural", () => {
    expect(formatSnapshotElementCount(0)).toBe("0 elements");
    expect(formatSnapshotElementCount(1)).toBe("1 element");
    expect(formatSnapshotElementCount(12)).toBe("12 elements");
    expect(formatSnapshotElementCount(Number.NaN)).toBe("0 elements");
  });
});

describe("snapshot time formatting", () => {
  const now = new Date(2026, 11, 19, 15, 0, 0).getTime();
  const options = { locale: "en-US" };

  test("relative time covers seconds, minutes, hours, and days", () => {
    expect(formatSnapshotRelativeTime(now + 5_000, now)).toBe("Just now");
    expect(formatSnapshotRelativeTime(now - 30_000, now)).toBe("Just now");
    expect(formatSnapshotRelativeTime(now - 5 * 60_000, now)).toBe(
      "5 min ago"
    );
    expect(formatSnapshotRelativeTime(now - 59 * 60_000, now)).toBe(
      "59 min ago"
    );
    expect(formatSnapshotRelativeTime(now - 2 * 3_600_000, now)).toBe(
      "2 hr ago"
    );
    expect(formatSnapshotRelativeTime(now - 25 * 3_600_000, now)).toBe(
      "1 day ago"
    );
    expect(formatSnapshotRelativeTime(now - 50 * 3_600_000, now)).toBe(
      "2 days ago"
    );
    expect(formatSnapshotRelativeTime(Number.NaN, now)).toBe("");
  });

  test("entry time is relative within an hour, then clock or short date", () => {
    expect(formatSnapshotTime(now - 5 * 60_000, now, options)).toBe(
      "5 min ago"
    );
    expect(
      formatSnapshotTime(new Date(2026, 11, 19, 12, 5).getTime(), now, options)
    ).toBe("12:05 PM");
    expect(
      formatSnapshotTime(
        new Date(2026, 11, 18, 14, 30).getTime(),
        now,
        options
      )
    ).toBe("Dec 18 at 2:30 PM");
    expect(
      formatSnapshotTime(
        new Date(2025, 11, 18, 14, 30).getTime(),
        now,
        options
      )
    ).toBe("Dec 18, 2025 at 2:30 PM");
  });

  test("absolute time and notice time format consistently", () => {
    const createdAt = new Date(2026, 11, 18, 14, 30).getTime();
    expect(formatSnapshotAbsoluteTime(createdAt, options)).toBe(
      "Dec 18, 2026 at 2:30 PM"
    );
    expect(formatSnapshotAbsoluteTime(Number.NaN, options)).toBe("");
    expect(formatSnapshotNoticeTime(now - 30_000, now, options)).toBe(
      "just now"
    );
    expect(formatSnapshotNoticeTime(now - 60_000, now, options)).toBe(
      "1 minute ago"
    );
    expect(formatSnapshotNoticeTime(now - 5 * 60_000, now, options)).toBe(
      "5 minutes ago"
    );
    expect(
      formatSnapshotNoticeTime(
        new Date(2026, 11, 19, 12, 5).getTime(),
        now,
        options
      )
    ).toBe("today at 12:05 PM");
    expect(formatSnapshotNoticeTime(createdAt, now, options)).toBe(
      "Dec 18 at 2:30 PM"
    );
  });

  test("restored notice resolves actor and time with fallback", () => {
    const createdAt = now - 5 * 60_000;
    expect(
      formatRestoredVersionNotice({ by: "Alice", createdAt }, now, options)
    ).toBe("Alice restored a version from 5 minutes ago");
    expect(
      formatRestoredVersionNotice({ by: null, createdAt }, now, options)
    ).toBe("Someone restored a version from 5 minutes ago");
    expect(
      formatRestoredVersionNotice({ by: "  ", createdAt }, now, options)
    ).toBe("Someone restored a version from 5 minutes ago");
    expect(
      formatRestoredVersionNotice({ by: "Alice", createdAt: null }, now, options)
    ).toBe("Alice restored an earlier version");
    expect(formatRestoredVersionNotice({ by: null }, now, options)).toBe(
      "Someone restored an earlier version"
    );
  });
});

describe("groupSnapshotsByDay", () => {
  const now = new Date(2026, 11, 19, 12, 0, 0);
  const options = { locale: "en-US" };

  const todayEarly = summary({
    id: "today-early",
    createdAt: new Date(2026, 11, 19, 9, 0).getTime(),
  });
  const todayLate = summary({
    id: "today-late",
    createdAt: new Date(2026, 11, 19, 11, 55).getTime(),
  });
  const yesterday = summary({
    id: "yesterday",
    createdAt: new Date(2026, 11, 18, 14, 30).getTime(),
  });
  const older = summary({
    id: "older",
    createdAt: new Date(2026, 11, 17, 10, 0).getTime(),
  });
  const lastYear = summary({
    id: "last-year",
    createdAt: new Date(2025, 11, 17, 10, 0).getTime(),
  });

  test("groups by local day with Today/Yesterday/date labels, newest first", () => {
    const groups = groupSnapshotsByDay(
      [todayEarly, yesterday, todayLate, older, lastYear],
      now,
      options
    );
    expect(groups.map((group) => group.label)).toEqual([
      "Today",
      "Yesterday",
      "Thu, Dec 17",
      "Wed, Dec 17, 2025",
    ]);
    expect(groups[0].snapshots.map((snapshot) => snapshot.id)).toEqual([
      "today-late",
      "today-early",
    ]);
    expect(groups[1].snapshots.map((snapshot) => snapshot.id)).toEqual([
      "yesterday",
    ]);
    expect(groups[2].snapshots.map((snapshot) => snapshot.id)).toEqual([
      "older",
    ]);
    expect(groups[3].snapshots.map((snapshot) => snapshot.id)).toEqual([
      "last-year",
    ]);
    expect(groups[0].key).toBe("2026-12-19");
  });

  test("returns an empty array for no snapshots and tolerates a Date now", () => {
    expect(groupSnapshotsByDay([], now, options)).toEqual([]);
    const groups = groupSnapshotsByDay([todayLate], now, options);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Today");
  });
});

describe("flow copy and error mapping", () => {
  test("exposes required confirm and viewer copy", () => {
    expect(RESTORE_CONFIRM_TEXT).toBe(
      "Your current drawing is saved as a version first, so you can undo this."
    );
    expect(DELETE_CONFIRM_TEXT).toBe(
      "Delete this version? This can't be undone."
    );
    expect(SNAPSHOT_LIMIT_MESSAGE).toBe(
      "You've reached 50 saved versions. Delete one to save a new version."
    );
    expect(VIEWER_HISTORY_NOTE).toContain("Only editors");
  });

  test("maps rate limits with retry seconds and snapshot limit conflicts", () => {
    expect(
      mapHistoryError(
        {
          code: "RATE_LIMITED",
          status: 429,
          retryAfterMs: 12_000,
          message: "Too many",
        },
        "save"
      )
    ).toBe("Too many requests. Try again in 12 seconds.");
    expect(
      mapHistoryError({ code: "RATE_LIMITED", retryAfterMs: 500 }, "load")
    ).toBe("Too many requests. Try again in 1 second.");
    expect(mapHistoryError({ status: 429 }, "restore")).toBe(
      "Too many requests. Try again in a minute."
    );
    expect(
      mapHistoryError(
        { code: "SNAPSHOT_LIMIT", status: 409, message: "Limit" },
        "save"
      )
    ).toBe(SNAPSHOT_LIMIT_MESSAGE);
  });

  test("maps auth, link, validation, missing, too-large, and server failures", () => {
    expect(
      mapHistoryError({ code: "NETWORK_ERROR", network: true }, "load")
    ).toContain("Couldn't reach the room");
    expect(mapHistoryError({ code: "SNAPSHOT_NOT_FOUND", status: 404 })).toContain(
      "no longer exists"
    );
    expect(mapHistoryError({ code: "INVALID_SNAPSHOT_ID" })).toContain(
      "isn't valid"
    );
    expect(mapHistoryError({ code: "INVALID_BODY", status: 400 }, "rename")).toBe(
      "Check the version name and try again."
    );
    expect(mapHistoryError({ code: "INVALID_TOKEN", status: 401 }, "save")).toBe(
      "Unlock editing to manage versions."
    );
    expect(mapHistoryError({ status: 401 }, "load")).toContain(
      "access to this room may have expired"
    );
    expect(mapHistoryError({ code: "LINK_REQUIRED" })).toContain(
      "valid room link"
    );
    expect(mapHistoryError({ code: "PERSISTENCE_FAILED" })).toContain(
      "couldn't save that change"
    );
    expect(mapHistoryError({ code: "INVALID_RESPONSE" })).toContain(
      "unexpected response"
    );

    const restoreTooLarge = mapHistoryError(
      { code: "SCENE_TOO_LARGE", status: 413 },
      "restore"
    );
    expect(restoreTooLarge).toContain("can't be restored");
    expect(restoreTooLarge).toContain("too large");
    const saveTooLarge = mapHistoryError(
      { code: "SCENE_TOO_LARGE", status: 413 },
      "save"
    );
    expect(saveTooLarge).toContain("too large to save a version");
    expect(saveTooLarge).not.toBe(restoreTooLarge);
  });

  test("falls back by action and handles aborts", () => {
    expect(mapHistoryError(new Error("boom"), "load")).toBe(
      "Couldn't load versions. Try again."
    );
    expect(mapHistoryError(new Error("boom"), "save")).toBe(
      "Couldn't save a version. Try again."
    );
    expect(mapHistoryError(new Error("boom"), "preview")).toBe(
      "Couldn't load this version. Try again."
    );
    expect(mapHistoryError(new Error("boom"), "rename")).toBe(
      "Couldn't rename this version. Try again."
    );
    expect(mapHistoryError(new Error("boom"), "delete")).toBe(
      "Couldn't delete this version. Try again."
    );
    expect(mapHistoryError(new Error("boom"), "restore")).toBe(
      "Couldn't restore this version. Try again."
    );
    expect(mapHistoryError({ code: "ABORTED" })).toBe("Request was cancelled.");
  });
});

describe("history focus restoration policy", () => {
  test("picks the adjacent remaining entry after deleting a snapshot", () => {
    expect(getAdjacentSnapshotId(["newest", "middle", "oldest"], "newest")).toBe(
      "middle"
    );
    expect(getAdjacentSnapshotId(["newest", "middle", "oldest"], "middle")).toBe(
      "oldest"
    );
    expect(getAdjacentSnapshotId(["newest", "middle", "oldest"], "oldest")).toBe(
      "middle"
    );
    expect(getAdjacentSnapshotId(["only"], "only")).toBeNull();
    expect(getAdjacentSnapshotId([], "gone")).toBeNull();
    expect(getAdjacentSnapshotId(["a", "b"], "missing")).toBe("a");
  });

  test("save success focuses the created entry; failure returns to the name input", () => {
    expect(
      getHistoryFocusTarget({
        action: "save",
        outcome: "success",
        createdSnapshotId: "snap-new",
      })
    ).toEqual({ kind: "snapshot-entry", snapshotId: "snap-new" });
    expect(
      getHistoryFocusTarget({ action: "save", outcome: "error" })
    ).toEqual({ kind: "save-input" });
  });

  test("restore returns to its action button and rename returns to input on failure", () => {
    expect(
      getHistoryFocusTarget({ action: "restore", outcome: "success" })
    ).toEqual({ kind: "restore-button" });
    expect(
      getHistoryFocusTarget({ action: "restore", outcome: "error" })
    ).toEqual({ kind: "restore-button" });
    expect(
      getHistoryFocusTarget({ action: "rename", outcome: "success" })
    ).toEqual({ kind: "rename-button" });
    expect(
      getHistoryFocusTarget({ action: "rename", outcome: "error" })
    ).toEqual({ kind: "rename-input" });
  });

  test("delete focuses a neighbor entry, falls back to the name input, and returns to Delete on failure", () => {
    expect(
      getHistoryFocusTarget({
        action: "delete",
        outcome: "success",
        previousSnapshotIds: ["a", "b", "c"],
        deletedSnapshotId: "b",
      })
    ).toEqual({ kind: "snapshot-entry", snapshotId: "c" });
    expect(
      getHistoryFocusTarget({
        action: "delete",
        outcome: "success",
        previousSnapshotIds: ["only"],
        deletedSnapshotId: "only",
      })
    ).toEqual({ kind: "save-input" });
    expect(
      getHistoryFocusTarget({ action: "delete", outcome: "error" })
    ).toEqual({ kind: "delete-button" });
  });

  test("list retry focuses the first loaded entry or falls back to the name input", () => {
    expect(
      getHistoryFocusTarget({
        action: "list-retry",
        outcome: "success",
        resultSnapshotIds: ["first", "second"],
      })
    ).toEqual({ kind: "snapshot-entry", snapshotId: "first" });
    expect(
      getHistoryFocusTarget({
        action: "list-retry",
        outcome: "success",
        resultSnapshotIds: [],
      })
    ).toEqual({ kind: "save-input" });
    expect(
      getHistoryFocusTarget({ action: "list-retry", outcome: "error" })
    ).toEqual({ kind: "list-retry" });
  });
});
