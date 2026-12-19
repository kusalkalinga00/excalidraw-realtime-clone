import type {
  AccountUser,
  DashboardRoom,
  DashboardRoomRole,
} from "../../types/account.schema";
import { DASHBOARD_ROOM_LIMIT } from "../../types/account.schema";

/**
 * Minimal structural subset of D1Database used by the accounts repository.
 * Lets unit tests run the exact SQL against an in-memory bun:sqlite adapter.
 */
export interface AccountDbStatement {
  bind(...values: unknown[]): AccountDbStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  first<T = unknown>(colName: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

export interface AccountDb {
  prepare(query: string): AccountDbStatement;
}

export interface UserRecord {
  id: string;
  email: string;
  displayName: string | null;
  createdAt: number;
}

export interface LoginTokenRecord {
  tokenHash: string;
  email: string;
  nextPath: string | null;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number | null;
}

export interface UserIdentityRecord {
  provider: string;
  subject: string;
  userId: string;
  email: string | null;
  createdAt: number;
}

export interface RoomRecord {
  roomId: string;
  ownerId: string | null;
  name: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface RoomMemberRecord {
  userId: string;
  roomId: string;
  role: DashboardRoomRole;
  lastOpenedAt: number | null;
  pinned: boolean;
  createdAt: number;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  created_at: number;
}

interface LoginTokenRow {
  token_hash: string;
  email: string;
  next_path: string | null;
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

interface SessionRow {
  token_hash: string;
  user_id: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number | null;
}

interface UserIdentityRow {
  provider: string;
  subject: string;
  user_id: string;
  email: string | null;
  created_at: number;
}

interface RoomRow {
  room_id: string;
  owner_id: string | null;
  name: string | null;
  created_at: number;
  updated_at: number;
}

interface RoomMemberRow {
  user_id: string;
  room_id: string;
  role: string;
  last_opened_at: number | null;
  pinned: number | boolean;
  created_at: number;
}

interface DashboardRoomRow {
  room_id: string;
  name: string | null;
  role: string;
  created_at: number | null;
  last_opened_at: number | null;
  pinned: number | boolean;
}

const mapUser = (row: UserRow): UserRecord => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name ?? null,
  createdAt: row.created_at,
});

const mapLoginToken = (row: LoginTokenRow): LoginTokenRecord => ({
  tokenHash: row.token_hash,
  email: row.email,
  nextPath: row.next_path ?? null,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  usedAt: row.used_at ?? null,
});

const mapUserIdentity = (row: UserIdentityRow): UserIdentityRecord => ({
  provider: row.provider,
  subject: row.subject,
  userId: row.user_id,
  email: row.email ?? null,
  createdAt: row.created_at,
});

const mapSession = (row: SessionRow): SessionRecord => ({
  tokenHash: row.token_hash,
  userId: row.user_id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  lastSeenAt: row.last_seen_at ?? null,
});

const mapRoom = (row: RoomRow): RoomRecord => ({
  roomId: row.room_id,
  ownerId: row.owner_id ?? null,
  name: row.name ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapRoomMember = (row: RoomMemberRow): RoomMemberRecord => ({
  userId: row.user_id,
  roomId: row.room_id,
  role: row.role === "owner" ? "owner" : "member",
  lastOpenedAt: row.last_opened_at ?? null,
  pinned: Boolean(row.pinned),
  createdAt: row.created_at,
});

const mapDashboardRoom = (row: DashboardRoomRow): DashboardRoom => ({
  roomId: row.room_id,
  name: row.name ?? null,
  role: row.role === "owner" ? "owner" : "member",
  createdAt: row.created_at ?? null,
  lastOpenedAt: row.last_opened_at ?? null,
  pinned: Boolean(row.pinned),
});

export const toAccountUser = (user: UserRecord): AccountUser => ({
  id: user.id,
  email: user.email,
  displayName: user.displayName,
  createdAt: user.createdAt,
});

const readChanges = (result: { meta?: { changes?: number } }): number =>
  typeof result.meta?.changes === "number" ? result.meta.changes : 0;

// --- users -----------------------------------------------------------------

export const getUserByEmail = async (
  db: AccountDb,
  email: string
): Promise<UserRecord | null> => {
  const row = await db
    .prepare(
      "SELECT id, email, display_name, created_at FROM users WHERE email = ?"
    )
    .bind(email)
    .first<UserRow>();
  return row ? mapUser(row) : null;
};

export const getUserById = async (
  db: AccountDb,
  userId: string
): Promise<UserRecord | null> => {
  const row = await db
    .prepare(
      "SELECT id, email, display_name, created_at FROM users WHERE id = ?"
    )
    .bind(userId)
    .first<UserRow>();
  return row ? mapUser(row) : null;
};

export const insertUserIfAbsent = async (
  db: AccountDb,
  user: UserRecord
): Promise<void> => {
  await db
    .prepare(
      "INSERT OR IGNORE INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)"
    )
    .bind(user.id, user.email, user.displayName, user.createdAt)
    .run();
};

export const updateUserDisplayName = async (
  db: AccountDb,
  userId: string,
  displayName: string | null
): Promise<void> => {
  await db
    .prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(displayName, userId)
    .run();
};

// --- login tokens ----------------------------------------------------------

export const insertLoginToken = async (
  db: AccountDb,
  record: LoginTokenRecord
): Promise<void> => {
  await db
    .prepare(
      "INSERT INTO login_tokens (token_hash, email, next_path, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(
      record.tokenHash,
      record.email,
      record.nextPath,
      record.createdAt,
      record.expiresAt,
      record.usedAt
    )
    .run();
};

export const getLoginToken = async (
  db: AccountDb,
  tokenHash: string
): Promise<LoginTokenRecord | null> => {
  const row = await db
    .prepare(
      "SELECT token_hash, email, next_path, created_at, expires_at, used_at FROM login_tokens WHERE token_hash = ?"
    )
    .bind(tokenHash)
    .first<LoginTokenRow>();
  return row ? mapLoginToken(row) : null;
};

/** Atomically mark a single-use token as used; false when unknown/used/expired. */
export const consumeLoginToken = async (
  db: AccountDb,
  tokenHash: string,
  nowMs: number
): Promise<boolean> => {
  const result = await db
    .prepare(
      "UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?"
    )
    .bind(nowMs, tokenHash, nowMs)
    .run();
  return readChanges(result) > 0;
};

export const deleteLoginToken = async (
  db: AccountDb,
  tokenHash: string
): Promise<void> => {
  await db
    .prepare("DELETE FROM login_tokens WHERE token_hash = ?")
    .bind(tokenHash)
    .run();
};

// --- external identities (Google sign-in) ----------------------------------

export const getUserIdentity = async (
  db: AccountDb,
  provider: string,
  subject: string
): Promise<UserIdentityRecord | null> => {
  const row = await db
    .prepare(
      "SELECT provider, subject, user_id, email, created_at FROM user_identities WHERE provider = ? AND subject = ?"
    )
    .bind(provider, subject)
    .first<UserIdentityRow>();
  return row ? mapUserIdentity(row) : null;
};

export const insertUserIdentityIfAbsent = async (
  db: AccountDb,
  record: UserIdentityRecord
): Promise<boolean> => {
  const result = await db
    .prepare(
      "INSERT OR IGNORE INTO user_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(
      record.provider,
      record.subject,
      record.userId,
      record.email,
      record.createdAt
    )
    .run();
  return readChanges(result) > 0;
};

// --- sessions --------------------------------------------------------------

export const insertSession = async (
  db: AccountDb,
  record: SessionRecord
): Promise<void> => {
  await db
    .prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(
      record.tokenHash,
      record.userId,
      record.createdAt,
      record.expiresAt,
      record.lastSeenAt
    )
    .run();
};

export const getSession = async (
  db: AccountDb,
  tokenHash: string
): Promise<SessionRecord | null> => {
  const row = await db
    .prepare(
      "SELECT token_hash, user_id, created_at, expires_at, last_seen_at FROM sessions WHERE token_hash = ?"
    )
    .bind(tokenHash)
    .first<SessionRow>();
  return row ? mapSession(row) : null;
};

export const extendSession = async (
  db: AccountDb,
  tokenHash: string,
  expiresAt: number,
  lastSeenAt: number
): Promise<void> => {
  await db
    .prepare(
      "UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?"
    )
    .bind(expiresAt, lastSeenAt, tokenHash)
    .run();
};

export const deleteSession = async (
  db: AccountDb,
  tokenHash: string
): Promise<void> => {
  await db
    .prepare("DELETE FROM sessions WHERE token_hash = ?")
    .bind(tokenHash)
    .run();
};

// --- magic-link rate limits ------------------------------------------------

export interface AuthRateLimitConsumeResult {
  allowed: boolean;
  count: number;
  resetAt: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counter stored in D1 so the 5/email and 20/IP limits hold
 * across Worker isolates. Blocked requests leave the count at the limit.
 */
export const consumeAuthRateLimit = async (
  db: AccountDb,
  key: string,
  limit: number,
  windowMs: number,
  nowMs: number
): Promise<AuthRateLimitConsumeResult> => {
  const cutoff = nowMs - windowMs;
  const row = await db
    .prepare(
      `INSERT INTO auth_rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE
           WHEN auth_rate_limits.window_start <= ? OR auth_rate_limits.window_start > ? THEN 1
           WHEN auth_rate_limits.count <= ? THEN auth_rate_limits.count + 1
           ELSE auth_rate_limits.count
         END,
         window_start = CASE
           WHEN auth_rate_limits.window_start <= ? OR auth_rate_limits.window_start > ? THEN ?
           ELSE auth_rate_limits.window_start
         END
       RETURNING window_start, count`
    )
    .bind(key, nowMs, cutoff, nowMs, limit, cutoff, nowMs, nowMs)
    .first<{ window_start: number; count: number }>();
  if (!row) {
    return {
      allowed: true,
      count: 1,
      resetAt: nowMs + windowMs,
      retryAfterSeconds: 0,
    };
  }
  const allowed = row.count <= limit;
  const resetAt = row.window_start + windowMs;
  return {
    allowed,
    count: row.count,
    resetAt,
    retryAfterSeconds: allowed
      ? 0
      : Math.max(1, Math.ceil((resetAt - nowMs) / 1000)),
  };
};

// --- rooms -----------------------------------------------------------------

export const getRoom = async (
  db: AccountDb,
  roomId: string
): Promise<RoomRecord | null> => {
  const row = await db
    .prepare(
      "SELECT room_id, owner_id, name, created_at, updated_at FROM rooms WHERE room_id = ?"
    )
    .bind(roomId)
    .first<RoomRow>();
  return row ? mapRoom(row) : null;
};

export const insertRoomIfAbsent = async (
  db: AccountDb,
  room: RoomRecord
): Promise<boolean> => {
  const result = await db
    .prepare(
      "INSERT OR IGNORE INTO rooms (room_id, owner_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(
      room.roomId,
      room.ownerId,
      room.name,
      room.createdAt,
      room.updatedAt
    )
    .run();
  return readChanges(result) > 0;
};

/** Claim ownership only when the room currently has no owner. */
export const tryClaimRoomOwner = async (
  db: AccountDb,
  roomId: string,
  userId: string,
  nowMs: number
): Promise<boolean> => {
  const result = await db
    .prepare(
      "UPDATE rooms SET owner_id = ?, updated_at = ? WHERE room_id = ? AND owner_id IS NULL"
    )
    .bind(userId, nowMs, roomId)
    .run();
  return readChanges(result) > 0;
};

/** Release ownership only when `userId` is the current owner. */
export const clearRoomOwner = async (
  db: AccountDb,
  roomId: string,
  userId: string,
  nowMs: number
): Promise<boolean> => {
  const result = await db
    .prepare(
      "UPDATE rooms SET owner_id = NULL, updated_at = ? WHERE room_id = ? AND owner_id = ?"
    )
    .bind(nowMs, roomId, userId)
    .run();
  return readChanges(result) > 0;
};

/** Best-effort room meta name sync into an existing D1 room row. */
export const updateRoomNameIfRowExists = async (
  db: AccountDb,
  roomId: string,
  name: string | null,
  nowMs: number
): Promise<boolean> => {
  const result = await db
    .prepare(
      "UPDATE rooms SET name = ?, updated_at = ? WHERE room_id = ? AND name IS NOT ?"
    )
    .bind(name, nowMs, roomId, name)
    .run();
  return readChanges(result) > 0;
};

/**
 * Ensure a rooms row exists for a visit and refresh its name when the DO meta
 * fetch succeeded (`nameKnown`). Never changes ownership.
 */
export const upsertRoomForVisit = async (
  db: AccountDb,
  roomId: string,
  name: string | null,
  nameKnown: boolean,
  nowMs: number
): Promise<void> => {
  const known = nameKnown ? 1 : 0;
  await db
    .prepare(
      `INSERT INTO rooms (room_id, owner_id, name, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET
         name = CASE WHEN ? = 1 THEN excluded.name ELSE rooms.name END,
         updated_at = CASE
           WHEN ? = 1 AND rooms.name IS NOT excluded.name THEN ?
           ELSE rooms.updated_at
         END`
    )
    .bind(roomId, nameKnown ? name : null, nowMs, nowMs, known, known, nowMs)
    .run();
};

// --- room memberships / dashboard -----------------------------------------

export const getRoomMember = async (
  db: AccountDb,
  userId: string,
  roomId: string
): Promise<RoomMemberRecord | null> => {
  const row = await db
    .prepare(
      "SELECT user_id, room_id, role, last_opened_at, pinned, created_at FROM room_members WHERE user_id = ? AND room_id = ?"
    )
    .bind(userId, roomId)
    .first<RoomMemberRow>();
  return row ? mapRoomMember(row) : null;
};

/** Add/keep the caller's membership as owner without resetting dashboard prefs. */
export const upsertOwnerMembership = async (
  db: AccountDb,
  userId: string,
  roomId: string,
  nowMs: number
): Promise<void> => {
  await db
    .prepare(
      `INSERT INTO room_members (user_id, room_id, role, last_opened_at, pinned, created_at)
       VALUES (?, ?, 'owner', NULL, 0, ?)
       ON CONFLICT(user_id, room_id) DO UPDATE SET role = 'owner'`
    )
    .bind(userId, roomId, nowMs)
    .run();
};

/** Record a room open: inserts as member or updates last_opened_at, keeping ownership. */
export const upsertVisitMembership = async (
  db: AccountDb,
  userId: string,
  roomId: string,
  nowMs: number
): Promise<void> => {
  await db
    .prepare(
      `INSERT INTO room_members (user_id, room_id, role, last_opened_at, pinned, created_at)
       VALUES (?, ?, 'member', ?, 0, ?)
       ON CONFLICT(user_id, room_id) DO UPDATE SET
         last_opened_at = excluded.last_opened_at,
         role = CASE WHEN room_members.role = 'owner' THEN 'owner' ELSE 'member' END`
    )
    .bind(userId, roomId, nowMs, nowMs)
    .run();
};

export const setRoomMemberPinned = async (
  db: AccountDb,
  userId: string,
  roomId: string,
  pinned: boolean
): Promise<boolean> => {
  const result = await db
    .prepare(
      "UPDATE room_members SET pinned = ? WHERE user_id = ? AND room_id = ?"
    )
    .bind(pinned ? 1 : 0, userId, roomId)
    .run();
  return readChanges(result) > 0;
};

export const deleteRoomMember = async (
  db: AccountDb,
  userId: string,
  roomId: string
): Promise<void> => {
  await db
    .prepare("DELETE FROM room_members WHERE user_id = ? AND room_id = ?")
    .bind(userId, roomId)
    .run();
};

const DASHBOARD_ROOM_SELECT = `SELECT m.room_id AS room_id, r.name AS name, m.role AS role,
  m.created_at AS created_at, m.last_opened_at AS last_opened_at, m.pinned AS pinned
  FROM room_members m LEFT JOIN rooms r ON r.room_id = m.room_id`;

export const getDashboardRoom = async (
  db: AccountDb,
  userId: string,
  roomId: string
): Promise<DashboardRoom | null> => {
  const row = await db
    .prepare(
      `${DASHBOARD_ROOM_SELECT} WHERE m.user_id = ? AND m.room_id = ?`
    )
    .bind(userId, roomId)
    .first<DashboardRoomRow>();
  return row ? mapDashboardRoom(row) : null;
};

/** Dashboard list: pinned first, then lastOpenedAt desc (nulls last), createdAt desc. */
export const listDashboardRooms = async (
  db: AccountDb,
  userId: string,
  limit: number = DASHBOARD_ROOM_LIMIT
): Promise<DashboardRoom[]> => {
  const { results } = await db
    .prepare(
      `${DASHBOARD_ROOM_SELECT} WHERE m.user_id = ?
       ORDER BY m.pinned DESC,
         CASE WHEN m.last_opened_at IS NULL THEN 1 ELSE 0 END ASC,
         m.last_opened_at DESC,
         m.created_at DESC,
         m.room_id ASC
       LIMIT ?`
    )
    .bind(userId, limit)
    .all<DashboardRoomRow>();
  return results.map(mapDashboardRoom);
};
