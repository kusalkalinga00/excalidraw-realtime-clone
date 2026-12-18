import { z } from "zod";
import {
  MAX_ROOM_NAME_LENGTH,
  type RoomMeta,
} from "../types/event.schema";

export const ROOM_META_STORAGE_KEY = "meta";
export const ROOM_META_BODY_MAX_BYTES = 4 * 1024;
export const META_IP_RATE_LIMIT = {
  maxUpdates: 30,
  windowMs: 60_000,
} as const;

export interface StoredRoomMeta {
  version: 1;
  name: string | null;
  updatedAt: number | null;
}

export interface RoomMetaStorageReader {
  get<T = unknown>(key: string): Promise<T | undefined>;
}

export type RoomNameValidationResult =
  | { ok: true; name: string | null }
  | { ok: false; message: string };

export type RoomMetaUpdateValidationResult =
  | { ok: true; name: string | null }
  | {
      ok: false;
      code: "INVALID_BODY" | "INVALID_ROOM_NAME";
      message: string;
    };

const INVALID_BODY_MESSAGE =
  "Request body must be a JSON object with a name string or null";

const hasControlChar = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const countCodePoints = (value: string): number => Array.from(value).length;

/**
 * Trim and validate a room name. `null` or a string that is empty after
 * trimming clears the name (stored as `null`). Control characters and names
 * longer than MAX_ROOM_NAME_LENGTH code points are rejected.
 */
export const validateRoomName = (value: unknown): RoomNameValidationResult => {
  if (value === null) {
    return { ok: true, name: null };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Room name must be a string or null" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, name: null };
  }
  if (hasControlChar(trimmed)) {
    return {
      ok: false,
      message: "Room name must not contain control characters",
    };
  }
  if (countCodePoints(trimmed) > MAX_ROOM_NAME_LENGTH) {
    return {
      ok: false,
      message: `Room name must be at most ${MAX_ROOM_NAME_LENGTH} characters`,
    };
  }
  return { ok: true, name: trimmed };
};

/** Validate the parsed JSON body of `PUT /api/rooms/:roomId/meta`. */
export const validateRoomMetaUpdate = (
  body: unknown
): RoomMetaUpdateValidationResult => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, code: "INVALID_BODY", message: INVALID_BODY_MESSAGE };
  }
  const record = body as { name?: unknown };
  if (!("name" in record)) {
    return { ok: false, code: "INVALID_BODY", message: INVALID_BODY_MESSAGE };
  }
  const value = record.name;
  if (value !== null && typeof value !== "string") {
    return { ok: false, code: "INVALID_BODY", message: INVALID_BODY_MESSAGE };
  }
  const result = validateRoomName(value);
  if (!result.ok) {
    return {
      ok: false,
      code: "INVALID_ROOM_NAME",
      message: result.message,
    };
  }
  return result;
};

export const StoredRoomMetaSchema = z
  .object({
    version: z.literal(1),
    name: z.string().nullable(),
    updatedAt: z.number().finite().nonnegative().nullable(),
  })
  .refine(
    (record) => {
      if (record.name === null) {
        return true;
      }
      const result = validateRoomName(record.name);
      return result.ok && result.name === record.name;
    },
    { message: "Invalid stored room name", path: ["name"] }
  );

export const createEmptyRoomMetaState = (): StoredRoomMeta => ({
  version: 1,
  name: null,
  updatedAt: null,
});

export const sanitizeRoomMetaRecord = (value: unknown): StoredRoomMeta => {
  const result = StoredRoomMetaSchema.safeParse(value);
  return result.success ? result.data : createEmptyRoomMetaState();
};

export const createStoredRoomMeta = (
  name: string | null,
  nowMs: number
): StoredRoomMeta => ({
  version: 1,
  name,
  updatedAt: nowMs,
});

export const loadRoomMetaFromStorage = async (
  storage: RoomMetaStorageReader
): Promise<StoredRoomMeta> => {
  const stored = await storage.get<unknown>(ROOM_META_STORAGE_KEY);
  return sanitizeRoomMetaRecord(stored);
};

export const toRoomMeta = (state: StoredRoomMeta): RoomMeta => ({
  name: state.name,
  updatedAt: state.updatedAt,
});
