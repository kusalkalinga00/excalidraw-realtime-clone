import { describe, expect, test } from "bun:test";
import {
  isRoomOwnerUserId,
  ownerGrantForUserId,
  ROOM_OWNER_STORAGE_KEY,
  sanitizeStoredRoomOwner,
  StoredRoomOwnerSchema,
} from "../../src/worker/accounts/owner";

describe("room owner record helpers", () => {
  test("sanitizes stored owner records", () => {
    expect(ROOM_OWNER_STORAGE_KEY).toBe("owner");
    expect(sanitizeStoredRoomOwner({ userId: "usr_1" })).toEqual({
      userId: "usr_1",
    });
    expect(sanitizeStoredRoomOwner(JSON.parse('{"userId":"usr_1"}'))).toEqual({
      userId: "usr_1",
    });
    for (const bad of [
      null,
      undefined,
      {},
      { userId: "" },
      { userId: 5 },
      { userId: "x".repeat(257) },
      { userId: "usr_1", extra: true },
      "usr_1",
    ]) {
      expect(sanitizeStoredRoomOwner(bad)).toBeNull();
    }
    expect(StoredRoomOwnerSchema.safeParse({ userId: "usr_1" }).success).toBe(
      true
    );
  });

  test("only the matching captured user id gets the owner grant", () => {
    const owner = { userId: "usr_1" };
    expect(isRoomOwnerUserId("usr_1", owner)).toBe(true);
    expect(isRoomOwnerUserId("usr_2", owner)).toBe(false);
    expect(isRoomOwnerUserId(undefined, owner)).toBe(false);
    expect(isRoomOwnerUserId("", owner)).toBe(false);
    expect(isRoomOwnerUserId("usr_1", null)).toBe(false);
    expect(ownerGrantForUserId("usr_1", owner)).toBe("owner");
    expect(ownerGrantForUserId("usr_2", owner)).toBeNull();
    expect(ownerGrantForUserId("usr_1", null)).toBeNull();
  });
});
