import { describe, expect, test } from "bun:test";
import {
  MAX_COMMENT_BODY_LENGTH,
  MAX_COMMENT_THREADS,
  MAX_COMMENTS_PER_THREAD,
  type CommentThread,
  type CommentsMessage,
} from "../../src/react-app/comments-api";
import {
  applyCommentsMessage,
  buildCommentAnchor,
  canDeleteComment,
  canDeleteThread,
  canEditComment,
  canMoveThread,
  canResolveThread,
  clampCommentCoordinate,
  computePopoverPosition,
  computeScrollToRevealPin,
  countCommentCodePoints,
  countOpenThreads,
  countResolvedThreads,
  filterThreads,
  formatCommentCount,
  formatCommentExactTime,
  formatCommentIsoTime,
  formatCommentRelativeTime,
  formatReplyCount,
  getAuthorInitial,
  getCommentCount,
  getNewThreadCommenter,
  getReplyCount,
  getThreadAuthorName,
  getThreadExcerpt,
  hitTestElementAt,
  isCommentEditor,
  isOwnComment,
  isThreadAuthor,
  mapCommentsError,
  removeThread,
  resolveCommentAuthorName,
  resolvePinScenePosition,
  sceneToViewportCoords,
  sortThreads,
  upsertThread,
  validateCommentBodyInput,
  viewportToSceneCoords,
  type SceneElementLike,
  type ViewportTransform,
} from "../../src/react-app/comments-ui";

const transform: ViewportTransform = {
  scrollX: 100,
  scrollY: 50,
  zoom: { value: 2 },
  offsetLeft: 5,
  offsetTop: 7,
};

const thread = (
  id: string,
  overrides: Partial<CommentThread> = {}
): CommentThread => ({
  id,
  anchor: { x: 10, y: 20, elementId: null },
  comments: [
    {
      id: `${id}-c1`,
      body: `Body ${id}`,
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

describe("comment coordinate transforms", () => {
  test("matches Excalidraw 0.18 scene↔viewport formulas with offsets", () => {
    expect(sceneToViewportCoords({ x: 10, y: 20 }, transform)).toEqual({
      x: 225,
      y: 147,
    });
    expect(viewportToSceneCoords({ x: 225, y: 147 }, transform)).toEqual({
      x: 10,
      y: 20,
    });
    // Number zoom and omitted offsets default to 0.
    expect(
      sceneToViewportCoords({ x: -15, y: 40 }, { scrollX: 5, scrollY: -10, zoom: 0.5 })
    ).toEqual({ x: -5, y: 15 });
    expect(
      viewportToSceneCoords({ x: -5, y: 15 }, { scrollX: 5, scrollY: -10, zoom: 0.5 })
    ).toEqual({ x: -15, y: 40 });
  });

  test("round-trips arbitrary points", () => {
    for (const point of [
      { x: 0, y: 0 },
      { x: 1234.5, y: -987.25 },
      { x: -9e6, y: 4e6 },
    ]) {
      const viewport = sceneToViewportCoords(point, transform);
      const scene = viewportToSceneCoords(viewport, transform);
      expect(scene.x).toBeCloseTo(point.x, 6);
      expect(scene.y).toBeCloseTo(point.y, 6);
    }
  });
});

describe("comment element anchoring and hit testing", () => {
  const elements: SceneElementLike[] = [
    { id: "bg", type: "rectangle", x: 0, y: 0, width: 400, height: 300 },
    { id: "deleted", type: "rectangle", x: 0, y: 0, width: 400, height: 300, isDeleted: true },
    { id: "box", type: "rectangle", x: 50, y: 60, width: 100, height: 40 },
    { id: "top", type: "rectangle", x: 100, y: 70, width: 30, height: 20 },
  ];

  test("resolves element-relative anchors against live elements", () => {
    const anchor = { x: 12, y: -8, elementId: "box" };
    expect(resolvePinScenePosition({ anchor }, elements)).toEqual({
      x: 62,
      y: 52,
    });
    // Moves with the element.
    const moved = elements.map((item) =>
      item.id === "box" ? { ...item, x: 80, y: 100 } : item
    );
    expect(resolvePinScenePosition({ anchor }, moved)).toEqual({ x: 92, y: 92 });
    // Absolute anchors ignore element positions.
    expect(
      resolvePinScenePosition(
        { anchor: { x: 5, y: 6, elementId: null } },
        elements
      )
    ).toEqual({ x: 5, y: 6 });
  });

  test("falls back to stored coords for missing or deleted elements", () => {
    expect(
      resolvePinScenePosition(
        { anchor: { x: 5, y: 6, elementId: "missing" } },
        elements
      )
    ).toEqual({ x: 5, y: 6 });
    expect(
      resolvePinScenePosition(
        { anchor: { x: 5, y: 6, elementId: "deleted" } },
        elements
      )
    ).toEqual({ x: 5, y: 6 });
    // An empty elementId behaves like an absolute anchor.
    expect(
      resolvePinScenePosition(
        { anchor: { x: 7, y: 8, elementId: "" } },
        elements
      )
    ).toEqual({ x: 7, y: 8 });
  });

  test("hit-tests the topmost live element and skips tombstones", () => {
    expect(hitTestElementAt(elements, { x: 110, y: 75 })?.id).toBe("top");
    expect(hitTestElementAt(elements, { x: 60, y: 65 })?.id).toBe("box");
    expect(hitTestElementAt(elements, { x: 350, y: 250 })?.id).toBe("bg");
    expect(hitTestElementAt(elements, { x: 500, y: 500 })).toBeNull();
    // Deleted-only scene has no hit.
    expect(
      hitTestElementAt(
        [{ id: "gone", x: 0, y: 0, width: 100, height: 100, isDeleted: true }],
        { x: 10, y: 10 }
      )
    ).toBeNull();
  });

  test("hit-tests rotated elements around their center", () => {
    const rotated: SceneElementLike[] = [
      { id: "rot", type: "rectangle", x: 0, y: 0, width: 100, height: 20, angle: Math.PI / 2 },
    ];
    // Rotated 90°: the long axis is now vertical around (50, 10).
    expect(hitTestElementAt(rotated, { x: 50, y: 50 })?.id).toBe("rot");
    expect(hitTestElementAt(rotated, { x: 50, y: 10 })?.id).toBe("rot");
    // The unrotated corner (0, 0) is outside after rotation.
    expect(hitTestElementAt(rotated, { x: 0, y: 0 })).toBeNull();
  });

  test("builds element-relative anchors or absolute anchors, clamped to protocol bounds", () => {
    const box = elements[2];
    expect(buildCommentAnchor({ x: 75, y: 80 }, box)).toEqual({
      x: 25,
      y: 20,
      elementId: "box",
    });
    expect(buildCommentAnchor({ x: 75.5, y: 80.25 }, null)).toEqual({
      x: 75.5,
      y: 80.25,
      elementId: null,
    });
    expect(buildCommentAnchor({ x: 2e7, y: -2e7 }, null)).toEqual({
      x: 1e7,
      y: -1e7,
      elementId: null,
    });
    expect(clampCommentCoordinate(Number.NaN)).toBe(0);
    expect(clampCommentCoordinate(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampCommentCoordinate(-15)).toBe(-15);
  });
});

describe("comment permission helpers", () => {
  test("editors and owners can moderate; only authors can edit bodies", () => {
    const viewer = { role: "viewer" as const, owner: false };
    const editor = { role: "editor" as const, owner: false };
    const owner = { role: "viewer" as const, owner: true };

    expect(isCommentEditor(viewer)).toBe(false);
    expect(isCommentEditor(editor)).toBe(true);
    expect(isCommentEditor(owner)).toBe(true);
    expect(isCommentEditor({ role: null })).toBe(false);

    // Viewer, not author.
    expect(canEditComment({ ...viewer })).toBe(false);
    expect(canDeleteComment({ ...viewer })).toBe(false);
    expect(canResolveThread({ ...viewer })).toBe(false);
    expect(canMoveThread({ ...viewer })).toBe(false);
    expect(canDeleteThread({ ...viewer })).toBe(false);

    // Viewer, thread/comment author.
    expect(canEditComment({ ...viewer, isAuthor: true })).toBe(true);
    expect(canDeleteComment({ ...viewer, isAuthor: true })).toBe(true);
    expect(canResolveThread({ ...viewer, isAuthor: true })).toBe(true);
    expect(canMoveThread({ ...viewer, isAuthor: true })).toBe(true);
    expect(canDeleteThread({ ...viewer, isAuthor: true })).toBe(true);

    // Editor, not author: cannot edit someone else's body, can delete/resolve.
    expect(canEditComment({ ...editor })).toBe(false);
    expect(canDeleteComment({ ...editor })).toBe(true);
    expect(canResolveThread({ ...editor })).toBe(true);
    expect(canDeleteThread({ ...editor })).toBe(true);

    // Owner grant counts as editor even if role is viewer.
    expect(canDeleteComment({ ...owner })).toBe(true);
    expect(canEditComment({ ...owner })).toBe(false);
  });

  test("identifies own comments by account id or local authorship set", () => {
    const signedIn = {
      id: "c1",
      author: { name: "Alice", userId: "user-1" },
    };
    expect(isOwnComment(signedIn, { userId: "user-1" })).toBe(true);
    expect(isOwnComment(signedIn, { userId: "user-2" })).toBe(false);
    expect(isOwnComment(signedIn, { userId: null })).toBe(false);

    const anonymous = {
      id: "c2",
      author: { name: "Guest 1234", userId: null },
    };
    expect(isOwnComment(anonymous, { userId: "user-1" })).toBe(false);
    expect(
      isOwnComment(anonymous, {
        userId: null,
        authoredCommentIds: new Set(["c2"]),
      })
    ).toBe(true);
    expect(
      isOwnComment(anonymous, {
        userId: null,
        authoredCommentIds: new Set(["other"]),
      })
    ).toBe(false);

    const replies: CommentThread = thread("t", {
      comments: [
        { ...thread("t").comments[0]!, id: "first", author: { name: "A", userId: "u-a" } },
        { ...thread("t").comments[0]!, id: "second", author: { name: "B", userId: "u-b" } },
      ],
    });
    expect(isThreadAuthor(replies, { userId: "u-a" })).toBe(true);
    expect(isThreadAuthor(replies, { userId: "u-b" })).toBe(false);
    expect(isThreadAuthor(replies, { userId: null, authoredCommentIds: new Set(["first"]) })).toBe(true);
    expect(isThreadAuthor(replies, { userId: null, authoredCommentIds: new Set(["second"]) })).toBe(false);
  });
});

describe("comment thread sorting, filtering, and live updates", () => {
  const a = thread("a", { updatedAt: 100, createdAt: 10 });
  const b = thread("b", { updatedAt: 300, createdAt: 20 });
  const c = thread("c", {
    updatedAt: 200,
    createdAt: 30,
    resolved: true,
    resolvedAt: 250,
    resolvedBy: "Editor",
  });

  test("sorts newest updatedAt first with stable tie-breakers", () => {
    expect(sortThreads([a, b, c]).map((item) => item.id)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(
      sortThreads([
        thread("x", { updatedAt: 5, createdAt: 1 }),
        thread("y", { updatedAt: 5, createdAt: 2 }),
        thread("z", { updatedAt: 5, createdAt: 2 }),
      ]).map((item) => item.id)
    ).toEqual(["y", "z", "x"]);
    // Original array is not mutated.
    const original = [a, b, c];
    sortThreads(original);
    expect(original.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  test("filters tabs and counts open/resolved threads", () => {
    expect(filterThreads([a, b, c], "open").map((item) => item.id)).toEqual([
      "a",
      "b",
    ]);
    expect(filterThreads([a, b, c], "resolved").map((item) => item.id)).toEqual([
      "c",
    ]);
    expect(countOpenThreads([a, b, c])).toBe(2);
    expect(countResolvedThreads([a, b, c])).toBe(1);
    expect(countOpenThreads([])).toBe(0);
  });

  test("upserts and removes threads", () => {
    expect(upsertThread([a, b], { ...a, updatedAt: 400 }).map((item) => item.id)).toEqual([
      "a",
      "b",
    ]);
    expect(upsertThread([a], c).map((item) => item.id)).toEqual(["c", "a"]);
    expect(removeThread([a, b, c], "b").map((item) => item.id)).toEqual(["a", "c"]);
  });

  test("applies comments WS messages for every reason", () => {
    const list = [a, b];
    const replied: CommentsMessage = {
      type: "comments",
      reason: "replied",
      threadId: "a",
      thread: { ...a, updatedAt: 900 },
    };
    expect(applyCommentsMessage(list, replied).map((item) => item.id)).toEqual([
      "a",
      "b",
    ]);
    expect(applyCommentsMessage(list, replied)[0]?.updatedAt).toBe(900);

    const created: CommentsMessage = {
      type: "comments",
      reason: "created",
      threadId: "n",
      thread: thread("n", { updatedAt: 950 }),
    };
    expect(applyCommentsMessage(list, created).map((item) => item.id)).toEqual([
      "n",
      "b",
      "a",
    ]);

    const deleted: CommentsMessage = {
      type: "comments",
      reason: "deleted",
      threadId: "a",
      thread: null,
    };
    expect(applyCommentsMessage(list, deleted).map((item) => item.id)).toEqual([
      "b",
    ]);

    const resolved: CommentsMessage = {
      type: "comments",
      reason: "resolved",
      threadId: "b",
      thread: { ...b, resolved: true, updatedAt: 1200 },
    };
    expect(applyCommentsMessage(list, resolved)[0]?.resolved).toBe(true);
  });

  test("computes new-thread toast author names without toasting own threads", () => {
    const createdBy = (author: { name: string; userId: string | null }): CommentsMessage => ({
      type: "comments",
      reason: "created",
      threadId: "t",
      thread: {
        ...thread("t"),
        comments: [{ ...thread("t").comments[0]!, author }],
      },
    });
    expect(
      getNewThreadCommenter(createdBy({ name: "Bob", userId: null }))
    ).toBe("Bob");
    expect(
      getNewThreadCommenter(createdBy({ name: "Bob", userId: null }), {
        isOwnThread: true,
      })
    ).toBeNull();
    expect(
      getNewThreadCommenter(createdBy({ name: "Bob", userId: "u1" }), {
        currentUserId: "u1",
      })
    ).toBeNull();
    expect(
      getNewThreadCommenter(createdBy({ name: "Bob", userId: "u2" }), {
        currentUserId: "u1",
      })
    ).toBe("Bob");
    expect(
      getNewThreadCommenter(createdBy({ name: "Bob", userId: null }), {
        currentUserId: "u1",
      })
    ).toBe("Bob");
    expect(
      getNewThreadCommenter({ ...createdBy({ name: "Bob", userId: null }), reason: "replied" })
    ).toBeNull();
    expect(
      getNewThreadCommenter({ ...createdBy({ name: "Bob", userId: null }), thread: null })
    ).toBeNull();
  });

  test("derives excerpts, author names, initials, and counts", () => {
    const long = thread("t", {
      comments: [
        {
          ...thread("t").comments[0]!,
          body: "  First line\n\n  second   line\twith   spaces  ",
        },
      ],
    });
    expect(getThreadExcerpt(long)).toBe("First line second line with spaces");
    expect(getThreadExcerpt(long, 12)).toBe("First line…");
    const emoji = thread("e", {
      comments: [{ ...thread("e").comments[0]!, body: "😀😀😀😀😀" }],
    });
    expect(getThreadExcerpt(emoji, 3)).toBe("😀😀…");
    expect(getThreadExcerpt(thread("empty", { comments: [] }))).toBe("");

    expect(getThreadAuthorName(thread("t"))).toBe("Alice");
    expect(
      getThreadAuthorName(
        thread("t", {
          comments: [{ ...thread("t").comments[0]!, author: { name: "  ", userId: null } }],
        })
      )
    ).toBe("Guest");
    expect(getAuthorInitial("alice")).toBe("A");
    expect(getAuthorInitial("  bob")).toBe("B");
    expect(getAuthorInitial("😀 smile")).toBe("😀");
    expect(getAuthorInitial("")).toBe("?");
    expect(getAuthorInitial(null)).toBe("?");

    const withReplies = thread("t", {
      comments: [
        thread("t").comments[0]!,
        { ...thread("t").comments[0]!, id: "c2" },
        { ...thread("t").comments[0]!, id: "c3" },
      ],
    });
    expect(getCommentCount(withReplies)).toBe(3);
    expect(getReplyCount(withReplies)).toBe(2);
    expect(getReplyCount(thread("solo"))).toBe(0);
    expect(formatCommentCount(1)).toBe("1 comment");
    expect(formatCommentCount(2)).toBe("2 comments");
    expect(formatReplyCount(0)).toBe("No replies");
    expect(formatReplyCount(1)).toBe("1 reply");
    expect(formatReplyCount(3)).toBe("3 replies");
  });
});

describe("comment time formatting", () => {
  const now = 1_700_000_000_000;
  test("reuses the shared relative time formatter", () => {
    expect(formatCommentRelativeTime(now - 10_000, now)).toBe("just now");
    expect(formatCommentRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatCommentRelativeTime(now - 2 * 3_600_000, now)).toBe("2h ago");
    expect(formatCommentRelativeTime(now - 3 * 86_400_000, now)).toBe("3d ago");
    expect(formatCommentRelativeTime(Number.NaN, now)).toBe("");
    expect(formatCommentExactTime(now)).toBe(new Date(now).toLocaleString());
    expect(formatCommentExactTime(Number.NaN)).toBeUndefined();
    expect(formatCommentIsoTime(now)).toBe(new Date(now).toISOString());
    expect(formatCommentIsoTime(Number.NaN)).toBeUndefined();
  });
});

describe("comment body validation and author names", () => {
  test("trims and validates bodies like the server", () => {
    expect(validateCommentBodyInput(42)).toEqual({
      ok: false,
      error: "Write a comment first.",
    });
    expect(validateCommentBodyInput("   \n ")).toEqual({
      ok: false,
      error: "Write a comment first.",
    });
    expect(validateCommentBodyInput("  Hello  ")).toEqual({
      ok: true,
      value: "Hello",
    });
    expect(validateCommentBodyInput("line 1\nline 2\tok")).toEqual({
      ok: true,
      value: "line 1\nline 2\tok",
    });
    expect(validateCommentBodyInput("bad\rcarriage")).toEqual({
      ok: false,
      error: "Comments can't include control characters.",
    });
    expect(validateCommentBodyInput("bad\u0000nul")).toEqual({
      ok: false,
      error: "Comments can't include control characters.",
    });
    expect(validateCommentBodyInput("bad\u007fdel").ok).toBe(false);

    const maxEmoji = "😀".repeat(MAX_COMMENT_BODY_LENGTH);
    expect(validateCommentBodyInput(maxEmoji)).toEqual({
      ok: true,
      value: maxEmoji,
    });
    expect(validateCommentBodyInput(`${maxEmoji}a`)).toEqual({
      ok: false,
      error: `Comments can be up to ${MAX_COMMENT_BODY_LENGTH} characters.`,
    });
    expect(countCommentCodePoints(maxEmoji)).toBe(2000);
    expect(countCommentCodePoints("abc")).toBe(3);
  });

  test("resolves author names with guest fallback and safe limits", () => {
    expect(resolveCommentAuthorName("  Alice  ", "Guest 0001")).toBe("Alice");
    expect(resolveCommentAuthorName(null, "Guest 0001")).toBe("Guest 0001");
    expect(resolveCommentAuthorName("   ", "  Guest 0001  ")).toBe("Guest 0001");
    expect(resolveCommentAuthorName(null, null)).toBe("Guest");
    expect(resolveCommentAuthorName("Bad\u0000Name", "Guest")).toBe("Bad Name");
    expect(resolveCommentAuthorName("a".repeat(80), "Guest")).toHaveLength(64);
  });
});

describe("comment popover placement and scroll reveal", () => {
  test("prefers the right side, flips left near the right edge, and clamps", () => {
    expect(
      computePopoverPosition({
        anchor: { x: 100, y: 300 },
        width: 300,
        height: 200,
        viewportWidth: 1200,
        viewportHeight: 800,
      })
    ).toEqual({ left: 124, top: 200, placement: "right" });

    expect(
      computePopoverPosition({
        anchor: { x: 1050, y: 300 },
        width: 300,
        height: 200,
        viewportWidth: 1200,
        viewportHeight: 800,
      })
    ).toEqual({ left: 726, top: 200, placement: "left" });

    // Neither side fits: center and clamp within margins.
    const centered = computePopoverPosition({
      anchor: { x: 350, y: 10 },
      width: 500,
      height: 200,
      viewportWidth: 700,
      viewportHeight: 600,
      margin: 8,
    });
    expect(centered).toEqual({ left: 100, top: 8, placement: "center" });

    // Popover wider than the viewport clamps to the margin.
    const tooWide = computePopoverPosition({
      anchor: { x: 200, y: 300 },
      width: 500,
      height: 200,
      viewportWidth: 400,
      viewportHeight: 600,
    });
    expect(tooWide.left).toBe(8);

    // Near the bottom/right edges flips left and clamps top.
    const clamped = computePopoverPosition({
      anchor: { x: 1190, y: 590 },
      width: 300,
      height: 200,
      viewportWidth: 1200,
      viewportHeight: 600,
    });
    expect(clamped).toEqual({ left: 866, top: 392, placement: "left" });
  });

  test("computes scroll offsets that center the pin in the usable canvas area", () => {
    const scroll = computeScrollToRevealPin(
      { x: 100, y: 50 },
      { width: 1000, height: 800, zoom: 2 },
      { right: 390 }
    );
    // Usable width 610 -> center x = 305 viewport px -> scrollX = 305/2 - 100.
    expect(scroll).toEqual({ scrollX: 52.5, scrollY: 150 });
    const viewport = sceneToViewportCoords(
      { x: 100, y: 50 },
      { scrollX: scroll.scrollX, scrollY: scroll.scrollY, zoom: 2 }
    );
    expect(viewport.x).toBeCloseTo(305);
    expect(viewport.y).toBeCloseTo(400);

    const sheet = computeScrollToRevealPin(
      { x: 0, y: 0 },
      { width: 375, height: 667, zoom: 1 },
      { top: 40, bottom: 333 }
    );
    expect(sheet.scrollX).toBeCloseTo(187.5);
    expect(sheet.scrollY).toBeCloseTo(40 + (667 - 40 - 333) / 2);

    expect(
      computeScrollToRevealPin(
        { x: 10, y: 20 },
        { width: 0, height: 0, zoom: 0 },
        { left: 10, right: 10, top: 5, bottom: 5 }
      )
    ).toEqual({ scrollX: 10.5 - 10, scrollY: 5.5 - 20 });
  });
});

describe("comment error mapping", () => {
  test("maps network, abort, and rate-limit failures", () => {
    expect(mapCommentsError({ code: "ABORTED", aborted: true })).toBe(
      "Request was cancelled."
    );
    expect(mapCommentsError({ code: "NETWORK_ERROR", network: true })).toContain(
      "Couldn't reach the room"
    );
    expect(
      mapCommentsError({ code: "RATE_LIMITED", status: 429, retryAfterMs: 4200 })
    ).toBe("Too many requests. Try again in 5 seconds.");
    expect(mapCommentsError({ code: "RATE_LIMITED", status: 429 })).toBe(
      "Too many requests. Try again in a minute."
    );
  });

  test("maps comment and thread limits and not-found errors", () => {
    expect(mapCommentsError({ code: "COMMENT_LIMIT" }, "create")).toContain(
      `${MAX_COMMENT_THREADS} comment threads`
    );
    expect(mapCommentsError({ code: "COMMENT_LIMIT" }, "reply")).toContain(
      `${MAX_COMMENTS_PER_THREAD} comments`
    );
    expect(mapCommentsError({ code: "COMMENT_LIMIT" }, "edit")).toContain(
      "comment limit"
    );
    expect(mapCommentsError({ code: "COMMENT_NOT_FOUND" })).toContain(
      "no longer exists"
    );
    expect(mapCommentsError({ code: "THREAD_NOT_FOUND" })).toContain(
      "thread no longer exists"
    );
    expect(mapCommentsError({ status: 404 })).toContain("thread no longer exists");
  });

  test("maps permission, validation, and access errors per action", () => {
    expect(mapCommentsError({ code: "NOT_COMMENT_AUTHOR" }, "edit")).toBe(
      "Only the author can edit this comment."
    );
    expect(
      mapCommentsError({ code: "NOT_COMMENT_AUTHOR" }, "delete-comment")
    ).toContain("author or an editor");
    expect(
      mapCommentsError({ code: "NOT_COMMENT_AUTHOR" }, "delete-thread")
    ).toContain("thread author or an editor");
    expect(
      mapCommentsError({ code: "NOT_COMMENT_AUTHOR" }, "resolve")
    ).toContain("resolve or reopen");
    expect(mapCommentsError({ status: 403 }, "move")).toContain("move this thread");
    expect(mapCommentsError({ code: "INVALID_COMMENT" })).toContain(
      "isn't valid"
    );
    expect(mapCommentsError({ code: "INVALID_BODY" }, "reply")).toContain(
      "Check your comment"
    );
    expect(mapCommentsError({ status: 400 })).toBe(
      "Check your comment and try again."
    );
    expect(mapCommentsError({ code: "INVALID_ROOM_ID" })).toContain(
      "room link isn't valid"
    );
    expect(mapCommentsError({ code: "INVALID_TOKEN" }, "load")).toContain(
      "Couldn't load comments"
    );
    expect(mapCommentsError({ status: 401 }, "create")).toContain(
      "access is no longer valid"
    );
    expect(mapCommentsError({ code: "LINK_REQUIRED" })).toContain(
      "valid room link"
    );
    expect(
      mapCommentsError({ code: "LINK_REQUIRED", status: 401 }, "load")
    ).toContain("valid room link");
    expect(mapCommentsError({ code: "INVALID_LINK" })).toContain(
      "valid room link"
    );
    expect(
      mapCommentsError({ code: "INVALID_LINK", status: 401 }, "create")
    ).toContain("valid room link");
    expect(mapCommentsError({ code: "PERSISTENCE_FAILED" }, "create")).toContain(
      "couldn't save that comment"
    );
    expect(mapCommentsError({ status: 500 }, "load")).toContain(
      "Couldn't load comments"
    );
    expect(mapCommentsError({ code: "INVALID_RESPONSE" })).toContain(
      "unexpected response"
    );
  });

  test("falls back per action and handles unknown errors", () => {
    expect(mapCommentsError(null, "load")).toBe("Couldn't load comments. Try again.");
    expect(mapCommentsError({}, "create")).toBe(
      "Couldn't add your comment. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "reply")).toBe(
      "Couldn't post your reply. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "edit")).toBe(
      "Couldn't save your edit. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "delete-comment")).toBe(
      "Couldn't delete that comment. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "delete-thread")).toBe(
      "Couldn't delete that thread. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "resolve")).toBe(
      "Couldn't resolve that thread. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "reopen")).toBe(
      "Couldn't reopen that thread. Try again."
    );
    expect(mapCommentsError({ code: "WHAT" }, "move")).toBe(
      "Couldn't move that thread. Try again."
    );
    expect(mapCommentsError("boom")).toContain("Couldn't load comments");
  });
});
