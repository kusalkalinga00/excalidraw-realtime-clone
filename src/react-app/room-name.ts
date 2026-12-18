import type { RoomMeta } from "../types/event.schema";

export const UNTITLED_ROOM_LABEL = "Untitled room";
export const DEFAULT_RENAME_RETRY_SECONDS = 60;

export type RoomNameSaveResult =
  | { ok: true }
  | { ok: false; message: string };

const metaTimestamp = (meta: RoomMeta): number =>
  typeof meta.updatedAt === "number" && Number.isFinite(meta.updatedAt)
    ? meta.updatedAt
    : Number.NEGATIVE_INFINITY;

/**
 * Merge a server-provided room meta record (HTTP fetch result or a live `meta`
 * WebSocket broadcast). The newest `updatedAt` wins; missing/null timestamps
 * are treated as older than any dated record. On equal timestamps (including
 * both null) the incoming observation wins.
 */
export const mergeRoomMeta = (
  current: RoomMeta | null,
  incoming: RoomMeta
): RoomMeta => {
  if (current === null) {
    return { name: incoming.name, updatedAt: incoming.updatedAt };
  }
  return metaTimestamp(incoming) >= metaTimestamp(current)
    ? { name: incoming.name, updatedAt: incoming.updatedAt }
    : { name: current.name, updatedAt: current.updatedAt };
};

export interface RoomNameFailureLike {
  code?: unknown;
  status?: unknown;
  retryAfterSeconds?: unknown;
}

const failureRecord = (error: unknown): RoomNameFailureLike => {
  if (typeof error === "object" && error !== null) {
    return error as RoomNameFailureLike;
  }
  return {};
};

const formatRetrySeconds = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.max(1, Math.ceil(value));
  }
  return DEFAULT_RENAME_RETRY_SECONDS;
};

/** Map a failed room rename request to concise inline dialog copy. */
export const mapRoomNameErrorMessage = (error: unknown): string => {
  const failure = failureRecord(error);
  const rawCode = typeof failure.code === "string" ? failure.code : "";
  const code = rawCode.trim().toUpperCase();
  const status = typeof failure.status === "number" ? failure.status : undefined;

  if (code === "INVALID_TOKEN") {
    return "Unlock editing to rename this room.";
  }
  if (code === "NETWORK_ERROR") {
    return "Couldn't reach the room.";
  }
  if (code === "RATE_LIMITED") {
    return `Too many renames. Try again in ${formatRetrySeconds(
      failure.retryAfterSeconds
    )}s.`;
  }
  if (code === "INVALID_ROOM_NAME") {
    return "That room name isn't valid.";
  }
  if (status === 401) {
    return "Unlock editing to rename this room.";
  }
  if (status === 429) {
    return `Too many renames. Try again in ${formatRetrySeconds(
      failure.retryAfterSeconds
    )}s.`;
  }
  return "Couldn't rename the room. Try again.";
};
