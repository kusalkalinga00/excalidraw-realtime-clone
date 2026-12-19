import { describe, expect, test } from "bun:test";
import {
  AUTHORED_COMMENTS_STORAGE_KEY,
  MAX_TRACKED_AUTHORED_COMMENTS,
  addAuthoredCommentIds,
  parseAuthoredCommentIds,
  readAuthoredCommentIds,
  type AuthorshipStorageLike,
} from "../../src/react-app/comment-authorship";

const makeStorage = (
  initial: Record<string, string> = {}
): AuthorshipStorageLike & { data: Record<string, string> } => {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? (data[key] ?? null) : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
};

describe("authored comment tracking", () => {
  test("parses valid persisted ids and drops corrupt entries", () => {
    expect(parseAuthoredCommentIds(null)).toEqual([]);
    expect(parseAuthoredCommentIds("")).toEqual([]);
    expect(parseAuthoredCommentIds("not json")).toEqual([]);
    expect(parseAuthoredCommentIds('{"a":1}')).toEqual([]);
    expect(
      parseAuthoredCommentIds(
        JSON.stringify(["c1", 5, "", "x".repeat(65), "c1", "c2"])
      )
    ).toEqual(["c1", "c2"]);
  });

  test("reads, merges, and persists authored comment ids", () => {
    const storage = makeStorage();
    expect(readAuthoredCommentIds(storage).size).toBe(0);
    const next = addAuthoredCommentIds(["c1", "c2"], storage);
    expect(Array.from(next)).toEqual(["c1", "c2"]);
    expect(JSON.parse(storage.data[AUTHORED_COMMENTS_STORAGE_KEY] ?? "[]")).toEqual([
      "c1",
      "c2",
    ]);
    expect(Array.from(readAuthoredCommentIds(storage))).toEqual(["c1", "c2"]);

    const merged = addAuthoredCommentIds(["c2", "c3"], storage);
    expect(Array.from(merged)).toEqual(["c1", "c2", "c3"]);
  });

  test("replaces corrupt stored values and bounds the list", () => {
    const corrupt = makeStorage({
      [AUTHORED_COMMENTS_STORAGE_KEY]: "{bad",
    });
    expect(Array.from(addAuthoredCommentIds(["c1"], corrupt))).toEqual(["c1"]);

    const bounded = makeStorage();
    const ids = Array.from({ length: MAX_TRACKED_AUTHORED_COMMENTS + 5 }, (_, i) =>
      `comment-${i}`
    );
    const stored = addAuthoredCommentIds(ids, bounded);
    expect(stored.size).toBe(MAX_TRACKED_AUTHORED_COMMENTS);
    expect(stored.has("comment-0")).toBe(false);
    expect(stored.has(`comment-${MAX_TRACKED_AUTHORED_COMMENTS + 4}`)).toBe(true);
  });

  test("falls back to memory when storage fails", () => {
    const failing: AuthorshipStorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const added = addAuthoredCommentIds(["mem-1"], failing);
    expect(added.has("mem-1")).toBe(true);
    expect(readAuthoredCommentIds(failing).has("mem-1")).toBe(true);
  });
});
