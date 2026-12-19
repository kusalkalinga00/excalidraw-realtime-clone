import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { SESSION_TTL_MS } from "../../src/types/account.schema";
import {
  computePkceChallenge,
  signOAuthState,
  verifyOAuthState,
} from "../../src/worker/accounts/google";
import { mountAccountRoutes } from "../../src/worker/accounts/routes";
import {
  findOrLinkOrCreateGoogleUser,
  signInWithGoogle,
} from "../../src/worker/accounts/service";
import {
  getUserByEmail,
  getUserIdentity,
  insertUserIfAbsent,
} from "../../src/worker/accounts/store";
import { hashAccountToken } from "../../src/worker/accounts/tokens";
import { createTestAccountDb } from "./test-d1";

const makeApp = () => {
  const app = new Hono();
  mountAccountRoutes(app as never);
  return app;
};

const b64url = (value: string): string =>
  Buffer.from(value, "utf8").toString("base64url");

const claims = (overrides: Record<string, unknown> = {}) => ({
  subject: "google-sub-1",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  ...overrides,
});

const countRows = (
  db: { raw: { query: (sql: string) => { get: () => { n: number } | null } } },
  table: string
): number => db.raw.query(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0;

describe("Google find-or-link-or-create", () => {
  test("creates a new user, identity, session, and hashes the session token", async () => {
    const { db, raw } = createTestAccountDb();
    const result = await signInWithGoogle(db, claims(), {
      now: 5000,
      next: "/excalidraw/room?x=1",
      randomBytes: (length) => new Uint8Array(length).fill(0),
    });
    expect(result.user).toEqual({
      id: `usr_${"A".repeat(22)}`,
      email: "ada@example.com",
      displayName: "Ada Lovelace",
      createdAt: 5000,
    });
    expect(result.nextPath).toBe("/excalidraw/room?x=1");
    expect(result.sessionToken).toHaveLength(43);
    expect(countRows({ raw }, "users")).toBe(1);
    expect(countRows({ raw }, "user_identities")).toBe(1);
    expect(countRows({ raw }, "sessions")).toBe(1);
    expect(await getUserIdentity(db, "google", "google-sub-1")).toEqual({
      provider: "google",
      subject: "google-sub-1",
      userId: result.user.id,
      email: "ada@example.com",
      createdAt: 5000,
    });
    const sessionRow = raw
      .query("SELECT token_hash, user_id, expires_at, last_seen_at FROM sessions")
      .get() as {
      token_hash: string;
      user_id: string;
      expires_at: number;
      last_seen_at: number;
    };
    expect(sessionRow.token_hash).toBe(await hashAccountToken(result.sessionToken));
    expect(sessionRow.token_hash).not.toBe(result.sessionToken);
    expect(sessionRow.user_id).toBe(result.user.id);
    expect(sessionRow.expires_at).toBe(5000 + SESSION_TTL_MS);
    expect(sessionRow.last_seen_at).toBe(5000);
  });

  test("reuses the user for a returning Google subject", async () => {
    const { db, raw } = createTestAccountDb();
    const first = await findOrLinkOrCreateGoogleUser(db, claims(), { now: 100 });
    expect(first).toMatchObject({ created: true, linked: false });
    const second = await findOrLinkOrCreateGoogleUser(
      db,
      claims({ email: "changed@example.com", displayName: "Changed Name" }),
      { now: 200 }
    );
    expect(second.created).toBe(false);
    expect(second.linked).toBe(false);
    expect(second.user.id).toBe(first.user.id);
    expect(second.user.email).toBe("ada@example.com");
    expect(second.user.displayName).toBe("Ada Lovelace");
    expect(countRows({ raw }, "users")).toBe(1);
    expect(countRows({ raw }, "user_identities")).toBe(1);
  });

  test("links an existing magic-link account with the same email", async () => {
    const { db, raw } = createTestAccountDb();
    await insertUserIfAbsent(db, {
      id: "usr_existing",
      email: "ada@example.com",
      displayName: "Ada Magic",
      createdAt: 50,
    });
    const result = await findOrLinkOrCreateGoogleUser(
      db,
      claims({ displayName: "Google Name" }),
      { now: 100 }
    );
    expect(result.created).toBe(false);
    expect(result.linked).toBe(true);
    expect(result.user).toEqual({
      id: "usr_existing",
      email: "ada@example.com",
      displayName: "Ada Magic",
      createdAt: 50,
    });
    expect(await getUserIdentity(db, "google", "google-sub-1")).toEqual({
      provider: "google",
      subject: "google-sub-1",
      userId: "usr_existing",
      email: "ada@example.com",
      createdAt: 100,
    });
    expect(countRows({ raw }, "users")).toBe(1);
    expect(countRows({ raw }, "user_identities")).toBe(1);

    // Signing in again is idempotent and does not re-link or duplicate.
    const again = await findOrLinkOrCreateGoogleUser(db, claims(), { now: 200 });
    expect(again).toMatchObject({ created: false, linked: false });
    expect(again.user.id).toBe("usr_existing");
    expect(countRows({ raw }, "user_identities")).toBe(1);
  });

  test("an existing Google identity wins over the email lookup", async () => {
    const { db, raw } = createTestAccountDb();
    await insertUserIfAbsent(db, {
      id: "usr_google",
      email: "first@example.com",
      displayName: null,
      createdAt: 10,
    });
    await insertUserIfAbsent(db, {
      id: "usr_email",
      email: "second@example.com",
      displayName: "Email User",
      createdAt: 20,
    });
    const first = await findOrLinkOrCreateGoogleUser(
      db,
      claims({ subject: "sub-1", email: "first@example.com" }),
      { now: 30 }
    );
    expect(first.user.id).toBe("usr_google");
    const second = await findOrLinkOrCreateGoogleUser(
      db,
      claims({ subject: "sub-1", email: "second@example.com" }),
      { now: 40 }
    );
    expect(second.user.id).toBe("usr_google");
    expect(second.user.email).toBe("first@example.com");
    expect(countRows({ raw }, "users")).toBe(2);
    expect(countRows({ raw }, "user_identities")).toBe(1);
  });

  test("sanitizes next and keeps a new user's display name null when Google omits it", async () => {
    const { db } = createTestAccountDb();
    const created = await signInWithGoogle(
      db,
      claims({ displayName: null }),
      { now: 1000, next: "//evil.example/dashboard" }
    );
    expect(created.user.displayName).toBeNull();
    expect(created.nextPath).toBe("/dashboard");
    expect((await getUserByEmail(db, "ada@example.com"))?.id).toBe(created.user.id);
    const customNext = await signInWithGoogle(db, claims(), {
      now: 2000,
      next: "/excalidraw/demo?x=1",
    });
    expect(customNext.nextPath).toBe("/excalidraw/demo?x=1");
    expect(customNext.user.id).toBe(created.user.id);
  });
});

describe("Google OAuth handlers", () => {
  const app = makeApp();
  const baseEnv = (db?: unknown) => ({
    DB: db,
    GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "client-secret",
    AUTH_DEV_LINKS: "1",
  });

  test("returns 501 ACCOUNTS_DISABLED without a DB and 405 for wrong methods", async () => {
    for (const path of [
      "/api/auth/google/start",
      "/api/auth/google/callback",
    ]) {
      const disabled = await app.request(
        `http://localhost:5173${path}`,
        {},
        { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }
      );
      expect(disabled.status).toBe(501);
      expect(await disabled.json()).toMatchObject({ code: "ACCOUNTS_DISABLED" });
    }
    const { db } = createTestAccountDb();
    for (const path of [
      "/api/auth/google/start",
      "/api/auth/google/callback",
    ]) {
      const wrongMethod = await app.request(
        `http://localhost:5173${path}`,
        { method: "POST" },
        baseEnv(db)
      );
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get("allow")).toBe("GET");
      expect(await wrongMethod.json()).toMatchObject({
        code: "METHOD_NOT_ALLOWED",
      });
    }
  });

  test("returns 501 GOOGLE_NOT_CONFIGURED when either secret is missing", async () => {
    const { db } = createTestAccountDb();
    const envs = [
      { DB: db },
      { DB: db, GOOGLE_CLIENT_ID: "id" },
      { DB: db, GOOGLE_CLIENT_SECRET: "secret" },
      { DB: db, GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: "secret" },
    ];
    for (const env of envs) {
      for (const path of [
        "/api/auth/google/start",
        "/api/auth/google/callback",
      ]) {
        const response = await app.request(
          `http://localhost:5173${path}`,
          {},
          env
        );
        expect(response.status).toBe(501);
        expect(await response.json()).toMatchObject({
          code: "GOOGLE_NOT_CONFIGURED",
        });
      }
    }
  });

  test("start redirects to Google with PKCE, state, and a signed HttpOnly cookie", async () => {
    const { db } = createTestAccountDb();
    const response = await app.request(
      "http://localhost:5173/api/auth/google/start?next=%2Fexcalidraw%2Fdemo%3Fx%3D1",
      {},
      baseEnv(db)
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const location = new URL(response.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth"
    );
    expect(location.searchParams.get("client_id")).toBe(
      "client-id.apps.googleusercontent.com"
    );
    expect(location.searchParams.get("redirect_uri")).toBe(
      "http://localhost:5173/api/auth/google/callback"
    );
    expect(location.searchParams.get("response_type")).toBe("code");
    expect(location.searchParams.get("scope")).toBe("openid email profile");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("prompt")).toBe("select_account");
    const state = location.searchParams.get("state");
    const challenge = location.searchParams.get("code_challenge");
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^exr_oauth=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+;/);
    for (const attribute of [
      "Path=/api/auth/google",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=600",
    ]) {
      expect(setCookie).toContain(attribute);
    }
    expect(setCookie).not.toContain("Secure");
    const cookieValue = setCookie.split(";")[0].slice("exr_oauth=".length);
    const payload = await verifyOAuthState(
      cookieValue,
      "client-secret",
      Date.now()
    );
    expect(payload?.state).toBe(state ?? "");
    expect(payload?.next).toBe("/excalidraw/demo?x=1");
    expect(payload?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await computePkceChallenge(payload?.codeVerifier ?? "")).toBe(
      challenge
    );
    expect(payload?.exp ?? 0).toBeGreaterThan(Date.now() + 590_000);
    expect(payload?.exp ?? 0).toBeLessThan(Date.now() + 601_000);
  });

  test("start sanitizes next, uses APP_ORIGIN, and marks cookies Secure on https", async () => {
    const { db } = createTestAccountDb();
    const env = {
      ...baseEnv(db),
      APP_ORIGIN: "https://app.example.com",
    };
    const response = await app.request(
      "https://api.example.com/api/auth/google/start?next=%2F%2Fevil.example",
      {},
      env
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/auth/google/callback"
    );
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("; Secure");
    const cookieValue = setCookie.split(";")[0].slice("exr_oauth=".length);
    const payload = await verifyOAuthState(
      cookieValue,
      "client-secret",
      Date.now()
    );
    expect(payload?.next).toBe("/dashboard");
  });

  test("start rate-limits per IP at 30 requests per 15 minutes with Retry-After", async () => {
    const { db } = createTestAccountDb();
    const env = baseEnv(db);
    for (let index = 0; index < 30; index += 1) {
      const allowed = await app.request(
        "http://localhost:5173/api/auth/google/start",
        { headers: { "CF-Connecting-IP": "203.0.113.10" } },
        env
      );
      expect(allowed.status).toBe(302);
      await allowed.body?.cancel();
    }
    const blocked = await app.request(
      "http://localhost:5173/api/auth/google/start",
      { headers: { "CF-Connecting-IP": "203.0.113.10" } },
      env
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await blocked.json()).toMatchObject({
      code: "RATE_LIMITED",
      retryAfterSeconds: expect.any(Number),
    });
    const otherIp = await app.request(
      "http://localhost:5173/api/auth/google/start",
      { headers: { "CF-Connecting-IP": "203.0.113.11" } },
      env
    );
    expect(otherIp.status).toBe(302);
  });

  test("callback redirects to google_failed for missing cookie, bad state, or expired cookie", async () => {
    const { db } = createTestAccountDb();
    const env = baseEnv(db);
    const missingCookie = await app.request(
      "http://localhost:5173/api/auth/google/callback?code=abc&state=" + "A".repeat(43),
      {},
      env
    );
    expect(missingCookie.status).toBe(302);
    expect(missingCookie.headers.get("location")).toBe(
      "/login?error=google_failed"
    );
    expect(missingCookie.headers.get("cache-control")).toBe("no-store");
    const cleared = missingCookie.headers.get("set-cookie") ?? "";
    expect(cleared).toMatch(/^exr_oauth=;/);
    expect(cleared).toContain("Path=/api/auth/google");
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("HttpOnly");
    expect(cleared).toContain("SameSite=Lax");
    expect(cleared).not.toContain("Secure");

    const state = "S".repeat(43);
    const token = await signOAuthState(
      {
        state,
        codeVerifier: "V".repeat(43),
        next: "/dashboard",
        exp: Date.now() + 60_000,
      },
      "client-secret"
    );
    for (const [label, query, cookie] of [
      ["mismatched state", `code=abc&state=${"T".repeat(43)}`, token],
      ["malformed state", "code=abc&state=short", token],
      ["missing code", `state=${state}`, token],
      ["tampered cookie", `code=abc&state=${state}`, `${token.slice(0, -1)}x`],
      [
        "expired cookie",
        `code=abc&state=${state}`,
        await signOAuthState(
          {
            state,
            codeVerifier: "V".repeat(43),
            next: "/dashboard",
            exp: Date.now() - 1,
          },
          "client-secret"
        ),
      ],
    ] as const) {
      const response = await app.request(
        `http://localhost:5173/api/auth/google/callback?${query}`,
        { headers: { Cookie: `exr_oauth=${cookie}` } },
        env
      );
      expect(response.status, label).toBe(302);
      expect(response.headers.get("location"), label).toBe(
        "/login?error=google_failed"
      );
      expect(response.headers.get("set-cookie") ?? "", label).toMatch(
        /^exr_oauth=;/
      );
    }
  });

  test("callback maps Google access_denied to google_cancelled and other errors to google_failed", async () => {
    const { db } = createTestAccountDb();
    const env = baseEnv(db);
    const cancelled = await app.request(
      "http://localhost:5173/api/auth/google/callback?error=access_denied",
      {},
      env
    );
    expect(cancelled.status).toBe(302);
    expect(cancelled.headers.get("location")).toBe(
      "/login?error=google_cancelled"
    );
    expect(cancelled.headers.get("set-cookie") ?? "").toMatch(/^exr_oauth=;/);
    const other = await app.request(
      "http://localhost:5173/api/auth/google/callback?error=server_error",
      {},
      env
    );
    expect(other.status).toBe(302);
    expect(other.headers.get("location")).toBe(
      "/login?error=google_failed"
    );
  });

  describe("callback with a local token endpoint stub", () => {
    let stub: ReturnType<typeof Bun.serve>;
    let tokenCalls: Array<{
      pathname: string;
      contentType: string | null;
      body: URLSearchParams;
    }> = [];
    let nextIdToken: (() => Response) | null = null;

    beforeAll(() => {
      stub = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(request) {
          const url = new URL(request.url);
          const body = new URLSearchParams(await request.text());
          tokenCalls.push({
            pathname: url.pathname,
            contentType: request.headers.get("content-type"),
            body,
          });
          if (url.pathname !== "/token") {
            return new Response("not found", { status: 404 });
          }
          return nextIdToken
            ? nextIdToken()
            : Response.json({ id_token: makeIdToken() });
        },
      });
    });

    afterAll(() => {
      stub.stop(true);
    });

    const makeIdToken = (
      overrides: Record<string, unknown> = {},
      nowSeconds = Math.floor(Date.now() / 1000)
    ): string =>
      `${b64url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64url(
        JSON.stringify({
          iss: "https://accounts.google.com",
          aud: "client-id.apps.googleusercontent.com",
          sub: "google-sub-handler",
          email: "Handler.User@Example.com",
          email_verified: true,
          name: "  Handler User  ",
          exp: nowSeconds + 3600,
          ...overrides,
        })
      )}.sig`;

    const stubEnv = (db: unknown) => ({
      ...baseEnv(db),
      GOOGLE_OAUTH_TEST_BASE_URL: stub.url.origin,
    });

    test("completes sign-in: exchanges code, validates id_token, creates session, sets cookies", async () => {
      const { db, raw } = createTestAccountDb();
      const env = stubEnv(db);
      tokenCalls = [];
      nextIdToken = () => Response.json({ id_token: makeIdToken() });

      const state = "H".repeat(43);
      const codeVerifier = "V".repeat(43);
      const cookieValue = await signOAuthState(
        {
          state,
          codeVerifier,
          next: "/excalidraw/handler-room?x=1",
          exp: Date.now() + 60_000,
        },
        "client-secret"
      );
      const response = await app.request(
        `http://localhost:5173/api/auth/google/callback?code=auth-code-1&state=${state}`,
        { headers: { Cookie: `exr_oauth=${cookieValue}` } },
        env
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "/excalidraw/handler-room?x=1"
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(2);
      const sessionCookie = cookies.find((cookie) =>
        cookie.startsWith("exr_session=")
      );
      const clearedCookie = cookies.find((cookie) =>
        cookie.startsWith("exr_oauth=")
      );
      expect(sessionCookie).toMatch(
        /^exr_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/
      );
      expect(clearedCookie).toContain("Path=/api/auth/google");
      expect(clearedCookie).toContain("Max-Age=0");
      expect(clearedCookie).toContain("HttpOnly");

      expect(tokenCalls).toHaveLength(1);
      expect(tokenCalls[0].pathname).toBe("/token");
      expect(tokenCalls[0].contentType).toBe("application/x-www-form-urlencoded");
      expect(tokenCalls[0].body.get("code")).toBe("auth-code-1");
      expect(tokenCalls[0].body.get("client_id")).toBe(
        "client-id.apps.googleusercontent.com"
      );
      expect(tokenCalls[0].body.get("client_secret")).toBe("client-secret");
      expect(tokenCalls[0].body.get("redirect_uri")).toBe(
        "http://localhost:5173/api/auth/google/callback"
      );
      expect(tokenCalls[0].body.get("grant_type")).toBe("authorization_code");
      expect(tokenCalls[0].body.get("code_verifier")).toBe(codeVerifier);

      expect(countRows({ raw }, "users")).toBe(1);
      expect(countRows({ raw }, "user_identities")).toBe(1);
      expect(countRows({ raw }, "sessions")).toBe(1);
      const cookiePair = (sessionCookie ?? "").split(";")[0];
      const me = await app.request(
        "http://localhost:5173/api/me",
        { headers: { Cookie: cookiePair } },
        env
      );
      expect(me.status).toBe(200);
      const body = (await me.json()) as {
        user: { email: string; displayName: string | null };
      };
      expect(body.user.email).toBe("handler.user@example.com");
      expect(body.user.displayName).toBe("Handler User");

      // A returning Google subject reuses the same user.
      const secondState = "I".repeat(43);
      const secondCookie = await signOAuthState(
        {
          state: secondState,
          codeVerifier,
          next: "/dashboard",
          exp: Date.now() + 60_000,
        },
        "client-secret"
      );
      const second = await app.request(
        `http://localhost:5173/api/auth/google/callback?code=auth-code-2&state=${secondState}`,
        { headers: { Cookie: `exr_oauth=${secondCookie}` } },
        env
      );
      expect(second.status).toBe(302);
      expect(second.headers.get("location")).toBe("/dashboard");
      expect(countRows({ raw }, "users")).toBe(1);
      expect(countRows({ raw }, "user_identities")).toBe(1);
      expect(countRows({ raw }, "sessions")).toBe(2);
    });

    test("rejects invalid id_token claims and failed token exchanges with google_failed", async () => {
      const { db, raw } = createTestAccountDb();
      const env = stubEnv(db);
      const state = "J".repeat(43);
      const cookieValue = await signOAuthState(
        {
          state,
          codeVerifier: "V".repeat(43),
          next: "/dashboard",
          exp: Date.now() + 60_000,
        },
        "client-secret"
      );
      const attempt = async () =>
        app.request(
          `http://localhost:5173/api/auth/google/callback?code=auth-code-bad&state=${state}`,
          { headers: { Cookie: `exr_oauth=${cookieValue}` } },
          env
        );

      for (const token of [
        makeIdToken({ iss: "https://evil.example" }),
        makeIdToken({ aud: "someone-else" }),
        makeIdToken({ exp: Math.floor(Date.now() / 1000) - 10 }),
        makeIdToken({ email_verified: false }),
        makeIdToken({ email: "not-an-email" }),
        "not-a-jwt",
      ]) {
        nextIdToken = () => Response.json({ id_token: token });
        const response = await attempt();
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe(
          "/login?error=google_failed"
        );
        expect(response.headers.getSetCookie().some((c) => c.startsWith("exr_oauth=;"))).toBe(true);
      }

      nextIdToken = () => new Response("denied", { status: 400 });
      const failedExchange = await attempt();
      expect(failedExchange.status).toBe(302);
      expect(failedExchange.headers.get("location")).toBe(
        "/login?error=google_failed"
      );

      nextIdToken = () => Response.json({ access_token: "no-id-token" });
      const missingIdToken = await attempt();
      expect(missingIdToken.status).toBe(302);
      expect(missingIdToken.headers.get("location")).toBe(
        "/login?error=google_failed"
      );

      expect(countRows({ raw }, "users")).toBe(0);
      expect(countRows({ raw }, "user_identities")).toBe(0);
      expect(countRows({ raw }, "sessions")).toBe(0);
    });
  });
});
