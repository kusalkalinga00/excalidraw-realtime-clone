import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MAX_RECENT_ROOMS,
  RECENT_ROOMS_STORAGE_KEY,
  clearRecentRooms,
  listRecentRooms,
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
