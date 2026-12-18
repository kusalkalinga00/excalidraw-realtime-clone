import { useCallback, useEffect, useRef, useState } from "react";
import {
  ServerMessageSchema,
  type BufferEventType,
  type ServerMessage,
} from "../../types/event.schema";
import { buildWebSocketUrl, type ApiLocationLike } from "../api-url";
import type { ConnectionStatus } from "../client-feedback";
import {
  bufferOutgoingEvent,
  collectFlushableBufferedEvents,
  type BufferedEvents,
} from "./socket-buffer";

export type WebSocketLocationLike = ApiLocationLike;
export { buildWebSocketUrl };

const MIN_RECONNECT_DELAY_MS = 250;
const BASE_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 30000;
const DEFAULT_BUFFER_TIME_MS = 10;
const AUTH_ATTEMPT_TIMEOUT_MS = 10000;

const AUTH_RESPONSE_ERROR_CODES = new Set([
  "INVALID_TOKEN",
  "INVALID_PASSPHRASE",
  "RATE_LIMITED",
]);

const sendTextSafely = (ws: WebSocket, payload: string): boolean => {
  try {
    if (ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    ws.send(payload);
    return true;
  } catch (error) {
    console.warn("Failed to send WebSocket message", error);
    return false;
  }
};

export interface AuthAttemptSuccess {
  ok: true;
  protected: boolean;
  role: "editor" | "viewer";
}

export interface AuthAttemptFailure {
  ok: false;
  code: string;
  message?: string;
  retryAfterMs?: number;
  network?: boolean;
}

export type AuthAttemptResult = AuthAttemptSuccess | AuthAttemptFailure;

export interface BufferedWebSocketOptions {
  /** Called after each successful connection and after the "setup" frame. */
  onOpen?: () => void;
  bufferTime?: number;
  /**
   * Read on every (re)open. When present, `{ type: "auth", token }` is sent
   * before `"setup"` so the snapshot reflects the authenticated role.
   */
  getAuthToken?: () => string | null;
}

export interface BufferedWebSocketResult {
  sendEvent: (event: BufferEventType) => void;
  connectionStatus: ConnectionStatus;
  /** Request a fresh canonical snapshot immediately (`"setup"`). */
  requestSetup: () => boolean;
  /** Send a passphrase over the socket and resolve on its auth reply/error. */
  authenticate: (token: string) => Promise<AuthAttemptResult>;
}

interface AuthWaiter {
  resolve: (result: AuthAttemptResult) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const settleAuthWaiters = (
  waitersRef: { current: AuthWaiter[] },
  result: AuthAttemptResult
): void => {
  const waiters = waitersRef.current;
  if (waiters.length === 0) {
    return;
  }
  waitersRef.current = [];
  for (const waiter of waiters) {
    if (waiter.timer !== null) {
      clearTimeout(waiter.timer);
    }
    waiter.resolve(result);
  }
};

/**
 * Room WebSocket client with:
 * - reconnect tied only to the room id (stable effect `[id]`)
 * - bounded exponential backoff with jitter (paused while browser is offline)
 * - `"auth"` (when a token is available) then `"setup"` handshake on every open
 * - pointer frame throttling (~30/s, trailing final position) and buffered
 *   scene sends (element/files/fileRefs merged by id)
 * - explicit `authenticate` / `requestSetup` controls for access flows
 * - tolerant message parsing (malformed/invalid server frames are ignored)
 * - connection status for unobtrusive UI feedback
 */
const useBufferedWebSocket = (
  id: string,
  handleMessage: (event: ServerMessage) => void,
  options: BufferedWebSocketOptions = {}
): BufferedWebSocketResult => {
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>("connecting");
  const bufferedEventsRef = useRef<BufferedEvents>({});
  const lastPointerSentAtRef = useRef<Map<string, number>>(new Map());
  const socketRef = useRef<WebSocket | null>(null);
  const authWaitersRef = useRef<AuthWaiter[]>([]);
  const handleMessageRef = useRef(handleMessage);
  const onOpenRef = useRef(options.onOpen);
  const getAuthTokenRef = useRef(options.getAuthToken);
  const bufferTimeRef = useRef(options.bufferTime ?? DEFAULT_BUFFER_TIME_MS);

  handleMessageRef.current = handleMessage;
  onOpenRef.current = options.onOpen;
  getAuthTokenRef.current = options.getAuthToken;
  bufferTimeRef.current = options.bufferTime ?? DEFAULT_BUFFER_TIME_MS;

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    // True while an automatic (stored-token) auth request sent on open is
    // awaiting its reply, so its errors go to handleMessage instead of an
    // overlapping manual auth waiter.
    let autoAuthInFlight = false;

    const lastPointerSentAt = lastPointerSentAtRef.current;
    bufferedEventsRef.current = {};
    lastPointerSentAt.clear();
    settleAuthWaiters(authWaitersRef, {
      ok: false,
      code: "DISCONNECTED",
      message: "Connection reset",
      network: true,
    });
    setConnectionStatus("connecting");

    const setStatus = (next: ConnectionStatus) => {
      if (!disposed) {
        setConnectionStatus(next);
      }
    };

    const isBrowserOffline = () =>
      typeof navigator !== "undefined" && navigator.onLine === false;

    const dropEphemeralBufferedEvents = () => {
      const buffered = bufferedEventsRef.current;
      for (const key of Object.keys(buffered)) {
        if (key.startsWith("pointer:") || key.startsWith("viewport:")) {
          delete buffered[key];
        }
      }
      lastPointerSentAt.clear();
    };

    const failPendingAuth = () => {
      settleAuthWaiters(authWaitersRef, {
        ok: false,
        code: "DISCONNECTED",
        message: "Connection lost",
        network: true,
      });
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) {
        return;
      }
      if (isBrowserOffline()) {
        // Wait for the browser "online" event instead of retrying while offline.
        setStatus("reconnecting");
        return;
      }
      const exponential = Math.min(
        MAX_RECONNECT_DELAY_MS,
        BASE_RECONNECT_DELAY_MS * 2 ** Math.min(attempt, 6)
      );
      const jitter = 0.5 + Math.random() * 0.5;
      const delay = Math.max(
        MIN_RECONNECT_DELAY_MS,
        Math.round(exponential * jitter)
      );
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        const stale = socket;
        socket = null;
        if (stale) {
          if (socketRef.current === stale) {
            socketRef.current = null;
          }
          stale.onopen = null;
          stale.onmessage = null;
          stale.onerror = null;
          stale.onclose = null;
          try {
            stale.close();
          } catch {
            // ignore
          }
        }
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) {
        return;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(
          buildWebSocketUrl(id, import.meta.env.VITE_API, window.location)
        );
      } catch (error) {
        console.warn("Failed to open WebSocket", error);
        setStatus("reconnecting");
        scheduleReconnect();
        return;
      }

      socket = ws;
      socketRef.current = ws;

      ws.onopen = () => {
        if (disposed || socket !== ws) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        attempt = 0;
        autoAuthInFlight = false;
        const token = getAuthTokenRef.current?.();
        if (typeof token === "string" && token.length > 0) {
          autoAuthInFlight = sendTextSafely(
            ws,
            JSON.stringify({ type: "auth", token })
          );
        }
        sendTextSafely(ws, "setup");
        setStatus("connected");
        onOpenRef.current?.();
      };

      ws.onmessage = (event) => {
        if (disposed || socket !== ws) {
          return;
        }
        if (typeof event.data !== "string") {
          return;
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(event.data);
        } catch {
          return;
        }
        const parsed = ServerMessageSchema.safeParse(parsedJson);
        if (!parsed.success) {
          console.warn("Ignoring invalid server message");
          return;
        }
        const message = parsed.data;
        if (message.type === "auth") {
          // A successful WS auth reply is always editor; viewer broadcasts are
          // from HTTP PUT/DELETE role changes and don't settle an in-flight
          // auth request. If the automatic stored-token auth is still waiting
          // for its reply, this editor auth frame is that reply.
          if (message.role === "editor") {
            if (autoAuthInFlight) {
              autoAuthInFlight = false;
            } else {
              settleAuthWaiters(authWaitersRef, {
                ok: true,
                protected: message.protected,
                role: message.role,
              });
            }
          }
          handleMessageRef.current(message);
          return;
        }
        if (
          message.type === "error" &&
          AUTH_RESPONSE_ERROR_CODES.has(message.code)
        ) {
          if (autoAuthInFlight) {
            autoAuthInFlight = false;
            handleMessageRef.current(message);
            return;
          }
          if (authWaitersRef.current.length > 0) {
            // Consume auth-attempt errors so the caller can show them inline in
            // the access dialog instead of a generic server-rejection notice.
            settleAuthWaiters(authWaitersRef, {
              ok: false,
              code: message.code,
              message: message.message,
              retryAfterMs: message.retryAfterMs,
            });
            return;
          }
        }
        handleMessageRef.current(message);
      };

      ws.onerror = () => {
        if (disposed || socket !== ws) {
          return;
        }
        autoAuthInFlight = false;
        setStatus("reconnecting");
        failPendingAuth();
        try {
          ws.close();
        } catch {
          // handled by the reconnect below / onclose
        }
        // Retry even if the runtime never emits a close event after an error.
        scheduleReconnect();
      };

      ws.onclose = () => {
        if (socket !== ws) {
          return;
        }
        socket = null;
        autoAuthInFlight = false;
        if (socketRef.current === ws) {
          socketRef.current = null;
        }
        dropEphemeralBufferedEvents();
        failPendingAuth();
        if (!disposed) {
          setStatus("reconnecting");
          scheduleReconnect();
        }
      };
    };

    const handleOffline = () => {
      if (disposed) {
        return;
      }
      setStatus("reconnecting");
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const handleOnline = () => {
      if (disposed) {
        return;
      }
      const current = socket;
      if (current && current.readyState === WebSocket.OPEN) {
        setStatus("connected");
        return;
      }
      if (current && current.readyState === WebSocket.CONNECTING) {
        return;
      }
      if (reconnectTimer !== null) {
        return;
      }
      attempt = 0;
      setStatus("reconnecting");
      scheduleReconnect();
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    connect();

    const flushTimer = setInterval(() => {
      const ws = socket;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const buffered = bufferedEventsRef.current;
      if (Object.keys(buffered).length === 0) {
        return;
      }
      const now = Date.now();
      const { ready, remaining } = collectFlushableBufferedEvents(
        buffered,
        now,
        lastPointerSentAt
      );
      bufferedEventsRef.current = remaining;
      for (const { key, event } of ready) {
        const sent = sendTextSafely(ws, JSON.stringify(event));
        if (
          sent &&
          (key.startsWith("pointer:") || key.startsWith("viewport:"))
        ) {
          lastPointerSentAt.set(key, now);
        }
      }
    }, bufferTimeRef.current);

    return () => {
      disposed = true;
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      clearInterval(flushTimer);
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      bufferedEventsRef.current = {};
      lastPointerSentAt.clear();
      failPendingAuth();
      const ws = socket;
      socket = null;
      if (socketRef.current === ws) {
        socketRef.current = null;
      }
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close(1000, "Component unmounted");
        } catch {
          // ignore
        }
      }
    };
  }, [id]);

  const sendEvent = useCallback((event: BufferEventType) => {
    if (event.type === "pointer" || event.type === "viewport") {
      const ws = socketRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        // Ephemeral cursor/viewport frames are dropped while disconnected.
        return;
      }
    }
    bufferOutgoingEvent(bufferedEventsRef.current, event);
  }, []);

  const requestSetup = useCallback((): boolean => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    return sendTextSafely(ws, "setup");
  }, []);

  const authenticate = useCallback((token: string): Promise<AuthAttemptResult> => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({
        ok: false,
        code: "DISCONNECTED",
        message: "Not connected",
        network: true,
      });
    }
    settleAuthWaiters(authWaitersRef, {
      ok: false,
      code: "CANCELLED",
      message: "Superseded by a newer attempt",
    });
    return new Promise<AuthAttemptResult>((resolve) => {
      const waiter: AuthWaiter = { resolve, timer: null };
      waiter.timer = setTimeout(() => {
        authWaitersRef.current = authWaitersRef.current.filter(
          (candidate) => candidate !== waiter
        );
        resolve({
          ok: false,
          code: "TIMEOUT",
          message: "Timed out waiting for the room",
          network: true,
        });
      }, AUTH_ATTEMPT_TIMEOUT_MS);
      authWaitersRef.current.push(waiter);
      const sent = sendTextSafely(ws, JSON.stringify({ type: "auth", token }));
      if (!sent) {
        authWaitersRef.current = authWaitersRef.current.filter(
          (candidate) => candidate !== waiter
        );
        if (waiter.timer !== null) {
          clearTimeout(waiter.timer);
        }
        resolve({
          ok: false,
          code: "DISCONNECTED",
          message: "Not connected",
          network: true,
        });
      }
    });
  }, []);

  return {
    sendEvent,
    connectionStatus,
    requestSetup,
    authenticate,
  };
};

export default useBufferedWebSocket;
