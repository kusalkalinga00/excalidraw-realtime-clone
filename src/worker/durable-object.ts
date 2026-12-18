import { DurableObject } from "cloudflare:workers";
import {
  parseClientMessage,
  type ErrorMessage,
  type SyncFile,
} from "../types/event.schema";
import {
  loadSceneFromStorage,
  mergeScene,
  SCENE_STORAGE_KEY,
  toPersistedScene,
  type SceneSnapshot,
} from "../types/scene";

const WS_READY_STATE_OPEN = 1;
const WS_CLOSE_MAX_REASON_LENGTH = 123;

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
 * - `{ type: "elementChange", data: Element[], files?: Record<id, File> }`:
 *   merged per element id into canonical room state, persisted, then broadcast
 *   to every socket including the sender.
 *
 * Server -> client:
 * - Setup reply (requester only):
 *   `{ type: "elementChange", data: Element[], files: Record<id, File>, revision }`
 * - Accepted scene change (all sockets):
 *   `{ type: "elementChange", data: Element[], files: Record<id, File>, revision }`
 *   where `data` is the full canonical element array (including tombstones)
 *   and `revision` increases monotonically only when state changed.
 * - Pointer relay (all sockets except sender): `{ type: "pointer", data }`.
 * - Validation/persistence error (sender only):
 *   `{ type: "error", code, message }`; the connection stays open.
 */
export class ExcalidrawWebSocketServer extends DurableObject {
  private scene: SceneSnapshot = {
    revision: 0,
    elements: [],
    files: {},
    fileRefs: {},
  };

  /** Serializes message handling so reads/merges/writes are race-free. */
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.scene = await loadSceneFromStorage(ctx.storage);
    });
  }

  async fetch(): Promise<Response> {
    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);

    this.ctx.acceptWebSocket(server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    await this.enqueue(() => this.handleMessage(ws, message));
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task);
    this.queue = run.catch((error: unknown) => {
      console.error("WebSocket message handler failed", error);
    });
    return this.queue;
  }

  private async handleMessage(
    ws: WebSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    if (typeof message !== "string") {
      this.sendError(
        ws,
        "BINARY_NOT_SUPPORTED",
        "Binary messages are not supported"
      );
      return;
    }

    const result = parseClientMessage(message);
    if (!result.ok) {
      this.sendError(ws, result.code, result.error);
      return;
    }

    const event = result.message;

    if (event.type === "setup") {
      this.sendSafely(ws, this.serializeSceneChange());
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
      this.sendError(ws, "INVALID_TOKEN", "Room authentication is unavailable");
      return;
    }

    const mergeResult = mergeScene(this.scene, event.data, event.files);
    if (!mergeResult.changed) {
      return;
    }

    const next = mergeResult.snapshot;
    try {
      await this.ctx.storage.put(SCENE_STORAGE_KEY, toPersistedScene(next));
    } catch (error) {
      console.error("Failed to persist scene update", error);
      this.sendError(
        ws,
        "PERSISTENCE_FAILED",
        "Failed to persist scene update"
      );
      return;
    }

    this.scene = next;
    const payload = this.serializeSceneChange();
    for (const session of this.ctx.getWebSockets()) {
      this.sendSafely(session, payload);
    }
  }

  private serializeSceneChange(): string {
    return JSON.stringify({
      type: "elementChange",
      data: this.scene.elements,
      files: this.scene.files,
      revision: this.scene.revision,
    });
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    const errorMessage: ErrorMessage = { type: "error", code, message };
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
      console.warn("Failed to send WebSocket message", error);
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
        console.warn("Failed to close WebSocket", error);
      }
    }
  }

  webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
  ): void | Promise<void> {
    // Complete the close handshake with a sendable code; unclean closes often
    // arrive as reserved codes (1006) that must not be sent back as-is.
    this.closeSafely(ws, wasClean ? code : 1000, reason);
  }

  webSocketError(ws: WebSocket, error: unknown): void | Promise<void> {
    console.error("WebSocket error", error);
    this.closeSafely(ws, 1011, "WebSocket error");
  }

  async getElements(): Promise<{
    data: SceneSnapshot["elements"];
    files: Record<string, SyncFile>;
    revision: number;
  }> {
    return {
      data: this.scene.elements,
      files: this.scene.files,
      revision: this.scene.revision,
    };
  }
}
