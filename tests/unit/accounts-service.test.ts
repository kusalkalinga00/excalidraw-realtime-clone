import { describe, expect, test } from "bun:test";
import {
  LOGIN_TOKEN_TTL_MS,
  SESSION_TTL_MS,
} from "../../src/types/account.schema";
import { hashAccountToken } from "../../src/worker/accounts/tokens";
import {
  authenticateSession,
  claimOrCreateDashboardRoom,
  listUserDashboardRooms,
  logoutSession,
  readDashboardRoom,
  recordRoomVisit,
  removeDashboardRoom,
  requestMagicLink,
  setUserDisplayName,
  syncDashboardRoomName,
  updateDashboardRoomPinned,
  verifyMagicLinkToken,
} from "../../src/worker/accounts/service";
import {
  getRoom,
  insertRoomIfAbsent,
  insertUserIfAbsent,
  type AccountDb,
} from "../../src/worker/accounts/store";
import { createTestAccountDb } from "./test-d1";

const devEnv = { AUTH_DEV_LINKS: "1" };

const addUser = (db: AccountDb, id: string, email: string): Promise<void> =>
  insertUserIfAbsent(db, {
    id,
    email,
    displayName: null,
    createdAt: 1,
  });

const requestDevLink = async (
  db: AccountDb,
  email: string,
  options: { now?: number; next?: string; ip?: string } = {}
): Promise<string> => {
  const result = await requestMagicLink(db, devEnv, {
    email,
    next: options.next ?? "/dashboard",
    clientIp: options.ip ?? "local",
    requestUrl: "http://localhost:5173/api/auth/magic-link",
    now: options.now ?? 1000,
  });
  if (!result.ok || !result.devLink) {
    throw new Error("Expected a dev link");
  }
  return result.devLink;
};

const tokenFromDevLink = (devLink: string): string => {
  const token = new URL(devLink).searchParams.get("token");
  if (!token) {
    throw new Error("Missing token in dev link");
  }
  return token;
};

const login = async (
  db: AccountDb,
  email: string,
  now: number
): Promise<{ sessionToken: string; userId: string }> => {
  const devLink = await requestDevLink(db, email, { now });
  const result = await verifyMagicLinkToken(
    db,
    tokenFromDevLink(devLink),
    "/dashboard",
    { now }
  );
  if (!result.ok) {
    throw new Error("Expected login to succeed");
  }
  return { sessionToken: result.sessionToken, userId: result.user.id };
};

const countRows = (
  db: { raw: { query: (sql: string) => { get: () => { n: number } | null } } },
  table: string
): number => db.raw.query(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0;

describe("magic-link requests", () => {
  test("dev mode returns devLink and stores only the token hash", async () => {
    const { db, raw } = createTestAccountDb();
    const result = await requestMagicLink(db, devEnv, {
      email: "user@example.com",
      next: "/excalidraw/room?x=1",
      clientIp: "203.0.113.1",
      requestUrl: "http://localhost:5173/api/auth/magic-link",
      now: 1000,
      fetchImpl: async () => {
        throw new Error("fetch should not be called in dev mode");
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.devLink).toBe(
      `http://localhost:5173/api/auth/verify?token=${tokenFromDevLink(result.devLink ?? "")}&next=%2Fexcalidraw%2Froom%3Fx%3D1`
    );
    const token = tokenFromDevLink(result.devLink ?? "");
    expect(token).toHaveLength(43);
    const rows = raw
      .query("SELECT token_hash, email, next_path, created_at, expires_at, used_at FROM login_tokens")
      .all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(await hashAccountToken(token));
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].email).toBe("user@example.com");
    expect(rows[0].next_path).toBe("/excalidraw/room?x=1");
    expect(rows[0].created_at).toBe(1000);
    expect(rows[0].expires_at).toBe(1000 + LOGIN_TOKEN_TTL_MS);
    expect(rows[0].used_at).toBeNull();
  });

  test("unconfigured email returns 202-equivalent without creating a token", async () => {
    const { db, raw } = createTestAccountDb();
    const result = await requestMagicLink(db, {}, {
      email: "user@example.com",
      next: "/dashboard",
      clientIp: "local",
      requestUrl: "https://api.example.com/api/auth/magic-link",
      now: 1000,
      fetchImpl: async () => {
        throw new Error("fetch should not be called");
      },
    });
    expect(result).toEqual({ ok: true });
    expect(countRows({ raw }, "login_tokens")).toBe(0);
  });

  test("configured email uses Resend and APP_ORIGIN", async () => {
    const { db, raw } = createTestAccountDb();
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const result = await requestMagicLink(
      db,
      {
        RESEND_API_KEY: "re_test_key",
        EMAIL_FROM: "login@example.com",
        APP_ORIGIN: "https://app.example.com",
      },
      {
        email: "user@example.com",
        next: "/dashboard",
        clientIp: "local",
        requestUrl: "https://api.example.com/api/auth/magic-link",
        now: 1000,
        fetchImpl: async (url, init) => {
          const headers = new Headers(init?.headers);
          calls.push({
            url,
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
            auth: headers.get("Authorization"),
          });
          return new Response("{}", { status: 200 });
        },
      }
    );
    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].auth).toBe("Bearer re_test_key");
    expect(calls[0].body.from).toBe("login@example.com");
    expect(calls[0].body.to).toEqual(["user@example.com"]);
    const text = String(calls[0].body.text);
    expect(text).toContain(
      "https://app.example.com/api/auth/verify?token="
    );
    const token = /token=([A-Za-z0-9_-]{43})/.exec(text)?.[1];
    expect(token).toBeDefined();
    const rows = raw.query("SELECT token_hash FROM login_tokens").all() as Array<{
      token_hash: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(await hashAccountToken(token ?? ""));
  });

  test("Resend failure returns EMAIL_SEND_FAILED and removes the token", async () => {
    const { db, raw } = createTestAccountDb();
    const env = {
      RESEND_API_KEY: "re_test_key",
      EMAIL_FROM: "login@example.com",
    };
    const failed = await requestMagicLink(db, env, {
      email: "user@example.com",
      next: "/dashboard",
      clientIp: "local",
      requestUrl: "https://api.example.com/api/auth/magic-link",
      now: 1000,
      fetchImpl: async () => new Response("error", { status: 500 }),
    });
    expect(failed).toEqual({ ok: false, code: "EMAIL_SEND_FAILED" });
    expect(countRows({ raw }, "login_tokens")).toBe(0);

    const thrown = await requestMagicLink(db, env, {
      email: "user@example.com",
      next: "/dashboard",
      clientIp: "local",
      requestUrl: "https://api.example.com/api/auth/magic-link",
      now: 1000,
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    expect(thrown).toEqual({ ok: false, code: "EMAIL_SEND_FAILED" });
    expect(countRows({ raw }, "login_tokens")).toBe(0);
  });

  test("rate limits 5 per email per 15 minutes and 20 per IP per 15 minutes", async () => {
    const { db } = createTestAccountDb();
    const request = (email: string, ip: string, now: number) =>
      requestMagicLink(db, devEnv, {
        email,
        next: "/dashboard",
        clientIp: ip,
        requestUrl: "http://localhost:5173/api/auth/magic-link",
        now,
      });
    for (let index = 0; index < 5; index += 1) {
      expect((await request("rate@example.com", "198.51.100.1", 1000)).ok).toBe(
        true
      );
    }
    const emailBlocked = await request(
      "rate@example.com",
      "198.51.100.1",
      1005
    );
    expect(emailBlocked).toMatchObject({
      ok: false,
      code: "RATE_LIMITED",
    });
    if (!emailBlocked.ok && emailBlocked.code === "RATE_LIMITED") {
      expect(emailBlocked.retryAfterSeconds).toBeGreaterThan(0);
      expect(emailBlocked.retryAfterSeconds).toBeLessThanOrEqual(900);
    }
    // After 15 minutes the window resets.
    expect(
      (await request("rate@example.com", "198.51.100.1", 1000 + 15 * 60 * 1000))
        .ok
    ).toBe(true);

    for (let index = 0; index < 20; index += 1) {
      expect(
        (await request(`ip-${index}@example.com`, "198.51.100.2", 5000)).ok
      ).toBe(true);
    }
    const ipBlocked = await request(
      "ip-21@example.com",
      "198.51.100.2",
      5000
    );
    expect(ipBlocked).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    // Other IPs and emails still work independently.
    expect(
      (await request("ip-21@example.com", "198.51.100.3", 5000)).ok
    ).toBe(true);
  });
});

describe("magic-link verification and sessions", () => {
  test("verifies a token once, creates the user, and returns a next path", async () => {
    const { db, raw } = createTestAccountDb();
    const devLink = await requestDevLink(db, "ada@example.com", {
      now: 1000,
      next: "/excalidraw/original",
    });
    const token = tokenFromDevLink(devLink);
    const result = await verifyMagicLinkToken(
      db,
      token,
      "/excalidraw/next?x=1",
      { now: 2000 }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.nextPath).toBe("/excalidraw/next?x=1");
    expect(result.sessionToken).toHaveLength(43);
    expect(result.user).toMatchObject({
      email: "ada@example.com",
      displayName: null,
      createdAt: 2000,
    });
    expect(result.user.id).toMatch(/^usr_/);
    expect(countRows({ raw }, "users")).toBe(1);
    expect(countRows({ raw }, "login_tokens")).toBe(1);
    const tokenRow = raw
      .query("SELECT used_at FROM login_tokens")
      .get() as { used_at: number };
    expect(tokenRow.used_at).toBe(2000);
    const sessionRow = raw
      .query("SELECT token_hash, user_id, expires_at FROM sessions")
      .get() as { token_hash: string; user_id: string; expires_at: number };
    expect(sessionRow.token_hash).toBe(
      await hashAccountToken(result.sessionToken)
    );
    expect(sessionRow.token_hash).not.toBe(result.sessionToken);
    expect(sessionRow.user_id).toBe(result.user.id);
    expect(sessionRow.expires_at).toBe(2000 + SESSION_TTL_MS);

    // Reused token fails.
    expect(
      await verifyMagicLinkToken(db, token, "/dashboard", { now: 3000 })
    ).toEqual({ ok: false });
  });

  test("rejects expired, malformed, and unknown tokens", async () => {
    const { db } = createTestAccountDb();
    const devLink = await requestDevLink(db, "ada@example.com", {
      now: 1000,
      next: "/dashboard",
    });
    const token = tokenFromDevLink(devLink);
    expect(
      await verifyMagicLinkToken(db, token, "/dashboard", {
        now: 1000 + LOGIN_TOKEN_TTL_MS,
      })
    ).toEqual({ ok: false });
    // Still unconsumed until expiry boundary? Expired tokens cannot verify.
    expect(
      await verifyMagicLinkToken(db, token, "/dashboard", {
        now: 1000 + LOGIN_TOKEN_TTL_MS - 1,
      })
    ).toMatchObject({ ok: true });
    expect(
      await verifyMagicLinkToken(db, "not-a-token", "/dashboard", { now: 1000 })
    ).toEqual({ ok: false });
    expect(
      await verifyMagicLinkToken(db, "A".repeat(43), "/dashboard", { now: 1000 })
    ).toEqual({ ok: false });
  });

  test("reuses an existing user account and falls back to the stored next path", async () => {
    const { db, raw } = createTestAccountDb();
    const firstLink = await requestDevLink(db, "ada@example.com", {
      now: 1000,
      next: "/excalidraw/room-one",
    });
    const first = await verifyMagicLinkToken(
      db,
      tokenFromDevLink(firstLink),
      "/dashboard",
      { now: 1000 }
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await setUserDisplayName(db, first.user.id, "Ada Lovelace");

    const secondLink = await requestDevLink(db, "ada@example.com", {
      now: 5000,
      next: "/excalidraw/room-two",
    });
    const second = await verifyMagicLinkToken(
      db,
      tokenFromDevLink(secondLink),
      "//evil.example.com",
      { now: 5000 }
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.user.id).toBe(first.user.id);
    expect(second.user.displayName).toBe("Ada Lovelace");
    expect(second.nextPath).toBe("/excalidraw/room-two");
    expect(countRows({ raw }, "users")).toBe(1);
    expect(countRows({ raw }, "sessions")).toBe(2);
  });

  test("authenticateSession slides expiry, rejects expired tokens, and logout deletes", async () => {
    const { db, raw } = createTestAccountDb();
    const { sessionToken, userId } = await login(db, "ada@example.com", 1000);
    const session = await authenticateSession(
      db,
      sessionToken,
      1000 + 10 * 24 * 60 * 60 * 1000
    );
    expect(session?.userId).toBe(userId);
    expect(session?.user.email).toBe("ada@example.com");
    const row = raw
      .query("SELECT expires_at, last_seen_at FROM sessions")
      .get() as { expires_at: number; last_seen_at: number };
    const touchedAt = 1000 + 10 * 24 * 60 * 60 * 1000;
    expect(row.expires_at).toBe(touchedAt + SESSION_TTL_MS);
    expect(row.last_seen_at).toBe(touchedAt);

    // Expired session returns null and is deleted.
    expect(
      await authenticateSession(db, sessionToken, touchedAt + SESSION_TTL_MS + 1)
    ).toBeNull();
    expect(countRows({ raw }, "sessions")).toBe(0);
    // Malformed token never authenticates.
    expect(await authenticateSession(db, "bad", 2000)).toBeNull();

    const second = await login(db, "grace@example.com", 9000);
    const loggedOut = await logoutSession(db, second.sessionToken, 9500);
    expect(loggedOut?.userId).toBe(second.userId);
    expect(await authenticateSession(db, second.sessionToken, 9600)).toBeNull();
    expect(await logoutSession(db, second.sessionToken, 9700)).toBeNull();
    expect((await setUserDisplayName(db, second.userId, " Grace "))?.displayName).toBe(
      " Grace "
    );
    expect(await setUserDisplayName(db, "usr_missing", "X")).toBeNull();
  });
});

describe("dashboard rooms service", () => {
  test("creates, claims, conflicts, and is idempotent for the owner", async () => {
    const { db } = createTestAccountDb();
    await addUser(db, "usr_1", "one@example.com");
    await addUser(db, "usr_2", "two@example.com");
    const generated = await claimOrCreateDashboardRoom(db, "usr_1", {
      roomId: null,
      now: 100,
      randomBytes: () => new Uint8Array(16).fill(0),
    });
    expect(generated).toEqual({
      ok: true,
      created: true,
      roomId: "AAAAAAAAAAAA",
    });
    expect(await readDashboardRoom(db, "usr_1", "AAAAAAAAAAAA")).toEqual({
      roomId: "AAAAAAAAAAAA",
      name: null,
      role: "owner",
      createdAt: 100,
      lastOpenedAt: null,
      pinned: false,
    });
    // Re-claiming by the same user is 200-equivalent and keeps createdAt.
    expect(
      await claimOrCreateDashboardRoom(db, "usr_1", {
        roomId: "AAAAAAAAAAAA",
        now: 200,
      })
    ).toEqual({ ok: true, created: false, roomId: "AAAAAAAAAAAA" });
    expect((await readDashboardRoom(db, "usr_1", "AAAAAAAAAAAA"))?.createdAt).toBe(
      100
    );
    // Another user gets 409-equivalent.
    expect(
      await claimOrCreateDashboardRoom(db, "usr_2", {
        roomId: "AAAAAAAAAAAA",
        now: 300,
      })
    ).toEqual({ ok: false, code: "ROOM_ALREADY_OWNED" });

    // Existing ownerless room can be claimed and keeps its room name.
    await insertRoomIfAbsent(db, {
      roomId: "existing",
      ownerId: null,
      name: "Existing Sketch",
      createdAt: 50,
      updatedAt: 50,
    });
    expect(
      await claimOrCreateDashboardRoom(db, "usr_2", {
        roomId: "existing",
        now: 400,
      })
    ).toEqual({ ok: true, created: true, roomId: "existing" });
    expect(await readDashboardRoom(db, "usr_2", "existing")).toMatchObject({
      roomId: "existing",
      name: "Existing Sketch",
      role: "owner",
    });
    expect((await getRoom(db, "existing"))?.ownerId).toBe("usr_2");
    expect(
      await syncDashboardRoomName(db, "existing", "Renamed", 500)
    ).toBe(true);
    expect((await readDashboardRoom(db, "usr_2", "existing"))?.name).toBe(
      "Renamed"
    );
    expect(await syncDashboardRoomName(db, "missing", "Nope", 500)).toBe(false);
  });

  test("visits upsert membership, keep owner role, and refresh room names", async () => {
    const { db } = createTestAccountDb();
    await addUser(db, "usr_1", "one@example.com");
    await addUser(db, "usr_2", "two@example.com");
    await claimOrCreateDashboardRoom(db, "usr_1", {
      roomId: "owned",
      now: 100,
    });
    await recordRoomVisit(
      db,
      "usr_2",
      "visited",
      { known: true, name: "Visited Room" },
      300
    );
    expect(await readDashboardRoom(db, "usr_2", "visited")).toEqual({
      roomId: "visited",
      name: "Visited Room",
      role: "member",
      createdAt: 300,
      lastOpenedAt: 300,
      pinned: false,
    });
    // Unknown meta preserves stored name on a later visit.
    await recordRoomVisit(
      db,
      "usr_2",
      "visited",
      { known: false, name: null },
      400
    );
    expect(await readDashboardRoom(db, "usr_2", "visited")).toMatchObject({
      name: "Visited Room",
      lastOpenedAt: 400,
    });
    // Owner visiting keeps owner role and updates lastOpenedAt.
    await recordRoomVisit(
      db,
      "usr_1",
      "owned",
      { known: true, name: "Owned Room" },
      500
    );
    expect(await readDashboardRoom(db, "usr_1", "owned")).toMatchObject({
      role: "owner",
      name: "Owned Room",
      lastOpenedAt: 500,
    });
    // Room row gets created for a visit even without claim.
    expect((await getRoom(db, "visited"))?.ownerId).toBeNull();
    // Pinning updates the dashboard row; missing membership returns null.
    expect(
      await updateDashboardRoomPinned(db, "usr_2", "visited", true)
    ).toMatchObject({ pinned: true });
    expect(
      await updateDashboardRoomPinned(db, "usr_2", "owned", true)
    ).toBeNull();
  });

  test("removing from dashboard keeps ownership unless released by the owner", async () => {
    const { db } = createTestAccountDb();
    await addUser(db, "usr_1", "one@example.com");
    await addUser(db, "usr_2", "two@example.com");
    await claimOrCreateDashboardRoom(db, "usr_1", {
      roomId: "room",
      now: 100,
    });
    await recordRoomVisit(
      db,
      "usr_2",
      "room",
      { known: true, name: null },
      200
    );
    // Member cannot release ownership.
    expect(await removeDashboardRoom(db, "usr_2", "room", true, 300)).toEqual({
      ok: false,
      code: "NOT_ROOM_OWNER",
    });
    expect(await readDashboardRoom(db, "usr_2", "room")).not.toBeNull();
    // Member removes their row only.
    expect(await removeDashboardRoom(db, "usr_2", "room", false, 300)).toEqual({
      ok: true,
      released: false,
    });
    expect(await readDashboardRoom(db, "usr_2", "room")).toBeNull();
    expect((await getRoom(db, "room"))?.ownerId).toBe("usr_1");

    // Owner removes row without releasing: ownership kept, re-claim restores row.
    expect(await removeDashboardRoom(db, "usr_1", "room", false, 400)).toEqual({
      ok: true,
      released: false,
    });
    expect(await readDashboardRoom(db, "usr_1", "room")).toBeNull();
    expect((await getRoom(db, "room"))?.ownerId).toBe("usr_1");
    expect(
      await claimOrCreateDashboardRoom(db, "usr_1", {
        roomId: "room",
        now: 500,
      })
    ).toEqual({ ok: true, created: false, roomId: "room" });
    expect(await readDashboardRoom(db, "usr_1", "room")).not.toBeNull();

    // Owner releases: ownership cleared, membership removed, another user can claim.
    expect(await removeDashboardRoom(db, "usr_1", "room", true, 600)).toEqual({
      ok: true,
      released: true,
    });
    expect(await readDashboardRoom(db, "usr_1", "room")).toBeNull();
    expect((await getRoom(db, "room"))?.ownerId).toBeNull();
    expect(
      await claimOrCreateDashboardRoom(db, "usr_2", {
        roomId: "room",
        now: 700,
      })
    ).toEqual({ ok: true, created: true, roomId: "room" });
    expect((await getRoom(db, "room"))?.ownerId).toBe("usr_2");

    expect(await listUserDashboardRooms(db, "usr_2")).toHaveLength(1);
  });
});
