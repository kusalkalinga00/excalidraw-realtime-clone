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

const encodeInternalPathname = (pathname: string): string =>
  pathname.replace(/%/g, "%25");

const decodeInternalPathname = (pathname: string): string =>
  pathname.replace(/%25/g, "%");

export const rewriteRouterUrlInput = ({
  url,
}: RouterUrlRewriteInput): URL => {
  const next = new URL(url.href);
  next.pathname = encodeInternalPathname(next.pathname);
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

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Decode a route `$drawId` param produced under `roomRouterRewrite`. */
export const decodeRoomIdParam = (param: string): string =>
  safeDecodeURIComponent(safeDecodeURIComponent(param));
