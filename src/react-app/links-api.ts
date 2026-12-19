import type { ApiFailure } from "./access-api";
import {
  buildRoomAccessUrl,
  buildRoomLinkKindUrl,
  buildRoomLinksUrl,
  type ApiLocationLike,
} from "./api-url";
import { parseRetryAfterMs } from "./file-transfer";
import { isLinkTokenFormat } from "./link-tokens";
import {
  RoomLinksStateSchema,
  type RoomLinksState,
  type ShareLinkKind,
  type ViewAccess,
} from "../types/event.schema";

export interface RoomLinksRequestOptions {
  apiUrl?: string;
  location?: ApiLocationLike;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export type RoomLinksResponse =
  | { ok: true; state: RoomLinksState }
  | ApiFailure;

export type CreateRoomLinkResponse =
  | { ok: true; kind: ShareLinkKind; token: string; state: RoomLinksState }
  | ApiFailure;

const getLocation = (options: RoomLinksRequestOptions): ApiLocationLike =>
  options.location ??
  (typeof window !== "undefined"
    ? window.location
    : { protocol: "http:", host: "localhost" });

const getFetch = (options: RoomLinksRequestOptions): typeof fetch =>
  options.fetchImpl ?? fetch;

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

const requestSafely = async (
  fetchImpl: typeof fetch,
  input: string,
  init: RequestInit
): Promise<
  { ok: true; response: Response } | { ok: false; failure: ApiFailure }
> => {
  try {
    const response = await fetchImpl(input, init);
    return { ok: true, response };
  } catch (error) {
    if (isAbortError(error)) {
      return {
        ok: false,
        failure: {
          ok: false,
          code: "ABORTED",
          message: "Request was cancelled",
          network: true,
          aborted: true,
        },
      };
    }
    return {
      ok: false,
      failure: {
        ok: false,
        code: "NETWORK_ERROR",
        message: "Couldn't reach the room",
        network: true,
      },
    };
  }
};

const parseErrorResponse = async (
  response: Response
): Promise<ApiFailure> => {
  let body: unknown = null;
  try {
    const text = await response.text();
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
  } catch {
    body = null;
  }
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as { code?: unknown; message?: unknown; retryAfterMs?: unknown })
      : null;
  const code =
    typeof record?.code === "string" && record.code.length > 0
      ? record.code
      : `HTTP_${response.status}`;
  const message =
    typeof record?.message === "string" && record.message.length > 0
      ? record.message
      : response.statusText || "Request failed";
  const headerRetryAfter = parseRetryAfterMs(
    response.headers.get("Retry-After")
  );
  const bodyRetryAfter =
    typeof record?.retryAfterMs === "number" &&
    Number.isFinite(record.retryAfterMs) &&
    record.retryAfterMs >= 0
      ? record.retryAfterMs
      : undefined;
  return {
    ok: false,
    status: response.status,
    code,
    message,
    ...(headerRetryAfter !== undefined
      ? { retryAfterMs: headerRetryAfter }
      : bodyRetryAfter !== undefined
        ? { retryAfterMs: bodyRetryAfter }
        : {}),
  };
};

const parseJsonObject = async (
  response: Response
): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const parseState = (value: unknown): RoomLinksState | null => {
  const parsed = RoomLinksStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const invalidResponse = (
  response: Response,
  message: string
): ApiFailure => ({
  ok: false,
  status: response.status,
  code: "INVALID_RESPONSE",
  message,
});

const requestState = async (
  url: string,
  init: RequestInit,
  options: RoomLinksRequestOptions,
  invalidMessage: string
): Promise<RoomLinksResponse> => {
  const result = await requestSafely(getFetch(options), url, init);
  if (!result.ok) {
    return result.failure;
  }
  if (!result.response.ok) {
    return parseErrorResponse(result.response);
  }
  const body = await parseJsonObject(result.response);
  const state = parseState(body);
  if (!state) {
    return invalidResponse(result.response, invalidMessage);
  }
  return { ok: true, state };
};

const authHeaders = (
  authToken: string | null | undefined,
  extra: Record<string, string> = {}
): Record<string, string> => ({
  ...extra,
  ...(typeof authToken === "string" && authToken.length > 0
    ? { Authorization: `Bearer ${authToken}` }
    : {}),
});

/** `GET /api/rooms/:roomId/links` (open endpoint). */
export const fetchRoomLinks = async (
  roomId: string,
  options: RoomLinksRequestOptions = {}
): Promise<RoomLinksResponse> =>
  requestState(
    buildRoomLinksUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "GET",
      ...(options.signal ? { signal: options.signal } : {}),
    },
    options,
    "Invalid room links response"
  );

/** `POST /api/rooms/:roomId/links/:kind` (create or rotate; token returned once). */
export const createRoomLink = async (
  roomId: string,
  kind: ShareLinkKind,
  authToken?: string | null,
  options: RoomLinksRequestOptions = {}
): Promise<CreateRoomLinkResponse> => {
  const result = await requestSafely(
    getFetch(options),
    buildRoomLinkKindUrl(roomId, kind, options.apiUrl, getLocation(options)),
    {
      method: "POST",
      headers: authHeaders(authToken),
      ...(options.signal ? { signal: options.signal } : {}),
    }
  );
  if (!result.ok) {
    return result.failure;
  }
  if (!result.response.ok) {
    return parseErrorResponse(result.response);
  }
  const body = await parseJsonObject(result.response);
  const token = body?.token;
  const state = parseState(body?.state);
  if (
    !body ||
    body.kind !== kind ||
    !isLinkTokenFormat(token) ||
    !state
  ) {
    return invalidResponse(
      result.response,
      "Invalid create link response"
    );
  }
  return { ok: true, kind, token, state };
};

/** `DELETE /api/rooms/:roomId/links/:kind` (revoke; idempotent). */
export const deleteRoomLink = async (
  roomId: string,
  kind: ShareLinkKind,
  authToken?: string | null,
  options: RoomLinksRequestOptions = {}
): Promise<RoomLinksResponse> =>
  requestState(
    buildRoomLinkKindUrl(roomId, kind, options.apiUrl, getLocation(options)),
    {
      method: "DELETE",
      headers: authHeaders(authToken),
      ...(options.signal ? { signal: options.signal } : {}),
    },
    options,
    "Invalid delete link response"
  );

/** `PUT /api/rooms/:roomId/access` (`{ viewAccess }`). */
export const updateRoomAccess = async (
  roomId: string,
  viewAccess: ViewAccess,
  authToken?: string | null,
  options: RoomLinksRequestOptions = {}
): Promise<RoomLinksResponse> =>
  requestState(
    buildRoomAccessUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "PUT",
      headers: authHeaders(authToken, { "Content-Type": "application/json" }),
      body: JSON.stringify({ viewAccess }),
      ...(options.signal ? { signal: options.signal } : {}),
    },
    options,
    "Invalid room access response"
  );
