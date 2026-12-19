import { describe, expect, test } from "bun:test";
import {
  clearRoomOwner,
  consumeAuthRateLimit,
  consumeLoginToken,
  deleteRoomMember,
  deleteSession,
  extendSession,
  getDashboardRoom,
  getLoginToken,
  getRoom,
  getRoomMember,
  getSession,
  getUserByEmail,
  getUserById,
  insertLoginToken,
  insertRoomIfAbsent,
  insertSession,
  insertUserIfAbsent,
  listDashboardRooms,
  setRoomMemberPinned,
  tryClaimRoomOwner,
  updateRoomNameIfRowExists,
  updateUserDisplayName,
  upsertOwnerMembership,
  upsertRoomForVisit,
  upsertVisitMembership,
} from "../../src/worker/accounts/store";
import { createTestAccountDb } from "./test-d1";

describe("account repository (D1 SQL)", () => {
  test("users: insert-if-absent, lookup, display name update", async () => {
    const { db } = createTestAccountDb();
    expect(await getUserByEmail(db, "ada@example.com")).toBeNull();
    await insertUserIfAbsent(db, {
      id: "usr_1",
      email: "ada@example.com",
      displayName: null,
      createdAt: 100,
    });
    // Duplicate email/insert is a no-op.
    await insertUserIfAbsent(db, {
      id: "usr_2",
      email: "ada@example.com",
      displayName: "Other",
      createdAt: 200,
    });
    const user = await getUserByEmail(db, "ada@example.com");
    expect(user).toEqual({
      id: "usr_1",
      email: "ada@example.com",
      displayName: null,
      createdAt: 100,
    });
    expect(await getUserById(db, "usr_1")).toEqual(user);
    expect(await getUserById(db, "usr_missing")).toBeNull();
    await updateUserDisplayName(db, "usr_1", "Ada");
    expect((await getUserById(db, "usr_1"))?.displayName).toBe("Ada");
    await updateUserDisplayName(db, "usr_1", null);
    expect((await getUserById(db, "usr_1"))?.displayName).toBeNull();
  });

  test("login tokens: store hash record and consume once before expiry", async () => {
    const { db } = createTestAccountDb();
    await insertLoginToken(db, {
      tokenHash: "a".repeat(64),
      email: "ada@example.com",
      nextPath: "/excalidraw/room",
      createdAt: 1000,
      expiresAt: 2000,
      usedAt: null,
    });
    expect(await getLoginToken(db, "a".repeat(64))).toEqual({
      tokenHash: "a".repeat(64),
      email: "ada@example.com",
      nextPath: "/excalidraw/room",
      createdAt: 1000,
      expiresAt: 2000,
      usedAt: null,
    });
    // At exactly expires_at the token is already expired.
    expect(await consumeLoginToken(db, "a".repeat(64), 2000)).toBe(false);
    expect(await consumeLoginToken(db, "a".repeat(64), 1500)).toBe(true);
    expect(await consumeLoginToken(db, "a".repeat(64), 1600)).toBe(false);
    expect((await getLoginToken(db, "a".repeat(64)))?.usedAt).toBe(1500);
    expect(await consumeLoginToken(db, "b".repeat(64), 1500)).toBe(false);
  });

  test("sessions: insert, lookup, sliding extend, delete", async () => {
    const { db } = createTestAccountDb();
    await insertSession(db, {
      tokenHash: "c".repeat(64),
      userId: "usr_1",
      createdAt: 100,
      expiresAt: 200,
      lastSeenAt: 100,
    });
    expect(await getSession(db, "c".repeat(64))).toEqual({
      tokenHash: "c".repeat(64),
      userId: "usr_1",
      createdAt: 100,
      expiresAt: 200,
      lastSeenAt: 100,
    });
    await extendSession(db, "c".repeat(64), 500, 150);
    expect(await getSession(db, "c".repeat(64))).toEqual({
      tokenHash: "c".repeat(64),
      userId: "usr_1",
      createdAt: 100,
      expiresAt: 500,
      lastSeenAt: 150,
    });
    await deleteSession(db, "c".repeat(64));
    expect(await getSession(db, "c".repeat(64))).toBeNull();
  });

  test("fixed-window rate limit increments, blocks without over-counting, and resets", async () => {
    const { db } = createTestAccountDb();
    for (let count = 1; count <= 5; count += 1) {
      const result = await consumeAuthRateLimit(db, "key", 5, 1000, 1000);
      expect(result.allowed).toBe(true);
      expect(result.count).toBe(count);
      expect(result.retryAfterSeconds).toBe(0);
    }
    // count is capped at limit + 1 to mark the window blocked.
    const blocked = await consumeAuthRateLimit(db, "key", 5, 1000, 1500);
    expect(blocked.allowed).toBe(false);
    expect(blocked.count).toBe(6);
    expect(blocked.retryAfterSeconds).toBe(1);
    expect(blocked.resetAt).toBe(2000);
    // Still blocked and count not incremented further.
    const stillBlocked = await consumeAuthRateLimit(db, "key", 5, 1000, 1900);
    expect(stillBlocked.allowed).toBe(false);
    expect(stillBlocked.count).toBe(6);
    const reset = await consumeAuthRateLimit(db, "key", 5, 1000, 2000);
    expect(reset.allowed).toBe(true);
    expect(reset.count).toBe(1);
    // Independent keys do not share windows.
    expect((await consumeAuthRateLimit(db, "other", 5, 1000, 2000)).count).toBe(
      1
    );
    // Clocks that move backwards reset stale future windows.
    await consumeAuthRateLimit(db, "future", 5, 1000, 5000);
    const backward = await consumeAuthRateLimit(db, "future", 5, 1000, 4000);
    expect(backward.allowed).toBe(true);
    expect(backward.count).toBe(1);
  });

  test("rooms: insert, owner claim/release guards, meta name sync", async () => {
    const { db } = createTestAccountDb();
    expect(await getRoom(db, "room")).toBeNull();
    expect(
      await insertRoomIfAbsent(db, {
        roomId: "room",
        ownerId: null,
        name: null,
        createdAt: 100,
        updatedAt: 100,
      })
    ).toBe(true);
    expect(
      await insertRoomIfAbsent(db, {
        roomId: "room",
        ownerId: "usr_x",
        name: "ignored",
        createdAt: 999,
        updatedAt: 999,
      })
    ).toBe(false);
    expect(await tryClaimRoomOwner(db, "room", "usr_1", 200)).toBe(true);
    expect(await tryClaimRoomOwner(db, "room", "usr_2", 300)).toBe(false);
    expect(await getRoom(db, "room")).toEqual({
      roomId: "room",
      ownerId: "usr_1",
      name: null,
      createdAt: 100,
      updatedAt: 200,
    });
    expect(await updateRoomNameIfRowExists(db, "room", "Sketch", 250)).toBe(
      true
    );
    expect(await updateRoomNameIfRowExists(db, "room", "Sketch", 260)).toBe(
      false
    );
    expect(await updateRoomNameIfRowExists(db, "missing", "Sketch", 260)).toBe(
      false
    );
    expect((await getRoom(db, "room"))?.name).toBe("Sketch");
    expect(await updateRoomNameIfRowExists(db, "room", null, 270)).toBe(true);
    expect((await getRoom(db, "room"))?.name).toBeNull();
    expect(await clearRoomOwner(db, "room", "usr_2", 300)).toBe(false);
    expect(await clearRoomOwner(db, "room", "usr_1", 300)).toBe(true);
    expect((await getRoom(db, "room"))?.ownerId).toBeNull();
    expect(await tryClaimRoomOwner(db, "room", "usr_2", 400)).toBe(true);
  });

  test("visit upsert creates/updates rooms row without clobbering owner or name", async () => {
    const { db } = createTestAccountDb();
    await upsertRoomForVisit(db, "room-a", "Named", true, 100);
    expect(await getRoom(db, "room-a")).toEqual({
      roomId: "room-a",
      ownerId: null,
      name: "Named",
      createdAt: 100,
      updatedAt: 100,
    });
    // Unknown meta keeps the stored name and timestamp.
    await upsertRoomForVisit(db, "room-a", null, false, 200);
    expect(await getRoom(db, "room-a")).toEqual({
      roomId: "room-a",
      ownerId: null,
      name: "Named",
      createdAt: 100,
      updatedAt: 100,
    });
    // Known meta refreshes the name and timestamp; ownership is untouched.
    await tryClaimRoomOwner(db, "room-a", "usr_1", 250);
    await upsertRoomForVisit(db, "room-a", "Renamed", true, 300);
    expect(await getRoom(db, "room-a")).toEqual({
      roomId: "room-a",
      ownerId: "usr_1",
      name: "Renamed",
      createdAt: 100,
      updatedAt: 300,
    });
  });

  test("memberships: owner upsert, visit keeps owner role, pin, delete", async () => {
    const { db } = createTestAccountDb();
    await upsertOwnerMembership(db, "usr_1", "room-a", 100);
    expect(await getRoomMember(db, "usr_1", "room-a")).toEqual({
      userId: "usr_1",
      roomId: "room-a",
      role: "owner",
      lastOpenedAt: null,
      pinned: false,
      createdAt: 100,
    });
    await upsertVisitMembership(db, "usr_1", "room-a", 200);
    let member = await getRoomMember(db, "usr_1", "room-a");
    expect(member?.role).toBe("owner");
    expect(member?.lastOpenedAt).toBe(200);
    expect(member?.createdAt).toBe(100);

    await upsertVisitMembership(db, "usr_2", "room-a", 150);
    member = await getRoomMember(db, "usr_2", "room-a");
    expect(member?.role).toBe("member");
    expect(member?.lastOpenedAt).toBe(150);

    expect(await setRoomMemberPinned(db, "usr_1", "room-a", true)).toBe(true);
    expect(await setRoomMemberPinned(db, "usr_missing", "room-a", true)).toBe(
      false
    );
    expect((await getRoomMember(db, "usr_1", "room-a"))?.pinned).toBe(true);
    await deleteRoomMember(db, "usr_1", "room-a");
    expect(await getRoomMember(db, "usr_1", "room-a")).toBeNull();
  });

  test("dashboard listing orders pinned first, then lastOpenedAt desc (nulls last), then createdAt desc", async () => {
    const { db, raw } = createTestAccountDb();
    for (const [roomId, name] of [
      ["room-old", "Old"],
      ["room-new", null],
      ["room-tie", "Tie"],
      ["room-pinned", "Pinned"],
      ["room-never-new", "Never new"],
      ["room-never-old", "Never old"],
    ] as const) {
      await insertRoomIfAbsent(db, {
        roomId,
        ownerId: null,
        name,
        createdAt: 1,
        updatedAt: 1,
      });
      await upsertVisitMembership(db, "usr_1", roomId, 10);
    }
    raw.exec(`
      UPDATE room_members SET pinned = 1, last_opened_at = NULL, created_at = 500
        WHERE user_id = 'usr_1' AND room_id = 'room-pinned';
      UPDATE room_members SET pinned = 0, last_opened_at = 800, created_at = 100
        WHERE user_id = 'usr_1' AND room_id = 'room-old';
      UPDATE room_members SET pinned = 0, last_opened_at = 900, created_at = 100
        WHERE user_id = 'usr_1' AND room_id = 'room-new';
      UPDATE room_members SET pinned = 0, last_opened_at = 900, created_at = 200
        WHERE user_id = 'usr_1' AND room_id = 'room-tie';
      UPDATE room_members SET pinned = 0, last_opened_at = NULL, created_at = 300
        WHERE user_id = 'usr_1' AND room_id = 'room-never-new';
      UPDATE room_members SET pinned = 0, last_opened_at = NULL, created_at = 100
        WHERE user_id = 'usr_1' AND room_id = 'room-never-old';
    `);
    const rooms = await listDashboardRooms(db, "usr_1", 200);
    expect(rooms.map((room) => room.roomId)).toEqual([
      "room-pinned",
      "room-tie",
      "room-new",
      "room-old",
      "room-never-new",
      "room-never-old",
    ]);
    expect(rooms[0]).toEqual({
      roomId: "room-pinned",
      name: "Pinned",
      role: "member",
      createdAt: 500,
      lastOpenedAt: null,
      pinned: true,
    });
    expect(rooms[2]).toEqual({
      roomId: "room-new",
      name: null,
      role: "member",
      createdAt: 100,
      lastOpenedAt: 900,
      pinned: false,
    });
    expect((await listDashboardRooms(db, "usr_1", 2)).map((r) => r.roomId)).toEqual(
      ["room-pinned", "room-tie"]
    );
    expect(await listDashboardRooms(db, "other", 200)).toEqual([]);
    expect(await getDashboardRoom(db, "usr_1", "room-old")).toMatchObject({
      roomId: "room-old",
      name: "Old",
      role: "member",
    });
    expect(await getDashboardRoom(db, "usr_1", "missing")).toBeNull();
  });
});
