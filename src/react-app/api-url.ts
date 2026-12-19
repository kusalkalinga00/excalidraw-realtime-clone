export interface ApiLocationLike {
  protocol: string;
  host: string;
}

export type ApiUrlKind = "http" | "websocket";

const defaultLocation = (): ApiLocationLike =>
  typeof window !== "undefined"
    ? window.location
    : { protocol: "http:", host: "localhost" };

const RAW_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//;
const SUPPORTED_PROTOCOLS = new Set([
  "http:",
  "https:",
  "ws:",
  "wss:",
]);

/**
 * Resolve the API origin (scheme + host, no trailing slash) from an optional
 * `VITE_API` override. Defaults to the current page origin. Bare hosts and
 * protocol-relative values pick https/wss on secure pages and http/ws on
 * local/http pages. Unsupported or unparseable values fall back to the
 * current page origin. Room paths are always built by the caller.
 */
export const resolveApiOrigin = (
  kind: ApiUrlKind,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => {
  const isSecure = locationLike.protocol === "https:";
  const secureScheme = kind === "websocket" ? "wss:" : "https:";
  const insecureScheme = kind === "websocket" ? "ws:" : "http:";
  const fallback = `${isSecure ? secureScheme : insecureScheme}//${
    locationLike.host
  }`;
  const raw = typeof apiUrl === "string" ? apiUrl.trim() : "";

  if (!raw || raw === "undefined" || raw === "null") {
    return fallback;
  }

  let candidate = raw;
  if (!RAW_SCHEME_PATTERN.test(candidate)) {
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
    return fallback;
  }

  if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
    return fallback;
  }

  const parsedIsSecure =
    parsed.protocol === "https:" || parsed.protocol === "wss:";
  const scheme =
    kind === "websocket"
      ? parsedIsSecure
        ? "wss:"
        : "ws:"
      : parsedIsSecure
        ? "https:"
        : "http:";
  return `${scheme}//${parsed.host}`;
};

/**
 * Build an HTTP(S) API URL for the given path. By default this is same-origin
 * (`/api/...`), and `VITE_API` is normalized with the same rules as the
 * WebSocket URL helper so HTTP auth/file requests follow the WS endpoint.
 */
export const buildApiUrl = (
  path: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => {
  const origin = resolveApiOrigin("http", apiUrl, locationLike);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${origin}${normalizedPath}`;
};

/** Build the room WebSocket URL (`/api/ws/:drawingId`). */
export const buildWebSocketUrl = (
  id: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  `${resolveApiOrigin("websocket", apiUrl, locationLike)}/api/ws/${encodeURIComponent(
    id
  )}`;

export const buildHealthUrl = (
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => buildApiUrl("/api/health", apiUrl, locationLike);

export const buildMagicLinkUrl = (
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => buildApiUrl("/api/auth/magic-link", apiUrl, locationLike);

export const buildLogoutUrl = (
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => buildApiUrl("/api/auth/logout", apiUrl, locationLike);

export const buildMeUrl = (
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => buildApiUrl("/api/me", apiUrl, locationLike);

export const buildMeRoomsUrl = (
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string => buildApiUrl("/api/me/rooms", apiUrl, locationLike);

export const buildMeRoomUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(`/api/me/rooms/${encodeURIComponent(roomId)}`, apiUrl, locationLike);

export const buildMeRoomVisitUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/me/rooms/${encodeURIComponent(roomId)}/visit`,
    apiUrl,
    locationLike
  );

export const buildRoomAuthUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(`/api/rooms/${encodeURIComponent(roomId)}/auth`, apiUrl, locationLike);

export const buildRoomMetaUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(`/api/rooms/${encodeURIComponent(roomId)}/meta`, apiUrl, locationLike);

export const buildRoomFileUrl = (
  roomId: string,
  fileId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/files/${encodeURIComponent(fileId)}`,
    apiUrl,
    locationLike
  );

export const buildRoomLinksUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/links`,
    apiUrl,
    locationLike
  );

export const buildRoomLinkKindUrl = (
  roomId: string,
  kind: "view" | "edit",
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/links/${encodeURIComponent(kind)}`,
    apiUrl,
    locationLike
  );

export const buildRoomAccessUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/access`,
    apiUrl,
    locationLike
  );

export const buildRoomSnapshotsUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/snapshots`,
    apiUrl,
    locationLike
  );

export const buildRoomSnapshotUrl = (
  roomId: string,
  snapshotId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/snapshots/${encodeURIComponent(snapshotId)}`,
    apiUrl,
    locationLike
  );

export const buildRoomSnapshotRestoreUrl = (
  roomId: string,
  snapshotId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
    apiUrl,
    locationLike
  );

export const buildRoomCommentsUrl = (
  roomId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/comments`,
    apiUrl,
    locationLike
  );

export const buildRoomCommentThreadUrl = (
  roomId: string,
  threadId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/comments/${encodeURIComponent(threadId)}`,
    apiUrl,
    locationLike
  );

export const buildRoomCommentRepliesUrl = (
  roomId: string,
  threadId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/comments/${encodeURIComponent(threadId)}/replies`,
    apiUrl,
    locationLike
  );

export const buildRoomCommentUrl = (
  roomId: string,
  threadId: string,
  commentId: string,
  apiUrl?: string,
  locationLike: ApiLocationLike = defaultLocation()
): string =>
  buildApiUrl(
    `/api/rooms/${encodeURIComponent(roomId)}/comments/${encodeURIComponent(threadId)}/${encodeURIComponent(commentId)}`,
    apiUrl,
    locationLike
  );
