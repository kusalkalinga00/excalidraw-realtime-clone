import {
  COMMENT_ID_PATTERN,
  COMMENT_KEY_LENGTH,
  CommentThreadSchema,
  MAX_COMMENT_ANCHOR_COORDINATE,
  MAX_COMMENT_AUTHOR_NAME_LENGTH,
  MAX_COMMENT_BODY_LENGTH,
  MAX_COMMENT_ELEMENT_ID_LENGTH,
  countCommentCodePoints,
  hasCommentControlCharacter,
  hasDisallowedCommentBodyControlCharacter,
  type Comment,
  type CommentAnchor,
  type CommentThread,
} from "../types/comment.schema";
import { sha256Hex } from "./file-store";

export const COMMENTS_INDEX_STORAGE_KEY = "comments";
export const COMMENT_STORAGE_KEY_PREFIX = "comment:";
export const COMMENT_BODY_MAX_BYTES = 8 * 1024;
export const COMMENT_IP_RATE_LIMIT = {
  maxWrites: 30,
  windowMs: 60_000,
} as const;
export const COMMENT_ID_MAX_LENGTH = 64;
export const COMMENT_KEY_PATTERN = new RegExp(
  `^[A-Za-z0-9_-]{${COMMENT_KEY_LENGTH}}$`
);
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

const randomIdSuffix = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let suffix = "";
  for (let index = 0; index < 8; index += 1) {
    suffix += ID_ALPHABET[bytes[index] % ID_ALPHABET.length];
  }
  return suffix;
};

/**
 * Comment/thread id format: `${createdAt base36}-${8 random base36 chars}`,
 * matching snapshot ids. The random suffix can be injected for tests.
 */
export const generateCommentThreadId = (
  createdAtMs: number = Date.now(),
  randomSuffix: string = randomIdSuffix()
): string =>
  `${Math.max(0, Math.floor(createdAtMs)).toString(36)}-${randomSuffix}`;

export const generateCommentId = generateCommentThreadId;

export const isValidCommentId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= COMMENT_ID_MAX_LENGTH &&
  COMMENT_ID_PATTERN.test(value);

export const isValidCommentThreadId = isValidCommentId;

export const commentThreadStorageKey = (threadId: string): string =>
  `${COMMENT_STORAGE_KEY_PREFIX}${threadId}`;

export interface CommentsStorageReader {
  get<T = unknown>(key: string): Promise<T | undefined>;
}

export type CommentValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

export type CommentBodyValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: "INVALID_BODY" | "INVALID_COMMENT"; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const invalidBody = <T>(message: string): CommentBodyValidationResult<T> => ({
  ok: false,
  code: "INVALID_BODY",
  message,
});

const invalidComment = <T>(
  message: string
): CommentBodyValidationResult<T> => ({
  ok: false,
  code: "INVALID_COMMENT",
  message,
});

/** Trim and validate a comment body (1..2000 code points, no control chars except \n and \t). */
export const validateCommentBody = (
  value: unknown
): CommentValidationResult<string> => {
  if (typeof value !== "string") {
    return { ok: false, message: "Comment body must be a string" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Comment body must not be empty" };
  }
  if (hasDisallowedCommentBodyControlCharacter(trimmed)) {
    return {
      ok: false,
      message: "Comment body must not contain control characters",
    };
  }
  if (countCommentCodePoints(trimmed) > MAX_COMMENT_BODY_LENGTH) {
    return {
      ok: false,
      message: `Comment body must be at most ${MAX_COMMENT_BODY_LENGTH} characters`,
    };
  }
  return { ok: true, value: trimmed };
};

/** Trim and validate an author display name (1..64 chars, no control chars). */
export const validateCommentAuthorName = (
  value: unknown
): CommentValidationResult<string> => {
  if (typeof value !== "string") {
    return { ok: false, message: "Author name must be a string" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Author name must not be empty" };
  }
  if (hasCommentControlCharacter(trimmed)) {
    return {
      ok: false,
      message: "Author name must not contain control characters",
    };
  }
  if (trimmed.length > MAX_COMMENT_AUTHOR_NAME_LENGTH) {
    return {
      ok: false,
      message: `Author name must be at most ${MAX_COMMENT_AUTHOR_NAME_LENGTH} characters`,
    };
  }
  return { ok: true, value: trimmed };
};

export const validateCommentAnchor = (
  value: unknown
): CommentValidationResult<CommentAnchor> => {
  if (!isRecord(value)) {
    return { ok: false, message: "Anchor must be an object" };
  }
  const { x, y, elementId } = value;
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    Math.abs(x) > MAX_COMMENT_ANCHOR_COORDINATE
  ) {
    return {
      ok: false,
      message: `Anchor x must be a finite number within ±${MAX_COMMENT_ANCHOR_COORDINATE}`,
    };
  }
  if (
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    Math.abs(y) > MAX_COMMENT_ANCHOR_COORDINATE
  ) {
    return {
      ok: false,
      message: `Anchor y must be a finite number within ±${MAX_COMMENT_ANCHOR_COORDINATE}`,
    };
  }
  if (
    elementId !== null &&
    (typeof elementId !== "string" ||
      elementId.length === 0 ||
      elementId.length > MAX_COMMENT_ELEMENT_ID_LENGTH)
  ) {
    return {
      ok: false,
      message: `Anchor elementId must be null or a non-empty string up to ${MAX_COMMENT_ELEMENT_ID_LENGTH} characters`,
    };
  }
  return { ok: true, value: { x, y, elementId } };
};

export type CommentKeyValidationResult =
  | { ok: true; key: string | null }
  | { ok: false; message: string };

/**
 * Validate the optional `X-Comment-Key` header (43 base64url characters).
 * A missing header is allowed here; callers enforce that anonymous authors
 * must present one when creating comments.
 */
export const validateCommentKeyHeader = (
  value: string | null | undefined
): CommentKeyValidationResult => {
  if (value === null || value === undefined) {
    return { ok: true, key: null };
  }
  const trimmed = value.trim();
  if (!COMMENT_KEY_PATTERN.test(trimmed)) {
    return {
      ok: false,
      message: `X-Comment-Key must be a ${COMMENT_KEY_LENGTH}-character base64url token`,
    };
  }
  return { ok: true, key: trimmed };
};

export const hashCommentKey = (key: string): Promise<string> =>
  sha256Hex(key);

export interface ValidatedCommentCreate {
  anchor: CommentAnchor;
  body: string;
  authorName: string;
}

export const validateCommentCreateBody = (
  body: unknown
): CommentBodyValidationResult<ValidatedCommentCreate> => {
  if (!isRecord(body)) {
    return invalidBody(
      "Request body must be a JSON object with anchor, body, and authorName"
    );
  }
  if (!("anchor" in body) || !("body" in body) || !("authorName" in body)) {
    return invalidBody("Request body must include anchor, body, and authorName");
  }
  const bodyResult = validateCommentBody(body.body);
  if (!bodyResult.ok) {
    return invalidComment(bodyResult.message);
  }
  const nameResult = validateCommentAuthorName(body.authorName);
  if (!nameResult.ok) {
    return invalidComment(nameResult.message);
  }
  const anchorResult = validateCommentAnchor(body.anchor);
  if (!anchorResult.ok) {
    return invalidComment(anchorResult.message);
  }
  return {
    ok: true,
    value: {
      anchor: anchorResult.value,
      body: bodyResult.value,
      authorName: nameResult.value,
    },
  };
};

export interface ValidatedCommentReply {
  body: string;
  authorName: string;
}

export const validateCommentReplyBody = (
  body: unknown
): CommentBodyValidationResult<ValidatedCommentReply> => {
  if (!isRecord(body)) {
    return invalidBody(
      "Request body must be a JSON object with body and authorName"
    );
  }
  if (!("body" in body) || !("authorName" in body)) {
    return invalidBody("Request body must include body and authorName");
  }
  const bodyResult = validateCommentBody(body.body);
  if (!bodyResult.ok) {
    return invalidComment(bodyResult.message);
  }
  const nameResult = validateCommentAuthorName(body.authorName);
  if (!nameResult.ok) {
    return invalidComment(nameResult.message);
  }
  return {
    ok: true,
    value: { body: bodyResult.value, authorName: nameResult.value },
  };
};

export const validateCommentEditBody = (
  body: unknown
): CommentBodyValidationResult<{ body: string }> => {
  if (!isRecord(body) || !("body" in body)) {
    return invalidBody("Request body must be a JSON object with body");
  }
  const bodyResult = validateCommentBody(body.body);
  if (!bodyResult.ok) {
    return invalidComment(bodyResult.message);
  }
  return { ok: true, value: { body: bodyResult.value } };
};

export interface ValidatedCommentThreadPatch {
  resolved?: boolean;
  anchor?: CommentAnchor;
  resolvedBy?: string | null;
}

export const validateCommentThreadPatchBody = (
  body: unknown
): CommentBodyValidationResult<ValidatedCommentThreadPatch> => {
  if (!isRecord(body)) {
    return invalidBody(
      "Request body must be a JSON object with resolved and/or anchor"
    );
  }
  const hasResolved = "resolved" in body;
  const hasAnchor = "anchor" in body;
  if (!hasResolved && !hasAnchor) {
    return invalidBody("Request body must include resolved and/or anchor");
  }
  const value: ValidatedCommentThreadPatch = {};
  if (hasResolved) {
    if (typeof body.resolved !== "boolean") {
      return invalidBody("resolved must be a boolean");
    }
    value.resolved = body.resolved;
  }
  if (hasAnchor) {
    const anchorResult = validateCommentAnchor(body.anchor);
    if (!anchorResult.ok) {
      return invalidComment(anchorResult.message);
    }
    value.anchor = anchorResult.value;
  }
  if ("resolvedBy" in body) {
    if (body.resolvedBy === null) {
      value.resolvedBy = null;
    } else {
      const nameResult = validateCommentAuthorName(body.resolvedBy);
      if (!nameResult.ok) {
        return invalidComment(nameResult.message);
      }
      value.resolvedBy = nameResult.value;
    }
  }
  return { ok: true, value };
};

/** Sanitize the stored `"comments"` index: keep valid unique thread ids. */
export const sanitizeCommentsIndex = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (!isValidCommentThreadId(item) || seen.has(item)) {
      continue;
    }
    seen.add(item);
    ids.push(item);
  }
  return ids;
};

export interface StoredComment extends Comment {
  authorKeyHash: string | null;
}

export interface StoredCommentThread extends Omit<CommentThread, "comments"> {
  comments: StoredComment[];
}

const sortCommentsOldestFirst = (
  comments: readonly StoredComment[]
): StoredComment[] =>
  comments
    .map((comment, index) => ({ comment, index }))
    .sort(
      (a, b) =>
        a.comment.createdAt - b.comment.createdAt || a.index - b.index
    )
    .map(({ comment }) => comment);

/**
 * Zod-sanitize a stored thread record (`comment:<threadId>`). Invalid
 * records return null; stored `authorKeyHash` values (never exposed to
 * clients) are preserved.
 */
export const sanitizeStoredCommentThread = (
  value: unknown,
  expectedId?: string
): StoredCommentThread | null => {
  const parsed = CommentThreadSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  const thread = parsed.data;
  if (expectedId !== undefined && thread.id !== expectedId) {
    return null;
  }
  if (!isRecord(value) || !Array.isArray(value.comments)) {
    return null;
  }
  const rawComments = value.comments;
  if (rawComments.length !== thread.comments.length) {
    return null;
  }
  const comments: StoredComment[] = [];
  for (let index = 0; index < thread.comments.length; index += 1) {
    const rawComment = rawComments[index];
    if (!isRecord(rawComment) || !("authorKeyHash" in rawComment)) {
      return null;
    }
    const authorKeyHash = rawComment.authorKeyHash;
    if (
      authorKeyHash !== null &&
      !(
        typeof authorKeyHash === "string" &&
        SHA256_HEX_PATTERN.test(authorKeyHash)
      )
    ) {
      return null;
    }
    comments.push({
      ...thread.comments[index],
      authorKeyHash: authorKeyHash as string | null,
    });
  }
  return {
    ...thread,
    comments: sortCommentsOldestFirst(comments),
  };
};

export const loadCommentThreadsFromStorage = async (
  storage: CommentsStorageReader
): Promise<StoredCommentThread[]> => {
  const rawIndex = await storage.get<unknown>(COMMENTS_INDEX_STORAGE_KEY);
  const ids = sanitizeCommentsIndex(rawIndex);
  const loaded = await Promise.all(
    ids.map(async (threadId) => {
      const stored = await storage.get<unknown>(
        commentThreadStorageKey(threadId)
      );
      return sanitizeStoredCommentThread(stored, threadId);
    })
  );
  return loaded.filter((thread): thread is StoredCommentThread => thread !== null);
};

export const toPublicComment = (comment: StoredComment): Comment => ({
  id: comment.id,
  body: comment.body,
  author: {
    name: comment.author.name,
    userId: comment.author.userId,
  },
  createdAt: comment.createdAt,
  editedAt: comment.editedAt,
});

export const toPublicCommentThread = (
  thread: StoredCommentThread
): CommentThread => ({
  id: thread.id,
  anchor: {
    x: thread.anchor.x,
    y: thread.anchor.y,
    elementId: thread.anchor.elementId,
  },
  comments: thread.comments.map(toPublicComment),
  resolved: thread.resolved,
  resolvedAt: thread.resolvedAt,
  resolvedBy: thread.resolvedBy,
  createdAt: thread.createdAt,
  updatedAt: thread.updatedAt,
});

export const sortCommentThreadsNewestFirst = <
  T extends Pick<CommentThread, "id" | "createdAt" | "updatedAt">,
>(
  threads: readonly T[]
): T[] =>
  threads.slice().sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    if (b.createdAt !== a.createdAt) {
      return b.createdAt - a.createdAt;
    }
    if (a.id === b.id) {
      return 0;
    }
    return a.id < b.id ? 1 : -1;
  });

export interface CommentActor {
  userId: string | null;
  keyHash: string | null;
  isEditor: boolean;
}

export const isCommentAuthor = (
  comment: Pick<StoredComment, "author" | "authorKeyHash">,
  actor: CommentActor
): boolean => {
  const accountMatch =
    actor.userId !== null &&
    comment.author.userId !== null &&
    actor.userId === comment.author.userId;
  const keyMatch =
    actor.keyHash !== null &&
    comment.authorKeyHash !== null &&
    actor.keyHash === comment.authorKeyHash;
  return accountMatch || keyMatch;
};

export const canEditComment = (
  comment: StoredComment,
  actor: CommentActor
): boolean => isCommentAuthor(comment, actor);

export const canDeleteComment = (
  comment: StoredComment,
  actor: CommentActor
): boolean => isCommentAuthor(comment, actor) || actor.isEditor;

export const isCommentThreadAuthor = (
  thread: StoredCommentThread,
  actor: CommentActor
): boolean => {
  const first = thread.comments[0];
  return first ? isCommentAuthor(first, actor) : false;
};

export const canModerateCommentThread = (
  thread: StoredCommentThread,
  actor: CommentActor
): boolean => isCommentThreadAuthor(thread, actor) || actor.isEditor;

export const canResolveCommentThread = canModerateCommentThread;
export const canMoveCommentThreadAnchor = canModerateCommentThread;
export const canDeleteCommentThread = canModerateCommentThread;

export const anchorsEqual = (a: CommentAnchor, b: CommentAnchor): boolean =>
  a.x === b.x && a.y === b.y && a.elementId === b.elementId;

const readFiniteCoordinate = (
  source: unknown,
  key: "x" | "y"
): number | null => {
  if (!isRecord(source)) {
    return null;
  }
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const clampAnchorCoordinate = (value: number): number =>
  Math.min(
    MAX_COMMENT_ANCHOR_COORDINATE,
    Math.max(-MAX_COMMENT_ANCHOR_COORDINATE, value)
  );

/**
 * Convert an element-anchored comment to absolute scene coordinates when the
 * anchored element is deleted/tombstoned. The offset is added to the
 * element's top-left (`element.x`, `element.y`); the anchor detaches from the
 * element id.
 */
export const detachCommentAnchor = (
  anchor: CommentAnchor,
  element: unknown,
  fallbackElement?: unknown
): CommentAnchor => {
  const elementX =
    readFiniteCoordinate(element, "x") ??
    readFiniteCoordinate(fallbackElement, "x") ??
    0;
  const elementY =
    readFiniteCoordinate(element, "y") ??
    readFiniteCoordinate(fallbackElement, "y") ??
    0;
  return {
    x: clampAnchorCoordinate(elementX + anchor.x),
    y: clampAnchorCoordinate(elementY + anchor.y),
    elementId: null,
  };
};
