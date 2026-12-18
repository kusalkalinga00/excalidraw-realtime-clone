import { z } from "zod";

export type RecentRoom = {
  id: string;
  name: string | null;
  lastVisitedAt: number;
};

export const RECENT_ROOMS_STORAGE_KEY = "excalidraw-recent-rooms";
export const MAX_RECENT_ROOMS = 20;

const ROOM_ID_MAX_LENGTH = 256;

const recentRoomSchema = z.object({
  id: z.string().min(1).max(ROOM_ID_MAX_LENGTH),
  name: z.string().nullable(),
  lastVisitedAt: z.number().finite().nonnegative(),
});

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Storage access can throw (blocked cookies, private mode, quota) or the
 * property getter itself can throw. Everything here is best-effort.
 */
const getStorage = (): StorageLike | null => {
  try {
    const storage = (globalThis as { localStorage?: StorageLike }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
};

const isValidRoomId = (id: string): boolean =>
  id.length > 0 && id.length <= ROOM_ID_MAX_LENGTH;

const parseStoredRooms = (raw: string | null): RecentRoom[] => {
  if (!raw) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }

  const byId = new Map<string, RecentRoom>();
  for (const entry of parsed) {
    const result = recentRoomSchema.safeParse(entry);
    if (!result.success) {
      continue;
    }
    const previous = byId.get(result.data.id);
    if (!previous || result.data.lastVisitedAt >= previous.lastVisitedAt) {
      byId.set(result.data.id, result.data);
    }
  }

  return [...byId.values()]
    .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
    .slice(0, MAX_RECENT_ROOMS);
};

const writeRecentRooms = (rooms: RecentRoom[]): void => {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(
      RECENT_ROOMS_STORAGE_KEY,
      JSON.stringify(rooms.slice(0, MAX_RECENT_ROOMS))
    );
  } catch {
    // Storage can be full or blocked; recent rooms are best-effort only.
  }
};

/** List recently visited rooms, newest first. Never throws. */
export function listRecentRooms(): RecentRoom[] {
  const storage = getStorage();
  if (!storage) {
    return [];
  }
  try {
    return parseStoredRooms(storage.getItem(RECENT_ROOMS_STORAGE_KEY));
  } catch {
    return [];
  }
}

/**
 * Insert or update a recent room, moving it to the top. Passing `undefined`
 * for `name` keeps an existing name; pass `null` to clear it.
 */
export function recordRecentRoom(id: string, name?: string | null): void {
  if (!isValidRoomId(id)) {
    return;
  }
  const existing = listRecentRooms();
  const previous = existing.find((room) => room.id === id);
  const nextName = name === undefined ? previous?.name ?? null : name;
  const next: RecentRoom = { id, name: nextName, lastVisitedAt: Date.now() };
  writeRecentRooms([next, ...existing.filter((room) => room.id !== id)]);
}

export function removeRecentRoom(id: string): void {
  const existing = listRecentRooms();
  const next = existing.filter((room) => room.id !== id);
  if (next.length === existing.length) {
    return;
  }
  writeRecentRooms(next);
}

export function clearRecentRooms(): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(RECENT_ROOMS_STORAGE_KEY);
  } catch {
    // Ignore storage failures; the in-memory UI clears its own list.
  }
}
