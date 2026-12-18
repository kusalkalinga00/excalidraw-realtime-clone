import { DurableObject } from "cloudflare:workers";
import {
  AUTH_IP_RATE_LIMIT,
  AUTH_SOCKET_RATE_LIMIT,
  MAX_CONNECTIONS_PER_ROOM,
  getUtf8ByteLength,
  parseClientMessage,
  ROOM_RETENTION_MS,
  WS_RATE_LIMIT,
  type ErrorMessage,
  type ExcalidrawElementChange,
  type SyncFile,
} from "../types/event.schema";
import {
  loadSceneFromStorage,
  mergeScene,
  SCENE_STORAGE_KEY,
  toPersistedScene,
  type SceneSnapshot,
} from "../types/scene";
import {
  checkFixedWindowLimit,
  consumeSocketRateBudget,
  consumeTokenBucket,
  createSocketAttachmentState,
  getMessageTokenCost,
  isSocketAttachmentState,
  recordFixedWindowAttempt,
  recordFixedWindowMapAttempt,
  resetFixedWindowState,
  type FixedWindowState,
  type SocketAttachmentState,
  type SocketRole,
} from "./rate-limit";
import {
  AUTH_STORAGE_KEY,
  createDefaultAuthState,
  createTokenRecord,
  isMalformedPassphraseInput,
  loadAuthFromStorage,
  parseBearerToken,
  validateNewPassphrase,
  verifyPassphrase,
  withProtectedPassphrase,
  withoutPassphrase,
  type AuthTokenRecord,
  type StoredAuth,
} from "./auth";
import {
  buildRoomFilePrefix,
  computeRoomHash,
  deleteAllKeysUnderPrefix,
  ROOM_HASH_STORAGE_KEY,
  sha256Hex,
} from "./file-store";
import { errorResponse, getErrorMessage, jsonResponse } from "./http";
import { logError, logEvent } from "./log";

const WS_READY_STATE_OPEN = 1;
const WS_CLOSE_MAX_REASON_LENGTH = 123;

const WS_ROUTE_PATTERN = /^\/api\/ws\/([^/]+)$/;
const AUTH_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/auth$/;

const decodePathSegment = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const createEmptyScene = (): SceneSnapshot => ({
  revision: 0,
  elements: [],
  files: {},
  fileRefs: {},
});

/** Close codes that RFC 6455 / Cloudflare allow to be sent in a close frame. */
export const normalizeCloseCode = (code: number): number => {
  if (
    code === 1000 ||
    code === 1001 ||
    code === 1002 ||
    code === 1003 ||
    (code >= 1007 && code <= 1011) ||
    (code >= 3000 && code <= 4999)
  ) {
    return code;
  }
  return 1000;
};

/**
 * Wire contract (room WebSocket `/api/ws/:drawingId`):
 *
 * Client -> server:
 * - `"setup"` (or `{ type: "setup" }`): request the canonical snapshot.
 * - `{ type: "pointer", data: { userId, x, y } }`: ephemeral cursor relay,
 *   not persisted, broadcast to every socket except the sender.
 * - `{ type: "auth", token }`: unlock editor role on a protected room.
 * - `{ type: "elementChange", data: Element[], files?: Record<id, File>,
 *   fileRefs?: Record<id, StoredFileRef> }`: merged per id into canonical
 *   room state, persisted, then broadcast to every socket including sender.
 *   Viewers on protected rooms get READ_ONLY without mutation/broadcast.
 *
 * Server -> client:
 * - Setup reply (requester only) and accepted scene change (all sockets):
 *   `{ type: "elementChange", data, files, fileRefs? (when non-empty),
 *   revision, auth: { protected, role } }` per recipient.
 * - Auth state reply/broadcast: `{ type: "auth", protected, role }`.
 * - Pointer relay (all sockets except sender): `{ type: "pointer", data }`.
 * - Validation/rate-limit/persistence error (sender only):
 *   `{ type: "error", code, message, retryAfterMs? }`.
 */
export class ExcalidrawWebSocketServer extends DurableObject {
  private scene: SceneSnapshot = createEmptyScene();
  private auth: StoredAuth = createDefaultAuthState();
  private roomHash: string | undefined;
  private ipAuthFailures = new Map<string, FixedWindowState>();
  private ipUploads = new Map<string, FixedWindowState>();

  /** Serializes stateful handling so reads/merges/writes are race-free. */
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const [scene, auth] = await Promise.all([
        loadSceneFromStorage(ctx.storage),
        loadAuthFromStorage(ctx.storage),
      ]);
      this.scene = scene;
      this.auth = auth;
      const storedRoomHash = await ctx.storage.get<string>(
        ROOM_HASH_STORAGE_KEY
      );
      if (typeof storedRoomHash === "string" && storedRoomHash.length > 0) {
        this.roomHash = storedRoomHash;
      }
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      (error: unknown) => {
        logError("ws.handler_failed", { error: getErrorMessage(error) });
      }
    );
    return run;
  }

  private async getRoomHash(roomId: string): Promise<string> {
    if (this.roomHash) {
      return this.roomHash;
    }
    const roomHash = await computeRoomHash(roomId);
    this.roomHash = roomHash;
    try {
      await this.ctx.storage.put(ROOM_HASH_STORAGE_KEY, roomHash);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "roomHash",
        error: getErrorMessage(error),
      });
    }
    return roomHash;
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (upgradeHeader && upgradeHeader.trim().toLowerCase() === "websocket") {
      return this.handleWebSocketUpgrade(request);
    }

    const url = new URL(request.url);
    const authMatch = AUTH_ROUTE_PATTERN.exec(url.pathname);
    if (authMatch) {
      const roomId = decodePathSegment(authMatch[1]);
      if (!roomId) {
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const method = request.method.toUpperCase();
      if (method === "GET") {
        return jsonResponse({ protected: this.auth.protected });
      }
      if (method === "PUT" || method === "DELETE") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return method === "PUT"
            ? this.handlePutAuth(request, roomHash)
            : this.handleDeleteAuth(request, roomHash);
        });
      }
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET, PUT, DELETE" },
      });
    }

    return errorResponse("NOT_FOUND", "Not found", 404);
  }

  private async handleWebSocketUpgrade(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = WS_ROUTE_PATTERN.exec(url.pathname);
    const roomId = match ? decodePathSegment(match[1]) : null;
    if (!roomId) {
      return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
    }

    const roomHash = await this.getRoomHash(roomId);
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS_PER_ROOM) {
      logEvent("ws.room_full", {
        roomHash,
        connectionCount: this.ctx.getWebSockets().length,
      });
      return errorResponse("ROOM_FULL", "Room is full", 503, {
        retryAfterSeconds: 5,
      });
    }

    const clientIp =
      request.headers.get("x-room-client-ip")?.trim() || "local";
    const ipHash = await sha256Hex(clientIp);
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS_PER_ROOM) {
      logEvent("ws.room_full", {
        roomHash,
        connectionCount: this.ctx.getWebSockets().length,
      });
      return errorResponse("ROOM_FULL", "Room is full", 503, {
        retryAfterSeconds: 5,
      });
    }

    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);
    this.ctx.acceptWebSocket(server);

    const now = Date.now();
    const role: SocketRole = this.auth.protected ? "viewer" : "editor";
    const attachment = createSocketAttachmentState(
      role,
      this.auth.authVersion,
      now,
      ipHash
    );
    this.writeSocketState(server, attachment);

    try {
      await this.ctx.storage.deleteAlarm();
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "deleteAlarm",
        error: getErrorMessage(error),
      });
    }

    logEvent("ws.connect", {
      roomHash,
      role,
      connectionCount: this.ctx.getWebSockets().length,
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  private writeSocketState(
    ws: WebSocket,
    state: SocketAttachmentState
  ): void {
    try {
      ws.serializeAttachment(state);
    } catch (error) {
      logError("ws.attachment_failed", {
        roomHash: this.roomHash,
        error: getErrorMessage(error),
      });
    }
  }

  private readSocketState(ws: WebSocket): SocketAttachmentState {
    let raw: unknown = null;
    try {
      raw = ws.deserializeAttachment();
    } catch {
      raw = null;
    }
    const hasValidAttachment = isSocketAttachmentState(raw);
    const state: SocketAttachmentState = hasValidAttachment
      ? { ...(raw as SocketAttachmentState) }
      : createSocketAttachmentState(
          this.auth.protected ? "viewer" : "editor",
          this.auth.authVersion,
          Date.now()
        );
    let changed = !hasValidAttachment;
    if (state.authVersion !== this.auth.authVersion) {
      if (this.auth.protected) {
        state.role = "viewer";
      }
      state.authVersion = this.auth.authVersion;
      changed = true;
    }
    if (!this.auth.protected && state.role !== "editor") {
      state.role = "editor";
      changed = true;
    }
    if (changed) {
      this.writeSocketState(ws, state);
    }
    return state;
  }

  private async handleMessage(
    ws: WebSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    const roomHash = this.roomHash;
    const state = this.readSocketState(ws);
    const now = Date.now();
    const isText = typeof message === "string";
    const byteCost = isText
      ? getUtf8ByteLength(message)
      : message.byteLength;
    const estimatedCost = isText ? getMessageTokenCost(message) : 1;

    const budget = consumeSocketRateBudget(
      {
        message: state.rateLimit.message,
        byte: state.rateLimit.byte,
      },
      estimatedCost,
      byteCost,
      now
    );
    if (!budget.allowed) {
      logEvent("ws.rate_limited", {
        roomHash,
        role: state.role,
        retryAfterMs: budget.retryAfterMs,
      });
      this.sendError(
        ws,
        "RATE_LIMITED",
        "Rate limit exceeded",
        budget.retryAfterMs
      );
      return;
    }
    state.rateLimit.message = budget.buckets.message;
    state.rateLimit.byte = budget.buckets.byte;
    this.writeSocketState(ws, state);

    if (!isText) {
      this.sendError(
        ws,
        "BINARY_NOT_SUPPORTED",
        "Binary messages are not supported"
      );
      return;
    }

    const result = parseClientMessage(message);
    if (!result.ok) {
      logEvent("invalid_message", {
        roomHash,
        role: state.role,
        code: result.code,
      });
      this.sendError(ws, result.code, result.error);
      return;
    }

    const event = result.message;
    const actualCost =
      event.type === "elementChange"
        ? WS_RATE_LIMIT.elementChangeMessageCost
        : event.type === "auth"
          ? WS_RATE_LIMIT.authMessageCost
          : 1;
    const extraCost = actualCost - estimatedCost;
    if (extraCost > 0) {
      const extra = consumeTokenBucket(
        state.rateLimit.message,
        WS_RATE_LIMIT.messageCapacity,
        WS_RATE_LIMIT.messageRefillPerSec,
        now,
        extraCost
      );
      if (!extra.allowed) {
        logEvent("ws.rate_limited", {
          roomHash,
          role: state.role,
          retryAfterMs: extra.retryAfterMs,
        });
        this.sendError(
          ws,
          "RATE_LIMITED",
          "Rate limit exceeded",
          extra.retryAfterMs
        );
        return;
      }
      state.rateLimit.message = extra.state;
      this.writeSocketState(ws, state);
    }

    if (event.type === "setup") {
      this.sendSafely(ws, this.serializeSceneChange(state.role));
      return;
    }

    if (event.type === "pointer") {
      const payload = JSON.stringify({ type: "pointer", data: event.data });
      for (const session of this.ctx.getWebSockets()) {
        if (session !== ws) {
          this.sendSafely(session, payload);
        }
      }
      return;
    }

    if (event.type === "auth") {
      await this.handleWebSocketAuth(ws, state, event.token, roomHash);
      return;
    }

    if (state.role !== "editor") {
      logEvent("invalid_message", {
        roomHash,
        role: state.role,
        code: "READ_ONLY",
      });
      this.sendError(
        ws,
        "READ_ONLY",
        "Editing requires the room passphrase"
      );
      return;
    }

    await this.handleElementChange(ws, event, roomHash);
  }

  private async handleWebSocketAuth(
    ws: WebSocket,
    state: SocketAttachmentState,
    rawToken: string,
    roomHash: string | undefined
  ): Promise<void> {
    if (!this.auth.protected) {
      const now = Date.now();
      state.role = "editor";
      state.authVersion = this.auth.authVersion;
      state.rateLimit.authFailures = resetFixedWindowState(now);
      this.writeSocketState(ws, state);
      this.sendSafely(
        ws,
        JSON.stringify({ type: "auth", protected: false, role: "editor" })
      );
      return;
    }

    if (isMalformedPassphraseInput(rawToken)) {
      this.sendError(
        ws,
        "INVALID_PASSPHRASE",
        "Passphrase is malformed"
      );
      return;
    }

    const now = Date.now();
    const socketCheck = checkFixedWindowLimit(
      state.rateLimit.authFailures,
      AUTH_SOCKET_RATE_LIMIT.maxFailures,
      AUTH_SOCKET_RATE_LIMIT.windowMs,
      now
    );
    const ipKey = state.ipHash ?? "unknown";
    const ipCheck = checkFixedWindowLimit(
      this.ipAuthFailures.get(ipKey),
      AUTH_IP_RATE_LIMIT.maxFailures,
      AUTH_IP_RATE_LIMIT.windowMs,
      now
    );
    if (socketCheck.blocked || ipCheck.blocked) {
      const retryAfterMs = Math.max(
        socketCheck.retryAfterMs,
        ipCheck.retryAfterMs
      );
      logEvent("auth.failure", {
        roomHash,
        source: "ws",
        reason: "throttled",
        retryAfterMs,
      });
      this.sendError(
        ws,
        "RATE_LIMITED",
        "Too many authentication attempts",
        retryAfterMs
      );
      return;
    }

    const valid = await verifyPassphrase(rawToken, this.auth.token);
    if (!valid) {
      state.role = "viewer";
      state.authVersion = this.auth.authVersion;
      state.rateLimit.authFailures = recordFixedWindowAttempt(
        state.rateLimit.authFailures,
        AUTH_SOCKET_RATE_LIMIT.windowMs,
        now
      );
      this.writeSocketState(ws, state);
      recordFixedWindowMapAttempt(
        this.ipAuthFailures,
        ipKey,
        AUTH_IP_RATE_LIMIT.windowMs,
        now
      );
      logEvent("auth.failure", {
        roomHash,
        source: "ws",
        socketFailures: state.rateLimit.authFailures.count,
      });
      this.sendError(ws, "INVALID_TOKEN", "Invalid room passphrase");
      return;
    }

    state.role = "editor";
    state.authVersion = this.auth.authVersion;
    state.rateLimit.authFailures = resetFixedWindowState(now);
    this.writeSocketState(ws, state);
    this.sendSafely(
      ws,
      JSON.stringify({ type: "auth", protected: true, role: "editor" })
    );
  }

  private async handleElementChange(
    ws: WebSocket,
    event: ExcalidrawElementChange,
    roomHash: string | undefined
  ): Promise<void> {
    const mergeResult = mergeScene(this.scene, event.data, event.files);
    if (!mergeResult.changed) {
      return;
    }

    const next = mergeResult.snapshot;
    try {
      await this.ctx.storage.put(SCENE_STORAGE_KEY, toPersistedScene(next));
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "scene",
        error: getErrorMessage(error),
      });
      this.sendError(
        ws,
        "PERSISTENCE_FAILED",
        "Failed to persist scene update"
      );
      return;
    }

    this.scene = next;
    for (const session of this.ctx.getWebSockets()) {
      const sessionState = this.readSocketState(session);
      this.sendSafely(
        session,
        this.serializeSceneChange(sessionState.role)
      );
    }
  }

  private async authorizeProtectedAction(
    request: Request,
    roomHash: string,
    operation: string
  ): Promise<Response | null> {
    const clientIp =
      request.headers.get("x-room-client-ip")?.trim() || "local";
    const ipHash = await sha256Hex(clientIp);
    const now = Date.now();
    const ipCheck = checkFixedWindowLimit(
      this.ipAuthFailures.get(ipHash),
      AUTH_IP_RATE_LIMIT.maxFailures,
      AUTH_IP_RATE_LIMIT.windowMs,
      now
    );
    if (ipCheck.blocked) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(ipCheck.retryAfterMs / 1000)
      );
      logEvent("auth.failure", {
        roomHash,
        source: "http",
        operation,
        reason: "throttled",
      });
      return errorResponse(
        "RATE_LIMITED",
        "Too many authentication attempts",
        429,
        { retryAfterSeconds }
      );
    }

    const bearer = parseBearerToken(request.headers.get("Authorization"));
    let valid = false;
    if (bearer !== null && !isMalformedPassphraseInput(bearer)) {
      valid = await verifyPassphrase(bearer, this.auth.token);
    }
    if (!valid) {
      const recorded = recordFixedWindowMapAttempt(
        this.ipAuthFailures,
        ipHash,
        AUTH_IP_RATE_LIMIT.windowMs,
        now
      );
      logEvent("auth.failure", {
        roomHash,
        source: "http",
        operation,
        attempts: recorded.count,
      });
      return errorResponse(
        "INVALID_TOKEN",
        "Invalid room passphrase",
        401
      );
    }
    return null;
  }

  private async handlePutAuth(
    request: Request,
    roomHash: string
  ): Promise<Response> {
    if (this.auth.protected) {
      const denied = await this.authorizeProtectedAction(
        request,
        roomHash,
        "auth.put"
      );
      if (denied) {
        return denied;
      }
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(
        "INVALID_PASSPHRASE",
        "Request body must be a JSON object with a token string",
        400
      );
    }
    const tokenValue =
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? (body as { token?: unknown }).token
        : undefined;
    const validation = validateNewPassphrase(tokenValue);
    if (!validation.ok) {
      return errorResponse("INVALID_PASSPHRASE", validation.message, 400);
    }

    let tokenRecord: AuthTokenRecord;
    try {
      tokenRecord = await createTokenRecord(validation.value);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "hashPassphrase",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to secure room passphrase",
        500
      );
    }

    const wasProtected = this.auth.protected;
    const now = Date.now();
    const next = withProtectedPassphrase(this.auth, tokenRecord, now);
    try {
      await this.ctx.storage.put(AUTH_STORAGE_KEY, next);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "auth",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist room auth",
        500
      );
    }

    this.auth = next;
    this.broadcastSocketRoles("viewer");
    logEvent("auth.change", {
      roomHash,
      action: wasProtected ? "change" : "set",
      protected: true,
      authVersion: next.authVersion,
    });
    return jsonResponse(
      { protected: true, authVersion: next.authVersion },
      200
    );
  }

  private async handleDeleteAuth(
    request: Request,
    roomHash: string
  ): Promise<Response> {
    if (!this.auth.protected) {
      return jsonResponse(
        { protected: false, authVersion: this.auth.authVersion },
        200
      );
    }
    const denied = await this.authorizeProtectedAction(
      request,
      roomHash,
      "auth.delete"
    );
    if (denied) {
      return denied;
    }

    const next = withoutPassphrase(this.auth, Date.now());
    try {
      await this.ctx.storage.put(AUTH_STORAGE_KEY, next);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "auth",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist room auth",
        500
      );
    }

    this.auth = next;
    this.broadcastSocketRoles("editor");
    logEvent("auth.change", {
      roomHash,
      action: "remove",
      protected: false,
      authVersion: next.authVersion,
    });
    return jsonResponse(
      { protected: false, authVersion: next.authVersion },
      200
    );
  }

  private broadcastSocketRoles(role: SocketRole): void {
    const authVersion = this.auth.authVersion;
    for (const session of this.ctx.getWebSockets()) {
      let raw: unknown = null;
      try {
        raw = session.deserializeAttachment();
      } catch {
        raw = null;
      }
      const state: SocketAttachmentState = isSocketAttachmentState(raw)
        ? { ...raw }
        : createSocketAttachmentState(role, authVersion, Date.now());
      state.role = role;
      state.authVersion = authVersion;
      this.writeSocketState(session, state);
      this.sendSafely(
        session,
        JSON.stringify({
          type: "auth",
          protected: this.auth.protected,
          role,
        })
      );
    }
  }

  async webSocketMessage(
    ws: WebSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    await this.enqueue(() => this.handleMessage(ws, message));
  }

  private serializeSceneChange(role: SocketRole): string {
    const payload: Record<string, unknown> = {
      type: "elementChange",
      data: this.scene.elements,
      files: this.scene.files,
      revision: this.scene.revision,
      auth: { protected: this.auth.protected, role },
    };
    if (Object.keys(this.scene.fileRefs).length > 0) {
      payload.fileRefs = this.scene.fileRefs;
    }
    return JSON.stringify(payload);
  }

  private sendError(
    ws: WebSocket,
    code: string,
    message: string,
    retryAfterMs?: number
  ): void {
    const errorMessage: ErrorMessage = {
      type: "error",
      code,
      message,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
    this.sendSafely(ws, JSON.stringify(errorMessage));
  }

  private sendSafely(ws: WebSocket, payload: string): boolean {
    try {
      if (
        typeof ws.readyState === "number" &&
        ws.readyState !== WS_READY_STATE_OPEN
      ) {
        return false;
      }
      ws.send(payload);
      return true;
    } catch (error) {
      logError("ws.send_failed", {
        roomHash: this.roomHash,
        error: getErrorMessage(error),
      });
      return false;
    }
  }

  private closeSafely(ws: WebSocket, code: number, reason: string): void {
    const closeCode = normalizeCloseCode(code);
    const closeReason = reason.slice(0, WS_CLOSE_MAX_REASON_LENGTH);
    try {
      ws.close(closeCode, closeReason);
    } catch (error) {
      try {
        ws.close(1000);
      } catch {
        logError("ws.close_failed", {
          roomHash: this.roomHash,
          error: getErrorMessage(error),
        });
      }
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
  ): Promise<void> {
    // Complete the close handshake with a sendable code; unclean closes often
    // arrive as reserved codes (1006) that must not be sent back as-is.
    this.closeSafely(ws, wasClean ? code : 1000, reason);
    logEvent("ws.close", {
      roomHash: this.roomHash,
      code,
      wasClean,
      connectionCount: this.ctx.getWebSockets().length,
    });
    try {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_RETENTION_MS);
    } catch (error) {
      logError("persistence.failed", {
        roomHash: this.roomHash,
        operation: "setAlarm",
        error: getErrorMessage(error),
      });
    }
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    logError("ws.error", {
      roomHash: this.roomHash,
      error: getErrorMessage(error),
    });
    this.closeSafely(ws, 1011, "WebSocket error");
  }

  async alarm(): Promise<void> {
    await this.enqueue(async () => {
      if (this.ctx.getWebSockets().length > 0) {
        await this.ctx.storage.setAlarm(Date.now() + ROOM_RETENTION_MS);
        return;
      }
      const roomHash =
        this.roomHash ??
        (await this.ctx.storage.get<string>(ROOM_HASH_STORAGE_KEY)) ??
        undefined;
      let deletedFiles = 0;
      try {
        if (roomHash && this.env.ROOM_FILES) {
          deletedFiles = await deleteAllKeysUnderPrefix(
            this.env.ROOM_FILES,
            buildRoomFilePrefix(roomHash)
          );
        }
      } catch (error) {
        logError("persistence.failed", {
          roomHash,
          operation: "roomCleanup",
          error: getErrorMessage(error),
        });
        throw error;
      }
      await this.ctx.storage.deleteAll();
      this.scene = createEmptyScene();
      this.auth = createDefaultAuthState();
      this.roomHash = undefined;
      this.ipAuthFailures.clear();
      this.ipUploads.clear();
      logEvent("room.cleanup", { roomHash, deletedFiles });
    });
  }

  async getElements(): Promise<{
    data: SceneSnapshot["elements"];
    files: Record<string, SyncFile>;
    fileRefs: SceneSnapshot["fileRefs"];
    revision: number;
  }> {
    return {
      data: this.scene.elements,
      files: this.scene.files,
      fileRefs: this.scene.fileRefs,
      revision: this.scene.revision,
    };
  }
}
