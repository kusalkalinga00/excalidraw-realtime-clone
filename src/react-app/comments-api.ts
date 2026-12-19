import { z } from "zod";
import type { ApiLocationLike } from "./api-url";
import {
  buildRoomCommentRepliesUrl,
  buildRoomCommentsUrl,
  buildRoomCommentThreadUrl,
  buildRoomCommentUrl,
} from "./api-url";
import { getCommentKey } from "./comment-key";
import { parseRetryAfterMs } from "./file-transfer";

/**
 * Client-side mirror of the comment contract (the server keeps the shared
 * schemas in `src/types/comment.schema.ts`; these are deduplicated on merge).
 */
export const MAX_COMMENT_THREADS = 500;
export const MAX_COMMENTS_PER_THREAD = 100;
export const MAX_COMMENT_BODY_LENGTH = 2000;
export const MAX_COMMENT_AUTHOR_NAME_LENGTH = 64;
export const MAX_COMMENT_ELEMENT_ID_LENGTH = 256;
export const COMMENT_COORD_LIMIT = 1e7;

const COMMENT_ID_MAX_LENGTH = 64;

const hasOnlyAllowedBodyChars = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x0a || code === 0x09) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return false;
    }
  }
  return true;
};

/** Comment bodies: trimmed, non-empty, ≤2000 code points, no control chars except \n and \t. */
export const CommentBodySchema = z
  .string()
  .refine((value) => value.trim().length > 0, {
    message: "Comment body must not be empty",
  })
  .refine(
    (value) => Array.from(value.trim()).length <= MAX_COMMENT_BODY_LENGTH,
    { message: "Comment body is too long" }
  )
  .refine(hasOnlyAllowedBodyChars, {
    message: "Comment body contains unsupported characters",
  });

export const CommentAuthorSchema = z.object({
  name: z.string().min(1).max(MAX_COMMENT_AUTHOR_NAME_LENGTH),
  userId: z.string().nullable(),
});
export type CommentAuthor = z.infer<typeof CommentAuthorSchema>;

export const CommentAnchorSchema = z.object({
  x: z.number().finite().min(-COMMENT_COORD_LIMIT).max(COMMENT_COORD_LIMIT),
  y: z.number().finite().min(-COMMENT_COORD_LIMIT).max(COMMENT_COORD_LIMIT),
  elementId: z.string().max(MAX_COMMENT_ELEMENT_ID_LENGTH).nullable(),
});
export type CommentAnchor = z.infer<typeof CommentAnchorSchema>;

export const CommentSchema = z.object({
  id: z.string().min(1).max(COMMENT_ID_MAX_LENGTH),
  body: CommentBodySchema,
  author: CommentAuthorSchema,
  createdAt: z.number().finite(),
  editedAt: z.number().finite().nullable(),
});
export type Comment = z.infer<typeof CommentSchema>;

export const CommentThreadSchema = z.object({
  id: z.string().min(1).max(COMMENT_ID_MAX_LENGTH),
  anchor: CommentAnchorSchema,
  comments: z.array(CommentSchema).min(1).max(MAX_COMMENTS_PER_THREAD),
  resolved: z.boolean(),
  resolvedAt: z.number().finite().nullable(),
  resolvedBy: z.string().max(MAX_COMMENT_AUTHOR_NAME_LENGTH).nullable(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});
export type CommentThread = z.infer<typeof CommentThreadSchema>;

export const CommentsResponseSchema = z.object({
  threads: z.array(CommentThreadSchema),
});
export type CommentsResponse = z.infer<typeof CommentsResponseSchema>;

export const CommentThreadResponseSchema = z.object({
  thread: CommentThreadSchema,
});
export type CommentThreadResponse = z.infer<typeof CommentThreadResponseSchema>;

export const DeleteCommentResponseSchema = z.object({
  thread: CommentThreadSchema.nullable(),
});
export type DeleteCommentResponse = z.infer<
  typeof DeleteCommentResponseSchema
>;

export const CommentMessageReasonSchema = z.enum([
  "created",
  "replied",
  "edited",
  "deleted",
  "resolved",
  "reopened",
  "moved",
]);
export type CommentMessageReason = z.infer<typeof CommentMessageReasonSchema>;

export const CommentsMessageSchema = z.object({
  type: z.literal("comments"),
  reason: CommentMessageReasonSchema,
  threadId: z.string().min(1).max(COMMENT_ID_MAX_LENGTH),
  thread: CommentThreadSchema.nullable(),
});
export type CommentsMessage = z.infer<typeof CommentsMessageSchema>;

/** Validate a candidate `comments` WS frame; returns null when malformed. */
export const parseCommentsMessage = (value: unknown): CommentsMessage | null => {
  const parsed = CommentsMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export class CommentsApiError extends Error {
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
    this.name = "CommentsApiError";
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

export interface CommentsRequestOptions {
  authToken?: string | null;
  /** Explicit key override; when omitted the per-browser key is used. */
  commentKey?: string | null;
  apiUrl?: string;
  location?: ApiLocationLike;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

const getLocation = (options: CommentsRequestOptions): ApiLocationLike =>
  options.location ??
  (typeof window !== "undefined"
    ? window.location
    : { protocol: "http:", host: "localhost" });

const getFetch = (options: CommentsRequestOptions): typeof fetch =>
  options.fetchImpl ?? fetch;

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

const resolveCommentKey = (options: CommentsRequestOptions): string | null => {
  if (options.commentKey !== undefined) {
    return typeof options.commentKey === "string" && options.commentKey.length > 0
      ? options.commentKey
      : null;
  }
  try {
    return getCommentKey();
  } catch {
    return null;
  }
};

const buildHeaders = (
  options: CommentsRequestOptions,
  includeJsonContentType: boolean
): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }
  if (typeof options.authToken === "string" && options.authToken.length > 0) {
    headers.Authorization = `Bearer ${options.authToken}`;
  }
  const commentKey = resolveCommentKey(options);
  if (commentKey) {
    headers["X-Comment-Key"] = commentKey;
  }
  return headers;
};

const parseErrorResponse = async (
  response: Response
): Promise<CommentsApiError> => {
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
  return new CommentsApiError(message, {
    code,
    status: response.status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });
};

const sendRequest = async (
  url: string,
  init: RequestInit,
  options: CommentsRequestOptions
): Promise<Response> => {
  let response: Response;
  try {
    response = await getFetch(options)(url, init);
  } catch (error) {
    if (isAbortError(error)) {
      throw new CommentsApiError("Request was cancelled", {
        code: "ABORTED",
        network: true,
        aborted: true,
      });
    }
    throw new CommentsApiError("Couldn't reach the room", {
      code: "NETWORK_ERROR",
      network: true,
    });
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return response;
};

const requestJson = async <T>(
  url: string,
  init: RequestInit,
  options: CommentsRequestOptions,
  schema: z.ZodType<T>,
  invalidMessage: string
): Promise<T> => {
  const response = await sendRequest(url, init, options);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new CommentsApiError(invalidMessage, {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new CommentsApiError(invalidMessage, {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  return parsed.data;
};

const withSignal = (
  options: CommentsRequestOptions
): Pick<RequestInit, "signal"> =>
  options.signal ? { signal: options.signal } : {};

const mutationHeaders = (
  options: CommentsRequestOptions
): Record<string, string> => buildHeaders(options, true);

const readHeaders = (options: CommentsRequestOptions): Record<string, string> =>
  buildHeaders(options, false);

/** `GET /api/rooms/:roomId/comments` — newest `updatedAt` first. */
export const fetchComments = async (
  roomId: string,
  options: CommentsRequestOptions = {}
): Promise<CommentThread[]> => {
  const body = await requestJson(
    buildRoomCommentsUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "GET",
      credentials: "same-origin",
      headers: readHeaders(options),
      ...withSignal(options),
    },
    options,
    CommentsResponseSchema,
    "Invalid comments response"
  );
  return body.threads;
};

/** `POST /api/rooms/:roomId/comments` — create a thread with its first comment. */
export const createCommentThread = async (
  roomId: string,
  input: { anchor: CommentAnchor; body: string; authorName: string },
  options: CommentsRequestOptions = {}
): Promise<CommentThread> => {
  const body = await requestJson(
    buildRoomCommentsUrl(roomId, options.apiUrl, getLocation(options)),
    {
      method: "POST",
      credentials: "same-origin",
      headers: mutationHeaders(options),
      body: JSON.stringify(input),
      ...withSignal(options),
    },
    options,
    CommentThreadResponseSchema,
    "Invalid comment thread response"
  );
  return body.thread;
};

/** `POST /api/rooms/:roomId/comments/:threadId/replies` — add a reply. */
export const createCommentReply = async (
  roomId: string,
  threadId: string,
  input: { body: string; authorName: string },
  options: CommentsRequestOptions = {}
): Promise<CommentThread> => {
  const body = await requestJson(
    buildRoomCommentRepliesUrl(
      roomId,
      threadId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "POST",
      credentials: "same-origin",
      headers: mutationHeaders(options),
      body: JSON.stringify(input),
      ...withSignal(options),
    },
    options,
    CommentThreadResponseSchema,
    "Invalid comment reply response"
  );
  return body.thread;
};

/** `PATCH /api/rooms/:roomId/comments/:threadId` — resolve/reopen or move anchor. */
export const updateCommentThread = async (
  roomId: string,
  threadId: string,
  input: { resolved?: boolean; anchor?: CommentAnchor },
  options: CommentsRequestOptions = {}
): Promise<CommentThread> => {
  const payload: { resolved?: boolean; anchor?: CommentAnchor } = {};
  if (input.resolved !== undefined) {
    payload.resolved = input.resolved;
  }
  if (input.anchor !== undefined) {
    payload.anchor = input.anchor;
  }
  const body = await requestJson(
    buildRoomCommentThreadUrl(
      roomId,
      threadId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "PATCH",
      credentials: "same-origin",
      headers: mutationHeaders(options),
      body: JSON.stringify(payload),
      ...withSignal(options),
    },
    options,
    CommentThreadResponseSchema,
    "Invalid comment thread response"
  );
  return body.thread;
};

/** `PATCH /api/rooms/:roomId/comments/:threadId/:commentId` — edit your comment body. */
export const updateComment = async (
  roomId: string,
  threadId: string,
  commentId: string,
  body: string,
  options: CommentsRequestOptions = {}
): Promise<CommentThread> => {
  const response = await requestJson(
    buildRoomCommentUrl(
      roomId,
      threadId,
      commentId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "PATCH",
      credentials: "same-origin",
      headers: mutationHeaders(options),
      body: JSON.stringify({ body }),
      ...withSignal(options),
    },
    options,
    CommentThreadResponseSchema,
    "Invalid comment update response"
  );
  return response.thread;
};

/** `DELETE /api/rooms/:roomId/comments/:threadId/:commentId` — null when the thread went away. */
export const deleteComment = async (
  roomId: string,
  threadId: string,
  commentId: string,
  options: CommentsRequestOptions = {}
): Promise<CommentThread | null> => {
  const body = await requestJson(
    buildRoomCommentUrl(
      roomId,
      threadId,
      commentId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "DELETE",
      credentials: "same-origin",
      headers: readHeaders(options),
      ...withSignal(options),
    },
    options,
    DeleteCommentResponseSchema,
    "Invalid comment delete response"
  );
  return body.thread;
};

/** `DELETE /api/rooms/:roomId/comments/:threadId` — delete a whole thread (204). */
export const deleteCommentThread = async (
  roomId: string,
  threadId: string,
  options: CommentsRequestOptions = {}
): Promise<void> => {
  await sendRequest(
    buildRoomCommentThreadUrl(
      roomId,
      threadId,
      options.apiUrl,
      getLocation(options)
    ),
    {
      method: "DELETE",
      credentials: "same-origin",
      headers: readHeaders(options),
      ...withSignal(options),
    },
    options
  );
};
