import { describe, expect, test } from "bun:test";
import { PROTOCOL_LIMITS } from "../../src/types/event.schema";
import {
  ROOM_ID_MAX_LENGTH,
  validateRoomId,
} from "../../src/worker/room-id";

describe("validateRoomId", () => {
  test("shares the protocol max id length", () => {
    expect(ROOM_ID_MAX_LENGTH).toBe(PROTOCOL_LIMITS.maxIdLength);
    expect(ROOM_ID_MAX_LENGTH).toBe(256);
  });

  test("accepts normal, unicode, and special-character room ids unchanged", () => {
    for (const id of [
      "my-room",
      "room/with spaces?x=1&y=2#frag",
      "café+日本語",
      "a".repeat(ROOM_ID_MAX_LENGTH),
    ]) {
      expect(validateRoomId(id)).toEqual({ ok: true, roomId: id });
    }
  });

  test("rejects empty and missing room ids", () => {
    expect(validateRoomId("")).toEqual({
      ok: false,
      error: "Room id is required",
    });
    expect(validateRoomId(undefined)).toEqual({
      ok: false,
      error: "Room id is required",
    });
  });

  test("rejects room ids longer than the protocol limit", () => {
    expect(validateRoomId("a".repeat(ROOM_ID_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: `Room id must be at most ${ROOM_ID_MAX_LENGTH} characters`,
    });
  });
});
