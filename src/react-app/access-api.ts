import {
  buildRoomAuthUrl,
  buildRoomFileUrl,
  type ApiLocationLike,
} from "./api-url";
import {
  buildUploadHeaders,
  parseRetryAfterMs,
  parseUploadedFileRef,
  type UploadFileMetadata,
} from "./file-transfer";
import type { StoredFileRef, SyncFile } from "../types/event.schema";

export interface RoomApiRequestOptions {
  apiUrl?: string;
  location?: ApiLocationLike;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface ApiFailure {
  ok: false;
  status?: number;
  code: string;
  message: string;
  retryAfterMs?: number;
  network?: boolean;
  aborted?: boolean;
}

export type RoomAuthResponse = {
  ok: true;
  protected: boolean;
  authVersion?: number;
};

export type UploadFileResponse =
  | { ok: true; fileRef: StoredFileRef }
  | ApiFailure;

export type DownloadFileResponse =
  | { ok: true; bytes: Uint8Array }
  | ApiFailure;

const getLocation = (options: RoomApiRequestOptions): ApiLocationLike =>
  options.location ??
  (typeof window !== "undefined"
    ? window.location
    : { protocol: "http:", host: "localhost" });

const getFetch = (options: RoomApiRequestOptions): typeof fetch =>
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

/** `GET /api/rooms/:roomId/auth` */
export const fetchRoomAuth = async (
  roomId: string,
  options: RoomApiRequestOptions = {}
): Promise<RoomAuthResponse | ApiFailure> => {
  const fetchImpl = getFetch(options);
  const result = await requestSafely(
    fetchImpl,
    buildRoomAuthUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "GET",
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
  if (typeof body?.protected !== "boolean") {
    return {
      ok: false,
      status: result.response.status,
      code: "INVALID_RESPONSE",
      message: "Invalid room auth response",
    };
  }
  return { ok: true, protected: body.protected };
};

/** `PUT /api/rooms/:roomId/auth` */
export const putRoomAuth = async (
  roomId: string,
  passphrase: string,
  currentToken?: string | null,
  options: RoomApiRequestOptions = {}
): Promise<RoomAuthResponse | ApiFailure> => {
  const fetchImpl = getFetch(options);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (currentToken) {
    headers.Authorization = `Bearer ${currentToken}`;
  }
  const result = await requestSafely(
    fetchImpl,
    buildRoomAuthUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "PUT",
      headers,
      body: JSON.stringify({ token: passphrase }),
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
  if (typeof body?.protected !== "boolean") {
    return {
      ok: false,
      status: result.response.status,
      code: "INVALID_RESPONSE",
      message: "Invalid room auth response",
    };
  }
  return {
    ok: true,
    protected: body.protected,
    ...(typeof body.authVersion === "number"
      ? { authVersion: body.authVersion }
      : {}),
  };
};

/** `DELETE /api/rooms/:roomId/auth` */
export const deleteRoomAuth = async (
  roomId: string,
  currentToken?: string | null,
  options: RoomApiRequestOptions = {}
): Promise<RoomAuthResponse | ApiFailure> => {
  const fetchImpl = getFetch(options);
  const headers: Record<string, string> = {};
  if (currentToken) {
    headers.Authorization = `Bearer ${currentToken}`;
  }
  const result = await requestSafely(
    fetchImpl,
    buildRoomAuthUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "DELETE",
      headers,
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
  if (typeof body?.protected !== "boolean") {
    return {
      ok: false,
      status: result.response.status,
      code: "INVALID_RESPONSE",
      message: "Invalid room auth response",
    };
  }
  return {
    ok: true,
    protected: body.protected,
    ...(typeof body.authVersion === "number"
      ? { authVersion: body.authVersion }
      : {}),
  };
};

export interface UploadRoomFileInput {
  file: Pick<SyncFile, "id" | "created"> & { version?: unknown };
  bytes: Uint8Array;
  mimeType: string;
  metadata?: UploadFileMetadata;
  authToken?: string | null;
}

/** `PUT /api/rooms/:roomId/files/:fileId` (raw image bytes). */
export const uploadRoomFile = async (
  roomId: string,
  input: UploadRoomFileInput,
  options: RoomApiRequestOptions = {}
): Promise<UploadFileResponse> => {
  const fetchImpl = getFetch(options);
  const fileForHeaders = input.metadata
    ? { created: input.metadata.created, version: input.metadata.version }
    : input.file;
  const headers = buildUploadHeaders(
    fileForHeaders,
    input.mimeType,
    input.authToken
  );
  const result = await requestSafely(
    fetchImpl,
    buildRoomFileUrl(roomId, input.file.id, options.apiUrl, getLocation(options)),
    {
      method: "PUT",
      headers,
      body: input.bytes as unknown as BodyInit,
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
  const fileRef = parseUploadedFileRef(body, input.file.id);
  if (!fileRef) {
    return {
      ok: false,
      status: result.response.status,
      code: "INVALID_RESPONSE",
      message: "Invalid file upload response",
    };
  }
  return { ok: true, fileRef };
};

export interface DownloadRoomFileOptions extends RoomApiRequestOptions {
  authToken?: string | null;
}

/** `GET /api/rooms/:roomId/files/:fileId` (raw image bytes). */
export const downloadRoomFile = async (
  roomId: string,
  fileId: string,
  options: DownloadRoomFileOptions = {}
): Promise<DownloadFileResponse> => {
  const fetchImpl = getFetch(options);
  const headers: Record<string, string> = {};
  if (typeof options.authToken === "string" && options.authToken.length > 0) {
    headers.Authorization = `Bearer ${options.authToken}`;
  }
  const result = await requestSafely(
    fetchImpl,
    buildRoomFileUrl(roomId, fileId, options.apiUrl, getLocation(options)),
    {
      method: "GET",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    }
  );
  if (!result.ok) {
    return result.failure;
  }
  if (!result.response.ok) {
    return parseErrorResponse(result.response);
  }
  try {
    const buffer = await result.response.arrayBuffer();
    return { ok: true, bytes: new Uint8Array(buffer) };
  } catch (error) {
    if (isAbortError(error)) {
      return {
        ok: false,
        code: "ABORTED",
        message: "Request was cancelled",
        network: true,
        aborted: true,
      };
    }
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: "Failed to read file response",
      network: true,
    };
  }
};
