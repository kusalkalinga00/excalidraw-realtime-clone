import { describe, expect, test } from "bun:test";
import {
  GOOGLE_AUTH_ENDPOINT,
  GOOGLE_CALLBACK_PATH,
  GOOGLE_OAUTH_STATE_COOKIE,
  GOOGLE_OAUTH_STATE_COOKIE_PATH,
  GOOGLE_TOKEN_ENDPOINT,
  buildClearOAuthStateCookie,
  buildGoogleAuthorizationUrl,
  buildGoogleRedirectUri,
  buildOAuthStateCookie,
  computePkceChallenge,
  decodeGoogleIdTokenPayload,
  exchangeGoogleAuthorizationCode,
  generateOAuthState,
  generatePkcePair,
  getGoogleConfig,
  isGoogleConfigured,
  matchesOAuthState,
  normalizeGoogleDisplayName,
  parseOAuthStateCookie,
  resolveGoogleEndpoints,
  signOAuthState,
  validateGoogleIdTokenClaims,
  verifyGoogleIdToken,
  verifyOAuthState,
  type OAuthStatePayload,
} from "../../src/worker/accounts/google";

const b64url = (value: string): string =>
  Buffer.from(value, "utf8").toString("base64url");

const STATE_A = "A".repeat(43);
const VERIFIER_A = "B".repeat(43);
const CLIENT_SECRET = "test-client-secret";
const NOW = 1_700_000_000_000;

const validPayload = (
  overrides: Partial<OAuthStatePayload> = {}
): OAuthStatePayload => ({
  state: STATE_A,
  codeVerifier: VERIFIER_A,
  next: "/dashboard",
  exp: NOW + 600_000,
  ...overrides,
});

const baseClaims = (overrides: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: "client-id.apps.googleusercontent.com",
  sub: "1234567890",
  email: "Ada@Example.COM",
  email_verified: true,
  name: "Ada Lovelace",
  exp: Math.floor(NOW / 1000) + 3600,
  ...overrides,
});

const makeIdToken = (payload: unknown): string =>
  `${b64url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64url(
    JSON.stringify(payload)
  )}.sig`;

describe("Google OAuth configuration", () => {
  test("requires both trimmed client id and secret", () => {
    expect(
      getGoogleConfig({
        GOOGLE_CLIENT_ID: " id ",
        GOOGLE_CLIENT_SECRET: " secret ",
      })
    ).toEqual({ clientId: "id", clientSecret: "secret" });
    expect(isGoogleConfigured({ GOOGLE_CLIENT_ID: "id" })).toBe(false);
    expect(isGoogleConfigured({ GOOGLE_CLIENT_SECRET: "secret" })).toBe(false);
    expect(
      isGoogleConfigured({ GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: "s" })
    ).toBe(false);
    expect(isGoogleConfigured({})).toBe(false);
  });

  test("uses real Google endpoints by default and only honours the test override with AUTH_DEV_LINKS=1", () => {
    expect(resolveGoogleEndpoints({})).toEqual({
      authorizationUrl: GOOGLE_AUTH_ENDPOINT,
      tokenUrl: GOOGLE_TOKEN_ENDPOINT,
    });
    expect(
      resolveGoogleEndpoints({
        AUTH_DEV_LINKS: "1",
        GOOGLE_OAUTH_TEST_BASE_URL: "http://127.0.0.1:4321/",
      })
    ).toEqual({
      authorizationUrl: "http://127.0.0.1:4321/auth",
      tokenUrl: "http://127.0.0.1:4321/token",
    });
    expect(
      resolveGoogleEndpoints({
        GOOGLE_OAUTH_TEST_BASE_URL: "http://127.0.0.1:4321",
      })
    ).toEqual({
      authorizationUrl: GOOGLE_AUTH_ENDPOINT,
      tokenUrl: GOOGLE_TOKEN_ENDPOINT,
    });
    expect(
      resolveGoogleEndpoints({
        AUTH_DEV_LINKS: "1",
        GOOGLE_OAUTH_TEST_BASE_URL: "ftp://127.0.0.1:4321",
      })
    ).toEqual({
      authorizationUrl: GOOGLE_AUTH_ENDPOINT,
      tokenUrl: GOOGLE_TOKEN_ENDPOINT,
    });
    expect(
      resolveGoogleEndpoints({
        AUTH_DEV_LINKS: "1",
        GOOGLE_OAUTH_TEST_BASE_URL: "not a url",
      })
    ).toEqual({
      authorizationUrl: GOOGLE_AUTH_ENDPOINT,
      tokenUrl: GOOGLE_TOKEN_ENDPOINT,
    });
  });

  test("builds redirect_uri from APP_ORIGIN or the request origin", () => {
    expect(
      buildGoogleRedirectUri(
        { APP_ORIGIN: "https://app.example.com/" },
        "https://api.example.com/api/auth/google/start"
      )
    ).toBe(`https://app.example.com${GOOGLE_CALLBACK_PATH}`);
    expect(
      buildGoogleRedirectUri(
        { APP_ORIGIN: "not a url" },
        "http://localhost:5173/api/auth/google/start"
      )
    ).toBe(`http://localhost:5173${GOOGLE_CALLBACK_PATH}`);
    expect(
      buildGoogleRedirectUri(
        {},
        "https://excalidraw-demo.owner.workers.dev/api/auth/google/start"
      )
    ).toBe(
      `https://excalidraw-demo.owner.workers.dev${GOOGLE_CALLBACK_PATH}`
    );
  });

  test("builds the authorization URL with every required parameter", () => {
    const url = new URL(
      buildGoogleAuthorizationUrl({
        endpoints: resolveGoogleEndpoints({}),
        clientId: "client-id.apps.googleusercontent.com",
        redirectUri: "https://app.example.com/api/auth/google/callback",
        state: STATE_A,
        codeChallenge: "challenge",
      })
    );
    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTH_ENDPOINT);
    expect(url.searchParams.get("client_id")).toBe(
      "client-id.apps.googleusercontent.com"
    );
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/auth/google/callback"
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("state")).toBe(STATE_A);
    expect(url.searchParams.get("code_challenge")).toBe("challenge");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBe("select_account");
  });
});

describe("PKCE and OAuth state generation", () => {
  test("matches the RFC 7636 Appendix B S256 test vector", async () => {
    expect(
      await computePkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
    ).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  test("generates 32-byte base64url state and verifier values", async () => {
    const bytes = new Uint8Array(32).fill(0);
    const pair = await generatePkcePair(() => bytes);
    expect(pair.codeVerifier).toBe("A".repeat(43));
    expect(pair.codeChallenge).toBe(await computePkceChallenge("A".repeat(43)));
    expect(generateOAuthState(() => bytes)).toBe("A".repeat(43));

    const randomPair = await generatePkcePair();
    expect(randomPair.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomPair.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomPair.codeChallenge).not.toBe(randomPair.codeVerifier);
    expect(generateOAuthState()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("OAuth state cookie token", () => {
  test("signs and verifies the payload", async () => {
    const payload = validPayload();
    const token = await signOAuthState(payload, CLIENT_SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(await verifyOAuthState(token, CLIENT_SECRET, NOW)).toEqual(payload);
  });

  test("rejects tampered payloads, signatures, and the wrong secret", async () => {
    const payload = validPayload();
    const token = await signOAuthState(payload, CLIENT_SECRET);
    const [encoded, signature] = token.split(".");

    const otherEncoded = b64url(
      JSON.stringify({ ...payload, next: "/evil" })
    );
    expect(
      await verifyOAuthState(`${otherEncoded}.${signature}`, CLIENT_SECRET, NOW)
    ).toBeNull();

    const flippedSignature = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    expect(
      await verifyOAuthState(`${encoded}.${flippedSignature}`, CLIENT_SECRET, NOW)
    ).toBeNull();

    expect(await verifyOAuthState(token, "other-secret", NOW)).toBeNull();
    expect(await verifyOAuthState(`${encoded}.`, CLIENT_SECRET, NOW)).toBeNull();
    expect(await verifyOAuthState(`${encoded}`, CLIENT_SECRET, NOW)).toBeNull();
    expect(await verifyOAuthState(`x.${token}`, CLIENT_SECRET, NOW)).toBeNull();
    expect(await verifyOAuthState("not-a-token", CLIENT_SECRET, NOW)).toBeNull();
    expect(await verifyOAuthState(null, CLIENT_SECRET, NOW)).toBeNull();
  });

  test("rejects expired and malformed payloads", async () => {
    const expired = validPayload({ exp: NOW });
    expect(
      await verifyOAuthState(
        await signOAuthState(expired, CLIENT_SECRET),
        CLIENT_SECRET,
        NOW
      )
    ).toBeNull();
    const notYetExpired = validPayload({ exp: NOW + 1 });
    expect(
      await verifyOAuthState(
        await signOAuthState(notYetExpired, CLIENT_SECRET),
        CLIENT_SECRET,
        NOW
      )
    ).toEqual(notYetExpired);

    for (const malformed of [
      { ...validPayload(), state: "short" },
      { ...validPayload(), codeVerifier: "short" },
      { ...validPayload(), next: "" },
      { ...validPayload(), next: 42 },
      { ...validPayload(), exp: "soon" },
      { ...validPayload(), exp: Number.NaN },
    ]) {
      const token = await signOAuthState(
        malformed as unknown as OAuthStatePayload,
        CLIENT_SECRET
      );
      expect(await verifyOAuthState(token, CLIENT_SECRET, NOW)).toBeNull();
    }

    const nonObject = b64url("[1,2,3]");
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(`exr-google-oauth-state:v1:${CLIENT_SECRET}`),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = Buffer.from(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(nonObject))
    ).toString("base64url");
    expect(
      await verifyOAuthState(`${nonObject}.${signature}`, CLIENT_SECRET, NOW)
    ).toBeNull();
  });

  test("constant-time compares fixed-format state values", () => {
    expect(matchesOAuthState(STATE_A, STATE_A)).toBe(true);
    expect(matchesOAuthState(STATE_A, "B".repeat(43))).toBe(false);
    expect(matchesOAuthState(STATE_A, "short")).toBe(false);
    expect(matchesOAuthState(STATE_A, null)).toBe(false);
    expect(matchesOAuthState("short", "short")).toBe(false);
  });

  test("builds and parses HttpOnly state cookies mirroring session cookie rules", async () => {
    const token = await signOAuthState(validPayload(), CLIENT_SECRET);
    const local = buildOAuthStateCookie(token, "http://localhost:5173/api/auth/google/start");
    expect(local).toBe(
      `${GOOGLE_OAUTH_STATE_COOKIE}=${token}; Path=${GOOGLE_OAUTH_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=600`
    );
    expect(parseOAuthStateCookie(`theme=dark; ${local.split(";")[0]}`)).toBe(
      token
    );
    expect(parseOAuthStateCookie("theme=dark")).toBeNull();

    const secure = buildOAuthStateCookie(
      token,
      "https://excalidraw.owner.workers.dev/api/auth/google/start"
    );
    expect(secure).toContain("; Secure");
    expect(
      buildOAuthStateCookie(token, "http://127.0.0.1:8787/api/auth/google/start")
    ).not.toContain("Secur");
    expect(
      buildOAuthStateCookie(token, "http://localhost:5173/api/auth/google/start")
    ).not.toContain("Secur");

    const clearedLocal = buildClearOAuthStateCookie(
      "http://127.0.0.1:8787/api/auth/google/callback"
    );
    expect(clearedLocal).toContain(`${GOOGLE_OAUTH_STATE_COOKIE}=;`);
    expect(clearedLocal).toContain(`Path=${GOOGLE_OAUTH_STATE_COOKIE_PATH}`);
    expect(clearedLocal).toContain("HttpOnly");
    expect(clearedLocal).toContain("SameSite=Lax");
    expect(clearedLocal).toContain("Max-Age=0");
    expect(clearedLocal).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(clearedLocal).not.toContain("Secure");
    expect(
      buildClearOAuthStateCookie(
        "https://app.example.com/api/auth/google/callback"
      )
    ).toContain("; Secure");
  });
});

describe("Google token exchange", () => {
  test("POSTs a form-encoded code exchange and returns id_token", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const result = await exchangeGoogleAuthorizationCode({
      endpoints: {
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
      },
      code: "auth-code",
      clientId: "client-id",
      clientSecret: "client-secret",
      redirectUri: "https://app.example.com/api/auth/google/callback",
      codeVerifier: VERIFIER_A,
      fetchImpl: async (url, init) => {
        calls.push({ url, init: init ?? {} });
        return new Response(JSON.stringify({ id_token: "a.b.c" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    expect(result).toEqual({ ok: true, idToken: "a.b.c" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(calls[0].init.method).toBe("POST");
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("Content-Type")).toBe("application/x-www-form-urlencoded");
    expect(headers.get("Accept")).toBe("application/json");
    const body = new URLSearchParams(String(calls[0].init.body));
    expect(body.get("code")).toBe("auth-code");
    expect(body.get("client_id")).toBe("client-id");
    expect(body.get("client_secret")).toBe("client-secret");
    expect(body.get("redirect_uri")).toBe(
      "https://app.example.com/api/auth/google/callback"
    );
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code_verifier")).toBe(VERIFIER_A);
  });

  test("reports HTTP, network, and malformed responses", async () => {
    const base = {
      endpoints: resolveGoogleEndpoints({}),
      code: "code",
      clientId: "client-id",
      clientSecret: "secret",
      redirectUri: "https://app.example.com/api/auth/google/callback",
      codeVerifier: VERIFIER_A,
    };
    expect(
      await exchangeGoogleAuthorizationCode({
        ...base,
        fetchImpl: async () => new Response("bad", { status: 400 }),
      })
    ).toEqual({ ok: false, reason: "http", status: 400 });
    expect(
      await exchangeGoogleAuthorizationCode({
        ...base,
        fetchImpl: async () => {
          throw new Error("offline");
        },
      })
    ).toEqual({ ok: false, reason: "network", status: null });
    expect(
      await exchangeGoogleAuthorizationCode({
        ...base,
        fetchImpl: async () => new Response("not json", { status: 200 }),
      })
    ).toEqual({ ok: false, reason: "invalid_response", status: 200 });
    expect(
      await exchangeGoogleAuthorizationCode({
        ...base,
        fetchImpl: async () =>
          new Response(JSON.stringify({ access_token: "x" }), { status: 200 }),
      })
    ).toEqual({ ok: false, reason: "invalid_response", status: 200 });
    expect(
      await exchangeGoogleAuthorizationCode({
        ...base,
        fetchImpl: async () =>
          new Response(JSON.stringify({ id_token: 42 }), { status: 200 }),
      })
    ).toEqual({ ok: false, reason: "invalid_response", status: 200 });
  });
});

describe("Google id_token validation", () => {
  const clientId = "client-id.apps.googleusercontent.com";

  test("decodes JWT payloads and rejects malformed tokens", () => {
    expect(decodeGoogleIdTokenPayload(makeIdToken({ hello: "world" }))).toEqual({
      hello: "world",
    });
    for (const bad of [
      "",
      "only-one-part",
      "two.parts",
      "a.b.c.d",
      `.${b64url("{}")}.sig`,
      `header..sig`,
      `header.!!!.sig`,
      `header.${b64url("not json")}.sig`,
    ]) {
      expect(decodeGoogleIdTokenPayload(bad)).toBeNull();
    }
  });

  test("accepts valid claims and normalizes email and display name", () => {
    for (const iss of ["https://accounts.google.com", "accounts.google.com"]) {
      const result = validateGoogleIdTokenClaims(
        baseClaims({ iss }),
        { clientId, nowMs: NOW }
      );
      expect(result).toEqual({
        ok: true,
        claims: {
          subject: "1234567890",
          email: "ada@example.com",
          displayName: "Ada Lovelace",
        },
      });
    }
    expect(
      verifyGoogleIdToken(makeIdToken(baseClaims()), { clientId, nowMs: NOW })
    ).toMatchObject({ ok: true });
  });

  test("rejects wrong issuer, audience, expiry, unverified email, and malformed claims", () => {
    const cases: Array<[unknown, string]> = [
      [null, "malformed"],
      ["string", "malformed"],
      [[], "malformed"],
      [baseClaims({ iss: "https://evil.example" }), "issuer"],
      [baseClaims({ iss: undefined }), "issuer"],
      [baseClaims({ aud: "other-client" }), "audience"],
      [baseClaims({ aud: [clientId] }), "audience"],
      [baseClaims({ exp: Math.floor(NOW / 1000) }), "expired"],
      [baseClaims({ exp: Math.floor(NOW / 1000) - 10 }), "expired"],
      [baseClaims({ exp: "soon" }), "malformed"],
      [baseClaims({ exp: undefined }), "malformed"],
      [baseClaims({ email_verified: false }), "email_unverified"],
      [baseClaims({ email_verified: "true" }), "email_unverified"],
      [baseClaims({ email_verified: undefined }), "email_unverified"],
      [baseClaims({ email: "not-an-email" }), "email"],
      [baseClaims({ email: undefined }), "email"],
      [baseClaims({ sub: "" }), "subject"],
      [baseClaims({ sub: "   " }), "subject"],
      [baseClaims({ sub: 12345 }), "subject"],
      [baseClaims({ sub: "x".repeat(256) }), "subject"],
    ];
    for (const [payload, reason] of cases) {
      expect(
        validateGoogleIdTokenClaims(payload, { clientId, nowMs: NOW })
      ).toEqual({ ok: false, reason: reason as never });
    }
    expect(
      verifyGoogleIdToken("malformed", { clientId, nowMs: NOW })
    ).toEqual({ ok: false, reason: "malformed" });
  });

  test("trims, caps, and sanitizes the Google name claim", () => {
    expect(normalizeGoogleDisplayName("  Ada Lovelace  ")).toBe("Ada Lovelace");
    expect(normalizeGoogleDisplayName("")).toBeNull();
    expect(normalizeGoogleDisplayName("   ")).toBeNull();
    expect(normalizeGoogleDisplayName(42)).toBeNull();
    expect(normalizeGoogleDisplayName(null)).toBeNull();
    expect(normalizeGoogleDisplayName("bad\u0007name")).toBeNull();
    expect(normalizeGoogleDisplayName("a".repeat(64))).toBe("a".repeat(64));
    expect(normalizeGoogleDisplayName(`  ${"b".repeat(80)}  `)).toBe(
      "b".repeat(64)
    );
    expect(
      validateGoogleIdTokenClaims(baseClaims({ name: `  ${"c".repeat(70)} ` }), {
        clientId,
        nowMs: NOW,
      })
    ).toMatchObject({
      ok: true,
      claims: { displayName: "c".repeat(64) },
    });
    expect(
      validateGoogleIdTokenClaims(baseClaims({ name: undefined }), {
        clientId,
        nowMs: NOW,
      })
    ).toMatchObject({ ok: true, claims: { displayName: null } });
  });
});
