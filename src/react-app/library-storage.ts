import type { LibraryPersistenceAdapter } from "@excalidraw/excalidraw/data/library";
import type {
  LibraryItems,
  LibraryItems_anyVersion,
} from "@excalidraw/excalidraw/types";

/** localStorage key for the per-browser personal shape library. */
export const LIBRARY_STORAGE_KEY = "excalidraw-library";

export interface LibraryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const getBrowserStorage = (): LibraryStorage | null => {
  try {
    if (typeof window === "undefined") {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
};

const isLibraryItemLike = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    // Legacy v1 library items were bare element arrays.
    return true;
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  return Array.isArray((value as { elements?: unknown }).elements);
};

/**
 * Read the personal library from localStorage. Returns `null` when storage is
 * unavailable, empty, or the stored value is corrupted/unrecognized so callers
 * can fall back to an empty library without throwing.
 */
export const loadLibraryFromStorage = (
  storage: LibraryStorage | null = getBrowserStorage()
): { libraryItems: LibraryItems_anyVersion } | null => {
  if (!storage) {
    return null;
  }
  let raw: string | null;
  try {
    raw = storage.getItem(LIBRARY_STORAGE_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== "string" || raw.length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const rawItems = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { libraryItems?: unknown }).libraryItems)
      ? (parsed as { libraryItems: unknown[] }).libraryItems
      : null;
  if (!rawItems) {
    return null;
  }
  const libraryItems = rawItems.filter(
    isLibraryItemLike
  ) as unknown as LibraryItems_anyVersion;
  return { libraryItems };
};

/**
 * Persist the personal library to localStorage. Returns `false` instead of
 * throwing when storage is unavailable or the write fails (e.g. quota).
 */
export const saveLibraryToStorage = (
  libraryItems: LibraryItems,
  storage: LibraryStorage | null = getBrowserStorage()
): boolean => {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(
      LIBRARY_STORAGE_KEY,
      JSON.stringify({ libraryItems })
    );
    return true;
  } catch {
    return false;
  }
};

/**
 * Excalidraw `useHandleLibrary` adapter backed by localStorage. The library is
 * personal to this browser and is never synced to the room.
 */
export const createLibraryStorageAdapter = (
  storage?: LibraryStorage | null
): LibraryPersistenceAdapter => {
  const resolveStorage = () =>
    storage === undefined ? getBrowserStorage() : storage;
  return {
    load: () => loadLibraryFromStorage(resolveStorage()),
    save: ({ libraryItems }) => {
      saveLibraryToStorage(libraryItems, resolveStorage());
    },
  };
};
