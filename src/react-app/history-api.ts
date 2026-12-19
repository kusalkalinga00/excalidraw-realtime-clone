import { z } from "zod";
import {
  BinaryFileSchema,
  ExcalidrawElementSchema,
  ServerMessageSchema,
  StoredFileRefSchema,
  type ServerMessage,
  type StoredFileRef,
  type SyncElement,
  type SyncFile,
} from "../types/event.schema";
import {
  buildRoomSnapshotRestoreUrl,
  buildRoomSnapshotUrl,
  buildRoomSnapshotsUrl,
  type ApiLocationLike,
} from "./api-url";
import { parseRetryAfterMs } from "./file-transfer";

export const MAX_SNAPSHOT_NAME_LENGTH = 80;

/**
 * Local mirror of the version history contract shared with the server. The
 * server adds matching schemas to `src/types/event.schema.ts`; these are kept
 * here so the client can be built and validated independently.
 */
export const SNAPSHOT_KINDS = ["auto", "manual", "pre-restore"] as const;

export const SnapshotKindSchema = z.enum(SNAPSHOT_KINDS);
export type SnapshotKind = z.infer<typeof SnapshotKindSchema>;

export const SnapshotSummarySchema = z.object({
  id: z.string().min(1),
  createdAt: z.number().finite(),
  kind: SnapshotKindSchema,
  name: z.string().nullable(),
  createdBy: z.string().nullable(),
  revision: z.number().int().nonnegative(),
  elementCount: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type SnapshotSummary = z.infer<typeof SnapshotSummarySchema>;

export const SnapshotsResponseSchema = z.object({
  snapshots: z.array(SnapshotSummarySchema),
});
export type SnapshotsResponse = z.infer<typeof SnapshotsResponseSchema>;

export const SnapshotSceneSchema = z.object({
  elements: z.array(ExcalidrawElementSchema),
  files: z.record(z.string(), BinaryFileSchema).default({}),
  fileRefs: z.record(z.string(), StoredFileRefSchema).default({}),
});
export type SnapshotScene = {
  elements: SyncElement[];
  files: Record<string, SyncFile>;
  fileRefs: Record<string, StoredFileRef>;
};

export const SnapshotResponseSchema = z.object({
  snapshot: SnapshotSummarySchema,
});
export type SnapshotResponse = z.infer<typeof SnapshotResponseSchema>;

export const SnapshotDetailResponseSchema = z.object({
  snapshot: SnapshotSummarySchema,
  scene: SnapshotSceneSchema,
});
export type SnapshotDetailResponse = {
  snapshot: SnapshotSummary;
  scene: SnapshotScene;
};

export const RestoreSnapshotResponseSchema = z.object({
  preRestore: SnapshotSummarySchema,
  revision: z.number().int().nonnegative(),
});
export type RestoreSnapshotResponse = z.infer<
  typeof RestoreSnapshotResponseSchema
>;

/** Server -> client broadcast after a snapshot is created/renamed/deleted/restored. */
export const SnapshotsMessageSchema = z.object({
  type: z.literal("snapshots"),
  reason: z.enum(["created", "renamed", "deleted", "restored"]),
  snapshotId: z.string().min(1),
  by: z.string().nullable(),
});
export type SnapshotsMessage = z.infer<typeof SnapshotsMessageSchema>;

/** Validate a candidate `snapshots` WS frame; returns null when malformed. */
export const parseSnapshotsMessage = (
  value: unknown
): SnapshotsMessage | null => {
  const parsed = SnapshotsMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** Server frames understood by the room socket (incl. local `snapshots`). */
export type RoomServerMessage = ServerMessage | SnapshotsMessage;

/**
 * Validate an incoming server WS frame without ever throwing. `snapshots`
 * frames are validated locally; every other frame goes through the shared
 * ServerMessageSchema. Malformed or unknown frames return null so callers can
 * keep ignoring them safely.
 */
export const parseServerFrame = (value: unknown): RoomServerMessage | null => {
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { type?: unknown }).type === "snapshots"
  ) {
    return parseSnapshotsMessage(value);
  }
  const parsed = ServerMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export class HistoryApiError extends Error {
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
    this.name = "HistoryApiError";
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

export interface HistoryRequestOptions {
  authToken?: string | null;
  apiUrl?: string;
  location?: ApiLocationLike;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

const getLocation = (options: HistoryRequestOptions): ApiLocationLike =>
  options.location ??
  (typeof window !== "undefined"
    ? window.location
    : { protocol: "http:", host: "localhost" });

const getFetch = (options: HistoryRequestOptions): typeof fetch =>
  options.fetchImpl ?? fetch;

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

const authHeaders = (
  authToken: string | null | undefined,
  extra: Record<string, string> = {}
): Record<string, string> => ({
  ...extra,
  ...(typeof authToken === "string" && authToken.length > 0
    ? { Authorization: `Bearer ${authToken}` }
    : {}),
});

const optionalHeaders = (
  authToken: string | null | undefined,
  extra: Record<string, string> = {}
): Record<string, string> | undefined => {
  const headers = authHeaders(authToken, extra);
  return Object.keys(headers).length > 0 ? headers : undefined;
};

const parseErrorResponse = async (
  response: Response
): Promise<HistoryApiError> => {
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
    response.status === 429 ? "RATE_LIMITED" : `HTTP_${response.status}`;
  const code =
    typeof record?.code === "string" && record.code.length > 0
      ? record.code
      : fallbackCode;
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
  return new HistoryApiError(message, {
    code,
    status: response.status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });
};

const requestJson = async <T>(
  url: string,
  init: RequestInit,
  options: HistoryRequestOptions,
  schema: z.ZodType<T>,
  invalidMessage: string
): Promise<T> => {
  let response: Response;
  try {
    response = await getFetch(options)(url, init);
  } catch (error) {
    if (isAbortError(error)) {
      throw new HistoryApiError("Request was cancelled", {
        code: "ABORTED",
        network: true,
        aborted: true,
      });
    }
    throw new HistoryApiError("Couldn't reach the room", {
      code: "NETWORK_ERROR",
      network: true,
    });
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new HistoryApiError(invalidMessage, {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new HistoryApiError(invalidMessage, {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  return parsed.data;
};

const withSignal = (
  options: HistoryRequestOptions
): Pick<RequestInit, "signal"> =>
  options.signal ? { signal: options.signal } : {};

/** `GET /api/rooms/:roomId/snapshots` — newest first (viewers allowed). */
export const fetchSnapshots = async (
  roomId: string,
  options: HistoryRequestOptions = {}
): Promise<SnapshotSummary[]> => {
  const headers = optionalHeaders(options.authToken);
  const body = await requestJson(
    buildRoomSnapshotsUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "GET",
      ...(headers ? { headers } : {}),
      ...withSignal(options),
    },
    options,
    SnapshotsResponseSchema,
    "Invalid snapshots response"
  );
  return body.snapshots;
};

/** `POST /api/rooms/:roomId/snapshots` — create a named/pinned version (editors). */
export const createSnapshot = async (
  roomId: string,
  input: { name?: string | null; createdBy?: string | null } = {},
  options: HistoryRequestOptions = {}
): Promise<SnapshotSummary> => {
  const body = await requestJson(
    buildRoomSnapshotsUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "POST",
      headers: authHeaders(options.authToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(input),
      ...withSignal(options),
    },
    options,
    SnapshotResponseSchema,
    "Invalid save version response"
  );
  return body.snapshot;
};

/** `GET /api/rooms/:roomId/snapshots/:snapshotId` — summary + scene (viewers allowed). */
export const fetchSnapshot = async (
  roomId: string,
  snapshotId: string,
  options: HistoryRequestOptions = {}
): Promise<SnapshotDetailResponse> => {
  const headers = optionalHeaders(options.authToken);
  return requestJson(
    buildRoomSnapshotUrl(
      roomId,
      snapshotId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "GET",
      ...(headers ? { headers } : {}),
      ...withSignal(options),
    },
    options,
    SnapshotDetailResponseSchema,
    "Invalid snapshot response"
  );
};

/** `PATCH /api/rooms/:roomId/snapshots/:snapshotId` — rename/pin (editors). */
export const renameSnapshot = async (
  roomId: string,
  snapshotId: string,
  name: string | null,
  options: HistoryRequestOptions = {}
): Promise<SnapshotSummary> => {
  const body = await requestJson(
    buildRoomSnapshotUrl(
      roomId,
      snapshotId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "PATCH",
      headers: authHeaders(options.authToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ name }),
      ...withSignal(options),
    },
    options,
    SnapshotResponseSchema,
    "Invalid rename version response"
  );
  return body.snapshot;
};

/** `DELETE /api/rooms/:roomId/snapshots/:snapshotId` — 204 (editors). */
export const deleteSnapshot = async (
  roomId: string,
  snapshotId: string,
  options: HistoryRequestOptions = {}
): Promise<void> => {
  const headers = optionalHeaders(options.authToken);
  let response: Response;
  try {
    response = await getFetch(options)(
      buildRoomSnapshotUrl(
        roomId,
        snapshotId,
        options.apiUrl,
        getLocation(options)
      ),
      {
        method: "DELETE",
        ...(headers ? { headers } : {}),
        ...withSignal(options),
      }
    );
  } catch (error) {
    if (isAbortError(error)) {
      throw new HistoryApiError("Request was cancelled", {
        code: "ABORTED",
        network: true,
        aborted: true,
      });
    }
    throw new HistoryApiError("Couldn't reach the room", {
      code: "NETWORK_ERROR",
      network: true,
    });
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
};

/** `POST /api/rooms/:roomId/snapshots/:snapshotId/restore` — (editors). */
export const restoreSnapshot = async (
  roomId: string,
  snapshotId: string,
  input: { by?: string | null } = {},
  options: HistoryRequestOptions = {}
): Promise<RestoreSnapshotResponse> =>
  requestJson(
    buildRoomSnapshotRestoreUrl(
      roomId,
      snapshotId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "POST",
      headers: authHeaders(options.authToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(input),
      ...withSignal(options),
    },
    options,
    RestoreSnapshotResponseSchema,
    "Invalid restore version response"
  );
