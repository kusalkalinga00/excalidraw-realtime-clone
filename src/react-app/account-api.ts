import { z } from "zod";
import {
  ACCOUNT_ERROR_CODE_SCHEMA,
  AccountUserSchema,
  DashboardRoomResponseSchema,
  DashboardRoomSchema,
  DashboardRoomsResponseSchema,
  HealthResponseSchema,
  MagicLinkResponseSchema,
  MeResponseSchema,
  type AccountErrorCode,
  type AccountUser,
  type CreateDashboardRoomBody,
  type DashboardRoom,
  type HealthResponse,
  type MagicLinkResponse,
  type UpdateMeBody,
} from "../types/account.schema";
import {
  buildHealthUrl,
  buildLogoutUrl,
  buildMagicLinkUrl,
  buildMeRoomUrl,
  buildMeRoomsUrl,
  buildMeRoomVisitUrl,
  buildMeUrl,
  type ApiLocationLike,
} from "./api-url";
import { parseRetryAfterMs } from "./file-transfer";

// Re-export the canonical contract for existing client imports.
export {
  AccountUserSchema,
  DashboardRoomSchema,
  HealthResponseSchema,
  MagicLinkResponseSchema,
};
export type { AccountUser, DashboardRoom, HealthResponse, MagicLinkResponse };

export type AccountApiErrorCode =
  | AccountErrorCode
  | "NETWORK_ERROR"
  | "ABORTED"
  | "INVALID_RESPONSE"
  | `HTTP_${number}`;

export class AccountApiError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly network?: boolean;
  readonly aborted?: boolean;

  constructor(
    message: string,
    options: {
      code: string;
      status?: number;
      retryAfterMs?: number;
      network?: boolean;
      aborted?: boolean;
    }
  ) {
    super(message);
    this.name = "AccountApiError";
    this.code = options.code;
    if (options.status !== undefined) {
      this.status = options.status;
    }
    if (options.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
    if (options.network !== undefined) {
      this.network = options.network;
    }
    if (options.aborted !== undefined) {
      this.aborted = options.aborted;
    }
  }
}

export interface AccountRequestOptions {
  apiUrl?: string;
  location?: ApiLocationLike;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

const getLocation = (options: AccountRequestOptions): ApiLocationLike =>
  options.location ??
  (typeof window !== "undefined"
    ? window.location
    : { protocol: "http:", host: "localhost" });

const getFetch = (options: AccountRequestOptions): typeof fetch =>
  options.fetchImpl ?? fetch;

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

const parseErrorResponse = async (
  response: Response
): Promise<AccountApiError> => {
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
      ? (body as {
          code?: unknown;
          message?: unknown;
          retryAfterMs?: unknown;
          retryAfterSeconds?: unknown;
        })
      : null;
  const fallbackCode =
    response.status === 429
      ? "RATE_LIMITED"
      : response.status === 401
        ? "UNAUTHENTICATED"
        : `HTTP_${response.status}`;
  const parsedCode = ACCOUNT_ERROR_CODE_SCHEMA.safeParse(record?.code);
  const code: string = parsedCode.success ? parsedCode.data : fallbackCode;
  const message =
    typeof record?.message === "string" && record.message.length > 0
      ? record.message
      : response.statusText || "Request failed";
  const headerRetryAfter = parseRetryAfterMs(
    response.headers.get("Retry-After")
  );
  const bodyRetryAfterMs =
    typeof record?.retryAfterMs === "number" &&
    Number.isFinite(record.retryAfterMs) &&
    record.retryAfterMs >= 0
      ? record.retryAfterMs
      : undefined;
  const bodyRetryAfterSeconds =
    typeof record?.retryAfterSeconds === "number" &&
    Number.isFinite(record.retryAfterSeconds) &&
    record.retryAfterSeconds >= 0
      ? Math.ceil(record.retryAfterSeconds * 1000)
      : undefined;
  const retryAfterMs =
    headerRetryAfter ?? bodyRetryAfterMs ?? bodyRetryAfterSeconds;
  return new AccountApiError(message, {
    code,
    status: response.status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });
};

const sendRequest = async (
  url: string,
  init: RequestInit,
  options: AccountRequestOptions
): Promise<Response> => {
  try {
    return await getFetch(options)(url, {
      ...init,
      credentials: "same-origin",
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new AccountApiError("Request was cancelled", {
        code: "ABORTED",
        network: true,
        aborted: true,
      });
    }
    throw new AccountApiError("Couldn't reach the server", {
      code: "NETWORK_ERROR",
      network: true,
    });
  }
};

const requestJson = async <T>(
  url: string,
  init: RequestInit,
  options: AccountRequestOptions,
  schema: z.ZodType<T>,
  invalidMessage: string
): Promise<T> => {
  const response = await sendRequest(url, init, options);
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AccountApiError(invalidMessage, {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AccountApiError(invalidMessage, {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  return parsed.data;
};

const requestVoid = async (
  url: string,
  init: RequestInit,
  options: AccountRequestOptions
): Promise<void> => {
  const response = await sendRequest(url, init, options);
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
};

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** `GET /api/health` — includes the `accounts` feature flag. */
export const fetchHealth = async (
  options: AccountRequestOptions = {}
): Promise<HealthResponse> =>
  requestJson(
    buildHealthUrl(options.apiUrl, getLocation(options)),
    { method: "GET" },
    options,
    HealthResponseSchema,
    "Invalid health response"
  );

/** `POST /api/auth/magic-link` — always 202 for valid emails. */
export const requestMagicLink = async (
  email: string,
  next?: string | null,
  options: AccountRequestOptions = {}
): Promise<MagicLinkResponse> =>
  requestJson(
    buildMagicLinkUrl(options.apiUrl, getLocation(options)),
    jsonInit("POST", {
      email,
      ...(typeof next === "string" && next.length > 0 ? { next } : {}),
    }),
    options,
    MagicLinkResponseSchema,
    "Invalid sign-in response"
  );

/** `POST /api/auth/logout` — clears the session cookie (204). */
export const logout = async (
  options: AccountRequestOptions = {}
): Promise<void> =>
  requestVoid(
    buildLogoutUrl(options.apiUrl, getLocation(options)),
    { method: "POST" },
    options
  );

/** `GET /api/me` — throws `UNAUTHENTICATED` (401) when signed out. */
export const fetchMe = async (
  options: AccountRequestOptions = {}
): Promise<AccountUser> => {
  const body = await requestJson(
    buildMeUrl(options.apiUrl, getLocation(options)),
    { method: "GET" },
    options,
    MeResponseSchema,
    "Invalid account response"
  );
  return body.user;
};

/** `PATCH /api/me` — update or clear the account display name. */
export const updateMe = async (
  input: UpdateMeBody,
  options: AccountRequestOptions = {}
): Promise<AccountUser> => {
  const body = await requestJson(
    buildMeUrl(options.apiUrl, getLocation(options)),
    jsonInit("PATCH", { displayName: input.displayName }),
    options,
    MeResponseSchema,
    "Invalid account response"
  );
  return body.user;
};

/** `GET /api/me/rooms` — dashboard rooms (pinned first). */
export const fetchDashboardRooms = async (
  options: AccountRequestOptions = {}
): Promise<DashboardRoom[]> => {
  const body = await requestJson(
    buildMeRoomsUrl(options.apiUrl, getLocation(options)),
    { method: "GET" },
    options,
    DashboardRoomsResponseSchema,
    "Invalid dashboard response"
  );
  return body.rooms;
};

/**
 * `POST /api/me/rooms` — create a room (server generates the id when omitted)
 * or claim an existing room id while signed in.
 */
export const createDashboardRoom = async (
  input: CreateDashboardRoomBody = {},
  options: AccountRequestOptions = {}
): Promise<DashboardRoom> => {
  const payload: CreateDashboardRoomBody = {};
  if (typeof input.roomId === "string" && input.roomId.length > 0) {
    payload.roomId = input.roomId;
  }
  if (input.name !== undefined) {
    payload.name = input.name;
  }
  const body = await requestJson(
    buildMeRoomsUrl(options.apiUrl, getLocation(options)),
    jsonInit("POST", payload),
    options,
    DashboardRoomResponseSchema,
    "Invalid create room response"
  );
  return body.room;
};

/** `PUT /api/me/rooms/:roomId/visit` — upsert membership + lastOpenedAt (204). */
export const visitRoom = async (
  roomId: string,
  options: AccountRequestOptions = {}
): Promise<void> =>
  requestVoid(
    buildMeRoomVisitUrl(roomId, options.apiUrl, getLocation(options)),
    { method: "PUT" },
    options
  );

/** `PATCH /api/me/rooms/:roomId` — pin or unpin a dashboard room. */
export const pinDashboardRoom = async (
  roomId: string,
  pinned: boolean,
  options: AccountRequestOptions = {}
): Promise<DashboardRoom> => {
  const body = await requestJson(
    buildMeRoomUrl(roomId, options.apiUrl, getLocation(options)),
    jsonInit("PATCH", { pinned }),
    options,
    DashboardRoomResponseSchema,
    "Invalid pin room response"
  );
  return body.room;
};

/**
 * `DELETE /api/me/rooms/:roomId` — remove from the caller's dashboard. Owners
 * can pass `release: true` (`?release=1`) to also clear ownership.
 */
export const deleteDashboardRoom = async (
  roomId: string,
  input: { release?: boolean } = {},
  options: AccountRequestOptions = {}
): Promise<void> => {
  const base = buildMeRoomUrl(roomId, options.apiUrl, getLocation(options));
  const url = input.release ? `${base}?release=1` : base;
  await requestVoid(url, { method: "DELETE" }, options);
};
