import { describe, expect, test } from "bun:test";
import {
  NOTICE_LIMITS,
  clearServerNotices,
  createAccessSuccessNotice,
  createCommentNotice,
  createShareLinkCopiedNotice,
  createBlockedFileNotice,
  createDownloadFailedNotice,
  createOversizedFileNotice,
  createSavedLinkInvalidNotice,
  createSavedPassphraseInvalidNotice,
  createServerErrorNotice,
  createVersionRestoredNotice,
  createViewOnlyNotice,
  dismissNotice,
  formatCharacterLimit,
  getConnectionStatusMeta,
  noticeRole,
  upsertNotice,
  type ClientNotice,
  type ConnectionStatus,
} from "../../src/react-app/client-feedback";

describe("connection status metadata", () => {
  test("maps each status to a distinct label and tone", () => {
    const statuses: ConnectionStatus[] = [
      "connecting",
      "connected",
      "reconnecting",
    ];
    const metas = statuses.map((status) => getConnectionStatusMeta(status));
    expect(metas.map((meta) => meta.label)).toEqual([
      "Connecting",
      "Connected",
      "Reconnecting",
    ]);
    expect(new Set(metas.map((meta) => meta.tone)).size).toBe(3);
    for (const meta of metas) {
      expect(meta.description.length).toBeGreaterThan(0);
    }
  });
});

describe("notice helpers", () => {
  test("maps notice tones to accessible roles", () => {
    expect(noticeRole("warning")).toBe("status");
    expect(noticeRole("error")).toBe("alert");
    expect(noticeRole("success")).toBe("status");
  });

  test("maps blocked large file notices and distinguishes oversized from unsupported", () => {
    const tooLarge = createBlockedFileNotice("file-1", "too_large");
    expect(tooLarge).toEqual({
      id: "file-too-large:file-1",
      tone: "warning",
      message:
        "Image too large to sync (over the 10 MiB limit). It stays local to this device.",
      autoDismissMs: NOTICE_LIMITS.oversizedFileAutoDismissMs,
    });
    const unsupported = createBlockedFileNotice("file-2", "unsupported_mime");
    expect(unsupported.id).toBe("file-unsupported:file-2");
    expect(unsupported.message).toContain("Unsupported image type");
    expect(createBlockedFileNotice("file-3", "malformed").message).toContain(
      "stays local"
    );
  });

  test("creates access notices and success notices", () => {
    expect(createSavedPassphraseInvalidNotice()).toMatchObject({
      id: "room-access:saved-invalid",
      tone: "warning",
      message: "Saved passphrase is no longer valid. You are viewing only.",
    });
    expect(createViewOnlyNotice()).toMatchObject({
      id: "room-access:view-only",
      tone: "warning",
      message: "You now have view-only access.",
    });
    expect(createSavedLinkInvalidNotice()).toMatchObject({
      id: "room-access:saved-link-invalid",
      tone: "warning",
    });
    expect(createSavedLinkInvalidNotice().message).toContain("no longer valid");
    expect(createAccessSuccessNotice("Passphrase saved.")).toMatchObject({
      id: "room-access:success",
      tone: "success",
      message: "Passphrase saved.",
    });
    expect(createShareLinkCopiedNotice()).toEqual({
      id: "share:link-copied",
      tone: "success",
      message: "Link copied",
      autoDismissMs: 3000,
    });
    expect(NOTICE_LIMITS.shareLinkAutoDismissMs).toBe(3000);
    expect(
      createVersionRestoredNotice("Alice restored a version from just now")
    ).toEqual({
      id: "history:restored",
      tone: "warning",
      message: "Alice restored a version from just now",
      autoDismissMs: NOTICE_LIMITS.historyRestoredAutoDismissMs,
    });
    expect(NOTICE_LIMITS.historyRestoredAutoDismissMs).toBe(6000);
    expect(createCommentNotice("Alice", "t-1")).toEqual({
      id: "comments:created:t-1",
      tone: "success",
      message: "Alice commented",
      autoDismissMs: NOTICE_LIMITS.commentAutoDismissMs,
    });
    expect(NOTICE_LIMITS.commentAutoDismissMs).toBe(4000);
    expect(createCommentNotice("  ", "t-2").message).toBe("Someone commented");
    expect(createCommentNotice("A".repeat(100), "").id).toBe(
      "comments:created:unknown"
    );
    expect(createDownloadFailedNotice("f1").id).toBe("file-download:f1");
    expect(createDownloadFailedNotice().id).toBe("file-download");
  });

  test("maps access, file, and rate-limit server errors to friendly notices", () => {
    expect(createServerErrorNotice("READ_ONLY")).toMatchObject({
      id: "server:READ_ONLY",
      tone: "warning",
    });
    expect(createServerErrorNotice("READ_ONLY").message).toContain("viewing only");
    expect(createServerErrorNotice("INVALID_FILE_REF").id).toBe(
      "server:INVALID_FILE_REF"
    );
    expect(createServerErrorNotice("FILE_NOT_FOUND").message).toContain(
      "wasn't found"
    );
    expect(createServerErrorNotice("ROOM_STORAGE_LIMIT").message).toContain(
      "storage is full"
    );
    expect(createServerErrorNotice("FILE_TOO_LARGE").message).toContain("10 MiB");
    expect(
      createServerErrorNotice("RATE_LIMITED", { retryAfterMs: 2400 }).message
    ).toContain("3s");
    expect(
      createServerErrorNotice("INVALID_TOKEN").message
    ).not.toContain("rejected by the server");
  });

  test("formats exact KiB limits and character fallbacks", () => {
    expect(formatCharacterLimit(380 * 1024)).toBe("380 KiB");
    expect(formatCharacterLimit(1500)).toBe("1500 characters");
    expect(formatCharacterLimit(0)).toBe("0 characters");
  });

  test("creates an oversized file notice mentioning sync and the limit", () => {
    const notice = createOversizedFileNotice("file-1", 380 * 1024);
    expect(notice.id).toBe("file-too-large:file-1");
    expect(notice.tone).toBe("warning");
    expect(notice.message).toContain("too large to sync");
    expect(notice.message).toContain("380 KiB");
    expect(notice.message).toContain("local");
    expect(notice.autoDismissMs).toBe(
      NOTICE_LIMITS.oversizedFileAutoDismissMs
    );
    expect(createOversizedFileNotice("file-1", 380 * 1024)).toEqual(notice);
  });

  test("creates a stable retry notice for PERSISTENCE_FAILED", () => {
    const first = createServerErrorNotice("PERSISTENCE_FAILED");
    const second = createServerErrorNotice("PERSISTENCE_FAILED");
    expect(first.id).toBe("server:persistence");
    expect(first.tone).toBe("warning");
    expect(first.message).toContain("Retrying");
    expect(first.autoDismissMs).toBeUndefined();
    expect(second).toEqual(first);
  });

  test("maps SCENE_TOO_LARGE to a persistent room-full warning", () => {
    const notice = createServerErrorNotice("SCENE_TOO_LARGE");
    expect(notice).toEqual({
      id: "server:SCENE_TOO_LARGE",
      tone: "warning",
      message:
        "This room is full (scene too large). Remove images or elements to keep syncing — your latest changes aren't saved.",
    });
    expect(notice.autoDismissMs).toBeUndefined();
    expect(clearServerNotices([notice])).toEqual([]);
  });

  test("creates a concise alert for rejection errors", () => {
    const notice = createServerErrorNotice("INVALID_PAYLOAD");
    expect(notice.id).toBe("server:INVALID_PAYLOAD");
    expect(notice.tone).toBe("error");
    expect(notice.message).toContain("rejected");
    expect(notice.message).toContain("INVALID_PAYLOAD");
    expect(notice.autoDismissMs).toBe(
      NOTICE_LIMITS.rejectedChangeAutoDismissMs
    );
    expect(createServerErrorNotice("   ").message).toContain("UNKNOWN");
    expect(
      createServerErrorNotice("X".repeat(200)).id.length
    ).toBeLessThanOrEqual("server:".length + 64);
  });

  test("dedupes notices by id and replaces content in place", () => {
    const first = createOversizedFileNotice("file-1", 380 * 1024);
    const updated: ClientNotice = { ...first, message: "updated" };
    const before: ClientNotice[] = [first];
    const after = upsertNotice(before, updated);
    expect(after).toHaveLength(1);
    expect(after[0].message).toBe("updated");
    expect(before[0].message).not.toBe("updated");

    const withAnother = upsertNotice(after, createOversizedFileNotice("file-2", 380 * 1024));
    expect(withAnother.map((notice) => notice.id)).toEqual([
      "file-too-large:file-1",
      "file-too-large:file-2",
    ]);
  });

  test("bounds the visible notice list to maxVisible", () => {
    let notices: ClientNotice[] = [];
    for (let index = 0; index < 5; index += 1) {
      notices = upsertNotice(
        notices,
        {
          id: `notice-${index}`,
          tone: "warning",
          message: `Message ${index}`,
        },
        3
      );
    }
    expect(notices.map((notice) => notice.id)).toEqual([
      "notice-2",
      "notice-3",
      "notice-4",
    ]);
  });

  test("dismisses by id and clears only server notices on recovery", () => {
    const notices: ClientNotice[] = [
      createOversizedFileNotice("file-1", 380 * 1024),
      createServerErrorNotice("PERSISTENCE_FAILED"),
      createServerErrorNotice("INVALID_PAYLOAD"),
    ];
    expect(dismissNotice(notices, "file-too-large:file-1")).toHaveLength(2);
    expect(clearServerNotices(notices).map((notice) => notice.id)).toEqual([
      "file-too-large:file-1",
    ]);
  });
});
