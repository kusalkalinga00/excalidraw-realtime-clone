import { describe, expect, test } from "bun:test";
import {
  INITIAL_ROOM_ACCESS,
  canEditRoom,
  clearStoredAccessToken,
  getAccessMode,
  getRoomAccessStorageKey,
  getRoomCredential,
  isUsableAccessToken,
  mapAccessErrorMessage,
  readStoredAccessToken,
  resolveServerAccess,
  validateNewPassphraseInput,
  validateUnlockPassphraseInput,
  writeStoredAccessToken,
  type AccessStorageLike,
  type RoomAccessState,
} from "../../src/react-app/room-access";
import {
  PASSPHRASE_MAX_LENGTH,
  PASSPHRASE_MIN_LENGTH,
} from "../../src/types/event.schema";

const createMemoryStorage = (): AccessStorageLike & {
  data: Map<string, string>;
} => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
};

describe("room access state helpers", () => {
  test("checking state is view-only until a snapshot grants editor", () => {
    expect(INITIAL_ROOM_ACCESS).toEqual({
      ready: false,
      protected: true,
      role: "viewer",
    });
    expect(canEditRoom(INITIAL_ROOM_ACCESS)).toBe(false);
    expect(getAccessMode(INITIAL_ROOM_ACCESS)).toBe("viewer");
    expect(
      canEditRoom({ ready: true, protected: true, role: "editor" })
    ).toBe(true);
    expect(
      getAccessMode({ ready: true, protected: true, role: "editor" })
    ).toBe("editor-locked");
    expect(
      getAccessMode({ ready: true, protected: false, role: "editor" })
    ).toBe("editor-open");
    expect(
      getAccessMode({ ready: true, protected: true, role: "viewer" })
    ).toBe("viewer");
  });

  test("open rooms clear tokens and become editor for everyone", () => {
    const resolution = resolveServerAccess(
      { ready: true, protected: true, role: "viewer" },
      { protected: false, role: "viewer" }
    );
    expect(resolution).toEqual({
      next: { ready: true, protected: false, role: "editor" },
      transition: "open",
      clearStoredToken: true,
    });
  });

  test("protected editor auth keeps token and viewer transition is not a downgrade initially", () => {
    expect(
      resolveServerAccess(INITIAL_ROOM_ACCESS, {
        protected: true,
        role: "editor",
      })
    ).toEqual({
      next: { ready: true, protected: true, role: "editor" },
      transition: "editor",
      clearStoredToken: false,
    });
    expect(
      resolveServerAccess(INITIAL_ROOM_ACCESS, {
        protected: true,
        role: "viewer",
      })
    ).toEqual({
      next: { ready: true, protected: true, role: "viewer" },
      transition: "viewer",
      clearStoredToken: false,
    });
  });

  test("owner grants are carried in room access state and cleared by non-owner grants", () => {
    const owner = resolveServerAccess(INITIAL_ROOM_ACCESS, {
      protected: true,
      role: "editor",
      grant: "owner",
    });
    expect(owner).toEqual({
      next: { ready: true, protected: true, role: "editor", owner: true },
      transition: "editor",
      clearStoredToken: false,
    });
    const downgraded = resolveServerAccess(owner.next, {
      protected: true,
      role: "viewer",
      grant: "public",
    });
    expect(downgraded.next).toEqual({
      ready: true,
      protected: true,
      role: "viewer",
    });
  });

  test("editor to protected viewer is an external downgrade that clears the token", () => {
    const current: RoomAccessState = {
      ready: true,
      protected: true,
      role: "editor",
    };
    expect(
      resolveServerAccess(current, { protected: true, role: "viewer" })
    ).toEqual({
      next: { ready: true, protected: true, role: "viewer" },
      transition: "downgrade",
      clearStoredToken: true,
    });
    // Setting a passphrase in an open room also downgrades the current editor.
    expect(
      resolveServerAccess(
        { ready: true, protected: false, role: "editor" },
        { protected: true, role: "viewer" }
      ).transition
    ).toBe("downgrade");
  });
});

describe("room access token storage", () => {
  test("reads/writes/clears per-room tokens and scopes by room id", () => {
    const storage = createMemoryStorage();
    expect(getRoomAccessStorageKey("room/a?b")).toBe(
      "excalidraw-room-access:room/a?b"
    );
    expect(writeStoredAccessToken("room-1", "  secret-1  ", storage)).toBe(true);
    expect(storage.data.get("excalidraw-room-access:room-1")).toBe("secret-1");
    expect(readStoredAccessToken("room-1", storage)).toBe("secret-1");
    expect(readStoredAccessToken("room-2", storage)).toBeNull();

    clearStoredAccessToken("room-1", storage);
    expect(readStoredAccessToken("room-1", storage)).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  test("rejects empty, oversized, control-containing, or malformed stored tokens", () => {
    const storage = createMemoryStorage();
    expect(writeStoredAccessToken("r", "", storage)).toBe(false);
    expect(writeStoredAccessToken("r", "x".repeat(PASSPHRASE_MAX_LENGTH + 1), storage)).toBe(false);
    expect(writeStoredAccessToken("r", "bad\u0000token", storage)).toBe(false);
    expect(readStoredAccessToken("r", storage)).toBeNull();

    storage.setItem(getRoomAccessStorageKey("r"), "   ");
    expect(readStoredAccessToken("r", storage)).toBeNull();
    storage.setItem(getRoomAccessStorageKey("r"), "x".repeat(PASSPHRASE_MAX_LENGTH + 1));
    expect(readStoredAccessToken("r", storage)).toBeNull();
    storage.setItem(getRoomAccessStorageKey("r"), "ok-token");
    expect(readStoredAccessToken("r", storage)).toBe("ok-token");
    expect(isUsableAccessToken("ok-token")).toBe(true);
    expect(isUsableAccessToken(42)).toBe(false);
  });

  test("storage exceptions never throw", () => {
    const throwing: AccessStorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readStoredAccessToken("r", throwing)).toBeNull();
    expect(writeStoredAccessToken("r", "secret-1", throwing)).toBe(false);
    expect(() => clearStoredAccessToken("r", throwing)).not.toThrow();
    expect(readStoredAccessToken("r", null)).toBeNull();
    expect(writeStoredAccessToken("r", "secret-1", null)).toBe(false);
  });
});

describe("room credential resolution", () => {
  test("prefers a stored passphrase and falls back to the stored link token", () => {
    expect(getRoomCredential("passphrase-1", "link-token")).toEqual({
      kind: "passphrase",
      token: "passphrase-1",
    });
    expect(getRoomCredential(null, "link-token")).toEqual({
      kind: "link",
      token: "link-token",
    });
    expect(getRoomCredential("", "link-token")).toEqual({
      kind: "link",
      token: "link-token",
    });
    expect(getRoomCredential(null, null)).toBeNull();
    expect(getRoomCredential(undefined, "")).toBeNull();
  });
});

describe("passphrase validation", () => {
  test("new passphrase trims and enforces 8..128 without control characters", () => {
    expect(validateNewPassphraseInput("  12345678  ")).toEqual({
      ok: true,
      value: "12345678",
    });
    expect(validateNewPassphraseInput("1234567")).toEqual({
      ok: false,
      message: `Passphrase must be at least ${PASSPHRASE_MIN_LENGTH} characters`,
    });
    expect(validateNewPassphraseInput("")).toEqual({
      ok: false,
      message: "Passphrase must not be empty",
    });
    expect(validateNewPassphraseInput("  ")).toEqual({
      ok: false,
      message: "Passphrase must not be empty",
    });
    expect(validateNewPassphraseInput("good\u0001pass")).toEqual({
      ok: false,
      message: "Passphrase must not contain control characters",
    });
    expect(validateNewPassphraseInput("x".repeat(PASSPHRASE_MAX_LENGTH))).toEqual({
      ok: true,
      value: "x".repeat(PASSPHRASE_MAX_LENGTH),
    });
    expect(
      validateNewPassphraseInput("x".repeat(PASSPHRASE_MAX_LENGTH + 1)).ok
    ).toBe(false);
    expect(validateNewPassphraseInput(null).ok).toBe(false);
  });

  test("unlock validation allows non-empty legacy lengths but still caps size", () => {
    expect(validateUnlockPassphraseInput("  abc  ")).toEqual({
      ok: true,
      value: "abc",
    });
    expect(validateUnlockPassphraseInput("   ").ok).toBe(false);
    expect(validateUnlockPassphraseInput("bad\u007f").ok).toBe(false);
    expect(
      validateUnlockPassphraseInput("x".repeat(PASSPHRASE_MAX_LENGTH + 1)).ok
    ).toBe(false);
  });
});

describe("access error mapping", () => {
  test("maps invalid token/rate limit/network without echoing input", () => {
    expect(
      mapAccessErrorMessage({ code: "INVALID_TOKEN" }, "unlock")
    ).toBe("That passphrase is incorrect.");
    expect(
      mapAccessErrorMessage({ code: "INVALID_TOKEN" }, "set")
    ).toContain("no longer valid");
    expect(
      mapAccessErrorMessage({ code: "RATE_LIMITED", retryAfterMs: 2500 }, "unlock")
    ).toBe("Too many attempts. Try again in 3 seconds.");
    expect(
      mapAccessErrorMessage({ status: 429 }, "set")
    ).toBe("Too many attempts. Try again in a minute.");
    expect(mapAccessErrorMessage({ network: true }, "unlock")).toContain(
      "Couldn't reach"
    );
    expect(mapAccessErrorMessage({ status: 500 }, "remove")).toBe(
      "Couldn't remove the passphrase. Try again."
    );
    const message = mapAccessErrorMessage(
      { code: "INVALID_PASSPHRASE", message: "secret-value-here" },
      "unlock"
    );
    expect(message).not.toContain("secret-value-here");
  });
});
