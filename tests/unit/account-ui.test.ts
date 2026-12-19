import { describe, expect, test } from "bun:test";
import { AccountApiError, type DashboardRoom } from "../../src/react-app/account-api";
import {
  dashboardRoomLabel,
  filterDashboardRooms,
  formatRetrySeconds,
  groupDashboardRooms,
  isSafeDevLink,
  loginErrorMessage,
  mapAccountErrorMessage,
  mapMagicLinkError,
  remainingRetrySeconds,
  sanitizeNextPath,
  sortDashboardRooms,
  validateEmailInput,
} from "../../src/react-app/account-ui";

const room = (overrides: Partial<DashboardRoom>): DashboardRoom => ({
  roomId: "room",
  name: null,
  role: "member",
  createdAt: null,
  lastOpenedAt: null,
  pinned: false,
  ...overrides,
});

describe("sanitizeNextPath", () => {
  test("keeps same-origin absolute paths with queries", () => {
    expect(sanitizeNextPath("/dashboard")).toBe("/dashboard");
    expect(sanitizeNextPath("/excalidraw/abc%20def")).toBe("/excalidraw/abc%20def");
    expect(sanitizeNextPath("/excalidraw/room?x=1#y")).toBe("/excalidraw/room?x=1#y");
    expect(sanitizeNextPath("  /dashboard  ")).toBe("/dashboard");
  });

  test("rejects off-site, malformed, and loop targets", () => {
    for (const bad of [
      undefined,
      null,
      42,
      "",
      "dashboard",
      "https://evil.example.com/dashboard",
      "//evil.example.com",
      "/\\evil.example.com",
      "javascript:alert(1)",
      "/dashboard\n",
      "/login",
      "/login?next=/dashboard",
      "/login#x",
    ]) {
      expect(sanitizeNextPath(bad)).toBe("/dashboard");
    }
    expect(sanitizeNextPath("https://evil.example.com", "/")).toBe("/");
  });
});

describe("validateEmailInput", () => {
  test("accepts trimmed valid emails and rejects blanks or malformed input", () => {
    expect(validateEmailInput("  ada@example.com ")).toEqual({
      ok: true,
      email: "ada@example.com",
    });
    expect(validateEmailInput("")).toEqual({
      ok: false,
      error: "Enter your email address.",
    });
    expect(validateEmailInput("   ")).toEqual({
      ok: false,
      error: "Enter your email address.",
    });
    for (const bad of ["ada", "ada@", "@example.com", "ada@example", "a b@c.d", `${"a".repeat(250)}@b.co`]) {
      const result = validateEmailInput(bad);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("Enter a valid email address.");
      }
    }
  });
});

describe("isSafeDevLink", () => {
  test("allows same-origin paths and http(s) URLs only", () => {
    expect(isSafeDevLink("/api/auth/verify?token=abc&next=%2Fdashboard")).toBe(true);
    expect(isSafeDevLink("http://localhost:5173/api/auth/verify?token=abc")).toBe(true);
    expect(isSafeDevLink("https://app.example.com/verify")).toBe(true);
    for (const bad of [
      null,
      "",
      "   ",
      "//evil.example.com",
      "/\\evil.example.com",
      "javascript:alert(1)",
      "data:text/html,hi",
      "/api/auth/verify?token=a b",
      "ftp://example.com/x",
    ]) {
      expect(isSafeDevLink(bad)).toBe(false);
    }
  });
});

describe("login page error alerts", () => {
  test("maps known ?error= values to friendly copy and ignores others", () => {
    expect(loginErrorMessage("link_expired")).toBe(
      "That sign-in link has expired or was already used. Request a new one below."
    );
    expect(loginErrorMessage("google_failed")).toBe(
      "Google sign-in didn't complete. Please try again."
    );
    expect(loginErrorMessage("google_cancelled")).toBe(
      "Google sign-in was cancelled. Please try again."
    );
    for (const unknown of [undefined, null, "", "nope", 42]) {
      expect(loginErrorMessage(unknown)).toBeNull();
    }
  });
});

describe("retry-after helpers", () => {
  test("formats milliseconds into rounded-up seconds", () => {
    expect(formatRetrySeconds(undefined)).toBeNull();
    expect(formatRetrySeconds(0)).toBeNull();
    expect(formatRetrySeconds(-5)).toBeNull();
    expect(formatRetrySeconds(Number.NaN)).toBeNull();
    expect(formatRetrySeconds(1)).toBe(1);
    expect(formatRetrySeconds(1_200)).toBe(2);
    expect(formatRetrySeconds(120_000)).toBe(120);
  });

  test("computes remaining seconds until a deadline", () => {
    expect(remainingRetrySeconds(10_000, 0)).toBe(10);
    expect(remainingRetrySeconds(10_000, 9_100)).toBe(1);
    expect(remainingRetrySeconds(10_000, 10_000)).toBe(0);
    expect(remainingRetrySeconds(10_000, 20_000)).toBe(0);
  });
});

describe("error mapping", () => {
  const apiError = (code: string, extra: Record<string, unknown> = {}) =>
    new AccountApiError("server message", { code, status: 400, ...extra });

  test("maps magic-link failures with rate-limit seconds", () => {
    expect(mapMagicLinkError(apiError("INVALID_EMAIL"))).toEqual({
      message: "Enter a valid email address.",
      retryAfterSeconds: null,
    });
    expect(mapMagicLinkError(apiError("RATE_LIMITED", { retryAfterMs: 45_500 }))).toEqual({
      message: "Too many sign-in attempts. Try again in 46s.",
      retryAfterSeconds: 46,
    });
    expect(mapMagicLinkError(apiError("RATE_LIMITED"))).toEqual({
      message: "Too many sign-in attempts. Try again later.",
      retryAfterSeconds: null,
    });
    expect(mapMagicLinkError(apiError("EMAIL_SEND_FAILED")).message).toContain(
      "couldn't send"
    );
    expect(mapMagicLinkError(apiError("ACCOUNTS_DISABLED")).message).toBe(
      "Accounts aren't enabled on this server."
    );
    expect(mapMagicLinkError(apiError("NETWORK_ERROR")).message).toContain(
      "Couldn't reach the server"
    );
    expect(mapMagicLinkError(apiError("WHATEVER")).message).toBe("server message");
    expect(mapMagicLinkError(new Error("boom")).message).toBe(
      "Something went wrong. Please try again."
    );
  });

  test("maps account and dashboard failures with fallbacks", () => {
    expect(mapAccountErrorMessage(apiError("UNAUTHENTICATED"))).toContain(
      "session has expired"
    );
    expect(mapAccountErrorMessage(apiError("ROOM_ALREADY_OWNED"))).toContain(
      "already owned"
    );
    expect(mapAccountErrorMessage(apiError("NOT_ROOM_OWNER"))).toContain(
      "owner"
    );
    expect(mapAccountErrorMessage(apiError("ROOM_NOT_FOUND"))).toContain(
      "isn't on your dashboard"
    );
    expect(mapAccountErrorMessage(apiError("PERSISTENCE_FAILED"))).toContain(
      "server"
    );
    expect(mapAccountErrorMessage(apiError("ORIGIN_NOT_ALLOWED"))).toContain(
      "wasn't allowed"
    );
    expect(
      mapAccountErrorMessage(apiError("RATE_LIMITED", { retryAfterMs: 5_000 }))
    ).toBe("Too many requests. Try again in 5s.");
    expect(mapAccountErrorMessage(apiError("INVALID_ROOM_ID"))).toContain(
      "isn't valid"
    );
    expect(mapAccountErrorMessage(new Error("boom"), "Fallback copy")).toBe(
      "Fallback copy"
    );
    expect(mapAccountErrorMessage(apiError("UNKNOWN"), "Fallback copy")).toBe(
      "server message"
    );
  });
});

describe("dashboard room ordering and filtering", () => {
  const rooms: DashboardRoom[] = [
    room({ roomId: "unpinned-old", lastOpenedAt: 100, createdAt: 10 }),
    room({ roomId: "pinned-b", name: "Beta board", pinned: true, lastOpenedAt: 50, createdAt: 20 }),
    room({ roomId: "unpinned-never", lastOpenedAt: null, createdAt: 500 }),
    room({ roomId: "pinned-a", name: "Alpha board", pinned: true, lastOpenedAt: 300, createdAt: 1 }),
    room({ roomId: "unpinned-new", lastOpenedAt: 200, createdAt: 5 }),
  ];

  test("sorts pinned first, then lastOpenedAt desc, then createdAt desc, nulls last", () => {
    expect(sortDashboardRooms(rooms).map((entry) => entry.roomId)).toEqual([
      "pinned-a",
      "pinned-b",
      "unpinned-new",
      "unpinned-old",
      "unpinned-never",
    ]);
    expect(
      sortDashboardRooms([
        room({ roomId: "never-created", lastOpenedAt: null, createdAt: null }),
        room({ roomId: "never-opened-created", lastOpenedAt: null, createdAt: 10 }),
      ]).map((entry) => entry.roomId)
    ).toEqual(["never-opened-created", "never-created"]);
  });

  test("filters by name or room id, case-insensitively, after sorting", () => {
    expect(filterDashboardRooms(rooms, "").map((entry) => entry.roomId)).toEqual(
      sortDashboardRooms(rooms).map((entry) => entry.roomId)
    );
    expect(filterDashboardRooms(rooms, "  BOARD ").map((entry) => entry.roomId)).toEqual([
      "pinned-a",
      "pinned-b",
    ]);
    expect(filterDashboardRooms(rooms, "UNPINNED").map((entry) => entry.roomId)).toEqual([
      "unpinned-new",
      "unpinned-old",
      "unpinned-never",
    ]);
    expect(filterDashboardRooms(rooms, "zzz")).toEqual([]);
  });

  test("groups pinned and unpinned rooms and falls back to the room id label", () => {
    const groups = groupDashboardRooms(rooms);
    expect(groups.pinned.map((entry) => entry.roomId)).toEqual([
      "pinned-a",
      "pinned-b",
    ]);
    expect(groups.unpinned.map((entry) => entry.roomId)).toEqual([
      "unpinned-new",
      "unpinned-old",
      "unpinned-never",
    ]);
    expect(dashboardRoomLabel({ name: "Alpha", roomId: "room-1" })).toBe("Alpha");
    expect(dashboardRoomLabel({ name: null, roomId: "room-1" })).toBe("room-1");
  });
});
