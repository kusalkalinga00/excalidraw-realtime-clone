import { z } from "zod";

export const ROOM_OWNER_STORAGE_KEY = "owner";
export const ROOM_INTERNAL_ORIGIN = "https://room.internal";
export const ROOM_INTERNAL_HEADER = "x-room-internal";

export interface StoredRoomOwner {
  userId: string;
}

export const StoredRoomOwnerSchema = z
  .object({
    userId: z.string().min(1).max(256),
  })
  .strict();

export const sanitizeStoredRoomOwner = (
  value: unknown
): StoredRoomOwner | null => {
  const result = StoredRoomOwnerSchema.safeParse(value);
  return result.success ? { userId: result.data.userId } : null;
};

/** Whether a socket/request's captured account id matches the stored owner. */
export const isRoomOwnerUserId = (
  userId: string | undefined,
  owner: StoredRoomOwner | null
): boolean =>
  typeof userId === "string" &&
  userId.length > 0 &&
  owner !== null &&
  owner.userId === userId;

/** Pure owner grant rule: only the matching user id gets the `"owner"` grant. */
export const ownerGrantForUserId = (
  userId: string | undefined,
  owner: StoredRoomOwner | null
): "owner" | null => (isRoomOwnerUserId(userId, owner) ? "owner" : null);
