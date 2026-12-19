import { DurableObject } from "cloudflare:workers";
import {
  AUTH_IP_RATE_LIMIT,
  AUTH_SOCKET_RATE_LIMIT,
  MAX_CONNECTIONS_PER_ROOM,
  MAX_MANUAL_SNAPSHOTS,
  MAX_SCENE_BYTES,
  MAX_UPLOAD_FILE_BYTES,
  getUtf8ByteLength,
  isAllowedImageMimeType,
  normalizeMimeType,
  parseClientMessage,
  ROOM_RETENTION_MS,
  UPLOAD_IP_RATE_LIMIT,
  WS_RATE_LIMIT,
  type ErrorMessage,
  type ExcalidrawElementChange,
  type SnapshotKind,
  type SnapshotSummary,
  type SnapshotsMessage,
  type SocketErrorCode,
  type SyncFile,
} from "../types/event.schema";
import {
  loadSceneFromStorage,
  measurePersistedSceneBytes,
  mergeScene,
  SCENE_STORAGE_KEY,
  shouldRejectSceneGrowth,
  toPersistedScene,
  type PersistedScene,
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
  tryConsumeFixedWindowMap,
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
  withProtectedPassphrase,
  withoutPassphrase,
  type AuthTokenRecord,
  type StoredAuth,
} from "./auth";
import {
  buildFileDownloadHeaders,
  buildFileKey,
  buildRoomFilePrefix,
  buildUploadCustomMetadata,
  computeRoomHash,
  createStoredFileRef,
  deleteAllKeysUnderPrefix,
  evaluateRoomFileQuota,
  isValidFileId,
  listRoomFileObjects,
  parseContentLength,
  parseUploadMetadataHeaders,
  ROOM_HASH_STORAGE_KEY,
  sha256Hex,
  validateStoredFileRefHead,
  type R2ListObjectLike,
} from "./file-store";
import {
  discardRequestBody,
  errorResponse,
  getErrorMessage,
  jsonResponse,
} from "./http";
import { logError, logEvent } from "./log";
import {
  createEmptyRoomMetaState,
  createStoredRoomMeta,
  loadRoomMetaFromStorage,
  META_IP_RATE_LIMIT,
  ROOM_META_BODY_MAX_BYTES,
  ROOM_META_STORAGE_KEY,
  toRoomMeta,
  validateRoomMetaUpdate,
  type StoredRoomMeta,
} from "./room-meta";
import {
  createDefaultRoomLinksState,
  generateShareLinkToken,
  getShareLinkVersion,
  hashShareLinkToken,
  isManagementAuthorized,
  isValidShareLinkKind,
  LINK_AUTH_DEADLINE_MS,
  loadRoomLinksFromStorage,
  requiresEditorCredentialForManagement,
  resolveAccess,
  resolveRoomCredential,
  roleForGrant,
  SHARE_LINKS_STORAGE_KEY,
  toRoomLinksState,
  validateViewAccessUpdate,
  withShareLink,
  withoutShareLink,
  withViewAccess,
  type CredentialMatch,
  type RoomAccessState,
  type StoredRoomLinks,
  type SocketGrant,
} from "./share-links";
import {
  isRoomOwnerUserId,
  ROOM_INTERNAL_HEADER,
  ROOM_OWNER_STORAGE_KEY,
  sanitizeStoredRoomOwner,
  type StoredRoomOwner,
} from "./accounts/owner";
import {
  updateRoomNameIfRowExists,
  type AccountDb,
} from "./accounts/store";
import {
  addSnapshotToIndex,
  buildRestoredScene,
  captureSnapshotScene,
  countManualSnapshots,
  createSnapshotSummary,
  generateRandomNonce,
  generateSnapshotId,
  isValidSnapshotId,
  loadSnapshotIndexFromStorage,
  loadSnapshotSceneFromStorage,
  shouldCaptureAutoSnapshot,
  shouldCaptureSettledAutoSnapshot,
  SNAPSHOT_BODY_MAX_BYTES,
  SNAPSHOT_INDEX_STORAGE_KEY,
  SNAPSHOT_IP_RATE_LIMIT,
  snapshotSceneStorageKey,
  validateSnapshotCreateBody,
  validateSnapshotRenameBody,
  validateSnapshotRestoreBody,
  type AutoSnapshotTrigger,
  type CapturedSnapshotScene,
} from "./snapshots";

const WS_READY_STATE_OPEN = 1;
const WS_CLOSE_MAX_REASON_LENGTH = 123;

const WS_ROUTE_PATTERN = /^\/api\/ws\/([^/]+)$/;
const AUTH_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/auth$/;
const META_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/meta$/;
const LINKS_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/links$/;
const LINK_KIND_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/links\/([^/]+)$/;
const ACCESS_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/access$/;
const SNAPSHOTS_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/snapshots$/;
const SNAPSHOT_RESTORE_ROUTE_PATTERN =
  /^\/api\/rooms\/([^/]+)\/snapshots\/([^/]+)\/restore$/;
const SNAPSHOT_ROUTE_PATTERN =
  /^\/api\/rooms\/([^/]+)\/snapshots\/([^/]+)$/;
const FILE_ROUTE_PATTERN = /^\/api\/rooms\/([^/]+)\/files\/([^/]+)$/;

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

/**
 * Resolve the scene size cap. `MAX_SCENE_BYTES` can be overridden only via an
 * undeclared env binding (used by the integration test through a temporary
 * `.dev.vars`); wrangler configs never set it, so production uses the default.
 */
const resolveMaxSceneBytes = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return MAX_SCENE_BYTES;
};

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
 * - `{ type: "pointer", data: { userId, x, y, tool?, button?, username? } }`:
 *   ephemeral cursor/laser relay, not persisted, broadcast to every socket
 *   except the sender.
 * - `{ type: "follow", data: { userId, targetUserId, action } }`: ephemeral
 *   follow/unfollow relay, not persisted, broadcast to peers only.
 * - `{ type: "viewport", data: { userId, bounds } }`: ephemeral viewport relay
 *   for followers, not persisted, broadcast to peers only.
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
 * - Room metadata update (all sockets): `{ type: "meta", name: string | null,
 *   updatedAt: number | null }`.
 * - Snapshot history update (authorized sockets): `{ type: "snapshots",
 *   reason: "created" | "renamed" | "deleted" | "restored", snapshotId,
 *   by }` after HTTP snapshot create/rename/delete/restore.
 * - Pointer relay (all sockets except sender): `{ type: "pointer", data }`.
 * - Follow/viewport relay (all sockets except sender): `{ type: "follow", data }`
 *   / `{ type: "viewport", data }`.
 * - Validation/rate-limit/persistence error (sender only):
 *   `{ type: "error", code, message, retryAfterMs? }`.
 */
export class ExcalidrawWebSocketServer extends DurableObject {
  private readonly maxSceneBytes: number;
  private scene: SceneSnapshot = createEmptyScene();
  private sceneBytes: number | undefined;
  private auth: StoredAuth = createDefaultAuthState();
  private meta: StoredRoomMeta = createEmptyRoomMetaState();
  private links: StoredRoomLinks = createDefaultRoomLinksState();
  private owner: StoredRoomOwner | null = null;
  private snapshots: SnapshotSummary[] = [];
  /** Wall-clock time of the last accepted elementChange (in-memory). */
  private lastAcceptedChangeAt: number | null = null;
  private roomHash: string | undefined;
  private ipAuthFailures = new Map<string, FixedWindowState>();
  private ipUploads = new Map<string, FixedWindowState>();
  private ipMetaUpdates = new Map<string, FixedWindowState>();
  private ipSnapshotOps = new Map<string, FixedWindowState>();

  /** Serializes stateful handling so reads/merges/writes are race-free. */
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.maxSceneBytes = resolveMaxSceneBytes(
      (env as Env & { MAX_SCENE_BYTES?: unknown }).MAX_SCENE_BYTES
    );
    ctx.blockConcurrencyWhile(async () => {
      const [scene, auth, meta, links, snapshots, storedOwner] =
        await Promise.all([
          loadSceneFromStorage(ctx.storage),
          loadAuthFromStorage(ctx.storage),
          loadRoomMetaFromStorage(ctx.storage),
          loadRoomLinksFromStorage(ctx.storage),
          loadSnapshotIndexFromStorage(ctx.storage),
          ctx.storage.get<unknown>(ROOM_OWNER_STORAGE_KEY),
        ]);
      this.scene = scene;
      this.auth = auth;
      this.meta = meta;
      this.links = links;
      this.snapshots = snapshots;
      this.owner = sanitizeStoredRoomOwner(storedOwner);
      const storedRoomHash = await ctx.storage.get<string>(
        ROOM_HASH_STORAGE_KEY
      );
      if (typeof storedRoomHash === "string" && storedRoomHash.length > 0) {
        this.roomHash = storedRoomHash;
      }
    });
  }

  private getCurrentSceneBytes(): number {
    if (this.sceneBytes === undefined) {
      this.sceneBytes = measurePersistedSceneBytes(this.scene);
    }
    return this.sceneBytes;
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
    if (url.pathname === "/internal/owner") {
      return this.enqueue(() => this.handleInternalOwner(request));
    }
    if (url.pathname === "/internal/meta") {
      return this.enqueue(() => this.handleInternalMeta(request));
    }
    const authMatch = AUTH_ROUTE_PATTERN.exec(url.pathname);
    if (authMatch) {
      const roomId = decodePathSegment(authMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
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
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET, PUT, DELETE" },
      });
    }

    const metaMatch = META_ROUTE_PATTERN.exec(url.pathname);
    if (metaMatch) {
      const roomId = decodePathSegment(metaMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const method = request.method.toUpperCase();
      if (method === "GET") {
        if (this.links.viewAccess === "link") {
          return this.enqueue(async () => {
            const roomHash = await this.getRoomHash(roomId);
            const denied = await this.authorizeLinkAccess(
              request,
              roomHash,
              "meta.get"
            );
            if (denied) {
              await discardRequestBody(request);
              return denied;
            }
            return jsonResponse(toRoomMeta(this.meta));
          });
        }
        return jsonResponse(toRoomMeta(this.meta));
      }
      if (method === "PUT") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handlePutMeta(request, roomHash, roomId);
        });
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET, PUT" },
      });
    }

    const linksMatch = LINKS_ROUTE_PATTERN.exec(url.pathname);
    if (linksMatch) {
      const roomId = decodePathSegment(linksMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const method = request.method.toUpperCase();
      if (method === "GET") {
        return jsonResponse(toRoomLinksState(this.links));
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET" },
      });
    }

    const linkKindMatch = LINK_KIND_ROUTE_PATTERN.exec(url.pathname);
    if (linkKindMatch) {
      const roomId = decodePathSegment(linkKindMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const method = request.method.toUpperCase();
      if (method !== "POST" && method !== "DELETE") {
        await discardRequestBody(request);
        return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
          headers: { Allow: "POST, DELETE" },
        });
      }
      const kind = decodePathSegment(linkKindMatch[2]);
      if (!isValidShareLinkKind(kind)) {
        await discardRequestBody(request);
        return errorResponse(
          "INVALID_LINK_KIND",
          "Link kind must be view or edit",
          400
        );
      }
      return this.enqueue(async () => {
        const roomHash = await this.getRoomHash(roomId);
        return method === "POST"
          ? this.handlePostLink(request, roomHash, kind)
          : this.handleDeleteLink(request, roomHash, kind);
      });
    }

    const accessMatch = ACCESS_ROUTE_PATTERN.exec(url.pathname);
    if (accessMatch) {
      const roomId = decodePathSegment(accessMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const method = request.method.toUpperCase();
      if (method === "PUT") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handlePutAccess(request, roomHash);
        });
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "PUT" },
      });
    }

    const snapshotsMatch = SNAPSHOTS_ROUTE_PATTERN.exec(url.pathname);
    if (snapshotsMatch) {
      const roomId = decodePathSegment(snapshotsMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const method = request.method.toUpperCase();
      if (method === "GET") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handleGetSnapshots(request, roomHash);
        });
      }
      if (method === "POST") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handlePostSnapshot(request, roomHash);
        });
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET, POST" },
      });
    }

    const snapshotRestoreMatch = SNAPSHOT_RESTORE_ROUTE_PATTERN.exec(
      url.pathname
    );
    if (snapshotRestoreMatch) {
      const roomId = decodePathSegment(snapshotRestoreMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const snapshotId = decodePathSegment(snapshotRestoreMatch[2]);
      if (!snapshotId || !isValidSnapshotId(snapshotId)) {
        await discardRequestBody(request);
        return errorResponse(
          "INVALID_SNAPSHOT_ID",
          "Invalid snapshot id",
          400
        );
      }
      const method = request.method.toUpperCase();
      if (method === "POST") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handleRestoreSnapshot(request, roomHash, snapshotId);
        });
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "POST" },
      });
    }

    const snapshotMatch = SNAPSHOT_ROUTE_PATTERN.exec(url.pathname);
    if (snapshotMatch) {
      const roomId = decodePathSegment(snapshotMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const snapshotId = decodePathSegment(snapshotMatch[2]);
      if (!snapshotId || !isValidSnapshotId(snapshotId)) {
        await discardRequestBody(request);
        return errorResponse(
          "INVALID_SNAPSHOT_ID",
          "Invalid snapshot id",
          400
        );
      }
      const method = request.method.toUpperCase();
      if (method === "GET") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handleGetSnapshot(request, roomHash, snapshotId);
        });
      }
      if (method === "PATCH") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handlePatchSnapshot(request, roomHash, snapshotId);
        });
      }
      if (method === "DELETE") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handleDeleteSnapshot(request, roomHash, snapshotId);
        });
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET, PATCH, DELETE" },
      });
    }

    const fileMatch = FILE_ROUTE_PATTERN.exec(url.pathname);
    if (fileMatch) {
      const roomId = decodePathSegment(fileMatch[1]);
      if (!roomId) {
        await discardRequestBody(request);
        return errorResponse("INVALID_ROOM_ID", "Invalid room id", 400);
      }
      const fileId = decodePathSegment(fileMatch[2]);
      if (!fileId || !isValidFileId(fileId)) {
        await discardRequestBody(request);
        return errorResponse("INVALID_FILE_ID", "Invalid file id", 400);
      }
      const method = request.method.toUpperCase();
      if (method === "GET" || method === "HEAD") {
        return this.enqueue(async () =>
          this.handleGetFile(request, roomId, fileId, method === "HEAD")
        );
      }
      if (method === "PUT") {
        return this.enqueue(async () => {
          const roomHash = await this.getRoomHash(roomId);
          return this.handlePutFile(request, roomHash, fileId);
        });
      }
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET, HEAD, PUT" },
      });
    }

    await discardRequestBody(request);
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
    const roomUserId =
      request.headers.get("x-room-user-id")?.trim() || undefined;
    const isOwner = isRoomOwnerUserId(roomUserId, this.owner);
    const publicViewAccess = this.links.viewAccess === "public";
    let role: SocketRole;
    let grant: SocketGrant | null;
    let authDeadlineAt: number | null;
    if (isOwner) {
      // Owners can never be locked out, including on link-only rooms.
      role = "editor";
      grant = "owner";
      authDeadlineAt = null;
    } else {
      role = publicViewAccess
        ? this.auth.protected
          ? "viewer"
          : "editor"
        : "viewer";
      grant = publicViewAccess ? "public" : null;
      authDeadlineAt = publicViewAccess ? null : now + LINK_AUTH_DEADLINE_MS;
    }
    const attachment = createSocketAttachmentState(
      role,
      this.auth.authVersion,
      now,
      ipHash,
      {
        grant,
        authDeadlineAt,
        ...(roomUserId !== undefined ? { userId: roomUserId } : {}),
      }
    );
    this.writeSocketState(server, attachment);

    try {
      const nextDeadline = await this.scheduleAuthDeadlineAlarm();
      if (nextDeadline === null) {
        await this.ctx.storage.deleteAlarm();
      }
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "scheduleAlarm",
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

  private async scheduleAuthDeadlineAlarm(
    exclude?: WebSocket,
    nowMs = Date.now()
  ): Promise<number | null> {
    const deadlines: number[] = [];
    for (const session of this.ctx.getWebSockets()) {
      if (session === exclude) {
        continue;
      }
      const state = this.readSocketState(session);
      if (
        state.grant === null &&
        typeof state.authDeadlineAt === "number" &&
        state.authDeadlineAt > nowMs
      ) {
        deadlines.push(state.authDeadlineAt);
      }
    }
    if (deadlines.length === 0) {
      return null;
    }
    const nextDeadline = Math.min(...deadlines);
    await this.ctx.storage.setAlarm(nextDeadline);
    return nextDeadline;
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

  private createInitialSocketState(now: number): SocketAttachmentState {
    if (this.links.viewAccess === "public") {
      return createSocketAttachmentState(
        this.auth.protected ? "viewer" : "editor",
        this.auth.authVersion,
        now,
        undefined,
        { grant: "public", authDeadlineAt: null }
      );
    }
    return createSocketAttachmentState(
      "viewer",
      this.auth.authVersion,
      now,
      undefined,
      { grant: null, authDeadlineAt: now + LINK_AUTH_DEADLINE_MS }
    );
  }

  /**
   * Reconcile the hibernatable socket attachment against current auth/links
   * state. Passphrase grants are tied to authVersion; link grants are tied to
   * the per-kind token version counter. Sockets that lose every grant fall
   * back to public access when allowed, otherwise remain unauthorized.
   */
  private readSocketState(ws: WebSocket): SocketAttachmentState {
    let raw: unknown = null;
    try {
      raw = ws.deserializeAttachment();
    } catch {
      raw = null;
    }
    const now = Date.now();
    const hasValidAttachment = isSocketAttachmentState(raw);
    let state: SocketAttachmentState;
    let changed = false;
    if (hasValidAttachment) {
      state = { ...(raw as SocketAttachmentState) };
    } else {
      state = this.createInitialSocketState(now);
      changed = true;
    }

    if (hasValidAttachment && state.grant === undefined) {
      // Legacy attachment from before grant tracking: infer provenance.
      if (!this.auth.protected && state.role === "editor") {
        state.grant = "public";
      } else if (this.auth.protected && state.role === "editor") {
        state.grant = "passphrase";
      } else {
        state.grant = "public";
      }
      state.grantVersion = undefined;
      changed = true;
    }
    if (state.grant === undefined) {
      state.grant = null;
      changed = true;
    }

    // Owner identity is captured at upgrade time; only the matching account
    // keeps the owner grant across hibernation and owner changes.
    const isOwnerSocket = isRoomOwnerUserId(state.userId, this.owner);
    if (isOwnerSocket) {
      if (state.grant !== "owner") {
        state.grant = "owner";
        state.grantVersion = undefined;
        changed = true;
      }
    } else if (state.grant === "owner") {
      state.grant = null;
      state.grantVersion = undefined;
      changed = true;
    }

    const attachedAuthVersion = state.authVersion;
    if (state.grant === "passphrase") {
      if (
        !this.auth.protected ||
        attachedAuthVersion !== this.auth.authVersion
      ) {
        state.grant = null;
        state.grantVersion = undefined;
        changed = true;
      }
    } else if (state.grant === "edit-link") {
      if (
        !this.links.edit ||
        state.grantVersion === undefined ||
        state.grantVersion !== getShareLinkVersion(this.links, "edit")
      ) {
        state.grant = null;
        state.grantVersion = undefined;
        changed = true;
      }
    } else if (state.grant === "view-link") {
      if (
        !this.links.view ||
        state.grantVersion === undefined ||
        state.grantVersion !== getShareLinkVersion(this.links, "view")
      ) {
        state.grant = null;
        state.grantVersion = undefined;
        changed = true;
      }
    } else if (state.grant === "public") {
      if (this.links.viewAccess !== "public") {
        state.grant = null;
        state.grantVersion = undefined;
        changed = true;
      }
    }

    if (state.grant === null && this.links.viewAccess === "public") {
      state.grant = "public";
      state.grantVersion = undefined;
      changed = true;
    }
    if (
      state.grant !== "edit-link" &&
      state.grant !== "view-link" &&
      state.grantVersion !== undefined
    ) {
      state.grantVersion = undefined;
      changed = true;
    }

    const nextRole: SocketRole =
      state.grant === null
        ? "viewer"
        : roleForGrant(state.grant, this.auth.protected);
    if (state.role !== nextRole) {
      state.role = nextRole;
      changed = true;
    }
    if (state.authVersion !== this.auth.authVersion) {
      state.authVersion = this.auth.authVersion;
      changed = true;
    }
    if (state.grant === null) {
      if (
        state.authDeadlineAt === undefined ||
        state.authDeadlineAt === null
      ) {
        state.authDeadlineAt = now + LINK_AUTH_DEADLINE_MS;
        changed = true;
      }
    } else if (
      state.authDeadlineAt !== undefined &&
      state.authDeadlineAt !== null
    ) {
      state.authDeadlineAt = null;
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

    if (event.type === "auth") {
      await this.handleWebSocketAuth(ws, state, event, roomHash);
      return;
    }

    if (state.grant === null) {
      if (event.type === "setup" || event.type === "elementChange") {
        this.sendError(
          ws,
          "LINK_REQUIRED",
          "A link token is required to access this room"
        );
      }
      // Pointer/follow/viewport frames from unauthorized sockets are dropped.
      return;
    }

    if (event.type === "setup") {
      this.sendSafely(ws, this.serializeSceneChange(state));
      return;
    }

    if (
      event.type === "pointer" ||
      event.type === "follow" ||
      event.type === "viewport"
    ) {
      const payload = JSON.stringify({ type: event.type, data: event.data });
      for (const session of this.ctx.getWebSockets()) {
        if (session !== ws) {
          const recipientState = this.readSocketState(session);
          if (recipientState.grant === null) {
            continue;
          }
          this.sendSafely(session, payload);
        }
      }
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
    event:
      | { type: "auth"; token: string }
      | { type: "auth"; linkToken: string },
    roomHash: string | undefined
  ): Promise<void> {
    const isLinkMessage = "linkToken" in event;
    const rawCredential = isLinkMessage ? event.linkToken : event.token;
    const now = Date.now();

    // Owner sockets always keep their owner grant regardless of credentials.
    if (state.grant === "owner") {
      state.role = "editor";
      state.authDeadlineAt = null;
      state.rateLimit.authFailures = resetFixedWindowState(now);
      this.writeSocketState(ws, state);
      this.sendSafely(ws, this.serializeAuthState(state));
      return;
    }

    const completeAuth = (
      decision: ReturnType<typeof resolveAccess>
    ): void => {
      state.role = decision.role ?? "viewer";
      state.grant = decision.grant;
      state.grantVersion =
        decision.grantVersion === null ? undefined : decision.grantVersion;
      state.authVersion = this.auth.authVersion;
      state.authDeadlineAt = null;
      state.rateLimit.authFailures = resetFixedWindowState(now);
      this.writeSocketState(ws, state);
      this.sendSafely(
        ws,
        JSON.stringify({
          type: "auth",
          protected: this.auth.protected,
          role: state.role,
          viewAccess: this.links.viewAccess,
          ...(state.grant !== null ? { grant: state.grant } : {}),
        })
      );
    };

    // Backward compatible open-room behavior: on an unprotected public room
    // any passphrase-style auth succeeds as editor. Preserve link provenance
    // when the presented token actually matches an active link.
    if (
      !isLinkMessage &&
      !this.auth.protected &&
      this.links.viewAccess === "public"
    ) {
      const match = await resolveRoomCredential({ auth: this.auth, links: this.links }, rawCredential);
      const decision = resolveAccess(
        { protected: this.auth.protected, links: this.links },
        match
      );
      completeAuth(decision.canView ? decision : resolveAccess(
        { protected: this.auth.protected, links: this.links },
        { kind: "none" }
      ));
      return;
    }

    if (
      !isLinkMessage &&
      this.auth.protected &&
      isMalformedPassphraseInput(rawCredential)
    ) {
      this.sendError(
        ws,
        "INVALID_PASSPHRASE",
        "Passphrase is malformed"
      );
      return;
    }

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

    const match: CredentialMatch = await resolveRoomCredential(
      { auth: this.auth, links: this.links },
      rawCredential
    );
    const acceptedMatch =
      match.kind === "passphrase" ||
      match.kind === "edit-link" ||
      match.kind === "view-link";
    const accepted =
      acceptedMatch && (!isLinkMessage || match.kind !== "passphrase");
    const decision = accepted
      ? resolveAccess(
          { protected: this.auth.protected, links: this.links },
          match
        )
      : null;
    if (!decision || !decision.canView) {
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
      if (isLinkMessage) {
        this.sendError(ws, "INVALID_LINK", "Invalid room link token");
      } else {
        this.sendError(ws, "INVALID_TOKEN", "Invalid room passphrase");
      }
      return;
    }

    completeAuth(decision);
  }

  private async handleElementChange(
    ws: WebSocket,
    event: ExcalidrawElementChange,
    roomHash: string | undefined
  ): Promise<void> {
    const now = Date.now();
    if (event.fileRefs && Object.keys(event.fileRefs).length > 0) {
      if (!roomHash) {
        logEvent("invalid_message", {
          roomHash,
          role: "editor",
          code: "INVALID_FILE_REF",
        });
        this.sendError(
          ws,
          "INVALID_FILE_REF",
          "Unable to verify file reference"
        );
        return;
      }
      const bucket = this.env.ROOM_FILES;
      for (const ref of Object.values(event.fileRefs)) {
        const key = buildFileKey(roomHash, ref.id);
        let head = null;
        try {
          head = bucket ? await bucket.head(key) : null;
        } catch (error) {
          logError("persistence.failed", {
            roomHash,
            operation: "file.head",
            error: getErrorMessage(error),
          });
          this.sendError(
            ws,
            "INVALID_FILE_REF",
            "Failed to verify file reference"
          );
          return;
        }
        const validation = validateStoredFileRefHead(ref, head);
        if (!validation.valid) {
          logEvent("invalid_message", {
            roomHash,
            role: "editor",
            code: "INVALID_FILE_REF",
            reason: validation.reason,
          });
          this.sendError(
            ws,
            "INVALID_FILE_REF",
            "File reference does not match a stored room file"
          );
          return;
        }
      }
    }

    const mergeResult = mergeScene(
      this.scene,
      event.data,
      event.files,
      event.fileRefs
    );
    if (!mergeResult.changed) {
      return;
    }

    const next = mergeResult.snapshot;
    const currentBytes = this.getCurrentSceneBytes();
    const nextBytes = measurePersistedSceneBytes(next);
    if (shouldRejectSceneGrowth(currentBytes, nextBytes, this.maxSceneBytes)) {
      logEvent("scene.too_large", {
        roomHash,
        currentBytes,
        nextBytes,
        maxBytes: this.maxSceneBytes,
      });
      this.sendError(
        ws,
        "SCENE_TOO_LARGE",
        `Scene exceeds maximum size of ${this.maxSceneBytes} bytes`
      );
      return;
    }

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

    // If edits were quiet long enough and an auto snapshot is pending for
    // the current scene, capture that settled pre-change state before
    // applying the incoming change. Never captures mid-burst states.
    await this.maybeCaptureAutoSnapshot(roomHash, "settled", now);
    this.scene = next;
    this.sceneBytes = nextBytes;
    this.lastAcceptedChangeAt = now;
    this.broadcastSceneChange();
  }

  private isOwnerRequest(request: Request): boolean {
    return isRoomOwnerUserId(
      request.headers.get("x-room-user-id")?.trim() || undefined,
      this.owner
    );
  }

  private async authorizeHttpCredential(
    request: Request,
    roomHash: string,
    operation: string,
    isAuthorized: (match: CredentialMatch, room: RoomAccessState) => boolean
  ): Promise<Response | null> {
    if (this.isOwnerRequest(request)) {
      return null;
    }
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
    const auth = this.auth;
    const links = this.links;
    const room: RoomAccessState = { protected: auth.protected, links };
    const match = await resolveRoomCredential({ auth, links }, bearer);
    if (!isAuthorized(match, room)) {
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

  private authorizeEditorAction(
    request: Request,
    roomHash: string,
    operation: string
  ): Promise<Response | null> {
    return this.authorizeHttpCredential(
      request,
      roomHash,
      operation,
      (match) => match.kind === "passphrase" || match.kind === "edit-link"
    );
  }

  /**
   * Shared authorization for auth-mutation and link/access management
   * endpoints. Fully open rooms allow anonymous management; otherwise the
   * credential must resolve to the editor role under the current room state.
   */
  private async authorizeManagement(
    request: Request,
    roomHash: string,
    operation: string
  ): Promise<Response | null> {
    if (this.isOwnerRequest(request)) {
      return null;
    }
    const room: RoomAccessState = {
      protected: this.auth.protected,
      links: this.links,
    };
    if (!requiresEditorCredentialForManagement(room)) {
      return null;
    }
    return this.authorizeHttpCredential(
      request,
      roomHash,
      operation,
      (match, currentRoom) => isManagementAuthorized(currentRoom, match)
    );
  }

  /**
   * Link-only view access check for HTTP callers. Any valid credential
   * (passphrase, edit link, view link) grants read access; missing/wrong
   * credentials return LINK_REQUIRED / INVALID_LINK and share the per-IP
   * authentication failure throttle.
   */
  private async authorizeLinkAccess(
    request: Request,
    roomHash: string,
    operation: string
  ): Promise<Response | null> {
    if (this.isOwnerRequest(request)) {
      return null;
    }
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
    if (bearer === null) {
      return errorResponse(
        "LINK_REQUIRED",
        "A link token is required to access this room",
        401
      );
    }
    const match = await resolveRoomCredential(
      { auth: this.auth, links: this.links },
      bearer
    );
    const decision = resolveAccess(
      { protected: this.auth.protected, links: this.links },
      match
    );
    if (!decision.canView) {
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
        "INVALID_LINK",
        "Invalid room link token",
        401
      );
    }
    return null;
  }

  /** "View" auth for snapshot reads: same rule as GET /meta. */
  private authorizeSnapshotView(
    request: Request,
    roomHash: string,
    operation: string
  ): Promise<Response | null> {
    if (this.links.viewAccess !== "link") {
      return Promise.resolve(null);
    }
    return this.authorizeLinkAccess(request, roomHash, operation);
  }

  /** "Edit" auth for snapshot mutations: same rule as PUT /meta. */
  private authorizeSnapshotEdit(
    request: Request,
    roomHash: string,
    operation: string
  ): Promise<Response | null> {
    if (this.auth.protected) {
      return this.authorizeEditorAction(request, roomHash, operation);
    }
    if (this.links.viewAccess === "link") {
      return this.authorizeLinkAccess(request, roomHash, operation);
    }
    return Promise.resolve(null);
  }

  private async consumeSnapshotRateLimit(
    request: Request,
    roomHash: string
  ): Promise<Response | null> {
    const clientIp =
      request.headers.get("x-room-client-ip")?.trim() || "local";
    const ipHash = await sha256Hex(clientIp);
    const now = Date.now();
    const result = tryConsumeFixedWindowMap(
      this.ipSnapshotOps,
      ipHash,
      SNAPSHOT_IP_RATE_LIMIT.maxOperations,
      SNAPSHOT_IP_RATE_LIMIT.windowMs,
      now
    );
    if (result.allowed) {
      return null;
    }
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(result.retryAfterMs / 1000)
    );
    logEvent("snapshot.rate_limited", { roomHash, retryAfterSeconds });
    return errorResponse("RATE_LIMITED", "Too many snapshot operations", 429, {
      retryAfterSeconds,
    });
  }

  private async readJsonBody(
    request: Request,
    maxBytes: number
  ): Promise<
    { ok: true; body: unknown } | { ok: false; response: Response }
  > {
    const invalidBody = (message: string): Response =>
      errorResponse("INVALID_BODY", message, 400);
    const declaredLength = request.headers.get("Content-Length");
    if (declaredLength !== null) {
      const numericLength = Number(declaredLength);
      if (Number.isFinite(numericLength) && numericLength > maxBytes) {
        await discardRequestBody(request);
        return {
          ok: false,
          response: invalidBody(
            `Request body must be at most ${maxBytes} bytes`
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
    if (buffer.byteLength > maxBytes) {
      return {
        ok: false,
        response: invalidBody(
          `Request body must be at most ${maxBytes} bytes`
        ),
      };
    }
    if (buffer.byteLength === 0) {
      return { ok: true, body: {} };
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
  }

  private async writeSnapshotStorageBatch(operations: {
    scene?: SceneSnapshot;
    index?: SnapshotSummary[];
    putScenes?: Array<{ id: string; scene: PersistedScene }>;
    deleteSceneIds?: string[];
  }): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      if (operations.scene) {
        await txn.put(SCENE_STORAGE_KEY, toPersistedScene(operations.scene));
      }
      if (operations.index) {
        await txn.put(SNAPSHOT_INDEX_STORAGE_KEY, operations.index);
      }
      for (const entry of operations.putScenes ?? []) {
        await txn.put(snapshotSceneStorageKey(entry.id), entry.scene);
      }
      for (const id of operations.deleteSceneIds ?? []) {
        await txn.delete(snapshotSceneStorageKey(id));
      }
    });
  }

  private findSnapshot(snapshotId: string): SnapshotSummary | null {
    return (
      this.snapshots.find((snapshot) => snapshot.id === snapshotId) ?? null
    );
  }

  private createSnapshotRecord(
    index: readonly SnapshotSummary[],
    kind: SnapshotKind,
    name: string | null,
    createdBy: string | null,
    now: number
  ): { summary: SnapshotSummary; captured: CapturedSnapshotScene } {
    let id = generateSnapshotId(now);
    for (
      let attempt = 0;
      attempt < 10 && index.some((snapshot) => snapshot.id === id);
      attempt += 1
    ) {
      id = generateSnapshotId(now);
    }
    const captured = captureSnapshotScene(this.scene);
    const summary = createSnapshotSummary({
      id,
      createdAt: now,
      kind,
      name,
      createdBy,
      revision: this.scene.revision,
      elementCount: captured.elementCount,
      bytes: captured.bytes,
    });
    return { summary, captured };
  }

  private broadcastSnapshotsMessage(
    reason: SnapshotsMessage["reason"],
    snapshotId: string,
    by: string | null
  ): void {
    const payload = JSON.stringify({
      type: "snapshots",
      reason,
      snapshotId,
      by,
    });
    for (const session of this.ctx.getWebSockets()) {
      const state = this.readSocketState(session);
      if (state.grant === null) {
        continue;
      }
      this.sendSafely(session, payload);
    }
  }

  /**
   * Capture an auto snapshot when due. Never throws: failures are logged and
   * must not affect the caller (elementChange persistence/broadcast, close).
   */
  private async maybeCaptureAutoSnapshot(
    roomHash: string | undefined,
    trigger: AutoSnapshotTrigger | "settled",
    now: number = Date.now()
  ): Promise<void> {
    try {
      let liveElementCount = 0;
      for (const element of this.scene.elements) {
        if (!element.isDeleted) {
          liveElementCount += 1;
        }
      }
      const shouldCapture =
        trigger === "settled"
          ? shouldCaptureSettledAutoSnapshot({
              index: this.snapshots,
              revision: this.scene.revision,
              liveElementCount,
              lastAcceptedChangeAt: this.lastAcceptedChangeAt,
              now,
            })
          : shouldCaptureAutoSnapshot({
              index: this.snapshots,
              revision: this.scene.revision,
              liveElementCount,
              now,
              trigger,
            });
      if (!shouldCapture) {
        return;
      }
      const { summary, captured } = this.createSnapshotRecord(
        this.snapshots,
        "auto",
        null,
        null,
        now
      );
      const { index, removed } = addSnapshotToIndex(this.snapshots, summary);
      await this.writeSnapshotStorageBatch({
        index,
        putScenes: [{ id: summary.id, scene: captured.persisted }],
        deleteSceneIds: removed.map((snapshot) => snapshot.id),
      });
      this.snapshots = index;
      logEvent("snapshot.create", {
        roomHash,
        kind: "auto",
        bytes: summary.bytes,
      });
      if (removed.length > 0) {
        logEvent("snapshot.prune", { roomHash });
      }
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.auto",
        error: getErrorMessage(error),
      });
    }
  }

  private async handleGetSnapshots(
    request: Request,
    roomHash: string
  ): Promise<Response> {
    const denied = await this.authorizeSnapshotView(
      request,
      roomHash,
      "snapshots.list"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
    }
    // Opening History after edits have gone quiet should show the settled
    // scene; capture the pending auto snapshot before listing.
    await this.maybeCaptureAutoSnapshot(roomHash, "settled");
    return jsonResponse({ snapshots: this.snapshots });
  }

  private async handlePostSnapshot(
    request: Request,
    roomHash: string
  ): Promise<Response> {
    const denied = await this.authorizeSnapshotEdit(
      request,
      roomHash,
      "snapshots.create"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
    }
    const parsed = await this.readJsonBody(request, SNAPSHOT_BODY_MAX_BYTES);
    if (!parsed.ok) {
      return parsed.response;
    }
    const validation = validateSnapshotCreateBody(parsed.body);
    if (!validation.ok) {
      return errorResponse(validation.code, validation.message, 400);
    }
    const limited = await this.consumeSnapshotRateLimit(request, roomHash);
    if (limited) {
      return limited;
    }
    if (countManualSnapshots(this.snapshots) >= MAX_MANUAL_SNAPSHOTS) {
      return errorResponse(
        "SNAPSHOT_LIMIT",
        `At most ${MAX_MANUAL_SNAPSHOTS} manual snapshots are allowed`,
        409
      );
    }
    const now = Date.now();
    const { summary, captured } = this.createSnapshotRecord(
      this.snapshots,
      "manual",
      validation.value.name,
      validation.value.createdBy,
      now
    );
    const { index, removed } = addSnapshotToIndex(this.snapshots, summary);
    try {
      await this.writeSnapshotStorageBatch({
        index,
        putScenes: [{ id: summary.id, scene: captured.persisted }],
        deleteSceneIds: removed.map((snapshot) => snapshot.id),
      });
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.create",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist snapshot",
        500
      );
    }
    this.snapshots = index;
    logEvent("snapshot.create", {
      roomHash,
      kind: "manual",
      bytes: summary.bytes,
    });
    if (removed.length > 0) {
      logEvent("snapshot.prune", { roomHash });
    }
    await this.ensureMetaRetentionAlarm(roomHash);
    this.broadcastSnapshotsMessage("created", summary.id, summary.createdBy);
    return jsonResponse({ snapshot: summary }, 201);
  }

  private async handleGetSnapshot(
    request: Request,
    roomHash: string,
    snapshotId: string
  ): Promise<Response> {
    const denied = await this.authorizeSnapshotView(
      request,
      roomHash,
      "snapshots.get"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
    }
    const snapshot = this.findSnapshot(snapshotId);
    if (!snapshot) {
      return errorResponse("SNAPSHOT_NOT_FOUND", "Snapshot not found", 404);
    }
    let scene: SceneSnapshot | null;
    try {
      scene = await loadSnapshotSceneFromStorage(this.ctx.storage, snapshotId);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.get",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to load snapshot",
        500
      );
    }
    if (!scene) {
      return errorResponse("SNAPSHOT_NOT_FOUND", "Snapshot not found", 404);
    }
    return jsonResponse({
      snapshot,
      scene: {
        elements: scene.elements.filter((element) => !element.isDeleted),
        files: scene.files,
        fileRefs: scene.fileRefs,
      },
    });
  }

  private async handlePatchSnapshot(
    request: Request,
    roomHash: string,
    snapshotId: string
  ): Promise<Response> {
    const denied = await this.authorizeSnapshotEdit(
      request,
      roomHash,
      "snapshots.rename"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
    }
    const parsed = await this.readJsonBody(request, SNAPSHOT_BODY_MAX_BYTES);
    if (!parsed.ok) {
      return parsed.response;
    }
    const validation = validateSnapshotRenameBody(parsed.body);
    if (!validation.ok) {
      return errorResponse(validation.code, validation.message, 400);
    }
    const limited = await this.consumeSnapshotRateLimit(request, roomHash);
    if (limited) {
      return limited;
    }
    const existing = this.findSnapshot(snapshotId);
    if (!existing) {
      return errorResponse("SNAPSHOT_NOT_FOUND", "Snapshot not found", 404);
    }
    const converting = existing.kind !== "manual";
    if (
      converting &&
      countManualSnapshots(this.snapshots) >= MAX_MANUAL_SNAPSHOTS
    ) {
      return errorResponse(
        "SNAPSHOT_LIMIT",
        `At most ${MAX_MANUAL_SNAPSHOTS} manual snapshots are allowed`,
        409
      );
    }
    const nextSummary: SnapshotSummary = {
      ...existing,
      name: validation.value.name,
      kind: converting ? "manual" : existing.kind,
    };
    if (
      nextSummary.name === existing.name &&
      nextSummary.kind === existing.kind
    ) {
      await this.ensureMetaRetentionAlarm(roomHash);
      return jsonResponse({ snapshot: existing }, 200);
    }
    const nextIndex = this.snapshots.map((snapshot) =>
      snapshot.id === snapshotId ? nextSummary : snapshot
    );
    try {
      await this.ctx.storage.put(SNAPSHOT_INDEX_STORAGE_KEY, nextIndex);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.rename",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist snapshot",
        500
      );
    }
    this.snapshots = nextIndex;
    await this.ensureMetaRetentionAlarm(roomHash);
    this.broadcastSnapshotsMessage("renamed", snapshotId, null);
    return jsonResponse({ snapshot: nextSummary }, 200);
  }

  private async handleDeleteSnapshot(
    request: Request,
    roomHash: string,
    snapshotId: string
  ): Promise<Response> {
    const denied = await this.authorizeSnapshotEdit(
      request,
      roomHash,
      "snapshots.delete"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
    }
    await discardRequestBody(request);
    const limited = await this.consumeSnapshotRateLimit(request, roomHash);
    if (limited) {
      return limited;
    }
    const existing = this.findSnapshot(snapshotId);
    if (!existing) {
      return errorResponse("SNAPSHOT_NOT_FOUND", "Snapshot not found", 404);
    }
    const nextIndex = this.snapshots.filter(
      (snapshot) => snapshot.id !== snapshotId
    );
    try {
      await this.writeSnapshotStorageBatch({
        index: nextIndex,
        deleteSceneIds: [snapshotId],
      });
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.delete",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to delete snapshot",
        500
      );
    }
    this.snapshots = nextIndex;
    await this.ensureMetaRetentionAlarm(roomHash);
    this.broadcastSnapshotsMessage("deleted", snapshotId, null);
    logEvent("snapshot.delete", { roomHash });
    return new Response(null, { status: 204 });
  }

  private async handleRestoreSnapshot(
    request: Request,
    roomHash: string,
    snapshotId: string
  ): Promise<Response> {
    const denied = await this.authorizeSnapshotEdit(
      request,
      roomHash,
      "snapshots.restore"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
    }
    const parsed = await this.readJsonBody(request, SNAPSHOT_BODY_MAX_BYTES);
    if (!parsed.ok) {
      return parsed.response;
    }
    const validation = validateSnapshotRestoreBody(parsed.body);
    if (!validation.ok) {
      return errorResponse(validation.code, validation.message, 400);
    }
    const limited = await this.consumeSnapshotRateLimit(request, roomHash);
    if (limited) {
      return limited;
    }
    const target = this.findSnapshot(snapshotId);
    if (!target) {
      return errorResponse("SNAPSHOT_NOT_FOUND", "Snapshot not found", 404);
    }
    let snapshotScene: SceneSnapshot | null;
    try {
      snapshotScene = await loadSnapshotSceneFromStorage(
        this.ctx.storage,
        snapshotId
      );
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.restore",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to load snapshot",
        500
      );
    }
    if (!snapshotScene) {
      return errorResponse("SNAPSHOT_NOT_FOUND", "Snapshot not found", 404);
    }

    const now = Date.now();
    const by = validation.value.by;
    const restored = buildRestoredScene(
      this.scene,
      snapshotScene,
      now,
      generateRandomNonce
    );
    const currentBytes = this.getCurrentSceneBytes();
    const nextBytes = measurePersistedSceneBytes(restored);
    if (shouldRejectSceneGrowth(currentBytes, nextBytes, this.maxSceneBytes)) {
      logEvent("scene.too_large", {
        roomHash,
        currentBytes,
        nextBytes,
        maxBytes: this.maxSceneBytes,
      });
      return errorResponse(
        "SCENE_TOO_LARGE",
        `Scene exceeds maximum size of ${this.maxSceneBytes} bytes`,
        413
      );
    }

    const preRestore = this.createSnapshotRecord(
      this.snapshots,
      "pre-restore",
      null,
      by,
      now
    );
    const preSummary = preRestore.summary;
    const { index: nextIndex, removed } = addSnapshotToIndex(
      this.snapshots,
      preSummary
    );
    try {
      await this.writeSnapshotStorageBatch({
        scene: restored,
        index: nextIndex,
        putScenes: [{ id: preSummary.id, scene: preRestore.captured.persisted }],
        deleteSceneIds: removed.map((snapshot) => snapshot.id),
      });
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "snapshot.restore",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist restored scene",
        500
      );
    }

    this.scene = restored;
    this.sceneBytes = nextBytes;
    this.snapshots = nextIndex;
    logEvent("snapshot.create", {
      roomHash,
      kind: "pre-restore",
      bytes: preSummary.bytes,
    });
    if (removed.length > 0) {
      logEvent("snapshot.prune", { roomHash });
    }
    await this.ensureMetaRetentionAlarm(roomHash);
    this.broadcastSceneChange();
    this.broadcastSnapshotsMessage("restored", snapshotId, by);
    logEvent("snapshot.restore", { roomHash });
    return jsonResponse(
      { preRestore: preSummary, revision: restored.revision },
      200
    );
  }

  private async handlePutAuth(
    request: Request,
    roomHash: string
  ): Promise<Response> {
    const denied = await this.authorizeManagement(
      request,
      roomHash,
      "auth.put"
    );
    if (denied) {
      await discardRequestBody(request);
      return denied;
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
    this.reconcileSocketsAfterAuthChange();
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
    const denied = await this.authorizeManagement(
      request,
      roomHash,
      "auth.delete"
    );
    if (denied) {
      return denied;
    }
    if (!this.auth.protected) {
      return jsonResponse(
        { protected: false, authVersion: this.auth.authVersion },
        200
      );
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
    this.reconcileSocketsAfterAuthChange();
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

  private async handlePostLink(
    request: Request,
    roomHash: string,
    kind: "view" | "edit"
  ): Promise<Response> {
    await discardRequestBody(request);
    const denied = await this.authorizeManagement(
      request,
      roomHash,
      "links.create"
    );
    if (denied) {
      return denied;
    }

    let token: string;
    let tokenHash: string;
    try {
      token = generateShareLinkToken();
      tokenHash = await hashShareLinkToken(token);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "links.hash",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to generate share link",
        500
      );
    }

    const next = withShareLink(this.links, kind, tokenHash, Date.now());
    try {
      await this.ctx.storage.put(SHARE_LINKS_STORAGE_KEY, next);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "links",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist share links",
        500
      );
    }

    this.applyRoomLinksChange(next);
    logEvent("room.links_change", { roomHash, kind });
    await this.ensureMetaRetentionAlarm(roomHash);
    return jsonResponse(
      { kind, token, state: toRoomLinksState(next) },
      200
    );
  }

  private async handleDeleteLink(
    request: Request,
    roomHash: string,
    kind: "view" | "edit"
  ): Promise<Response> {
    await discardRequestBody(request);
    const denied = await this.authorizeManagement(
      request,
      roomHash,
      "links.delete"
    );
    if (denied) {
      return denied;
    }
    if (this.links[kind] === null) {
      return jsonResponse(toRoomLinksState(this.links), 200);
    }

    const next = withoutShareLink(this.links, kind);
    try {
      await this.ctx.storage.put(SHARE_LINKS_STORAGE_KEY, next);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "links",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist share links",
        500
      );
    }

    this.applyRoomLinksChange(next);
    logEvent("room.links_change", { roomHash, kind });
    await this.ensureMetaRetentionAlarm(roomHash);
    return jsonResponse(toRoomLinksState(next), 200);
  }

  private async handlePutAccess(
    request: Request,
    roomHash: string
  ): Promise<Response> {
    const earlyReturn = async (response: Response): Promise<Response> => {
      await discardRequestBody(request);
      return response;
    };
    const denied = await this.authorizeManagement(
      request,
      roomHash,
      "access.put"
    );
    if (denied) {
      return earlyReturn(denied);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(
        "INVALID_BODY",
        'Request body must be a JSON object with viewAccess "public" or "link"',
        400
      );
    }
    const validation = validateViewAccessUpdate(body);
    if (!validation.ok) {
      return errorResponse(validation.code, validation.message, 400);
    }
    if (validation.viewAccess === this.links.viewAccess) {
      await this.ensureMetaRetentionAlarm(roomHash);
      return jsonResponse(toRoomLinksState(this.links), 200);
    }

    const next = withViewAccess(this.links, validation.viewAccess);
    try {
      await this.ctx.storage.put(SHARE_LINKS_STORAGE_KEY, next);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "links",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist room access",
        500
      );
    }

    this.applyRoomLinksChange(next);
    logEvent("room.access_change", {
      roomHash,
      viewAccess: next.viewAccess,
    });
    await this.ensureMetaRetentionAlarm(roomHash);
    return jsonResponse(toRoomLinksState(next), 200);
  }

  private async ensureMetaRetentionAlarm(roomHash: string): Promise<void> {
    if (this.ctx.getWebSockets().length > 0) {
      return;
    }
    try {
      const currentAlarm = await this.ctx.storage.getAlarm();
      if (currentAlarm === null) {
        await this.ctx.storage.setAlarm(Date.now() + ROOM_RETENTION_MS);
      }
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "setAlarm",
        error: getErrorMessage(error),
      });
    }
  }

  private broadcastRoomMeta(meta: StoredRoomMeta): void {
    const payload = JSON.stringify({
      type: "meta",
      name: meta.name,
      updatedAt: meta.updatedAt,
    });
    for (const session of this.ctx.getWebSockets()) {
      const state = this.readSocketState(session);
      if (state.grant === null) {
        continue;
      }
      this.sendSafely(session, payload);
    }
  }

  private async handlePutMeta(
    request: Request,
    roomHash: string,
    roomId: string
  ): Promise<Response> {
    const earlyReturn = async (response: Response): Promise<Response> => {
      await discardRequestBody(request);
      return response;
    };
    const invalidBody = (message: string): Response =>
      errorResponse("INVALID_BODY", message, 400);

    if (this.auth.protected) {
      const denied = await this.authorizeEditorAction(
        request,
        roomHash,
        "meta.put"
      );
      if (denied) {
        return earlyReturn(denied);
      }
    } else if (this.links.viewAccess === "link") {
      const denied = await this.authorizeLinkAccess(
        request,
        roomHash,
        "meta.put"
      );
      if (denied) {
        return earlyReturn(denied);
      }
    }

    const declaredLength = request.headers.get("Content-Length");
    if (declaredLength !== null) {
      const numericLength = Number(declaredLength);
      if (
        Number.isFinite(numericLength) &&
        numericLength > ROOM_META_BODY_MAX_BYTES
      ) {
        return earlyReturn(
          invalidBody(
            `Request body must be at most ${ROOM_META_BODY_MAX_BYTES} bytes`
          )
        );
      }
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await request.arrayBuffer();
    } catch {
      return invalidBody("Failed to read request body");
    }
    if (buffer.byteLength > ROOM_META_BODY_MAX_BYTES) {
      return invalidBody(
        `Request body must be at most ${ROOM_META_BODY_MAX_BYTES} bytes`
      );
    }

    let body: unknown;
    try {
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: false,
      }).decode(buffer);
      body = JSON.parse(text);
    } catch {
      return invalidBody("Request body must be valid JSON");
    }

    const validation = validateRoomMetaUpdate(body);
    if (!validation.ok) {
      return errorResponse(validation.code, validation.message, 400);
    }

    const clientIp =
      request.headers.get("x-room-client-ip")?.trim() || "local";
    const ipHash = await sha256Hex(clientIp);
    const now = Date.now();
    const updateLimit = tryConsumeFixedWindowMap(
      this.ipMetaUpdates,
      ipHash,
      META_IP_RATE_LIMIT.maxUpdates,
      META_IP_RATE_LIMIT.windowMs,
      now
    );
    if (!updateLimit.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(updateLimit.retryAfterMs / 1000)
      );
      logEvent("room.meta_rate_limited", { roomHash, retryAfterSeconds });
      return errorResponse("RATE_LIMITED", "Too many room name updates", 429, {
        retryAfterSeconds,
      });
    }

    if (validation.name === this.meta.name) {
      await this.syncRoomNameToD1(roomId, roomHash, this.meta.name, now);
      await this.ensureMetaRetentionAlarm(roomHash);
      return jsonResponse(toRoomMeta(this.meta), 200);
    }

    const next = createStoredRoomMeta(validation.name, now);
    try {
      await this.ctx.storage.put(ROOM_META_STORAGE_KEY, next);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "meta",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to persist room metadata",
        500
      );
    }

    this.meta = next;
    await this.syncRoomNameToD1(roomId, roomHash, next.name, now);
    await this.ensureMetaRetentionAlarm(roomHash);
    this.broadcastRoomMeta(next);
    logEvent("room.meta_change", { roomHash });
    return jsonResponse(toRoomMeta(next), 200);
  }

  /**
   * Best-effort dashboard name sync: a room meta rename updates `rooms.name`
   * when the accounts D1 row exists; failures never fail the meta request.
   */
  private async syncRoomNameToD1(
    roomId: string,
    roomHash: string,
    name: string | null,
    nowMs: number
  ): Promise<void> {
    if (!this.env.DB) {
      return;
    }
    try {
      await updateRoomNameIfRowExists(
        this.env.DB as unknown as AccountDb,
        roomId,
        name,
        nowMs
      );
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "accounts.room_name",
        error: getErrorMessage(error),
      });
    }
  }

  private async handleInternalMeta(request: Request): Promise<Response> {
    if (request.headers.get(ROOM_INTERNAL_HEADER) !== "meta") {
      await discardRequestBody(request);
      return errorResponse("NOT_FOUND", "Not found", 404);
    }
    if (request.method.toUpperCase() !== "GET") {
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "GET" },
      });
    }
    return jsonResponse(toRoomMeta(this.meta));
  }

  /**
   * Internal Worker -> DO owner sync (`/internal/owner`). Persists the
   * `"owner"` storage record before updating memory and live socket roles.
   */
  private async handleInternalOwner(request: Request): Promise<Response> {
    if (request.headers.get(ROOM_INTERNAL_HEADER) !== "owner") {
      await discardRequestBody(request);
      return errorResponse("NOT_FOUND", "Not found", 404);
    }
    const method = request.method.toUpperCase();
    if (method !== "PUT" && method !== "DELETE") {
      await discardRequestBody(request);
      return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
        headers: { Allow: "PUT, DELETE" },
      });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse("INVALID_BODY", "Request body must be valid JSON", 400);
    }
    const userId =
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? (body as { userId?: unknown }).userId
        : undefined;
    if (
      typeof userId !== "string" ||
      userId.length === 0 ||
      userId.length > 256
    ) {
      return errorResponse("INVALID_BODY", "userId is required", 400);
    }
    const roomHash = this.roomHash;
    if (method === "PUT") {
      if (this.owner?.userId === userId) {
        return jsonResponse({ ok: true, owner: true }, 200);
      }
      const next: StoredRoomOwner = { userId };
      try {
        await this.ctx.storage.put(ROOM_OWNER_STORAGE_KEY, next);
      } catch (error) {
        logError("persistence.failed", {
          roomHash,
          operation: "owner",
          error: getErrorMessage(error),
        });
        return errorResponse(
          "PERSISTENCE_FAILED",
          "Failed to persist room owner",
          500
        );
      }
      this.applyRoomOwnerChange(next);
      return jsonResponse({ ok: true, owner: true }, 200);
    }
    if (!this.owner || this.owner.userId !== userId) {
      return jsonResponse({ ok: true, owner: false }, 200);
    }
    try {
      await this.ctx.storage.delete(ROOM_OWNER_STORAGE_KEY);
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "owner",
        error: getErrorMessage(error),
      });
      return errorResponse(
        "PERSISTENCE_FAILED",
        "Failed to clear room owner",
        500
      );
    }
    this.applyRoomOwnerChange(null);
    return jsonResponse({ ok: true, owner: false }, 200);
  }

  /**
   * Re-evaluate every socket after an owner claim/release: new owners gain
   * the `"owner"` editor grant, former owners fall back to public access or
   * lose view access (closed with LINK_REQUIRED / 4403), and changed roles
   * receive an updated `auth` reply.
   */
  private applyRoomOwnerChange(next: StoredRoomOwner | null): void {
    const before = this.snapshotSocketAccess();
    this.owner = next;
    for (const session of this.ctx.getWebSockets()) {
      const previous = before.get(session);
      const after = this.readSocketState(session);
      if (after.grant === null) {
        if (previous && previous.grant !== null) {
          this.sendError(
            session,
            "LINK_REQUIRED",
            "A link token is required to access this room"
          );
          this.closeSafely(session, 4403, "LINK_REQUIRED");
        }
        continue;
      }
      if (
        !previous ||
        previous.role !== after.role ||
        previous.grant !== after.grant ||
        previous.grantVersion !== after.grantVersion
      ) {
        this.sendSafely(session, this.serializeAuthState(after));
      }
    }
  }

  private async handleGetFile(
    request: Request,
    roomId: string,
    fileId: string,
    headOnly: boolean
  ): Promise<Response> {
    const roomHash = await this.getRoomHash(roomId);
    if (this.links.viewAccess === "link") {
      const denied = await this.authorizeLinkAccess(
        request,
        roomHash,
        headOnly ? "file.head" : "file.get"
      );
      if (denied) {
        return denied;
      }
    }
    const key = buildFileKey(roomHash, fileId);
    const bucket = this.env.ROOM_FILES;
    try {
      if (headOnly) {
        const object = bucket ? await bucket.head(key) : null;
        if (!object) {
          logEvent("file.missing", { roomHash, fileId });
          return errorResponse("FILE_NOT_FOUND", "File not found", 404);
        }
        const headers = buildFileDownloadHeaders({
          fileId,
          contentType: object.httpMetadata?.contentType,
          size: object.size,
          etag: object.etag,
        });
        return new Response(null, { status: 200, headers });
      }
      const object = bucket ? await bucket.get(key) : null;
      if (!object) {
        logEvent("file.missing", { roomHash, fileId });
        return errorResponse("FILE_NOT_FOUND", "File not found", 404);
      }
      const headers = buildFileDownloadHeaders({
        fileId,
        contentType: object.httpMetadata?.contentType,
        size: object.size,
        etag: object.etag,
      });
      return new Response(object.body as unknown as BodyInit, {
        status: 200,
        headers,
      });
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "file.get",
        error: getErrorMessage(error),
      });
      return errorResponse("STORAGE_ERROR", "Failed to read file", 500);
    }
  }

  private async handlePutFile(
    request: Request,
    roomHash: string,
    fileId: string
  ): Promise<Response> {
    const earlyReturn = async (response: Response): Promise<Response> => {
      await discardRequestBody(request);
      return response;
    };

    if (!this.env.ROOM_FILES) {
      logEvent("file.storage_unavailable", { roomHash, fileId });
      return earlyReturn(
        errorResponse(
          "FILE_STORAGE_UNAVAILABLE",
          "Large image storage is not enabled on this deployment",
          501
        )
      );
    }

    if (this.auth.protected) {
      const denied = await this.authorizeEditorAction(
        request,
        roomHash,
        "file.put"
      );
      if (denied) {
        return earlyReturn(denied);
      }
    } else if (this.links.viewAccess === "link") {
      const denied = await this.authorizeLinkAccess(
        request,
        roomHash,
        "file.put"
      );
      if (denied) {
        return earlyReturn(denied);
      }
    }

    const rawContentType = request.headers.get("Content-Type");
    const mimeType = rawContentType
      ? normalizeMimeType(rawContentType)
      : "";
    if (!mimeType || !isAllowedImageMimeType(mimeType)) {
      return earlyReturn(
        errorResponse(
          "UNSUPPORTED_MEDIA_TYPE",
          "Unsupported file media type",
          415
        )
      );
    }

    const contentLength = parseContentLength(
      request.headers.get("Content-Length")
    );
    if (contentLength === null || contentLength <= 0) {
      return earlyReturn(
        errorResponse(
          "LENGTH_REQUIRED",
          "Content-Length must be a positive integer",
          411
        )
      );
    }
    if (contentLength > MAX_UPLOAD_FILE_BYTES) {
      return earlyReturn(
        errorResponse(
          "FILE_TOO_LARGE",
          `File exceeds maximum size of ${MAX_UPLOAD_FILE_BYTES} bytes`,
          413
        )
      );
    }

    const metadata = parseUploadMetadataHeaders(
      request.headers.get("X-File-Created"),
      request.headers.get("X-File-Version")
    );
    if (!metadata) {
      return earlyReturn(
        errorResponse(
          "INVALID_FILE_METADATA",
          "X-File-Created and optional X-File-Version must be finite nonnegative numbers",
          400
        )
      );
    }

    const clientIp =
      request.headers.get("x-room-client-ip")?.trim() || "local";
    const ipHash = await sha256Hex(clientIp);
    const now = Date.now();
    const uploadResult = tryConsumeFixedWindowMap(
      this.ipUploads,
      ipHash,
      UPLOAD_IP_RATE_LIMIT.maxUploads,
      UPLOAD_IP_RATE_LIMIT.windowMs,
      now
    );
    if (!uploadResult.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(uploadResult.retryAfterMs / 1000)
      );
      logEvent("file.upload_rate_limited", {
        roomHash,
        fileId,
        retryAfterSeconds,
      });
      return earlyReturn(
        errorResponse("RATE_LIMITED", "Too many uploads", 429, {
          retryAfterSeconds,
        })
      );
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await request.arrayBuffer();
    } catch {
      return errorResponse("INVALID_BODY", "Failed to read request body", 400);
    }
    const byteLength = buffer.byteLength;
    if (byteLength > MAX_UPLOAD_FILE_BYTES) {
      return errorResponse(
        "FILE_TOO_LARGE",
        `File exceeds maximum size of ${MAX_UPLOAD_FILE_BYTES} bytes`,
        413
      );
    }
    if (byteLength !== contentLength) {
      return errorResponse(
        "INVALID_CONTENT_LENGTH",
        "Content-Length does not match uploaded bytes",
        400
      );
    }

    const key = buildFileKey(roomHash, fileId);
    const bucket = this.env.ROOM_FILES;
    let existingObjects: R2ListObjectLike[];
    try {
      existingObjects = bucket
        ? await listRoomFileObjects(bucket, roomHash)
        : [];
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "file.list",
        error: getErrorMessage(error),
      });
      return errorResponse("STORAGE_ERROR", "Failed to check storage quota", 500);
    }
    const quota = evaluateRoomFileQuota(existingObjects, key, byteLength);
    if (!quota.allowed) {
      logEvent("file.quota_exceeded", {
        roomHash,
        fileId,
        size: byteLength,
        currentFiles: quota.currentCount,
        currentBytes: quota.currentBytes,
      });
      return errorResponse(
        "ROOM_STORAGE_LIMIT",
        "Room file storage limit reached",
        413
      );
    }

    if (!bucket) {
      return errorResponse("STORAGE_ERROR", "Room storage unavailable", 500);
    }
    try {
      await bucket.put(key, buffer, {
        httpMetadata: { contentType: mimeType },
        customMetadata: buildUploadCustomMetadata({
          roomHash,
          fileId,
          mimeType,
          created: metadata.created,
          version: metadata.version,
        }),
      });
    } catch (error) {
      logError("persistence.failed", {
        roomHash,
        operation: "file.put",
        error: getErrorMessage(error),
      });
      return errorResponse("STORAGE_ERROR", "Failed to store file", 500);
    }

    const fileRef = createStoredFileRef({
      id: fileId,
      mimeType,
      created: metadata.created,
      version: metadata.version,
      size: byteLength,
    });
    logEvent("file.upload", {
      roomHash,
      fileId,
      size: byteLength,
      mimeType,
    });
    return jsonResponse({ fileRef }, 201);
  }

  private serializeAuthState(state: SocketAttachmentState): string {
    return JSON.stringify({
      type: "auth",
      protected: this.auth.protected,
      role: state.role,
      viewAccess: this.links.viewAccess,
      ...(state.grant !== null ? { grant: state.grant } : {}),
    });
  }

  private serializeLinksState(state: StoredRoomLinks): string {
    return JSON.stringify({ type: "links", ...toRoomLinksState(state) });
  }

  /**
   * Re-evaluate every socket after a passphrase change. Sockets that still
   * hold a valid grant (public, edit-link, view-link, or freshly validated
   * passphrase) receive the per-socket auth state; unauthorized sockets are
   * left to their auth deadline.
   */
  private reconcileSocketsAfterAuthChange(): void {
    for (const session of this.ctx.getWebSockets()) {
      const state = this.readSocketState(session);
      if (state.grant === null) {
        continue;
      }
      this.sendSafely(session, this.serializeAuthState(state));
    }
  }

  private snapshotSocketAccess(): Map<
    WebSocket,
    {
      role: SocketRole;
      grant: SocketGrant | null;
      grantVersion: number | undefined;
    }
  > {
    const snapshot = new Map<
      WebSocket,
      {
        role: SocketRole;
        grant: SocketGrant | null;
        grantVersion: number | undefined;
      }
    >();
    for (const session of this.ctx.getWebSockets()) {
      const state = this.readSocketState(session);
      snapshot.set(session, {
        role: state.role,
        grant: state.grant ?? null,
        grantVersion: state.grantVersion,
      });
    }
    return snapshot;
  }

  /**
   * Apply a persisted links/access transition: re-evaluate every socket
   * against the new state, broadcast the links message to authorized sockets,
   * notify sockets whose role/grant changed, and close sockets that no longer
   * have view access with LINK_REQUIRED / 4403.
   */
  private applyRoomLinksChange(next: StoredRoomLinks): void {
    const before = this.snapshotSocketAccess();
    this.links = next;
    const linksPayload = this.serializeLinksState(next);
    for (const session of this.ctx.getWebSockets()) {
      const after = this.readSocketState(session);
      if (after.grant === null) {
        this.sendError(
          session,
          "LINK_REQUIRED",
          "A link token is required to access this room"
        );
        this.closeSafely(session, 4403, "LINK_REQUIRED");
        continue;
      }
      this.sendSafely(session, linksPayload);
      const previous = before.get(session);
      if (
        !previous ||
        previous.role !== after.role ||
        previous.grant !== after.grant ||
        previous.grantVersion !== after.grantVersion
      ) {
        this.sendSafely(session, this.serializeAuthState(after));
      }
    }
  }

  async webSocketMessage(
    ws: WebSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    await this.enqueue(() => this.handleMessage(ws, message));
  }

  private serializeSceneChange(state: SocketAttachmentState): string {
    const payload: Record<string, unknown> = {
      type: "elementChange",
      data: this.scene.elements,
      files: this.scene.files,
      revision: this.scene.revision,
      auth: {
        protected: this.auth.protected,
        role: state.role,
        ...(state.grant === "owner" ? { grant: "owner" } : {}),
      },
    };
    if (Object.keys(this.scene.fileRefs).length > 0) {
      payload.fileRefs = this.scene.fileRefs;
    }
    return JSON.stringify(payload);
  }

  /** Broadcast the canonical scene snapshot to every authorized socket. */
  private broadcastSceneChange(): void {
    for (const session of this.ctx.getWebSockets()) {
      const sessionState = this.readSocketState(session);
      if (sessionState.grant === null) {
        continue;
      }
      this.sendSafely(session, this.serializeSceneChange(sessionState));
    }
  }

  private sendError(
    ws: WebSocket,
    code: SocketErrorCode,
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
      const nextDeadline = await this.scheduleAuthDeadlineAlarm(ws);
      if (nextDeadline === null) {
        await this.ctx.storage.setAlarm(Date.now() + ROOM_RETENTION_MS);
      }
    } catch (error) {
      logError("persistence.failed", {
        roomHash: this.roomHash,
        operation: "setAlarm",
        error: getErrorMessage(error),
      });
    }
    if (!this.ctx.getWebSockets().some((session) => session !== ws)) {
      await this.enqueue(async () => {
        if (this.ctx.getWebSockets().some((session) => session !== ws)) {
          return;
        }
        await this.maybeCaptureAutoSnapshot(this.roomHash, "disconnect");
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
      const now = Date.now();
      const sockets = this.ctx.getWebSockets();
      if (sockets.length > 0) {
        for (const session of sockets) {
          const state = this.readSocketState(session);
          if (
            state.grant === null &&
            typeof state.authDeadlineAt === "number" &&
            now >= state.authDeadlineAt
          ) {
            this.sendError(
              session,
              "LINK_REQUIRED",
              "A link token is required to access this room"
            );
            this.closeSafely(session, 4403, "LINK_REQUIRED");
          }
        }
        const nextDeadline = await this.scheduleAuthDeadlineAlarm(undefined, now);
        if (nextDeadline === null) {
          await this.ctx.storage.setAlarm(now + ROOM_RETENTION_MS);
        }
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
      this.sceneBytes = undefined;
      this.auth = createDefaultAuthState();
      this.meta = createEmptyRoomMetaState();
      this.links = createDefaultRoomLinksState();
      this.owner = null;
      this.snapshots = [];
      this.lastAcceptedChangeAt = null;
      this.roomHash = undefined;
      this.ipAuthFailures.clear();
      this.ipUploads.clear();
      this.ipMetaUpdates.clear();
      this.ipSnapshotOps.clear();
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
