import { Hono, type Context } from "hono";
import { runAccountCleanup } from "./accounts/cleanup";
import { isDevLinksEnabled, isEmailConfigured } from "./accounts/email";
import { isGoogleConfigured } from "./accounts/google";
import { getAccountDb } from "./accounts/handlers";
import { mountAccountRoutes } from "./accounts/routes";
import { resolveRequestUserId } from "./accounts/room-sync";
import {
  buildCorsHeaders,
  isOriginAllowed,
  parseAllowedOrigins,
} from "./cors";
import {
  discardRequestBody,
  errorResponse,
  getErrorMessage,
  jsonResponse,
} from "./http";
import { logError, logEvent } from "./log";
import { validateRoomId } from "./room-id";
export { ExcalidrawWebSocketServer } from "./durable-object";

const app = new Hono<{ Bindings: Env }>();

const getClientIp = (c: Context<{ Bindings: Env }>): string => {
  const headerIp = c.req.header("CF-Connecting-IP")?.trim();
  return headerIp && headerIp.length > 0 ? headerIp : "local";
};

const isWebSocketUpgrade = (c: Context<{ Bindings: Env }>): boolean =>
  c.req.header("Upgrade")?.trim().toLowerCase() === "websocket";

// The dev WebSocket bridge forwards upgrades with a placeholder URL host
// (`http://localhost`), so use the Host header for the target origin there.
const getRequestUrl = (
  c: Context<{ Bindings: Env }>,
  isUpgrade: boolean
): string => {
  if (!isUpgrade) {
    return c.req.url;
  }
  const host = c.req.header("Host")?.trim();
  if (!host) {
    return c.req.url;
  }
  try {
    const url = new URL(c.req.url);
    if (url.host !== host) {
      url.host = host;
      return url.toString();
    }
  } catch {
    // Fall back to the request URL if Host is malformed.
  }
  return c.req.url;
};

app.use("/api/*", async (c, next) => {
  const origin = c.req.header("Origin");
  const allowed = parseAllowedOrigins(c.env.ALLOWED_ORIGINS);
  const isUpgrade = isWebSocketUpgrade(c);
  const requestUrl = getRequestUrl(c, isUpgrade);
  const originAllowed = isOriginAllowed(origin, requestUrl, allowed);
  const corsHeaders = buildCorsHeaders(origin, requestUrl, allowed);
  if (c.req.method === "OPTIONS") {
    if (!originAllowed) {
      return errorResponse("ORIGIN_NOT_ALLOWED", "Origin not allowed", 403);
    }
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (!originAllowed && isUpgrade) {
    return errorResponse("ORIGIN_NOT_ALLOWED", "Origin not allowed", 403);
  }
  await next();
  if (c.res.status !== 101 && Object.keys(corsHeaders).length > 0) {
    const headers = new Headers(c.res.headers);
    for (const [key, value] of Object.entries(corsHeaders)) {
      headers.set(key, value);
    }
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  }
});

const forwardRequestToRoom = async (
  c: Context<{ Bindings: Env }>,
  roomId: string
): Promise<Response> => {
  const headers = new Headers(c.req.raw.headers);
  // Never trust client-supplied identity or internal headers.
  headers.delete("x-room-user-id");
  for (const key of [...headers.keys()]) {
    if (key.toLowerCase().startsWith("x-room-internal")) {
      headers.delete(key);
    }
  }
  headers.set("x-room-client-ip", getClientIp(c));
  const userId = await resolveRequestUserId(c.env, c.req.header("Cookie"));
  if (userId) {
    headers.set("x-room-user-id", userId);
  }
  const forwarded = new Request(c.req.raw, { headers });
  const id = c.env.DURABLE_OBJECT.idFromName(roomId);
  const stub = c.env.DURABLE_OBJECT.get(id);
  return stub.fetch(forwarded);
};

app.get("/api/health", (c) => {
  const accounts = Boolean(c.env.DB);
  return jsonResponse({
    status: "ok",
    fileStorage: Boolean(c.env.ROOM_FILES),
    accounts,
    google: accounts && isGoogleConfigured(c.env),
    magicLink:
      accounts &&
      (isEmailConfigured(c.env) || isDevLinksEnabled(c.env)),
  });
});

mountAccountRoutes(app);

app.get("/api/ws/:drawingId", async (c) => {
  const roomId = validateRoomId(c.req.param("drawingId"));
  if (!roomId.ok) {
    return c.text(roomId.error, 400);
  }

  const upgradeHeader = c.req.header("Upgrade");
  if (!upgradeHeader || upgradeHeader.trim().toLowerCase() !== "websocket") {
    return c.text("Expected Upgrade: websocket", 400);
  }

  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/auth", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "PUT" && method !== "DELETE") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET, PUT, DELETE" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/meta", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "PUT") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET, PUT" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/links", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/links/:kind", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "POST" && method !== "DELETE") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "POST, DELETE" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/access", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "PUT") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "PUT" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/snapshots", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "POST") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET, POST" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/snapshots/:snapshotId/restore", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "POST") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "POST" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/snapshots/:snapshotId", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "PATCH" && method !== "DELETE") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET, PATCH, DELETE" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/comments", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "POST") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET, POST" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/comments/:threadId/replies", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "POST") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "POST" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/comments/:threadId/:commentId", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "PATCH" && method !== "DELETE") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "PATCH, DELETE" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/comments/:threadId", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "PATCH" && method !== "DELETE") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "PATCH, DELETE" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

app.all("/api/rooms/:roomId/files/:fileId", async (c) => {
  const roomId = validateRoomId(c.req.param("roomId"));
  if (!roomId.ok) {
    await discardRequestBody(c.req.raw);
    return errorResponse("INVALID_ROOM_ID", roomId.error, 400);
  }
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "PUT") {
    await discardRequestBody(c.req.raw);
    return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
      headers: { Allow: "GET, HEAD, PUT" },
    });
  }
  return forwardRequestToRoom(c, roomId.roomId);
});

export const scheduled = async (
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext
): Promise<void> => {
  const db = getAccountDb(env);
  if (!db) {
    logEvent("cleanup.skipped", { reason: "accounts_disabled" });
    return;
  }
  const scheduledTime = controller.scheduledTime;
  const nowMs =
    typeof scheduledTime === "number" && Number.isFinite(scheduledTime)
      ? scheduledTime
      : Date.now();
  ctx.waitUntil(
    runAccountCleanup(db, nowMs).catch((error) => {
      logError("cleanup.failed", {
        table: "unknown",
        error: getErrorMessage(error),
      });
    })
  );
};

export default {
  fetch: app.fetch,
  scheduled,
};
