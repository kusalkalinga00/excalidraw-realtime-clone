import { describe, expect, test } from "bun:test";
import {
  CURSOR_COLOR_PALETTE,
  DISPLAY_NAME_CHANGE_EVENT,
  DISPLAY_NAME_MAX_LENGTH,
  DISPLAY_NAME_STORAGE_KEY,
  getCursorColor,
  getDisplayName,
  getGuestDisplayName,
  getRemoteCollaboratorProfile,
  setDisplayName,
  validateDisplayName,
} from "../../src/react-app/presence";

describe("presence helpers", () => {
  test("derives a deterministic friendly guest name from a user id", () => {
    const name = getGuestDisplayName("u-abc123");
    expect(name).toMatch(/^Guest [0-9A-F]{4}$/);
    expect(getGuestDisplayName("u-abc123")).toBe(name);
    expect(getGuestDisplayName("u-different")).not.toBe(name);
  });

  test("handles blank or unusual user ids without throwing", () => {
    expect(getGuestDisplayName("")).toMatch(/^Guest [0-9A-F]{4}$/);
    expect(getGuestDisplayName("   ")).toBe(getGuestDisplayName(""));
    expect(getGuestDisplayName("room/user ✨")).toMatch(/^Guest [0-9A-F]{4}$/);
  });

  test("assigns a deterministic palette color", () => {
    const color = getCursorColor("u-abc123");
    expect(CURSOR_COLOR_PALETTE).toContainEqual(color);
    expect(getCursorColor("u-abc123")).toBe(color);
    expect(getCursorColor("")).toMatchObject({
      background: expect.any(String),
      stroke: expect.any(String),
    });
  });

  test("produces collaborator profile with id, username, and color", () => {
    const profile = getRemoteCollaboratorProfile("u-abc123");
    expect(profile).toEqual({
      id: "u-abc123",
      username: getGuestDisplayName("u-abc123"),
      color: getCursorColor("u-abc123"),
    });
  });

  test("spreads distinct user ids across more than one palette entry", () => {
    const colors = new Set(
      Array.from({ length: 20 }, (_, index) =>
        JSON.stringify(getCursorColor(`u-seed-${index}`))
      )
    );
    expect(colors.size).toBeGreaterThan(1);
  });

  test("uses a valid supplied username and falls back to Guest otherwise", () => {
    expect(getRemoteCollaboratorProfile("u-1", "  Alice  ")).toEqual({
      id: "u-1",
      username: "Alice",
      color: getCursorColor("u-1"),
    });
    expect(getRemoteCollaboratorProfile("u-1", "   ").username).toBe(
      getGuestDisplayName("u-1")
    );
    expect(getRemoteCollaboratorProfile("u-1", "bad\nname").username).toBe(
      getGuestDisplayName("u-1")
    );
    expect(getRemoteCollaboratorProfile("u-1", null).username).toBe(
      getGuestDisplayName("u-1")
    );
    expect(
      getRemoteCollaboratorProfile("u-1", "a".repeat(65)).username
    ).toBe(getGuestDisplayName("u-1"));
  });
});

const createMemoryStorage = (): Storage => {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => Array.from(items.keys())[index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
};

const withStorage = (
  storage: Storage | (() => never),
  run: () => void
): void => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: typeof storage === "function" ? storage : () => storage,
  });
  try {
    run();
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "localStorage", original);
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  }
};

describe("display name validation", () => {
  test("trims valid names and normalizes blank input to null", () => {
    expect(validateDisplayName("  Alice  ")).toEqual({
      ok: true,
      name: "Alice",
    });
    expect(validateDisplayName("")).toEqual({ ok: true, name: null });
    expect(validateDisplayName("   ")).toEqual({ ok: true, name: null });
    expect(validateDisplayName(null)).toEqual({ ok: true, name: null });
    expect(validateDisplayName(undefined)).toEqual({ ok: true, name: null });
    const maxName = "a".repeat(DISPLAY_NAME_MAX_LENGTH);
    expect(validateDisplayName(` ${maxName} `)).toEqual({
      ok: true,
      name: maxName,
    });
  });

  test("rejects oversized, control-character, and non-string input", () => {
    for (const input of [
      "a".repeat(DISPLAY_NAME_MAX_LENGTH + 1),
      "Alice\nBob",
      "Alice\u0000",
      "tab\there",
      "del\u007f",
      "c1\u0085",
      123,
      { name: "Alice" },
      ["Alice"],
    ]) {
      const result = validateDisplayName(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("display name storage", () => {
  test("persists trimmed names and clears on null or blank", () => {
    const storage = createMemoryStorage();
    withStorage(storage, () => {
      setDisplayName("  Alice  ");
      expect(storage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe("Alice");
      expect(getDisplayName()).toBe("Alice");

      setDisplayName("Bob");
      expect(getDisplayName()).toBe("Bob");

      setDisplayName(null);
      expect(storage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBeNull();
      expect(getDisplayName()).toBeNull();

      setDisplayName("Carol");
      setDisplayName("   ");
      expect(storage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBeNull();
    });
  });

  test("ignores invalid names without throwing or clobbering stored data", () => {
    const storage = createMemoryStorage();
    withStorage(storage, () => {
      setDisplayName("Alice");
      setDisplayName("a".repeat(DISPLAY_NAME_MAX_LENGTH + 1));
      setDisplayName("bad\nname");
      expect(getDisplayName()).toBe("Alice");
      expect(storage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe("Alice");
    });
  });

  test("returns null for missing or corrupt stored values", () => {
    const storage = createMemoryStorage();
    withStorage(storage, () => {
      expect(getDisplayName()).toBeNull();
      storage.setItem(DISPLAY_NAME_STORAGE_KEY, "  Trimmed  ");
      expect(getDisplayName()).toBe("Trimmed");
      storage.setItem(DISPLAY_NAME_STORAGE_KEY, "   ");
      expect(getDisplayName()).toBeNull();
      storage.setItem(
        DISPLAY_NAME_STORAGE_KEY,
        "a".repeat(DISPLAY_NAME_MAX_LENGTH + 1)
      );
      expect(getDisplayName()).toBeNull();
      storage.setItem(DISPLAY_NAME_STORAGE_KEY, "bad\u0000name");
      expect(getDisplayName()).toBeNull();
    });
  });

  test("handles unavailable and throwing storage safely", () => {
    withStorage(
      () => {
        throw new Error("storage blocked");
      },
      () => {
        expect(getDisplayName()).toBeNull();
        expect(() => setDisplayName("Alice")).not.toThrow();
        expect(() => setDisplayName(null)).not.toThrow();
      }
    );

    const throwing = createMemoryStorage();
    throwing.setItem = () => {
      throw new Error("quota exceeded");
    };
    throwing.getItem = () => {
      throw new Error("storage blocked");
    };
    withStorage(throwing, () => {
      expect(getDisplayName()).toBeNull();
      expect(() => setDisplayName("Alice")).not.toThrow();
      expect(() => setDisplayName(null)).not.toThrow();
    });
  });

  test("emits a change event even when storage is unavailable", () => {
    const events: Array<{ type: string; detail: unknown }> = [];
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const originalCustomEvent = Object.getOwnPropertyDescriptor(
      globalThis,
      "CustomEvent"
    );
    class TestCustomEvent {
      readonly type: string;
      readonly detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    }
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        dispatchEvent: (event: { type: string; detail: unknown }) => {
          events.push(event);
          return true;
        },
      },
    });
    Object.defineProperty(globalThis, "CustomEvent", {
      configurable: true,
      value: TestCustomEvent,
    });
    try {
      withStorage(
        () => {
          throw new Error("storage blocked");
        },
        () => {
          setDisplayName("  Alice  ");
          setDisplayName("bad\nname");
          setDisplayName(null);
        }
      );
    } finally {
      if (originalWindow) {
        Object.defineProperty(globalThis, "window", originalWindow);
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
      if (originalCustomEvent) {
        Object.defineProperty(globalThis, "CustomEvent", originalCustomEvent);
      } else {
        delete (globalThis as { CustomEvent?: unknown }).CustomEvent;
      }
    }
    expect(events).toEqual([
      {
        type: DISPLAY_NAME_CHANGE_EVENT,
        detail: { name: "Alice" },
      },
      {
        type: DISPLAY_NAME_CHANGE_EVENT,
        detail: { name: null },
      },
    ]);
  });
});
