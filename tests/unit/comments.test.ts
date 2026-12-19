import { describe, expect, test } from "bun:test";
import {
  COMMENT_ID_PATTERN,
  COMMENT_KEY_LENGTH,
  CommentAnchorSchema,
  CommentAuthorNameSchema,
  CommentAuthorSchema,
  CommentBodySchema,
  CommentSchema,
  CommentsMessageSchema,
  CommentThreadSchema,
  MAX_COMMENT_ANCHOR_COORDINATE,
  MAX_COMMENT_AUTHOR_NAME_LENGTH,
  MAX_COMMENT_BODY_LENGTH,
  MAX_COMMENT_ELEMENT_ID_LENGTH,
  MAX_COMMENTS_PER_THREAD,
  MAX_COMMENT_THREADS,
  type CommentAnchor,
  type CommentThread,
} from "../../src/types/comment.schema";
import {
  ServerMessageSchema,
  WS_ERROR_CODES,
} from "../../src/types/event.schema";
import {
  COMMENT_IP_RATE_LIMIT,
  COMMENTS_INDEX_STORAGE_KEY,
  anchorsEqual,
  canDeleteComment,
  canDeleteCommentThread,
  canEditComment,
  canModerateCommentThread,
  canMoveCommentThreadAnchor,
  canResolveCommentThread,
  commentThreadStorageKey,
  detachCommentAnchor,
  generateCommentId,
  generateCommentThreadId,
  hashCommentKey,
  isCommentAuthor,
  isCommentThreadAuthor,
  isValidCommentId,
  isValidCommentThreadId,
  loadCommentThreadsFromStorage,
  sanitizeCommentsIndex,
  sanitizeStoredCommentThread,
  sortCommentThreadsNewestFirst,
  toPublicCommentThread,
  validateCommentAnchor,
  validateCommentAuthorName,
  validateCommentBody,
  validateCommentCreateBody,
  validateCommentEditBody,
  validateCommentKeyHeader,
  validateCommentReplyBody,
  validateCommentThreadPatchBody,
  type CommentActor,
  type CommentsStorageReader,
  type StoredComment,
  type StoredCommentThread,
} from "../../src/worker/comments";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const KEY_A = "A".repeat(43);
const KEY_B = "B".repeat(43);

const makeStoredComment = (
  overrides: Partial<StoredComment> = {}
): StoredComment => ({
  id: "abc-12345678",
  body: "Hello",
  author: { name: "Alice", userId: null },
  createdAt: 1000,
  editedAt: null,
  authorKeyHash: HASH_A,
  ...overrides,
});

const makeStoredThread = (
  overrides: Partial<StoredCommentThread> = {}
): StoredCommentThread => ({
  id: "room-12345678",
  anchor: { x: 10, y: 20, elementId: null },
  comments: [makeStoredComment()],
  resolved: false,
  resolvedAt: null,
  resolvedBy: null,
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

const makePublicThread = (
  overrides: Partial<CommentThread> = {}
): CommentThread => ({
  id: "room-12345678",
  anchor: { x: 10, y: 20, elementId: null },
  comments: [
    {
      id: "abc-12345678",
      body: "Hello",
      author: { name: "Alice", userId: null },
      createdAt: 1000,
      editedAt: null,
    },
  ],
  resolved: false,
  resolvedAt: null,
  resolvedBy: null,
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

const actor = (overrides: Partial<CommentActor> = {}): CommentActor => ({
  userId: null,
  keyHash: null,
  isEditor: false,
  ...overrides,
});

describe("comment schema additions", () => {
  test("exports the contract limits and error codes", () => {
    expect(MAX_COMMENT_THREADS).toBe(500);
    expect(MAX_COMMENTS_PER_THREAD).toBe(100);
    expect(MAX_COMMENT_BODY_LENGTH).toBe(2000);
    expect(MAX_COMMENT_AUTHOR_NAME_LENGTH).toBe(64);
    expect(MAX_COMMENT_ELEMENT_ID_LENGTH).toBe(256);
    expect(MAX_COMMENT_ANCHOR_COORDINATE).toBe(10_000_000);
    expect(COMMENT_KEY_LENGTH).toBe(43);
    expect(COMMENT_IP_RATE_LIMIT).toEqual({
      maxWrites: 30,
      windowMs: 60_000,
    });
    for (const code of [
      "COMMENT_NOT_FOUND",
      "THREAD_NOT_FOUND",
      "COMMENT_LIMIT",
      "INVALID_COMMENT",
      "NOT_COMMENT_AUTHOR",
      "INVALID_BODY",
      "INVALID_TOKEN",
      "LINK_REQUIRED",
      "INVALID_LINK",
      "RATE_LIMITED",
      "PERSISTENCE_FAILED",
    ]) {
      expect(WS_ERROR_CODES).toContain(code);
    }
  });

  test("parses comment threads and messages in ServerMessageSchema", () => {
    const thread = makePublicThread();
    expect(CommentThreadSchema.parse(thread)).toEqual(thread);
    for (const reason of [
      "created",
      "replied",
      "edited",
      "deleted",
      "resolved",
      "reopened",
      "moved",
    ] as const) {
      const message = {
        type: "comments",
        reason,
        threadId: thread.id,
        thread: reason === "deleted" ? null : thread,
      };
      expect(CommentsMessageSchema.parse(message)).toEqual(message);
      expect(ServerMessageSchema.parse(message)).toEqual(message);
    }
  });

  test("rejects malformed comment shapes", () => {
    const thread = makePublicThread();
    for (const invalid of [
      { ...thread, id: "bad id" },
      { ...thread, comments: [] },
      {
        ...thread,
        comments: Array.from({ length: MAX_COMMENTS_PER_THREAD + 1 }, () => ({
          ...thread.comments[0],
        })),
      },
      { ...thread, anchor: { x: 1, y: 2 } },
      { ...thread, resolved: "no" },
      { ...thread, createdAt: -1 },
      { ...thread, updatedAt: Number.NaN },
      { ...thread, resolvedAt: -1 },
      { ...thread, resolvedBy: "" },
      { ...thread, comments: [{ ...thread.comments[0], id: "x" }] },
      {
        ...thread,
        comments: [{ ...thread.comments[0], body: " untrimmed" }],
      },
      {
        ...thread,
        comments: [
          { ...thread.comments[0], author: { name: "Alice", userId: "" } },
        ],
      },
    ]) {
      expect(CommentThreadSchema.safeParse(invalid).success).toBe(false);
    }
    expect(
      CommentSchema.safeParse({
        ...makePublicThread().comments[0],
        body: "a\u0000b",
      }).success
    ).toBe(false);
    expect(CommentAuthorSchema.safeParse({ name: "A", userId: 1 }).success).toBe(
      false
    );
    expect(
      CommentsMessageSchema.safeParse({
        type: "comments",
        reason: "created",
        threadId: "bad",
        thread: null,
      }).success
    ).toBe(false);
    expect(
      ServerMessageSchema.safeParse({
        type: "comments",
        reason: "created",
        threadId: "bad",
        thread: null,
      }).success
    ).toBe(false);
  });

  test("shared field schemas enforce body, name, and anchor constraints", () => {
    expect(CommentBodySchema.safeParse("hello").success).toBe(true);
    expect(CommentBodySchema.safeParse("").success).toBe(false);
    expect(CommentBodySchema.safeParse("hello\n\tworld").success).toBe(true);
    expect(CommentBodySchema.safeParse("hello\rworld").success).toBe(false);
    expect(CommentBodySchema.safeParse("😀".repeat(2000)).success).toBe(true);
    expect(CommentBodySchema.safeParse("😀".repeat(2001)).success).toBe(false);
    expect(CommentAuthorNameSchema.safeParse("Alice").success).toBe(true);
    expect(CommentAuthorNameSchema.safeParse(" ").success).toBe(false);
    expect(CommentAuthorNameSchema.safeParse("A\nB").success).toBe(false);
    expect(
      CommentAnchorSchema.safeParse({ x: 1, y: 2, elementId: null }).success
    ).toBe(true);
    expect(
      CommentAnchorSchema.safeParse({ x: 1e7 + 1, y: 0, elementId: null })
        .success
    ).toBe(false);
  });
});

describe("comment id generation", () => {
  test("formats ids as base36 timestamp plus 8 random base36 chars", () => {
    const id = generateCommentThreadId(1_700_000_000_000, "abc12345");
    expect(id).toBe(`${(1_700_000_000_000).toString(36)}-abc12345`);
    expect(id).toMatch(COMMENT_ID_PATTERN);
    expect(isValidCommentThreadId(id)).toBe(true);
    expect(generateCommentId(1_700_000_000_000, "xyz98765")).toBe(
      `${(1_700_000_000_000).toString(36)}-xyz98765`
    );
    expect(isValidCommentId(generateCommentId())).toBe(true);
    const first = generateCommentThreadId();
    const second = generateCommentThreadId();
    expect(first).not.toBe(second);
    expect(isValidCommentId(first)).toBe(true);
    expect(isValidCommentThreadId(second)).toBe(true);
  });

  test("rejects malformed ids", () => {
    for (const bad of [
      "",
      "abc",
      "abc-1234567",
      "abc-123456789",
      "ABC-12345678",
      "abc-1234!678",
      "abc_12345678",
      `${"a".repeat(56)}-12345678`,
      null,
      123,
      undefined,
    ]) {
      expect(isValidCommentId(bad)).toBe(false);
    }
  });
});

describe("comment body validation", () => {
  test("trims and accepts unicode, newlines, and tabs within limits", () => {
    expect(validateCommentBody("  hello world  ")).toEqual({
      ok: true,
      value: "hello world",
    });
    expect(validateCommentBody("line 1\n\tline 2")).toEqual({
      ok: true,
      value: "line 1\n\tline 2",
    });
    expect(validateCommentBody("  😀 café e\u0301  ")).toEqual({
      ok: true,
      value: "😀 café e\u0301",
    });
    const max = "😀".repeat(MAX_COMMENT_BODY_LENGTH);
    expect(max.length).toBe(MAX_COMMENT_BODY_LENGTH * 2);
    expect(validateCommentBody(max)).toEqual({ ok: true, value: max });
  });

  test("rejects empty, non-string, too long, and disallowed control chars", () => {
    for (const bad of [
      "",
      "   ",
      "\n\t  \n",
      42,
      null,
      undefined,
      "😀".repeat(MAX_COMMENT_BODY_LENGTH + 1),
      "a".repeat(MAX_COMMENT_BODY_LENGTH + 1),
      "\rhello",
      "hello\r",
      "hello\rworld",
      "\u0000hello",
      "hello\u0000world",
      "hello\u0007world",
      "hello\u007fworld",
      "hello\u0085world",
      "hello\u009fworld",
    ]) {
      expect(validateCommentBody(bad).ok).toBe(false);
    }
  });
});

describe("comment author name validation", () => {
  test("trims valid names and enforces 1..64 chars", () => {
    expect(validateCommentAuthorName("  Alice  ")).toEqual({
      ok: true,
      value: "Alice",
    });
    const max = "a".repeat(MAX_COMMENT_AUTHOR_NAME_LENGTH);
    expect(validateCommentAuthorName(max)).toEqual({ ok: true, value: max });
    expect(validateCommentAuthorName("é".repeat(64))).toEqual({
      ok: true,
      value: "é".repeat(64),
    });
  });

  test("rejects empty, long, non-string, and control chars", () => {
    for (const bad of [
      "",
      "   ",
      "a".repeat(MAX_COMMENT_AUTHOR_NAME_LENGTH + 1),
      "😀".repeat(33),
      "Alice\nBob",
      "Alice\tBob",
      "Alice\n",
      "\nAlice",
      "Alice\u0000",
      "Alice\u007f",
      12,
      null,
      undefined,
    ]) {
      expect(validateCommentAuthorName(bad).ok).toBe(false);
    }
  });
});

describe("comment anchor validation", () => {
  test("accepts absolute and element-offset anchors within bounds", () => {
    expect(
      validateCommentAnchor({ x: -10.5, y: 20.25, elementId: null })
    ).toEqual({
      ok: true,
      value: { x: -10.5, y: 20.25, elementId: null },
    });
    expect(
      validateCommentAnchor({
        x: MAX_COMMENT_ANCHOR_COORDINATE,
        y: -MAX_COMMENT_ANCHOR_COORDINATE,
        elementId: "element-id",
      })
    ).toEqual({
      ok: true,
      value: {
        x: MAX_COMMENT_ANCHOR_COORDINATE,
        y: -MAX_COMMENT_ANCHOR_COORDINATE,
        elementId: "element-id",
      },
    });
    const maxId = "e".repeat(MAX_COMMENT_ELEMENT_ID_LENGTH);
    expect(
      validateCommentAnchor({ x: 1, y: 2, elementId: maxId })
    ).toEqual({ ok: true, value: { x: 1, y: 2, elementId: maxId } });
  });

  test("rejects out-of-range, non-finite, missing, and malformed fields", () => {
    for (const bad of [
      null,
      1,
      [],
      { x: 0, y: 0 },
      { x: "0", y: 0, elementId: null },
      { x: 0, y: "0", elementId: null },
      { x: Number.NaN, y: 0, elementId: null },
      { x: 0, y: Number.POSITIVE_INFINITY, elementId: null },
      { x: MAX_COMMENT_ANCHOR_COORDINATE + 1, y: 0, elementId: null },
      { x: 0, y: -MAX_COMMENT_ANCHOR_COORDINATE - 1, elementId: null },
      { x: 0, y: 0, elementId: "" },
      { x: 0, y: 0, elementId: "e".repeat(MAX_COMMENT_ELEMENT_ID_LENGTH + 1) },
      { x: 0, y: 0, elementId: 5 },
    ]) {
      expect(validateCommentAnchor(bad).ok).toBe(false);
    }
  });
});

describe("comment key validation and hashing", () => {
  test("accepts missing headers and 43-char base64url keys", () => {
    expect(validateCommentKeyHeader(null)).toEqual({ ok: true, key: null });
    expect(validateCommentKeyHeader(undefined)).toEqual({
      ok: true,
      key: null,
    });
    expect(validateCommentKeyHeader(KEY_A)).toEqual({ ok: true, key: KEY_A });
    expect(validateCommentKeyHeader(` ${KEY_A} `)).toEqual({
      ok: true,
      key: KEY_A,
    });
    const mixed = "abcDEF012_-".repeat(3) + "abcd012345";
    expect(mixed.length).toBe(43);
    expect(validateCommentKeyHeader(mixed)).toEqual({
      ok: true,
      key: mixed,
    });
  });

  test("rejects malformed or empty key headers", () => {
    for (const bad of [
      "",
      "   ",
      "a".repeat(42),
      "a".repeat(44),
      `${"a".repeat(42)}+`,
      `${"a".repeat(42)}/`,
      `${"a".repeat(42)}=`,
      `${"a".repeat(42)}!`,
      "é".repeat(43),
    ]) {
      expect(validateCommentKeyHeader(bad).ok).toBe(false);
    }
  });

  test("hashes keys to 64-hex sha256 without returning the key", async () => {
    const hash = await hashCommentKey(KEY_A);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(KEY_A);
    expect(hash).toBe(await hashCommentKey(KEY_A));
    expect(hash).not.toBe(await hashCommentKey(KEY_B));
  });
});

describe("comment request body validators", () => {
  const validAnchor = { x: 5, y: 6, elementId: "el-1" };

  test("create body requires anchor, body, and authorName and ignores extra fields", () => {
    expect(
      validateCommentCreateBody({
        anchor: validAnchor,
        body: "  Hello  ",
        authorName: "  Alice ",
        userId: "forged",
      })
    ).toEqual({
      ok: true,
      value: {
        anchor: validAnchor,
        body: "Hello",
        authorName: "Alice",
      },
    });
    for (const [input, code] of [
      [null, "INVALID_BODY"],
      [[], "INVALID_BODY"],
      [{}, "INVALID_BODY"],
      [{ body: "hi", authorName: "A" }, "INVALID_BODY"],
      [{ anchor: validAnchor, authorName: "A" }, "INVALID_BODY"],
      [{ anchor: validAnchor, body: "hi" }, "INVALID_BODY"],
      [{ anchor: validAnchor, body: "  ", authorName: "A" }, "INVALID_COMMENT"],
      [{ anchor: validAnchor, body: "hi", authorName: "" }, "INVALID_COMMENT"],
      [{ anchor: { x: 1e8, y: 0, elementId: null }, body: "hi", authorName: "A" }, "INVALID_COMMENT"],
    ] as const) {
      const result = validateCommentCreateBody(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
      }
    }
  });

  test("reply body requires body and authorName", () => {
    expect(validateCommentReplyBody({ body: " hi ", authorName: "Bob" })).toEqual(
      { ok: true, value: { body: "hi", authorName: "Bob" } }
    );
    for (const [input, code] of [
      [null, "INVALID_BODY"],
      [{ body: "hi" }, "INVALID_BODY"],
      [{ authorName: "Bob" }, "INVALID_BODY"],
      [{ body: "hi", authorName: "" }, "INVALID_COMMENT"],
      [{ body: 5, authorName: "Bob" }, "INVALID_COMMENT"],
    ] as const) {
      const result = validateCommentReplyBody(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
      }
    }
  });

  test("edit body requires body", () => {
    expect(validateCommentEditBody({ body: " edited " })).toEqual({
      ok: true,
      value: { body: "edited" },
    });
    for (const [input, code] of [
      [null, "INVALID_BODY"],
      [{}, "INVALID_BODY"],
      [{ body: " " }, "INVALID_COMMENT"],
      [{ body: "bad\u0000" }, "INVALID_COMMENT"],
    ] as const) {
      const result = validateCommentEditBody(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
      }
    }
  });

  test("thread patch accepts resolved and/or anchor plus optional resolvedBy", () => {
    expect(validateCommentThreadPatchBody({ resolved: true })).toEqual({
      ok: true,
      value: { resolved: true },
    });
    expect(
      validateCommentThreadPatchBody({ anchor: validAnchor, resolvedBy: " Alice " })
    ).toEqual({
      ok: true,
      value: { anchor: validAnchor, resolvedBy: "Alice" },
    });
    expect(
      validateCommentThreadPatchBody({ resolved: false, resolvedBy: null })
    ).toEqual({
      ok: true,
      value: { resolved: false, resolvedBy: null },
    });
    for (const [input, code] of [
      [null, "INVALID_BODY"],
      [{}, "INVALID_BODY"],
      [{ resolvedBy: "Alice" }, "INVALID_BODY"],
      [{ resolved: "yes" }, "INVALID_BODY"],
      [{ anchor: { x: 1, y: 0 } }, "INVALID_COMMENT"],
      [{ resolved: true, resolvedBy: " " }, "INVALID_COMMENT"],
    ] as const) {
      const result = validateCommentThreadPatchBody(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
      }
    }
  });
});

describe("comment storage sanitize and load", () => {
  test("sanitizes the index by dropping invalid and duplicate ids", () => {
    expect(sanitizeCommentsIndex(undefined)).toEqual([]);
    expect(sanitizeCommentsIndex("nope")).toEqual([]);
    expect(
      sanitizeCommentsIndex([
        "abc-12345678",
        "ABC-12345678",
        "abc-12345678",
        5,
        null,
        "def-87654321",
      ])
    ).toEqual(["abc-12345678", "def-87654321"]);
  });

  test("sanitizes stored threads, preserves hashes internally, and sorts comments", () => {
    const thread = makeStoredThread({
      comments: [
        makeStoredComment({ id: "second-12345678", createdAt: 2000 }),
        makeStoredComment({ id: "first-12345678", createdAt: 1000 }),
      ],
    });
    const sanitized = sanitizeStoredCommentThread(thread, thread.id);
    expect(sanitized).not.toBeNull();
    expect(sanitized?.id).toBe(thread.id);
    expect(sanitized?.comments.map((comment) => comment.id)).toEqual([
      "first-12345678",
      "second-12345678",
    ]);
    expect(sanitized?.comments[0].authorKeyHash).toBe(HASH_A);

    const publicThread = toPublicCommentThread(sanitized!);
    expect(JSON.stringify(publicThread)).not.toContain("authorKeyHash");
    expect(publicThread.comments[0]).toEqual({
      id: "first-12345678",
      body: "Hello",
      author: { name: "Alice", userId: null },
      createdAt: 1000,
      editedAt: null,
    });

    expect(sanitizeStoredCommentThread(thread, "other-12345678")).toBeNull();
  });

  test("drops stored threads with invalid fields or hashes", () => {
    const thread = makeStoredThread();
    expect(sanitizeStoredCommentThread(null)).toBeNull();
    expect(sanitizeStoredCommentThread({ ...thread, id: "bad" })).toBeNull();
    expect(
      sanitizeStoredCommentThread({ ...thread, comments: [] })
    ).toBeNull();
    expect(
      sanitizeStoredCommentThread({
        ...thread,
        comments: [{ ...thread.comments[0], authorKeyHash: "not-a-hash" }],
      })
    ).toBeNull();
    expect(
      sanitizeStoredCommentThread({
        ...thread,
        comments: [{ ...thread.comments[0], authorKeyHash: undefined }],
      })
    ).toBeNull();
    expect(
      sanitizeStoredCommentThread({
        ...thread,
        comments: [{ ...thread.comments[0], body: " bad " }],
      })
    ).toBeNull();
    expect(
      sanitizeStoredCommentThread({
        ...thread,
        anchor: { x: 1e8, y: 0, elementId: null },
      })
    ).toBeNull();
    const noHash = { ...thread.comments[0] } as Record<string, unknown>;
    delete noHash.authorKeyHash;
    expect(
      sanitizeStoredCommentThread({ ...thread, comments: [noHash] })
    ).toBeNull();
  });

  test("loads only indexed, valid stored threads", async () => {
    const valid = makeStoredThread({ id: "valid-12345678" });
    const corrupt = makeStoredThread({ id: "corrupt-12345678" });
    const orphan = makeStoredThread({ id: "orphan-12345678" });
    const records = new Map<string, unknown>([
      [
        COMMENTS_INDEX_STORAGE_KEY,
        ["valid-12345678", "missing-12345678", "corrupt-12345678", "valid-12345678"],
      ],
      [commentThreadStorageKey("valid-12345678"), valid],
      [commentThreadStorageKey("corrupt-12345678"), { ...corrupt, resolved: "x" }],
      [commentThreadStorageKey("orphan-12345678"), orphan],
    ]);
    const requested: string[] = [];
    const storage: CommentsStorageReader = {
      async get<T = unknown>(key: string): Promise<T | undefined> {
        requested.push(key);
        return records.get(key) as T | undefined;
      },
    };
    const loaded = await loadCommentThreadsFromStorage(storage);
    expect(loaded.map((thread) => thread.id)).toEqual(["valid-12345678"]);
    expect(requested).not.toContain(commentThreadStorageKey("orphan-12345678"));
  });

  test("sorts threads newest updatedAt first with deterministic ties", () => {
    const sorted = sortCommentThreadsNewestFirst([
      makeStoredThread({ id: "old-12345678", updatedAt: 10, createdAt: 10 }),
      makeStoredThread({ id: "new-12345678", updatedAt: 30, createdAt: 5 }),
      makeStoredThread({ id: "tieb-12345678", updatedAt: 20, createdAt: 10 }),
      makeStoredThread({ id: "tiea-12345678", updatedAt: 20, createdAt: 10 }),
      makeStoredThread({
        id: "tienewer-12345678",
        updatedAt: 20,
        createdAt: 15,
      }),
    ]);
    expect(sorted.map((thread) => thread.id)).toEqual([
      "new-12345678",
      "tienewer-12345678",
      "tieb-12345678",
      "tiea-12345678",
      "old-12345678",
    ]);
  });
});

describe("comment permission decisions", () => {
  test("author by comment key can edit/delete; other keys cannot", () => {
    const comment = makeStoredComment({ authorKeyHash: HASH_A });
    const author = actor({ keyHash: HASH_A });
    const other = actor({ keyHash: HASH_B });
    expect(isCommentAuthor(comment, author)).toBe(true);
    expect(canEditComment(comment, author)).toBe(true);
    expect(canDeleteComment(comment, author)).toBe(true);
    expect(isCommentAuthor(comment, other)).toBe(false);
    expect(canEditComment(comment, other)).toBe(false);
    expect(canDeleteComment(comment, other)).toBe(false);
    expect(canEditComment(comment, actor())).toBe(false);
  });

  test("author by signed-in account id matches without a key", () => {
    const comment = makeStoredComment({
      author: { name: "Alice", userId: "user-1" },
      authorKeyHash: null,
    });
    expect(isCommentAuthor(comment, actor({ userId: "user-1" }))).toBe(true);
    expect(canEditComment(comment, actor({ userId: "user-1" }))).toBe(true);
    expect(isCommentAuthor(comment, actor({ userId: "user-2" }))).toBe(false);
    // Null user ids never match each other.
    const anonComment = makeStoredComment({
      author: { name: "Anon", userId: null },
      authorKeyHash: null,
    });
    expect(isCommentAuthor(anonComment, actor({ userId: null }))).toBe(false);
  });

  test("signed-in author with a stored key can also match by key", () => {
    const comment = makeStoredComment({
      author: { name: "Alice", userId: "user-1" },
      authorKeyHash: HASH_A,
    });
    expect(isCommentAuthor(comment, actor({ keyHash: HASH_A }))).toBe(true);
    expect(isCommentAuthor(comment, actor({ userId: "user-1" }))).toBe(true);
    expect(isCommentAuthor(comment, actor({ userId: "user-2" }))).toBe(false);
  });

  test("editors can delete but never edit others' comments", () => {
    const comment = makeStoredComment({ authorKeyHash: HASH_A });
    const editor = actor({ keyHash: HASH_B, isEditor: true });
    expect(canEditComment(comment, editor)).toBe(false);
    expect(canDeleteComment(comment, editor)).toBe(true);
    expect(canEditComment(comment, actor({ isEditor: true }))).toBe(false);
  });

  test("viewers may comment but cannot moderate threads they did not author", () => {
    const thread = makeStoredThread({ comments: [makeStoredComment()] });
    const threadAuthor = actor({ keyHash: HASH_A });
    const viewer = actor({ keyHash: HASH_B });
    const editor = actor({ keyHash: HASH_B, isEditor: true });
    const ownerEditor = actor({ userId: "owner-1", isEditor: true });
    expect(isCommentThreadAuthor(thread, threadAuthor)).toBe(true);
    expect(canModerateCommentThread(thread, threadAuthor)).toBe(true);
    expect(canResolveCommentThread(thread, threadAuthor)).toBe(true);
    expect(canMoveCommentThreadAnchor(thread, threadAuthor)).toBe(true);
    expect(canDeleteCommentThread(thread, threadAuthor)).toBe(true);
    expect(canModerateCommentThread(thread, viewer)).toBe(false);
    expect(canResolveCommentThread(thread, viewer)).toBe(false);
    expect(canMoveCommentThreadAnchor(thread, viewer)).toBe(false);
    expect(canDeleteCommentThread(thread, viewer)).toBe(false);
    expect(canModerateCommentThread(thread, editor)).toBe(true);
    expect(canModerateCommentThread(thread, ownerEditor)).toBe(true);
  });

  test("thread authorship is determined by the first comment only", () => {
    const thread = makeStoredThread({
      comments: [
        makeStoredComment({ id: "first-12345678", authorKeyHash: HASH_A }),
        makeStoredComment({ id: "reply-12345678", authorKeyHash: HASH_B }),
      ],
    });
    expect(
      canModerateCommentThread(thread, actor({ keyHash: HASH_A }))
    ).toBe(true);
    expect(
      canModerateCommentThread(thread, actor({ keyHash: HASH_B }))
    ).toBe(false);
    // A viewer replying can delete their own reply but not the thread.
    const reply = thread.comments[1];
    expect(canDeleteComment(reply, actor({ keyHash: HASH_B }))).toBe(true);
    expect(canDeleteComment(reply, actor({ keyHash: HASH_A }))).toBe(false);
  });

  test("empty thread comments cannot grant authorship", () => {
    const thread = makeStoredThread({ comments: [] });
    expect(isCommentThreadAuthor(thread, actor({ isEditor: true }))).toBe(
      false
    );
    expect(canModerateCommentThread(thread, actor({ isEditor: true }))).toBe(
      true
    );
  });
});

describe("comment anchor detachment", () => {
  test("resolves element offsets to absolute coordinates and detaches", () => {
    const anchor: CommentAnchor = { x: 15, y: -25, elementId: "el-1" };
    expect(detachCommentAnchor(anchor, { x: 100, y: 200 })).toEqual({
      x: 115,
      y: 175,
      elementId: null,
    });
  });

  test("uses fallback element coordinates or zero when missing", () => {
    const anchor: CommentAnchor = { x: 5, y: 6, elementId: "el-1" };
    expect(
      detachCommentAnchor(anchor, { x: "bad" }, { x: 50, y: 60 })
    ).toEqual({ x: 55, y: 66, elementId: null });
    expect(detachCommentAnchor(anchor, null, null)).toEqual({
      x: 5,
      y: 6,
      elementId: null,
    });
    expect(
      detachCommentAnchor(anchor, { x: Number.NaN, y: Infinity }, undefined)
    ).toEqual({ x: 5, y: 6, elementId: null });
  });

  test("clamps absolute coordinates to the anchor bounds", () => {
    const anchor: CommentAnchor = {
      x: MAX_COMMENT_ANCHOR_COORDINATE,
      y: -MAX_COMMENT_ANCHOR_COORDINATE,
      elementId: "el-1",
    };
    expect(
      detachCommentAnchor(anchor, { x: 500, y: -500 })
    ).toEqual({
      x: MAX_COMMENT_ANCHOR_COORDINATE,
      y: -MAX_COMMENT_ANCHOR_COORDINATE,
      elementId: null,
    });
  });

  test("compares anchors structurally", () => {
    const base: CommentAnchor = { x: 1, y: 2, elementId: "el" };
    expect(anchorsEqual(base, { x: 1, y: 2, elementId: "el" })).toBe(true);
    expect(anchorsEqual(base, { x: 1, y: 2, elementId: null })).toBe(false);
    expect(anchorsEqual(base, { x: 1.5, y: 2, elementId: "el" })).toBe(false);
  });
});
