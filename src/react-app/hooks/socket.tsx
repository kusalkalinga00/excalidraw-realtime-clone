import { useCallback, useEffect, useRef, useState } from "react";
import {
  ServerMessageSchema,
  type BufferEventType,
  type ServerMessage,
} from "../../types/event.schema";
import type { ConnectionStatus } from "../client-feedback";

const MIN_RECONNECT_DELAY_MS = 250;
const BASE_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 30000;
const DEFAULT_BUFFER_TIME_MS = 10;

export interface WebSocketLocationLike {
  protocol: string;
  host: string;
}

/**
 * Build the room WebSocket URL.
 *
 * By default this uses the current page origin (`ws:` for http, `wss:` for
 * https), which works in production and local dev without any .env file.
 * `VITE_API`, when set, may be a bare host, a protocol-relative URL, or a full
 * http(s)/ws(s) URL; it is normalized so a scheme is never duplicated.
 * Room ids are URL-encoded.
 */
export const buildWebSocketUrl = (
  id: string,
  apiUrl?: string,
  locationLike: WebSocketLocationLike = window.location
): string => {
  const path = `/api/ws/${encodeURIComponent(id)}`;
  const raw = typeof apiUrl === "string" ? apiUrl.trim() : "";
  const isSecure = locationLike.protocol === "https:";

  if (!raw || raw === "undefined" || raw === "null") {
    return `${isSecure ? "wss:" : "ws:"}//${locationLike.host}${path}`;
  }

  let candidate = raw;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)) {
    if (candidate.startsWith("//")) {
      candidate = `${isSecure ? "https:" : "http:"}${candidate}`;
    } else {
      candidate = `${isSecure ? "https:" : "http:"}//${candidate}`;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return `${isSecure ? "wss:" : "ws:"}//${locationLike.host}${path}`;
  }

  if (
    parsed.protocol !== "http:" &&
    parsed.protocol !== "https:" &&
    parsed.protocol !== "ws:" &&
    parsed.protocol !== "wss:"
  ) {
    return `${isSecure ? "wss:" : "ws:"}//${locationLike.host}${path}`;
  }

  const wsProtocol =
    parsed.protocol === "https:" || parsed.protocol === "wss:" ? "wss:" : "ws:";
  return `${wsProtocol}//${parsed.host}${path}`;
};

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

export interface BufferedWebSocketOptions {
  /** Called after each successful connection and after the "setup" frame. */
  onOpen?: () => void;
  bufferTime?: number;
}

export interface BufferedWebSocketResult {
  sendEvent: (event: BufferEventType) => void;
  connectionStatus: ConnectionStatus;
}

/**
 * Room WebSocket client with:
 * - reconnect tied only to the room id (stable effect `[id]`)
 * - bounded exponential backoff with jitter (paused while browser is offline)
 * - "setup" handshake on every open
 * - buffered pointer/scene sends (scene updates merge per element id)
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
  const bufferedEventsRef = useRef<Record<string, BufferEventType>>({});
  const socketRef = useRef<WebSocket | null>(null);
  const handleMessageRef = useRef(handleMessage);
  const onOpenRef = useRef(options.onOpen);
  const bufferTimeRef = useRef(options.bufferTime ?? DEFAULT_BUFFER_TIME_MS);

  handleMessageRef.current = handleMessage;
  onOpenRef.current = options.onOpen;
  bufferTimeRef.current = options.bufferTime ?? DEFAULT_BUFFER_TIME_MS;

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    bufferedEventsRef.current = {};
    setConnectionStatus("connecting");

    const setStatus = (next: ConnectionStatus) => {
      if (!disposed) {
        setConnectionStatus(next);
      }
    };

    const isBrowserOffline = () =>
      typeof navigator !== "undefined" && navigator.onLine === false;

    const dropBufferedPointers = () => {
      const buffered = bufferedEventsRef.current;
      for (const key of Object.keys(buffered)) {
        if (key.startsWith("pointer:")) {
          delete buffered[key];
        }
      }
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
        handleMessageRef.current(parsed.data);
      };

      ws.onerror = () => {
        if (disposed || socket !== ws) {
          return;
        }
        setStatus("reconnecting");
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
        if (socketRef.current === ws) {
          socketRef.current = null;
        }
        dropBufferedPointers();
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
      const keys = Object.keys(buffered);
      if (keys.length === 0) {
        return;
      }
      bufferedEventsRef.current = {};
      for (const key of keys) {
        sendTextSafely(ws, JSON.stringify(buffered[key]));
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
    const buffered = bufferedEventsRef.current;

    if (event.type === "pointer") {
      const ws = socketRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        // Ephemeral cursor positions are dropped while disconnected.
        return;
      }
      buffered[`pointer:${event.data.userId}`] = event;
      return;
    }

    const existing = buffered["elementChange"];
    if (existing && existing.type === "elementChange") {
      const byId = new Map<
        string,
        (typeof existing.data)[number]
      >();
      for (const element of existing.data) {
        byId.set(element.id, element);
      }
      for (const element of event.data) {
        byId.set(element.id, element);
      }
      const files = {
        ...(existing.files ?? {}),
        ...(event.files ?? {}),
      };
      const hasFiles = Object.keys(files).length > 0;
      buffered["elementChange"] = {
        type: "elementChange",
        data: Array.from(byId.values()),
        ...(hasFiles ? { files } : {}),
      };
      return;
    }

    const hasFiles = event.files && Object.keys(event.files).length > 0;
    if (event.data.length > 0 || hasFiles) {
      buffered["elementChange"] = event;
    }
  }, []);

  return { sendEvent, connectionStatus };
};

export default useBufferedWebSocket;
