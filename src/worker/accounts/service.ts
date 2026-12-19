import {
  DEFAULT_LOGIN_NEXT_PATH,
  DASHBOARD_ROOM_LIMIT,
  LOGIN_TOKEN_TTL_MS,
  MAGIC_LINK_EMAIL_RATE_LIMIT,
  MAGIC_LINK_IP_RATE_LIMIT,
  SESSION_TTL_MS,
  type AccountUser,
  type DashboardRoom,
} from "../../types/account.schema";
import { getErrorMessage } from "../http";
import { logError, logEvent } from "../log";
import {
  buildMagicLinkEmail,
  buildMagicLinkUrl,
  isDevLinksEnabled,
  isEmailConfigured,
  resolveAppOrigin,
  sendResendEmail,
  type AccountsEnv,
  type EmailFetch,
} from "./email";
import { GOOGLE_PROVIDER, type GoogleIdentityClaims } from "./google";
import {
  clearRoomOwner,
  consumeAuthRateLimit,
  consumeLoginToken,
  deleteLoginToken,
  deleteRoomMember,
  deleteSession,
  extendSession,
  getDashboardRoom,
  getLoginToken,
  getRoom,
  getSession,
  getUserByEmail,
  getUserById,
  getUserIdentity,
  insertLoginToken,
  insertRoomIfAbsent,
  insertSession,
  insertUserIdentityIfAbsent,
  insertUserIfAbsent,
  listDashboardRooms,
  setRoomMemberPinned,
  toAccountUser,
  tryClaimRoomOwner,
  updateRoomNameIfRowExists,
  updateUserDisplayName,
  upsertOwnerMembership,
  upsertRoomForVisit,
  upsertVisitMembership,
  type AccountDb,
  type UserRecord,
} from "./store";
import {
  generateAccountToken,
  generateRoomId,
  generateUserId,
  hashAccountToken,
  isAccountTokenFormat,
  verifyAccountTokenHash,
  type RandomBytes,
} from "./tokens";
import {
  isValidNextPath,
  normalizeEmail,
  sanitizeNextPath,
} from "./validation";

// --- magic links ------------------------------------------------------------

export interface MagicLinkRequestParams {
  email: string;
  next: string;
  clientIp: string;
  requestUrl: string;
  now?: number;
  fetchImpl?: EmailFetch;
  randomBytes?: RandomBytes;
}

export type MagicLinkRequestResult =
  | { ok: true; devLink?: string }
  | { ok: false; code: "RATE_LIMITED"; retryAfterSeconds: number }
  | { ok: false; code: "EMAIL_SEND_FAILED" };

/**
 * Create a single-use magic link and either return it in dev mode
 * (`AUTH_DEV_LINKS=1`, no email) or send it through Resend. When neither dev
 * links nor email delivery is configured, logs `auth.email_unconfigured` and
 * reports success without storing a token (no account enumeration).
 */
export const requestMagicLink = async (
  db: AccountDb,
  env: AccountsEnv,
  params: MagicLinkRequestParams
): Promise<MagicLinkRequestResult> => {
  const now = params.now ?? Date.now();
  const emailHash = await hashAccountToken(params.email);
  const ipHash = await hashAccountToken(params.clientIp);

  const emailLimit = await consumeAuthRateLimit(
    db,
    `magic-link:email:${emailHash}`,
    MAGIC_LINK_EMAIL_RATE_LIMIT.maxRequests,
    MAGIC_LINK_EMAIL_RATE_LIMIT.windowMs,
    now
  );
  if (!emailLimit.allowed) {
    logEvent("auth.rate_limited", {
      scope: "email",
      retryAfterSeconds: emailLimit.retryAfterSeconds,
    });
    return {
      ok: false,
      code: "RATE_LIMITED",
      retryAfterSeconds: emailLimit.retryAfterSeconds,
    };
  }
  const ipLimit = await consumeAuthRateLimit(
    db,
    `magic-link:ip:${ipHash}`,
    MAGIC_LINK_IP_RATE_LIMIT.maxRequests,
    MAGIC_LINK_IP_RATE_LIMIT.windowMs,
    now
  );
  if (!ipLimit.allowed) {
    logEvent("auth.rate_limited", {
      scope: "ip",
      retryAfterSeconds: ipLimit.retryAfterSeconds,
    });
    return {
      ok: false,
      code: "RATE_LIMITED",
      retryAfterSeconds: ipLimit.retryAfterSeconds,
    };
  }

  const devLinks = isDevLinksEnabled(env);
  const emailConfigured = isEmailConfigured(env);
  if (!devLinks && !emailConfigured) {
    logEvent("auth.email_unconfigured", {});
    return { ok: true };
  }

  const token = generateAccountToken(params.randomBytes);
  const tokenHash = await hashAccountToken(token);
  await insertLoginToken(db, {
    tokenHash,
    email: params.email,
    nextPath: params.next,
    createdAt: now,
    expiresAt: now + LOGIN_TOKEN_TTL_MS,
    usedAt: null,
  });

  const origin = resolveAppOrigin(env, params.requestUrl);
  const verifyUrl = buildMagicLinkUrl(origin, token, params.next);

  if (devLinks) {
    logEvent("auth.magic_link_created", { emailHash, dev: true });
    return { ok: true, devLink: verifyUrl };
  }

  const result = await sendResendEmail({
    apiKey: (env.RESEND_API_KEY ?? "").trim(),
    from: (env.EMAIL_FROM ?? "").trim(),
    to: params.email,
    content: buildMagicLinkEmail(verifyUrl),
    fetchImpl: params.fetchImpl,
  });
  if (!result.ok) {
    try {
      await deleteLoginToken(db, tokenHash);
    } catch {
      // The undelivered token still expires on its own.
    }
    logEvent("auth.email_failed", { status: result.status });
    return { ok: false, code: "EMAIL_SEND_FAILED" };
  }
  logEvent("auth.magic_link_sent", { emailHash });
  return { ok: true };
};

export type VerifyMagicLinkResult =
  | {
      ok: true;
      user: AccountUser;
      sessionToken: string;
      nextPath: string;
    }
  | { ok: false };

/**
 * Consume a single-use login token (15-minute expiry), create the user when
 * new, and start a fresh session. Returns ok:false for unknown, used, or
 * expired tokens.
 */
export const verifyMagicLinkToken = async (
  db: AccountDb,
  rawToken: unknown,
  queryNext: unknown,
  options: { now?: number; randomBytes?: RandomBytes } = {}
): Promise<VerifyMagicLinkResult> => {
  if (!isAccountTokenFormat(rawToken)) {
    return { ok: false };
  }
  const now = options.now ?? Date.now();
  const tokenHash = await hashAccountToken(rawToken);
  const record = await getLoginToken(db, tokenHash);
  if (
    !record ||
    record.usedAt !== null ||
    record.expiresAt <= now ||
    !(await verifyAccountTokenHash(rawToken, record.tokenHash))
  ) {
    return { ok: false };
  }
  const consumed = await consumeLoginToken(db, tokenHash, now);
  if (!consumed) {
    return { ok: false };
  }

  const email = normalizeEmail(record.email);
  if (!email) {
    return { ok: false };
  }
  let user = await getUserByEmail(db, email);
  if (!user) {
    await insertUserIfAbsent(db, {
      id: generateUserId(options.randomBytes),
      email,
      displayName: null,
      createdAt: now,
    });
    user = await getUserByEmail(db, email);
  }
  if (!user) {
    throw new Error("Failed to load user after magic link verification");
  }

  const sessionToken = await startSession(db, user.id, now, options.randomBytes);

  const nextPath = isValidNextPath(queryNext)
    ? queryNext
    : sanitizeNextPath(record.nextPath, DEFAULT_LOGIN_NEXT_PATH);

  logEvent("auth.login", { userId: user.id });
  return {
    ok: true,
    user: toAccountUser(user),
    sessionToken,
    nextPath,
  };
};

const startSession = async (
  db: AccountDb,
  userId: string,
  now: number,
  randomBytes?: RandomBytes
): Promise<string> => {
  const sessionToken = generateAccountToken(randomBytes);
  const sessionHash = await hashAccountToken(sessionToken);
  await insertSession(db, {
    tokenHash: sessionHash,
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    lastSeenAt: now,
  });
  return sessionToken;
};

// --- Google sign-in ---------------------------------------------------------

export interface GoogleSignInUserResult {
  user: UserRecord;
  /** True when this call created a new account. */
  created: boolean;
  /** True when an existing account with the same email was linked. */
  linked: boolean;
}

/**
 * Resolve the account for a verified Google identity:
 * 1. known (provider, subject) identity wins;
 * 2. otherwise the same normalized email links to an existing account
 *    (carrying over magic-link accounts);
 * 3. otherwise create a user with the Google name as display name.
 */
export const findOrLinkOrCreateGoogleUser = async (
  db: AccountDb,
  identity: GoogleIdentityClaims,
  options: { now?: number; randomBytes?: RandomBytes } = {}
): Promise<GoogleSignInUserResult> => {
  const now = options.now ?? Date.now();
  const existingIdentity = await getUserIdentity(
    db,
    GOOGLE_PROVIDER,
    identity.subject
  );
  if (existingIdentity) {
    const existingUser = await getUserById(db, existingIdentity.userId);
    if (existingUser) {
      return { user: existingUser, created: false, linked: false };
    }
  }

  let user = await getUserByEmail(db, identity.email);
  let created = false;
  let linked = false;
  if (user) {
    linked = true;
  } else {
    const candidateId = generateUserId(options.randomBytes);
    await insertUserIfAbsent(db, {
      id: candidateId,
      email: identity.email,
      displayName: identity.displayName,
      createdAt: now,
    });
    user = await getUserByEmail(db, identity.email);
    if (!user) {
      throw new Error("Failed to load user after Google sign-in");
    }
    created = user.id === candidateId;
  }

  const inserted = await insertUserIdentityIfAbsent(db, {
    provider: GOOGLE_PROVIDER,
    subject: identity.subject,
    userId: user.id,
    email: identity.email,
    createdAt: now,
  });
  if (!inserted) {
    const linkedIdentity = await getUserIdentity(
      db,
      GOOGLE_PROVIDER,
      identity.subject
    );
    if (linkedIdentity && linkedIdentity.userId !== user.id) {
      const linkedUser = await getUserById(db, linkedIdentity.userId);
      if (linkedUser) {
        return { user: linkedUser, created: false, linked: false };
      }
    }
  }
  return { user, created, linked };
};

export interface GoogleSignInResult {
  user: AccountUser;
  sessionToken: string;
  nextPath: string;
}

/** Complete Google sign-in: find/link/create the user and start a session. */
export const signInWithGoogle = async (
  db: AccountDb,
  claims: GoogleIdentityClaims,
  options: { next?: unknown; now?: number; randomBytes?: RandomBytes } = {}
): Promise<GoogleSignInResult> => {
  const now = options.now ?? Date.now();
  const resolved = await findOrLinkOrCreateGoogleUser(db, claims, {
    now,
    randomBytes: options.randomBytes,
  });
  const sessionToken = await startSession(
    db,
    resolved.user.id,
    now,
    options.randomBytes
  );
  const nextPath = sanitizeNextPath(options.next, DEFAULT_LOGIN_NEXT_PATH);
  logEvent("auth.login", { userId: resolved.user.id, provider: GOOGLE_PROVIDER });
  return {
    user: toAccountUser(resolved.user),
    sessionToken,
    nextPath,
  };
};

// --- sessions ---------------------------------------------------------------

export interface AuthenticatedSession {
  user: AccountUser;
  userId: string;
  sessionHash: string;
}

/**
 * Resolve an `exr_session` cookie token to a user with a 30-day sliding
 * expiry. Expired sessions are deleted; malformed tokens never hit D1.
 */
export const authenticateSession = async (
  db: AccountDb,
  rawToken: unknown,
  now: number = Date.now()
): Promise<AuthenticatedSession | null> => {
  if (!isAccountTokenFormat(rawToken)) {
    return null;
  }
  const tokenHash = await hashAccountToken(rawToken);
  const session = await getSession(db, tokenHash);
  if (!session) {
    return null;
  }
  if (!(await verifyAccountTokenHash(rawToken, session.tokenHash))) {
    return null;
  }
  if (session.expiresAt <= now) {
    try {
      await deleteSession(db, session.tokenHash);
    } catch {
      // Expired sessions are not usable even if cleanup fails.
    }
    return null;
  }
  const user = await getUserById(db, session.userId);
  if (!user) {
    return null;
  }
  try {
    await extendSession(db, session.tokenHash, now + SESSION_TTL_MS, now);
  } catch (error) {
    logError("persistence.failed", {
      operation: "session.extend",
      error: getErrorMessage(error),
    });
  }
  return {
    user: toAccountUser(user),
    userId: user.id,
    sessionHash: session.tokenHash,
  };
};

/** Delete the caller's session. Returns null when the cookie is not valid. */
export const logoutSession = async (
  db: AccountDb,
  rawToken: unknown,
  now: number = Date.now()
): Promise<AuthenticatedSession | null> => {
  const session = await authenticateSession(db, rawToken, now);
  if (!session) {
    return null;
  }
  await deleteSession(db, session.sessionHash);
  logEvent("auth.logout", { userId: session.userId });
  return session;
};

export const setUserDisplayName = async (
  db: AccountDb,
  userId: string,
  displayName: string | null
): Promise<AccountUser | null> => {
  await updateUserDisplayName(db, userId, displayName);
  const user = await getUserById(db, userId);
  return user ? toAccountUser(user) : null;
};

// --- dashboard rooms --------------------------------------------------------

export type ClaimDashboardRoomResult =
  | { ok: true; created: boolean; roomId: string }
  | { ok: false; code: "ROOM_ALREADY_OWNED" };

/**
 * Create a new room row (owner = caller) or claim an existing ownerless room.
 * Already owned by the caller is an idempotent success (`created: false`);
 * owned by anyone else conflicts.
 */
export const claimOrCreateDashboardRoom = async (
  db: AccountDb,
  userId: string,
  input: { roomId: string | null; now?: number; randomBytes?: RandomBytes }
): Promise<ClaimDashboardRoomResult> => {
  const now = input.now ?? Date.now();
  const roomId = input.roomId ?? generateRoomId(input.randomBytes);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const existing = await getRoom(db, roomId);
    if (!existing) {
      const inserted = await insertRoomIfAbsent(db, {
        roomId,
        ownerId: userId,
        name: null,
        createdAt: now,
        updatedAt: now,
      });
      if (!inserted) {
        continue;
      }
      await upsertOwnerMembership(db, userId, roomId, now);
      return { ok: true, created: true, roomId };
    }
    if (existing.ownerId === userId) {
      await upsertOwnerMembership(db, userId, roomId, now);
      return { ok: true, created: false, roomId };
    }
    if (existing.ownerId === null) {
      const claimed = await tryClaimRoomOwner(db, roomId, userId, now);
      if (!claimed) {
        continue;
      }
      await upsertOwnerMembership(db, userId, roomId, now);
      return { ok: true, created: true, roomId };
    }
    return { ok: false, code: "ROOM_ALREADY_OWNED" };
  }
  return { ok: false, code: "ROOM_ALREADY_OWNED" };
};

export const listUserDashboardRooms = (
  db: AccountDb,
  userId: string
): Promise<DashboardRoom[]> =>
  listDashboardRooms(db, userId, DASHBOARD_ROOM_LIMIT);

export const readDashboardRoom = (
  db: AccountDb,
  userId: string,
  roomId: string
): Promise<DashboardRoom | null> => getDashboardRoom(db, userId, roomId);

/** Record a room open and refresh the stored room name from DO meta. */
export const recordRoomVisit = async (
  db: AccountDb,
  userId: string,
  roomId: string,
  meta: { known: boolean; name: string | null },
  now: number = Date.now()
): Promise<void> => {
  await upsertRoomForVisit(
    db,
    roomId,
    meta.known ? meta.name : null,
    meta.known,
    now
  );
  await upsertVisitMembership(db, userId, roomId, now);
};

export const updateDashboardRoomPinned = async (
  db: AccountDb,
  userId: string,
  roomId: string,
  pinned: boolean
): Promise<DashboardRoom | null> => {
  const updated = await setRoomMemberPinned(db, userId, roomId, pinned);
  if (!updated) {
    return null;
  }
  return getDashboardRoom(db, userId, roomId);
};

export type RemoveDashboardRoomResult =
  | { ok: true; released: boolean }
  | { ok: false; code: "NOT_ROOM_OWNER" };

/**
 * Remove the caller's dashboard row. With `release`, an owner also clears
 * room ownership (D1 row; the caller then clears the DO owner record).
 */
export const removeDashboardRoom = async (
  db: AccountDb,
  userId: string,
  roomId: string,
  release: boolean,
  now: number = Date.now()
): Promise<RemoveDashboardRoomResult> => {
  if (release) {
    const room = await getRoom(db, roomId);
    if (!room || room.ownerId !== userId) {
      return { ok: false, code: "NOT_ROOM_OWNER" };
    }
    const cleared = await clearRoomOwner(db, roomId, userId, now);
    if (!cleared) {
      return { ok: false, code: "NOT_ROOM_OWNER" };
    }
    await deleteRoomMember(db, userId, roomId);
    return { ok: true, released: true };
  }
  await deleteRoomMember(db, userId, roomId);
  return { ok: true, released: false };
};

/** Best-effort D1 room name refresh from DO room metadata. */
export const syncDashboardRoomName = (
  db: AccountDb,
  roomId: string,
  name: string | null,
  now: number = Date.now()
): Promise<boolean> => updateRoomNameIfRowExists(db, roomId, name, now);
