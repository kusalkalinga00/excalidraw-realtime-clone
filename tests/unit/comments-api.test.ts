import { describe, expect, test } from "bun:test";
import {
  MAX_COMMENT_ANCHOR_COORDINATE,
  CommentBodySchema,
  CommentsMessageSchema,
  CommentsApiError,
  CommentThreadSchema,
  MAX_COMMENT_BODY_LENGTH,
  MAX_COMMENT_THREADS,
  MAX_COMMENTS_PER_THREAD,
  createCommentReply,
  createCommentThread,
  deleteComment,
  deleteCommentThread,
  fetchComments,
  parseCommentsMessage,
  updateComment,
  updateCommentThread,
  type CommentThread,
} from "../../src/react-app/comments-api";
import { parseServerFrame } from "../../src/react-app/history-api";
import {
  CommentBodySchema as SharedCommentBodySchema,
  CommentsMessageSchema as SharedCommentsMessageSchema,
  CommentThreadSchema as SharedCommentThreadSchema,
} from "../../src/types/comment.schema";

const location = { protocol: "https:", host: "app.example.com" };
const KEY = "A".repeat(43);

const thread = (overrides: Partial<CommentThread> = {}): CommentThread => ({
  id: "m1abc-12345678",
  anchor: { x: 12, y: -8, elementId: "el-1" },
  comments: [
    {
      id: "c1abc-12345678",
      body: "Looks good",
      author: { name: "Alice", userId: "user-1" },
      createdAt: 1_700_000_000_000,
      editedAt: null,
    },
  ],
  resolved: false,
  resolvedAt: null,
  resolvedBy: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...overrides,
});

interface CapturedRequest {
  url: string;
  init: RequestInit;
}

const makeFetch = (
  handler: (url: string, init: RequestInit) => Response | Promise<Response>
): { fetchImpl: typeof fetch; requests: CapturedRequest[] } => {
  const requests: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const requestInit = init ?? {};
    const url = typeof input === "string" ? input : input.toString();
    requests.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

const catchCommentsError = async (
  promise: Promise<unknown>
): Promise<CommentsApiError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CommentsApiError);
    return error as CommentsApiError;
  }
  throw new Error("Expected CommentsApiError");
};

const headersOf = (init: RequestInit): Record<string, string> =>
  (init.headers ?? {}) as Record<string, string>;

describe("comment schemas", () => {
  test("reuses the shared client/server contract schemas", () => {
    expect(CommentThreadSchema).toBe(SharedCommentThreadSchema);
    expect(CommentsMessageSchema).toBe(SharedCommentsMessageSchema);
    expect(CommentBodySchema).toBe(SharedCommentBodySchema);
    for (const bad of [
      thread({ anchor: { x: 0, y: 0, elementId: "" } }),
      thread({ comments: [{ ...thread().comments[0], body: " untrimmed" }] }),
      thread({
        comments: [
          {
            ...thread().comments[0],
            author: { name: "Alice\nBob", userId: null },
          },
        ],
      }),
      thread({
        comments: [
          {
            ...thread().comments[0],
            author: { name: "Alice", userId: "" },
          },
        ],
      }),
      thread({ comments: [{ ...thread().comments[0], id: "bad id" }] }),
      thread({ createdAt: -1 }),
      thread({ resolvedAt: -1 }),
    ]) {
      expect(CommentThreadSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("exposes contract limits and validates comment threads", () => {
    expect(MAX_COMMENT_THREADS).toBe(500);
    expect(MAX_COMMENTS_PER_THREAD).toBe(100);
    expect(MAX_COMMENT_BODY_LENGTH).toBe(2000);
    expect(CommentThreadSchema.parse(thread())).toEqual(thread());
    expect(
      CommentThreadSchema.parse(
        thread({
          anchor: { x: MAX_COMMENT_ANCHOR_COORDINATE, y: -MAX_COMMENT_ANCHOR_COORDINATE, elementId: null },
          resolved: true,
          resolvedAt: 1_700_000_100_000,
          resolvedBy: "Bob",
          comments: [
            {
              id: "c2abc-12345678",
              body: "Line one\nLine two\tindented",
              author: { name: "Bob", userId: null },
              createdAt: 10,
              editedAt: 11,
            },
          ],
        })
      ).resolved
    ).toBe(true);

    for (const bad of [
      { ...thread(), id: "" },
      thread({ anchor: { x: Number.NaN, y: 0, elementId: null } }),
      thread({ anchor: { x: MAX_COMMENT_ANCHOR_COORDINATE + 1, y: 0, elementId: null } }),
      thread({ anchor: { x: 0, y: 0, elementId: "x".repeat(257) } }),
      thread({ comments: [] }),
      thread({
        comments: Array.from({ length: 101 }, () => thread().comments[0]),
      }),
      thread({ comments: [{ ...thread().comments[0], body: "  " }] }),
      thread({ comments: [{ ...thread().comments[0], body: "a".repeat(2001) }] }),
      thread({ comments: [{ ...thread().comments[0], body: "bad\u0000body" }] }),
      thread({ comments: [{ ...thread().comments[0], body: "bad\rbody" }] }),
      thread({ comments: [{ ...thread().comments[0], body: "ok" }], resolvedAt: "x" as unknown as number }),
      thread({ comments: [{ ...thread().comments[0], author: { name: "", userId: null } }] }),
      thread({ comments: [{ ...thread().comments[0], author: { name: "A".repeat(65), userId: null } }] }),
    ]) {
      expect(CommentThreadSchema.safeParse(bad).success).toBe(false);
    }
    // 2000 code points (emoji count once) is accepted.
    expect(
      CommentThreadSchema.safeParse(
        thread({
          comments: [{ ...thread().comments[0], body: "😀".repeat(2000) }],
        })
      ).success
    ).toBe(true);
  });

  test("parses comments WS frames and ignores malformed ones", () => {
    for (const reason of [
      "created",
      "replied",
      "edited",
      "deleted",
      "resolved",
      "reopened",
      "moved",
    ] as const) {
      const frame = {
        type: "comments",
        reason,
        threadId: thread().id,
        thread: reason === "deleted" ? null : thread(),
      };
      expect(parseCommentsMessage(frame)).toEqual(frame);
      expect(parseServerFrame(frame)).toEqual(frame);
    }
    for (const bad of [
      null,
      {},
      { type: "comments" },
      { type: "comments", reason: "weird", threadId: "t", thread: null },
      { type: "comments", reason: "created", threadId: "", thread: null },
      { type: "comments", reason: "created", threadId: "t", thread: 5 },
      { type: "comments", reason: "created", threadId: "t" },
    ]) {
      expect(parseCommentsMessage(bad)).toBeNull();
      expect(parseServerFrame(bad)).toBeNull();
    }
    // Existing frames still route through shared parsing.
    expect(
      parseServerFrame({
        type: "pointer",
        data: { userId: "u1", x: 1, y: 2, tool: "pointer", button: "up" },
      })?.type
    ).toBe("pointer");
  });
});

describe("fetchComments", () => {
  test("GETs the encoded room comments URL with credentials and comment key", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ threads: [thread()] })
    );
    const result = await fetchComments("room/a?b", {
      fetchImpl,
      location,
      authToken: "pass-1",
      commentKey: KEY,
    });
    expect(result).toEqual([thread()]);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%2Fa%3Fb/comments"
    );
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(headersOf(requests[0].init)).toEqual({
      Authorization: "Bearer pass-1",
      "X-Comment-Key": KEY,
    });
    expect(requests[0].init.body).toBeUndefined();
  });

  test("uses the default browser comment key and omits empty Authorization", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ threads: [] })
    );
    await fetchComments("room 1", { fetchImpl, location, authToken: "" });
    const headers = headersOf(requests[0].init);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/comments"
    );
    expect(headers.Authorization).toBeUndefined();
    expect(headers["X-Comment-Key"]?.length).toBe(43);
  });

  test("supports apiUrl overrides and aborts", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ threads: [] })
    );
    await fetchComments("room 1", {
      fetchImpl,
      location,
      apiUrl: "api.example.com",
      signal: new AbortController().signal,
    });
    expect(requests[0].url).toBe(
      "https://api.example.com/api/rooms/room%201/comments"
    );
    expect(requests[0].init.signal).toBeInstanceOf(AbortSignal);

    const aborting = makeFetch(() => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    });
    const abortError = await catchCommentsError(
      fetchComments("room 1", { fetchImpl: aborting.fetchImpl, location })
    );
    expect(abortError.code).toBe("ABORTED");
    expect(abortError.aborted).toBe(true);
    expect(abortError.network).toBe(true);
  });
});

describe("comment mutations", () => {
  test("createCommentThread POSTs anchor, body, and author name", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ thread: thread() }, 201)
    );
    const created = await createCommentThread(
      "room/1",
      {
        anchor: { x: 5, y: 6, elementId: null },
        body: "Hi there",
        authorName: "Alice",
      },
      { fetchImpl, location, authToken: "link-1", commentKey: KEY }
    );
    expect(created).toEqual(thread());
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%2F1/comments"
    );
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(headersOf(requests[0].init)).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer link-1",
      "X-Comment-Key": KEY,
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      anchor: { x: 5, y: 6, elementId: null },
      body: "Hi there",
      authorName: "Alice",
    });
  });

  test("createCommentReply POSTs to the replies URL", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ thread: thread() }, 201)
    );
    await createCommentReply(
      "room 1",
      "thread/2",
      { body: "Reply", authorName: "Bob" },
      { fetchImpl, location, commentKey: KEY }
    );
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/comments/thread%2F2/replies"
    );
    expect(requests[0].init.method).toBe("POST");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      body: "Reply",
      authorName: "Bob",
    });
    expect(headersOf(requests[0].init)["X-Comment-Key"]).toBe(KEY);
  });

  test("updateCommentThread PATCHes only provided fields", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ thread: thread({ resolved: true }) })
    );
    const resolved = await updateCommentThread(
      "room 1",
      "t1",
      { resolved: true },
      { fetchImpl, location, commentKey: KEY }
    );
    expect(resolved.resolved).toBe(true);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/comments/t1"
    );
    expect(requests[0].init.method).toBe("PATCH");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      resolved: true,
    });

    const withResolver = makeFetch(() =>
      jsonResponse({ thread: thread({ resolved: true, resolvedBy: "Alice" }) })
    );
    const resolvedWithName = await updateCommentThread(
      "room 1",
      "t1",
      { resolved: true, resolvedBy: "Alice" },
      { fetchImpl: withResolver.fetchImpl, location, commentKey: KEY }
    );
    expect(resolvedWithName.resolvedBy).toBe("Alice");
    expect(JSON.parse(String(withResolver.requests[0].init.body))).toEqual({
      resolved: true,
      resolvedBy: "Alice",
    });

    const move = makeFetch(() => jsonResponse({ thread: thread() }));
    await updateCommentThread(
      "room 1",
      "t1",
      { anchor: { x: 1, y: 2, elementId: "el" } },
      { fetchImpl: move.fetchImpl, location, commentKey: KEY }
    );
    expect(JSON.parse(String(move.requests[0].init.body))).toEqual({
      anchor: { x: 1, y: 2, elementId: "el" },
    });
  });

  test("updateComment PATCHes the comment URL with a body", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ thread: thread() })
    );
    await updateComment("room 1", "t 1", "c/1", "Edited", {
      fetchImpl,
      location,
      commentKey: KEY,
    });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/comments/t%201/c%2F1"
    );
    expect(requests[0].init.method).toBe("PATCH");
    expect(headersOf(requests[0].init)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      body: "Edited",
    });
  });

  test("deleteComment DELETEs a comment and can return a null thread", async () => {
    const { fetchImpl, requests } = makeFetch(() =>
      jsonResponse({ thread: null })
    );
    const result = await deleteComment("room 1", "t1", "c1", {
      fetchImpl,
      location,
      commentKey: KEY,
    });
    expect(result).toBeNull();
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/comments/t1/c1"
    );
    expect(requests[0].init.method).toBe("DELETE");
    expect(headersOf(requests[0].init)["X-Comment-Key"]).toBe(KEY);

    const returnsThread = makeFetch(() =>
      jsonResponse({ thread: thread() })
    );
    const updated = await deleteComment("room 1", "t1", "c1", {
      fetchImpl: returnsThread.fetchImpl,
      location,
      commentKey: KEY,
    });
    expect(updated).toEqual(thread());
  });

  test("deleteCommentThread DELETEs the thread and accepts 204", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(null, { status: 204 })
    );
    const result = await deleteCommentThread("room 1", "t1", {
      fetchImpl,
      location,
      authToken: "pass",
      commentKey: KEY,
    });
    expect(result).toBeUndefined();
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/comments/t1"
    );
    expect(requests[0].init.method).toBe("DELETE");
    expect(headersOf(requests[0].init)).toEqual({
      Authorization: "Bearer pass",
      "X-Comment-Key": KEY,
    });
  });
});

describe("comment API errors", () => {
  test("maps JSON error bodies with codes and Retry-After", async () => {
    const { fetchImpl } = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "COMMENT_LIMIT",
            message: "Too many threads",
          }),
          { status: 409, headers: { "Retry-After": "12" } }
        )
    );
    const error = await catchCommentsError(
      createCommentThread("room", {
        anchor: { x: 0, y: 0, elementId: null },
        body: "Hi",
        authorName: "Alice",
      }, { fetchImpl, location, commentKey: KEY })
    );
    expect(error.name).toBe("CommentsApiError");
    expect(error.code).toBe("COMMENT_LIMIT");
    expect(error.status).toBe(409);
    expect(error.message).toBe("Too many threads");
    expect(error.retryAfterMs).toBe(12_000);

    const limited = makeFetch(
      () =>
        new Response(JSON.stringify({ code: "RATE_LIMITED", retryAfterMs: 2500 }), {
          status: 429,
        })
    );
    const rateError = await catchCommentsError(
      deleteCommentThread("room", "t1", {
        fetchImpl: limited.fetchImpl,
        location,
        commentKey: KEY,
      })
    );
    expect(rateError.code).toBe("RATE_LIMITED");
    expect(rateError.retryAfterMs).toBe(2500);
    expect(rateError.status).toBe(429);
  });

  test("falls back to HTTP status codes for non-JSON or code-less errors", async () => {
    const plain = makeFetch(() => new Response("nope", { status: 403 }));
    const error = await catchCommentsError(
      fetchComments("room", { fetchImpl: plain.fetchImpl, location })
    );
    expect(error.code).toBe("HTTP_403");
    expect(error.status).toBe(403);

    const bodyless = makeFetch(
      () => new Response(JSON.stringify({ message: "Nope" }), { status: 404 })
    );
    const notFound = await catchCommentsError(
      fetchComments("room", { fetchImpl: bodyless.fetchImpl, location })
    );
    expect(notFound.code).toBe("HTTP_404");
    expect(notFound.message).toBe("Nope");
  });

  test("maps network failures and invalid response bodies", async () => {
    const failing = makeFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const networkError = await catchCommentsError(
      fetchComments("room", { fetchImpl: failing.fetchImpl, location })
    );
    expect(networkError.code).toBe("NETWORK_ERROR");
    expect(networkError.network).toBe(true);

    const badJson = makeFetch(() => new Response("not json", { status: 200 }));
    const invalidJson = await catchCommentsError(
      fetchComments("room", { fetchImpl: badJson.fetchImpl, location })
    );
    expect(invalidJson.code).toBe("INVALID_RESPONSE");
    expect(invalidJson.status).toBe(200);

    const wrongShape = makeFetch(() =>
      jsonResponse({ threads: [{ id: "missing-fields" }] })
    );
    const invalidShape = await catchCommentsError(
      fetchComments("room", { fetchImpl: wrongShape.fetchImpl, location })
    );
    expect(invalidShape.code).toBe("INVALID_RESPONSE");
  });
});
