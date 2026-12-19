import { describe, expect, test } from "bun:test";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  isSecureCookieUrl,
  parseCookieHeader,
  parseSessionCookie,
} from "../../src/worker/accounts/cookies";
import {
  buildMagicLinkEmail,
  buildMagicLinkUrl,
  isDevLinksEnabled,
  isEmailConfigured,
  resolveAppOrigin,
  sendResendEmail,
} from "../../src/worker/accounts/email";
import {
  ACCOUNT_TOKEN_LENGTH,
  generateAccountToken,
  generateRoomId,
  generateUserId,
  hashAccountToken,
  isAccountTokenFormat,
  verifyAccountTokenHash,
} from "../../src/worker/accounts/tokens";
import {
  isValidEmail,
  isValidNextPath,
  normalizeEmail,
  sanitizeNextPath,
  validateCreateRoomRequestBody,
  validateDisplayNameValue,
  validateMagicLinkRequestBody,
  validatePinRoomBody,
  validateUpdateMeBody,
} from "../../src/worker/accounts/validation";

describe("account tokens", () => {
  test("generates 43-char base64url tokens and hashes them as SHA-256 hex", async () => {
    const token = generateAccountToken();
    expect(token).toHaveLength(ACCOUNT_TOKEN_LENGTH);
    expect(isAccountTokenFormat(token)).toBe(true);
    expect(isAccountTokenFormat(`${token}x`)).toBe(false);
    expect(isAccountTokenFormat("short")).toBe(false);
    expect(generateAccountToken()).not.toBe(token);

    const hash = await hashAccountToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(await hashAccountToken(token));
    expect(hash).not.toContain(token);
    expect(await verifyAccountTokenHash(token, hash)).toBe(true);
    expect(
      await verifyAccountTokenHash(generateAccountToken(), hash)
    ).toBe(false);
    expect(await verifyAccountTokenHash(token, "not-a-hash")).toBe(false);
  });

  test("supports injected randomness for deterministic tests", () => {
    const bytes = new Uint8Array(32).fill(0);
    expect(generateAccountToken(() => bytes)).toBe("A".repeat(43));
    const id = generateUserId(() => new Uint8Array(16).fill(0));
    expect(id).toBe(`usr_${"A".repeat(22)}`);
  });

  test("generates 12-char alphanumeric room ids with rejection sampling", () => {
    for (let index = 0; index < 20; index += 1) {
      expect(generateRoomId()).toMatch(/^[A-Za-z0-9]{12}$/);
    }
    const batches = [
      // 250 is discarded (>= 248), rest map into the alphabet.
      new Uint8Array([250, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    ];
    let cursor = 0;
    const roomId = generateRoomId(() => batches[cursor++] ?? new Uint8Array(16));
    expect(roomId).toBe("ABCDEFGHIJKL");
    expect(cursor).toBe(1);
  });
});

describe("session cookies", () => {
  const token = generateAccountToken();

  test("Secure flag is off only for http localhost / 127.0.0.1", () => {
    expect(isSecureCookieUrl(new URL("http://localhost:5173"))).toBe(false);
    expect(isSecureCookieUrl(new URL("http://127.0.0.1:8787"))).toBe(false);
    expect(isSecureCookieUrl(new URL("https://localhost:5173"))).toBe(true);
    expect(isSecureCookieUrl(new URL("https://app.example.com"))).toBe(true);
    expect(isSecureCookieUrl(new URL("http://app.example.com"))).toBe(true);
    expect(isSecureCookieUrl(new URL("http://[::1]:5173"))).toBe(true);
  });

  test("builds session and clearing cookies with expected attributes", () => {
    const local = buildSessionCookie(token, "http://localhost:5173/api/auth/verify");
    expect(local).toBe(
      `exr_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}`
    );
    const secure = buildSessionCookie(token, "https://app.example.com/api/auth/verify");
    expect(secure).toBe(
      `exr_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}; Secure`
    );
    const cleared = buildClearSessionCookie("http://127.0.0.1:8787/login");
    expect(cleared).toContain("exr_session=;");
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Path=/");
    expect(cleared).toContain("HttpOnly");
    expect(cleared).toContain("SameSite=Lax");
    expect(cleared).not.toContain("Secure");
    expect(buildClearSessionCookie("https://app.example.com/login")).toContain(
      "Secure"
    );
  });

  test("parses cookies safely and rejects malformed session tokens", () => {
    expect(parseCookieHeader("a=1; exr_session=abc; b=2", "exr_session")).toBe(
      "abc"
    );
    expect(parseCookieHeader(null, "exr_session")).toBeNull();
    expect(parseSessionCookie(`theme=dark; exr_session=${token}`)).toBe(token);
    expect(parseSessionCookie("exr_session=not-a-token")).toBeNull();
    expect(parseSessionCookie("exr_session=")).toBeNull();
  });
});

describe("account email helpers", () => {
  test("resolves the app origin from APP_ORIGIN or the request", () => {
    expect(
      resolveAppOrigin(
        { APP_ORIGIN: "https://app.example.com/some/path" },
        "https://api.example.com/api/auth/magic-link"
      )
    ).toBe("https://app.example.com");
    expect(
      resolveAppOrigin(
        { APP_ORIGIN: "not a url" },
        "http://localhost:5173/api/auth/magic-link"
      )
    ).toBe("http://localhost:5173");
    expect(
      resolveAppOrigin({}, "https://api.example.com/api/auth/magic-link")
    ).toBe("https://api.example.com");
  });

  test("builds the verify URL and email content", () => {
    const url = buildMagicLinkUrl(
      "https://app.example.com/",
      "tok",
      "/excalidraw/room one"
    );
    expect(url).toBe(
      "https://app.example.com/api/auth/verify?token=tok&next=%2Fexcalidraw%2Froom%20one"
    );
    const email = buildMagicLinkEmail(
      "https://app.example.com/api/auth/verify?token=tok&next=%2Fdashboard"
    );
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.text).toContain(
      "https://app.example.com/api/auth/verify?token=tok&next=%2Fdashboard"
    );
    expect(email.html).toContain("&amp;next=");
    expect(email.html).not.toContain("token=tok&next=");
  });

  test("detects dev links and email configuration", () => {
    expect(isDevLinksEnabled({ AUTH_DEV_LINKS: "1" })).toBe(true);
    expect(isDevLinksEnabled({ AUTH_DEV_LINKS: "true" })).toBe(false);
    expect(isDevLinksEnabled({})).toBe(false);
    expect(
      isEmailConfigured({ RESEND_API_KEY: "key", EMAIL_FROM: "a@b.co" })
    ).toBe(true);
    expect(isEmailConfigured({ RESEND_API_KEY: " ", EMAIL_FROM: "a@b.co" })).toBe(
      false
    );
    expect(isEmailConfigured({ RESEND_API_KEY: "key" })).toBe(false);
  });

  test("sends email via Resend HTTP API and reports failures", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const ok = await sendResendEmail({
      apiKey: "re_test",
      from: "login@example.com",
      to: "user@example.com",
      content: { subject: "Sub", html: "<p>hi</p>", text: "hi" },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return new Response("{}", { status: 200 });
      },
    });
    expect(ok).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].init?.method).toBe("POST");
    expect(new Headers(calls[0].init?.headers).get("Authorization")).toBe(
      "Bearer re_test"
    );
    const body = JSON.parse(String(calls[0].init?.body)) as Record<
      string,
      unknown
    >;
    expect(body).toEqual({
      from: "login@example.com",
      to: ["user@example.com"],
      subject: "Sub",
      html: "<p>hi</p>",
      text: "hi",
    });

    const failed = await sendResendEmail({
      apiKey: "k",
      from: "a@b.co",
      to: "c@d.co",
      content: { subject: "s", html: "h", text: "t" },
      fetchImpl: async () => new Response("nope", { status: 422 }),
    });
    expect(failed).toEqual({ ok: false, status: 422 });

    const network = await sendResendEmail({
      apiKey: "k",
      from: "a@b.co",
      to: "c@d.co",
      content: { subject: "s", html: "h", text: "t" },
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    expect(network).toEqual({ ok: false, status: null });
  });
});

describe("account validation", () => {
  test("validates and normalizes emails", () => {
    expect(normalizeEmail(" User@Example.COM ")).toBe("user@example.com");
    expect(isValidEmail("user+tag@sub.example.co")).toBe(true);
    for (const invalid of [
      "",
      "no-at",
      "a@b",
      "a@@b.com",
      "@b.com",
      "a@.com",
      "a@b..com",
      ".a@b.com",
      "a.@b.com",
      "a@b.c",
      "a@b.123",
      "a b@c.com",
      "a@b.com\n",
      `${"a".repeat(65)}@b.com`,
      null,
      42,
    ]) {
      expect(isValidEmail(invalid)).toBe(false);
    }
  });

  test("only allows same-origin paths starting with a single slash", () => {
    expect(isValidNextPath("/dashboard")).toBe(true);
    expect(isValidNextPath("/excalidraw/room?x=1#frag")).toBe(true);
    expect(isValidNextPath("/login?error=link_expired")).toBe(true);
    for (const invalid of [
      "",
      "dashboard",
      "//evil.com",
      "///evil.com",
      "/\\evil.com",
      "\\\\evil.com",
      "https://evil.com/dashboard",
      "http://evil.com",
      "javascript:alert(1)",
      " /dashboard",
      "/dash\nboard",
      "/dash\0board",
      "/a/../b",
      "/%2e%2e/b",
      null,
      123,
    ]) {
      expect(isValidNextPath(invalid)).toBe(false);
    }
    expect(sanitizeNextPath("//evil.com")).toBe("/dashboard");
    expect(sanitizeNextPath("/excalidraw/abc")).toBe("/excalidraw/abc");
    expect(sanitizeNextPath(undefined, "/")).toBe("/");
  });

  test("validates display names with the existing rules", () => {
    expect(validateDisplayNameValue(null)).toEqual({
      ok: true,
      displayName: null,
    });
    expect(validateDisplayNameValue("  Ada Lovelace  ")).toEqual({
      ok: true,
      displayName: "Ada Lovelace",
    });
    expect(validateDisplayNameValue("   ")).toEqual({
      ok: true,
      displayName: null,
    });
    expect(validateDisplayNameValue("a\u0007b").ok).toBe(false);
    expect(validateDisplayNameValue("a".repeat(64)).ok).toBe(true);
    expect(validateDisplayNameValue("a".repeat(65)).ok).toBe(false);
    expect(validateDisplayNameValue(42).ok).toBe(false);
  });

  test("validates magic-link request bodies", () => {
    expect(
      validateMagicLinkRequestBody({
        email: " User@Example.com ",
        next: "/excalidraw/x",
      })
    ).toEqual({ ok: true, email: "user@example.com", next: "/excalidraw/x" });
    expect(validateMagicLinkRequestBody({ email: "a@b.co" })).toEqual({
      ok: true,
      email: "a@b.co",
      next: "/dashboard",
    });
    expect(validateMagicLinkRequestBody(null)).toMatchObject({
      ok: false,
      code: "INVALID_BODY",
    });
    expect(validateMagicLinkRequestBody({ email: "nope" })).toMatchObject({
      ok: false,
      code: "INVALID_EMAIL",
    });
    expect(
      validateMagicLinkRequestBody({ email: "a@b.co", next: "//evil.com" })
    ).toMatchObject({ ok: false, code: "INVALID_BODY" });
  });

  test("validates PATCH /api/me, create-room, and pin bodies", () => {
    expect(validateUpdateMeBody({ displayName: " Ada " })).toEqual({
      ok: true,
      displayName: "Ada",
    });
    expect(validateUpdateMeBody({ displayName: null })).toEqual({
      ok: true,
      displayName: null,
    });
    expect(validateUpdateMeBody({}).ok).toBe(false);
    expect(validateUpdateMeBody({ displayName: 5 }).ok).toBe(false);

    expect(validateCreateRoomRequestBody({})).toEqual({
      ok: true,
      roomId: null,
      nameProvided: false,
      name: null,
    });
    expect(
      validateCreateRoomRequestBody({ roomId: "room-1", name: "  Sketch " })
    ).toEqual({
      ok: true,
      roomId: "room-1",
      nameProvided: true,
      name: "Sketch",
    });
    expect(validateCreateRoomRequestBody({ roomId: "" })).toMatchObject({
      ok: false,
      code: "INVALID_ROOM_ID",
    });
    expect(
      validateCreateRoomRequestBody({ roomId: "x".repeat(257) })
    ).toMatchObject({ ok: false, code: "INVALID_ROOM_ID" });
    expect(
      validateCreateRoomRequestBody({ roomId: 5 })
    ).toMatchObject({ ok: false, code: "INVALID_ROOM_ID" });
    expect(
      validateCreateRoomRequestBody({ name: "bad\nname" })
    ).toMatchObject({ ok: false, code: "INVALID_BODY" });
    expect(
      validateCreateRoomRequestBody({ name: "x".repeat(81) })
    ).toMatchObject({ ok: false, code: "INVALID_BODY" });

    expect(validatePinRoomBody({ pinned: true })).toEqual({
      ok: true,
      pinned: true,
    });
    expect(validatePinRoomBody({ pinned: "yes" }).ok).toBe(false);
    expect(validatePinRoomBody(null).ok).toBe(false);
  });
});
