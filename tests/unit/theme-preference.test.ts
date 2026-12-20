import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_PREFERENCE_STORAGE_KEY,
  isThemePreference,
  parseThemePreference,
  readStoredThemePreference,
  resolveTheme,
  subscribeToSystemTheme,
  writeStoredThemePreference,
  type Theme,
} from "../../src/react-app/theme-context";

class MemoryStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage"
);
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "window"
);

const restoreGlobal = (
  key: "localStorage" | "window",
  descriptor: PropertyDescriptor | undefined
): void => {
  if (descriptor) {
    Object.defineProperty(globalThis, key, descriptor);
  } else {
    delete (globalThis as Record<string, unknown>)[key];
  }
};

afterEach(() => {
  restoreGlobal("localStorage", originalLocalStorageDescriptor);
  restoreGlobal("window", originalWindowDescriptor);
});

describe("theme preference resolution", () => {
  test("system preference follows the OS theme", () => {
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("system", "dark")).toBe("dark");
  });

  test("explicit preferences ignore the OS theme", () => {
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
  });

  test("only valid light/dark/system values are accepted", () => {
    expect(isThemePreference("light")).toBe(true);
    expect(isThemePreference("dark")).toBe(true);
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("auto")).toBe(false);
    expect(isThemePreference("LIGHT")).toBe(false);
    expect(isThemePreference(null)).toBe(false);
    expect(isThemePreference(undefined)).toBe(false);
    expect(DEFAULT_THEME_PREFERENCE).toBe("system");
  });
});

describe("theme preference storage", () => {
  test("persists and restores the preference under excalidraw-theme-preference", () => {
    const storage = new MemoryStorage();
    expect(writeStoredThemePreference("dark", storage)).toBe(true);
    expect(storage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe("dark");
    expect(readStoredThemePreference(storage)).toBe("dark");

    expect(writeStoredThemePreference("light", storage)).toBe(true);
    expect(readStoredThemePreference(storage)).toBe("light");

    expect(writeStoredThemePreference("system", storage)).toBe(true);
    expect(readStoredThemePreference(storage)).toBe("system");
  });

  test("uses globalThis.localStorage by default", () => {
    const storage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    expect(writeStoredThemePreference("dark")).toBe(true);
    expect(storage.getItem("excalidraw-theme-preference")).toBe("dark");
    expect(readStoredThemePreference()).toBe("dark");
  });

  test("missing, empty and invalid stored values fall back to system", () => {
    const storage = new MemoryStorage();
    expect(readStoredThemePreference(storage)).toBe("system");
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference("")).toBe("system");

    for (const invalid of [
      "blue",
      "auto",
      "Dark",
      " light",
      "light ",
      "{}",
      "null",
    ]) {
      storage.setItem(THEME_PREFERENCE_STORAGE_KEY, invalid);
      expect(parseThemePreference(invalid)).toBe("system");
      expect(readStoredThemePreference(storage)).toBe("system");
    }
  });

  test("invalid values are never persisted", () => {
    const storage = new MemoryStorage();
    expect(
      writeStoredThemePreference("sepia" as unknown as Theme, storage)
    ).toBe(false);
    expect(storage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBeNull();
  });

  test("guards unavailable and throwing storage", () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(readStoredThemePreference()).toBe("system");
    expect(writeStoredThemePreference("dark")).toBe(false);

    const throwingStorage = {
      getItem() {
        throw new Error("storage disabled");
      },
      setItem() {
        throw new Error("quota exceeded");
      },
    };
    expect(readStoredThemePreference(throwingStorage)).toBe("system");
    expect(writeStoredThemePreference("dark", throwingStorage)).toBe(false);

    expect(readStoredThemePreference(null)).toBe("system");
    expect(writeStoredThemePreference("dark", null)).toBe(false);
  });
});

describe("system theme changes", () => {
  test("subscribes to prefers-color-scheme and reports changes until unsubscribed", () => {
    let matches = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const media = {
      get matches() {
        return matches;
      },
      addEventListener(_type: string, listener: (event: MediaQueryListEvent) => void) {
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: (event: MediaQueryListEvent) => void) {
        listeners.delete(listener);
      },
    };
    const queries: string[] = [];
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia(query: string) {
          queries.push(query);
          return media;
        },
      },
      configurable: true,
      writable: true,
    });

    const seen: Theme[] = [];
    const unsubscribe = subscribeToSystemTheme((theme) => seen.push(theme));
    expect(queries).toEqual(["(prefers-color-scheme: dark)"]);
    expect(seen).toEqual(["light"]);

    matches = true;
    for (const listener of listeners) {
      listener({ matches } as MediaQueryListEvent);
    }
    expect(seen).toEqual(["light", "dark"]);

    matches = false;
    for (const listener of listeners) {
      listener({ matches } as MediaQueryListEvent);
    }
    expect(seen).toEqual(["light", "dark", "light"]);

    unsubscribe();
    expect(listeners.size).toBe(0);
  });

  test("system changes only affect the resolved theme while preference is system", () => {
    let systemTheme: Theme = "light";
    expect(resolveTheme("system", systemTheme)).toBe("light");
    systemTheme = "dark";
    expect(resolveTheme("system", systemTheme)).toBe("dark");

    expect(resolveTheme("light", systemTheme)).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
  });

  test("is a no-op when matchMedia is unavailable", () => {
    delete (globalThis as { window?: unknown }).window;
    const onChange = () => {
      throw new Error("should not be called");
    };
    const unsubscribe = subscribeToSystemTheme(onChange);
    expect(() => unsubscribe()).not.toThrow();
  });
});
