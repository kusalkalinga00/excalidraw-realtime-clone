import { PROTOCOL_LIMITS } from "../types/event.schema";

export const ROOM_ID_MAX_LENGTH = PROTOCOL_LIMITS.maxIdLength;

export type RoomIdValidationResult =
  | { ok: true; roomId: string }
  | { ok: false; error: string };

/**
 * Validate a decoded room/drawing id from the `/api/ws/:drawingId` route.
 *
 * Room ids are opaque strings, so any non-empty value up to the shared
 * protocol id limit is accepted; encoded special characters are preserved by
 * the router and Hono decoding.
 */
export const validateRoomId = (
  drawingId: string | undefined
): RoomIdValidationResult => {
  if (typeof drawingId !== "string" || drawingId.length === 0) {
    return { ok: false, error: "Room id is required" };
  }
  if (drawingId.length > ROOM_ID_MAX_LENGTH) {
    return {
      ok: false,
      error: `Room id must be at most ${ROOM_ID_MAX_LENGTH} characters`,
    };
  }
  return { ok: true, roomId: drawingId };
};
