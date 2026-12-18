import { describe, expect, test } from "bun:test";
import {
  createRoomLink,
  deleteRoomLink,
  fetchRoomLinks,
  updateRoomAccess,
} from "../../src/react-app/links-api";
import type { RoomLinksState } from "../../src/types/event.schema";

const location = { protocol: "https:", host: "app.example.com" };
const TOKEN = "T".repeat(43);

const STATE: RoomLinksState = {
  viewAccess: "public",
  links: {
    view: { active: false, createdAt: null },
    edit: { active: false, createdAt: null },
  },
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
    const url = typeof input === "string" ? input : input.toString();
    const requestInit = init ?? {};
    requests.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
};

describe("room links HTTP client", () => {
  test("GET links uses encoded room URL and validates the state shape", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify(STATE), { status: 200 })
    );
    const result = await fetchRoomLinks("room/a?b", { fetchImpl, location });
    expect(result).toEqual({ ok: true, state: STATE });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%2Fa%3Fb/links"
    );
    expect(requests[0].init.method).toBe("GET");
    expect(requests[0].init.headers).toBeUndefined();

    const bad = makeFetch(
      () =>
        new Response(JSON.stringify({ viewAccess: "public", links: {} }), {
          status: 200,
        })
    );
    expect(
      await fetchRoomLinks("room-1", {
        fetchImpl: bad.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      status: 200,
      code: "INVALID_RESPONSE",
      message: "Invalid room links response",
    });
  });

  test("POST link sends optional bearer and parses token + state", async () => {
    const state: RoomLinksState = {
      viewAccess: "link",
      links: {
        view: { active: true, createdAt: 123 },
        edit: { active: false, createdAt: null },
      },
    };
    const { fetchImpl, requests } = makeFetch((url) => {
      const kind = url.endsWith("/view") ? "view" : "edit";
      return new Response(
        JSON.stringify({ kind, token: TOKEN, state }),
        { status: 200 }
      );
    });
    const created = await createRoomLink("room 1", "view", "edit-token", {
      fetchImpl,
      location,
      apiUrl: "api.example.com",
    });
    expect(created).toEqual({
      ok: true,
      kind: "view",
      token: TOKEN,
      state,
    });
    expect(requests[0].url).toBe(
      "https://api.example.com/api/rooms/room%201/links/view"
    );
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer edit-token",
    });

    const anonymous = await createRoomLink("room-1", "edit", null, {
      fetchImpl,
      location,
    });
    expect(anonymous.ok).toBe(true);
    expect(requests[1].init.headers).toEqual({});
  });

  test("POST link rejects malformed token, kind mismatch, or bad state", async () => {
    const state: RoomLinksState = {
      ...STATE,
      links: {
        ...STATE.links,
        view: { active: true, createdAt: 1 },
      },
    };
    for (const body of [
      { kind: "view", token: "short", state },
      { kind: "edit", token: TOKEN, state },
      { kind: "view", token: TOKEN, state: { nope: true } },
      null,
    ]) {
      const { fetchImpl } = makeFetch(
        () => new Response(JSON.stringify(body), { status: 200 })
      );
      const result = await createRoomLink("room-1", "view", null, {
        fetchImpl,
        location,
      });
      expect(result).toMatchObject({
        ok: false,
        code: "INVALID_RESPONSE",
        message: "Invalid create link response",
      });
    }
  });

  test("DELETE link sends bearer and parses state", async () => {
    const state: RoomLinksState = {
      ...STATE,
      links: { ...STATE.links, view: { active: false, createdAt: null } },
    };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify(state), { status: 200 })
    );
    const result = await deleteRoomLink("room-1", "view", "edit-token", {
      fetchImpl,
      location,
    });
    expect(result).toEqual({ ok: true, state });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room-1/links/view"
    );
    expect(requests[0].init.method).toBe("DELETE");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer edit-token",
    });
  });

  test("PUT access sends JSON viewAccess with bearer", async () => {
    const state: RoomLinksState = { ...STATE, viewAccess: "link" };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify(state), { status: 200 })
    );
    const result = await updateRoomAccess("room-1", "link", "passphrase-1", {
      fetchImpl,
      location,
    });
    expect(result).toEqual({ ok: true, state });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room-1/access"
    );
    expect(requests[0].init.method).toBe("PUT");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer passphrase-1",
      "Content-Type": "application/json",
    });
    expect(requests[0].init.body).toBe(JSON.stringify({ viewAccess: "link" }));
  });

  test("maps JSON errors, Retry-After, network failures, and aborts", async () => {
    const rateLimited = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "RATE_LIMITED", message: "Too many" }),
          { status: 429, headers: { "Retry-After": "12" } }
        )
    );
    expect(
      await updateRoomAccess("r", "public", "token", {
        fetchImpl: rateLimited.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      message: "Too many",
      retryAfterMs: 12000,
    });

    const unauthorized = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid" }),
          { status: 401 }
        )
    );
    expect(
      await createRoomLink("r", "edit", "bad", {
        fetchImpl: unauthorized.fetchImpl,
        location,
      })
    ).toMatchObject({ ok: false, status: 401, code: "INVALID_TOKEN" });

    const network = makeFetch(() => {
      throw new TypeError("failed to fetch");
    });
    expect(
      await deleteRoomLink("r", "view", "token", {
        fetchImpl: network.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
      message: "Couldn't reach the room",
      network: true,
    });

    const abort = makeFetch(() => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    });
    expect(
      await fetchRoomLinks("r", {
        fetchImpl: abort.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      code: "ABORTED",
      message: "Request was cancelled",
      network: true,
      aborted: true,
    });
  });
});
