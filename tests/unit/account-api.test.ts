import { describe, expect, test } from "bun:test";
import {
  AccountApiError,
  AccountUserSchema,
  DashboardRoomSchema,
  HealthResponseSchema,
  createDashboardRoom,
  deleteDashboardRoom,
  fetchDashboardRooms,
  fetchHealth,
  fetchMe,
  logout,
  pinDashboardRoom,
  requestMagicLink,
  updateMe,
  visitRoom,
  type AccountUser,
  type DashboardRoom,
} from "../../src/react-app/account-api";
import {
  AccountUserSchema as SharedAccountUserSchema,
  DashboardRoomSchema as SharedDashboardRoomSchema,
  HealthResponseSchema as SharedHealthResponseSchema,
} from "../../src/types/account.schema";

const location = { protocol: "https:", host: "app.example.com" };

const USER: AccountUser = {
  id: "user-1",
  email: "ada@example.com",
  displayName: "Ada",
  createdAt: 1_700_000_000_000,
};

const ROOM: DashboardRoom = {
  roomId: "room-abc",
  name: "Sprint planning",
  role: "owner",
  createdAt: 1_700_000_000_000,
  lastOpenedAt: 1_700_000_500_000,
  pinned: true,
};

const MEMBER_ROOM: DashboardRoom = {
  roomId: "room-def",
  name: null,
  role: "member",
  createdAt: null,
  lastOpenedAt: null,
  pinned: false,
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

const rejectWith = (error: unknown): typeof fetch =>
  (async () => {
    throw error;
  }) as unknown as typeof fetch;

const catchAccountError = async (
  promise: Promise<unknown>
): Promise<AccountApiError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AccountApiError);
    return error as AccountApiError;
  }
  throw new Error("Expected AccountApiError");
};

describe("account schemas", () => {
  test("reuses the shared server contract schemas", () => {
    expect(AccountUserSchema).toBe(SharedAccountUserSchema);
    expect(DashboardRoomSchema).toBe(SharedDashboardRoomSchema);
    expect(HealthResponseSchema).toBe(SharedHealthResponseSchema);
  });

  test("validates users, dashboard rooms, and health responses", () => {
    expect(AccountUserSchema.parse(USER)).toEqual(USER);
    expect(
      AccountUserSchema.parse({ ...USER, displayName: null }).displayName
    ).toBeNull();
    expect(DashboardRoomSchema.parse(ROOM)).toEqual(ROOM);
    expect(DashboardRoomSchema.parse(MEMBER_ROOM)).toEqual(MEMBER_ROOM);
    for (const bad of [
      { ...USER, id: "" },
      { ...USER, displayName: "x".repeat(65) },
      { ...USER, createdAt: -1 },
      { ...USER, email: 5 },
    ]) {
      expect(AccountUserSchema.safeParse(bad).success).toBe(false);
    }
    for (const bad of [
      { ...ROOM, role: "admin" },
      { ...ROOM, pinned: "yes" },
      { ...ROOM, roomId: "" },
      { ...ROOM, lastOpenedAt: "never" },
      { ...ROOM, name: 7 },
    ]) {
      expect(DashboardRoomSchema.safeParse(bad).success).toBe(false);
    }
    expect(
      HealthResponseSchema.parse({ status: "ok", accounts: true })
    ).toEqual({
      status: "ok",
      accounts: true,
      google: false,
      magicLink: false,
    });
    expect(
      HealthResponseSchema.parse({ status: "ok", fileStorage: true })
    ).toEqual({
      status: "ok",
      fileStorage: true,
      accounts: false,
      google: false,
      magicLink: false,
    });
    expect(
      HealthResponseSchema.parse({
        status: "ok",
        accounts: true,
        google: true,
        magicLink: true,
      })
    ).toEqual({
      status: "ok",
      accounts: true,
      google: true,
      magicLink: true,
    });
    expect(
      HealthResponseSchema.safeParse({ status: "ok", accounts: "yes" }).success
    ).toBe(false);
  });
});

describe("fetchHealth", () => {
  test("GETs /api/health with same-origin credentials and reads the accounts flag", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(
          JSON.stringify({ status: "ok", fileStorage: true, accounts: true }),
          { status: 200 }
        )
    );
    const health = await fetchHealth({ fetchImpl, location });
    expect(health).toEqual({
      status: "ok",
      fileStorage: true,
      accounts: true,
      google: false,
      magicLink: false,
    });
    expect(requests[0].url).toBe("https://app.example.com/api/health");
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.credentials).toBe("same-origin");
  });

  test("normalizes a missing accounts flag to false and maps invalid bodies", async () => {
    const legacy = makeFetch(
      () => new Response(JSON.stringify({ status: "ok" }), { status: 200 })
    );
    expect(await fetchHealth(legacy)).toEqual({
      status: "ok",
      accounts: false,
      google: false,
      magicLink: false,
    });

    const invalid = makeFetch(
      () => new Response(JSON.stringify({ nope: true }), { status: 200 })
    );
    const error = await catchAccountError(
      fetchHealth({ fetchImpl: invalid.fetchImpl, location })
    );
    expect(error.code).toBe("INVALID_RESPONSE");
    expect(error.status).toBe(200);

    const broken = makeFetch(
      () => new Response("not json", { status: 200 })
    );
    const parseError = await catchAccountError(
      fetchHealth({ fetchImpl: broken.fetchImpl, location })
    );
    expect(parseError.code).toBe("INVALID_RESPONSE");
  });
});

describe("auth endpoints", () => {
  test("POSTs magic-link email + optional next and returns devLink when present", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            ok: true,
            devLink: "/api/auth/verify?token=abc&next=%2Fdashboard",
          }),
          { status: 202 }
        )
    );
    const result = await requestMagicLink("ada@example.com", "/dashboard", {
      fetchImpl,
      location,
    });
    expect(result).toEqual({
      ok: true,
      devLink: "/api/auth/verify?token=abc&next=%2Fdashboard",
    });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/auth/magic-link"
    );
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      email: "ada@example.com",
      next: "/dashboard",
    });

    const withoutNext = makeFetch(
      () => new Response(JSON.stringify({ ok: true }), { status: 202 })
    );
    const plain = await requestMagicLink("ada@example.com", undefined, {
      fetchImpl: withoutNext.fetchImpl,
      location,
    });
    expect(plain).toEqual({ ok: true });
    expect(JSON.parse(String(withoutNext.requests[0].init.body))).toEqual({
      email: "ada@example.com",
    });
  });

  test("maps magic-link errors including rate limits and Retry-After", async () => {
    const rateLimited = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "RATE_LIMITED", message: "Slow down" }),
          { status: 429, headers: { "Retry-After": "120" } }
        )
    );
    const rateError = await catchAccountError(
      requestMagicLink("ada@example.com", undefined, {
        fetchImpl: rateLimited.fetchImpl,
        location,
      })
    );
    expect(rateError.code).toBe("RATE_LIMITED");
    expect(rateError.status).toBe(429);
    expect(rateError.retryAfterMs).toBe(120_000);
    expect(rateError.message).toBe("Slow down");

    const bodySeconds = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "RATE_LIMITED", retryAfterSeconds: 30.2 }),
          { status: 429 }
        )
    );
    const bodyError = await catchAccountError(
      requestMagicLink("ada@example.com", undefined, {
        fetchImpl: bodySeconds.fetchImpl,
        location,
      })
    );
    expect(bodyError.retryAfterMs).toBe(30_200);

    const invalidEmail = makeFetch(
      () =>
        new Response(JSON.stringify({ code: "INVALID_EMAIL" }), {
          status: 400,
          statusText: "Bad Request",
        })
    );
    const emailError = await catchAccountError(
      requestMagicLink("nope", undefined, {
        fetchImpl: invalidEmail.fetchImpl,
        location,
      })
    );
    expect(emailError.code).toBe("INVALID_EMAIL");
    expect(emailError.status).toBe(400);
    expect(emailError.message).toBe("Bad Request");
  });

  test("POSTs logout and accepts 204 without a body", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(null, { status: 204 })
    );
    await logout({ fetchImpl, location });
    expect(requests[0].url).toBe("https://app.example.com/api/auth/logout");
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(requests[0].init.body).toBeUndefined();

    // The server is idempotent (always 204), but any unexpected failure still
    // surfaces as an AccountApiError.
    const failure = makeFetch(
      () =>
        new Response(JSON.stringify({ code: "PERSISTENCE_FAILED" }), {
          status: 500,
        })
    );
    const error = await catchAccountError(
      logout({ fetchImpl: failure.fetchImpl, location })
    );
    expect(error.code).toBe("PERSISTENCE_FAILED");
    expect(error.status).toBe(500);
  });
});

describe("account endpoints", () => {
  test("GETs /api/me and surfaces 401 UNAUTHENTICATED", async () => {
    const ok = makeFetch(
      () => new Response(JSON.stringify({ user: USER }), { status: 200 })
    );
    expect(await fetchMe({ fetchImpl: ok.fetchImpl, location })).toEqual(USER);
    expect(ok.requests[0].url).toBe("https://app.example.com/api/me");
    expect(ok.requests[0].init.credentials).toBe("same-origin");

    const signedOut = makeFetch(
      () =>
        new Response(JSON.stringify({ code: "UNAUTHENTICATED" }), {
          status: 401,
        })
    );
    const error = await catchAccountError(
      fetchMe({ fetchImpl: signedOut.fetchImpl, location })
    );
    expect(error.code).toBe("UNAUTHENTICATED");
    expect(error.status).toBe(401);
  });

  test("PATCHes /api/me with the display name", async () => {
    const updated = { ...USER, displayName: null };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ user: updated }), { status: 200 })
    );
    const user = await updateMe(
      { displayName: null },
      { fetchImpl, location }
    );
    expect(user).toEqual(updated);
    expect(requests[0].url).toBe("https://app.example.com/api/me");
    expect(requests[0].init.method).toBe("PATCH");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      displayName: null,
    });
  });
});

describe("dashboard endpoints", () => {
  test("lists dashboard rooms", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(JSON.stringify({ rooms: [ROOM, MEMBER_ROOM] }), {
          status: 200,
        })
    );
    expect(
      await fetchDashboardRooms({ fetchImpl, location })
    ).toEqual([ROOM, MEMBER_ROOM]);
    expect(requests[0].url).toBe("https://app.example.com/api/me/rooms");
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.credentials).toBe("same-origin");
  });

  test("creates a room with an optional name or claims an existing room id", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ room: ROOM }), { status: 201 })
    );
    expect(
      await createDashboardRoom({ name: "Sprint planning" }, { fetchImpl, location })
    ).toEqual(ROOM);
    expect(requests[0].url).toBe("https://app.example.com/api/me/rooms");
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      name: "Sprint planning",
    });

    const claim = makeFetch(
      () => new Response(JSON.stringify({ room: ROOM }), { status: 200 })
    );
    const claimed = await createDashboardRoom(
      { roomId: "room-abc" },
      { fetchImpl: claim.fetchImpl, location }
    );
    expect(claimed).toEqual(ROOM);
    expect(JSON.parse(String(claim.requests[0].init.body))).toEqual({
      roomId: "room-abc",
    });

    const empty = makeFetch(
      () => new Response(JSON.stringify({ room: ROOM }), { status: 201 })
    );
    await createDashboardRoom({}, { fetchImpl: empty.fetchImpl, location });
    expect(JSON.parse(String(empty.requests[0].init.body))).toEqual({});
  });

  test("maps ROOM_ALREADY_OWNED and malformed create responses", async () => {
    const owned = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "ROOM_ALREADY_OWNED", message: "Taken" }),
          { status: 409 }
        )
    );
    const error = await catchAccountError(
      createDashboardRoom(
        { roomId: "room-abc" },
        { fetchImpl: owned.fetchImpl, location }
      )
    );
    expect(error.code).toBe("ROOM_ALREADY_OWNED");
    expect(error.status).toBe(409);

    const bad = makeFetch(
      () => new Response(JSON.stringify({ room: { roomId: "x" } }), { status: 201 })
    );
    const invalid = await catchAccountError(
      createDashboardRoom({}, { fetchImpl: bad.fetchImpl, location })
    );
    expect(invalid.code).toBe("INVALID_RESPONSE");
  });

  test("PUTs room visits and accepts 204", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(null, { status: 204 })
    );
    await visitRoom("room/a?b", { fetchImpl, location });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/me/rooms/room%2Fa%3Fb/visit"
    );
    expect(requests[0].init.method).toBe("PUT");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(requests[0].init.body).toBeUndefined();
  });

  test("PATCHes pin state and returns the updated room", async () => {
    const pinned = { ...ROOM, pinned: false };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ room: pinned }), { status: 200 })
    );
    expect(
      await pinDashboardRoom("room 1", false, { fetchImpl, location })
    ).toEqual(pinned);
    expect(requests[0].url).toBe(
      "https://app.example.com/api/me/rooms/room%201"
    );
    expect(requests[0].init.method).toBe("PATCH");
    expect(requests[0].init.credentials).toBe("same-origin");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({ pinned: false });

    const missing = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "ROOM_NOT_FOUND", message: "Room not found" }),
          { status: 404 }
        )
    );
    const error = await catchAccountError(
      pinDashboardRoom("room-gone", true, {
        fetchImpl: missing.fetchImpl,
        location,
      })
    );
    expect(error.code).toBe("ROOM_NOT_FOUND");
    expect(error.status).toBe(404);
  });

  test("DELETEs dashboard rooms and appends ?release=1 when releasing ownership", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(null, { status: 204 })
    );
    await deleteDashboardRoom("room/a?b", {}, { fetchImpl, location });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/me/rooms/room%2Fa%3Fb"
    );
    expect(requests[0].init.method).toBe("DELETE");
    expect(requests[0].init.credentials).toBe("same-origin");

    await deleteDashboardRoom("room-1", { release: true }, { fetchImpl, location });
    expect(requests[1].url).toBe(
      "https://app.example.com/api/me/rooms/room-1?release=1"
    );

    const notOwner = makeFetch(
      () =>
        new Response(JSON.stringify({ code: "NOT_ROOM_OWNER" }), {
          status: 403,
        })
    );
    const error = await catchAccountError(
      deleteDashboardRoom("room-1", { release: true }, {
        fetchImpl: notOwner.fetchImpl,
        location,
      })
    );
    expect(error.code).toBe("NOT_ROOM_OWNER");
    expect(error.status).toBe(403);
  });
});

describe("transport failures", () => {
  test("maps network errors and aborts to AccountApiError", async () => {
    const network = await catchAccountError(
      fetchMe({ fetchImpl: rejectWith(new TypeError("Failed to fetch")), location })
    );
    expect(network.code).toBe("NETWORK_ERROR");
    expect(network.network).toBe(true);

    const abort = new DOMException("Aborted", "AbortError");
    const aborted = await catchAccountError(
      fetchMe({ fetchImpl: rejectWith(abort), location })
    );
    expect(aborted.code).toBe("ABORTED");
    expect(aborted.aborted).toBe(true);
    expect(aborted.network).toBe(true);
  });

  test("forwards the abort signal and uses VITE_API override", async () => {
    const controller = new AbortController();
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ user: USER }), { status: 200 })
    );
    await fetchMe({
      fetchImpl,
      location,
      apiUrl: "api.example.com",
      signal: controller.signal,
    });
    expect(requests[0].url).toBe("https://api.example.com/api/me");
    expect(requests[0].init.signal).toBe(controller.signal);
  });
});
