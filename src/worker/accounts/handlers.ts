import type { Context } from "hono";
import { DEFAULT_LOGIN_NEXT_PATH } from "../../types/account.schema";
import {
  isOriginAllowed,
  parseAllowedOrigins,
} from "../cors";
import {
  discardRequestBody,
  errorResponse,
  getErrorMessage,
  jsonResponse,
} from "../http";
import { logError, logEvent } from "../log";
import { validateRoomId } from "../room-id";
import { buildClearSessionCookie, buildSessionCookie, parseSessionCookie } from "./cookies";
import {
  clearRoomOwnerInRoom,
  fetchRoomMetaFromRoom,
  pushRoomOwner,
  setRoomMetaAsOwner,
} from "./room-sync";
import {
  GOOGLE_OAUTH_STATE_TTL_MS,
  GOOGLE_START_IP_RATE_LIMIT,
  buildClearOAuthStateCookie,
  buildGoogleAuthorizationUrl,
  buildGoogleRedirectUri,
  buildOAuthStateCookie,
  exchangeGoogleAuthorizationCode,
  generateOAuthState,
  generatePkcePair,
  getGoogleConfig,
  matchesOAuthState,
  parseOAuthStateCookie,
  resolveGoogleEndpoints,
  signOAuthState,
  verifyGoogleIdToken,
  verifyOAuthState,
  type OAuthStatePayload,
} from "./google";
import {
  authenticateSession,
  claimOrCreateDashboardRoom,
  listUserDashboardRooms,
  logoutSession,
  readDashboardRoom,
  recordRoomVisit,
  removeDashboardRoom,
  requestMagicLink,
  setUserDisplayName,
  signInWithGoogle,
  syncDashboardRoomName,
  updateDashboardRoomPinned,
  verifyMagicLinkToken,
  type AuthenticatedSession,
} from "./service";
import { consumeAuthRateLimit, type AccountDb } from "./store";
import { hashAccountToken } from "./tokens";
import {
  sanitizeNextPath,
  validateCreateRoomRequestBody,
  validateMagicLinkRequestBody,
  validatePinRoomBody,
  validateUpdateMeBody,
} from "./validation";

export const ACCOUNT_BODY_MAX_BYTES = 4 * 1024;
export const LINK_EXPIRED_REDIRECT = "/login?error=link_expired";
export const GOOGLE_FAILED_REDIRECT = "/login?error=google_failed";
export const GOOGLE_CANCELLED_REDIRECT = "/login?error=google_cancelled";

type AppContext = Context<{ Bindings: Env }>;

export const getAccountDb = (env: Env): AccountDb | null =>
  env.DB ? (env.DB as unknown as AccountDb) : null;

export const accountsDisabledResponse = (): Response =>
  errorResponse(
    "ACCOUNTS_DISABLED",
    "Accounts are not enabled on this deployment",
    501
  );

export const googleNotConfiguredResponse = (): Response =>
  errorResponse(
    "GOOGLE_NOT_CONFIGURED",
    "Google sign-in is not configured on this deployment",
    501
  );

const redirectResponse = (
  location: string,
  cookies: string[] = []
): Response => {
  const headers = new Headers();
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
  return new Response(null, { status: 302, headers });
};

const getClientIp = (c: AppContext): string => {
  const headerIp = c.req.header("CF-Connecting-IP")?.trim();
  return headerIp && headerIp.length > 0 ? headerIp : "local";
};

const hasRequestBody = (request: Request): boolean => {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null) {
    const numeric = Number(contentLength);
    if (Number.isFinite(numeric) && numeric > 0) {
      return true;
    }
  }
  return request.headers.get("Transfer-Encoding") !== null;
};

/**
 * CSRF defence for account mutations: disallowed cross-origin requests are
 * rejected explicitly (the CORS layer alone lets non-preflighted requests
 * through), and any request with a body must be `application/json`.
 */
export const guardAccountMutation = (
  request: Request,
  env: Env
): Response | null => {
  const origin = request.headers.get("Origin");
  if (origin !== null) {
    const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);
    if (!isOriginAllowed(origin, request.url, allowed)) {
      return errorResponse("ORIGIN_NOT_ALLOWED", "Origin not allowed", 403);
    }
  }
  if (hasRequestBody(request)) {
    const contentType = request.headers.get("Content-Type");
    const mediaType =
      contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (mediaType !== "application/json") {
      return errorResponse(
        "INVALID_BODY",
        "Content-Type must be application/json",
        400
      );
    }
  }
  return null;
};

const readJsonBody = async (
  request: Request,
  options: { allowEmptyObject?: boolean } = {}
): Promise<
  { ok: true; body: unknown } | { ok: false; response: Response }
> => {
  const invalidBody = (message: string): Response =>
    errorResponse("INVALID_BODY", message, 400);
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null) {
    const numericLength = Number(declaredLength);
    if (
      Number.isFinite(numericLength) &&
      numericLength > ACCOUNT_BODY_MAX_BYTES
    ) {
      await discardRequestBody(request);
      return {
        ok: false,
        response: invalidBody(
          `Request body must be at most ${ACCOUNT_BODY_MAX_BYTES} bytes`
        ),
      };
    }
  }
  let buffer: ArrayBuffer;
  try {
    buffer = await request.arrayBuffer();
  } catch {
    return {
      ok: false,
      response: invalidBody("Failed to read request body"),
    };
  }
  if (buffer.byteLength > ACCOUNT_BODY_MAX_BYTES) {
    return {
      ok: false,
      response: invalidBody(
        `Request body must be at most ${ACCOUNT_BODY_MAX_BYTES} bytes`
      ),
    };
  }
  if (buffer.byteLength === 0) {
    if (options.allowEmptyObject) {
      return { ok: true, body: {} };
    }
    return {
      ok: false,
      response: invalidBody("Request body must be valid JSON"),
    };
  }
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: false,
    }).decode(buffer);
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      response: invalidBody("Request body must be valid JSON"),
    };
  }
};

type SessionResult =
  | { ok: true; db: AccountDb; session: AuthenticatedSession }
  | { ok: false; response: Response };

const requireSession = async (c: AppContext): Promise<SessionResult> => {
  const db = getAccountDb(c.env);
  if (!db) {
    return { ok: false, response: accountsDisabledResponse() };
  }
  const token = parseSessionCookie(c.req.header("Cookie"));
  if (!token) {
    return {
      ok: false,
      response: errorResponse("UNAUTHENTICATED", "Sign in required", 401),
    };
  }
  try {
    const session = await authenticateSession(db, token);
    if (!session) {
      return {
        ok: false,
        response: errorResponse("UNAUTHENTICATED", "Sign in required", 401),
      };
    }
    return { ok: true, db, session };
  } catch (error) {
    logError("accounts.session_lookup_failed", {
      error: getErrorMessage(error),
    });
    return {
      ok: false,
      response: errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to load session",
        500
      ),
    };
  }
};

export const handleRequestMagicLink = async (
  c: AppContext
): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const parsed = await readJsonBody(c.req.raw);
  if (!parsed.ok) {
    return parsed.response;
  }
  const validation = validateMagicLinkRequestBody(parsed.body);
  if (!validation.ok) {
    return errorResponse(validation.code, validation.message, 400);
  }
  try {
    const result = await requestMagicLink(db, c.env, {
      email: validation.email,
      next: validation.next,
      clientIp: getClientIp(c),
      requestUrl: c.req.url,
    });
    if (!result.ok) {
      if (result.code === "RATE_LIMITED") {
        return errorResponse(
          "RATE_LIMITED",
          "Too many magic link requests",
          429,
          { retryAfterSeconds: result.retryAfterSeconds }
        );
      }
      return errorResponse(
        "EMAIL_SEND_FAILED",
        "Failed to send login email",
        502
      );
    }
    return jsonResponse(
      result.devLink ? { ok: true, devLink: result.devLink } : { ok: true },
      202
    );
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.magic_link",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to request login", 500);
  }
};

export const handleVerifyMagicLink = async (
  c: AppContext
): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    return accountsDisabledResponse();
  }
  const token = c.req.query("token");
  const next = c.req.query("next");
  try {
    const result = await verifyMagicLinkToken(db, token, next);
    if (!result.ok) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: LINK_EXPIRED_REDIRECT,
          "Cache-Control": "no-store",
        },
      });
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: result.nextPath,
        "Set-Cookie": buildSessionCookie(result.sessionToken, c.req.url),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.verify",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to verify login", 500);
  }
};

/** `GET /api/auth/google/start?next=/path` — begin Google OAuth (PKCE). */
export const handleGoogleStart = async (
  c: AppContext
): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const config = getGoogleConfig(c.env);
  if (!config) {
    await discardRequestBody(c.req.raw);
    return googleNotConfiguredResponse();
  }
  const now = Date.now();
  try {
    const ipHash = await hashAccountToken(getClientIp(c));
    const limit = await consumeAuthRateLimit(
      db,
      `google-start:ip:${ipHash}`,
      GOOGLE_START_IP_RATE_LIMIT.maxRequests,
      GOOGLE_START_IP_RATE_LIMIT.windowMs,
      now
    );
    if (!limit.allowed) {
      logEvent("auth.rate_limited", {
        scope: "google",
        retryAfterSeconds: limit.retryAfterSeconds,
      });
      return errorResponse(
        "RATE_LIMITED",
        "Too many sign-in attempts",
        429,
        { retryAfterSeconds: limit.retryAfterSeconds }
      );
    }
    const next = sanitizeNextPath(
      c.req.query("next"),
      DEFAULT_LOGIN_NEXT_PATH
    );
    const state = generateOAuthState();
    const { codeVerifier, codeChallenge } = await generatePkcePair();
    const cookieValue = await signOAuthState(
      {
        state,
        codeVerifier,
        next,
        exp: now + GOOGLE_OAUTH_STATE_TTL_MS,
      },
      config.clientSecret
    );
    const redirectUri = buildGoogleRedirectUri(c.env, c.req.url);
    const authorizationUrl = buildGoogleAuthorizationUrl({
      endpoints: resolveGoogleEndpoints(c.env),
      clientId: config.clientId,
      redirectUri,
      state,
      codeChallenge,
    });
    return redirectResponse(authorizationUrl, [
      buildOAuthStateCookie(cookieValue, c.req.url),
    ]);
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.google_start",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to start Google sign-in", 500);
  }
};

/** `GET /api/auth/google/callback?code&state` — finish Google OAuth. */
export const handleGoogleCallback = async (
  c: AppContext
): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const config = getGoogleConfig(c.env);
  if (!config) {
    await discardRequestBody(c.req.raw);
    return googleNotConfiguredResponse();
  }
  const clearCookie = buildClearOAuthStateCookie(c.req.url);
  const failureRedirect = (error: "google_failed" | "google_cancelled") =>
    redirectResponse(
      error === "google_cancelled"
        ? GOOGLE_CANCELLED_REDIRECT
        : GOOGLE_FAILED_REDIRECT,
      [clearCookie]
    );

  const providerError = c.req.query("error");
  if (providerError !== undefined) {
    const cancelled = providerError === "access_denied";
    logEvent("auth.google_failed", {
      reason: cancelled ? "cancelled" : "provider_error",
    });
    return failureRedirect(cancelled ? "google_cancelled" : "google_failed");
  }

  const now = Date.now();
  const rawCookie = parseOAuthStateCookie(c.req.header("Cookie"));
  let statePayload: OAuthStatePayload | null = null;
  if (rawCookie) {
    try {
      statePayload = await verifyOAuthState(
        rawCookie,
        config.clientSecret,
        now
      );
    } catch {
      statePayload = null;
    }
  }
  const queryState = c.req.query("state");
  if (!statePayload || !matchesOAuthState(statePayload.state, queryState)) {
    logEvent("auth.google_failed", { reason: "invalid_state" });
    return failureRedirect("google_failed");
  }
  const code = c.req.query("code");
  if (!code) {
    logEvent("auth.google_failed", { reason: "missing_code" });
    return failureRedirect("google_failed");
  }
  try {
    const exchange = await exchangeGoogleAuthorizationCode({
      endpoints: resolveGoogleEndpoints(c.env),
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: buildGoogleRedirectUri(c.env, c.req.url),
      codeVerifier: statePayload.codeVerifier,
    });
    if (!exchange.ok) {
      logEvent("auth.google_failed", {
        reason: `token_${exchange.reason}`,
        status: exchange.status,
      });
      return failureRedirect("google_failed");
    }
    const verification = verifyGoogleIdToken(exchange.idToken, {
      clientId: config.clientId,
      nowMs: now,
    });
    if (!verification.ok) {
      logEvent("auth.google_failed", {
        reason: `id_token_${verification.reason}`,
      });
      return failureRedirect("google_failed");
    }
    const result = await signInWithGoogle(db, verification.claims, {
      next: statePayload.next,
      now,
    });
    return redirectResponse(result.nextPath, [
      buildSessionCookie(result.sessionToken, c.req.url),
      clearCookie,
    ]);
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.google_callback",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to complete Google sign-in", 500, {
      headers: { "Set-Cookie": clearCookie },
    });
  }
};

export const handleLogout = async (c: AppContext): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const token = parseSessionCookie(c.req.header("Cookie"));
  if (token) {
    try {
      await logoutSession(db, token);
    } catch (error) {
      logError("persistence.failed", {
        operation: "accounts.logout",
        error: getErrorMessage(error),
      });
      await discardRequestBody(c.req.raw);
      return errorResponse("PERSISTENCE_FAILED", "Failed to sign out", 500);
    }
  }
  await discardRequestBody(c.req.raw);
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": buildClearSessionCookie(c.req.url) },
  });
};

export const handleGetMe = async (c: AppContext): Promise<Response> => {
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  return jsonResponse({ user: auth.session.user }, 200);
};

export const handlePatchMe = async (c: AppContext): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  const parsed = await readJsonBody(c.req.raw);
  if (!parsed.ok) {
    return parsed.response;
  }
  const validation = validateUpdateMeBody(parsed.body);
  if (!validation.ok) {
    return errorResponse("INVALID_BODY", validation.message, 400);
  }
  try {
    const user = await setUserDisplayName(
      auth.db,
      auth.session.userId,
      validation.displayName
    );
    if (!user) {
      return errorResponse("UNAUTHENTICATED", "Sign in required", 401);
    }
    return jsonResponse({ user }, 200);
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.display_name",
      error: getErrorMessage(error),
    });
    return errorResponse(
      "PERSISTENCE_FAILED",
      "Failed to update display name",
      500
    );
  }
};

export const handleGetMyRooms = async (c: AppContext): Promise<Response> => {
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  try {
    const rooms = await listUserDashboardRooms(auth.db, auth.session.userId);
    return jsonResponse({ rooms }, 200);
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.rooms_list",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to load rooms", 500);
  }
};

export const handleCreateMyRoom = async (c: AppContext): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  const parsed = await readJsonBody(c.req.raw, { allowEmptyObject: true });
  if (!parsed.ok) {
    return parsed.response;
  }
  const validation = validateCreateRoomRequestBody(parsed.body);
  if (!validation.ok) {
    return errorResponse(validation.code, validation.message, 400);
  }
  try {
    const claim = await claimOrCreateDashboardRoom(db, auth.session.userId, {
      roomId: validation.roomId,
    });
    if (!claim.ok) {
      return errorResponse(
        "ROOM_ALREADY_OWNED",
        "Room is already owned by another account",
        409
      );
    }
    const roomId = claim.roomId;
    const userId = auth.session.userId;

    try {
      const ownerResponse = await pushRoomOwner(c.env, roomId, userId);
      if (!ownerResponse.ok) {
        await ownerResponse.body?.cancel();
        logError("accounts.owner_sync_failed", {
          operation: "claim",
          status: ownerResponse.status,
        });
        return errorResponse(
          "PERSISTENCE_FAILED",
          "Failed to sync room ownership",
          500
        );
      }
      await ownerResponse.body?.cancel();
    } catch (error) {
      logError("accounts.owner_sync_failed", {
        operation: "claim",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to sync room ownership",
        500
      );
    }

    if (validation.nameProvided) {
      try {
        const metaResponse = await setRoomMetaAsOwner(
          c.env,
          roomId,
          userId,
          validation.name
        );
        if (!metaResponse.ok) {
          await metaResponse.body?.cancel();
          logError("accounts.meta_sync_failed", {
            operation: "claim",
            status: metaResponse.status,
          });
          return errorResponse(
            "PERSISTENCE_FAILED",
            "Failed to update room name",
            500
          );
        }
        await metaResponse.body?.cancel();
      } catch (error) {
        logError("accounts.meta_sync_failed", {
          operation: "claim",
          error: getErrorMessage(error),
        });
        return errorResponse(
          "PERSISTENCE_FAILED",
          "Failed to update room name",
          500
        );
      }
    }

    const meta = await fetchRoomMetaFromRoom(c.env, roomId);
    if (meta.known) {
      try {
        await syncDashboardRoomName(db, roomId, meta.name);
      } catch (error) {
        logError("persistence.failed", {
          operation: "accounts.room_name",
          error: getErrorMessage(error),
        });
      }
    }
    const room = await readDashboardRoom(db, userId, roomId);
    if (!room) {
      return errorResponse("PERSISTENCE_FAILED", "Failed to load room", 500);
    }
    return jsonResponse({ room }, claim.created ? 201 : 200);
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.room_claim",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to claim room", 500);
  }
};

export const handleVisitMyRoom = async (c: AppContext): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const meta = await fetchRoomMetaFromRoom(c.env, roomId.roomId);
  try {
    await recordRoomVisit(
      auth.db,
      auth.session.userId,
      roomId.roomId,
      { known: meta.known, name: meta.name }
    );
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.room_visit",
      error: getErrorMessage(error),
    });
    await discardRequestBody(c.req.raw);
    return errorResponse("PERSISTENCE_FAILED", "Failed to record visit", 500);
  }
  await discardRequestBody(c.req.raw);
  return new Response(null, { status: 204 });
};

export const handlePatchMyRoom = async (c: AppContext): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const parsed = await readJsonBody(c.req.raw);
  if (!parsed.ok) {
    return parsed.response;
  }
  const validation = validatePinRoomBody(parsed.body);
  if (!validation.ok) {
    return errorResponse("INVALID_BODY", validation.message, 400);
  }
  try {
    const room = await updateDashboardRoomPinned(
      auth.db,
      auth.session.userId,
      roomId.roomId,
      validation.pinned
    );
    if (!room) {
      return errorResponse("ROOM_NOT_FOUND", "Room not found", 404);
    }
    return jsonResponse({ room }, 200);
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.room_pin",
      error: getErrorMessage(error),
    });
    return errorResponse("PERSISTENCE_FAILED", "Failed to update room", 500);
  }
};

export const handleDeleteMyRoom = async (c: AppContext): Promise<Response> => {
  const db = getAccountDb(c.env);
  if (!db) {
    await discardRequestBody(c.req.raw);
    return accountsDisabledResponse();
  }
  const guard = guardAccountMutation(c.req.raw, c.env);
  if (guard) {
    await discardRequestBody(c.req.raw);
    return guard;
  }
  const auth = await requireSession(c);
  if (!auth.ok) {
    await discardRequestBody(c.req.raw);
    return auth.response;
  }
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const release = c.req.query("release") === "1";
  try {
    const result = await removeDashboardRoom(
      auth.db,
      auth.session.userId,
      roomId.roomId,
      release
    );
    if (!result.ok) {
      await discardRequestBody(c.req.raw);
      return errorResponse(
        "NOT_ROOM_OWNER",
        "Only the room owner can release ownership",
        403
      );
    }
    if (result.released) {
      try {
        const clearResponse = await clearRoomOwnerInRoom(
          c.env,
          roomId.roomId,
          auth.session.userId
        );
        if (!clearResponse.ok) {
          logError("accounts.owner_sync_failed", {
            operation: "release",
            status: clearResponse.status,
          });
        }
        await clearResponse.body?.cancel();
      } catch (error) {
        logError("accounts.owner_sync_failed", {
          operation: "release",
          error: getErrorMessage(error),
        });
      }
    }
  } catch (error) {
    logError("persistence.failed", {
      operation: "accounts.room_remove",
      error: getErrorMessage(error),
    });
    await discardRequestBody(c.req.raw);
    return errorResponse("PERSISTENCE_FAILED", "Failed to remove room", 500);
  }
  await discardRequestBody(c.req.raw);
  return new Response(null, { status: 204 });
};
