import {
  MAX_ROOM_NAME_LENGTH,
  RoomMetaSchema,
  type RoomMeta,
} from "../types/event.schema";
import { buildRoomMetaUrl } from "./api-url";
import { parseRetryAfterMs } from "./file-transfer";

export class RoomMetaApiError extends Error {
  readonly status?: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    options: { code: string; status?: number; retryAfterSeconds?: number }
  ) {
    super(message);
    this.name = "RoomMetaApiError";
    this.code = options.code;
    this.status = options.status;
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }
}

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

const getViteApiUrl = (): string | undefined => {
  try {
    return import.meta.env.VITE_API;
  } catch {
    return undefined;
  }
};

const parseErrorResponse = async (
  response: Response
): Promise<RoomMetaApiError> => {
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
          retryAfterSeconds?: unknown;
        })
      : null;
  const code =
    typeof record?.code === "string" && record.code.length > 0
      ? record.code
      : `HTTP_${response.status}`;
  const message =
    typeof record?.message === "string" && record.message.length > 0
      ? record.message
      : response.statusText || "Request failed";

  const headerRetryAfterMs = parseRetryAfterMs(
    response.headers.get("Retry-After")
  );
  const headerRetryAfterSeconds =
    headerRetryAfterMs !== undefined
      ? Math.max(1, Math.ceil(headerRetryAfterMs / 1000))
      : undefined;
  const bodyRetryAfterSeconds =
    typeof record?.retryAfterSeconds === "number" &&
    Number.isFinite(record.retryAfterSeconds) &&
    record.retryAfterSeconds >= 0
      ? record.retryAfterSeconds
      : undefined;
  const retryAfterSeconds =
    headerRetryAfterSeconds ?? bodyRetryAfterSeconds;

  return new RoomMetaApiError(message, {
    code,
    status: response.status,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  });
};

const parseRoomMetaResponse = async (
  response: Response
): Promise<RoomMeta> => {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new RoomMetaApiError("Invalid room meta response", {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  const parsed = RoomMetaSchema.safeParse(body);
  if (!parsed.success) {
    throw new RoomMetaApiError("Invalid room meta response", {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  return { name: parsed.data.name, updatedAt: parsed.data.updatedAt };
};

const requestRoomMeta = async (
  roomId: string,
  init: RequestInit,
  signal?: AbortSignal
): Promise<RoomMeta> => {
  const url = buildRoomMetaUrl(roomId, getViteApiUrl());
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new RoomMetaApiError("Request was cancelled", {
        code: "ABORTED",
      });
    }
    throw new RoomMetaApiError("Couldn't reach the room", {
      code: "NETWORK_ERROR",
    });
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return parseRoomMetaResponse(response);
};

/** `GET /api/rooms/:roomId/meta` (Bearer credential required in link-only rooms). */
export const fetchRoomMeta = async (
  roomId: string,
  signal?: AbortSignal,
  authToken?: string | null
): Promise<RoomMeta> => {
  const headers: Record<string, string> = {};
  if (typeof authToken === "string" && authToken.length > 0) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return requestRoomMeta(
    roomId,
    {
      method: "GET",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    },
    signal
  );
};

/** `PUT /api/rooms/:roomId/meta` */
export const updateRoomMeta = async (
  roomId: string,
  name: string | null,
  token: string | null,
  signal?: AbortSignal
): Promise<RoomMeta> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return requestRoomMeta(
    roomId,
    {
      method: "PUT",
      headers,
      body: JSON.stringify({ name }),
    },
    signal
  );
};

/** Mirrors server room name normalization and validation for inline UX. */
export const validateRoomNameInput = (
  input: string
): { ok: true; name: string | null } | { ok: false; error: string } => {
  if (typeof input !== "string") {
    return { ok: false, error: "Room name must be text." };
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: true, name: null };
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return {
        ok: false,
        error: "Room name can't include control characters.",
      };
    }
  }
  if (Array.from(trimmed).length > MAX_ROOM_NAME_LENGTH) {
    return {
      ok: false,
      error: `Room name must be ${MAX_ROOM_NAME_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, name: trimmed };
};
