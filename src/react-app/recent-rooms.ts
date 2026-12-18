import { z } from "zod";

export type RecentRoom = {
  id: string;
  name: string | null;
  lastVisitedAt: number;
};

export const RECENT_ROOMS_STORAGE_KEY = "excalidraw-recent-rooms";
export const MAX_RECENT_ROOMS = 20;

const ROOM_ID_MAX_LENGTH = 256;
const MAX_DATE_TIMESTAMP = 8_640_000_000_000_000;

const recentRoomSchema = z.object({
  id: z.string().min(1).max(ROOM_ID_MAX_LENGTH),
  name: z.string().nullable(),
  lastVisitedAt: z.number().finite().nonnegative().max(MAX_DATE_TIMESTAMP),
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

const ROOM_ID_LENGTH = 12;
const ROOM_ID_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ROOM_LINK_PATTERN = /(?:^|\/)excalidraw\/([^/?#]*)/;
const ABSOLUTE_URL_PATTERN = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//;

const ERROR_EMPTY = "Enter a room ID or paste a room link.";
const ERROR_MISSING_ROOM = "That room link is missing a room ID.";
const ERROR_NOT_ROOM_LINK =
  "Enter a room ID or a link that includes /excalidraw/<room-id>.";
const ERROR_BAD_ENCODING = "That room link contains invalid characters.";
const ERROR_INVALID_URL = "Enter a valid room link.";
const ERROR_TOO_LONG = `Room ID must be ${ROOM_ID_MAX_LENGTH} characters or fewer.`;

/** Generate a 12-character alphanumeric room id from crypto randomness. */
export function generateRoomId(): string {
  const alphabetLength = ROOM_ID_ALPHABET.length;
  const unbiasedLimit = 256 - (256 % alphabetLength);
  const bytes = new Uint8Array(ROOM_ID_LENGTH * 2);
  const chars: string[] = [];

  while (chars.length < ROOM_ID_LENGTH) {
    globalThis.crypto.getRandomValues(bytes);
    for (let index = 0; index < bytes.length; index += 1) {
      const value = bytes[index];
      if (value < unbiasedLimit) {
        chars.push(ROOM_ID_ALPHABET[value % alphabetLength]);
        if (chars.length === ROOM_ID_LENGTH) {
          break;
        }
      }
    }
  }

  return chars.join("");
}

/**
 * Accept a bare room id or a full/relative room URL containing
 * `/excalidraw/<id>`. Link ids are percent-decoded; bare ids are kept as-is.
 */
export function parseRoomInput(
  input: string
): { ok: true; id: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: ERROR_EMPTY };
  }

  let candidate = trimmed;
  let encodedLinkId: string | null = null;

  if (ABSOLUTE_URL_PATTERN.test(trimmed)) {
    let pathname: string;
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return { ok: false, error: ERROR_INVALID_URL };
    }
    const match = ROOM_LINK_PATTERN.exec(pathname);
    if (!match) {
      return { ok: false, error: ERROR_NOT_ROOM_LINK };
    }
    encodedLinkId = match[1];
  } else {
    const looksRelative =
      trimmed.startsWith("/") || trimmed.startsWith("excalidraw/");
    const searchable = looksRelative
      ? trimmed.split(/[?#]/, 1)[0]
      : trimmed;
    const match = ROOM_LINK_PATTERN.exec(searchable);
    if (match) {
      encodedLinkId = match[1];
    } else if (looksRelative || trimmed.includes("://")) {
      return { ok: false, error: ERROR_NOT_ROOM_LINK };
    }
  }

  if (encodedLinkId !== null) {
    if (encodedLinkId.length === 0) {
      return { ok: false, error: ERROR_MISSING_ROOM };
    }
    try {
      candidate = decodeURIComponent(encodedLinkId);
    } catch {
      return { ok: false, error: ERROR_BAD_ENCODING };
    }
  }

  const id = candidate.trim();
  if (id.length === 0) {
    return { ok: false, error: ERROR_EMPTY };
  }
  if (id.length > ROOM_ID_MAX_LENGTH) {
    return { ok: false, error: ERROR_TOO_LONG };
  }
  return { ok: true, id };
}
