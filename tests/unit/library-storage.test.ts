import { describe, expect, test } from "bun:test";
import type { LibraryItems } from "@excalidraw/excalidraw/types";
import {
  LIBRARY_STORAGE_KEY,
  createLibraryStorageAdapter,
  loadLibraryFromStorage,
  saveLibraryToStorage,
  type LibraryStorage,
} from "../../src/react-app/library-storage";

class MemoryStorage implements LibraryStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const sampleLibrary = [
  {
    id: "item-1",
    status: "published",
    created: 1700000000000,
    name: "Rectangle",
    elements: [{ id: "el-1", type: "rectangle", version: 3 }],
  },
  {
    id: "item-2",
    status: "unpublished",
    created: 1700000000001,
    elements: [{ id: "el-2", type: "ellipse", version: 1 }],
  },
] as unknown as LibraryItems;

describe("personal library storage", () => {
  test("round-trips library items through the excalidraw-library key", () => {
    const storage = new MemoryStorage();
    expect(saveLibraryToStorage(sampleLibrary, storage)).toBe(true);

    const raw = storage.getItem(LIBRARY_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw as string)).toEqual({ libraryItems: sampleLibrary });

    const loaded = loadLibraryFromStorage(storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.libraryItems).toEqual(sampleLibrary);
  });

  test("returns null when no library has been saved", () => {
    expect(loadLibraryFromStorage(new MemoryStorage())).toBeNull();
  });

  test("ignores corrupted JSON", () => {
    const storage = new MemoryStorage();
    storage.setItem(LIBRARY_STORAGE_KEY, "{not valid json");
    expect(loadLibraryFromStorage(storage)).toBeNull();
  });

  test("ignores unrecognized shapes", () => {
    for (const raw of [
      "null",
      "42",
      '"text"',
      "{}",
      '{"libraryItems":"nope"}',
      '{"libraryItems":null}',
    ]) {
      const storage = new MemoryStorage();
      storage.setItem(LIBRARY_STORAGE_KEY, raw);
      expect(loadLibraryFromStorage(storage)).toBeNull();
    }
  });

  test("drops corrupt entries but keeps valid library items", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      LIBRARY_STORAGE_KEY,
      JSON.stringify({
        libraryItems: [
          null,
          7,
          "bad",
          { id: "no-elements" },
          { id: "ok", elements: [] },
          ["legacy-item-elements"],
        ],
      })
    );
    const loaded = loadLibraryFromStorage(storage);
    expect(loaded?.libraryItems).toEqual([
      { id: "ok", elements: [] },
      ["legacy-item-elements"],
    ] as never);
  });

  test("accepts a raw array payload from older storage formats", () => {
    const storage = new MemoryStorage();
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(sampleLibrary));
    expect(loadLibraryFromStorage(storage)?.libraryItems).toEqual(
      sampleLibrary
    );
  });

  test("handles unavailable storage on read and write", () => {
    const throwingStorage: LibraryStorage = {
      getItem() {
        throw new Error("storage disabled");
      },
      setItem() {
        throw new Error("quota exceeded");
      },
    };
    expect(loadLibraryFromStorage(throwingStorage)).toBeNull();
    expect(saveLibraryToStorage(sampleLibrary, throwingStorage)).toBe(false);
    expect(loadLibraryFromStorage(null)).toBeNull();
    expect(saveLibraryToStorage(sampleLibrary, null)).toBe(false);
  });

  test("adapter loads and saves through the supplied storage", () => {
    const storage = new MemoryStorage();
    const adapter = createLibraryStorageAdapter(storage);

    expect(adapter.load({ source: "load" })).toBeNull();
    adapter.save({ libraryItems: sampleLibrary });
    expect(storage.getItem(LIBRARY_STORAGE_KEY)).not.toBeNull();
    expect(adapter.load({ source: "load" })).toEqual({
      libraryItems: sampleLibrary,
    });
  });

  test("adapter swallows storage failures", () => {
    const adapter = createLibraryStorageAdapter({
      getItem() {
        throw new Error("unavailable");
      },
      setItem() {
        throw new Error("unavailable");
      },
    });
    expect(adapter.load({ source: "load" })).toBeNull();
    expect(() => adapter.save({ libraryItems: sampleLibrary })).not.toThrow();
    expect(createLibraryStorageAdapter(null).load({ source: "save" })).toBeNull();
  });
});
