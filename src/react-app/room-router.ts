import { PROTOCOL_LIMITS } from "../types/event.schema";

/** Server rule: decoded room/drawing ids must be 1–256 characters. */
export const ROOM_ID_MAX_LENGTH = PROTOCOL_LIMITS.maxIdLength;

export const isValidRoomId = (roomId: string): boolean =>
  roomId.length >= 1 && roomId.length <= ROOM_ID_MAX_LENGTH;

/**
 * TanStack Router decodes path segments (including `%3F` -> `?`, `%23` -> `#`)
 * while canonicalizing the initial location, which turns an encoded room id
 * like `/excalidraw/a%3Fb` into `/excalidraw/a?b` (path `a`, query `b`).
 *
 * The router rewrite keeps the internal pathname percent-double-encoded so
 * path params survive matching and history commits unchanged. The public URL
 * (shown in the address bar) stays single-encoded, and `decodeRoomIdParam`
 * reverses the transform when reading the route param.
 */
export interface RouterUrlRewriteInput {
  url: URL;
}

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const EXCALIDRAW_PATH_PREFIX = "/excalidraw/";

/**
 * Rebuild a room id from a path whose encoded slashes were expanded into
 * literal `/` separators (e.g. `a%20b/%C3%A7` -> `a b/ç`). Empty and trailing
 * segments are preserved because every character is a valid room id character.
 */
export const roomIdFromRoomPath = (roomPath: string): string =>
  roomPath.split("/").map(safeDecodeURIComponent).join("/");

/**
 * Static hosts and dev servers normalize `%2F` in a request path to a literal
 * `/` and redirect (e.g. `/excalidraw/a%20b%2Fc` -> `/excalidraw/a%20b/c`),
 * which no longer matches the single-segment `$drawId` route. Collapse such a
 * multi-segment `/excalidraw/...` path back into the canonical single-segment
 * encoding before the router double-encodes it for internal matching.
 */
export const canonicalizeRoomPathname = (pathname: string): string => {
  if (!pathname.startsWith(EXCALIDRAW_PATH_PREFIX)) {
    return pathname;
  }
  const roomPath = pathname.slice(EXCALIDRAW_PATH_PREFIX.length);
  if (!roomPath.includes("/")) {
    return pathname;
  }
  return `${EXCALIDRAW_PATH_PREFIX}${encodeURIComponent(
    roomIdFromRoomPath(roomPath)
  )}`;
};

const encodeInternalPathname = (pathname: string): string =>
  pathname.replace(/%/g, "%25");

const decodeInternalPathname = (pathname: string): string =>
  pathname.replace(/%25/g, "%");

export const rewriteRouterUrlInput = ({
  url,
}: RouterUrlRewriteInput): URL => {
  const next = new URL(url.href);
  next.pathname = encodeInternalPathname(
    canonicalizeRoomPathname(next.pathname)
  );
  return next;
};

export const rewriteRouterUrlOutput = ({
  url,
}: RouterUrlRewriteInput): URL => {
  const next = new URL(url.href);
  next.pathname = decodeInternalPathname(next.pathname);
  return next;
};

export const roomRouterRewrite = {
  input: rewriteRouterUrlInput,
  output: rewriteRouterUrlOutput,
};

/** Decode a route `$drawId` param produced under `roomRouterRewrite`. */
export const decodeRoomIdParam = (param: string): string =>
  safeDecodeURIComponent(safeDecodeURIComponent(param));

/**
 * TanStack Router decodes `?`, `#`, and spaces inside built path params before
 * constructing the URL, so pre-encode the id for `/excalidraw/$drawId` links;
 * the router's room URL rewrite (and `decodeRoomIdParam`) then round-trip it
 * to the original room id.
 */
export const roomRouteParams = (roomId: string): { drawId: string } => ({
  drawId: encodeURIComponent(roomId),
});
