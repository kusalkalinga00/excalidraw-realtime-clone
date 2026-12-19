import { afterEach, describe, expect, test } from "bun:test";
import {
  fetchRoomMeta,
  RoomMetaApiError,
  updateRoomMeta,
  validateRoomNameInput,
} from "../../src/react-app/room-meta-api";
import { MAX_ROOM_NAME_LENGTH } from "../../src/types/event.schema";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

interface CapturedRequest {
  url: string;
  init: RequestInit;
}

const mockFetch = (
  handler: (url: string, init: RequestInit) => Response | Promise<Response>
): CapturedRequest[] => {
  const requests: CapturedRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const requestInit = init ?? {};
    requests.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as typeof fetch;
  return requests;
};

const catchMetaError = async (promise: Promise<unknown>): Promise<RoomMetaApiError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(RoomMetaApiError);
    return error as RoomMetaApiError;
  }
  throw new Error("Expected RoomMetaApiError");
};

describe("fetchRoomMeta", () => {
  test("GETs the encoded room meta URL and parses null or set metadata", async () => {
    const requests = mockFetch(
      () =>
        new Response(JSON.stringify({ name: "Team Board", updatedAt: 1234 }), {
          status: 200,
        })
    );
    const controller = new AbortController();
    const meta = await fetchRoomMeta("room/a?b", controller.signal);
    expect(meta).toEqual({ name: "Team Board", updatedAt: 1234 });
    expect(new URL(requests[0].url).pathname).toBe(
      "/api/rooms/room%2Fa%3Fb/meta"
    );
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.signal).toBe(controller.signal);

    mockFetch(
      () =>
        new Response(JSON.stringify({ name: null, updatedAt: null }), {
          status: 200,
        })
    );
    expect(await fetchRoomMeta("room-1")).toEqual({
      name: null,
      updatedAt: null,
    });
  });

  test("throws INVALID_RESPONSE for malformed or wrong-shaped success bodies", async () => {
    for (const response of [
      new Response("not json", { status: 200 }),
      new Response(JSON.stringify({ name: 123, updatedAt: 1 }), {
        status: 200,
      }),
      new Response(JSON.stringify({ name: "ok" }), { status: 200 }),
    ]) {
      mockFetch(() => response);
      const error = await catchMetaError(fetchRoomMeta("room-1"));
      expect(error.code).toBe("INVALID_RESPONSE");
      expect(error.status).toBe(200);
    }
  });
});

describe("updateRoomMeta", () => {
  test("PUTs JSON name with optional bearer token", async () => {
    const requests = mockFetch(
      () => new Response(JSON.stringify({ name: "Board", updatedAt: 55 }))
    );
    const result = await updateRoomMeta("room 1", "Board", "secret phrase", undefined);
    expect(result).toEqual({ name: "Board", updatedAt: 55 });
    expect(new URL(requests[0].url).pathname).toBe(
      "/api/rooms/room%201/meta"
    );
    expect(requests[0].init.method).toBe("PUT");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer secret phrase",
    });
    expect(requests[0].init.body).toBe(JSON.stringify({ name: "Board" }));

    const clearedRequests = mockFetch(
      () =>
        new Response(JSON.stringify({ name: null, updatedAt: 77 }), {
          status: 200,
        })
    );
    const cleared = await updateRoomMeta("room 1", null, null);
    expect(cleared).toEqual({ name: null, updatedAt: 77 });
    expect(clearedRequests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(clearedRequests[0].init.body).toBe(JSON.stringify({ name: null }));
  });

  test("passes abort signals through", async () => {
    const requests = mockFetch(
      () => new Response(JSON.stringify({ name: null, updatedAt: null }))
    );
    const controller = new AbortController();
    await updateRoomMeta("room-1", "Board", null, controller.signal);
    expect(requests[0].init.signal).toBe(controller.signal);
  });

  test("GET meta sends an optional bearer credential", async () => {
    const requests = mockFetch(
      () => new Response(JSON.stringify({ name: "Room", updatedAt: 3 }))
    );
    await fetchRoomMeta("room-1", undefined, "link-token");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer link-token",
    });
    await fetchRoomMeta("room-1", undefined, null);
    expect(requests[1].init.headers).toBeUndefined();
  });
});

describe("RoomMetaApiError mapping", () => {
  test("maps JSON error responses with status and code", async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "INVALID_ROOM_NAME",
            message: "Room name must not contain control characters",
          }),
          { status: 400 }
        )
    );
    const error = await catchMetaError(
      updateRoomMeta("room-1", "bad\nname", null)
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("RoomMetaApiError");
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_ROOM_NAME");
    expect(error.message).toBe("Room name must not contain control characters");
    expect(error.retryAfterSeconds).toBeUndefined();
  });

  test("maps Retry-After headers and body retryAfterSeconds on 429", async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "RATE_LIMITED",
            message: "Too many room name updates",
            retryAfterSeconds: 9,
          }),
          {
            status: 429,
            headers: { "Retry-After": "12" },
          }
        )
    );
    const withHeader = await catchMetaError(
      updateRoomMeta("room-1", "Board", null)
    );
    expect(withHeader.status).toBe(429);
    expect(withHeader.code).toBe("RATE_LIMITED");
    expect(withHeader.retryAfterSeconds).toBe(12);

    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "RATE_LIMITED",
            message: "Too many attempts",
            retryAfterSeconds: 7,
          }),
          { status: 429 }
        )
    );
    const withBody = await catchMetaError(fetchRoomMeta("room-1"));
    expect(withBody.retryAfterSeconds).toBe(7);
  });

  test("falls back to HTTP_<status> for non-JSON error bodies", async () => {
    mockFetch(
      () =>
        new Response("upstream failed", {
          status: 503,
          statusText: "Service Unavailable",
        })
    );
    const error = await catchMetaError(fetchRoomMeta("room-1"));
    expect(error.status).toBe(503);
    expect(error.code).toBe("HTTP_503");
    expect(error.message).toBe("Service Unavailable");
  });

  test("maps network failures and aborts", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("failed to fetch");
    }) as typeof fetch;
    const network = await catchMetaError(fetchRoomMeta("room-1"));
    expect(network.code).toBe("NETWORK_ERROR");
    expect(network.message).toBe("Couldn't reach the room");
    expect(network.status).toBeUndefined();

    globalThis.fetch = (async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }) as typeof fetch;
    const aborted = await catchMetaError(updateRoomMeta("room-1", "Board", null));
    expect(aborted.code).toBe("ABORTED");
    expect(aborted.message).toBe("Request was cancelled");
  });
});

describe("validateRoomNameInput", () => {
  test("trims valid input and clears empty input to null", () => {
    expect(validateRoomNameInput("  Team Board  ")).toEqual({
      ok: true,
      name: "Team Board",
    });
    expect(validateRoomNameInput("")).toEqual({ ok: true, name: null });
    expect(validateRoomNameInput("   ")).toEqual({ ok: true, name: null });
    expect(validateRoomNameInput("🎨")).toEqual({ ok: true, name: "🎨" });
  });

  test("rejects control characters with a user-friendly error", () => {
    for (const input of ["one\ntwo", "tab\there", "nul\u0000here", "del\u007fhere"]) {
      const result = validateRoomNameInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("Room name can't include control characters.");
      }
    }
  });

  test("counts code points and enforces the max length", () => {
    expect(validateRoomNameInput("a".repeat(MAX_ROOM_NAME_LENGTH))).toEqual({
      ok: true,
      name: "a".repeat(MAX_ROOM_NAME_LENGTH),
    });
    expect(validateRoomNameInput("a".repeat(MAX_ROOM_NAME_LENGTH + 1))).toEqual({
      ok: false,
      error: `Room name must be ${MAX_ROOM_NAME_LENGTH} characters or fewer.`,
    });
    const emoji = "🎨".repeat(MAX_ROOM_NAME_LENGTH);
    expect(validateRoomNameInput(emoji)).toEqual({ ok: true, name: emoji });
    expect(
      validateRoomNameInput("🎨".repeat(MAX_ROOM_NAME_LENGTH + 1))
    ).toEqual({
      ok: false,
      error: `Room name must be ${MAX_ROOM_NAME_LENGTH} characters or fewer.`,
    });
  });
});
