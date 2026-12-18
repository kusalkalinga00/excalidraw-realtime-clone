import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RENAME_RETRY_SECONDS,
  mapRoomNameErrorMessage,
  mergeRoomMeta,
} from "../../src/react-app/room-name";
import { RoomMetaApiError } from "../../src/react-app/room-meta-api";

describe("mergeRoomMeta", () => {
  test("returns the incoming meta when there is no current value", () => {
    expect(mergeRoomMeta(null, { name: "Board", updatedAt: 10 })).toEqual({
      name: "Board",
      updatedAt: 10,
    });
    expect(mergeRoomMeta(null, { name: null, updatedAt: null })).toEqual({
      name: null,
      updatedAt: null,
    });
  });

  test("keeps the newest updatedAt regardless of arrival order", () => {
    const older = { name: "Old", updatedAt: 100 };
    const newer = { name: "New", updatedAt: 200 };

    expect(mergeRoomMeta(older, newer)).toEqual(newer);
    expect(mergeRoomMeta(newer, older)).toEqual(newer);
  });

  test("a newer clear (null name) wins over an older name", () => {
    expect(
      mergeRoomMeta(
        { name: "Board", updatedAt: 100 },
        { name: null, updatedAt: 150 }
      )
    ).toEqual({ name: null, updatedAt: 150 });
    expect(
      mergeRoomMeta(
        { name: null, updatedAt: 150 },
        { name: "Board", updatedAt: 100 }
      )
    ).toEqual({ name: null, updatedAt: 150 });
  });

  test("treats missing timestamps as older than dated meta", () => {
    expect(
      mergeRoomMeta(
        { name: "Stale fetch", updatedAt: null },
        { name: "Live", updatedAt: 5 }
      )
    ).toEqual({ name: "Live", updatedAt: 5 });
    expect(
      mergeRoomMeta(
        { name: "Live", updatedAt: 5 },
        { name: "Stale fetch", updatedAt: null }
      )
    ).toEqual({ name: "Live", updatedAt: 5 });
  });

  test("equal timestamps prefer the incoming observation", () => {
    expect(
      mergeRoomMeta(
        { name: "A", updatedAt: 42 },
        { name: "B", updatedAt: 42 }
      )
    ).toEqual({ name: "B", updatedAt: 42 });
    expect(
      mergeRoomMeta(
        { name: "A", updatedAt: null },
        { name: null, updatedAt: null }
      )
    ).toEqual({ name: null, updatedAt: null });
  });
});

describe("mapRoomNameErrorMessage", () => {
  test("maps INVALID_TOKEN to an unlock hint", () => {
    const error = new RoomMetaApiError("Invalid token", {
      code: "INVALID_TOKEN",
      status: 401,
    });
    expect(mapRoomNameErrorMessage(error)).toBe(
      "Unlock editing to rename this room."
    );
    expect(mapRoomNameErrorMessage({ status: 401 })).toBe(
      "Unlock editing to rename this room."
    );
  });

  test("maps RATE_LIMITED to a retry delay in seconds", () => {
    const error = new RoomMetaApiError("Too many renames", {
      code: "RATE_LIMITED",
      status: 429,
      retryAfterSeconds: 12,
    });
    expect(mapRoomNameErrorMessage(error)).toBe(
      "Too many renames. Try again in 12s."
    );
    expect(
      mapRoomNameErrorMessage({
        code: "RATE_LIMITED",
        retryAfterSeconds: 2.2,
      })
    ).toBe("Too many renames. Try again in 3s.");
    expect(mapRoomNameErrorMessage({ code: "RATE_LIMITED" })).toBe(
      `Too many renames. Try again in ${DEFAULT_RENAME_RETRY_SECONDS}s.`
    );
    expect(
      mapRoomNameErrorMessage({ status: 429, retryAfterSeconds: 0 })
    ).toBe("Too many renames. Try again in 1s.");
  });

  test("maps network failures and unknown errors", () => {
    const network = new RoomMetaApiError("Couldn't reach the room", {
      code: "NETWORK_ERROR",
    });
    expect(mapRoomNameErrorMessage(network)).toBe("Couldn't reach the room.");
    expect(mapRoomNameErrorMessage(new Error("boom"))).toBe(
      "Couldn't rename the room. Try again."
    );
    expect(mapRoomNameErrorMessage(null)).toBe(
      "Couldn't rename the room. Try again."
    );
    expect(mapRoomNameErrorMessage({ code: "INVALID_ROOM_NAME" })).toBe(
      "That room name isn't valid."
    );
  });
});
