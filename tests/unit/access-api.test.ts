import { describe, expect, test } from "bun:test";
import {
  deleteRoomAuth,
  downloadRoomFile,
  fetchRoomAuth,
  putRoomAuth,
  uploadRoomFile,
} from "../../src/react-app/access-api";

const location = { protocol: "https:", host: "app.example.com" };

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

describe("room auth HTTP client", () => {
  test("GET room auth uses the same-origin API URL and parses protected", async () => {
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ protected: true }), { status: 200 })
    );
    const result = await fetchRoomAuth("room/a?b", {
      fetchImpl,
      location,
    });
    expect(result).toEqual({ ok: true, protected: true });
    expect(requests[0].url).toBe(
      "https://app.example.com/api/rooms/room%2Fa%3Fb/auth"
    );
    expect(requests[0].init.method).toBe("GET");
  });

  test("PUT room auth sends bearer only when provided and parses authVersion", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(
          JSON.stringify({ protected: true, authVersion: 4 }),
          { status: 200 }
        )
    );
    const changed = await putRoomAuth("room-1", "new-passphrase", "old-token", {
      fetchImpl,
      location,
      apiUrl: "api.example.com",
    });
    expect(changed).toEqual({ ok: true, protected: true, authVersion: 4 });
    expect(requests[0].url).toBe(
      "https://api.example.com/api/rooms/room-1/auth"
    );
    expect(requests[0].init.method).toBe("PUT");
    expect(requests[0].init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer old-token",
    });
    expect(requests[0].init.body).toBe(
      JSON.stringify({ token: "new-passphrase" })
    );

    const open = await putRoomAuth("room-1", "first-passphrase", null, {
      fetchImpl,
      location,
    });
    expect(open.ok).toBe(true);
    expect(requests[1].init.headers).toEqual({
      "Content-Type": "application/json",
    });
  });

  test("DELETE room auth sends bearer and parses open response", async () => {
    const { fetchImpl, requests } = makeFetch(
      () =>
        new Response(
          JSON.stringify({ protected: false, authVersion: 5 }),
          { status: 200 }
        )
    );
    const result = await deleteRoomAuth("room-1", "current-token", {
      fetchImpl,
      location,
    });
    expect(result).toEqual({ ok: true, protected: false, authVersion: 5 });
    expect(requests[0].init.method).toBe("DELETE");
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer current-token",
    });
  });

  test("maps JSON errors, Retry-After headers, network failures, and aborts", async () => {
    const rateLimited = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "RATE_LIMITED",
            message: "Too many attempts",
          }),
          {
            status: 429,
            headers: { "Retry-After": "12" },
          }
        )
    );
    expect(
      await putRoomAuth("r", "passphrase-1", null, {
        fetchImpl: rateLimited.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      message: "Too many attempts",
      retryAfterMs: 12000,
    });

    const badBody = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "INVALID_PASSPHRASE",
            message: "Passphrase must be at least 8 characters",
          }),
          { status: 400 }
        )
    );
    expect(
      await putRoomAuth("r", "short", null, {
        fetchImpl: badBody.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      status: 400,
      code: "INVALID_PASSPHRASE",
      message: "Passphrase must be at least 8 characters",
    });

    const unauthorized = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid" }),
          { status: 401 }
        )
    );
    const denied = await deleteRoomAuth("r", "bad", {
      fetchImpl: unauthorized.fetchImpl,
      location,
    });
    expect(denied).toMatchObject({
      ok: false,
      status: 401,
      code: "INVALID_TOKEN",
    });

    const network = makeFetch(() => {
      throw new TypeError("failed to fetch");
    });
    expect(
      await fetchRoomAuth("r", {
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
      await fetchRoomAuth("r", {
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

  test("invalid JSON success responses become INVALID_RESPONSE failures", async () => {
    const { fetchImpl } = makeFetch(
      () => new Response(JSON.stringify({ protected: "yes" }), { status: 200 })
    );
    expect(
      await fetchRoomAuth("r", { fetchImpl, location })
    ).toMatchObject({ ok: false, code: "INVALID_RESPONSE" });
  });
});

describe("room file HTTP client", () => {
  test("upload sends raw bytes and metadata headers without manual Content-Length", async () => {
    const fileRef = {
      id: "file-1",
      mimeType: "image/png",
      created: 1234,
      version: 2,
      size: 3,
      storage: "r2",
    };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ fileRef }), { status: 201 })
    );
    const bytes = new Uint8Array([1, 2, 3]);
    const result = await uploadRoomFile(
      "room 1",
      {
        file: { id: "file-1", created: 1234, version: 2 },
        bytes,
        mimeType: "IMAGE/PNG; charset=binary",
        authToken: "secret",
      },
      { fetchImpl, location, apiUrl: "http://localhost:8787" }
    );
    expect(result).toEqual({ ok: true, fileRef });
    expect(requests[0].url).toBe(
      "http://localhost:8787/api/rooms/room%201/files/file-1"
    );
    expect(requests[0].init.method).toBe("PUT");
    const headers = requests[0].init.headers as Record<string, string>;
    expect(headers).toEqual({
      "Content-Type": "image/png",
      "X-File-Created": "1234",
      "X-File-Version": "2",
      Authorization: "Bearer secret",
    });
    expect(headers["Content-Length"]).toBeUndefined();
    expect(requests[0].init.body).toBe(bytes);
  });

  test("upload omits Authorization in open rooms and validates the response fileRef", async () => {
    const validRef = {
      id: "file-1",
      mimeType: "image/png",
      created: 10,
      size: 2,
      storage: "r2",
    };
    const { fetchImpl, requests } = makeFetch(
      () => new Response(JSON.stringify({ fileRef: validRef }), { status: 201 })
    );
    const ok = await uploadRoomFile(
      "r",
      {
        file: { id: "file-1", created: 10 },
        bytes: new Uint8Array([1, 2]),
        mimeType: "image/png",
      },
      { fetchImpl, location }
    );
    expect(ok.ok).toBe(true);
    expect((requests[0].init.headers as Record<string, string>).Authorization).toBeUndefined();

    const badResponse = makeFetch(
      () => new Response(JSON.stringify({ fileRef: { id: "file-1" } }), { status: 201 })
    );
    expect(
      await uploadRoomFile(
        "r",
        {
          file: { id: "file-1", created: 10 },
          bytes: new Uint8Array([1]),
          mimeType: "image/png",
        },
        { fetchImpl: badResponse.fetchImpl, location }
      )
    ).toMatchObject({ ok: false, code: "INVALID_RESPONSE" });
  });

  test("upload maps 413 storage and media failures from JSON", async () => {
    const { fetchImpl } = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "ROOM_STORAGE_LIMIT",
            message: "Room file storage limit reached",
          }),
          { status: 413 }
        )
    );
    expect(
      await uploadRoomFile(
        "r",
        {
          file: { id: "file-1", created: 1 },
          bytes: new Uint8Array([1]),
          mimeType: "image/png",
        },
        { fetchImpl, location }
      )
    ).toEqual({
      ok: false,
      status: 413,
      code: "ROOM_STORAGE_LIMIT",
      message: "Room file storage limit reached",
    });
  });

  test("download returns bytes and maps 404/network failures", async () => {
    const success = makeFetch(
      () => new Response(new Uint8Array([9, 8, 7]), { status: 200 })
    );
    const downloaded = await downloadRoomFile("r", "file/1", {
      fetchImpl: success.fetchImpl,
      location,
    });
    expect(downloaded.ok).toBe(true);
    if (downloaded.ok) {
      expect([...downloaded.bytes]).toEqual([9, 8, 7]);
    }
    expect(success.requests[0].url).toBe(
      "https://app.example.com/api/rooms/r/files/file%2F1"
    );
    expect(success.requests[0].init.headers).toBeUndefined();

    const withCredential = makeFetch(
      () => new Response(new Uint8Array([1]), { status: 200 })
    );
    await downloadRoomFile("r", "file-1", {
      fetchImpl: withCredential.fetchImpl,
      location,
      authToken: "link-token",
    });
    expect(withCredential.requests[0].init.headers).toEqual({
      Authorization: "Bearer link-token",
    });

    const missing = makeFetch(
      () =>
        new Response(
          JSON.stringify({ code: "FILE_NOT_FOUND", message: "File not found" }),
          { status: 404 }
        )
    );
    expect(
      await downloadRoomFile("r", "file-1", {
        fetchImpl: missing.fetchImpl,
        location,
      })
    ).toEqual({
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
      message: "File not found",
    });

    const network = makeFetch(() => {
      throw new TypeError("offline");
    });
    expect(
      await downloadRoomFile("r", "file-1", {
        fetchImpl: network.fetchImpl,
        location,
      })
    ).toMatchObject({ ok: false, network: true });
  });
});
