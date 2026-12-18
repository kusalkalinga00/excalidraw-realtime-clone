import { describe, expect, test } from "bun:test";
import {
  NOTICE_LIMITS,
  clearServerNotices,
  createOversizedFileNotice,
  createServerErrorNotice,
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
