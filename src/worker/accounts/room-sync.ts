import { getErrorMessage } from "../http";
import { logError } from "../log";
import { parseSessionCookie } from "./cookies";
import {
  ROOM_INTERNAL_HEADER,
  ROOM_INTERNAL_ORIGIN,
} from "./owner";
import { authenticateSession } from "./service";
import type { AccountDb } from "./store";

const getRoomStub = (env: Env, roomId: string): DurableObjectStub => {
  const id = env.DURABLE_OBJECT.idFromName(roomId);
  return env.DURABLE_OBJECT.get(id);
};

/**
 * Worker -> room Durable Object internal owner sync. The DO only accepts
 * these `/internal/*` routes with the matching `x-room-internal` header,
 * which the Worker strips from every client request before forwarding.
 */
export const pushRoomOwner = (env: Env, roomId: string, userId: string) =>
  getRoomStub(env, roomId).fetch(
    new Request(`${ROOM_INTERNAL_ORIGIN}/internal/owner`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        [ROOM_INTERNAL_HEADER]: "owner",
      },
      body: JSON.stringify({ userId }),
    })
  );

export const clearRoomOwnerInRoom = (env: Env, roomId: string, userId: string) =>
  getRoomStub(env, roomId).fetch(
    new Request(`${ROOM_INTERNAL_ORIGIN}/internal/owner`, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        [ROOM_INTERNAL_HEADER]: "owner",
      },
      body: JSON.stringify({ userId }),
    })
  );

export interface RoomMetaSnapshot {
  known: boolean;
  name: string | null;
}

/** Read the DO's canonical room metadata for dashboard name refresh/visit. */
export const fetchRoomMetaFromRoom = async (
  env: Env,
  roomId: string
): Promise<RoomMetaSnapshot> => {
  try {
    const response = await getRoomStub(env, roomId).fetch(
      new Request(`${ROOM_INTERNAL_ORIGIN}/internal/meta`, {
        method: "GET",
        headers: { [ROOM_INTERNAL_HEADER]: "meta" },
      })
    );
    if (!response.ok) {
      await response.body?.cancel();
      return { known: false, name: null };
    }
    const body = (await response.json()) as { name?: unknown };
    return {
      known: true,
      name: typeof body.name === "string" ? body.name : null,
    };
  } catch {
    return { known: false, name: null };
  }
};

/**
 * Update room metadata through the existing meta logic as the room owner.
 * The DO authorizes `x-room-user-id` against its stored `"owner"` record.
 */
export const setRoomMetaAsOwner = (
  env: Env,
  roomId: string,
  userId: string,
  name: string | null
) =>
  getRoomStub(env, roomId).fetch(
    new Request(
      `${ROOM_INTERNAL_ORIGIN}/api/rooms/${encodeURIComponent(roomId)}/meta`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-room-user-id": userId,
        },
        body: JSON.stringify({ name }),
      }
    )
  );

/** Resolve the signed-in account id for a request's session cookie. */
export const resolveRequestUserId = async (
  env: Env,
  cookieHeader: string | null | undefined
): Promise<string | null> => {
  if (!env.DB) {
    return null;
  }
  const token = parseSessionCookie(cookieHeader);
  if (!token) {
    return null;
  }
  try {
    const session = await authenticateSession(
      env.DB as unknown as AccountDb,
      token
    );
    return session?.userId ?? null;
  } catch (error) {
    logError("accounts.session_lookup_failed", {
      error: getErrorMessage(error),
    });
    return null;
  }
};
