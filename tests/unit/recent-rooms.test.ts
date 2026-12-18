import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MAX_RECENT_ROOMS,
  RECENT_ROOMS_STORAGE_KEY,
  clearRecentRooms,
  generateRoomId,
  listRecentRooms,
  parseRoomInput,
  recordRecentRoom,
  removeRecentRoom,
} from "../../src/react-app/recent-rooms";

type MemoryStorage = {
  data: Map<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const createMemoryStorage = (): MemoryStorage => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, String(value));
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
};

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage"
);
const originalDateNow = Date.now;

const setLocalStorage = (value: unknown): void => {
  Object.defineProperty(globalThis, "localStorage", {
    value,
    configurable: true,
    writable: true,
  });
};

let storage: MemoryStorage;
let now: number;

const advanceClock = (ms: number): void => {
  now += ms;
};

beforeEach(() => {
  storage = createMemoryStorage();
  setLocalStorage(storage);
  now = 1_000_000;
  Date.now = () => now;
});

afterEach(() => {
  Date.now = originalDateNow;
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(
      globalThis,
      "localStorage",
      originalLocalStorageDescriptor
    );
  } else {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

describe("recent rooms storage", () => {
  test("starts empty and records rooms newest first", () => {
    expect(listRecentRooms()).toEqual([]);

    recordRecentRoom("room-a");
    advanceClock(1000);
    recordRecentRoom("room-b");
    advanceClock(1000);
    recordRecentRoom("room-c");

    expect(listRecentRooms()).toEqual([
      { id: "room-c", name: null, lastVisitedAt: now },
      { id: "room-b", name: null, lastVisitedAt: now - 1000 },
      { id: "room-a", name: null, lastVisitedAt: now - 2000 },
    ]);
  });

  test("upserts an existing room and moves it to the top", () => {
    recordRecentRoom("room-a");
    advanceClock(1000);
    recordRecentRoom("room-b");
    advanceClock(1000);
    recordRecentRoom("room-a");

    expect(listRecentRooms()).toEqual([
      { id: "room-a", name: null, lastVisitedAt: now },
      { id: "room-b", name: null, lastVisitedAt: now - 1000 },
    ]);
  });

  test("keeps the existing name when name is undefined and updates it otherwise", () => {
    recordRecentRoom("room-a", "Team standup");
    expect(listRecentRooms()[0]?.name).toBe("Team standup");

    advanceClock(1000);
    recordRecentRoom("room-a");
    expect(listRecentRooms()[0]?.name).toBe("Team standup");

    advanceClock(1000);
    recordRecentRoom("room-a", "Renamed room");
    expect(listRecentRooms()[0]?.name).toBe("Renamed room");

    advanceClock(1000);
    recordRecentRoom("room-a", null);
    expect(listRecentRooms()[0]?.name).toBeNull();
  });

  test("ignores empty and oversized room ids", () => {
    recordRecentRoom("");
    recordRecentRoom("a".repeat(257));
    expect(listRecentRooms()).toEqual([]);
    expect(storage.data.has(RECENT_ROOMS_STORAGE_KEY)).toBe(false);
  });

  test("caps stored rooms at MAX_RECENT_ROOMS, dropping the oldest", () => {
    for (let index = 0; index < MAX_RECENT_ROOMS + 5; index += 1) {
      recordRecentRoom(`room-${index}`);
      advanceClock(1000);
    }

    const rooms = listRecentRooms();
    expect(rooms).toHaveLength(MAX_RECENT_ROOMS);
    expect(rooms[0]?.id).toBe(`room-${MAX_RECENT_ROOMS + 4}`);
    expect(rooms[rooms.length - 1]?.id).toBe("room-5");
    expect(rooms.some((room) => room.id === "room-0")).toBe(false);

    const stored = JSON.parse(
      storage.data.get(RECENT_ROOMS_STORAGE_KEY) ?? "[]"
    ) as unknown[];
    expect(stored).toHaveLength(MAX_RECENT_ROOMS);
  });

  test("removes a single room and ignores missing ids", () => {
    recordRecentRoom("room-a");
    recordRecentRoom("room-b");
    recordRecentRoom("room-c");

    removeRecentRoom("room-b");
    expect(listRecentRooms().map((room) => room.id)).toEqual([
      "room-c",
      "room-a",
    ]);

    removeRecentRoom("does-not-exist");
    expect(listRecentRooms().map((room) => room.id)).toEqual([
      "room-c",
      "room-a",
    ]);
  });

  test("clearRecentRooms removes stored rooms", () => {
    recordRecentRoom("room-a");
    recordRecentRoom("room-b");

    clearRecentRooms();
    expect(listRecentRooms()).toEqual([]);
    expect(storage.getItem(RECENT_ROOMS_STORAGE_KEY)).toBeNull();
  });
});

describe("corrupt and invalid stored data", () => {
  test("treats invalid JSON and non-array payloads as empty", () => {
    storage.setItem(RECENT_ROOMS_STORAGE_KEY, "{not json");
    expect(listRecentRooms()).toEqual([]);

    storage.setItem(RECENT_ROOMS_STORAGE_KEY, JSON.stringify({ id: "room-a" }));
    expect(listRecentRooms()).toEqual([]);

    storage.setItem(RECENT_ROOMS_STORAGE_KEY, "null");
    expect(listRecentRooms()).toEqual([]);

    storage.setItem(RECENT_ROOMS_STORAGE_KEY, "42");
    expect(listRecentRooms()).toEqual([]);
  });

  test("drops invalid entries and keeps valid ones", () => {
    storage.setItem(
      RECENT_ROOMS_STORAGE_KEY,
      JSON.stringify([
        null,
        "room-a",
        { id: "", name: null, lastVisitedAt: 10 },
        { id: "a".repeat(257), name: null, lastVisitedAt: 10 },
        { id: "missing-name", lastVisitedAt: 10 },
        { id: "bad-name", name: 42, lastVisitedAt: 10 },
        { id: "bad-time", name: null, lastVisitedAt: "yesterday" },
        { id: "negative-time", name: null, lastVisitedAt: -1 },
        { id: "huge-time", name: null, lastVisitedAt: 1e300 },
        { id: "valid-old", name: null, lastVisitedAt: 10 },
        {
          id: "valid-new",
          name: "New room",
          lastVisitedAt: 20,
          extra: "dropped",
        },
      ])
    );

    expect(listRecentRooms()).toEqual([
      { id: "valid-new", name: "New room", lastVisitedAt: 20 },
      { id: "valid-old", name: null, lastVisitedAt: 10 },
    ]);
  });

  test("sorts stored rooms newest first and caps the returned list", () => {
    const entries = Array.from({ length: MAX_RECENT_ROOMS + 5 }, (_, index) => ({
      id: `room-${index}`,
      name: null,
      lastVisitedAt: index,
    }));
    storage.setItem(
      RECENT_ROOMS_STORAGE_KEY,
      JSON.stringify(entries.reverse())
    );

    const rooms = listRecentRooms();
    expect(rooms).toHaveLength(MAX_RECENT_ROOMS);
    expect(rooms[0]?.id).toBe(`room-${MAX_RECENT_ROOMS + 4}`);
    expect(rooms[rooms.length - 1]?.id).toBe("room-5");
  });

  test("deduplicates repeated ids, keeping the newest visit", () => {
    storage.setItem(
      RECENT_ROOMS_STORAGE_KEY,
      JSON.stringify([
        { id: "room-a", name: "Old", lastVisitedAt: 10 },
        { id: "room-b", name: null, lastVisitedAt: 20 },
        { id: "room-a", name: "New", lastVisitedAt: 30 },
      ])
    );

    expect(listRecentRooms()).toEqual([
      { id: "room-a", name: "New", lastVisitedAt: 30 },
      { id: "room-b", name: null, lastVisitedAt: 20 },
    ]);
  });
});

describe("unavailable storage", () => {
  test("returns empty and never throws when the storage getter throws", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage blocked");
      },
    });

    expect(listRecentRooms()).toEqual([]);
    expect(() => recordRecentRoom("room-a")).not.toThrow();
    expect(() => removeRecentRoom("room-a")).not.toThrow();
    expect(() => clearRecentRooms()).not.toThrow();
    expect(listRecentRooms()).toEqual([]);
  });

  test("never throws when storage methods throw", () => {
    const throwingStorage: MemoryStorage = {
      data: new Map(),
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("quota exceeded");
      },
      removeItem() {
        throw new Error("blocked");
      },
    };
    setLocalStorage(throwingStorage);

    expect(listRecentRooms()).toEqual([]);
    expect(() => recordRecentRoom("room-a", "Name")).not.toThrow();
    expect(() => removeRecentRoom("room-a")).not.toThrow();
    expect(() => clearRecentRooms()).not.toThrow();
  });

  test("works when localStorage is absent", () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;

    expect(listRecentRooms()).toEqual([]);
    expect(() => recordRecentRoom("room-a")).not.toThrow();
    expect(() => removeRecentRoom("room-a")).not.toThrow();
    expect(() => clearRecentRooms()).not.toThrow();
  });

  test("does not throw when only setItem fails", () => {
    const readOnlyStorage: MemoryStorage = {
      data: new Map(),
      getItem: () => null,
      setItem() {
        throw new Error("quota exceeded");
      },
      removeItem() {
        throw new Error("blocked");
      },
    };
    setLocalStorage(readOnlyStorage);

    expect(() => recordRecentRoom("room-a")).not.toThrow();
    expect(listRecentRooms()).toEqual([]);
  });
});

describe("generateRoomId", () => {
  test("returns 12 alphanumeric characters", () => {
    for (let index = 0; index < 200; index += 1) {
      expect(generateRoomId()).toMatch(/^[A-Za-z0-9]{12}$/);
    }
  });

  test("produces unique ids", () => {
    const ids = new Set(Array.from({ length: 500 }, () => generateRoomId()));
    expect(ids.size).toBe(500);
  });

  test("does not use Math.random", () => {
    const originalRandom = Math.random;
    Math.random = () => {
      throw new Error("Math.random must not be used");
    };
    try {
      expect(() => generateRoomId()).not.toThrow();
      expect(generateRoomId()).toMatch(/^[A-Za-z0-9]{12}$/);
    } finally {
      Math.random = originalRandom;
    }
  });
});

describe("parseRoomInput", () => {
  test("accepts a bare room id and trims whitespace", () => {
    expect(parseRoomInput("my-room")).toEqual({ ok: true, id: "my-room" });
    expect(parseRoomInput("  my-room  ")).toEqual({ ok: true, id: "my-room" });
    expect(parseRoomInput("excalidraw")).toEqual({
      ok: true,
      id: "excalidraw",
    });
    expect(parseRoomInput("meeting:123")).toEqual({
      ok: true,
      id: "meeting:123",
    });
  });

  test("keeps special characters in bare ids untouched", () => {
    expect(parseRoomInput("a b/ç?#%")).toEqual({ ok: true, id: "a b/ç?#%" });
  });

  test("extracts the room id from absolute URLs", () => {
    expect(parseRoomInput("https://example.com/excalidraw/my-room")).toEqual({
      ok: true,
      id: "my-room",
    });
    expect(
      parseRoomInput(
        "  http://localhost:5173/base/excalidraw/room-1/?x=1#frag  "
      )
    ).toEqual({ ok: true, id: "room-1" });
    expect(
      parseRoomInput("https://excalidraw.example.com/excalidraw/room-2")
    ).toEqual({ ok: true, id: "room-2" });
  });

  test("extracts the room id from relative URLs", () => {
    expect(parseRoomInput("/excalidraw/my-room")).toEqual({
      ok: true,
      id: "my-room",
    });
    expect(parseRoomInput("/excalidraw/my-room?x=1#frag")).toEqual({
      ok: true,
      id: "my-room",
    });
    expect(parseRoomInput("excalidraw/my-room")).toEqual({
      ok: true,
      id: "my-room",
    });
    expect(parseRoomInput("//example.com/excalidraw/my-room")).toEqual({
      ok: true,
      id: "my-room",
    });
  });

  test("decodes percent-encoded room ids in links", () => {
    const encoded = encodeURIComponent("a b/ç?#%");
    expect(parseRoomInput(`https://example.com/excalidraw/${encoded}`)).toEqual(
      { ok: true, id: "a b/ç?#%" }
    );
    expect(parseRoomInput(`/excalidraw/${encoded}`)).toEqual({
      ok: true,
      id: "a b/ç?#%",
    });
    expect(parseRoomInput("/excalidraw/a%3Fb%23c%2520d")).toEqual({
      ok: true,
      id: "a?b#c%20d",
    });
    expect(parseRoomInput("/excalidraw/%E2%9C%A8")).toEqual({
      ok: true,
      id: "✨",
    });
    expect(parseRoomInput("/excalidraw/caf%C3%A9")).toEqual({
      ok: true,
      id: "café",
    });
  });

  test("trims decoded link ids", () => {
    expect(parseRoomInput("/excalidraw/%20room%20")).toEqual({
      ok: true,
      id: "room",
    });
  });

  test("rejects empty and whitespace-only input", () => {
    for (const input of ["", "   ", "\t\n"]) {
      const result = parseRoomInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.length).toBeGreaterThan(0);
      }
    }
  });

  test("enforces the 1-256 character limit after decoding", () => {
    const maxId = "a".repeat(256);
    expect(parseRoomInput(maxId)).toEqual({ ok: true, id: maxId });
    expect(parseRoomInput(`/excalidraw/${maxId}`)).toEqual({
      ok: true,
      id: maxId,
    });

    const tooLong = "a".repeat(257);
    for (const input of [
      tooLong,
      `/excalidraw/${tooLong}`,
      `https://example.com/excalidraw/${tooLong}`,
    ]) {
      const result = parseRoomInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain("256");
      }
    }
  });

  test("rejects links that are not room links", () => {
    for (const input of [
      "https://example.com/rooms/abc",
      "https://example.com",
      "http://",
      "/rooms/abc",
      "excalidraw/",
      "/excalidraw/",
      "https://example.com/excalidraw/",
      "https://example.com/other?next=/excalidraw/abc",
      "/other?next=/excalidraw/abc",
    ]) {
      const result = parseRoomInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.length).toBeGreaterThan(0);
      }
    }
  });

  test("rejects malformed percent-encoding in links", () => {
    for (const input of [
      "/excalidraw/%ZZ",
      "https://example.com/excalidraw/%E0%A4%A",
    ]) {
      const result = parseRoomInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.length).toBeGreaterThan(0);
      }
    }
  });
});
