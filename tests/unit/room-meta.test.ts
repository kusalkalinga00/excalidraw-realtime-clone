import { describe, expect, test } from "bun:test";
import { MAX_ROOM_NAME_LENGTH } from "../../src/types/event.schema";
import {
  createEmptyRoomMetaState,
  createStoredRoomMeta,
  loadRoomMetaFromStorage,
  META_IP_RATE_LIMIT,
  ROOM_META_BODY_MAX_BYTES,
  ROOM_META_STORAGE_KEY,
  sanitizeRoomMetaRecord,
  StoredRoomMetaSchema,
  toRoomMeta,
  validateRoomMetaUpdate,
  validateRoomName,
} from "../../src/worker/room-meta";

describe("validateRoomName", () => {
  test("trims and accepts valid names including unicode", () => {
    expect(validateRoomName("  Team Board  ")).toEqual({
      ok: true,
      name: "Team Board",
    });
    expect(validateRoomName("café 日本語 🎨")).toEqual({
      ok: true,
      name: "café 日本語 🎨",
    });
  });

  test("null, empty, and whitespace-only names clear to null", () => {
    for (const value of [null, "", "   ", "\t\n  "]) {
      expect(validateRoomName(value)).toEqual({ ok: true, name: null });
    }
  });

  test("rejects non-string values", () => {
    for (const value of [undefined, 123, {}, [], true]) {
      const result = validateRoomName(value);
      expect(result.ok).toBe(false);
    }
  });

  test("rejects control characters", () => {
    for (const value of [
      "line\nbreak",
      "tab\tname",
      "null\u0000char",
      "del\u007fchar",
      "unit\u001fsep",
    ]) {
      expect(validateRoomName(value)).toEqual({
        ok: false,
        message: "Room name must not contain control characters",
      });
    }
  });

  test("counts length by code points and enforces the max", () => {
    const maxAscii = "a".repeat(MAX_ROOM_NAME_LENGTH);
    expect(validateRoomName(maxAscii)).toEqual({ ok: true, name: maxAscii });
    expect(
      validateRoomName("a".repeat(MAX_ROOM_NAME_LENGTH + 1))
    ).toEqual({
      ok: false,
      message: `Room name must be at most ${MAX_ROOM_NAME_LENGTH} characters`,
    });

    const maxEmoji = "🎨".repeat(MAX_ROOM_NAME_LENGTH);
    expect(validateRoomName(maxEmoji)).toEqual({ ok: true, name: maxEmoji });
    expect(
      validateRoomName("🎨".repeat(MAX_ROOM_NAME_LENGTH + 1))
    ).toEqual({
      ok: false,
      message: `Room name must be at most ${MAX_ROOM_NAME_LENGTH} characters`,
    });
  });
});

describe("validateRoomMetaUpdate", () => {
  test("accepts name strings and null", () => {
    expect(validateRoomMetaUpdate({ name: "  My Room  " })).toEqual({
      ok: true,
      name: "My Room",
    });
    expect(validateRoomMetaUpdate({ name: "" })).toEqual({
      ok: true,
      name: null,
    });
    expect(validateRoomMetaUpdate({ name: null })).toEqual({
      ok: true,
      name: null,
    });
    expect(
      validateRoomMetaUpdate({ name: "Board", extra: "ignored" })
    ).toEqual({ ok: true, name: "Board" });
  });

  test("rejects malformed bodies with INVALID_BODY", () => {
    for (const body of [
      null,
      undefined,
      "name",
      123,
      [],
      {},
      { title: "Room" },
      { name: 123 },
      { name: true },
      { name: ["a"] },
    ]) {
      const result = validateRoomMetaUpdate(body);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_BODY");
      }
    }
  });

  test("rejects invalid names with INVALID_ROOM_NAME", () => {
    const control = validateRoomMetaUpdate({ name: "bad\nname" });
    expect(control).toEqual({
      ok: false,
      code: "INVALID_ROOM_NAME",
      message: "Room name must not contain control characters",
    });
    const tooLong = validateRoomMetaUpdate({
      name: "a".repeat(MAX_ROOM_NAME_LENGTH + 1),
    });
    expect(tooLong).toEqual({
      ok: false,
      code: "INVALID_ROOM_NAME",
      message: `Room name must be at most ${MAX_ROOM_NAME_LENGTH} characters`,
    });
  });
});

describe("room meta storage helpers", () => {
  test("creates empty and stored records and projects the public shape", () => {
    expect(ROOM_META_STORAGE_KEY).toBe("meta");
    expect(ROOM_META_BODY_MAX_BYTES).toBe(4 * 1024);
    expect(META_IP_RATE_LIMIT).toEqual({ maxUpdates: 30, windowMs: 60_000 });
    expect(createEmptyRoomMetaState()).toEqual({
      version: 1,
      name: null,
      updatedAt: null,
    });
    const stored = createStoredRoomMeta("Board", 1234);
    expect(stored).toEqual({ version: 1, name: "Board", updatedAt: 1234 });
    expect(toRoomMeta(stored)).toEqual({ name: "Board", updatedAt: 1234 });
    expect(toRoomMeta(createEmptyRoomMetaState())).toEqual({
      name: null,
      updatedAt: null,
    });
  });

  test("sanitizes stored records and treats invalid records as empty", () => {
    expect(
      sanitizeRoomMetaRecord({ version: 1, name: "Board", updatedAt: 10 })
    ).toEqual({ version: 1, name: "Board", updatedAt: 10 });
    expect(
      sanitizeRoomMetaRecord({ version: 1, name: null, updatedAt: 10 })
    ).toEqual({ version: 1, name: null, updatedAt: 10 });

    for (const invalid of [
      null,
      undefined,
      "meta",
      {},
      { version: 2, name: "Board", updatedAt: 10 },
      { version: 1, name: "  Board  ", updatedAt: 10 },
      { version: 1, name: "bad\nname", updatedAt: 10 },
      { version: 1, name: "a".repeat(MAX_ROOM_NAME_LENGTH + 1), updatedAt: 10 },
      { version: 1, name: 12, updatedAt: 10 },
      { version: 1, name: "Board", updatedAt: "now" },
      { version: 1, name: "Board", updatedAt: -1 },
    ]) {
      expect(sanitizeRoomMetaRecord(invalid)).toEqual(
        createEmptyRoomMetaState()
      );
      expect(StoredRoomMetaSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("loads meta from the 'meta' storage key", async () => {
    const requestedKeys: string[] = [];
    const stored = { version: 1, name: "Loaded", updatedAt: 99 };
    const storage = {
      get: async <T,>(key: string) => {
        requestedKeys.push(key);
        return (key === ROOM_META_STORAGE_KEY ? stored : undefined) as
          | T
          | undefined;
      },
    };
    expect(await loadRoomMetaFromStorage(storage)).toEqual(stored);
    expect(requestedKeys).toEqual(["meta"]);

    const emptyStorage = {
      get: async <T,>() => undefined as T | undefined,
    };
    expect(await loadRoomMetaFromStorage(emptyStorage)).toEqual(
      createEmptyRoomMetaState()
    );
  });
});
