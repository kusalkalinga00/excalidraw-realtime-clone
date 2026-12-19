import { describe, expect, test } from "bun:test";
import {
  HistoryApiError,
  MAX_SNAPSHOT_NAME_LENGTH,
  createSnapshot,
  deleteSnapshot,
  fetchSnapshot,
  fetchSnapshots,
  parseServerFrame,
  parseSnapshotsMessage,
  renameSnapshot,
  restoreSnapshot,
  SnapshotSummarySchema,
  SnapshotsMessageSchema,
  type SnapshotDetailResponse,
  type SnapshotSummary,
} from "../../src/react-app/history-api";

const location = { protocol: "https:", host: "app.example.com" };

const SUMMARY: SnapshotSummary = {
  id: "snap-1",
  createdAt: 1_700_000_000_000,
  kind: "manual",
  name: "Before redesign",
  createdBy: "Alice",
  revision: 12,
  elementCount: 7,
  bytes: 2048,
};

const AUTO_SUMMARY: SnapshotSummary = {
  id: "snap-2",
  createdAt: 1_699_999_000_000,
  kind: "auto",
  name: null,
  createdBy: null,
  revision: 9,
  elementCount: 3,
  bytes: 512,
};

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

const catchHistoryError = async (
  promise: Promise<unknown>
): Promise<HistoryApiError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HistoryApiError);
    return error as HistoryApiError;
  }
  throw new Error("Expected HistoryApiError");
};

describe("version history schemas", () => {
  test("exposes the shared name limit and validates snapshot summaries", () => {
    expect(MAX_SNAPSHOT_NAME_LENGTH).toBe(80);
    expect(SnapshotSummarySchema.parse(SUMMARY)).toEqual(SUMMARY);
    expect(SnapshotSummarySchema.parse(AUTO_SUMMARY)).toEqual(AUTO_SUMMARY);
    for (const bad of [
      { ...SUMMARY, kind: "weird" },
      { ...SUMMARY, revision: -1 },
      { ...SUMMARY, elementCount: 1.5 },
      { ...SUMMARY, name: 123 },
      { ...SUMMARY, id: "" },
      { ...SUMMARY, createdAt: Number.NaN },
    ]) {
      expect(SnapshotSummarySchema.safeParse(bad).success).toBe(false);
    }
  });

  test("parses snapshots WS messages and rejects malformed frames", () => {
    for (const reason of ["created", "renamed", "deleted", "restored"]) {
      const frame = {
        type: "snapshots",
        reason,
        snapshotId: "snap-1",
        by: null,
      };
      expect(SnapshotsMessageSchema.parse(frame)).toEqual(frame);
      expect(parseSnapshotsMessage(frame)).toEqual(frame);
    }
    expect(
      parseSnapshotsMessage({
        type: "snapshots",
        reason: "restored",
        snapshotId: "snap-1",
        by: "Alice",
      })
    ).toEqual({
      type: "snapshots",
      reason: "restored",
      snapshotId: "snap-1",
      by: "Alice",
    });
    for (const bad of [
      null,
      {},
      { type: "other", reason: "created", snapshotId: "s", by: null },
      { type: "snapshots", reason: "nope", snapshotId: "s", by: null },
      { type: "snapshots", reason: "created", snapshotId: "", by: null },
      { type: "snapshots", reason: "created", snapshotId: "s", by: 5 },
      { type: "snapshots", reason: "created", snapshotId: "s" },
    ]) {
      expect(parseSnapshotsMessage(bad)).toBeNull();
    }
  });

  test("parseServerFrame routes snapshots frames locally and keeps ignoring unknown or invalid frames", () => {
    const frame = {
      type: "snapshots",
      reason: "restored",
      snapshotId: "snap-1",
      by: "Alice",
    };
    expect(parseServerFrame(frame)).toEqual(frame);
    // Malformed snapshots frames must not fall through to other schemas.
    expect(
      parseServerFrame({ type: "snapshots", reason: "bad" })
    ).toBeNull();
    // Existing server frames still parse through ServerMessageSchema.
    const pointer = {
      type: "pointer",
      data: { userId: "u1", x: 1, y: 2, tool: "pointer", button: "up" },
    };
    expect(parseServerFrame(pointer)).toEqual(pointer);
    expect(parseServerFrame({ type: "pointer", data: {} })).toBeNull();
    expect(parseServerFrame({ type: "future-message", data: 1 })).toBeNull();
    expect(parseServerFrame(null)).toBeNull();
    expect(parseServerFrame("setup")).toBeNull();
  });
});

describe("fetchSnapshots", () => {
  test("GETs the encoded snapshot list URL and returns newest-first summaries", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(
          JSON.stringify({ snapshots: [SUMMARY, AUTO_SUMMARY] }),
          { status: 200 }
        )
    );
    const result = await fetchSnapshots("room/a?b", { fetchImpl, location });
    expect(result).toEqual([SUMMARY, AUTO_SUMMARY]);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%2Fa%3Fb/snapshots"
    );
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.headers).toBeUndefined();

    const tokenRequests = makeFetch(
      () => new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
    );
    await fetchSnapshots("room 1", {
      fetchImpl: tokenRequests.fetchImpl,
      location,
      authToken: "view-token",
      apiUrl: "api.example.com",
    });
    expect(tokenRequests.requests[0].url).toBe(
      "https://api.example.com/api/rooms/room%201/snapshots"
    );
    expect(tokenRequests.requests[0].init.headers).toEqual({
      Authorization: "Bearer view-token",
    });
  });

  test("rejects malformed list responses", async () => {
    for (const body of [
      { snapshots: "nope" },
      { snapshots: [{ ...SUMMARY, kind: "bad" }] },
      {},
      null,
    ]) {
      const { fetchImpl } = makeFetch(
        () => new Response(JSON.stringify(body), { status: 200 })
      );
      const error = await catchHistoryError(
        fetchSnapshots("room-1", { fetchImpl, location })
      );
      expect(error.code).toBe("INVALID_RESPONSE");
      expect(error.status).toBe(200);
    }
    const badJson = makeFetch(
      () => new Response("not json", { status: 200 })
    );
    const error = await catchHistoryError(
      fetchSnapshots("room-1", {
        fetchImpl: badJson.fetchImpl,
        location,
      })
    );
    expect(error.code).toBe("INVALID_RESPONSE");
  });
});

describe("createSnapshot", () => {
  test("POSTs optional name and createdBy with optional bearer", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(JSON.stringify({ snapshot: SUMMARY }), { status: 201 })
    );
    const created = await createSnapshot(
      "room 1",
      { name: "Before redesign", createdBy: "Alice" },
      { fetchImpl, location, authToken: "edit-token", apiUrl: "api.example.com" }
    );
    expect(created).toEqual(SUMMARY);
    expect(requests[0].url).toBe(
      "https://api.example.com/api/rooms/room%201/snapshots"
    );
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer edit-token",
    });
    expect(requests[0].init.body).toBe(
      JSON.stringify({ name: "Before redesign", createdBy: "Alice" })
    );

    const anonymous = makeFetch(
      () =>
        new Response(JSON.stringify({ snapshot: AUTO_SUMMARY }), {
          status: 201,
        })
    );
    const saved = await createSnapshot("room-1", { createdBy: null }, {
      fetchImpl: anonymous.fetchImpl,
      location,
    });
    expect(saved).toEqual(AUTO_SUMMARY);
    expect(anonymous.requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(anonymous.requests[0].init.body).toBe(
      JSON.stringify({ createdBy: null })
    );
  });

  test("maps SNAPSHOT_LIMIT conflicts and invalid responses", async () => {
    const limit = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "SNAPSHOT_LIMIT",
            message: "Too many saved versions",
          }),
          { status: 409 }
        )
    );
    const conflict = await catchHistoryError(
      createSnapshot("room-1", { name: "v51" }, { fetchImpl: limit.fetchImpl, location })
    );
    expect(conflict.code).toBe("SNAPSHOT_LIMIT");
    expect(conflict.status).toBe(409);
    expect(conflict.message).toBe("Too many saved versions");

    for (const body of [{ snapshot: null }, {}, { snapshot: { id: "x" } }]) {
      const { fetchImpl } = makeFetch(
        () => new Response(JSON.stringify(body), { status: 201 })
      );
      const error = await catchHistoryError(
        createSnapshot("room-1", {}, { fetchImpl, location })
      );
      expect(error.code).toBe("INVALID_RESPONSE");
      expect(error.status).toBe(201);
    }
  });
});

describe("fetchSnapshot", () => {
  const scene = {
    elements: [
      {
        id: "el-1",
        type: "rectangle",
        version: 2,
        versionNonce: 3,
        isDeleted: false,
        x: 10,
        y: 20,
      },
    ],
    files: {
      "file-1": {
        id: "file-1",
        mimeType: "image/png",
        dataURL: "data:image/png;base64,AAAA",
        created: 100,
      },
    },
    fileRefs: {
      "file-2": {
        id: "file-2",
        mimeType: "image/jpeg",
        created: 101,
        size: 2048,
        storage: "r2",
      },
    },
  };

  test("GETs snapshot detail with scene and optional bearer", async () => {
    const detail: SnapshotDetailResponse = { snapshot: SUMMARY, scene };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify(detail), { status: 200 })
    );
    const result = await fetchSnapshot("room 1", "snap/2", {
      fetchImpl,
      location,
      authToken: "view-token",
    });
    expect(result).toEqual(detail);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%201/snapshots/snap%2F2"
    );
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer view-token",
    });
  });

  test("defaults omitted files/fileRefs to empty maps and rejects bad scenes", async () => {
    const { fetchImpl } = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            snapshot: SUMMARY,
            scene: { elements: scene.elements },
          }),
          { status: 200 }
        )
    );
    const result = await fetchSnapshot("room-1", "snap-1", {
      fetchImpl,
      location,
    });
    expect(result.scene.files).toEqual({});
    expect(result.scene.fileRefs).toEqual({});

    for (const body of [
      { snapshot: SUMMARY },
      { snapshot: SUMMARY, scene: { elements: "nope" } },
      {
        snapshot: SUMMARY,
        scene: { elements: [], files: { bad: { id: "bad" } } },
      },
    ]) {
      const bad = makeFetch(
        () => new Response(JSON.stringify(body), { status: 200 })
      );
      const error = await catchHistoryError(
        fetchSnapshot("room-1", "snap-1", {
          fetchImpl: bad.fetchImpl,
          location,
        })
      );
      expect(error.code).toBe("INVALID_RESPONSE");
    }
  });

  test("maps SNAPSHOT_NOT_FOUND and INVALID_SNAPSHOT_ID errors", async () => {
    for (const [status, code] of [
      [404, "SNAPSHOT_NOT_FOUND"],
      [400, "INVALID_SNAPSHOT_ID"],
    ] as const) {
      const { fetchImpl } = makeFetch(
        () =>
          new Response(JSON.stringify({ code, message: "Nope" }), { status })
      );
      const error = await catchHistoryError(
        fetchSnapshot("room-1", "snap-1", { fetchImpl, location })
      );
      expect(error.code).toBe(code);
      expect(error.status).toBe(status);
      expect(error.message).toBe("Nope");
    }
  });
});

describe("renameSnapshot", () => {
  test("PATCHes name (string or null) with bearer", async () => {
    const renamed = { ...SUMMARY, name: "Pinned" };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ snapshot: renamed }), { status: 200 })
    );
    const result = await renameSnapshot("room-1", "snap-1", "Pinned", {
      fetchImpl,
      location,
      authToken: "edit-token",
    });
    expect(result).toEqual(renamed);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room-1/snapshots/snap-1"
    );
    expect(requests[0].init.method).toBe("PATCH");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer edit-token",
    });
    expect(requests[0].init.body).toBe(JSON.stringify({ name: "Pinned" }));

    const cleared = makeFetch(
      () =>
        new Response(JSON.stringify({ snapshot: { ...renamed, name: null } }), {
          status: 200,
        })
    );
    await renameSnapshot("room-1", "snap-1", null, {
      fetchImpl: cleared.fetchImpl,
      location,
    });
    expect(cleared.requests[0].init.body).toBe(JSON.stringify({ name: null }));
    expect(cleared.requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
  });
});

describe("deleteSnapshot", () => {
  test("DELETEs with optional bearer and accepts 204", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(null, { status: 204 })
    );
    await deleteSnapshot("room-1", "snap 2", {
      fetchImpl,
      location,
      authToken: "edit-token",
    });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room-1/snapshots/snap%202"
    );
    expect(requests[0].init.method).toBe("DELETE");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer edit-token",
    });

    const anonymous = makeFetch(() => new Response(null, { status: 204 }));
    await deleteSnapshot("room-1", "snap-1", {
      fetchImpl: anonymous.fetchImpl,
      location,
    });
    expect(anonymous.requests[0].init.headers).toBeUndefined();

    const failure = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "SNAPSHOT_NOT_FOUND", message: "Gone" }),
          { status: 404 }
        )
    );
    const error = await catchHistoryError(
      deleteSnapshot("room-1", "snap-1", {
        fetchImpl: failure.fetchImpl,
        location,
      })
    );
    expect(error.code).toBe("SNAPSHOT_NOT_FOUND");
  });
});

describe("restoreSnapshot", () => {
  test("POSTs by and parses preRestore + revision", async () => {
    const preRestore = { ...AUTO_SUMMARY, kind: "pre-restore" as const };
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(
          JSON.stringify({ preRestore, revision: 13 }),
          { status: 200 }
        )
    );
    const result = await restoreSnapshot("room-1", "snap-1", { by: "Alice" }, {
      fetchImpl,
      location,
      authToken: "edit-token",
    });
    expect(result).toEqual({ preRestore, revision: 13 });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room-1/snapshots/snap-1/restore"
    );
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer edit-token",
    });
    expect(requests[0].init.body).toBe(JSON.stringify({ by: "Alice" }));
  });

  test("maps SCENE_TOO_LARGE and malformed restore responses", async () => {
    const tooLarge = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "SCENE_TOO_LARGE",
            message: "Scene too large",
          }),
          { status: 413 }
        )
    );
    const error = await catchHistoryError(
      restoreSnapshot("room-1", "snap-1", { by: null }, {
        fetchImpl: tooLarge.fetchImpl,
        location,
      })
    );
    expect(error.code).toBe("SCENE_TOO_LARGE");
    expect(error.status).toBe(413);

    const bad = makeFetch(
      () =>
        new Response(JSON.stringify({ preRestore: null, revision: -1 }), {
          status: 200,
        })
    );
    const invalid = await catchHistoryError(
      restoreSnapshot("room-1", "snap-1", {}, { fetchImpl: bad.fetchImpl, location })
    );
    expect(invalid.code).toBe("INVALID_RESPONSE");
  });
});

describe("HistoryApiError mapping", () => {
  test("maps JSON errors, Retry-After, status fallbacks, network failures, and aborts", async () => {
    const rateLimited = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "RATE_LIMITED", message: "Too many" }),
          { status: 429, headers: { "Retry-After": "12" } }
        )
    );
    const limitedError = await catchHistoryError(
      createSnapshot("room-1", {}, {
        fetchImpl: rateLimited.fetchImpl,
        location,
      })
    );
    expect(limitedError).toBeInstanceOf(Error);
    expect(limitedError.name).toBe("HistoryApiError");
    expect(limitedError.status).toBe(429);
    expect(limitedError.code).toBe("RATE_LIMITED");
    expect(limitedError.message).toBe("Too many");
    expect(limitedError.retryAfterMs).toBe(12000);

    const bodyRetry = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "RATE_LIMITED",
            message: "Slow down",
            retryAfterSeconds: 7,
          }),
          { status: 429 }
        )
    );
    const bodyError = await catchHistoryError(
      renameSnapshot("room-1", "snap-1", "x", {
        fetchImpl: bodyRetry.fetchImpl,
        location,
      })
    );
    expect(bodyError.retryAfterMs).toBe(7000);

    const fallback429 = makeFetch(
      () => new Response("busy", { status: 429, statusText: "Too Many Requests" })
    );
    const fallbackError = await catchHistoryError(
      deleteSnapshot("room-1", "snap-1", {
        fetchImpl: fallback429.fetchImpl,
        location,
      })
    );
    expect(fallbackError.code).toBe("RATE_LIMITED");
    expect(fallbackError.message).toBe("Too Many Requests");
    expect(fallbackError.retryAfterMs).toBeUndefined();

    const fallback503 = makeFetch(
      () =>
        new Response("upstream failed", {
          status: 503,
          statusText: "Service Unavailable",
        })
    );
    const unavailable = await catchHistoryError(
      fetchSnapshots("room-1", {
        fetchImpl: fallback503.fetchImpl,
        location,
      })
    );
    expect(unavailable.code).toBe("HTTP_503");
    expect(unavailable.status).toBe(503);
    expect(unavailable.message).toBe("Service Unavailable");

    const network = makeFetch(() => {
      throw new TypeError("failed to fetch");
    });
    const networkError = await catchHistoryError(
      fetchSnapshots("room-1", { fetchImpl: network.fetchImpl, location })
    );
    expect(networkError.code).toBe("NETWORK_ERROR");
    expect(networkError.message).toBe("Couldn't reach the room");
    expect(networkError.network).toBe(true);
    expect(networkError.status).toBeUndefined();

    const abort = makeFetch(() => {
      const abortError = new Error("aborted");
      abortError.name = "AbortError";
      throw abortError;
    });
    const aborted = await catchHistoryError(
      deleteSnapshot("room-1", "snap-1", {
        fetchImpl: abort.fetchImpl,
        location,
      })
    );
    expect(aborted.code).toBe("ABORTED");
    expect(aborted.message).toBe("Request was cancelled");
    expect(aborted.network).toBe(true);
    expect(aborted.aborted).toBe(true);
  });

  test("passes abort signals through", async () => {
    const controller = new AbortController();
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
    );
    await fetchSnapshots("room-1", {
      fetchImpl,
      location,
      signal: controller.signal,
    });
    expect(requests[0].init.signal).toBe(controller.signal);
  });
});
